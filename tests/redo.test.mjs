// Doing a mission again: only what is not finished, every task of the plan, or from a new plan.
// Whatever the earlier go left behind (a run, a folder, a check, a hand-over) must not reach the new one.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { plan, setup, startMcp } from './helpers.mjs';

let ctx;

const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', encoding: 'utf8' }).trim();
const has = (dir, file) => fs.existsSync(path.join(dir, file));
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const write = (dir, file, text) => fs.writeFileSync(path.join(dir, file), text);
const missionOf = (snap, id) => snap.missions.find((m) => m.id === id);
const tasksOf = (snap, id) => snap.tasks.filter((t) => t.missionId === id).sort((a, b) => a.order - b.order);
const taskOf = (snap, id, key) => snap.tasks.find((t) => t.missionId === id && t.key === key);
const runsOf = (snap, id, kind) => snap.runs.filter((r) => r.missionId === id && (!kind || r.kind === kind));
const missionIs = (id, ...statuses) => (snap) => {
  const mission = missionOf(snap, id);
  return mission && statuses.includes(mission.status) ? snap : null;
};
/** Only the user's branch, only the user's folder: nothing of any go is left in the repository. */
function assertClean(repo, label = '') {
  assert.equal(git(repo, 'branch', '--list', '--format=%(refname:short)'), 'main', `no branch is left behind ${label}`);
  assert.equal(git(repo, 'worktree', 'list').split('\n').length, 1, `no working folder is left behind ${label}`);
}
const texts = (mission, type) => (mission.feed || []).filter((f) => !type || f.type === type).map((f) => f.text);
/** What the task's agents were told, one prompt per run. */
const prompts = (title) => ctx.claudeMessages().filter((m) => m.kind === 'work' && m.text.includes(`# Your task: ${title}\n`)).map((m) => m.text);

async function workspaceFor(name, settings = {}) {
  const repo = ctx.makeRepo(name);
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  if (Object.keys(settings).length) await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings });
  return { repo, id: workspace.id };
}
const single = (workspace, goal, extra = {}) => ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal, ...extra });
const redo = (id, body) => ctx.api('POST', `/api/missions/${id}/redo`, body);

before(async () => {
  ctx = await setup({ handover: 'direct' });
});
after(() => ctx.cleanup());

test('the unfinished part is done again from a clean folder, and what is done stays', async () => {
  const workspace = await workspaceFor('open');
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    mode: 'manual',
    goal: 'Ba phần',
    tasks: [
      { key: 'a', title: 'Phần A', role: 'build', tier: 'light', brief: '[[write:a.txt|a]]', files: ['a.txt'] },
      { key: 'b', title: 'Phần B', role: 'build', tier: 'light', brief: '[[once:rawwrite:junk.txt|x]] [[once:slow:60000]] [[write:b.txt|b]]', files: ['b.txt'], depends_on: ['a'] },
      { key: 'c', title: 'Phần C', role: 'build', tier: 'light', brief: '[[write:c.txt|c]]', files: ['c.txt'], depends_on: ['b'] },
    ],
  });
  const started = await ctx.until((snap) => {
    const task = taskOf(snap, mission.id, 'b');
    return task?.work && has(task.work.path, 'junk.txt') ? snap : null;
  }, 'B to be at work, with something written');
  const first = taskOf(started, mission.id, 'b');
  const kept = taskOf(started, mission.id, 'a').lastRunId;

  const answer = redo(mission.id, { scope: 'open', note: 'Lần này đừng để lại tệp rác' });
  await assert.rejects(ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'thêm gì đó' }), /đang được dọn để làm lại/, 'nothing else may change it meanwhile');
  const again = await answer;
  assert.equal(again.redone, 1);
  assert.equal(again.status, 'running');
  assert.equal(has(first.work.path, 'junk.txt'), false, 'the folder of the first attempt is gone');

  const snap = await ctx.until(missionIs(mission.id, 'done'), 'the mission to be done');
  const [a, b, c] = tasksOf(snap, mission.id);
  assert.equal(a.lastRunId, kept, 'finished work is not done twice');
  assert.deepEqual([b.status, b.attempts, b.runIds.length], ['done', 1, 2], 'the second go counts from one, and the first stays in the history');
  assert.notEqual(b.work.path, first.work.path, 'its folder has a name of its own');
  assert.equal(c.status, 'done');
  assert.equal(snap.runs.find((r) => r.id === first.lastRunId).status, 'stopped');
  assert.deepEqual(['a.txt', 'b.txt', 'c.txt', 'junk.txt'].map((f) => has(workspace.repo, f)), [true, true, true, false]);
  assertClean(workspace.repo);

  const [before, now] = prompts('Phần B');
  assert.ok(!before.includes('đừng để lại tệp rác'));
  assert.ok(now.includes('Lần này đừng để lại tệp rác'), 'what the user says reaches the agent');
  assert.ok(!now.includes('attempted before'), 'and it starts as if for the first time');
  assert.match(texts(missionOf(snap, mission.id), 'redo')[0], /Làm lại phần chưa xong \(2 việc\): «Phần B», «Phần C»\. Bạn dặn: Lần này/);
});

