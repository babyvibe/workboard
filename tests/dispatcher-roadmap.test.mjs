import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { plan, setup } from './helpers.mjs';

const gitSync = (dir, ...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', encoding: 'utf8' });

let ctx;

before(async () => {
  ctx = await setup({ handover: 'branch', review: 'off' });
});

after(async () => {
  await ctx.cleanup();
});

test('A2: workspace envMode controls .env handling in worktrees', async () => {
  const dir = ctx.makeRepo('env-repo');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env\n');
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET_KEY=real-secret\n');
  fs.writeFileSync(path.join(dir, '.env.example'), 'SECRET_KEY=example-placeholder\n');
  gitSync(dir, 'add', '.gitignore', '.env.example');
  gitSync(dir, 'commit', '-qm', 'add gitignore and example');

  const ws = await ctx.api('POST', '/api/workspaces', { path: dir });
  assert.equal(ws.settings.envMode, 'copy');

  // Mode 'none': .env must not be copied into worktree
  await ctx.api('PATCH', `/api/workspaces/${ws.id}`, { settings: { envMode: 'none' } });
  const mNone = await ctx.api('POST', '/api/missions', {
    workspaceId: ws.id,
    mode: 'single',
    goal: 'Check env none [[write:a.txt|ok]]',
  });
  const doneNone = await ctx.until((s) => {
    const m = s.missions.find((x) => x.id === mNone.id);
    return m?.status === 'review' ? m : null;
  }, 'mNone review');
  assert.equal(fs.existsSync(path.join(doneNone.worktree.path, '.env')), false);

  // Mode 'example': .env in worktree comes from .env.example
  await ctx.api('PATCH', `/api/workspaces/${ws.id}`, { settings: { envMode: 'example' } });
  const mEx = await ctx.api('POST', '/api/missions', {
    workspaceId: ws.id,
    mode: 'single',
    goal: 'Check env example [[write:b.txt|ok]]',
  });
  const doneEx = await ctx.until((s) => {
    const m = s.missions.find((x) => x.id === mEx.id);
    return m?.status === 'review' ? m : null;
  }, 'mEx review');
  assert.equal(fs.readFileSync(path.join(doneEx.worktree.path, '.env'), 'utf8').trim(), 'SECRET_KEY=example-placeholder');
});

test('A4: blocks auto-merge when task edits outside thread.scope and merges after approve', async () => {
  const dir = ctx.makeRepo('scope-repo');
  const ws = await ctx.api('POST', '/api/workspaces', { path: dir });
  const thread = await ctx.api('POST', '/api/threads', { workspaceId: ws.id, title: 'Frontend only', scope: ['src/ui'] });

  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: ws.id,
    threadId: thread.id,
    mode: 'manual',
    title: 'Scope test',
    goal: 'Edit outside scope',
    tasks: [
      { key: 'edit', title: 'Edit backend file', role: 'build', tier: 'medium', brief: 'Write outside [[write:server/secret.js|1]]', files: ['server/secret.js'] },
    ],
  });

  const reviewTask = await ctx.until((s) => {
    const t = s.tasks.find((x) => x.missionId === mission.id);
    return t?.status === 'review' && t.needs?.type === 'scope' ? t : null;
  }, 'task held for scope review');
  assert.deepEqual(reviewTask.needs.files, ['server/secret.js']);
  assert.equal(reviewTask.merged, false);

  await ctx.api('POST', `/api/tasks/${reviewTask.id}/approve`);
  const mergedMission = await ctx.until((s) => {
    const m = s.missions.find((x) => x.id === mission.id);
    const t = s.tasks.find((x) => x.id === reviewTask.id);
    return m?.status === 'review' && t?.status === 'done' && t.merged && t.scopeApproved ? m : null;
  }, 'mission ready after scope approve');
  assert.equal(mergedMission.status, 'review');
});

