// End-to-end: the real server and dispatcher driving the fake CLI.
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
const missionIs = (id, ...statuses) => (snap) => {
  const mission = snap.missions.find((m) => m.id === id);
  return mission && statuses.includes(mission.status) ? snap : null;
};

test('a git workspace is isolated by default', () => {
  assert.equal(workspace.repo.isGit, true);
  assert.equal(workspace.settings.isolation, 'worktree');
});

test('leader plans, the team runs it, the user merges', async () => {
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal: 'Thêm tệp kết quả' });
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'mission in review');
  const done = snap.missions.find((m) => m.id === mission.id);
  const tasks = tasksOf(snap, mission.id);

  assert.equal(tasks.length, 3);
  assert.deepEqual(tasks.map((t) => t.status), ['done', 'done', 'done']);
  assert.deepEqual(tasks[1].deps, [tasks[0].id], 'plan keys become task ids');
  assert.ok(done.worktree?.branch.startsWith('wb/'), 'mission works on its own branch');
  assert.equal(done.report, '', 'no extra run is spent on a written report unless asked for');
  assert.equal(snap.runs.filter((r) => r.missionId === mission.id).length, 4, 'one planning run and one run per task, nothing else');
  assert.equal(done.context, 'Kiểm thử bằng lệnh npm test.', 'the shared notes of the lead are kept for the workers');
  assert.ok(tasks[1].work.branch.startsWith('wbt/'), 'the editing task worked on a branch of its own');
  assert.equal(tasks[1].merged, true);
  assert.equal(tasks[0].work, null, 'a read-only task needs no branch');

  // tier decides the model: light -> Haiku, medium -> Sonnet, heavy -> Opus, each with its seat's effort
  assert.deepEqual(tasks.map((t) => `${t.route.provider}:${t.route.model}`), ['claude:claude-haiku-5-5', 'claude:claude-sonnet-5-6', 'claude:claude-opus-5-6']);
  assert.deepEqual(tasks.map((t) => t.route.effort), ['low', 'medium', 'high']);

  // the user's checkout is untouched until the merge
  assert.equal(fs.existsSync(path.join(workspace.path, 'fake-output.txt')), false);
  const diff = await ctx.api('GET', `/api/missions/${mission.id}/diff`);
  assert.deepEqual(diff.files.map((f) => f.path), ['fake-output.txt']);
  const taskDiff = await ctx.api('GET', `/api/tasks/${tasks[1].id}/diff`);
  assert.equal(taskDiff.files.length, 1);
  assert.deepEqual(tasks[1].changedFiles, ['fake-output.txt']);

  await ctx.api('POST', `/api/missions/${mission.id}/merge`);
  assert.equal(fs.readFileSync(path.join(workspace.path, 'fake-output.txt'), 'utf8'), 'done');
  const merged = (await ctx.snapshot()).missions.find((m) => m.id === mission.id);
  assert.equal(merged.status, 'done');
  assert.equal(fs.existsSync(done.worktree.path), false, 'worktree is removed after the merge');
});

test('the real Claude limit reading reaches the board', async () => {
  const snap = await ctx.snapshot();
  assert.equal(snap.providers.claude.usedPercent, 35);
  assert.equal(snap.providers.claude.windows.find((w) => w.kind === 'seven_day').status, 'allowed');
});