test('every task again: the earlier result leaves the project folder first, over two hand-overs, and the user\'s own edits stay', async () => {
  const workspace = await workspaceFor('all');
  const mission = await single(workspace, 'Viết tính năng [[once:write:old.txt|x]] [[write:new.txt|y]]');
  await ctx.until(missionIs(mission.id, 'done'), 'the first hand-over');
  assert.deepEqual(['old.txt', 'new.txt'].map((f) => has(workspace.repo, f)), [true, true]);
  write(workspace.repo, 'mine.txt', 'mine\n');
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Thêm nữa [[once:write:more-old.txt|x]] [[write:more.txt|z]]' });
  const second = await ctx.until((snap) => (missionOf(snap, mission.id).worktree?.delivered?.count === 2 ? snap : null), 'the second hand-over');
  const before = missionOf(second, mission.id).worktree;
  assert.equal(before.delivered.past.length, 1);

  await redo(mission.id, { scope: 'all' });
  const snap = await ctx.until((s) => (missionOf(s, mission.id).worktree?.delivered && missionOf(s, mission.id).status === 'done' ? s : null), 'the mission to be done again');
  const done = missionOf(snap, mission.id);
  assert.deepEqual(['old.txt', 'more-old.txt'].map((f) => has(workspace.repo, f)), [false, false], 'both hand-overs were taken out');
  assert.deepEqual(['new.txt', 'more.txt', 'mine.txt'].map((f) => has(workspace.repo, f)), [true, true, true], 'the new result is there, with what was asked for later, and so is the user\'s file');
  assert.equal(done.worktree.delivered.count, 1, 'a new go counts its hand-overs from one');
  assert.notEqual(done.worktree.path, before.path);
  assert.match(texts(done, 'note').join('\n'), /Đã gỡ kết quả lần trước \(4 tệp\)/);
  assertClean(workspace.repo);
});

test('it is refused, with everything as it was, when the files were edited since', async () => {
  const workspace = await workspaceFor('edited');
  const mission = await single(workspace, 'Viết tính năng [[write:one.txt|một]]');
  await ctx.until(missionIs(mission.id, 'done'), 'the first hand-over');
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Thêm [[write:two.txt|hai]]' });
  await ctx.until((snap) => (missionOf(snap, mission.id).worktree?.delivered?.count === 2 ? snap : null), 'the second hand-over');
  write(workspace.repo, 'one.txt', 'bạn sửa tiếp\n');

  await assert.rejects(redo(mission.id, { scope: 'all' }), /đã được sửa tiếp/);
  const mine = missionOf(await ctx.snapshot(), mission.id);
  assert.deepEqual([mine.status, mine.redone, mine.note], ['done', 0, null]);
  assert.equal(read(workspace.repo, 'one.txt'), 'bạn sửa tiếp\n');
  assert.equal(read(workspace.repo, 'two.txt'), 'hai', 'the newer hand-over, taken out first, was put back');

  // Giving it up takes the same way: refused as long as the files differ, both hand-overs gone when they do not.
  write(workspace.repo, 'one.txt', 'một');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
  assert.deepEqual(['one.txt', 'two.txt'].map((f) => has(workspace.repo, f)), [false, false]);
  await assert.rejects(redo(mission.id, { scope: 'all' }), /đã đóng/);
});