test('B1: WORKBOARD_STALL_MS flags silent run and clears stalledAt on new activity', async () => {
  const prevStall = process.env.WORKBOARD_STALL_MS;
  process.env.WORKBOARD_STALL_MS = '120';
  try {
    const dir = ctx.makeRepo('stall-repo');
    const ws = await ctx.api('POST', '/api/workspaces', { path: dir });
    const mission = await ctx.api('POST', '/api/missions', {
      workspaceId: ws.id,
      mode: 'single',
      goal: 'Slow task [[slow:450]] [[write:slow.txt|done]]',
    });

    const stalledRun = await ctx.until((s) => s.runs.find((r) => r.missionId === mission.id && r.stalledAt), 'run flagged stalled');
    assert.ok(stalledRun.stalledAt);

    const finished = await ctx.until((s) => {
      const m = s.missions.find((x) => x.id === mission.id);
      const r = s.runs.find((x) => x.id === stalledRun.id);
      return m?.status === 'review' && r?.status === 'done' ? r : null;
    }, 'stalled run finished');
    assert.equal(finished.stalledAt, null);
  } finally {
    if (prevStall === undefined) delete process.env.WORKBOARD_STALL_MS;
    else process.env.WORKBOARD_STALL_MS = prevStall;
  }
});

test('B2: resolve-merge resolves real base-branch conflict in worktree and allows clean merge', async () => {
  const dir = ctx.makeRepo('conflict-repo');
  fs.writeFileSync(path.join(dir, 'shared.txt'), 'line 1\nbase line\nline 3\n');
  gitSync(dir, 'add', 'shared.txt');
  gitSync(dir, 'commit', '-qm', 'add shared');

  const ws = await ctx.api('POST', '/api/workspaces', { path: dir });
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: ws.id,
    mode: 'single',
    goal: 'Update shared [[write:shared.txt|line 1\\nmission line\\nline 3\\n]]',
  });
  await ctx.until((s) => s.missions.find((m) => m.id === mission.id && m.status === 'review'), 'mission in review');

  // Commit conflicting change on main
  fs.writeFileSync(path.join(dir, 'shared.txt'), 'line 1\nmain line\nline 3\n');
  gitSync(dir, 'add', 'shared.txt');
  gitSync(dir, 'commit', '-qm', 'conflicting main edit');

  await assert.rejects(() => ctx.api('POST', `/api/missions/${mission.id}/merge`), (err) => err.status === 409);
  const afterFail = await ctx.api('GET', `/api/missions/${mission.id}`);
  assert.ok(afterFail.mission.mergeConflict);
  assert.deepEqual(afterFail.mission.mergeConflict.files, ['shared.txt']);

  // Resolve via agent in mission worktree
  await ctx.api('POST', `/api/missions/${mission.id}/resolve-merge`);
  const resolved = await ctx.until((s) => {
    const m = s.missions.find((x) => x.id === mission.id);
    return m?.status === 'review' && m.mergeConflict === null && Array.isArray(m.finalMergeCheck) ? m : null;
  }, 'conflict resolved back to review');
  assert.equal(resolved.status, 'review');
  assert.equal(resolved.mergeConflict, null);
  assert.ok(resolved.finalMergeCheck.length > 0);

  // Final merge succeeds cleanly
  const merged = await ctx.api('POST', `/api/missions/${mission.id}/merge`);
  assert.equal(merged.status, 'done');
  assert.equal(merged.worktree.merged, true);
  const finalContent = fs.readFileSync(path.join(dir, 'shared.txt'), 'utf8');
  assert.ok(finalContent.includes('mission line'));
  assert.ok(finalContent.includes('main line'));
});

