// The guarantees around parallel work: no overwriting, no duplicated effort on the
// same files, merges that never lose a side, and runs that cannot burn tokens unnoticed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setup } from './helpers.mjs';

let ctx;
let workspace;
let repo;
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

before(async () => {
  ctx = await setup();
  repo = ctx.makeRepo();
  fs.writeFileSync(path.join(repo, 'notes.txt'), 'base\n');
  git('add', '-A');
  git('commit', '-qm', 'notes');
  workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  await ctx.api('PATCH', '/api/settings', { run: { maxConcurrent: 3 } });
});
after(() => ctx.cleanup());

const tasksOf = (snap, missionId) => snap.tasks.filter((t) => t.missionId === missionId).sort((a, b) => a.order - b.order);
const missionIs = (id, ...statuses) => (snap) => (statuses.includes(snap.missions.find((m) => m.id === id)?.status) ? snap : null);
const start = (title, tasks, extra = {}) => ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'manual', title, goal: title, tasks, ...extra });
const inMission = (mission, file) => execFileSync('git', ['show', `${mission.worktree.branch}:${file}`], { cwd: repo, encoding: 'utf8' });

test('tasks that own different files run at the same time and both land', async () => {
  const mission = await start('Hai việc song song', [
    { key: 'a', title: 'Việc A', role: 'build', tier: 'light', brief: 'Làm A. [[slow:900]] [[write:a.txt|from A]]', files: ['a.txt'] },
    { key: 'b', title: 'Việc B', role: 'build', tier: 'light', brief: 'Làm B. [[slow:900]] [[write:b.txt|from B]]', files: ['b.txt'] },
  ]);
  await ctx.until((s) => tasksOf(s, mission.id).every((t) => t.status === 'running'), 'both tasks running together');
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'parallel mission finished');
  const [a, b] = tasksOf(snap, mission.id);
  assert.notEqual(a.work.path, b.work.path, 'each editing task has a folder of its own');
  assert.deepEqual([a.merged, b.merged], [true, true]);
  const done = snap.missions.find((m) => m.id === mission.id);
  assert.equal(inMission(done, 'a.txt'), 'from A');
  assert.equal(inMission(done, 'b.txt'), 'from B');
  assert.deepEqual(a.changedFiles, ['a.txt'], 'a task is credited with its own files only');
  assert.deepEqual(b.changedFiles, ['b.txt']);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('tasks that name the same file are put in order instead of colliding', async () => {
  const mission = await start(
    'Hai việc cùng tệp',
    [
      { key: 'first', title: 'Việc trước', role: 'build', tier: 'light', brief: 'Viết. [[slow:500]] [[write:shared.txt|one]]', files: ['shared.txt'] },
      { key: 'second', title: 'Việc sau', role: 'build', tier: 'light', brief: 'Viết tiếp. [[write:shared.txt|two]]', files: ['shared.txt'] },
      { key: 'loose', title: 'Việc không khai báo tệp', role: 'build', tier: 'light', brief: 'Làm gì đó. [[write:loose.txt|x]]' },
    ],
    { autoStart: false },
  );
  let snap = await ctx.snapshot();
  const [first, second, loose] = tasksOf(snap, mission.id);
  assert.deepEqual(second.deps, [first.id], 'the later task now waits for the earlier one');
  assert.deepEqual(loose.deps.sort(), [first.id, second.id].sort(), 'a task that names no files waits for every other editor');
  assert.match(snap.missions.find((m) => m.id === mission.id).feed.map((f) => f.text).join('\n'), /xếp chạy lần lượt/);

  await ctx.api('POST', `/api/missions/${mission.id}/start`);
  let overlap = false;
  snap = await ctx.until((s) => {
    if (tasksOf(s, mission.id).filter((t) => t.status === 'running').length > 1) overlap = true;
    return missionIs(mission.id, 'review')(s);
  }, 'ordered mission finished');
  assert.equal(overlap, false, 'never two of them at once');
  assert.equal(inMission(snap.missions.find((m) => m.id === mission.id), 'shared.txt'), 'two', 'the later task built on the earlier one');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('an edit to a file another running task owns is refused on the spot', async () => {
  const mission = await start('Chặn sửa tệp của việc khác', [
    { key: 'owner', title: 'Chủ tệp', role: 'build', tier: 'light', brief: 'Giữ tệp. [[slow:1200]] [[write:owned.txt|owner]]', files: ['owned.txt'] },
    { key: 'other', title: 'Việc khác', role: 'build', tier: 'light', brief: 'Sửa tệp mình và thử sửa tệp người khác. [[write:mine.txt|ok]] [[write:owned.txt|intruder]]', files: ['mine.txt'] },
  ]);
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'guarded mission finished');
  const [owner, other] = tasksOf(snap, mission.id);
  assert.match(other.result, /Không được ghi owned\.txt/);
  assert.match(other.result, /thuộc việc "Chủ tệp"/);
  assert.deepEqual(other.changedFiles, ['mine.txt']);
  assert.equal(inMission(snap.missions.find((m) => m.id === mission.id), 'owned.txt'), 'owner');
  assert.equal(owner.status, 'done');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a read-only role cannot edit, whatever its tools', async () => {
  const mission = await start('Vai trò chỉ đọc', [{ key: 'look', title: 'Rà soát', role: 'review', tier: 'light', brief: 'Chỉ xem. [[write:sneaky.txt|x]]' }]);
  const snap = await ctx.until(missionIs(mission.id, 'review', 'done'), 'read-only mission finished');
  const [task] = tasksOf(snap, mission.id);
  assert.match(task.result, /Không được ghi sneaky\.txt: Vai trò này chỉ đọc/);
  assert.equal(task.work, null);
  const diff = await ctx.api('GET', `/api/missions/${mission.id}/diff`);
  assert.deepEqual(diff.files, []);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('colliding changes are merged by the task\'s own agent, and both sides survive', async () => {
  const mission = await start('Hai việc đụng nhau', [
    { key: 'a', title: 'Ghi chú A', role: 'build', tier: 'light', brief: 'Thêm dòng. [[rawwrite:notes.txt|base\\nline from A\\n]]', files: ['a-only.txt'] },
    { key: 'b', title: 'Ghi chú B', role: 'build', tier: 'light', brief: 'Thêm dòng. [[slow:700]] [[rawwrite:notes.txt|base\\nline from B\\n]]', files: ['b-only.txt'] },
  ]);
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'conflicting mission finished');
  const done = snap.missions.find((m) => m.id === mission.id);
  const merged = inMission(done, 'notes.txt');
  assert.match(merged, /line from A/, 'the first task\'s line is kept');
  assert.match(merged, /line from B/, 'the second task\'s line is kept');
  assert.doesNotMatch(merged, /<<<<<<<|>>>>>>>/, 'no conflict markers are left');
  const [, b] = tasksOf(snap, mission.id);
  assert.equal(b.status, 'done');
  assert.equal(b.attempts, 2, 'the same task ran once more to merge');
  const runs = snap.runs.filter((r) => r.taskId === b.id).sort((x, y) => (x.createdAt < y.createdAt ? -1 : 1));
  assert.equal(runs[1].resumed, true);
  assert.equal(runs[1].sessionId, runs[0].sessionId, 'in the session that wrote the code');
  assert.equal(b.mergeCheck.some((f) => f.suspicious), false);
  const feed = done.feed.filter((f) => f.type === 'conflict').map((f) => f.text).join('\n');
  assert.match(feed, /Không có gì bị ghi đè/);
  assert.match(feed, /giữ đủ thay đổi của cả hai/);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a merge that drops the other side is caught and held for the user', async () => {
  const mission = await start('Gộp ẩu bị chặn', [
    { key: 'a', title: 'Bốn dòng của A', role: 'build', tier: 'light', brief: 'Thêm. [[rawwrite:notes.txt|base\\nalpha one\\nalpha two\\nalpha three\\nalpha four\\n]]', files: ['a-only.txt'] },
    { key: 'b', title: 'Việc gộp ẩu', role: 'build', tier: 'light', brief: 'Thêm. [[slow:700]] [[rawwrite:notes.txt|base\\nDROP-THEIRS marker line\\n]]', files: ['b-only.txt'] },
  ]);
  const snap = await ctx.until(missionIs(mission.id, 'attention'), 'mission held for the user');
  const done = snap.missions.find((m) => m.id === mission.id);
  const [, b] = tasksOf(snap, mission.id);
  assert.equal(b.status, 'review');
  assert.equal(b.needs.type, 'merge-check');
  assert.match(b.needs.text, /thiếu 4\/4 dòng của đội/);
  assert.equal(b.merged, false);
  const integrated = inMission(done, 'notes.txt');
  assert.match(integrated, /alpha four/, 'the team\'s code is still intact on the integration branch');
  assert.doesNotMatch(integrated, /DROP-THEIRS/, 'the suspicious merge has not been let in');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a conflict is left for the user when automatic merging is off, with nothing lost', async () => {
  await ctx.api('PATCH', '/api/settings', { run: { autoResolve: false } });
  const mission = await start('Xung đột chờ người', [
    { key: 'a', title: 'Dòng A', role: 'build', tier: 'light', brief: 'Thêm. [[rawwrite:notes.txt|base\\nmanual A\\n]]', files: ['a-only.txt'] },
    { key: 'b', title: 'Dòng B', role: 'build', tier: 'light', brief: 'Thêm. [[slow:4000]] [[rawwrite:notes.txt|base\\nmanual B\\n]]', files: ['b-only.txt'] },
  ]);
  let snap = await ctx.until(missionIs(mission.id, 'attention'), 'conflict waiting');
  let [, b] = tasksOf(snap, mission.id);
  assert.equal(b.status, 'blocked');
  assert.equal(b.needs.type, 'conflict');
  assert.deepEqual(b.needs.files, ['notes.txt']);
  assert.equal(fs.readFileSync(path.join(b.work.path, 'notes.txt'), 'utf8'), 'base\nmanual B\n', 'the task\'s work is untouched on its own branch');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: snap.missions.find((m) => m.id === mission.id).worktree.path, encoding: 'utf8' }), '', 'the integration folder is clean, not half-merged');

  await ctx.api('POST', `/api/tasks/${b.id}/resolve`);
  snap = await ctx.until(missionIs(mission.id, 'review'), 'resolved on request');
  [, b] = tasksOf(snap, mission.id);
  assert.equal(b.status, 'done');
  const merged = inMission(snap.missions.find((m) => m.id === mission.id), 'notes.txt');
  assert.match(merged, /manual A/);
  assert.match(merged, /manual B/);
  await ctx.api('PATCH', '/api/settings', { run: { autoResolve: true } });
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('work that did not finish never reaches the integration branch', async () => {
  const mission = await start('Việc dở không được gộp', [
    { key: 'half', title: 'Việc hỏi lại giữa chừng', role: 'build', tier: 'light', brief: 'Làm dở. [[write:half.txt|partial]] [[ask:Tiếp tục thế nào?]]', files: ['half.txt'] },
  ]);
  let snap = await ctx.until(missionIs(mission.id, 'attention'), 'task asks');
  let [task] = tasksOf(snap, mission.id);
  assert.equal(task.status, 'blocked');
  assert.deepEqual(task.changedFiles, ['half.txt'], 'its partial work is recorded on its own branch');
  const diff = await ctx.api('GET', `/api/missions/${mission.id}/diff`);
  assert.deepEqual(diff.files, [], 'and is not part of the mission yet');
  assert.equal(diff.pending, 1);

  await ctx.api('POST', `/api/tasks/${task.id}/message`, { text: 'Cứ làm tiếp.' });
  snap = await ctx.until(missionIs(mission.id, 'review'), 'finished after the answer');
  [task] = tasksOf(snap, mission.id);
  assert.equal(task.merged, true);
  assert.equal(inMission(snap.missions.find((m) => m.id === mission.id), 'half.txt'), 'partial');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('merging into a branch that moved on: clean changes are combined, a collision leaves the checkout alone', async () => {
  const mission = await start('Gộp khi nhánh gốc đã đổi', [
    { key: 'a', title: 'Sửa ghi chú', role: 'build', tier: 'light', brief: 'Sửa. [[write:notes.txt|base\\nfrom mission\\n]]', files: ['notes.txt'] },
  ]);
  await ctx.until(missionIs(mission.id, 'review'), 'mission ready');

  // The user commits something unrelated on main meanwhile: fine.
  fs.writeFileSync(path.join(repo, 'unrelated.txt'), 'by the user\n');
  git('add', '-A');
  git('commit', '-qm', 'user: unrelated');
  // Then something that collides with the mission.
  fs.writeFileSync(path.join(repo, 'notes.txt'), 'base\nfrom the user\n');
  git('add', '-A');
  git('commit', '-qm', 'user: notes');
  const before = git('rev-parse', 'HEAD');

  await assert.rejects(() => ctx.api('POST', `/api/missions/${mission.id}/merge`), /đụng với nhiệm vụ này ở: notes\.txt/);
  assert.equal(git('rev-parse', 'HEAD'), before, 'main did not move');
  assert.equal(git('status', '--porcelain'), '', 'and the checkout is not left half-merged');
  assert.equal(fs.existsSync(path.join(repo, '.git', 'MERGE_HEAD')), false);
  let snap = await ctx.snapshot();
  assert.equal(snap.missions.find((m) => m.id === mission.id).status, 'review', 'the mission is still there to be dealt with');

  // The user steps back from the colliding commit; now only the unrelated one is new.
  git('reset', '-q', '--hard', 'HEAD~1');
  await ctx.api('POST', `/api/missions/${mission.id}/merge`);
  assert.equal(fs.readFileSync(path.join(repo, 'notes.txt'), 'utf8'), 'base\nfrom mission\n');
  assert.equal(fs.readFileSync(path.join(repo, 'unrelated.txt'), 'utf8'), 'by the user\n', 'the user\'s own commit is kept');
  snap = await ctx.snapshot();
  const done = snap.missions.find((m) => m.id === mission.id);
  assert.equal(done.status, 'done');
  assert.ok(done.worktree.preMergeSha, 'the commit to go back to is recorded');
});

test('uncommitted work in the checkout is never merged over', async () => {
  const mission = await start('Gộp khi thư mục có thay đổi dở', [
    { key: 'a', title: 'Sửa tệp', role: 'build', tier: 'light', brief: 'Sửa. [[write:package.json|{ "name": "changed" }]]', files: ['package.json'] },
  ]);
  await ctx.until(missionIs(mission.id, 'review'), 'mission ready');
  fs.writeFileSync(path.join(repo, 'package.json'), '{ "name": "my unsaved edit" }\n');
  await assert.rejects(() => ctx.api('POST', `/api/missions/${mission.id}/merge`), /thay đổi chưa commit ở tệp mà nhiệm vụ cũng sửa: package\.json/);
  assert.equal(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'), '{ "name": "my unsaved edit" }\n', 'the unsaved edit is untouched');
  git('checkout', '--', 'package.json');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a run that goes past its token budget is stopped, and not retried', async () => {
  await ctx.api('PATCH', '/api/settings', { run: { maxTokensPerRun: 50_000 } });
  const mission = await start('Vượt ngân sách token', [
    { key: 'a', title: 'Việc ngốn token', role: 'build', tier: 'light', brief: 'Đọc quá nhiều. [[burn:120000]] [[slow:3000]]', files: ['x.txt'] },
  ]);
  const snap = await ctx.until(missionIs(mission.id, 'attention'), 'budget stop');
  const [task] = tasksOf(snap, mission.id);
  assert.equal(task.status, 'failed');
  assert.match(task.error, /Vượt giới hạn 50 nghìn token/);
  assert.equal(task.attempts, 1, 'a stronger model would only spend more');
  assert.equal(snap.runs.find((r) => r.id === task.lastRunId).failKind, 'budget');
  await ctx.api('PATCH', '/api/settings', { run: { maxTokensPerRun: 1_500_000 } });
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});
