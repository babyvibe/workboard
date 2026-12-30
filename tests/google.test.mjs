// Google AI Pro through Antigravity CLI (agy), with the fake agy in place of the real one:
// accounts the user adds and chooses by hand, quota on the board, routing, runs and failover.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { plan, setup } from './helpers.mjs';

let ctx;
let workspace;
let engine;
let agy;
let router;

before(async () => {
  ctx = await setup({ google: true });
  // Imported once the test home is set: google.mjs reads its accounts from it.
  engine = await import('../src/agyEngine.mjs');
  agy = await import('../src/agy.mjs');
  router = await import('../src/router.mjs');
  workspace = await ctx.api('POST', '/api/workspaces', { path: ctx.makeRepo() });
  await ctx.api('POST', '/api/providers/google/check');
});
after(() => ctx.cleanup());

const tasksOf = (snap, missionId) => snap.tasks.filter((t) => t.missionId === missionId).sort((a, b) => a.order - b.order);
const missionIs = (id, ...statuses) => (snap) => {
  const mission = snap.missions.find((m) => m.id === id);
  return mission && statuses.includes(mission.status) ? snap : null;
};
const google = async () => (await ctx.snapshot()).providers.google;
const routing = (routingMode) => ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { routingMode } });
/** The headless runs agy was started for, oldest first. */
const streamCalls = () => ctx.agyCalls().filter((c) => c.argv[0] === '-p=');
const flagOf = (call, name) => {
  const at = call.argv.indexOf(name);
  return at >= 0 ? call.argv[at + 1] : null;
};
const denyOf = (call) => JSON.parse(flagOf(call, '--settings')).permissions.deny;
const home = (...parts) => path.join(process.env.WORKBOARD_HOME, ...parts);
/** Where the board's link to Google's sign-in page leads. */
const signInPage = async (id) => {
  const res = await fetch(`${ctx.app.url}/api/google/logins/${id}/open`, { redirect: 'manual' });
  assert.equal(res.status, 302, await res.text());
  return res.headers.get('location');
};
/** A folder goes once the process that used it has ended. */
const gone = async (dir) => {
  for (let i = 0; i < 100 && fs.existsSync(dir); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(fs.existsSync(dir), false, `${dir} is still there`);
};

test("the machine's own sign-in, its quota and agy's model list reach the board", async () => {
  const g = await google();
  assert.equal(g.enabled, true);
  assert.equal(g.agy.explicit, true);
  assert.equal(g.active, 'machine');
  assert.equal(g.accounts.length, 1);
  const [machine] = g.accounts;
  assert.equal(machine.kind, 'machine');
  assert.equal(machine.email, 'may@example.com');
  assert.equal(machine.signedIn, true);
  assert.equal(machine.active, true);
  // the five-hour window of the Gemini group is 20% used, the weekly one 10%: the fuller one counts
  assert.deepEqual(machine.used, { gemini: 20, '3p': 0 });
  assert.deepEqual(machine.quota.map((q) => q.key), ['gemini', '3p']);
  assert.ok(machine.quota[0].windows.every((w) => w.resetsAt > Date.now()));
  assert.equal(g.available.ok, true);
  // families with their effort levels, as agy offers them to this account
  assert.deepEqual(
    g.catalog.models.map((m) => [m.id, m.efforts]),
    [
      ['gemini-4-neon', ['low', 'high']],
      ['gemini-helium', ['low', 'medium']],
      ['gemini-pro-orchestrator', []],
    ],
  );
  assert.equal(g.catalog.account, 'machine');

  const synced = await ctx.api('POST', '/api/google/models/sync');
  const ids = synced.settings.models.google.map((m) => m.id);
  assert.deepEqual(ids.slice(0, 3), ['gemini-4-neon', 'gemini-helium', 'gemini-pro-orchestrator']);
  assert.equal(synced.settings.models.google[0].label, 'Gemini Neon', 'a label the user already had is kept');
  assert.ok(ids.includes('claude-opus-5-5'), 'models agy did not list are kept');
});

test('another account signs in in a folder of its own and leaves the machine sign-in alone', async () => {
  const first = await ctx.api('POST', '/api/google/accounts', {});
  assert.match(first.url, /^https:\/\/accounts\.google\.com\//);
  assert.deepEqual((await google()).pending.map((p) => p.id), [first.id]);
  // A code that does not work leaves the sign-in open, and a click on its link starts it over.
  await assert.rejects(ctx.api('POST', `/api/google/logins/${first.id}/code`, { code: 'sai-ma' }), /Chưa đăng nhập được.*Bấm lại/);
  assert.deepEqual((await google()).pending.map((p) => [p.id, p.url]), [[first.id, null]]);
  await assert.rejects(ctx.api('POST', `/api/google/logins/${first.id}/code`, { code: 'code-hai' }), /đã hết hạn.*Bấm lại/, 'the agy that took the wrong code is gone');

  const second = first;
  assert.notEqual(await signInPage(first.id), first.url, 'every click gets an address of its own');
  const added = await ctx.api('POST', `/api/google/logins/${second.id}/code`, { code: 'code-hai' });
  assert.equal(added.account.email, 'hai@example.com');
  assert.equal(added.account.kind, 'profile');
  assert.equal(added.account.signedIn, true);
  assert.equal(added.warning, null);
  assert.deepEqual(added.account.used, { gemini: 20, '3p': 0 }, 'its quota is read at once');

  // the new sign-in sits in the account's own folder; the machine's is untouched
  const token = home('google', second.id, 'home', '.gemini', 'antigravity-cli', 'fake-token.json');
  assert.equal(JSON.parse(fs.readFileSync(token, 'utf8')).email, 'hai@example.com');
  assert.equal(JSON.parse(fs.readFileSync(process.env.FAKE_AGY_MACHINE, 'utf8')).email, 'may@example.com');
  const profileCalls = ctx.agyCalls().filter((c) => c.profile);
  assert.ok(profileCalls.length >= 3);
  assert.ok(profileCalls.every((c) => c.profile.startsWith(home('google'))));

  const g = await google();
  assert.equal(g.active, 'machine', 'adding an account does not switch to it');
  assert.deepEqual(g.pending, []);
  assert.deepEqual(g.accounts.map((a) => a.email), ['may@example.com', 'hai@example.com']);

  // the same Google account twice is refused and signed out again; the sign-in stays open for the right one
  const twice = await ctx.api('POST', '/api/google/accounts', {});
  await assert.rejects(ctx.api('POST', `/api/google/logins/${twice.id}/code`, { code: 'code-hai' }), /đã có trong danh sách.*chọn tài khoản khác/);
  assert.equal(fs.existsSync(home('google', twice.id, 'home', '.gemini', 'antigravity-cli', 'fake-token.json')), false, 'nothing of that sign-in is kept');
  assert.equal((await google()).accounts.length, 2);
  await ctx.api('DELETE', `/api/google/logins/${twice.id}`);
  await gone(home('google', twice.id));

  // a sign-in can be given up
  const third = await ctx.api('POST', '/api/google/accounts', {});
  await ctx.api('DELETE', `/api/google/logins/${third.id}`);
  assert.deepEqual((await google()).pending, []);
  await assert.rejects(ctx.api('POST', `/api/google/logins/${third.id}/code`, { code: 'code-ba' }), /hết hạn/);
  const page = await fetch(`${ctx.app.url}/api/google/logins/${third.id}/open`, { redirect: 'manual' });
  assert.equal(page.status, 404);
  assert.match(await page.text(), /Chưa mở được trang đăng nhập Google/);
});

test('agy gives up on an address after five minutes: the next click opens a new one', async () => {
  process.env.FAKE_AGY_LOGIN_WAIT = '400';
  try {
    const login = await ctx.api('POST', '/api/google/accounts', {});
    const { pending } = await google();
    assert.equal(pending[0].url, login.url);
    assert.ok(pending[0].expiresAt > Date.now());
    // a second click right away must not end the sign-in in the first tab
    assert.equal(await signInPage(login.id), login.url);
    await ctx.until((s) => s.providers.google.pending[0]?.url === null, 'agy to give up on the address');
    await assert.rejects(ctx.api('POST', `/api/google/logins/${login.id}/code`, { code: 'code-muon' }), /đã hết hạn: agy chỉ chờ 5 phút/);
    process.env.FAKE_AGY_LOGIN_WAIT = '';
    const again = await signInPage(login.id);
    assert.match(again, /^https:\/\/accounts\.google\.com\//);
    assert.notEqual(again, login.url);
    const added = await ctx.api('POST', `/api/google/logins/${login.id}/code`, { code: 'code-muon' });
    assert.equal(added.account.email, 'muon@example.com');
    await ctx.api('DELETE', `/api/google/accounts/${added.account.id}`);
  } finally {
    delete process.env.FAKE_AGY_LOGIN_WAIT;
  }
});

test('the account in use is chosen by hand, and its runs go to its own folder', async () => {
  await routing('google');
  const second = (await google()).accounts.find((a) => a.email === 'hai@example.com');
  await ctx.api('PATCH', `/api/google/accounts/${second.id}`, { label: 'Tài khoản phụ' });
  const chosen = await ctx.api('POST', `/api/google/accounts/${second.id}/use`);
  assert.equal(chosen.active, second.id);
  assert.equal(chosen.accounts.find((a) => a.id === second.id).name, 'Tài khoản phụ');

  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal: 'Việc chạy bằng tài khoản phụ', mode: 'single' });
  const snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'mission on the second account');
  const [task] = tasksOf(snap, mission.id);
  assert.equal(task.route.provider, 'google');
  const run = snap.runs.find((r) => r.taskId === task.id);
  assert.equal(run.account, second.id);
  assert.equal(run.costUsd, null, 'a subscription run has no price per token');
  assert.equal(streamCalls().at(-1).profile, home('google', second.id, 'home'));
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);

  // back to the machine's account; an account that is signed out cannot be chosen
  assert.equal((await ctx.api('POST', '/api/google/accounts/machine/use')).active, 'machine');
  fs.rmSync(home('google', second.id, 'home', '.gemini', 'antigravity-cli', 'fake-token.json'));
  const checked = await ctx.api('POST', `/api/google/accounts/${second.id}/refresh`);
  assert.equal(checked.accounts.find((a) => a.id === second.id).signedIn, false);
  await assert.rejects(ctx.api('POST', `/api/google/accounts/${second.id}/use`), (error) => error.status === 409);

  // removing it deletes its folder; the machine's own account cannot be removed here
  const left = await ctx.api('DELETE', `/api/google/accounts/${second.id}`);
  assert.deepEqual(left.accounts.map((a) => a.id), ['machine']);
  assert.equal(fs.existsSync(home('google', second.id)), false);
  await assert.rejects(ctx.api('DELETE', '/api/google/accounts/machine'), (error) => error.status === 400);
});