test('C1: pre-existing failing check does not block direct handover, new regression does', async () => {
  const dir = ctx.makeRepo('baseline-repo');
  fs.writeFileSync(
    path.join(dir, 'check.mjs'),
    `import fs from 'node:fs';
console.error('AssertionError: pre-existing broken test');
if (fs.existsSync('regression.txt')) console.error('TypeError: brand new regression');
process.exit(1);
`,
  );
  gitSync(dir, 'add', 'check.mjs');
  gitSync(dir, 'commit', '-qm', 'add failing check');

  const ws = await ctx.api('POST', '/api/workspaces', { path: dir });
  await ctx.api('PATCH', `/api/workspaces/${ws.id}`, {
    settings: { handover: 'direct', checks: ['node check.mjs'], autoCheck: true },
  });

  // Mission 1: only pre-existing failure -> delivers automatically (status 'done')
  const m1 = await ctx.api('POST', '/api/missions', {
    workspaceId: ws.id,
    mode: 'single',
    goal: 'Safe change [[write:safe.txt|ok]]',
  });
  const done1 = await ctx.until((s) => {
    const m = s.missions.find((x) => x.id === m1.id);
    return m?.status === 'done' && m.checks && !m.checks.running ? m : null;
  }, 'm1 delivered despite pre-existing error');
  assert.equal(done1.checks.results[0].baseline.preExistingOnly, true);
  assert.equal(fs.existsSync(path.join(dir, 'safe.txt')), true);

  // Mission 2: introduces new regression -> held in 'review'
  const m2 = await ctx.api('POST', '/api/missions', {
    workspaceId: ws.id,
    mode: 'single',
    goal: 'Regression change [[write:regression.txt|bad]]',
  });
  const held2 = await ctx.until((s) => {
    const m = s.missions.find((x) => x.id === m2.id);
    return m?.status === 'review' && m.checks && !m.checks.running ? m : null;
  }, 'm2 held due to new regression');
  assert.equal(held2.checks.results[0].baseline.regression, true);
  assert.equal(held2.checks.results[0].baseline.preExistingOnly, false);
});

test('C2 & C4: quickChecks sends task back without leader run and log buffer keeps first error', async () => {
  const dir = ctx.makeRepo('quick-repo');
  fs.writeFileSync(
    path.join(dir, 'quick.mjs'),
    `import fs from 'node:fs';
if (!fs.existsSync('fixed.txt')) {
  console.error('FIRST_UNIQUE_ERROR: missing fixed.txt');
  for (let i = 0; i < 400; i++) console.log('padding-line-' + i + '-' + 'x'.repeat(25));
  console.error('TAIL_MARKER: end of output');
  process.exit(1);
}
console.log('quick ok');
`,
  );
  gitSync(dir, 'add', 'quick.mjs');
  gitSync(dir, 'commit', '-qm', 'add quick check');

  const ws = await ctx.api('POST', '/api/workspaces', { path: dir });
  await ctx.api('PATCH', `/api/workspaces/${ws.id}`, {
    settings: { quickChecks: ['node quick.mjs'], autoQuickCheck: true },
  });

  const m = await ctx.api('POST', '/api/missions', {
    workspaceId: ws.id,
    mode: 'single',
    goal: 'Create other file [[write:other.txt|1]]',
  });
  const blockedTask = await ctx.until((s) => {
    const t = s.tasks.find((x) => x.missionId === m.id);
    return t?.status === 'blocked' ? t : null;
  }, 'task blocked after quickCheck repeated failure');

  assert.equal(blockedTask.quickChecks.ok, false);
  assert.equal(blockedTask.needs.type, 'rejected');
  // C4: output > 8000 chars preserved BOTH first error and tail
  const out = blockedTask.quickChecks.results[0].output;
  assert.ok(out.length <= 8000);
  assert.ok(out.includes('FIRST_UNIQUE_ERROR'), 'first error must be preserved');
  assert.ok(out.includes('TAIL_MARKER'), 'tail must be preserved');

  // Confirm no leader 'check' run was ever started
  const snap = await ctx.snapshot();
  const checkRuns = snap.runs.filter((r) => r.missionId === m.id && r.kind === 'check');
  assert.equal(checkRuns.length, 0);
});

test('C3: stops early when leader repeats same fix verdict across rounds', async () => {
  await ctx.api('PATCH', '/api/settings', { run: { reviewRounds: 4 } });
  try {
    const dir = ctx.makeRepo('repeat-repo');
    const ws = await ctx.api('POST', '/api/workspaces', { path: dir });
    const mission = await ctx.api('POST', '/api/missions', {
      workspaceId: ws.id,
      mode: 'manual',
      title: 'Repeated verdict',
      goal: 'Test repeated stop',
      review: 'task',
      tasks: [
        {
          key: 't1',
          title: 'Task 1',
          role: 'build',
          tier: 'medium',
          brief: 'Always rejected identically [[once:write:a.txt|1]] [[reject:5|AssertionError: output still wrong]]',
          files: ['a.txt'],
        },
      ],
    });
    const blocked = await ctx.until((s) => {
      const t = s.tasks.find((x) => x.missionId === mission.id);
      return t?.status === 'blocked' ? t : null;
    }, 'task stopped early by C3');
    // With reviewRounds=4, C3 stops early at round 3 (2 fix rounds) instead of running all 5 checks
    assert.equal(blocked.reviews.length, 3);
    assert.equal(blocked.needs.type, 'rejected');
  } finally {
    await ctx.api('PATCH', '/api/settings', { run: { reviewRounds: 2 } });
  }
});

