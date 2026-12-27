// Two Google accounts on one machine, with the fake agy in place of the real one: work that a
// limit cuts off waits instead of failing, and goes on when the limit opens or when the user
// chooses the other account. Workboard never chooses one itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { plan, setup } from './helpers.mjs';

let ctx;
let workspace;
let agy;

before(async () => {
  ctx = await setup({ google: true });
  agy = await import('../src/agy.mjs');
  workspace = await ctx.api('POST', '/api/workspaces', { path: ctx.makeRepo() });
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { routingMode: 'google' } });
  await ctx.api('POST', '/api/providers/google/check');
});
after(() => ctx.cleanup());

const google = async () => (await ctx.snapshot()).providers.google;
const taskOf = (snap, missionId) => snap.tasks.find((t) => t.missionId === missionId);
const runsOf = (snap, taskId) => snap.runs.filter((r) => r.taskId === taskId);
const missionIs = (id, ...statuses) => (snap) => (statuses.includes(snap.missions.find((m) => m.id === id)?.status) ? snap : null);
const waits = (id) => (snap) => (taskOf(snap, id)?.waitOn ? snap : null);
const single = (goal) => ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal, mode: 'single' });
const discard = (id) => ctx.api('POST', `/api/missions/${id}/discard`);
const use = (id) => ctx.api('POST', `/api/google/accounts/${id}/use`);
const home = (...parts) => path.join(process.env.WORKBOARD_HOME, ...parts);
const tokenOf = (id) => (id === 'machine' ? process.env.FAKE_AGY_MACHINE : home('google', id, 'home', '.gemini', 'antigravity-cli', 'fake-token.json'));
/** Change what the fake agy knows about an account (a spent quota, a plan agy refuses). */
const account = (id, patch) => fs.writeFileSync(tokenOf(id), JSON.stringify({ ...JSON.parse(fs.readFileSync(tokenOf(id), 'utf8')), ...patch }));
const messages = (conversation) => ctx.agyMessages().filter((m) => m.conversation === conversation);

let second;

test('a second account is added next to the first, shares its settings, and is tried once', async () => {
  assert.equal((await ctx.api('GET', '/api/providers')).google.accounts[0].name, 'may@example.com', 'alone it needs no number');
  const login = await ctx.api('POST', '/api/google/accounts', {});
  const { account: added } = await ctx.api('POST', `/api/google/logins/${login.id}/code`, { code: 'code-hai' });
  second = added.id;
  const snap = await ctx.until((s) => (s.providers.google.accounts.find((a) => a.id === second)?.trial ? s : null), 'the trial run on the new account');
  const [machine, hai] = snap.providers.google.accounts;
  assert.deepEqual([machine.name, hai.name], ['Tài khoản 1', 'Tài khoản 2'], 'told apart by more than an address');
  assert.equal(hai.trial.ok, true);
  assert.equal(hai.trying, false);
  assert.equal(machine.active, true, 'adding an account does not choose it');
  assert.equal(machine.trial, null, 'nothing was run on the first account');

  // the user's folders and agy's settings are there, the sign-in and conversations are its own
  const at = (...parts) => home('google', second, 'home', ...parts);
  assert.ok(fs.lstatSync(at('.cache')).isSymbolicLink());
  assert.ok(fs.existsSync(at('.cache', 'models')));
  assert.ok(fs.lstatSync(at('Desktop')).isSymbolicLink(), 'a file saved to the Desktop lands on the real one');
  assert.equal(fs.existsSync(at('AppData')), false);
  assert.equal(fs.lstatSync(at('.gemini')).isSymbolicLink(), false);
  assert.match(fs.readFileSync(at('.gemini', 'config', 'config.json'), 'utf8'), /enableTerminalSandbox/);
});