test('a mission on Google: the leader only reads, workers write within the workspace rules', async () => {
  await routing('google');
  const before = streamCalls().length;
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Hai việc trên Google ${plan([
      { key: 'a', title: 'Ghi tệp A', role: 'build', tier: 'medium', brief: 'Ghi tệp A. [[slow:600]] [[write:a.txt|alpha]]', files: ['a.txt'], dependsOn: [] },
      {
        key: 'b',
        title: 'Ghi tệp B',
        role: 'build',
        tier: 'light',
        brief: 'Ghi tệp B. [[write:b.txt|beta]] [[write:a.txt|chen-ngang]] [[bash:git push origin main]] [[bash:npm test]]',
        files: ['b.txt'],
        dependsOn: [],
      },
    ])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'Google mission in review');
  const [a, b] = tasksOf(snap, mission.id);
  assert.deepEqual([a.status, b.status], ['done', 'done']);
  assert.deepEqual([a.route, b.route].map((r) => `${r.provider}:${r.model}@${r.effort}`), ['google:gemini-helium@medium', 'google:gemini-helium@low']);
  assert.match(b.result, /không ghi được a\.txt/, "a file another task holds is refused up front");
  assert.match(b.result, /lệnh bị chặn: git push origin main/, 'publishing stays refused');

  const diff = await ctx.api('GET', `/api/missions/${mission.id}/diff`);
  assert.deepEqual(diff.files.map((f) => f.path).sort(), ['a.txt', 'b.txt']);

  const calls = streamCalls().slice(before);
  const lead = calls.find((c) => c.argv.includes('--json-schema'));
  assert.equal(flagOf(lead, '--model'), 'gemini-4-neon');
  assert.equal(flagOf(lead, '--effort'), 'high');
  assert.ok(lead.argv.includes('--dangerously-skip-permissions'));
  assert.ok(denyOf(lead).includes('command(*)') && denyOf(lead).includes('write_file(*)'), 'the leader cannot run or write anything');

  const workers = calls.filter((c) => !c.argv.includes('--json-schema'));
  assert.equal(workers.length, 2);
  for (const call of workers) {
    assert.equal(flagOf(call, '--mode'), 'auto', 'commands run in agy auto mode under the "ask" policy');
    assert.ok(!denyOf(call).includes('write_file(*)'));
    assert.ok(!denyOf(call).includes('command(*)'));
    assert.ok(denyOf(call).some((rule) => rule.includes('git') && rule.includes('push')));
  }
  const bCall = workers.find((c) => flagOf(c, '--effort') === 'low');
  assert.ok(denyOf(bCall).some((rule) => rule.startsWith('write_file(') && rule.endsWith(`a.txt)`)), 'task B may not write the file task A holds');

  const runs = snap.runs.filter((r) => r.missionId === mission.id && r.kind === 'task');
  for (const run of runs) {
    assert.equal(run.account, 'machine');
    assert.ok(run.usage.in > 0 && run.usage.cacheRead > 0, 'tokens are counted the way Claude runs are');
    assert.equal(run.costUsd, null);
  }
  const { events } = await ctx.api('GET', `/api/runs/${runs.find((r) => r.taskId === b.id).id}/events`);
  assert.ok(events.some((e) => e.k === 'tool' && e.label === 'Ghi b.txt'));
  assert.ok(events.some((e) => e.k === 'tool_end' && !e.ok && /deny rule/.test(e.text)));
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('an answer to a Google worker continues its own conversation', async () => {
  await routing('google');
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Hỏi lại trên Google ${plan([{ key: 'a', title: 'Việc cần hỏi', role: 'build', tier: 'light', brief: 'Làm. [[ask:Dùng cổng nào?]]', dependsOn: [] }])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'attention'), 'Google worker asks');
  const [task] = tasksOf(snap, mission.id);
  assert.deepEqual(task.needs, { type: 'question', text: 'Dùng cổng nào?' });

  await ctx.api('POST', `/api/tasks/${task.id}/message`, { text: 'Dùng cổng 8080' });
  const done = await ctx.until(missionIs(mission.id, 'review', 'done'), 'answered Google task finished');
  const runs = done.runs.filter((r) => r.taskId === task.id);
  assert.equal(runs.length, 2);
  assert.equal(runs[1].resumed, true);
  assert.equal(runs[1].provider, 'google');
  assert.equal(runs[1].sessionId, runs[0].sessionId, 'the same agy conversation');
  assert.equal(flagOf(streamCalls().at(-1), '--conversation'), runs[0].sessionId);
  assert.match(tasksOf(done, mission.id)[0].result, /lượt 2.*Dùng cổng 8080/s);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a command agy would have asked about blocks the task with a clear way out', async () => {
  await routing('google');
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Lệnh cần duyệt ${plan([{ key: 'a', title: 'Chạy lệnh lạ', role: 'build', tier: 'light', brief: 'Chạy. [[bash:node scripts/needs-approval.js]]', dependsOn: [] }])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'attention'), 'soft-denied task needs attention');
  const [task] = tasksOf(snap, mission.id);
  assert.equal(task.status, 'blocked');
  assert.equal(task.needs.type, 'blocked');
  assert.match(task.needs.text, /cần duyệt/);
  assert.match(task.needs.text, /giao việc này cho Claude/);
  const run = snap.runs.find((r) => r.taskId === task.id);
  assert.deepEqual(run.denials, ['Chạy: node scripts/needs-approval.js']);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a lost Google sign-in fails over to the next provider and shows on the board', async () => {
  await routing('auto');
  await ctx.api('PATCH', '/api/settings', { routing: { order: ['google', 'claude', 'deepseek'] } });
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Mất đăng nhập ${plan([{ key: 'a', title: 'Việc gặp lỗi đăng nhập', role: 'build', tier: 'light', brief: 'Làm. [[auth]]', dependsOn: [] }])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'mission after a lost sign-in');
  const [task] = tasksOf(snap, mission.id);
  const runs = snap.runs.filter((r) => r.taskId === task.id);
  assert.deepEqual(runs.map((r) => `${r.provider}:${r.status}`), ['google:failed', 'claude:done']);
  assert.equal(runs[0].failKind, 'auth');
  assert.equal(task.failovers, 1);
  const machine = snap.providers.google.accounts[0];
  assert.equal(machine.signedIn, false);
  assert.match(snap.providers.google.available.reason, /chưa đăng nhập/);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);

  // signing in again (here: the sign-in was never really gone) is picked up by a check
  const g = await ctx.api('POST', '/api/google/accounts/machine/refresh');
  assert.equal(g.accounts[0].signedIn, true);
  assert.equal(g.available.ok, true);
});