test('C5: riskPaths escalates per-task review even when mission review is mission-only', async () => {
  const dir = ctx.makeRepo('risk-repo');
  const ws = await ctx.api('POST', '/api/workspaces', { path: dir });
  await ctx.api('PATCH', `/api/workspaces/${ws.id}`, { settings: { riskPaths: ['src/auth/**'] } });

  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: ws.id,
    mode: 'manual',
    title: 'Risk escalation',
    goal: 'Touch auth',
    review: 'mission',
    tasks: [
      { key: 'auth', title: 'Auth change', role: 'build', tier: 'medium', brief: 'Edit auth [[write:src/auth/login.js|ok]]', files: ['src/auth/login.js'] },
    ],
  });
  await ctx.until((s) => s.missions.find((m) => m.id === mission.id && m.status === 'review'), 'risk mission review');
  const snap = await ctx.snapshot();
  const checkRuns = snap.runs.filter((r) => r.missionId === mission.id && r.kind === 'check');
  assert.ok(checkRuns.length >= 1, 'per-task check must run for high-risk path');
});

test('D3: maxTokensPerMission pauses mission when budget exceeded and resumes when raised', async () => {
  await ctx.api('PATCH', '/api/settings', { run: { maxConcurrent: 1 } });
  try {
    const dir = ctx.makeRepo('budget-repo');
    const ws = await ctx.api('POST', '/api/workspaces', { path: dir });

    const mission = await ctx.api('POST', '/api/missions', {
      workspaceId: ws.id,
      mode: 'manual',
      title: 'Budget cap',
      goal: 'Two tasks',
      maxTokens: 5000,
      tasks: [
        { key: 't1', title: 'Heavy burn', role: 'build', tier: 'medium', brief: 'Burn tokens [[burn:10000]] [[write:a.txt|1]]', files: ['a.txt'] },
        { key: 't2', title: 'Second task', role: 'build', tier: 'medium', brief: 'Write b [[write:b.txt|2]]', files: ['b.txt'], dependsOn: ['t1'] },
      ],
    });

    const paused = await ctx.until((s) => {
      const m = s.missions.find((x) => x.id === mission.id);
      return m?.status === 'paused' && m.budgetPaused ? m : null;
    }, 'mission paused for token budget');
    assert.equal(paused.budgetPaused, true);

    await assert.rejects(() => ctx.api('POST', `/api/missions/${mission.id}/start`), (err) => err.status === 409);

    await ctx.api('PATCH', `/api/missions/${mission.id}`, { maxTokens: 500_000 });
    const snapBeforeResume = await ctx.snapshot();
    const t1 = snapBeforeResume.tasks.find((t) => t.missionId === mission.id && t.key === 't1');
    if (t1?.status === 'failed') await ctx.api('POST', `/api/tasks/${t1.id}/retry`);
    await ctx.api('POST', `/api/missions/${mission.id}/start`);
    const finished = await ctx.until((s) => s.missions.find((x) => x.id === mission.id && x.status === 'review'), 'mission resumed and finished');
    assert.equal(finished.budgetPaused, false);
  } finally {
    await ctx.api('PATCH', '/api/settings', { run: { maxConcurrent: 2 } });
  }
});