test('a result that was committed stays, and the next go is told about it', async () => {
  const workspace = await workspaceFor('committed');
  const mission = await single(workspace, 'Viết tính năng [[write:kept.txt|k]]');
  await ctx.until(missionIs(mission.id, 'done'), 'the first hand-over');
  await ctx.api('POST', `/api/missions/${mission.id}/commit`);
  await redo(mission.id, { scope: 'plan', goal: `Làm khác đi ${plan([{ key: 'khac', title: 'Làm khác', role: 'build', tier: 'light', brief: '[[write:other.txt|o]]', files: ['other.txt'] }])}` });
  const snap = await ctx.until(missionIs(mission.id, 'done'), 'the mission to be done again');
  assert.deepEqual(['kept.txt', 'other.txt'].map((f) => has(workspace.repo, f)), [true, true]);
  assert.match(texts(missionOf(snap, mission.id), 'note').join('\n'), /1 tệp của lần trước đã được commit nên vẫn còn trong dự án/);
  const asked = ctx.claudeMessages().filter((m) => m.kind === 'plan').at(-1).text;
  assert.match(asked, /its edits are still in the project: kept\.txt/, 'the leader plans with it in mind');
});

test('what the user committed with git themselves stays as well: only what is still open is taken out', async () => {
  const workspace = await workspaceFor('by-hand');
  const mission = await single(workspace, 'Viết tính năng [[write:kept.txt|k]] [[once:write:open.txt|x]]');
  await ctx.until(missionIs(mission.id, 'done'), 'the first hand-over');
  git(workspace.repo, 'add', 'kept.txt');
  git(workspace.repo, 'commit', '-qm', 'by hand');

  await redo(mission.id, { scope: 'all' });
  assert.deepEqual(['kept.txt', 'open.txt'].map((f) => has(workspace.repo, f)), [true, false], 'the committed file never leaves the folder');
  const snap = await ctx.until((s) => (missionOf(s, mission.id).status === 'done' && missionOf(s, mission.id).worktree?.delivered ? s : null), 'the mission to be done again');
  const notes = texts(missionOf(snap, mission.id), 'note').join('\n');
  assert.match(notes, /Đã gỡ kết quả lần trước \(1 tệp\)/);
  assert.match(notes, /1 tệp của lần trước đã được commit nên vẫn còn trong dự án/);
  assert.equal(git(workspace.repo, 'status', '--porcelain'), '');
  assertClean(workspace.repo);
});

test('a hand-over that was committed before the next one came is not taken out with it', async () => {
  const workspace = await workspaceFor('between');
  const mission = await single(workspace, 'Viết tính năng [[once:write:first.txt|một]]');
  await ctx.until(missionIs(mission.id, 'done'), 'the first hand-over');
  git(workspace.repo, 'add', '-A');
  git(workspace.repo, 'commit', '-qm', 'the first');
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Thêm nữa [[once:write:first.txt|một, sửa]] [[write:second.txt|hai]]' });
  const snap = await ctx.until((s) => (missionOf(s, mission.id).worktree?.delivered?.count === 2 ? s : null), 'the second hand-over');
  const { past, committed, all } = missionOf(snap, mission.id).worktree.delivered;
  assert.deepEqual([past, committed, [...all].sort()], [[], ['first.txt'], ['first.txt', 'second.txt']]);
  assert.equal(read(workspace.repo, 'first.txt'), 'một, sửa');

  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
  assert.equal(read(workspace.repo, 'first.txt'), 'một', 'back to what the user had committed, not further');
  assert.equal(has(workspace.repo, 'second.txt'), false);
  assert.equal(git(workspace.repo, 'status', '--porcelain'), '');
});

