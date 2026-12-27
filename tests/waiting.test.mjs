// The leader's part when its provider has reached a limit: what it has not read is not merged
// unread and not handed over unread. It waits, and goes on when the limit opens or when the user
// chooses another Google account. Fake agy throughout.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, test } from 'node:test';
import { plan, setup, startMcp } from './helpers.mjs';

let ctx;
let workspace;
const ids = { may: 'machine' };

before(async () => {
  ctx = await setup({ google: true });
  workspace = await ctx.api('POST', '/api/workspaces', { path: ctx.makeRepo() });
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { routingMode: 'google' } });
  await ctx.api('POST', '/api/providers/google/check');
  for (const name of ['hai', 'ba']) {
    const login = await ctx.api('POST', '/api/google/accounts', {});
    ids[name] = (await ctx.api('POST', `/api/google/logins/${login.id}/code`, { code: `code-${name}` })).account.id;
  }
});
after(() => ctx.cleanup());

const missionOf = (snap, id) => snap.missions.find((m) => m.id === id);
const tasksOf = (snap, id) => snap.tasks.filter((t) => t.missionId === id).sort((a, b) => a.order - b.order);
const runsOf = (snap, id) => snap.runs.filter((r) => r.missionId === id);
const missionIs = (id, ...statuses) => (snap) => (statuses.includes(missionOf(snap, id)?.status) ? snap : null);
const checkWaits = (id) => (snap) => (tasksOf(snap, id).some((t) => t.pendingCheck && t.waitOn) ? snap : null);
const use = (name) => ctx.api('POST', `/api/google/accounts/${ids[name]}/use`);
const discard = (id) => ctx.api('POST', `/api/missions/${id}/discard`);
const start = (review, brief, goal = '') =>
  ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    review,
    goal: `${goal || 'Soát khi hết hạn mức'} ${plan([{ key: 'a', title: 'Một việc', role: 'build', tier: 'light', brief, files: ['a.txt', 'b.txt'], dependsOn: [] }])}`,
  });

test("a finished task waits for its leader's check, and is read once the user chooses another account", async () => {
  const mission = await start('task', 'Ghi. [[write:a.txt|1]] [[checkcut:2h|machine]]');
  let snap = await ctx.until(checkWaits(mission.id), 'the check to wait');
  let [task] = tasksOf(snap, mission.id);
  assert.equal(task.status, 'todo');
  assert.equal(task.verdict || null, null, 'nothing was accepted unread');
  assert.equal(task.merged, false);
  assert.match(task.wait, /^Chờ trưởng nhóm soát: Google \(Gemini\) đã hết hạn mức, mở lại lúc/);
  assert.equal(missionOf(snap, mission.id).status, 'running');

  await use('hai');
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the check on the other account');
  [task] = tasksOf(snap, mission.id);
  assert.equal(task.verdict.verdict, 'pass');
  assert.equal(task.merged, true);
  assert.equal(task.checkStalls, 0);
  assert.deepEqual(
    runsOf(snap, mission.id).map((r) => `${r.kind}:${r.account}:${r.failKind || r.status}`),
    ['plan:machine:done', 'task:machine:done', 'check:machine:limit', `check:${ids.hai}:done`],
    'the work itself is not done again',
  );
  await discard(mission.id);
});

test('what the user adds while the check waits goes to the agent first, and is part of what is checked', async () => {
  const mission = await start('task', 'Ghi. [[write:a.txt|1]] [[checkcut:3s|hai]]');
  let snap = await ctx.until(checkWaits(mission.id), 'the check to wait');
  const [{ id }] = tasksOf(snap, mission.id);
  await ctx.api('POST', `/api/tasks/${id}/message`, { text: 'Thêm một tệp nữa [[write:b.txt|2]] [[checkok]]' });
  snap = await ctx.snapshot();
  assert.equal(tasksOf(snap, mission.id)[0].pendingCheck, null, 'it is work again, not only a check');

  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the fix and its check');
  const [task] = tasksOf(snap, mission.id);
  const runs = runsOf(snap, mission.id);
  assert.deepEqual(runs.map((r) => `${r.kind}:${r.failKind || r.status}`), ['plan:done', 'task:done', 'check:limit', 'task:done', 'check:done']);
  assert.equal(runs[3].sessionId, runs[1].sessionId, 'in the conversation that did the work');
  assert.deepEqual([...task.changedFiles].sort(), ['a.txt', 'b.txt']);
  assert.equal(task.verdict.verdict, 'pass');
  await discard(mission.id);
});