test('a task cut off by the limit waits, hears what the user adds, and goes on in its own conversation', async () => {
  // Closed long enough to be seen waiting, on a machine that is busy with other things too.
  const mission = await single('Ghi hai tệp. [[write:one.txt|1]] [[cut:15s]] [[write:two.txt|2]]');
  let snap = await ctx.until(waits(mission.id), 'the task to wait for the limit');
  let task = taskOf(snap, mission.id);
  assert.equal(task.status, 'todo');
  assert.equal(task.error, null, 'a limit is not a failure');
  assert.equal(snap.missions.find((m) => m.id === mission.id).status, 'running');
  assert.equal(task.waitOn.provider, 'google');
  assert.ok(task.waitOn.until > Date.now() - 60_000, 'the minute it opens');
  assert.match(task.wait, /Chờ: Google \(Gemini\) đã hết hạn mức, mở lại lúc \d\d:\d\d/);
  assert.deepEqual(task.changedFiles, ['one.txt'], 'what it did so far is kept');
  assert.ok(snap.missions.find((m) => m.id === mission.id).feed.some((f) => f.type === 'task-wait'));

  await ctx.api('POST', `/api/tasks/${task.id}/message`, { text: 'Ghi thêm ngày tháng nhé' });
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the task to go on when the limit opens');
  task = taskOf(snap, mission.id);
  assert.equal(task.status, 'done');
  assert.equal(task.halted, null);
  const runs = runsOf(snap, task.id);
  assert.deepEqual(runs.map((r) => `${r.account}:${r.failKind || r.status}`), ['machine:limit', 'machine:done']);
  assert.equal(runs[1].resumed, true);
  assert.equal(runs[1].sessionId, runs[0].sessionId);
  const [, again] = messages(runs[0].sessionId);
  assert.match(again.text, /cut off by the usage limit/);
  assert.match(again.text, /Meanwhile the user added:\s+Ghi thêm ngày tháng nhé/);
  await discard(mission.id);
});

test('choosing the other account carries the work on at once, in a new conversation that is told what was done', async () => {
  const before = (await google()).accounts.find((a) => a.id === second).quotaAt;
  const mission = await single('Ghi hai tệp nữa. [[write:one.txt|1]] [[cut:1h54m39s|machine]] [[write:two.txt|2]]');
  let snap = await ctx.until(waits(mission.id), 'the task to wait for the limit');
  // the time Google's message names, not a guess
  const left = snap.providers.google.accounts[0].limited.gemini - Date.now();
  assert.ok(left > 110 * 60_000 && left < 115 * 60_000, `${left} ms`);
  assert.equal(snap.providers.google.available.groups.gemini.ok, false);

  // what the other account has left is read again, so the user can choose; nothing chooses it for them
  snap = await ctx.until((s) => (s.providers.google.accounts.find((a) => a.id === second).quotaAt > before ? s : null), "the other account's quota to be read");
  assert.equal(snap.providers.google.active, 'machine');
  assert.equal(runsOf(snap, taskOf(snap, mission.id).id).length, 1);

  assert.equal((await use(second)).active, second);
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the task on the other account');
  const task = taskOf(snap, mission.id);
  const runs = runsOf(snap, task.id);
  assert.deepEqual(runs.map((r) => `${r.account}:${r.failKind || r.status}`), ['machine:limit', `${second}:done`]);
  assert.equal(runs[1].resumed, false, 'a conversation cannot move between accounts');
  assert.deepEqual([...task.changedFiles].sort(), ['one.txt', 'two.txt']);
  const [told] = messages(runs[1].sessionId);
  assert.equal(told.account, 'hai');
  assert.match(told.text, /cut off by a usage limit/);
  assert.match(told.text, /Files it edited: one\.txt/);
  assert.match(told.text, /- Ghi one\.txt/);
  assert.match(told.text, /> Đang làm dở: còn phần sau chưa ghi\./);
  // the model list is the new account's
  await ctx.until((s) => s.providers.google.catalog.account === second, 'the model list of the account in use');
  await discard(mission.id);
});