test('a result the user has thrown away with git is no reason to refuse', async () => {
  const workspace = await workspaceFor('thrown-away');
  const mission = await single(workspace, 'Viết tính năng [[write:package.json|{}]] [[write:gone.txt|g]]');
  await ctx.until(missionIs(mission.id, 'done'), 'the first hand-over');
  git(workspace.repo, 'checkout', '--', 'package.json');
  fs.rmSync(path.join(workspace.repo, 'gone.txt'));

  await redo(mission.id, { scope: 'all' });
  const snap = await ctx.until((s) => (missionOf(s, mission.id).status === 'done' && missionOf(s, mission.id).worktree?.delivered ? s : null), 'the mission to be done again');
  assert.doesNotMatch(texts(missionOf(snap, mission.id), 'note').join('\n'), /đã được commit|Đã gỡ/, 'nothing was left to take out');
  assert.deepEqual([read(workspace.repo, 'package.json'), read(workspace.repo, 'gone.txt')], ['{}', 'g']);
});

test('a new plan while the first is still being written: the planner is stopped, and the new words count', async () => {
  const workspace = await workspaceFor('replan');
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal: 'Yêu cầu viết vội [[planslow:60000]]' });
  await ctx.until((snap) => runsOf(snap, mission.id, 'plan').some((r) => r.status === 'running' && r.sessionId), 'the leader to be planning');
  await assert.rejects(redo(mission.id, { scope: 'all' }), /Chưa có việc nào chạy/);
  await assert.rejects(redo(mission.id, { scope: 'plan', goal: '  ' }), /mô tả việc cần làm/);

  await redo(mission.id, { scope: 'plan', goal: `Yêu cầu viết lại ${plan([{ key: 'moi', title: 'Việc mới', role: 'build', tier: 'light', brief: '[[write:replan.txt|1]]', files: ['replan.txt'] }])}`, leader: 'deepseek:deepseek-flash' });
  const snap = await ctx.until(missionIs(mission.id, 'done'), 'the new plan to be carried out');
  const runs = runsOf(snap, mission.id, 'plan');
  assert.deepEqual(runs.map((r) => r.status), ['stopped', 'done']);
  assert.deepEqual([runs[1].provider, runs[1].model], ['deepseek', 'deepseek-flash'], 'planned by the leader the user picked');
  assert.match(missionOf(snap, mission.id).goal, /^Yêu cầu viết lại/);
  assert.deepEqual(tasksOf(snap, mission.id).map((t) => t.key), ['moi']);
  assert.ok(has(workspace.repo, 'replan.txt'));
});

test('a new plan for a mission a chat session had planned: from then on the team\'s own leader has it', async () => {
  const workspace = await workspaceFor('chat');
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    mode: 'manual',
    origin: 'claude',
    goal: 'Việc từ phiên chat',
    tasks: [
      { key: 'x', title: 'Việc X', role: 'build', tier: 'light', brief: '[[write:x.txt|x]]', files: ['x.txt'] },
      { key: 'y', title: 'Việc Y', role: 'build', tier: 'light', brief: '[[ask:Chọn màu nào?]]', files: ['y.txt'], depends_on: ['x'] },
    ],
  });
  const stuck = await ctx.until(missionIs(mission.id, 'attention'), 'Y to ask');
  const old = missionOf(stuck, mission.id).worktree;
  assert.ok(fs.existsSync(old.path));

  await redo(mission.id, { scope: 'plan', goal: `Làm lại từ đầu ${plan([{ key: 'z', title: 'Việc Z', role: 'build', tier: 'light', brief: '[[write:z.txt|z]]', files: ['z.txt'] }])}` });
  assert.equal(fs.existsSync(old.path), false, 'the folder of the first go is gone');
  const snap = await ctx.until(missionIs(mission.id, 'done'), 'the new plan to be carried out');
  const done = missionOf(snap, mission.id);
  assert.deepEqual([done.origin, done.mode, done.redone], ['board', 'plan', 1]);
  assert.deepEqual(tasksOf(snap, mission.id).map((t) => t.key), ['z']);
  assert.deepEqual(['x.txt', 'z.txt'].map((f) => has(workspace.repo, f)), [false, true], 'nothing of the first plan is handed over');
  assert.equal(runsOf(snap, mission.id, 'task').length, 3, 'its runs stay on record');
  assertClean(workspace.repo);
});