test('the user can take the work without waiting for the check, one task or the whole mission', async () => {
  const one = await start('task', 'Ghi. [[write:a.txt|1]] [[checkcut:1h|hai]]');
  let snap = await ctx.until(checkWaits(one.id), 'the check to wait');
  await ctx.api('POST', `/api/tasks/${tasksOf(snap, one.id)[0].id}/approve`);
  snap = await ctx.until(missionIs(one.id, 'review', 'done'), 'the work taken as it is');
  let [task] = tasksOf(snap, one.id);
  assert.equal(task.merged, true);
  assert.equal(task.verdict.verdict, 'unchecked');
  assert.equal(runsOf(snap, one.id).filter((r) => r.kind === 'task').length, 1);
  await discard(one.id);

  await use('ba');
  const all = await start('task', 'Ghi. [[write:a.txt|1]] [[checkcut:3s|ba]]');
  await ctx.until(checkWaits(all.id), 'the check to wait');
  await ctx.api('PATCH', `/api/missions/${all.id}`, { review: 'off' });
  snap = await ctx.until(missionIs(all.id, 'review', 'done'), 'the mission without a check');
  [task] = tasksOf(snap, all.id);
  assert.equal(task.merged, true);
  assert.equal(runsOf(snap, all.id).filter((r) => r.kind === 'check').length, 1);
  await discard(all.id);
});

test('the check of the whole mission waits too, and nothing is handed over before it', async () => {
  const mission = await start('mission', 'Ghi. [[write:a.txt|1]]', 'Xong cả nhiệm vụ mới soát [[checkcut:3s|ba]]');
  let snap = await ctx.until((s) => (missionOf(s, mission.id)?.finalWait ? s : null), 'the final check to wait');
  let held = missionOf(snap, mission.id);
  assert.equal(held.status, 'running');
  assert.equal(held.finalWait.provider, 'google');
  assert.match(held.note, /^Chờ trưởng nhóm soát cả nhiệm vụ:/);
  assert.deepEqual(tasksOf(snap, mission.id).map((t) => t.status), ['done']);

  // paused and started again, it still waits, and the board still says so
  await ctx.api('POST', `/api/missions/${mission.id}/pause`);
  await ctx.api('POST', `/api/missions/${mission.id}/start`);
  snap = await ctx.until((s) => (missionOf(s, mission.id)?.finalWait ? s : null), 'the final check to wait again');
  held = missionOf(snap, mission.id);
  assert.match(held.note, /^Chờ trưởng nhóm soát cả nhiệm vụ:/);

  // work the user adds comes first, then the check
  await ctx.api('POST', `/api/tasks/${tasksOf(snap, mission.id)[0].id}/message`, { text: 'Thêm nữa [[write:b.txt|2]]' });
  await ctx.api('PATCH', `/api/missions/${mission.id}`, { review: 'off' });
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the mission handed over');
  held = missionOf(snap, mission.id);
  assert.equal(held.finalWait, null);
  assert.equal(held.note, null);
  assert.deepEqual([...tasksOf(snap, mission.id)[0].changedFiles].sort(), ['a.txt', 'b.txt']);
  await discard(mission.id);
});

test('a plan waits for a lost sign-in as it does for a limit', async () => {
  await ctx.until((s) => (s.providers.google.available.groups.gemini.ok ? s : null), 'the account in use to open');
  fs.rmSync(process.env.FAKE_AGY_MACHINE);
  // chosen while it was still signed in, and signed out behind the board's back
  fs.writeFileSync(process.env.FAKE_AGY_MACHINE, JSON.stringify({ email: 'may@example.com' }));
  const login = await ctx.api('POST', '/api/google/accounts', {});
  ids.bon = (await ctx.api('POST', `/api/google/logins/${login.id}/code`, { code: 'code-bon' })).account.id;
  await use('bon');
  fs.rmSync(`${process.env.WORKBOARD_HOME}/google/${ids.bon}/home/.gemini/antigravity-cli/fake-token.json`);

  const mission = await start('off', 'Ghi. [[write:a.txt|1]]', 'Mất đăng nhập');
  let snap = await ctx.until((s) => (missionOf(s, mission.id)?.planWait ? s : null), 'the plan to wait');
  const held = missionOf(snap, mission.id);
  assert.equal(held.status, 'draft');
  assert.equal(held.planWait.until, null);
  assert.match(held.note, /^Chờ để lập kế hoạch: Tài khoản 4 \(bon@example\.com\) chưa đăng nhập Google\. Trưởng nhóm tự lập khi Google nhận việc lại\.$/);

  await use('ba');
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the plan on the account chosen');
  assert.deepEqual(tasksOf(snap, mission.id).map((t) => t.status), ['done']);
  await discard(mission.id);
});

