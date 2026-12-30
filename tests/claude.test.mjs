// Several Claude seats on one machine, with the fake Claude Code CLI in place of the real one.
// Work that a limit cuts off waits and goes on when the limit opens or when the user chooses
// another account; with Tự chuyển on it moves to the account that has room by itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setup } from './helpers.mjs';

let ctx;
let workspace;
let claude;
let second;
const told = [];

before(async () => {
  ctx = await setup();
  claude = await import('../src/claudeAccounts.mjs');
  const { bus } = await import('../src/store.mjs');
  bus.on('notify', (n) => told.push(n));
  const machine = process.env.CLAUDE_CONFIG_DIR;
  fs.mkdirSync(path.join(machine, 'skills', 'one'), { recursive: true });
  fs.writeFileSync(path.join(machine, 'skills', 'one', 'SKILL.md'), 'skill');
  fs.writeFileSync(path.join(machine, 'CLAUDE.md'), 'Luôn trả lời tiếng Việt');
  fs.writeFileSync(
    path.join(machine, '.claude.json'),
    JSON.stringify({ mcpServers: { workboard: { command: 'node', args: ['server.mjs'] } }, projects: {} }),
  );
  workspace = await ctx.api('POST', '/api/workspaces', { path: ctx.makeRepo() });
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { routingMode: 'claude' } });
  await ctx.api('POST', '/api/providers/claude/check');
  const login = await ctx.api('POST', '/api/claude/accounts', {});
  second = (await ctx.api('POST', `/api/claude/logins/${login.id}/code`, { code: 'code-hai' })).account.id;
  await ctx.until((s) => s.providers.claude.accounts.find((a) => a.id === second)?.trial?.ok, 'the trial run on the second account', 30_000);
});
after(() => ctx.cleanup());

const home = (...parts) => path.join(process.env.WORKBOARD_HOME, ...parts);
const configOf = (id) => (id === 'machine' ? process.env.CLAUDE_CONFIG_DIR : home('claude', id, 'home'));
const credsOf = (id) => path.join(configOf(id), '.credentials.json');
const taskOf = (snap, missionId) => snap.tasks.find((t) => t.missionId === missionId);
const runsOf = (snap, taskId) => snap.runs.filter((r) => r.taskId === taskId).sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
const missionIs = (id, ...statuses) => (snap) => (statuses.includes(snap.missions.find((m) => m.id === id)?.status) ? snap : null);
const waits = (id) => (snap) => (taskOf(snap, id)?.waitOn ? snap : null);
const single = (goal) => ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal, mode: 'single', review: 'off' });
const use = (id) => ctx.api('POST', `/api/claude/accounts/${id}/use`);
const discard = (id) => ctx.api('POST', `/api/missions/${id}/discard`);
const resetMachine = () => Object.assign(claude.accountById('machine'), { limitedUntil: null, limitAt: 0 });
const refresh = (id) => ctx.api('POST', `/api/claude/accounts/${id}/refresh`);

test('a second account is added in a folder of its own, shares the setup, and is tried once', async () => {
  const snap = await ctx.snapshot();
  const [machine, hai] = snap.providers.claude.accounts;
  assert.deepEqual([machine.name, hai.name], ['Tài khoản 1', 'Tài khoản 2'], 'told apart by more than an address');
  assert.equal(hai.trial.ok, true);
  assert.equal(hai.trying, false);
  assert.equal(machine.active, true, 'adding an account does not choose it');

  const at = (...parts) => path.join(configOf(second), ...parts);
  assert.ok(fs.existsSync(at('.credentials.json')), 'its sign-in is its own');
  assert.ok(fs.lstatSync(at('skills')).isSymbolicLink(), 'skills are linked from the machine');
  assert.equal(fs.readFileSync(at('skills', 'one', 'SKILL.md'), 'utf8'), 'skill');
  assert.equal(fs.readFileSync(at('CLAUDE.md'), 'utf8'), 'Luôn trả lời tiếng Việt');
  assert.equal(fs.existsSync(path.join(process.env.CLAUDE_CONFIG_DIR, '.credentials.json')), false, 'the machine was not signed in as the new account');
  const meta = JSON.parse(fs.readFileSync(at('.claude.json'), 'utf8'));
  assert.ok(meta.mcpServers.workboard, 'the user MCP servers are shared');
  assert.equal(meta.oauthAccount.emailAddress, 'hai@example.com', 'the new account has its own identity');
});

