// Lines of work, follow-up requests, sessions Claude Code already has, and the model check.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { plan, setup } from './helpers.mjs';

let ctx;
let workspace;

before(async () => {
  ctx = await setup();
  workspace = await ctx.api('POST', '/api/workspaces', { path: ctx.makeRepo() });
});
after(() => ctx.cleanup());

const tasksOf = (snap, missionId) => snap.tasks.filter((t) => t.missionId === missionId).sort((a, b) => a.order - b.order);
const runsOf = (snap, missionId) => snap.runs.filter((r) => r.missionId === missionId);
const missionOf = (snap, id) => snap.missions.find((m) => m.id === id);
const threadOf = (snap, id) => snap.threads.find((t) => t.id === id);
const missionIs = (id, ...statuses) => (snap) => {
  const mission = missionOf(snap, id);
  return mission && statuses.includes(mission.status) ? snap : null;
};
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');

test('a request opens a line of work, and the next request in it knows what came before', async () => {
  const first = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal: 'Dựng phần báo cáo\nvới một tệp kết quả' });
  assert.ok(first.threadId, 'every mission belongs to a line of work');
  let snap = await ctx.until(missionIs(first.id, 'review'), 'first request finished');
  const thread = threadOf(snap, first.threadId);
  assert.equal(thread.title, 'Dựng phần báo cáo', "the leader's short title names the line");
  assert.equal(thread.memory, 'Kiểm thử bằng lệnh npm test.', 'what the leader learnt is kept as the first note');
  assert.equal(thread.memoryBy, 'leader');
  assert.equal(missionOf(snap, first.id).summary, 'Kế hoạch mẫu của CLI giả lập.', 'a first request has nothing to be told');
  await ctx.api('POST', `/api/missions/${first.id}/merge`);

  const second = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, threadId: thread.id, goal: 'Thêm biểu đồ' });
  assert.equal(second.threadId, thread.id);
  snap = await ctx.until(missionIs(second.id, 'review'), 'second request finished');
  assert.equal(missionOf(snap, second.id).summary, 'Kế hoạch mẫu, có ghi nhớ của luồng.', 'the leader of the next request is given the notes');
  assert.equal(snap.threads.filter((t) => t.workspaceId === workspace.id).length, 1, 'no new line was opened');

  // a one-task request gets the notes and the earlier requests directly, at no extra run
  const third = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, threadId: thread.id, mode: 'single', autoStart: false, goal: 'Sửa một dòng' });
  assert.match(third.context, /Kiểm thử bằng lệnh npm test\./);
  assert.match(third.context, /Dựng phần báo cáo \[merged\]/);
  assert.match(third.context, /Thêm biểu đồ \[finished but NOT merged/);
  assert.ok(third.feed.some((f) => /chưa gộp/.test(f.text)), 'the user is told the new request does not sit on unmerged work');
  await ctx.api('DELETE', `/api/missions/${third.id}`);
  await ctx.api('POST', `/api/missions/${second.id}/discard`);
});

test('a line of work has its folders, its notes and its own defaults', async () => {
  const thread = await ctx.api('POST', '/api/threads', { workspaceId: workspace.id, title: 'Kênh Telegram', scope: 'src/telegram/, .\\electron\\ipc\\telegram ; src/telegram', review: 'task', leaderAssign: 'deepseek:deepseek-v4-pro' });
  assert.deepEqual(thread.scope, ['src/telegram', 'electron/ipc/telegram']);
  const noted = await ctx.api('PATCH', `/api/threads/${thread.id}`, { memory: 'Luôn chạy npm test trước khi báo xong.', memoryLock: true });
  assert.equal(noted.memoryBy, 'user');

  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    threadId: thread.id,
    goal: `Thêm lệnh mới ${plan([{ key: 'a', title: 'Thêm lệnh', role: 'build', tier: 'light', brief: 'Tạo. [[write:src/telegram/cmd.js|x]]', files: ['src/telegram/cmd.js'], dependsOn: [] }], { notes: 'Ghi chú mới của leader.' })}`,
  });
  assert.equal(mission.review, 'task', "the line's review setting is the default for its requests");
  assert.equal(mission.leaderAssign, 'deepseek:deepseek-v4-pro');
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'request in the line finished');
  assert.equal(runsOf(snap, mission.id)[0].model, 'deepseek-v4-pro');
  assert.ok(runsOf(snap, mission.id).some((r) => r.kind === 'check'));
  assert.equal(threadOf(snap, thread.id).memory, 'Luôn chạy npm test trước khi báo xong.', 'locked notes are not rewritten by the leader');
  assert.equal(threadOf(snap, thread.id).title, 'Kênh Telegram', 'a title the user gave is kept');

  await ctx.api('PATCH', `/api/threads/${thread.id}`, { memoryLock: false });
  const next = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    threadId: thread.id,
    review: 'off',
    goal: `Thêm lệnh nữa ${plan([{ key: 'a', title: 'Thêm lệnh', role: 'scout', tier: 'light', brief: 'Đọc.', dependsOn: [] }], { notes: 'Lệnh nằm ở src/telegram/cmd.js.' })}`,
  });
  const after2 = await ctx.until(missionIs(next.id, 'review', 'done'), 'second request in the line finished');
  assert.equal(threadOf(after2, thread.id).memory, 'Lệnh nằm ở src/telegram/cmd.js.', 'the leader updates the notes when they are not locked');
  assert.equal(threadOf(after2, thread.id).memoryBy, 'leader');

  await ctx.api('DELETE', `/api/threads/${thread.id}`);
  const gone = await ctx.snapshot();
  assert.equal(threadOf(gone, thread.id), undefined);
  assert.equal(missionOf(gone, mission.id), undefined, 'its requests go with it');
});