test('during the last check: that check decides nothing any more, and only the new result is handed over', async () => {
  const workspace = await workspaceFor('final');
  const mission = await single(workspace, 'Viết [[once:checkslow:60000]] [[once:write:first.txt|1]] [[write:result.txt|r]]', { review: 'mission' });
  await ctx.until((snap) => (missionOf(snap, mission.id).status === 'checking' && runsOf(snap, mission.id, 'final').some((r) => r.sessionId) ? snap : null), 'the last check to be under way');
  await redo(mission.id, { scope: 'all' });
  const snap = await ctx.until(missionIs(mission.id, 'done'), 'the mission to be done again');
  const done = missionOf(snap, mission.id);
  assert.deepEqual(runsOf(snap, mission.id, 'final').map((r) => r.status), ['stopped', 'done']);
  assert.equal(done.verdict.verdict, 'pass');
  assert.equal(texts(done, 'merge').length, 1, 'handed over once');
  assert.deepEqual(['first.txt', 'result.txt'].map((f) => has(workspace.repo, f)), [false, true]);
});

test('while the project\'s own checks run: the command is stopped, and its answer is not taken', async () => {
  const mark = path.join(ctx.root, 'checked-once').replace(/\\/g, '/');
  const workspace = await workspaceFor('checks', { checks: ['node check.cjs'] });
  write(workspace.repo, 'check.cjs', `const fs = require('fs');\nif (fs.existsSync('${mark}')) process.exit(0);\nfs.writeFileSync('${mark}', '');\nsetTimeout(() => process.exit(1), 60000);\n`);
  git(workspace.repo, 'add', '-A');
  git(workspace.repo, 'commit', '-qm', 'check');
  const mission = await single(workspace, 'Viết [[write:c.txt|c]]');
  await ctx.until((snap) => (missionOf(snap, mission.id).checks?.running && fs.existsSync(mark) ? snap : null), 'the check command to be running');
  const from = Date.now();
  await redo(mission.id, { scope: 'all' });
  assert.ok(Date.now() - from < 30_000, 'it does not wait for the command to end by itself');
  const snap = await ctx.until(missionIs(mission.id, 'done'), 'the mission to be done again');
  const done = missionOf(snap, mission.id);
  assert.equal(done.checks.ok, true);
  assert.deepEqual([texts(done, 'verify-ok').length, texts(done, 'verify-bad').length], [1, 0]);
  assert.ok(has(workspace.repo, 'c.txt'));
});

test('work the leader is reading is not done again with the unfinished part: only its check is', async () => {
  const workspace = await workspaceFor('checked');
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    mode: 'manual',
    review: 'task',
    goal: 'Hai phần',
    tasks: [
      { key: 'soat', title: 'Đang được soát', role: 'build', tier: 'light', brief: '[[write:s.txt|s]] [[once:checkslow:60000]]', files: ['s.txt'] },
      { key: 'vuong', title: 'Đang vướng', role: 'build', tier: 'light', brief: '[[once:ask:Làm sao?]] [[write:v.txt|v]]', files: ['v.txt'] },
    ],
  });
  const snap = await ctx.until((s) => {
    const [reading, blocked] = tasksOf(s, mission.id);
    return reading?.phase === 'checking' && runsOf(s, mission.id, 'check').some((r) => r.sessionId) && blocked.status === 'blocked' ? s : null;
  }, 'one task to be checked and the other to ask');
  const run = taskOf(snap, mission.id, 'soat').lastRunId;
  await redo(mission.id, { scope: 'open', assign: 'deepseek:deepseek-flash' });
  const end = await ctx.until(missionIs(mission.id, 'done'), 'the mission to be done');
  const [checked, blocked] = tasksOf(end, mission.id);
  assert.equal(checked.lastRunId, run, 'the work itself was not done again');
  assert.equal(checked.verdict.verdict, 'pass');
  assert.equal(checked.assign, 'auto');
  assert.deepEqual([blocked.assign, blocked.route.provider], ['deepseek:deepseek-flash', 'deepseek'], 'the model the user picked does what is done again');
  assert.deepEqual(['s.txt', 'v.txt'].map((f) => has(workspace.repo, f)), [true, true]);
});