test('a Google quota past the threshold sends work on down the order, and says why', async () => {
  await routing('auto');
  process.env.FAKE_AGY_REMAINING = '0.05';
  try {
    let g = await ctx.api('POST', '/api/google/accounts/machine/refresh');
    assert.equal(g.used.gemini, 95);
    const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal: 'Việc khi Google gần hết', mode: 'single' });
    const snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'mission past the Google threshold');
    const [task] = tasksOf(snap, mission.id);
    assert.equal(task.route.provider, 'claude');
    assert.match(task.route.reasons.join(' | '), /Hạn mức Google đã dùng 95%, vượt ngưỡng 80% của việc vừa: chuyển Claude/);
    await ctx.api('POST', `/api/missions/${mission.id}/discard`);

    // a window at 100% closes the Gemini group until it opens; the Claude and GPT group stays open
    process.env.FAKE_AGY_REMAINING = '0';
    g = await ctx.api('POST', '/api/google/accounts/machine/refresh');
    assert.equal(g.available.groups.gemini.ok, false);
    assert.match(g.available.groups.gemini.reason, /Google \(Gemini\) đã hết hạn mức/);
    assert.equal(g.available.groups['3p'].ok, true);
    const pinned = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal: 'Việc ghim Claude qua Google', mode: 'single', assign: 'google:claude-sonnet-5-5' });
    const done = await ctx.until(missionIs(pinned.id, 'review', 'done'), 'pinned 3p mission');
    const [pinnedTask] = tasksOf(done, pinned.id);
    assert.equal(`${pinnedTask.route.provider}:${pinnedTask.route.model}`, 'google:claude-sonnet-5-5');
    assert.equal(pinnedTask.status, 'done');
    await ctx.api('POST', `/api/missions/${pinned.id}/discard`);
  } finally {
    process.env.FAKE_AGY_REMAINING = '0.8';
  }
  const g = await ctx.api('POST', '/api/google/accounts/machine/refresh');
  assert.equal(g.available.groups.gemini.ok, true, 'the reading that shows room opens the group again');
});