test('a Claude limit moves the task to DeepSeek', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Thử chuyển tải ${plan([{ key: 'a', title: 'Việc chạm giới hạn', role: 'build', tier: 'medium', brief: 'Làm việc. [[limit]]', dependsOn: [] }])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'failover mission finished');
  const [task] = tasksOf(snap, mission.id);
  assert.equal(task.status, 'done');
  assert.equal(task.route.provider, 'deepseek');
  assert.equal(task.route.model, 'deepseek-flash');
  assert.equal(task.failovers, 1);
  assert.equal(task.runIds.length, 2);
  assert.ok(snap.providers.claude.limitedUntil > Date.now(), 'Claude is marked limited until the window resets');
  const feed = snap.missions.find((m) => m.id === mission.id).feed.map((f) => f.type);
  assert.ok(feed.includes('reroute'));
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('while Claude is limited, auto routing sends new work to DeepSeek and says why', async () => {
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal: 'Việc đơn khi Claude hết hạn mức', mode: 'single' });
  const snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'single task finished');
  const [task] = tasksOf(snap, mission.id);
  assert.equal(task.route.provider, 'deepseek');
  assert.match(task.route.reasons.join(' '), /chạm giới hạn/);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a pinned model is respected, and waits rather than switching', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: 'Việc ghim Claude',
    mode: 'single',
    assign: 'claude:opus',
  });
  const snap = await ctx.until((s) => {
    const task = tasksOf(s, mission.id)[0];
    return task?.wait ? s : null;
  }, 'pinned task waiting');
  const [task] = tasksOf(snap, mission.id);
  assert.equal(task.status, 'todo');
  assert.match(task.wait, /chạm giới hạn/);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('an approval is asked, answered, and can be remembered', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Thử duyệt lệnh ${plan([{ key: 'a', title: 'Chạy lệnh', role: 'build', tier: 'light', brief: 'Chạy thử. [[bash:npm test -- --run]]', dependsOn: [] }])}`,
  });
  const waiting = await ctx.until((s) => s.runs.find((r) => r.missionId === mission.id && r.pendingPermission), 'permission request');
  assert.equal(waiting.pendingPermission.tool, 'Bash');
  assert.match(waiting.pendingPermission.label, /npm test/);
  await ctx.api('POST', `/api/runs/${waiting.id}/permission`, { requestId: waiting.pendingPermission.requestId, allow: true, remember: true });
  const snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'approved mission finished');
  assert.match(tasksOf(snap, mission.id)[0].result, /Đã chạy npm test/);
  const rules = snap.workspaces.find((w) => w.id === workspace.id).settings.allow;
  assert.deepEqual(rules, [{ tool: 'Bash', prefix: 'npm test' }]);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);

  // the remembered rule answers the next one without asking
  const again = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Thử lại ${plan([{ key: 'a', title: 'Chạy lệnh lần hai', role: 'build', tier: 'light', brief: 'Chạy thử. [[bash:npm test]]', dependsOn: [] }])}`,
  });
  const snap2 = await ctx.until(missionIs(again.id, 'review', 'done'), 'auto-approved mission finished');
  assert.match(tasksOf(snap2, again.id)[0].result, /Đã chạy npm test/);
  await ctx.api('POST', `/api/missions/${again.id}/discard`);
});