test('nothing moves to the other account by itself, and work goes on where the user has moved to', async () => {
  const reopen = async () => Object.assign((await import('../src/google.mjs')).accountById('machine'), { limited: {}, limitAt: {} });
  await reopen();
  await use('machine');
  const held = await single('Ghi hai tệp. [[write:a.txt|1]] [[cut:2h|machine]] [[write:b.txt|2]]');
  let snap = await ctx.until(waits(held.id), 'the task to wait for the limit');
  const feed = snap.missions.find((m) => m.id === held.id).feed;
  assert.match(feed.find((f) => f.type === 'task-wait').text, /hoặc khi bạn chọn tài khoản Google khác$/);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  snap = await ctx.snapshot();
  assert.equal(snap.providers.google.active, 'machine');
  assert.deepEqual(runsOf(snap, taskOf(snap, held.id).id).map((r) => `${r.account}:${r.failKind}`), ['machine:limit']);
  await discard(held.id);

  // The user changes accounts while a task still runs on the one they leave. With every provider in
  // the team the cut-off task goes on with the account they chose, not with another provider.
  await reopen();
  await use('machine');
  await ctx.api('PATCH', '/api/settings', { routing: { order: ['google', 'deepseek', 'claude'] } });
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { routingMode: 'auto' } });
  // The markers go on a line of their own: the title is the first line, cut at 70 characters.
  const mission = await single('Ghi hai tệp khi đổi tài khoản.\n[[slow:1500]] [[write:a.txt|1]] [[cut:2h|machine]] [[write:b.txt|2]]');
  await ctx.until((s) => s.runs.some((r) => r.missionId === mission.id && r.status === 'running'), 'the task to run');
  await use(second);
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the task on the account chosen');
  assert.deepEqual(runsOf(snap, taskOf(snap, mission.id).id).map((r) => `${r.account}:${r.failKind || r.status}`), ['machine:limit', `${second}:done`]);
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { routingMode: 'google' } });
  await ctx.api('PATCH', '/api/settings', { routing: { order: ['claude', 'google', 'chatgpt', 'deepseek'] } });
  await discard(mission.id);
});

test('a request whose plan hits the limit is planned by itself once the other account is chosen', async () => {
  await use('machine');
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Lập kế hoạch khi hết hạn mức ${plan([{ key: 'a', title: 'Một việc', role: 'build', tier: 'light', brief: 'Ghi. [[write:planned.txt|ok]]', files: ['planned.txt'], dependsOn: [] }])}`,
  });
  let snap = await ctx.until((s) => (s.missions.find((m) => m.id === mission.id)?.planWait ? s : null), 'the plan to wait');
  const held = snap.missions.find((m) => m.id === mission.id);
  assert.equal(held.status, 'draft');
  assert.equal(held.planWait.provider, 'google');
  assert.match(held.note, /Chờ để lập kế hoạch: Google \(Gemini\) đã hết hạn mức/);

  await use(second);
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the plan and its task');
  const done = snap.missions.find((m) => m.id === mission.id);
  assert.equal(done.planWait, null);
  assert.deepEqual(snap.runs.filter((r) => r.missionId === mission.id).map((r) => `${r.kind}:${r.account}`), [`plan:${second}`, `task:${second}`]);
  await discard(mission.id);
});

test('an account that has lost its sign-in is not chosen, and signing in again restores it', async () => {
  await use('machine');
  const token = fs.readFileSync(tokenOf(second), 'utf8');
  fs.rmSync(tokenOf(second));
  await assert.rejects(use(second), (error) => error.status === 409 && /chưa đăng nhập/.test(error.message));
  assert.equal((await google()).active, 'machine');

  const login = await ctx.api('POST', '/api/google/accounts', { account: second });
  assert.equal(login.id, second);
  const waiting = (await google()).accounts.find((a) => a.id === second);
  assert.match(waiting.signingIn.open, new RegExp(`/api/google/logins/${second}/open$`));
  // the account that is signed in already is not a second one
  await assert.rejects(ctx.api('POST', `/api/google/logins/${second}/code`, { code: 'code-may' }), /đã có trong danh sách/);
  const res = await fetch(`${ctx.app.url}${waiting.signingIn.open}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  await ctx.api('POST', `/api/google/logins/${second}/code`, { code: 'code-hai' });
  const g = await google();
  assert.deepEqual(g.accounts.map((a) => [a.id, a.signedIn]), [['machine', true], [second, true]]);
  assert.equal(JSON.parse(token).email, g.accounts[1].email);
  await assert.rejects(ctx.api('POST', '/api/google/accounts', { account: second }), (error) => error.status === 409);
});