test('a task cut off by the limit waits, then goes on in its own session on the same account', async () => {
  resetMachine();
  await use('machine');
  const mission = await single('Ghi hai tệp. [[write:one.txt|1]] [[limit:machine]] [[write:two.txt|2]]');
  let snap = await ctx.until(waits(mission.id), 'the task to wait for the limit');
  let task = taskOf(snap, mission.id);
  assert.equal(task.status, 'todo');
  assert.equal(task.error, null, 'a limit is not a failure');
  assert.equal(task.waitOn.provider, 'claude');
  assert.match(task.wait, /^Chờ: Claude đã chạm giới hạn, mở lại lúc \d\d:\d\d/);
  assert.deepEqual(task.changedFiles, ['one.txt'], 'what it did so far is kept');

  resetMachine();
  await refresh('machine');
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the task to go on when the limit opens');
  task = taskOf(snap, mission.id);
  assert.equal(task.status, 'done');
  assert.equal(task.halted, null);
  const runs = runsOf(snap, task.id);
  assert.deepEqual(runs.map((r) => `${r.account}:${r.failKind || r.status}`), ['machine:limit', 'machine:done']);
  assert.equal(runs[1].resumed, true);
  assert.equal(runs[1].sessionId, runs[0].sessionId);
  await discard(mission.id);
});

test('choosing the other account carries the work on at once, in a new session', async () => {
  resetMachine();
  await use('machine');
  const mission = await single('Ghi hai tệp nữa. [[write:one.txt|1]] [[limit:machine]] [[write:two.txt|2]]');
  let snap = await ctx.until(waits(mission.id), 'the task to wait for the limit');
  const taskId = taskOf(snap, mission.id).id;
  assert.equal(runsOf(snap, taskId).length, 1);

  await use(second);
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the task on the other account');
  const runs = runsOf(snap, taskId);
  assert.deepEqual(runs.map((r) => `${r.account}:${r.failKind || r.status}`), ['machine:limit', `${second}:done`]);
  assert.equal(runs[1].resumed, false, 'a session cannot move between accounts');
  assert.deepEqual([...taskOf(snap, mission.id).changedFiles].sort(), ['one.txt', 'two.txt']);
  assert.equal(snap.providers.claude.active, second);
  await discard(mission.id);
});

test('with Tự chuyển on, a task cut off goes on at once on the account that has room', async () => {
  resetMachine();
  await use('machine');
  await ctx.api('PATCH', '/api/settings', { providers: { claude: { autoSwitch: true } } });
  told.length = 0;
  const mission = await single('Ghi hai tệp bằng hai tài khoản. [[write:one.txt|1]] [[limit:machine]] [[write:two.txt|2]]');
  const snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the task on the other account', 60_000);
  const task = taskOf(snap, mission.id);
  assert.deepEqual([...task.changedFiles].sort(), ['one.txt', 'two.txt']);
  assert.equal(task.halted, null);
  assert.equal(snap.providers.claude.active, second);
  assert.match(snap.providers.claude.switched.text, /^Tài khoản 1 hết hạn mức Claude tới \d\d:\d\d.*, việc Claude chuyển sang Tài khoản 2$/);
  assert.deepEqual(
    told.filter((n) => ['account', 'limit', 'failed', 'attention'].includes(n.kind)).map((n) => `${n.kind}: ${n.title}`),
    ['account: Đã chuyển tài khoản Claude'],
  );
  await ctx.api('PATCH', '/api/settings', { providers: { claude: { autoSwitch: false } } });
  await discard(mission.id);
});