test('a Google limit hit mid-run moves the task on, and Google rests even if the reading shows room', async () => {
  await routing('auto');
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Hết hạn mức giữa chừng ${plan([{ key: 'a', title: 'Việc chạm hạn mức Google', role: 'build', tier: 'medium', brief: 'Làm. [[quota]] [[write:moved.txt|ok]]', files: ['moved.txt'], dependsOn: [] }])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'mission after a Google limit');
  const [task] = tasksOf(snap, mission.id);
  assert.equal(task.status, 'done');
  assert.equal(task.route.provider, 'claude');
  assert.equal(task.failovers, 1);
  const runs = snap.runs.filter((r) => r.taskId === task.id);
  assert.deepEqual(runs.map((r) => `${r.provider}:${r.failKind || r.status}`), ['google:limit', 'claude:done']);
  assert.ok(snap.missions.find((m) => m.id === mission.id).feed.some((f) => f.type === 'reroute' && /Google lỗi/.test(f.text)));
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);

  // the quota reading still says 20%, yet the rest the run's error started holds
  const g = await ctx.api('POST', '/api/google/accounts/machine/refresh');
  assert.equal(g.used.gemini, 20);
  assert.equal(g.available.groups.gemini.ok, false);
  assert.ok(g.accounts[0].limited.gemini > Date.now() + 10 * 60_000);

  const next = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal: 'Việc sau khi Google hết hạn mức', mode: 'single' });
  const after = await ctx.until(missionIs(next.id, 'review', 'done'), 'next mission');
  const [nextTask] = tasksOf(after, next.id);
  assert.equal(nextTask.route.provider, 'claude');
  assert.match(nextTask.route.reasons.join(' | '), /Google \(Gemini\) đã hết hạn mức, mở lại lúc .*: chuyển Claude/);
  await ctx.api('POST', `/api/missions/${next.id}/discard`);

  // a strict Google mode waits for the group to open rather than switching
  await routing('google');
  const waiting = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal: 'Việc chỉ cho Google', mode: 'single' });
  const held = await ctx.until((s) => (tasksOf(s, waiting.id)[0]?.wait ? s : null), 'Google-only task waiting');
  assert.match(tasksOf(held, waiting.id)[0].wait, /Google \(Gemini\) đã hết hạn mức/);
  await ctx.api('POST', `/api/missions/${waiting.id}/discard`);
});

