// ChatGPT (a ChatGPT Plus/Team plan through the Codex CLI) on the team, with the fake Codex
// app-server: accounts, limits, choosing an account, auto-switch and a task that writes files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setup } from './helpers.mjs';

let ctx;
let workspace;
let chatgpt;
let second;
const told = [];

before(async () => {
  ctx = await setup({ chatgpt: true });
  chatgpt = await import('../src/chatgpt.mjs');
  const { bus } = await import('../src/store.mjs');
  bus.on('notify', (n) => told.push(n));
  const machine = process.env.CODEX_HOME;
  fs.writeFileSync(path.join(machine, 'config.toml'), 'model = "gpt-6.3-astra"\n');
  fs.writeFileSync(path.join(machine, 'AGENTS.md'), 'Luôn trả lời tiếng Việt');
  fs.mkdirSync(path.join(machine, 'skills', 'one'), { recursive: true });
  fs.writeFileSync(path.join(machine, 'skills', 'one', 'SKILL.md'), 'skill');
  workspace = await ctx.api('POST', '/api/workspaces', { path: ctx.makeRepo() });
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { routingMode: 'chatgpt' } });
  await ctx.api('POST', '/api/providers/chatgpt/check');
});
after(() => ctx.cleanup());

const home = (...parts) => path.join(process.env.WORKBOARD_HOME, ...parts);
const configOf = (id) => (id === 'machine' ? process.env.CODEX_HOME : home('chatgpt', id, 'home'));
const authOf = (id) => path.join(configOf(id), 'auth.json');
const taskOf = (snap, missionId) => snap.tasks.find((t) => t.missionId === missionId);
const runsOf = (snap, missionId) => snap.runs.filter((r) => r.missionId === missionId).sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1));
const missionIs = (id, ...statuses) => (snap) => (statuses.includes(snap.missions.find((m) => m.id === id)?.status) ? snap : null);
const waits = (id) => (snap) => (taskOf(snap, id)?.waitOn ? snap : null);
const single = (goal) => ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal, mode: 'single', review: 'off' });
const use = (id) => ctx.api('POST', `/api/chatgpt/accounts/${id}/use`);
const discard = (id) => ctx.api('POST', `/api/missions/${id}/discard`);
const refresh = (id) => ctx.api('POST', `/api/chatgpt/accounts/${id}/refresh`);
const reset = (id) => {
  const a = chatgpt.accountById(id);
  Object.assign(a, { limitedUntil: null, limitAt: 0, limits: {} });
};

test('the machine’s ChatGPT account, its plan and its windows reach the board', async () => {
  const snap = await ctx.snapshot();
  const c = snap.providers.chatgpt;
  assert.equal(c.enabled, true);
  assert.equal(c.active, 'machine');
  const [machine] = c.accounts;
  assert.equal(machine.email, 'may@example.com');
  assert.equal(machine.plan, 'plus');
  assert.equal(machine.signedIn, true);
  assert.equal(machine.active, true);
  assert.equal(machine.usedPercent, 0);
  assert.equal(c.available.ok, true);
  assert.ok(c.cli.version, 'the Codex CLI version is known');
  assert.ok(c.catalog.models.some((m) => m.id === 'gpt-6.3-astra'));
});

test('a task or leader can be pinned to ChatGPT by model and effort', async () => {
  const { parseAssign } = await import('../src/router.mjs');
  assert.deepEqual(parseAssign('chatgpt:gpt-6.3-astra@high'), { provider: 'chatgpt', model: 'gpt-6.3-astra', effort: 'high' });
});

