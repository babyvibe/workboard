// Claude as Claude Code is signed in on this machine: what the board knows about that account, and
// what happens to work when it reaches its limit or loses its sign-in. The fake CLI throughout.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setup } from './helpers.mjs';

let ctx;
let workspace;

before(async () => {
  ctx = await setup();
  workspace = await ctx.api('POST', '/api/workspaces', { path: ctx.makeRepo() });
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { routingMode: 'claude' } });
});
after(async () => {
  delete process.env.FAKE_CLAUDE_EMAIL;
  delete process.env.FAKE_CLAUDE_LOGGED_OUT;
  await ctx.cleanup();
});

const claude = async () => (await ctx.snapshot()).providers.claude;
const check = () => ctx.api('POST', '/api/providers/claude/check');
const taskOf = (snap, missionId) => snap.tasks.find((t) => t.missionId === missionId);
const runsOf = (snap, taskId) => snap.runs.filter((r) => r.taskId === taskId).sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
const missionIs = (id, ...statuses) => (snap) => (statuses.includes(snap.missions.find((m) => m.id === id)?.status) ? snap : null);
const waits = (id) => (snap) => (taskOf(snap, id)?.waitOn ? snap : null);
const single = (goal) => ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal, mode: 'single', review: 'off' });
const discard = (id) => ctx.api('POST', `/api/missions/${id}/discard`);

test('the board shows the account Claude Code is signed in to, and what runs report about its limits', async () => {
  await check();
  let c = await claude();
  assert.deepEqual([c.connected, c.email, c.plan, c.available.ok], [true, 'fake@example.com', 'max', true]);
  assert.deepEqual(c.windows, [{ kind: 'five_hour', known: false }, { kind: 'seven_day', known: false }], 'nothing measured yet, and it says so');
  assert.equal(c.usedPercent, null);
  assert.equal(c.accounts, undefined, 'one account: the one Claude Code is signed in to');

  const mission = await single('Ghi tệp. [[write:hello.txt|xin chào]]');
  await ctx.until(missionIs(mission.id, 'review', 'done'), 'a run that reports the windows');
  c = await claude();
  assert.deepEqual(c.windows.map((w) => [w.kind, w.percent]), [['five_hour', 10], ['seven_day', 35]]);
  assert.equal(c.usedPercent, 35, 'the fullest window counts');
  assert.ok(c.quotaAt > Date.now() - 60_000);
  await discard(mission.id);
});

test('a task cut off by the limit waits, keeps what it did, and goes on in its own session when the limit opens', async () => {
  const mission = await single('Ghi hai tệp. [[write:one.txt|1]] [[limit:5s]] [[write:two.txt|2]]');
  let snap = await ctx.until(waits(mission.id), 'the task to wait for the limit');
  let task = taskOf(snap, mission.id);
  assert.equal(task.status, 'todo');
  assert.equal(task.error, null, 'a limit is not a failure');
  assert.equal(task.waitOn.provider, 'claude');
  assert.match(task.wait, /^Chờ: Claude đã chạm giới hạn, mở lại lúc \d\d:\d\d/);
  assert.deepEqual(task.changedFiles, ['one.txt'], 'what it did so far is kept');
  assert.equal(snap.providers.claude.available.ok, false);

  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the task to go on when the limit opens');
  task = taskOf(snap, mission.id);
  assert.equal(task.status, 'done');
  assert.equal(task.halted, null);
  const runs = runsOf(snap, task.id);
  assert.deepEqual(runs.map((r) => r.failKind || r.status), ['limit', 'done']);
  assert.equal(runs[1].resumed, true);
  assert.equal(runs[1].sessionId, runs[0].sessionId);
  assert.equal(snap.providers.claude.limitedUntil, null);
  await discard(mission.id);
});

test('a sign-in that is gone keeps the work waiting until Claude Code is signed in again', async () => {
  process.env.FAKE_CLAUDE_LOGGED_OUT = '1';
  const mission = await single('Ghi một tệp. [[write:a.txt|1]] [[claudeauth]]');
  let snap = await ctx.until(waits(mission.id), 'the task to wait for a sign-in');
  assert.match(taskOf(snap, mission.id).wait, /^Chờ: Claude Code chưa đăng nhập/);
  await check();
  let c = await claude();
  assert.deepEqual([c.connected, c.available.reason], [false, 'Claude Code chưa đăng nhập']);
  assert.match(c.lastError, /chưa đăng nhập trên máy này/);
  assert.equal(runsOf(await ctx.snapshot(), taskOf(snap, mission.id).id).length, 1, 'nothing is started on an account that is signed out');

  // Signed in again in a terminal, and the board reads it again.
  delete process.env.FAKE_CLAUDE_LOGGED_OUT;
  await check();
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the task to go on');
  const runs = runsOf(snap, taskOf(snap, mission.id).id);
  assert.deepEqual(runs.map((r) => r.failKind || r.status), ['auth', 'done']);
  assert.equal(runs[1].sessionId, runs[0].sessionId, 'in the session it was in');
  assert.deepEqual(taskOf(snap, mission.id).changedFiles, ['a.txt']);
  c = snap.providers.claude;
  assert.deepEqual([c.connected, c.lastError], [true, null]);
  await discard(mission.id);
});

test('another account than before starts with nothing measured', async () => {
  assert.equal((await claude()).usedPercent, 35);
  process.env.FAKE_CLAUDE_EMAIL = 'khac@example.com';
  await check();
  const c = await claude();
  assert.equal(c.email, 'khac@example.com');
  assert.equal(c.usedPercent, null);
  assert.deepEqual(c.windows.map((w) => w.known), [false, false]);
});

test('switched off in the settings, Claude is not in the team', async () => {
  await ctx.api('PATCH', '/api/settings', { providers: { claude: { enabled: false } } });
  const c = await claude();
  assert.deepEqual([c.enabled, c.available.ok, c.available.off], [false, false, true]);
  await ctx.api('PATCH', '/api/settings', { providers: { claude: { enabled: true } } });
  assert.equal((await claude()).available.ok, true);
});