test('D4: critical-path blocker task runs before earlier-created independent task when maxConcurrent is 1', async () => {
  await ctx.api('PATCH', '/api/settings', { run: { maxConcurrent: 1 } });
  try {
    const dir = ctx.makeRepo('prio-repo');
    const ws = await ctx.api('POST', '/api/workspaces', { path: dir });

    const mission = await ctx.api('POST', '/api/missions', {
      workspaceId: ws.id,
      mode: 'manual',
      title: 'Priority test',
      goal: 'Test D4',
      tasks: [
        { key: 'leaf', title: 'Independent leaf', role: 'build', tier: 'medium', brief: 'Leaf [[write:leaf.txt|1]]', files: ['leaf.txt'] },
        { key: 'root', title: 'Blocker root', role: 'build', tier: 'medium', brief: 'Root [[write:root.txt|1]]', files: ['root.txt'] },
        { key: 'child1', title: 'Child 1', role: 'build', tier: 'medium', brief: 'C1 [[write:c1.txt|1]]', files: ['c1.txt'], dependsOn: ['root'] },
        { key: 'child2', title: 'Child 2', role: 'build', tier: 'medium', brief: 'C2 [[write:c2.txt|1]]', files: ['c2.txt'], dependsOn: ['root'] },
      ],
    });
    await ctx.until((s) => s.missions.find((m) => m.id === mission.id && m.status === 'review'), 'priority mission done');

    const snap = await ctx.snapshot();
    const byId = new Map(snap.tasks.filter((t) => t.missionId === mission.id).map((t) => [t.id, t]));
    const taskRuns = snap.runs
      .filter((r) => r.missionId === mission.id && r.kind === 'task')
      .sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
    assert.equal(byId.get(taskRuns[0].taskId).key, 'root');
  } finally {
    await ctx.api('PATCH', '/api/settings', { run: { maxConcurrent: 2 } });
  }
});

test('D6, E1, E2, E3: preset defaults, stamped project/thread memory warning, and pinned contracts', async () => {
  const dir = ctx.makeRepo('memory-repo');
  fs.writeFileSync(path.join(dir, 'src.js'), 'export const v = 1;\n');
  gitSync(dir, 'add', 'src.js');
  gitSync(dir, 'commit', '-qm', 'add src.js');

  const ws = await ctx.api('POST', '/api/workspaces', { path: dir });
  const wsUpdated = await ctx.api('PATCH', `/api/workspaces/${ws.id}`, {
    memory: 'File src.js exports v.',
  });
  assert.ok(wsUpdated.memorySha);

  fs.writeFileSync(path.join(dir, 'src.js'), 'export const v = 2;\n');
  gitSync(dir, 'add', 'src.js');
  gitSync(dir, 'commit', '-qm', 'update src.js');

  const customPlan = plan(
    [
      { key: 'w1', title: 'Worker 1', role: 'build', tier: 'medium', brief: 'Build [[write:out.txt|ok]]', files: ['out.txt'], dependsOn: [] },
    ],
    {
      contracts: 'POST /api/demo -> { ok: boolean }',
      projectNotes: 'Updated project convention from leader.',
    },
  );

  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: ws.id,
    mode: 'plan',
    preset: 'economy',
    goal: `Build feature ${customPlan}`,
  });
  assert.equal(mission.review, 'risk');
  assert.equal(mission.toolset, 'lean');

  const finished = await ctx.until((s) => s.missions.find((m) => m.id === mission.id && m.status === 'review'), 'planned mission done');
  assert.equal(finished.contracts, 'POST /api/demo -> { ok: boolean }');

  const snap = await ctx.snapshot();
  const wsAfter = snap.workspaces.find((w) => w.id === ws.id);
  assert.equal(wsAfter.memory, 'Updated project convention from leader.');
  assert.equal(wsAfter.memoryBy, 'leader');

  const msgs = ctx.claudeMessages();
  const planMsg = msgs.find((m) => m.kind === 'plan' && m.text.includes('Build feature'));
  assert.ok(planMsg.text.includes('[CẢNH BÁO GHI NHỚ CŨ]'), 'stale memory warning should be in plan prompt');
  assert.ok(planMsg.text.includes('src.js'), 'changed ref should be mentioned');
  const workMsg = msgs.find((m) => m.kind === 'work' && m.text.includes('POST /api/demo -> { ok: boolean }'));
  assert.ok(workMsg, 'pinned contract should reach worker');
});