test('a task that is refused five times in a row without doing anything is reported as failed', async () => {
  await use(second);
  account(second, { cut: '0.1s' });
  const mission = await single('Việc luôn bị từ chối');
  const snap = await ctx.until((s) => {
    // reading the account again wakes the scheduler, so the test need not sit through every pause
    ctx.api('POST', `/api/google/accounts/${second}/refresh`).catch(() => {});
    return taskOf(s, mission.id)?.status === 'failed' ? s : null;
  }, 'the task to be given up');
  const task = taskOf(snap, mission.id);
  assert.match(task.error, /Individual quota reached/);
  assert.equal(runsOf(snap, task.id).length, 5);
  account(second, { cut: undefined });
  await discard(mission.id);
});

test('with every provider closed the work waits, and the first that opens takes it', async () => {
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { routingMode: 'auto' } });
  await ctx.api('PATCH', '/api/settings', { routing: { order: ['google', 'claude', 'deepseek'] }, providers: { deepseek: { enabled: false } } });
  // both are open now; the machine's Gemini quota runs out mid-task, and then Claude's limit is reached
  await ctx.until((s) => !s.providers.google.accounts[1].limited.gemini, 'the second account to open');
  const mission = await single('Việc gặp hai giới hạn. [[write:x.txt|1]] [[cut:2h|hai]] [[limit]] [[write:y.txt|2]]');
  let snap = await ctx.until(waits(mission.id), 'the task to wait for both');
  let task = taskOf(snap, mission.id);
  assert.deepEqual(runsOf(snap, task.id).map((r) => `${r.provider}:${r.failKind}`), ['google:limit', 'claude:limit']);
  assert.equal(task.status, 'todo');
  assert.equal(task.failovers, 0, 'whichever opens first may take it');

  account('machine', { cut: undefined });
  await use('machine');
  // the machine's own account still rests from the earlier test: it opens when its time is up
  assert.equal((await google()).available.groups.gemini.ok, false);
  const file = home('google.json');
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).accounts[0].limited.gemini > Date.now());
  const login = await ctx.api('POST', '/api/google/accounts', {});
  const { account: third } = await ctx.api('POST', `/api/google/logins/${login.id}/code`, { code: 'code-ba' });
  await use(third.id);
  snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'the task on a third account');
  task = taskOf(snap, mission.id);
  const last = runsOf(snap, task.id).at(-1);
  assert.equal(`${last.provider}:${last.account}:${last.status}`, `google:${third.id}:done`);
  await discard(mission.id);
});

// ------------------------------------------------------------------ pieces