test('a second ChatGPT account signs in through Codex, shares the setup, and is tried once', async () => {
  const started = await ctx.api('POST', '/api/chatgpt/accounts', {});
  assert.match(started.url, /^https:\/\//);
  assert.match(started.userCode, /^FAKE-/);
  const pending = await ctx.snapshot();
  assert.equal(pending.providers.chatgpt.pending[0].id, started.id);
  const open = pending.providers.chatgpt.pending[0].open;
  const res = await fetch(`${ctx.app.url}${open}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  const snap = await ctx.until((s) => (s.providers.chatgpt.accounts.find((a) => a.id === started.id)?.trial ? s : null), 'the trial on the second account');
  second = started.id;
  const [machine, hai] = snap.providers.chatgpt.accounts;
  assert.deepEqual([machine.name, hai.name], ['Tài khoản 1', 'Tài khoản 2']);
  assert.equal(hai.email, 'hai@example.com');
  assert.equal(hai.trial.ok, true);
  assert.equal(machine.active, true, 'adding an account does not choose it');

  const at = (...parts) => path.join(configOf(second), ...parts);
  assert.ok(fs.existsSync(at('auth.json')), 'its sign-in is its own');
  assert.equal(fs.readFileSync(at('auth.json'), 'utf8').includes('hai@example.com'), true);
  assert.ok(fs.lstatSync(at('skills')).isSymbolicLink(), 'skills are linked from the machine');
  assert.equal(fs.readFileSync(at('AGENTS.md'), 'utf8'), 'Luôn trả lời tiếng Việt');
  assert.match(fs.readFileSync(at('config.toml'), 'utf8'), /gpt-6\.3-astra/);
});

test('a task runs on ChatGPT and its file edit comes through the approval path', async () => {
  reset('machine');
  await use('machine');
  const mission = await single('Ghi tệp [[write:hello.txt|hello]]');
  const snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the task on ChatGPT');
  const task = taskOf(snap, mission.id);
  assert.equal(task.status, 'done');
  assert.deepEqual(task.changedFiles, ['hello.txt']);
  const [run] = runsOf(snap, mission.id);
  assert.equal(run.provider, 'chatgpt');
  assert.equal(run.account, 'machine');
  assert.equal(run.status, 'done');
  assert.equal(run.costUsd, null, 'a ChatGPT plan has no price per token');
  assert.ok(run.usage.in > 0 && run.usage.out > 0);
  assert.ok(run.sessionId);
  await discard(mission.id);
});

test('a task cut off by the ChatGPT limit waits, then goes on when the other account is chosen', async () => {
  reset('machine');
  reset(second);
  await use('machine');
  const mission = await single('Ghi hai tệp. [[write:one.txt|1]] [[cglimit:machine]] [[write:two.txt|2]]');
  let snap = await ctx.until(waits(mission.id), 'the task to wait for the limit');
  let task = taskOf(snap, mission.id);
  assert.equal(task.status, 'todo');
  assert.match(task.wait, /^Chờ: ChatGPT đã chạm giới hạn, mở lại lúc \d\d:\d\d/);
  assert.deepEqual(task.changedFiles, ['one.txt']);

  await use(second);
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the task on the other account');
  const runs = runsOf(snap, mission.id);
  assert.deepEqual(runs.map((r) => `${r.account}:${r.failKind || r.status}`), ['machine:limit', `${second}:done`]);
  assert.deepEqual([...taskOf(snap, mission.id).changedFiles].sort(), ['one.txt', 'two.txt']);
  await discard(mission.id);
});

test('an account whose sign-in is gone is not chosen, and signing in again restores it', async () => {
  reset('machine');
  await use('machine');
  fs.rmSync(authOf(second));
  await assert.rejects(use(second), (error) => error.status === 409 && /chưa đăng nhập/.test(error.message));
  assert.equal((await ctx.snapshot()).providers.chatgpt.active, 'machine');

  const started = await ctx.api('POST', '/api/chatgpt/accounts', { account: second });
  assert.equal(started.id, second);
  const snap = await ctx.until((s) => (s.providers.chatgpt.accounts.find((a) => a.id === second)?.signedIn === true ? s : null), 'the account to sign in again');
  assert.equal(snap.providers.chatgpt.accounts.find((a) => a.id === second).signedIn, true);
  await use(second);
  assert.equal((await ctx.snapshot()).providers.chatgpt.active, second);
});

test('settings Codex does not know are no fault of the account', async () => {
  const { codexWords } = await import('../src/codexCli.mjs');
  const remark = '\x1b[2m2026-12-26T20:01:07.505817Z\x1b[0m \x1b[31mERROR\x1b[0m \x1b[2mcodex_app_server\x1b[0m\x1b[2m:\x1b[0m Codex is ignoring 2 unrecognized configuration settings. Check for typos.\n  user (C:\\x\\config.toml): `base_url` is ignored.\n  user (C:\\x\\config.toml): `other` is ignored.\n';
  assert.equal(codexWords(remark), '');
  assert.equal(codexWords(`${remark}\x1b[2m2026-12-26T20:01:08.1Z\x1b[0m \x1b[31mERROR\x1b[0m codex_core::client: stream closed\n`), 'stream closed', 'what is left is said plainly');

  const machine = process.env.CODEX_HOME;
  const [config, auth] = ['config.toml', 'auth.json'].map((name) => path.join(machine, name));
  const before = [config, auth].map((file) => fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(config, 'base_url = "http://localhost:1"\n');
  await refresh('machine');
  assert.equal((await ctx.snapshot()).providers.chatgpt.accounts[0].lastError, null);
  fs.rmSync(auth);
  await refresh('machine');
  const [out] = (await ctx.snapshot()).providers.chatgpt.accounts;
  assert.equal(out.signedIn, false);
  assert.equal(out.lastError, 'Chưa đăng nhập ChatGPT.');
  [config, auth].forEach((file, i) => fs.writeFileSync(file, before[i]));
  await refresh('machine');
});

test('removing an added account signs it out and leaves the machine setup in place', async () => {
  await use('machine');
  const removed = await ctx.api('DELETE', `/api/chatgpt/accounts/${second}`);
  assert.deepEqual(removed.accounts.map((a) => a.id), ['machine']);
  assert.equal(fs.existsSync(path.join(home('chatgpt'), second)), false);
  assert.equal(fs.existsSync(path.join(process.env.CODEX_HOME, 'skills', 'one', 'SKILL.md')), true);
});

test('refreshQuotas updates ChatGPT quota and keeps signedIn on transient RPC errors', async () => {
  const { refreshQuotas, publicChatGPT } = await import('../src/chatgpt.mjs');
  const limitsFile = path.join(process.env.CODEX_HOME, 'fake-codex.json');
  const prev = fs.existsSync(limitsFile) ? fs.readFileSync(limitsFile, 'utf8') : null;
  try {
    fs.writeFileSync(limitsFile, JSON.stringify({ used: 61, week: 44 }));
    await refreshQuotas();
    let machine = publicChatGPT().accounts.find((a) => a.id === 'machine');
    assert.equal(machine.signedIn, true);
    assert.equal(machine.limits.five_hour.percent, 61);
    assert.equal(machine.limits.seven_day.percent, 44);

    // A transient RPC error must not sign the account out or clear its last reading.
    fs.writeFileSync(limitsFile, JSON.stringify({ used: 61, week: 44, accountError: 'temporary network error' }));
    await refreshQuotas();
    machine = publicChatGPT().accounts.find((a) => a.id === 'machine');
    assert.equal(machine.signedIn, true);
    assert.equal(machine.limits.five_hour.percent, 61);
  } finally {
    if (prev === null) fs.rmSync(limitsFile, { force: true });
    else fs.writeFileSync(limitsFile, prev);
  }
});