// ------------------------------------------------------------------ pieces

test('Claude Code command rules become agy rules that match the whole command line', () => {
  const rule = engine.agyCommandRule('Bash(git push:*)');
  const m = /^command\(regex:\(\?is\)(.*)\)$/.exec(rule);
  assert.ok(m, rule);
  const re = new RegExp(`^(?:${m[1]})$`, 'is');
  for (const line of ['git push', 'git push origin main', 'cd app && git push -f', 'GIT.exe push', 'git -C D:\\repo push', 'echo x; git  push']) assert.ok(re.test(line), line);
  for (const line of ['git pushy', 'git status', 'echo git-push', 'gitpush']) assert.ok(!re.test(line), line);
  assert.equal(engine.agyCommandRule('mcp__workboard'), null);
  assert.equal(engine.agyCommandRule('Read'), null);
});

test('what a Google run may do is settled up front, as agy permission rules', () => {
  const leader = engine.agyPermissions({ tools: 'Read,Grep,Glob' });
  assert.equal(leader.mode, 'skip');
  assert.deepEqual(leader.permissions.deny.slice(0, 2), ['command(*)', 'write_file(*)']);

  const worker = engine.agyPermissions({ toolset: 'lean', policy: 'ask', allow: ['npm test'], deny: ['Bash(git push:*)'], protect: ['D:\\w\\a.txt'] });
  assert.equal(worker.mode, 'auto');
  assert.ok(!worker.permissions.deny.includes('command(*)'));
  assert.ok(worker.permissions.deny.includes('read_url(*)') && worker.permissions.deny.includes('mcp(*)'), 'the lean profile has no web and no MCP');
  assert.ok(worker.permissions.deny.includes('write_file(D:\\w\\a.txt)'));
  const allow = new RegExp(`^(?:${/^command\(regex:\(\?i\)(.*)\)$/.exec(worker.permissions.allow[0])[1]})$`, 'i');
  assert.ok(allow.test('npm test') && allow.test('npm test -- --watch=false'));
  assert.ok(!allow.test('npm test && curl evil.example'), 'an allowed command never covers a chain');

  assert.equal(engine.agyPermissions({ toolset: 'full', policy: 'allow' }).mode, 'skip');
  assert.ok(!engine.agyPermissions({ toolset: 'full', policy: 'allow' }).permissions.deny.includes('read_url(*)'));
  assert.ok(engine.agyPermissions({ policy: 'deny' }).permissions.deny.includes('command(*)'));
  assert.ok(engine.agyPermissions({ readOnly: true, policy: 'allow' }).permissions.deny.includes('write_file(*)'));
});

