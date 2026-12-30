import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'workboard-qs-'));
process.env.WORKBOARD_HOME = tmpHome;

const settingsMod = await import('../src/settings.mjs');
const promptsMod = await import('../src/prompts.mjs');
const qualityMod = await import('../src/quality.mjs');

after(() => {
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

describe('settings presets & limits (D6, D3, B1, C5)', () => {
  it('exports risk review scope and new run defaults', () => {
    assert.ok(settingsMod.REVIEW_SCOPES.includes('risk'));
    assert.equal(settingsMod.DEFAULTS.run.maxTokensPerMission, 0);
    assert.equal(settingsMod.DEFAULTS.run.stallMinutes, 10);
    assert.deepEqual(settingsMod.PRESET_IDS, ['economy', 'balanced', 'thorough']);
  });

  it('applyPreset returns cloned patch or empty object for unknown preset', () => {
    const econ = settingsMod.applyPreset('economy');
    assert.equal(econ.routing.shiftFrom, 55);
    assert.equal(econ.run.toolset, 'lean');
    assert.equal(econ.run.review, 'risk');
    assert.equal(econ.run.reviewRounds, 1);
    assert.equal(econ.run.maxTokensPerRun, 800_000);
    econ.run.toolset = 'full';
    assert.equal(settingsMod.PRESETS.economy.run.toolset, 'lean');

    assert.deepEqual(settingsMod.applyPreset('unknown'), {});
  });

  it('detectPreset identifies economy, balanced, thorough, and custom', () => {
    assert.equal(settingsMod.detectPreset(settingsMod.DEFAULTS), 'balanced');
    assert.equal(settingsMod.detectPreset(settingsMod.applyPreset('economy')), 'economy');
    assert.equal(settingsMod.detectPreset(settingsMod.applyPreset('thorough')), 'thorough');
    assert.equal(
      settingsMod.detectPreset({ routing: { shiftFrom: 63 }, run: { toolset: 'auto', review: 'mission', reviewRounds: 2 } }),
      'custom',
    );
  });

  it('updateSettings applies preset base before overrides and clamps limits', () => {
    const s1 = settingsMod.updateSettings({
      preset: 'economy',
      run: { reviewRounds: 3, maxTokensPerMission: 50_000, stallMinutes: 200 },
    });
    assert.equal(s1.routing.shiftFrom, 55);
    assert.equal(s1.run.toolset, 'lean');
    assert.equal(s1.run.review, 'risk');
    assert.equal(s1.run.reviewRounds, 3);
    assert.equal(s1.run.maxTokensPerMission, 100_000);
    assert.equal(s1.run.stallMinutes, 120);

    const s2 = settingsMod.updateSettings({ run: { maxTokensPerMission: 0, stallMinutes: 0 } });
    assert.equal(s2.run.maxTokensPerMission, 0);
    assert.equal(s2.run.stallMinutes, 0);

    const s3 = settingsMod.updateSettings({ run: { maxTokensPerMission: 500_000_000 } });
    assert.equal(s3.run.maxTokensPerMission, 200_000_000);
  });
});

describe('prompts contracts, project memory & checksBlock (E3, E1, C1, C4)', () => {
  it('schemas expose contracts and projectNotes', () => {
    assert.equal(promptsMod.PLAN_SCHEMA.properties.contracts.type, 'string');
    assert.equal(promptsMod.PLAN_SCHEMA.properties.projectNotes.type, 'string');
    assert.equal(promptsMod.FOLLOWUP_SCHEMA.properties.contracts.type, 'string');
    assert.equal(promptsMod.FOLLOWUP_SCHEMA.properties.projectNotes.type, 'string');
    assert.match(promptsMod.PLAN_RULES, /contracts/i);
  });

  it('planPrompt and followupPrompt show projectMemory separately from line notes', () => {
    const planText = promptsMod.planPrompt({
      goal: 'Test goal',
      workspace: { path: '/repo' },
      repo: { isGit: true, branch: 'main', dirty: 0 },
      entries: ['src'],
      projectMemory: 'Use ESM everywhere.',
      line: 'Line specific note.',
    });
    assert.match(planText, /PROJECT MEMORY/);
    assert.match(planText, /Use ESM everywhere\./);
    assert.match(planText, /THIS LINE OF WORK/);
    assert.match(planText, /Line specific note\./);

    const followupText = promptsMod.followupPrompt({
      mission: { title: 'M', goal: 'G' },
      tasks: [],
      text: 'Update',
      projectMemory: 'Global convention.',
      notes: 'Thread note.',
    });
    assert.match(followupText, /Project memory/i);
    assert.match(followupText, /Global convention\./);
    assert.match(followupText, /Thread note\./);
  });

  it('taskPrompt, checkPrompt, and finalPrompt pin mission.contracts', () => {
    const mission = { title: 'M', goal: 'G', contracts: 'POST /api/items -> { id, name }' };
    const task = { id: 't1', key: 't1', title: 'Task 1', role: 'build', brief: 'Do it' };
    const tPrompt = promptsMod.taskPrompt({ mission, task });
    const cPrompt = promptsMod.checkPrompt({ mission, task, diff: { files: [], patch: '' }, round: 1 });
    const fPrompt = promptsMod.finalPrompt({ mission, tasks: [task], diff: { files: [], patch: '' }, round: 1 });
    for (const text of [tPrompt, cPrompt, fPrompt]) {
      assert.match(text, /# Pinned interface & API contracts \(must match exactly\)/);
      assert.match(text, /POST \/api\/items -> \{ id, name \}/);
    }
  });

  it('checksBlock clips middle preserving first error and annotates baseline status', () => {
    const longErr = `start\n${'ok line\n'.repeat(200)}AssertionError: expected 1 to equal 2\n${'noise\n'.repeat(400)}FINAL SUMMARY LINE`;
    const block = promptsMod.checksBlock({
      results: [
        { command: 'npm test', ok: false, code: 1, output: longErr, baseline: { preExistingOnly: true, regression: false } },
        { command: 'npm run lint', ok: false, code: 1, output: 'Error: new lint issue', baseline: { preExistingOnly: false, regression: true } },
      ],
    });
    assert.match(block, /PRE-EXISTING/);
    assert.match(block, /NEW REGRESSION/);
    assert.match(block, /AssertionError: expected 1 to equal 2/);
    assert.match(block, /FINAL SUMMARY LINE/);
  });
});

describe('quality helpers (C4, C3, C1, C5, D3, D4, E2)', () => {
  it('createLogBuffer and clipCheckOutput strip ANSI and keep first error + tail', () => {
    const buf = qualityMod.createLogBuffer(8000);
    buf.push('\x1b[32mbooting...\x1b[0m\n');
    buf.push('info line\n'.repeat(400));
    buf.push('\x1b[31mTypeError: cannot read properties of undefined\x1b[0m\n');
    buf.push('tail filler\n'.repeat(900));
    buf.push('DONE_TAIL_MARKER');

    const out = buf.toString();
    assert.doesNotMatch(out, /\x1b\[/);
    assert.ok(out.length <= 8000);
    assert.match(out, /TypeError: cannot read properties of undefined/);
    assert.match(out, /đã lược phần giữa, giữ lỗi đầu tiên và đoạn cuối/);
    assert.match(out, /DONE_TAIL_MARKER/);

    const short = qualityMod.clipCheckOutput('\x1b[33mshort\x1b[0m', 1800);
    assert.equal(short, 'short');
  });

  it('errorSignature and isRepeatedFailure detect sameSha and normalized repeat errors', () => {
    const a = '2026-12-29T10:00:01Z FAIL src/foo.mjs:12:4 (142ms)\nAssertionError: expected 2 to equal 3';
    const b = '2026-12-29T10:05:44Z FAIL src/foo.mjs:99:1 (81ms)\nAssertionError: expected 2 to equal 3';
    assert.equal(qualityMod.errorSignature(a), qualityMod.errorSignature(b));
    assert.equal(qualityMod.isRepeatedFailure(a, b), true);
    assert.equal(qualityMod.isRepeatedFailure('x', 'y', { sameSha: true }), true);
    assert.equal(
      qualityMod.isRepeatedFailure('TypeError: foo is not a function', 'SyntaxError: unexpected token export'),
      false,
    );
  });

  it('compareBaselineCheck distinguishes pre-existing vs regression', () => {
    const ok = qualityMod.compareBaselineCheck({ ok: false, output: 'not ok 1 old' }, { ok: true, output: '' });
    assert.equal(ok.preExistingOnly, false);
    assert.equal(ok.regression, false);

    const same = qualityMod.compareBaselineCheck(
      { ok: false, output: 'not ok 1 - legacy failure (12ms)' },
      { ok: false, output: 'not ok 1 - legacy failure (99ms)' },
    );
    assert.equal(same.preExistingOnly, true);
    assert.equal(same.regression, false);
    assert.equal(same.newErrors.length, 0);

    const reg = qualityMod.compareBaselineCheck(
      { ok: false, output: 'not ok 1 - legacy failure' },
      { ok: false, output: 'not ok 1 - legacy failure\nnot ok 2 - brand new bug' },
    );
    assert.equal(reg.preExistingOnly, false);
    assert.equal(reg.regression, true);
    assert.ok(reg.newErrors.some((e) => e.includes('brand new bug')));
  });

  it('effectiveTaskReview and effectiveMissionReview honor risk policy', () => {
    const off = qualityMod.effectiveTaskReview({ review: 'off' }, { files: ['src/auth/login.mjs'] }, {});
    assert.deepEqual(off, { check: false, escalated: false, matchedPaths: [] });

    const escalated = qualityMod.effectiveTaskReview({ review: 'mission' }, { files: ['src/billing/charge.mjs'] }, {
      settings: { riskPaths: ['**/billing/**'] },
    });
    assert.equal(escalated.check, true);
    assert.equal(escalated.escalated, true);
    assert.deepEqual(escalated.matchedPaths, ['src/billing/charge.mjs']);

    const riskHigh = qualityMod.effectiveTaskReview({ review: 'risk' }, { files: ['src/auth/token.mjs'] }, {});
    assert.equal(riskHigh.check, true);
    assert.equal(riskHigh.escalated, true);

    const riskLow = qualityMod.effectiveTaskReview({ review: 'risk' }, { files: ['docs/readme.md'] }, {});
    assert.equal(riskLow.check, false);

    assert.equal(
      qualityMod.effectiveMissionReview({ review: 'risk' }, [{ changedFiles: ['docs/a.md', 'README.md'] }], {}),
      false,
    );
    assert.equal(
      qualityMod.effectiveMissionReview({ review: 'risk' }, [{ changedFiles: ['docs/a.md', 'src/app.mjs'] }], {}),
      true,
    );
    assert.equal(qualityMod.effectiveMissionReview({ review: 'mission' }, [], {}), true);
    assert.equal(qualityMod.effectiveMissionReview({ review: 'task' }, [], {}), false);
  });

  it('missionTokensUsed sums input, output, cacheRead, and cacheWrite', () => {
    const total = qualityMod.missionTokensUsed([
      { usage: { in: 100, out: 50, cacheRead: 20, cacheWrite: 10 } },
      { usage: { in: 200, out: 20 } },
      {},
    ]);
    assert.equal(total, 400);
  });

  it('prioritizeTasks favors closing-early tasks, then transitive dependents, depth, and order', () => {
    const tasks = [
      { key: 'leaf', status: 'todo', dependsOn: ['mid'], order: 0 },
      { key: 'mid', status: 'todo', dependsOn: ['root'], order: 1 },
      { key: 'root', status: 'todo', dependsOn: [], order: 2 },
      { key: 'side', status: 'todo', dependsOn: [], order: 3 },
      { key: 'fixing', status: 'todo', fix: 'Fix lint', dependsOn: [], order: 4 },
    ];
    const sorted = qualityMod.prioritizeTasks(tasks);
    assert.deepEqual(
      sorted.map((t) => t.key),
      ['fixing', 'root', 'mid', 'leaf', 'side'],
    );
    // Original array is untouched
    assert.equal(tasks[0].key, 'leaf');
  });

  it('formatStampedMemory detects stale references and ahead commits', () => {
    const empty = qualityMod.formatStampedMemory({ label: 'Notes', memory: '' });
    assert.deepEqual(empty, { text: '', stale: false, touchedRefs: [] });

    const fresh = qualityMod.formatStampedMemory({
      label: 'Project memory',
      memory: 'Keep helpers in src/util.mjs.',
      memorySha: 'abcdef123456',
      headSha: 'abcdef123456',
      ahead: 0,
      changedFiles: [],
    });
    assert.equal(fresh.stale, false);
    assert.match(fresh.text, /abcdef1/);

    const stale = qualityMod.formatStampedMemory({
      label: 'Project memory',
      memory: 'Keep helpers in src/util.mjs.',
      memorySha: 'abcdef123456',
      headSha: '999999988888',
      ahead: 2,
      changedFiles: ['src/util.mjs'],
    });
    assert.equal(stale.stale, true);
    assert.deepEqual(stale.touchedRefs, ['src/util.mjs']);
    assert.match(stale.text, /src\/util\.mjs/);
  });
});
