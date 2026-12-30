// Benchmark comparing Direct Desktop App (single full-profile sequential session)
// vs Workboard (lean profile, shared prompt cache, parallel git worktrees)
// across Small (1 task), Medium (3 tasks), and Large (6 tasks) workloads.
//
// Runs Workboard's real server, dispatcher, git worktree creation, parallel scheduling,
// and git merging against a temporary repository, combined with calibrated Claude Code
// per-step token profiles (25K full desktop profile vs 9K lean worker / 6K leader).
//
// Usage:
//   node scripts/benchmark.mjs

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { setup } from '../tests/helpers.mjs';

// Calibrated per-step token profile (measured on Claude Code 2.1.325):
const PROFILE = {
  desktopBase: 25_000,      // Full desktop profile: system + MCP servers + skills + plugins
  leanWorkerBase: 9_000,    // Workboard lean profile: 6 core tools, no MCP/skills/plugins
  leaderBase: 6_000,        // Workboard leader: 3 read-only tools
  newContextPerStep: 3_000, // New code/tool-output tokens added to history each turn
  outputPerStep: 900,       // Average assistant output tokens per turn
  stepMs: 4_000,            // Realistic wall-clock latency per model turn (4s)
  simScale: 0.05,           // Run 20x faster in benchmark (200ms per simulated turn) while measuring real git/dispatcher overhead
};

const WORKLOADS = [
  {
    id: 'small',
    label: 'Small (1 task, 4 turns)',
    tasks: 1,
    turnsPerTask: 4,
    concurrency: 1,
    review: 'off',
  },
  {
    id: 'medium',
    label: 'Medium (3 parallel tasks, 5 turns each)',
    tasks: 3,
    turnsPerTask: 5,
    concurrency: 3,
    review: 'mission',
  },
  {
    id: 'large',
    label: 'Large (6 parallel tasks, 6 turns each)',
    tasks: 6,
    turnsPerTask: 6,
    concurrency: 4,
    review: 'mission',
  },
];

/**
 * Analytical token & time model for a single sequential session (Desktop App or single-task Workboard).
 * Every turn re-sends base + accumulated conversation history (cached), plus new input + output (full-price).
 */
function modelSession({ base, turns, cacheWarm = false, startContext = 1_500 }) {
  let total = 0;
  let fullPrice = 0;
  let cached = 0;
  let ctx = startContext;

  for (let i = 0; i < turns; i += 1) {
    if (i === 0) {
      if (cacheWarm) {
        cached += base;
        fullPrice += ctx + PROFILE.outputPerStep;
      } else {
        fullPrice += base + ctx + PROFILE.outputPerStep;
      }
    } else {
      cached += base + ctx;
      fullPrice += PROFILE.newContextPerStep + PROFILE.outputPerStep;
      ctx += PROFILE.newContextPerStep;
    }
    total = cached + fullPrice;
  }
  return { total, fullPrice, cached, modelSec: (turns * PROFILE.stepMs) / 1000 };
}

function sumModels(list) {
  return list.reduce(
    (acc, m) => ({
      total: acc.total + m.total,
      fullPrice: acc.fullPrice + m.fullPrice,
      cached: acc.cached + m.cached,
      modelSec: acc.modelSec + m.modelSec,
    }),
    { total: 0, fullPrice: 0, cached: 0, modelSec: 0 },
  );
}

/** Run an actual Workboard mission through the real dispatcher + git worktrees to measure real orchestration time & parallelism. */
async function runRealWorkboard(ctx, wsId, workload, mode) {
  const stepDelay = Math.round(PROFILE.stepMs * PROFILE.simScale);
  const taskList = Array.from({ length: workload.tasks }, (_, i) => {
    const file = `src/mod_${workload.id}_${mode}_${i + 1}.js`;
    const waits = Array.from({ length: workload.turnsPerTask }, () => `[[wait:${stepDelay}]]`).join(' ');
    return {
      key: `t${i + 1}`,
      title: `Module ${i + 1}`,
      role: 'build',
      tier: 'medium',
      brief: `Create ${file} ${waits} [[write:${file}|export const mod${i + 1} = ${i + 1};\n]]`,
      files: [file],
      dependsOn: [],
      acceptance: 'File created',
    };
  });

  await ctx.api('PATCH', '/api/settings', {
    run: { maxConcurrent: mode === 'single' ? 1 : workload.concurrency, review: mode === 'single' ? 'off' : workload.review },
  });

  let goal;
  if (mode === 'single') {
    const totalWaits = Array.from({ length: workload.tasks * workload.turnsPerTask }, () => `[[wait:${stepDelay}]]`).join(' ');
    const writes = taskList.map((t) => `[[write:${t.files[0]}|export const ${t.key} = 1;\n]]`).join(' ');
    goal = `Implement ${workload.id} single ${totalWaits} ${writes}`;
  } else {
    const plan = { title: `Bench ${workload.id}`, summary: `Benchmark ${workload.tasks} tasks`, tasks: taskList };
    goal = `Implement ${workload.id} team <<plan>>${JSON.stringify(plan)}<<end>>`;
  }

  const t0 = performance.now();
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: wsId,
    goal,
    mode: mode === 'single' ? 'single' : 'plan',
    autoStart: true,
    review: mode === 'single' ? 'off' : workload.review,
  });

  await ctx.until(
    (snap) => {
      const m = snap.missions.find((x) => x.id === mission.id);
      return m && ['review', 'done', 'attention'].includes(m.status) ? m : null;
    },
    `benchmark ${workload.id} (${mode}) to finish`,
    60_000,
  );
  const measuredMs = performance.now() - t0;

  // Compute real orchestration overhead (measured wall time minus simulated model wait along the critical path).
  const waves = mode === 'single' ? workload.tasks : Math.ceil(workload.tasks / workload.concurrency);
  const simModelWaitMs = waves * workload.turnsPerTask * stepDelay;
  const orchestrationSec = Math.max(0, measuredMs - simModelWaitMs) / 1000;

  // Clean up mission before next run
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
  return { measuredMs, orchestrationSec, waves };
}