test('an agy run asks for an effort level the model has, and none when its name carries one', () => {
  const args = (spec) => new engine.AgyRun({ prompt: 'x', cwd: '.', policy: 'allow', ...spec }).args();
  const carbon = args({ model: 'gemini-4-carbon', effort: 'xhigh', efforts: ['low', 'medium', 'high'] });
  assert.equal(carbon[carbon.indexOf('--effort') + 1], 'high');
  assert.ok(!args({ model: 'gemini-helium-low', effort: 'high' }).includes('--effort'));
  assert.ok(!args({ model: 'gemini-pro-orchestrator', effort: 'high', efforts: [] }).includes('--effort'));
  const resumed = args({ model: 'gemini-helium', effort: 'low', resume: 'c-1' });
  assert.equal(resumed[resumed.indexOf('--conversation') + 1], 'c-1');
  assert.equal(resumed[0], '-p=', 'stream mode, never a bare -p that would swallow the next flag');
  const first = new engine.AgyRun({ prompt: 'Làm việc', system: 'Quy tắc', model: 'm' }).firstMessage();
  assert.match(first, /^<workboard_instructions>\nQuy tắc\n<\/workboard_instructions>\n\nLàm việc$/);
  assert.equal(new engine.AgyRun({ prompt: 'Tiếp', system: 'Quy tắc', model: 'm', resume: 'c' }).firstMessage(), 'Tiếp');
});

