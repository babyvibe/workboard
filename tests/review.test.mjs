// The leader's side of a mission: who leads it, the checks, and work sent back
// until it is what was asked for.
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
const missionIs = (id, ...statuses) => (snap) => {
  const mission = missionOf(snap, id);
  return mission && statuses.includes(mission.status) ? snap : null;
};
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');

test('the leader a mission names plans it, checks each task, and sends back what falls short', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    leaderAssign: 'deepseek:deepseek-flash@low',
    review: 'task',
    goal: `Viết tệp hai dòng ${plan([
      { key: 'a', title: 'Viết tệp', role: 'build', tier: 'light', brief: 'Tạo tệp. [[write:a.txt|v1]] [[reject:1|Thiếu dòng hai {{write:a.txt|v1+v2}}]]', files: ['a.txt'], dependsOn: [] },
      { key: 'b', title: 'Đọc lại', role: 'scout', tier: 'light', brief: 'Đọc tệp.', dependsOn: ['a'] },
    ])}`,
  });
  assert.equal(mission.leaderAssign, 'deepseek:deepseek-flash@low');
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'checked mission in review');
  const [task, reader] = tasksOf(snap, mission.id);
  const runs = runsOf(snap, mission.id);

  assert.deepEqual(runs.map((r) => r.kind), ['plan', 'task', 'check', 'task', 'check', 'task']);
  for (const lead of [runs[0], runs[2], runs[4]]) {
    assert.deepEqual([lead.provider, lead.model, lead.effort], ['deepseek', 'deepseek-flash', 'low'], 'the named leader plans and checks');
  }
  assert.equal(runs[1].provider, 'claude', 'workers still follow the routing policy');

  // the fix went to the session that did the work, the second look to the session that checked
  assert.equal(runs[3].fixing, true);
  assert.equal(runs[3].resumed, true);
  assert.equal(runs[3].sessionId, runs[1].sessionId);
  assert.equal(runs[4].resumed, true);
  assert.equal(runs[4].sessionId, runs[2].sessionId);

  assert.equal(task.status, 'done');
  assert.equal(task.merged, true);
  assert.equal(task.phase, null);
  assert.equal(task.reviewRounds, 1);
  assert.deepEqual(task.reviews.map((r) => r.verdict), ['fix', 'pass']);
  assert.equal(task.verdict.verdict, 'pass');
  assert.equal(read(missionOf(snap, mission.id).worktree.path, 'a.txt'), 'v1+v2', 'only the corrected work was merged');

  // a read-only task has nothing to check, and it waited for the checked work
  assert.equal(reader.verdict ?? null, null);
  assert.ok(runs[5].startedAt >= runs[4].startedAt);

  const feed = missionOf(snap, mission.id).feed.map((f) => f.type);
  for (const type of ['check', 'check-fix', 'check-pass']) assert.ok(feed.includes(type), `feed has ${type}`);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('work the leader keeps rejecting stops for the user after the set number of rounds', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    review: 'task',
    goal: `Việc khó chiều ${plan([{ key: 'a', title: 'Việc khó chiều', role: 'build', tier: 'light', brief: 'Tạo. [[write:b.txt|x]] [[reject:9|Vẫn chưa đúng]]', files: ['b.txt'], dependsOn: [] }])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'attention'), 'mission waits for the user');
  const [task] = tasksOf(snap, mission.id);
  assert.equal(task.status, 'blocked');
  assert.equal(task.needs.type, 'rejected');
  assert.match(task.needs.text, /Vẫn chưa đúng/);
  assert.equal(task.reviewRounds, 2, 'two rounds by default');
  assert.deepEqual(runsOf(snap, mission.id).map((r) => r.kind), ['plan', 'task', 'check', 'task', 'check', 'task', 'check']);
  assert.equal(task.merged, false, 'rejected work is not merged');

  // the user has the last word
  await ctx.api('POST', `/api/tasks/${task.id}/approve`);
  const done = await ctx.until(missionIs(mission.id, 'review'), 'mission finished after approval');
  assert.equal(tasksOf(done, mission.id)[0].merged, true);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('when the leader cannot check, the work is taken as it is and marked so', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    review: 'task',
    goal: `Soát lỗi ${plan([
      { key: 'a', title: 'Soát bị lỗi', role: 'build', tier: 'light', brief: 'Tạo. [[write:c1.txt|x]] [[checkfail]]', files: ['c1.txt'], dependsOn: [] },
      { key: 'b', title: 'Soát trả lời sai dạng', role: 'build', tier: 'light', brief: 'Tạo. [[write:c2.txt|x]] [[checkbad]]', files: ['c2.txt'], dependsOn: [] },
    ])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'mission finished without a verdict');
  const tasks = tasksOf(snap, mission.id);
  assert.deepEqual(tasks.map((t) => t.status), ['done', 'done']);
  assert.deepEqual(tasks.map((t) => t.verdict.verdict), ['unchecked', 'unchecked']);
  assert.match(tasks[0].verdict.summary, /không soát được/);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('the leader checks the whole result against the goal and sends a task back', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    review: 'mission',
    goal: `Hai tệp [[finalfix:a|Thiếu tệp thứ hai {{write:d2.txt|two}}]] ${plan([
      { key: 'a', title: 'Tệp một', role: 'build', tier: 'light', brief: 'Tạo. [[write:d1.txt|one]]', files: ['d1.txt'], dependsOn: [] },
      { key: 'b', title: 'Tài liệu', role: 'docs', tier: 'light', brief: 'Ghi. [[write:d.md|doc]]', files: ['d.md'], dependsOn: ['a'] },
    ])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'mission passed the final check');
  const done = missionOf(snap, mission.id);
  const runs = runsOf(snap, mission.id);
  assert.deepEqual(runs.map((r) => r.kind), ['plan', 'task', 'task', 'final', 'task', 'final'], 'one check of the whole, not one per task');
  assert.equal(runs[4].taskId, tasksOf(snap, mission.id)[0].id, 'the task the leader named got the fix');
  assert.equal(runs[4].sessionId, runs[1].sessionId, 'in the session that did the work');
  assert.equal(runs[5].sessionId, runs[3].sessionId, 'the second look continues the first');
  assert.equal(done.finalRounds, 1);
  assert.equal(done.verdict.verdict, 'pass');
  assert.match(done.report, /đạt mục tiêu/, "the leader's verdict is the report");
  assert.equal(read(done.worktree.path, 'd2.txt'), 'two');
  assert.deepEqual(tasksOf(snap, mission.id).map((t) => t.merged), [true, true]);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('what no task covered becomes a new task', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    review: 'mission',
    goal: `Một tệp [[finalnew:Thêm tệp ghi chú {{write:n.txt|note}}]] ${plan([{ key: 'a', title: 'Tệp chính', role: 'build', tier: 'light', brief: 'Tạo. [[write:m.txt|main]]', files: ['m.txt'], dependsOn: [] }])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'mission finished with the added task');
  const tasks = tasksOf(snap, mission.id);
  assert.equal(tasks.length, 2);
  assert.match(tasks[1].title, /Thêm tệp ghi chú/);
  assert.deepEqual(tasks.map((t) => t.status), ['done', 'done']);
  assert.equal(read(missionOf(snap, mission.id).worktree.path, 'n.txt'), 'note');
  assert.equal(missionOf(snap, mission.id).verdict.verdict, 'pass');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a result the leader never accepts is handed over with its verdict, not looped forever', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    review: 'mission',
    goal: `Không bao giờ đủ [[finalalways:a|Chưa đủ]] ${plan([{ key: 'a', title: 'Việc', role: 'build', tier: 'light', brief: 'Tạo. [[write:e.txt|x]]', files: ['e.txt'], dependsOn: [] }])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'mission handed over unresolved');
  const done = missionOf(snap, mission.id);
  assert.deepEqual(runsOf(snap, mission.id).map((r) => r.kind), ['plan', 'task', 'final', 'task', 'final', 'task', 'final']);
  assert.equal(done.verdict.verdict, 'fix');
  assert.equal(done.finalRounds, 2);
  assert.ok(done.feed.some((f) => f.type === 'check-fix' && /sau 2 lần trả lại/.test(f.text)));

  // the user can still ask for another look later
  await ctx.api('POST', `/api/missions/${mission.id}/review`);
  const again = await ctx.until((s) => (runsOf(s, mission.id).filter((r) => r.kind === 'final').length >= 4 && missionOf(s, mission.id).status === 'review' ? s : null), 'second request for a check');
  assert.equal(missionOf(again, mission.id).status, 'review');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('both checks on: one task the leader already passed is not checked twice', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    review: 'both',
    mode: 'single',
    goal: 'Một việc nhỏ [[write:one.txt|1]]',
  });
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'single task checked once');
  assert.deepEqual(runsOf(snap, mission.id).map((r) => r.kind), ['task', 'check']);
  assert.equal(tasksOf(snap, mission.id)[0].verdict.verdict, 'pass');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('with "approve each task" on, the leader checks first and the user approves after', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    review: 'task',
    approval: 'each',
    mode: 'single',
    goal: 'Việc cần duyệt [[write:ap.txt|1]]',
  });
  const snap = await ctx.until(missionIs(mission.id, 'attention'), 'task waits for the user');
  const [task] = tasksOf(snap, mission.id);
  assert.equal(task.status, 'review');
  assert.equal(task.verdict.verdict, 'pass');
  assert.equal(task.merged, false);
  await ctx.api('POST', `/api/tasks/${task.id}/approve`);
  await ctx.until(missionIs(mission.id, 'review'), 'approved');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('the review setting and the leader can be changed on a mission', async () => {
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', autoStart: false, goal: 'Chưa chạy [[write:opt.txt|1]]' });
  assert.equal(mission.review, 'off', 'the default of this test run');
  const changed = await ctx.api('PATCH', `/api/missions/${mission.id}`, { review: 'both', leaderAssign: 'claude:claude-sonnet-5-6@medium' });
  assert.equal(changed.review, 'both');
  assert.equal(changed.leaderAssign, 'claude:claude-sonnet-5-6@medium');
  const ignored = await ctx.api('PATCH', `/api/missions/${mission.id}`, { review: 'sometimes', leaderAssign: 'nobody' });
  assert.equal(ignored.review, 'both');
  assert.equal(ignored.leaderAssign, 'claude:claude-sonnet-5-6@medium');
  await ctx.api('POST', `/api/missions/${mission.id}/start`);
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'mission with changed options finished');
  const check = runsOf(snap, mission.id).find((r) => r.kind === 'check');
  assert.deepEqual([check.provider, check.model, check.effort], ['claude', 'claude-sonnet-5-6', 'medium']);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});