test('a team that works in the folder itself: nothing can be taken back there, and the agent is told so', async () => {
  const workspace = await workspaceFor('here');
  const mission = await single(workspace, 'Sửa tại chỗ [[once:write:half.txt|nửa]] [[once:slow:60000]] [[write:whole.txt|đủ]]', { where: 'here' });
  await ctx.until(() => has(workspace.repo, 'half.txt'), 'the first attempt to have written');
  await redo(mission.id, { scope: 'open' });
  const snap = await ctx.until(missionIs(mission.id, 'done'), 'the mission to be done');
  const [task] = tasksOf(snap, mission.id);
  assert.equal(task.attempts, 2);
  assert.deepEqual([...task.changedFiles].sort(), ['half.txt', 'whole.txt'], 'what the first attempt left is still shown as the mission\'s change');
  assert.match(ctx.claudeMessages().filter((m) => m.kind === 'work').at(-1).text, /attempted before.*already be on disk/s);
  assert.match(texts(missionOf(snap, mission.id), 'note').join('\n'), /1 tệp đã sửa ở lần trước vẫn giữ nguyên/);
});

test('a folder without git goes through the same steps', async () => {
  const dir = path.join(ctx.root, 'plain');
  fs.mkdirSync(dir);
  write(dir, 'readme.txt', 'của bạn\n');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: dir });
  const mission = await single(workspace, 'Viết [[once:write:cu.txt|1]] [[write:moi.txt|2]]');
  await ctx.until(missionIs(mission.id, 'done'), 'the first hand-over');
  assert.ok(has(dir, 'cu.txt'));
  await redo(mission.id, { scope: 'all' });
  const snap = await ctx.until((s) => (missionOf(s, mission.id).status === 'done' ? s : null), 'the mission to be done again');
  assert.equal(missionOf(snap, mission.id).worktree.delivered.count, 1);
  assert.deepEqual(['cu.txt', 'moi.txt', 'readme.txt', '.git'].map((f) => has(dir, f)), [false, true, true, false]);
});

test('what cannot be done again is refused with a reason, and a chat session has the same action', async () => {
  const workspace = await workspaceFor('refused');
  const mission = await single(workspace, 'Viết [[once:write:r1.txt|1]] [[write:r2.txt|2]]');
  await ctx.until(missionIs(mission.id, 'done'), 'the hand-over');
  await assert.rejects(redo(mission.id, { scope: 'open' }), /Không có việc nào đang dở/);
  await assert.rejects(redo(mission.id, { scope: 'half' }), /làm lại từ đâu/);
  await assert.rejects(redo('m_none', { scope: 'all' }), /Không tìm thấy/);

  const mcp = startMcp(ctx.app.port);
  try {
    await assert.rejects(mcp.tool('mission_action', { mission_id: mission.id, action: 'redo' }), /scope is required/);
    const answer = await mcp.tool('mission_action', { mission_id: mission.id, action: 'redo', scope: 'all', note: 'Bỏ tệp thứ nhất' });
    assert.equal(answer.ok, true);
    const snap = await ctx.until((s) => (missionOf(s, mission.id).status === 'done' ? s : null), 'the mission to be done again');
    assert.deepEqual(['r1.txt', 'r2.txt'].map((f) => has(workspace.repo, f)), [false, true]);
    assert.match(missionOf(snap, mission.id).context, /được làm lại\. Người dùng dặn: Bỏ tệp thứ nhất/);
  } finally {
    mcp.child.kill();
  }
});