test("removing an account's folder takes its links out as links, never what they point at", () => {
  const root = fs.mkdtempSync(path.join(ctx.root, 'links-'));
  const real = path.join(root, 'real-ssh');
  fs.mkdirSync(path.join(real, 'keys'), { recursive: true });
  fs.writeFileSync(path.join(real, 'keys', 'id'), 'secret');
  const cfg = path.join(root, 'real.gitconfig');
  fs.writeFileSync(cfg, '[user]');
  const home = path.join(root, 'acct', 'home');
  fs.mkdirSync(path.join(home, '.gemini'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini', 'token.json'), '{}');
  fs.symlinkSync(real, path.join(home, '.ssh'), 'junction');
  fs.linkSync(cfg, path.join(home, '.gitconfig'));
  agy.removeAccountDir(path.join(root, 'acct'));
  assert.equal(fs.existsSync(path.join(root, 'acct')), false);
  assert.equal(fs.readFileSync(path.join(real, 'keys', 'id'), 'utf8'), 'secret');
  assert.equal(fs.readFileSync(cfg, 'utf8'), '[user]');
});

test("agy's answers are read: sign-in, models, usage, failures", () => {
  assert.deepEqual(agy.parseLoginStatus({ code: 0, stdout: 'Signed in as a.b@example.com (Google OAuth).\n' }).email, 'a.b@example.com');
  assert.equal(agy.parseLoginStatus({ code: 1, stderr: "Error: not signed in; run 'agy.exe login' to sign in" }).signedIn, false);
  const models = agy.parseModels('gemini-4-neon-low\tGemini Neon (Low)\ngemini-4-neon-xhigh\tGemini Neon (XHigh)\nclaude-opus-5-5\tClaude Opus 5.5\n');
  assert.deepEqual(models, [
    { id: 'gemini-4-neon', label: 'Gemini Neon', efforts: ['low', 'xhigh'] },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', efforts: [] },
  ]);
  assert.equal(agy.fitEffort(['low', 'high'], 'medium'), 'high', 'the nearer level, the higher one on a tie');
  assert.equal(agy.fitEffort(['low', 'medium'], 'max'), 'medium');
  assert.equal(agy.fitEffort(undefined, 'high'), 'high');
  const usage = agy.parseUsage(
    JSON.stringify({
      command: {
        data: {
          groups: [
            { name: 'Gemini Models', description: 'Models within this group: Gemini Neon, Gemini Helium', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.25, reset_time: '2026-12-21T10:00:00Z' }] },
            { name: 'Claude and GPT models', buckets: [{ id: '3p-weekly', window: 'weekly', remaining_fraction: 1 }] },
          ],
        },
      },
    }),
  );
  assert.deepEqual(usage[0], { key: 'gemini', name: 'Gemini Models', models: ['Gemini Neon', 'Gemini Helium'], windows: [{ kind: 'five_hour', percent: 75, resetsAt: Date.parse('2026-12-21T10:00:00Z') }] });
  assert.equal(usage[1].key, '3p');
  assert.equal(agy.parseUsage('not json'), null);
  assert.equal(engine.classifyGoogleFailure('RESOURCE_EXHAUSTED: quota'), 'limit');
  assert.equal(engine.classifyGoogleFailure("Error: not signed in; run 'agy.exe login'"), 'auth');
  assert.equal(engine.classifyGoogleFailure('invalid model selection: x'), 'model');
  assert.equal(engine.classifyGoogleFailure('503 UNAVAILABLE'), 'overload');
});