test('asking for a change after the work is done goes back to the agent that did it', async () => {
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: 'Tạo tệp [[write:f.txt|one]]' });
  let snap = await ctx.until(missionIs(mission.id, 'review'), 'single task finished');
  const dir = missionOf(snap, mission.id).worktree.path;
  assert.equal(read(dir, 'f.txt'), 'one');

  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Đổi nội dung thành hai [[write:f.txt|two]]' });
  snap = await ctx.until((s) => (missionOf(s, mission.id).status === 'review' && tasksOf(s, mission.id)[0].attempts === 2 ? s : null), 'change applied');
  const [task] = tasksOf(snap, mission.id);
  const runs = runsOf(snap, mission.id);
  assert.deepEqual(runs.map((r) => r.kind), ['task', 'task'], 'one task to choose from: no leader run is spent on choosing');
  assert.equal(runs[1].resumed, true);
  assert.equal(runs[1].sessionId, runs[0].sessionId, 'the same session, so nothing is read twice');
  assert.equal(read(dir, 'f.txt'), 'two');
  assert.equal(task.merged, true);
  assert.equal(task.asks.length, 1);
  const [request] = missionOf(snap, mission.id).requests;
  assert.equal(request.status, 'applied');
  assert.match(request.summary, /Giao lại cho/);

  // once the mission is merged its branches are gone: the next request is a new one in the same line
  await ctx.api('POST', `/api/missions/${mission.id}/merge`);
  await assert.rejects(() => ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Thêm nữa' }), (error) => error.status === 409 && /cùng luồng/.test(error.message));
});