test("an account's folder follows the user's home, and goes without touching it", () => {
  const root = fs.mkdtempSync(path.join(ctx.root, 'homes-'));
  const real = path.join(root, 'real');
  const own = path.join(real, '.workboard', 'google', 'ga_x', 'home');
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(real, rel)), { recursive: true });
    fs.writeFileSync(path.join(real, rel), text);
  };
  put('.ssh/id', 'secret');
  put('.cache/huggingface/model.bin', 'weights');
  put('AppData/Local/x', '1');
  put('.npmrc', 'registry=a');
  put('.gemini/GEMINI.md', 'Luôn trả lời tiếng Việt');
  put('.gemini/oauth_creds.json', 'token');
  put('.gemini/config/config.json', '{"a":1}');
  put('.gemini/config/hooks.json', '{}');
  put('.gemini/config/skills/one/SKILL.md', 'skill');
  put('.gemini/config/projects/p.json', '{}');
  put('.gemini/antigravity-cli/conversations/c.db', 'chat');

  // a tool ran there before the folders were linked: an empty folder gives way, a used one stays
  fs.mkdirSync(path.join(own, '.cache'), { recursive: true });
  fs.mkdirSync(path.join(own, 'Desktop'), { recursive: true });
  put('Desktop/real.txt', 'x');
  fs.writeFileSync(path.join(own, 'Desktop', 'mine.txt'), 'y');
  agy.prepareHome(own, real);
  const at = (...parts) => path.join(own, ...parts);
  const isLink = (...parts) => fs.lstatSync(at(...parts)).isSymbolicLink();
  assert.ok(isLink('.ssh') && isLink('.cache') && isLink('.gemini', 'config', 'skills'));
  assert.equal(fs.readFileSync(at('.cache', 'huggingface', 'model.bin'), 'utf8'), 'weights');
  assert.deepEqual(fs.readdirSync(at('Desktop')), ['mine.txt']);
  assert.equal(fs.existsSync(at('AppData')), false);
  assert.equal(fs.existsSync(at('.workboard')), false, 'no link back to where it is kept');
  assert.equal(fs.readFileSync(at('.gemini', 'GEMINI.md'), 'utf8'), 'Luôn trả lời tiếng Việt');
  for (const secret of ['oauth_creds.json', 'config/projects', 'antigravity-cli']) assert.equal(fs.existsSync(at('.gemini', secret)), false, secret);

  // what the user changes reaches it; what the account's agy writes stays its own
  put('.gemini/config/config.json', '{"a":2}');
  fs.rmSync(path.join(real, '.gemini', 'config', 'hooks.json'));
  fs.rmSync(path.join(real, '.npmrc'));
  put('.npmrc', 'registry=b');
  put('.new-tool/x', '1');
  fs.rmSync(path.join(real, '.ssh'), { recursive: true });
  fs.writeFileSync(at('.gemini', 'token.json'), '{}');
  agy.prepareHome(own, real);
  assert.equal(fs.readFileSync(at('.gemini', 'config', 'config.json'), 'utf8'), '{"a":2}');
  assert.equal(fs.existsSync(at('.gemini', 'config', 'hooks.json')), false, 'a hook the user deleted no longer runs');
  assert.equal(fs.readFileSync(at('.npmrc'), 'utf8'), 'registry=b');
  assert.ok(isLink('.new-tool'));
  assert.throws(() => fs.lstatSync(at('.ssh')), 'a link to a folder that is gone goes too');
  fs.writeFileSync(at('.gemini', 'config', 'config.json'), '{"a":3}');
  assert.equal(fs.readFileSync(path.join(real, '.gemini', 'config', 'config.json'), 'utf8'), '{"a":2}');

  // an agent may have made links of its own deeper down
  fs.mkdirSync(at('.gemini', 'brain'), { recursive: true });
  fs.symlinkSync(path.join(real, 'Desktop'), at('.gemini', 'brain', 'desk'), 'junction');
  agy.removeAccountDir(path.dirname(own));
  assert.equal(fs.existsSync(path.dirname(own)), false);
  assert.equal(fs.readFileSync(path.join(real, '.cache', 'huggingface', 'model.bin'), 'utf8'), 'weights');
  assert.equal(fs.readFileSync(path.join(real, 'Desktop', 'real.txt'), 'utf8'), 'x');
  assert.equal(fs.readFileSync(path.join(real, '.npmrc'), 'utf8'), 'registry=b');
  assert.ok(fs.existsSync(path.join(real, '.gemini', 'config', 'skills', 'one', 'SKILL.md')));
});

test('the time a limit message names, and what a sign-in check can and cannot tell', () => {
  const at = (text) => agy.parseResetTime(text, 0);
  assert.equal(at('Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h54m39s.'), 6_879_000);
  assert.equal(at('It resets in 2h.'), 7_200_000);
  assert.equal(at('Resets in 3 days, 4 hours'), 273_600_000);
  assert.equal(at('Resets in 45 minutes and 10 seconds'), 2_710_000);
  assert.equal(at('resets in 1 month'), null);
  assert.equal(at('Quota reached.'), null);
  assert.deepEqual([agy.parseLoginStatus({ code: 1, stderr: "Error: not signed in; run 'agy.exe login' to sign in" })].map((s) => [s.signedIn, s.known]), [[false, true]]);
  assert.deepEqual([agy.parseLoginStatus({ code: null, stdout: '', stderr: '' })].map((s) => [s.signedIn, s.known]), [[false, false]], 'a timeout does not sign an account out');
});