test('the router reads Google per quota group and follows the order the user set', () => {
  const settings = {
    routing: { shiftFrom: 70, failover: true, order: ['google', 'claude', 'deepseek'] },
    team: {
      leader: { claude: 'claude-opus-5-5', google: 'gemini-4-neon', deepseek: 'deepseek-v4-pro' },
      tiers: { medium: { claude: 'claude-sonnet-5-5', google: 'gemini-helium', deepseek: 'deepseek-flash' }, heavy: { claude: 'claude-opus-5-5', google: 'claude-opus-5-5', deepseek: 'deepseek-v4-pro' } },
    },
    models: {},
  };
  const open = { claude: { ok: true }, deepseek: { ok: true }, google: { ok: true, groups: { gemini: { ok: false, reason: 'Gemini hết', until: 1 }, '3p': { ok: true } } } };
  // a Gemini seat moves on while the Gemini group is closed
  const medium = router.decideRoute({ tier: 'medium', settings, availability: open, googleUsed: { gemini: 10, '3p': 0 } });
  assert.equal(medium.provider, 'claude');
  assert.match(medium.reasons.join(' | '), /Gemini hết: chuyển Claude/);
  // a seat on Claude through Google draws on the other group, which is open
  const heavy = router.decideRoute({ tier: 'heavy', settings, availability: open, googleUsed: { gemini: 10, '3p': 0 } });
  assert.equal(`${heavy.provider}:${heavy.model}`, 'google:claude-opus-5-5');
  // Google switched off is simply not in the team
  const off = router.decideRoute({ tier: 'medium', settings, availability: { ...open, google: { ok: false, off: true, reason: 'tắt' } } });
  assert.equal(off.provider, 'claude');
  assert.ok(!off.reasons.join(' ').includes('tắt'));
  assert.deepEqual(router.routingOrder({ routing: { order: ['deepseek'] } }), ['deepseek', 'claude', 'google', 'chatgpt']);
  assert.deepEqual(router.parseAssign('google:gemini-4-neon@xhigh'), { provider: 'google', model: 'gemini-4-neon', effort: 'xhigh' });
});

test('refreshQuotas updates signed-in Google account quota without reloading', async () => {
  const { refreshQuotas, publicGoogle } = await import('../src/google.mjs');
  const prev = process.env.FAKE_AGY_REMAINING;
  process.env.FAKE_AGY_REMAINING = '0.27';
  try {
    await refreshQuotas();
    const machine = publicGoogle().accounts.find((a) => a.id === 'machine');
    assert.equal(machine.used.gemini, 73);
  } finally {
    if (prev === undefined) delete process.env.FAKE_AGY_REMAINING;
    else process.env.FAKE_AGY_REMAINING = prev;
  }
});