test('with several tasks, the leader decides whose the new request is', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Hai phần ${plan([
      { key: 'a', title: 'Phần một', role: 'build', tier: 'light', brief: 'Tạo. [[write:g1.txt|A]]', files: ['g1.txt'], dependsOn: [] },
      { key: 'b', title: 'Phần hai', role: 'build', tier: 'light', brief: 'Tạo. [[write:g2.txt|B]]', files: ['g2.txt'], dependsOn: [] },
    ])}`,
  });
  let snap = await ctx.until(missionIs(mission.id, 'review'), 'two-part mission finished');
  const dir = missionOf(snap, mission.id).worktree.path;
  const answer = {
    summary: 'Giao lại phần một, thêm một việc mới.',
    fixes: [{ task: 'a', fix: 'Đổi nội dung [[write:g1.txt|A2]]' }],
    tasks: [{ key: 'c', title: 'Phần ba', role: 'build', tier: 'light', brief: 'Tạo. [[write:g3.txt|C]]', files: ['g3.txt'], dependsOn: ['a'] }],
  };
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: `Sửa phần một và thêm phần ba <<followup>>${JSON.stringify(answer)}<<end>>` });
  snap = await ctx.until((s) => (missionOf(s, mission.id).status === 'review' && tasksOf(s, mission.id).length === 3 ? s : null), 'follow-up finished');
  const tasks = tasksOf(snap, mission.id);
  const runs = runsOf(snap, mission.id);
  assert.equal(runs.filter((r) => r.kind === 'followup').length, 1);
  assert.deepEqual(tasks.map((t) => t.status), ['done', 'done', 'done']);
  assert.equal(tasks[0].attempts, 2, 'the task the leader named fixed its own work');
  assert.equal(tasks[1].attempts, 1, 'the other one was left alone');
  assert.deepEqual(tasks[2].deps, [tasks[0].id], 'a new task can wait for an existing one');
  assert.deepEqual([read(dir, 'g1.txt'), read(dir, 'g2.txt'), read(dir, 'g3.txt')], ['A2', 'B', 'C']);
  assert.equal(missionOf(snap, mission.id).requests[0].summary, 'Giao lại phần một, thêm một việc mới.');

  // the user can also name the task, or ask for a new one, without a leader run
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Đổi phần hai [[write:g2.txt|B2]]', target: tasks[1].id });
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Thêm phần bốn [[write:g4.txt|D]]', target: 'new' });
  snap = await ctx.until((s) => (missionOf(s, mission.id).status === 'review' && tasksOf(s, mission.id).length === 4 && tasksOf(s, mission.id)[1].attempts === 2 ? s : null), 'direct follow-ups finished');
  assert.equal(runsOf(snap, mission.id).filter((r) => r.kind === 'followup').length, 1);
  assert.deepEqual([read(dir, 'g2.txt'), read(dir, 'g4.txt')], ['B2', 'D']);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a session Claude Code already has can be listed and carried on, without touching the original', async () => {
  const repo = ctx.makeRepo('with-sessions');
  const ws = await ctx.api('POST', '/api/workspaces', { path: repo });
  const folder = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', path.resolve(repo).replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const id = '11111111-2222-4333-8444-555555555555';
  const line = (obj) => `${JSON.stringify({ sessionId: id, ...obj })}\n`;
  const file = path.join(folder, `${id}.jsonl`);
  fs.writeFileSync(
    file,
    line({ type: 'user', cwd: repo, entrypoint: 'claude-desktop', timestamp: '2026-11-01T08:00:00.000Z', message: { role: 'user', content: 'Dựng trang cài đặt' } }) +
      line({ type: 'assistant', timestamp: '2026-11-01T08:01:00.000Z', message: { role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Xong.' }], usage: { input_tokens: 10, cache_read_input_tokens: 42000, cache_creation_input_tokens: 500, output_tokens: 5 } } }) +
      line({ type: 'custom-title', customTitle: 'Trang cài đặt' }) +
      line({ type: 'last-prompt', lastPrompt: 'Thêm nút lưu' }),
  );
  // a session with no answer in it is not worth offering
  fs.writeFileSync(path.join(folder, '99999999-2222-4333-8444-555555555555.jsonl'), line({ type: 'user', cwd: repo, message: { role: 'user', content: 'chưa ai trả lời' } }));
  const before = fs.readFileSync(file, 'utf8');

  const { sessions } = await ctx.api('GET', `/api/workspaces/${ws.id}/sessions`);
  assert.equal(sessions.length, 1);
  assert.deepEqual(
    [sessions[0].id, sessions[0].title, sessions[0].model, sessions[0].provider, sessions[0].context, sessions[0].lastPrompt, sessions[0].entrypoint],
    [id, 'Trang cài đặt', 'claude-sonnet-5-5', 'claude', 42510, 'Thêm nút lưu', 'claude-desktop'],
  );

  await assert.rejects(
    () => ctx.api('POST', `/api/workspaces/${ws.id}/sessions/${id}/continue`, { text: 'Làm tiếp', assign: 'deepseek:deepseek-flash' }),
    (error) => error.status === 400 && /chỉ tiếp tục được bằng model của Claude/.test(error.message),
  );

  const mission = await ctx.api('POST', `/api/workspaces/${ws.id}/sessions/${id}/continue`, { text: 'Thêm nút lưu [[write:s.txt|ok]]' });
  const snap = await ctx.until(missionIs(mission.id, 'done'), 'continued session finished');
  const [task] = tasksOf(snap, mission.id);
  const [run] = runsOf(snap, mission.id);
  assert.equal(missionOf(snap, mission.id).worktree, null, 'it runs where the session lives, not on a branch');
  assert.deepEqual([task.route.provider, task.route.model], ['claude', 'claude-sonnet-5-5'], 'on the model the session was using');
  assert.equal(run.seeded, true);
  assert.equal(run.resumed, true);
  assert.notEqual(run.sessionId, id, 'the work continues in a fork');
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the original session is untouched');
  assert.equal(read(repo, 's.txt'), 'ok');
  assert.equal(threadOf(snap, mission.threadId).title, 'Trang cài đặt', 'the line of work is named after the session');
  assert.equal(missionOf(snap, mission.id).review, 'off');

  // a follow-up stays in Workboard's own fork of it
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Thêm nữa [[write:s2.txt|ok2]]' });
  const again = await ctx.until((s) => (missionOf(s, mission.id).status === 'done' && tasksOf(s, mission.id)[0].attempts === 2 ? s : null), 'follow-up on the continued session');
  const runs = runsOf(again, mission.id);
  assert.equal(runs[1].sessionId, run.sessionId);
  assert.equal(runs[1].seeded, false);
});

test('a model can be asked whether it runs, and as what', async () => {
  const good = await ctx.api('POST', '/api/models/check', { provider: 'claude', model: 'claude-opus-5-6' });
  assert.equal(good.ok, true);
  assert.equal(good.runsAs, 'claude-opus-5-6');
  const alias = await ctx.api('POST', '/api/models/check', { provider: 'claude', model: 'opus' });
  assert.equal(alias.runsAs, 'claude-opus-fake', 'an alias shows the model it really resolves to');
  const bad = await ctx.api('POST', '/api/models/check', { provider: 'claude', model: 'claude-unsupported-1' });
  assert.equal(bad.ok, false);
  assert.match(bad.note, /does not support this model/);
  const snap = await ctx.snapshot();
  assert.deepEqual(Object.keys(snap.providers.models).sort(), ['claude:claude-opus-5-6', 'claude:claude-unsupported-1', 'claude:opus']);
  await assert.rejects(() => ctx.api('POST', '/api/models/check', { provider: 'openai', model: 'x' }), /không hợp lệ/);
});