test('a question from a worker blocks the task until the user answers', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Thử hỏi lại ${plan([
      { key: 'a', title: 'Việc cần hỏi', role: 'build', tier: 'light', brief: 'Làm. [[ask:Dùng cổng nào?]]', dependsOn: [] },
      { key: 'b', title: 'Việc sau', role: 'docs', tier: 'light', brief: 'Viết tài liệu.', dependsOn: ['a'] },
    ])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'attention'), 'mission needs attention');
  const [first, second] = tasksOf(snap, mission.id);
  assert.equal(first.status, 'blocked');
  assert.deepEqual(first.needs, { type: 'question', text: 'Dùng cổng nào?' });
  assert.equal(second.status, 'todo', 'dependents do not start');

  await ctx.api('POST', `/api/tasks/${first.id}/message`, { text: 'Dùng cổng 8080' });
  const done = await ctx.until(missionIs(mission.id, 'review', 'done'), 'mission finished after the answer');
  const tasks = tasksOf(done, mission.id);
  assert.deepEqual(tasks.map((t) => t.status), ['done', 'done']);
  const runs = done.runs.filter((r) => r.taskId === first.id);
  assert.equal(runs.length, 2);
  assert.equal(runs[1].resumed, true);
  assert.equal(runs[1].sessionId, runs[0].sessionId, 'the answer continues the same session');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a running worker can be steered and stopped', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Thử điều khiển ${plan([{ key: 'a', title: 'Việc chạy lâu', role: 'build', tier: 'light', brief: 'Làm chậm. [[slow:2500]]', dependsOn: [] }])}`,
  });
  const run = await ctx.until((s) => s.runs.find((r) => r.missionId === mission.id && r.kind === 'task' && r.status === 'running' && r.tools > 0), 'task run started');
  const sent = await ctx.api('POST', `/api/runs/${run.id}/message`, { text: 'Nhớ thêm chú thích' });
  assert.equal(sent.delivered, 'live');
  const snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'steered mission finished');
  assert.match(tasksOf(snap, mission.id)[0].result, /Đã nhận chỉ dẫn: Nhớ thêm chú thích/);
  const { events } = await ctx.api('GET', `/api/runs/${run.id}/events`);
  assert.ok(events.some((e) => e.k === 'user' && e.text === 'Nhớ thêm chú thích'));
  assert.ok(events.some((e) => e.k === 'result' && e.ok));
  assert.deepEqual(events.map((e) => e.i), events.map((_, i) => i + 1), 'events are numbered in order');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);

  const second = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Thử dừng ${plan([{ key: 'a', title: 'Việc sẽ bị dừng', role: 'build', tier: 'light', brief: 'Làm chậm. [[slow:5000]]', dependsOn: [] }])}`,
  });
  const live = await ctx.until((s) => s.runs.find((r) => r.missionId === second.id && r.kind === 'task' && r.status === 'running' && r.tools > 0), 'second run started');
  await ctx.api('POST', `/api/runs/${live.id}/stop`);
  const stopped = await ctx.until((s) => (tasksOf(s, second.id)[0]?.status === 'blocked' ? s : null), 'task stopped');
  assert.equal(tasksOf(stopped, second.id)[0].needs.type, 'stopped');
  assert.equal(stopped.runs.find((r) => r.id === live.id).status, 'stopped');
  await ctx.api('POST', `/api/missions/${second.id}/discard`);
});

test('a failed task is retried on a stronger tier, then reported', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Thử lỗi ${plan([{ key: 'a', title: 'Việc lỗi', role: 'build', tier: 'light', brief: 'Sẽ lỗi. [[fail]]', dependsOn: [] }])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'attention'), 'mission needs attention after failure');
  const [task] = tasksOf(snap, mission.id);
  assert.equal(task.status, 'failed');
  assert.equal(task.tier, 'medium', 'escalated one tier');
  assert.equal(task.attempts, 2);
  assert.match(task.error, /Simulated failure/);
  await ctx.api('POST', `/api/tasks/${task.id}/skip`);
  await ctx.until(missionIs(mission.id, 'review', 'done'), 'mission closes once the failed task is skipped');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a Claude session can lead: it brings the plan and waits for results', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    mode: 'manual',
    origin: 'claude',
    title: 'Do Claude dẫn dắt',
    goal: 'Mục tiêu do phiên Claude đưa vào',
    tasks: [
      { key: 'one', title: 'Bước một', role: 'build', tier: 'light', brief: 'Làm. [[write:lead.txt|1]]', dependsOn: [] },
      { key: 'two', title: 'Bước hai', role: 'review', tier: 'heavy', brief: 'Xem.', dependsOn: ['one'] },
    ],
  });
  let rev = 0;
  let state;
  for (let i = 0; i < 40; i += 1) {
    state = await ctx.api('GET', `/api/missions/${mission.id}/wait?rev=${rev}&timeout=5`);
    rev = state.mission.rev;
    if (['review', 'done', 'attention'].includes(state.mission.status)) break;
  }
  assert.equal(state.mission.status, 'review');
  assert.equal(state.mission.report, '', 'no extra report when a Claude session leads');
  assert.deepEqual(state.tasks.map((t) => t.status).sort(), ['done', 'done']);
  await ctx.api('POST', `/api/missions/${mission.id}/keep`);
  const kept = (await ctx.snapshot()).missions.find((m) => m.id === mission.id);
  assert.equal(kept.worktree.kept, true);
});

test('requests from another site are refused', async () => {
  const res = await fetch(`${ctx.app.url}/api/workspaces`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://example.com' },
    body: JSON.stringify({ path: workspace.path }),
  });
  assert.equal(res.status, 403);
});