test('when every account is full, work waits and goes on with the first one that opens', async () => {
  resetMachine();
  await use('machine');
  await ctx.api('PATCH', '/api/settings', { providers: { claude: { autoSwitch: true } } });
  Object.assign(claude.accountById('machine'), { limitedUntil: Date.now() + 3600_000, limitAt: Date.now() });
  Object.assign(claude.accountById(second), { limitedUntil: Date.now() + 7200_000, limitAt: Date.now() });
  await refresh('machine');
  const mission = await single('Ghi một tệp khi mọi tài khoản đã hết hạn mức. [[write:waited.txt|ok]]');
  let snap = await ctx.until(waits(mission.id), 'the task to wait for every account');
  let task = taskOf(snap, mission.id);
  assert.match(task.wait, /^Chờ: Claude đã hết hạn mức ở cả 2 tài khoản, sớm nhất mở lại lúc \d\d:\d\d/);
  assert.equal(snap.providers.claude.available.spare, undefined);
  assert.equal(snap.providers.claude.accounts.find((a) => a.id === second).limited.claude > Date.now(), true);

  resetMachine();
  await refresh('machine');
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the task when the first account opens');
  task = taskOf(snap, mission.id);
  assert.equal(task.status, 'done');
  assert.equal(snap.providers.claude.active, 'machine');
  await ctx.api('PATCH', '/api/settings', { providers: { claude: { autoSwitch: false } } });
  await discard(mission.id);
});

test('an account that lost its sign-in is not chosen, and signing in again restores it', async () => {
  resetMachine();
  await use('machine');
  fs.rmSync(credsOf(second));
  await assert.rejects(use(second), (error) => error.status === 409 && /chưa đăng nhập/.test(error.message));
  assert.equal((await ctx.snapshot()).providers.claude.active, 'machine');

  const login = await ctx.api('POST', '/api/claude/accounts', { account: second });
  assert.equal(login.id, second);
  const pending = (await ctx.snapshot()).providers.claude.accounts.find((a) => a.id === second);
  assert.match(pending.signingIn.open, new RegExp(`/api/claude/logins/${second}/open$`));
  const res = await fetch(`${ctx.app.url}${pending.signingIn.open}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  await ctx.api('POST', `/api/claude/logins/${second}/code`, { code: 'code-hai' });
  assert.equal((await ctx.snapshot()).providers.claude.accounts.find((a) => a.id === second).signedIn, true);
  await use(second);
  assert.equal((await ctx.snapshot()).providers.claude.active, second);
});

test('removing an added account signs it out and leaves the machine setup in place', async () => {
  await use('machine');
  const removed = await ctx.api('DELETE', `/api/claude/accounts/${second}`);
  assert.deepEqual(removed.accounts.map((a) => a.id), ['machine']);
  assert.equal(fs.existsSync(path.join(home('claude'), second)), false);
  assert.equal(fs.existsSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'skills', 'one', 'SKILL.md')), true);
});

test('recordRateLimit keeps percent when utilization is omitted and sets 100 on rejected', async () => {
  const { recordRateLimit, accountById } = await import('../src/claudeAccounts.mjs');
  const futureSec = Math.floor((Date.now() + 3600_000) / 1000);
  recordRateLimit(
    {
      rateLimitType: 'five_hour',
      status: 'allowed',
      unifiedWindows: { five_hour: { status: 'allowed', utilization: 0.42, resetsAt: futureSec } },
    },
    'machine',
  );
  assert.equal(accountById('machine').limits.five_hour.percent, 42);

  // Event without utilization or unifiedWindows preserves the unexpired percent.
  recordRateLimit({ rateLimitType: 'five_hour', status: 'allowed' }, 'machine');
  assert.equal(accountById('machine').limits.five_hour.percent, 42);
  assert.equal(accountById('machine').limits.five_hour.resetsAt, futureSec * 1000);

  // Rejected without utilization records 100%.
  recordRateLimit({ rateLimitType: 'five_hour', status: 'rejected', resetsAt: futureSec }, 'machine');
  assert.equal(accountById('machine').limits.five_hour.percent, 100);
});