const fmtK = (n) => `${Math.round(n / 1000)}K`;
const fmtSec = (s) => `${Math.round(s)}s`;
const fmtPct = (a, b) => {
  const diff = Math.round(((b - a) / a) * 100);
  return diff > 0 ? `+${diff}%` : `${diff}%`;
};

async function main() {
  const ctx = await setup();
  try {
    const repo = ctx.makeRepo('bench-repo');
    const ws = await ctx.api('POST', '/api/workspaces', { path: repo });

    const results = [];
    for (const w of WORKLOADS) {
      const totalTurns = w.tasks * w.turnsPerTask;

      // 1. Direct Desktop App baseline (1 full-profile session, sequential)
      const desktop = modelSession({ base: PROFILE.desktopBase, turns: totalTurns, cacheWarm: false });

      // 2. Workboard Single Task (1 lean-profile agent, sequential, real git worktree)
      const wbSingleRun = await runRealWorkboard(ctx, ws.id, w, 'single');
      const wbSingleTokens = modelSession({ base: PROFILE.leanWorkerBase, turns: totalTurns, cacheWarm: false });
      const wbSingle = {
        ...wbSingleTokens,
        totalSec: wbSingleTokens.modelSec + wbSingleRun.orchestrationSec,
        orchestrationSec: wbSingleRun.orchestrationSec,
      };

      // 3. Workboard Team (leader plan + parallel lean workers sharing cache + optional final review)
      const wbTeamRun = await runRealWorkboard(ctx, ws.id, w, 'team');
      const planTokens = modelSession({ base: PROFILE.leaderBase, turns: 2, cacheWarm: false, startContext: 2_500 });
      const workerModels = Array.from({ length: w.tasks }, (_, idx) =>
        modelSession({
          base: PROFILE.leanWorkerBase,
          turns: w.turnsPerTask,
          cacheWarm: idx > 0, // Shared WORKER_SYSTEM prompt cache across workers
          startContext: 1_800,
        }),
      );
      const reviewTokens = w.review === 'mission'
        ? modelSession({ base: PROFILE.leaderBase, turns: 2, cacheWarm: true, startContext: 3_000 })
        : { total: 0, fullPrice: 0, cached: 0, modelSec: 0 };

      const teamAgg = sumModels([planTokens, ...workerModels, reviewTokens]);
      const parallelWorkerSec = wbTeamRun.waves * ((w.turnsPerTask * PROFILE.stepMs) / 1000);
      const teamTotalSec = planTokens.modelSec + parallelWorkerSec + reviewTokens.modelSec + wbTeamRun.orchestrationSec;

      results.push({
        workload: w,
        desktop: { ...desktop, totalSec: desktop.modelSec },
        wbSingle,
        wbTeam: { ...teamAgg, totalSec: teamTotalSec, orchestrationSec: wbTeamRun.orchestrationSec, waves: wbTeamRun.waves },
      });
    }

    console.log('\n=== Workboard Performance Benchmark (Real Orchestration + Calibrated Claude Code Profiles) ===\n');
    console.log('| Workload | Mode | Total Tokens | Full-Price Tokens | Est. Wall Time | Real Orchestration Overhead | vs Desktop (Tokens / Time) |');
    console.log('|---|---|---:|---:|---:|---:|---|');
    for (const r of results) {
      const d = r.desktop;
      const s = r.wbSingle;
      const t = r.wbTeam;
      console.log(`| ${r.workload.label} | Desktop App (1 session, full) | ${fmtK(d.total)} | ${fmtK(d.fullPrice)} | ${fmtSec(d.totalSec)} | 0s | baseline |`);
      console.log(`| ${r.workload.label} | Workboard — Single task (1 agent, lean) | ${fmtK(s.total)} | ${fmtK(s.fullPrice)} | ${fmtSec(s.totalSec)} | ${s.orchestrationSec.toFixed(1)}s | ${fmtPct(d.total, s.total)} tokens / ${fmtPct(d.totalSec, s.totalSec)} time |`);
      console.log(`| ${r.workload.label} | Workboard — Team (${r.workload.concurrency} agents, lean + cache) | ${fmtK(t.total)} | ${fmtK(t.fullPrice)} | ${fmtSec(t.totalSec)} | ${t.orchestrationSec.toFixed(1)}s | ${fmtPct(d.total, t.total)} tokens / ${fmtPct(d.totalSec, t.totalSec)} time |`);
    }
    console.log('');
  } finally {
    await ctx.cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