test('a chat session hears once that work waits for Google, says which account has room, and changes it when asked', async () => {
  const mcp = startMcp(ctx.app.port);
  const task = (brief) => plan([{ key: 'a', title: 'Một việc', role: 'build', tier: 'light', brief, files: ['a.txt'], dependsOn: [] }]);
  try {
    await ctx.api('PATCH', `/api/google/accounts/${ids.ba}`, { label: 'Phụ' });
    await use('may'); // past its limit for two hours since the first test
    const first = await mcp.tool('delegate', { workspace_path: workspace.path, request: `Ghi tệp ${task('Ghi. [[write:a.txt|1]]')}`, leader_review: 'off' });
    const on = first.waiting_for_provider;
    assert.equal(first.mission.status, 'draft');
    assert.equal(on.provider, 'google');
    assert.equal(on.quota, 'gemini_models');
    assert.equal(on.account_in_use, 'Tài khoản 1 (may@example.com)');
    assert.match(on.opens_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d[+-]\d\d:\d\d$/);
    assert.deepEqual(on.accounts_with_room, [{ id: ids.ba, account: 'Phụ (ba@example.com)', used_percent: on.accounts_with_room[0].used_percent }], 'not the one at its limit, nor the one signed out');
    assert.match(first.next, /^Nothing runs now: the plan waits for Google\. It goes on by itself at .*google_accounts use.*never switch accounts on your own/);

    // Said already: the next call is a wait like any other.
    const from = Date.now();
    let view = await mcp.tool('wait', { mission_id: first.mission.id, timeout_sec: 5 });
    assert.ok(Date.now() - from > 4000, 'it does not come back at once a second time');
    assert.equal(view.waiting_for_provider.provider, 'google');

    const used = await mcp.tool('google_accounts', { action: 'use', account: 'phụ' });
    assert.equal(used.in_use, 'Phụ (ba@example.com)');
    assert.match(used.next, /goes on with this account now/);
    view = await mcp.tool('wait', { mission_id: first.mission.id, timeout_sec: 50 });
    assert.equal(view.mission.status, 'review');
    assert.equal(view.waiting_for_provider, undefined);
    await discard(first.mission.id);

    // A stand that begins while the session waits brings it back, though nothing failed.
    const second = await mcp.tool('delegate', { workspace_path: workspace.path, request: `Ghi tệp ${task('Ghi. [[write:a.txt|2]] [[checkcut:2h|ba]]')}`, leader_review: 'task' });
    assert.equal(second.waiting_for_provider, undefined);
    view = await mcp.tool('wait', { mission_id: second.mission.id, timeout_sec: 50 });
    assert.equal(view.waiting_for_provider.account_in_use, 'Phụ (ba@example.com)');
    assert.deepEqual(view.waiting_for_provider.accounts_with_room, []);
    assert.match(view.next, /^Nothing runs now: the team leader's check of a waits for Google\..*add another Google account/);
    const [held] = view.tasks;
    assert.equal(held.status, 'todo');
    assert.match(held.work, /^finished/);
    assert.equal(held.doing, undefined, 'nobody is checking it now');

    await mcp.tool('task_action', { task_id: held.id, action: 'approve' });
    view = await mcp.tool('wait', { mission_id: second.mission.id, timeout_sec: 50 });
    assert.equal(view.mission.status, 'review');
    assert.equal(view.tasks[0].leader_verdict.verdict, 'unchecked');
    await discard(second.mission.id);
  } finally {
    mcp.child.kill();
  }
});

test('a chat session adds an account, signs one in again and tries one, without seeing a code', async () => {
  const mcp = startMcp(ctx.app.port);
  try {
    const added = await mcp.tool('google_accounts', { action: 'add' });
    assert.match(added.sign_in_address, /^http:\/\/127\.0\.0\.1:\d+\/api\/google\/logins\/ga_\w+\/open$/);
    const page = await fetch(added.sign_in_address, { redirect: 'manual' });
    assert.equal(page.status, 302);
    assert.match(page.headers.get('location'), /^https:\/\/accounts\.google\.com\//);
    const again = await mcp.tool('google_accounts', { action: 'add', account: '4' });
    assert.ok(again.sign_in_address.includes(`/${ids.bon}/`), 'the account that is signed out, not a new one');

    const list = await mcp.tool('google_accounts', {});
    assert.deepEqual(list.pending_sign_ins.map((p) => p.sign_in_address), [added.sign_in_address]);
    assert.equal(list.accounts.find((a) => a.id === ids.bon).sign_in_address, again.sign_in_address);
    assert.match(list.accounts.find((a) => a.id === ids.ba).limited_until.gemini_models, /^\d{4}-/);
    for (const { sign_in_address: address } of [added, again]) await ctx.api('DELETE', `/api/google/logins/${address.split('/').at(-2)}`);

    const tried = await mcp.tool('google_accounts', { action: 'try', account: 'Tài khoản 2' });
    assert.equal(tried.ok, true);
    assert.equal(tried.account, 'Tài khoản 2 (hai@example.com)', 'by the number the board shows');
    assert.equal(tried.google.accounts.find((a) => a.id === ids.hai).trial_run, 'work runs on it');
    await assert.rejects(() => mcp.tool('google_accounts', { action: 'use', account: 'bon@example.com' }), /Tài khoản 4 \(bon@example\.com\) chưa đăng nhập/);
    for (const account of ['0', 'tk 9', 'tài khoản']) await assert.rejects(() => mcp.tool('google_accounts', { action: 'use', account }), /No Google account/);
  } finally {
    mcp.child.kill();
  }
});
