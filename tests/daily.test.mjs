// What a day of real work needs: telling the team something while it runs, what
// one member finds out reaching the others, dependencies on isolated branches, the
// project's own checks, and a warning when two missions edit the same file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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
/** Both named tasks have a live worker that is past its first step. */
const working = (missionId, ...keys) => (snap) => {
  const tasks = tasksOf(snap, missionId).filter((t) => keys.includes(t.key));
  const busy = tasks.filter((t) => t.status === 'running' && snap.runs.some((r) => r.id === t.lastRunId && r.status === 'running' && r.tools > 0));
  return busy.length === keys.length ? snap : null;
};

test('a message to the leader while the team works re-coordinates it', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Bốn phần ${plan([
      { key: 'a', title: 'Phần đang chạy', role: 'build', tier: 'light', brief: 'Làm chậm. [[slow:7000]] [[write:a.txt|A]]', files: ['a.txt'], dependsOn: [] },
      { key: 'b', title: 'Phần chưa chạy', role: 'build', tier: 'light', brief: 'Tạo. [[write:b.txt|B]]', files: ['b.txt'], dependsOn: ['a'] },
      { key: 'c', title: 'Phần sẽ bị bỏ khi đang chạy', role: 'docs', tier: 'light', brief: 'Làm chậm. [[slow:12000]] [[write:c.md|C]]', files: ['c.md'], dependsOn: [] },
      { key: 'd', title: 'Phần sẽ bị bỏ khi chưa chạy', role: 'docs', tier: 'light', brief: 'Ghi. [[write:d.md|D]]', files: ['d.md'], dependsOn: ['a'] },
    ])}`,
  });
  await ctx.until(working(mission.id, 'a', 'c'), 'two tasks running');

  const answer = {
    summary: 'Báo cho phần đang chạy, sửa yêu cầu phần chưa chạy, bỏ hai phần, thêm một phần.',
    fixes: [
      { task: 'a', fix: 'Dùng dấu phẩy làm dấu thập phân' },
      { task: 'b', fix: 'Thêm tệp thứ hai [[write:b2.txt|B2]]' },
    ],
    drop: ['c', 'd'],
    tasks: [{ key: 'e', title: 'Phần mới', role: 'build', tier: 'light', brief: 'Tạo. [[write:e.txt|E]]', files: ['e.txt'], dependsOn: ['a'] }],
    context: 'API trả về một mảng, không phải một đối tượng.',
    notes: 'Luôn dùng dấu phẩy làm dấu thập phân.',
  };
  const sent = await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: `API trả về mảng, và dùng dấu phẩy <<followup>>${JSON.stringify(answer)}<<end>>` });
  assert.equal(sent.status, 'running', 'the mission keeps running while the leader reads the message');

  const snap = await ctx.until(missionIs(mission.id, 'review'), 'mission finished after the briefing', 40_000);
  const done = missionOf(snap, mission.id);
  const [a, b, c, d, e] = tasksOf(snap, mission.id);
  assert.deepEqual([a.status, b.status, c.status, d.status, e.status], ['done', 'done', 'skipped', 'skipped', 'done']);

  // the running task heard it mid-turn, in the same run
  assert.equal(a.attempts, 1);
  assert.match(a.result, /Đã nhận chỉ dẫn: Update from the lead[\s\S]*Dùng dấu phẩy làm dấu thập phân/);
  // the task that had not started had it made part of its work
  assert.equal(b.attempts, 1);
  assert.equal(b.asks.length, 1);
  assert.equal(read(done.worktree.path, 'b2.txt'), 'B2');
  // the dropped running task was stopped and its work never merged; the waiting one never ran
  assert.equal(c.merged, false);
  assert.equal(fs.existsSync(path.join(done.worktree.path, 'c.md')), false);
  assert.equal(d.attempts, 0);
  // the new task waited for the one it depends on
  assert.deepEqual(e.deps, [a.id]);
  assert.equal(read(done.worktree.path, 'e.txt'), 'E');
  // the knowledge is kept: for the rest of this mission, and for later requests in the line
  assert.match(done.context, /API trả về một mảng/);
  assert.equal(threadOf(snap, done.threadId).memory, 'Luôn dùng dấu phẩy làm dấu thập phân.');
  const [request] = done.requests;
  assert.equal(request.status, 'applied');
  assert.match(request.did, /nhắn 1 việc đang chạy, sửa yêu cầu 1 việc chưa chạy, bỏ 2 việc, thêm 1 việc mới, báo cho cả đội, cập nhật ghi nhớ của luồng/);
  assert.equal(runsOf(snap, mission.id).filter((r) => r.kind === 'followup').length, 1, 'one short leader run did all of it');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('with one task there is nobody to choose between: the message goes straight to it', async () => {
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: 'Việc chạy lâu [[slow:1500]] [[write:s.txt|1]]' });
  await ctx.until((s) => {
    const t = tasksOf(s, mission.id)[0];
    return t?.status === 'running' && s.runs.some((r) => r.id === t.lastRunId && r.tools > 0) ? s : null;
  }, 'single task running');
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Nhớ thêm chú thích tiếng Việt' });
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'steered single task finished');
  assert.deepEqual(runsOf(snap, mission.id).map((r) => r.kind), ['task'], 'no leader run, no second run');
  assert.match(tasksOf(snap, mission.id)[0].result, /Nhớ thêm chú thích tiếng Việt/);
  assert.match(missionOf(snap, mission.id).requests[0].summary, /Đã nhắn cho .* đang chạy/);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a message that lands just as the agent finishes starts one more turn, and that turn can still act', async () => {
  // The agent is past the point where it folds messages into its turn, so the CLI
  // answers this one in a second turn of the same run. That turn asks to write a
  // file: the run must still be listening, or it would wait for the approval for ever.
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: 'Việc sắp xong [[write:late1.txt|1]] [[pause:1500]]' });
  await ctx.until((s) => {
    const t = tasksOf(s, mission.id)[0];
    return t?.status === 'running' && s.runs.some((r) => r.id === t.lastRunId && r.files?.length) ? s : null;
  }, 'task has written its file and is finishing');
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Thêm tệp nữa [[write:late2.txt|2]]' });
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'run with a late message finished', 12_000);
  const [task] = tasksOf(snap, mission.id);
  const [run] = runsOf(snap, mission.id);
  assert.equal(runsOf(snap, mission.id).length, 1, 'still one run');
  assert.equal(run.status, 'done');
  assert.equal(task.merged, true);
  assert.equal(read(missionOf(snap, mission.id).worktree.path, 'late2.txt'), '2', 'the second turn did its work');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('a message that arrives while the leader is checking is held, then applied before the merge', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    review: 'task',
    mode: 'single',
    goal: 'Việc được soát chậm [[write:q.txt|1]] [[checkslow:1200]]',
  });
  const checking = await ctx.until((s) => (tasksOf(s, mission.id)[0]?.phase === 'checking' ? s : null), 'leader checking');
  const task = tasksOf(checking, mission.id)[0];
  await ctx.api('POST', `/api/tasks/${task.id}/message`, { text: 'Thêm tệp thứ hai [[write:q2.txt|2]]' });
  const held = tasksOf(await ctx.snapshot(), mission.id)[0];
  assert.match(held.queuedFix, /Thêm tệp thứ hai/, 'not refused, and not lost');

  const snap = await ctx.until(missionIs(mission.id, 'review'), 'mission finished with the held message applied', 20_000);
  const done = tasksOf(snap, mission.id)[0];
  assert.deepEqual(runsOf(snap, mission.id).map((r) => r.kind), ['task', 'check', 'task', 'check']);
  assert.equal(done.merged, true);
  assert.equal(done.queuedFix, null);
  assert.equal(read(missionOf(snap, mission.id).worktree.path, 'q2.txt'), '2');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('knowledge can be kept without spending a run, and a waiting task can be told something', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    autoStart: false,
    goal: `Hai bước ${plan([
      { key: 'a', title: 'Bước một', role: 'build', tier: 'light', brief: 'Tạo. [[write:n1.txt|1]]', files: ['n1.txt'], dependsOn: [] },
      { key: 'b', title: 'Bước hai', role: 'build', tier: 'light', brief: 'Tạo. [[write:n2.txt|2]]', files: ['n2.txt'], dependsOn: ['a'] },
    ])}`,
  });
  let snap = await ctx.until(missionIs(mission.id, 'planned'), 'plan ready, not started');
  const before = runsOf(snap, mission.id).length;
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Cổng mặc định là 8080', target: 'note' });
  const second = tasksOf(snap, mission.id)[1];
  await ctx.api('POST', `/api/tasks/${second.id}/message`, { text: 'Ghi thêm tệp ghi chú [[write:n3.txt|3]]' });
  snap = await ctx.snapshot();
  assert.equal(runsOf(snap, mission.id).length, before, 'neither of the two spent a run');
  assert.match(missionOf(snap, mission.id).context, /Cổng mặc định là 8080/);
  assert.match(threadOf(snap, mission.threadId).memory, /- Cổng mặc định là 8080/);
  assert.equal(tasksOf(snap, mission.id)[1].status, 'todo');
  assert.equal(tasksOf(snap, mission.id)[1].asks.length, 1);

  await ctx.api('POST', `/api/missions/${mission.id}/start`);
  snap = await ctx.until(missionIs(mission.id, 'review'), 'mission finished');
  assert.equal(read(missionOf(snap, mission.id).worktree.path, 'n3.txt'), '3', 'the waiting task did what it was told later');
  assert.equal(tasksOf(snap, mission.id)[1].attempts, 1);
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('what one member finds out reaches the members that start after it', async () => {
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    goal: `Chia sẻ phát hiện ${plan([
      { key: 'a', title: 'Người phát hiện', role: 'build', tier: 'light', brief: 'Tạo. [[write:t1.txt|1]] [[team:Lệnh test ở đây là npm run t]]', files: ['t1.txt'], dependsOn: [] },
      { key: 'b', title: 'Người đến sau', role: 'docs', tier: 'light', brief: 'Ghi. [[write:t2.md|2]]', files: ['t2.md'], dependsOn: ['a'] },
    ])}`,
  });
  const snap = await ctx.until(missionIs(mission.id, 'review'), 'mission with a team note finished');
  const done = missionOf(snap, mission.id);
  const [first, second] = tasksOf(snap, mission.id);
  assert.deepEqual(done.teamNotes.map((n) => [n.text, n.taskId]), [['Lệnh test ở đây là npm run t', first.id]]);
  assert.doesNotMatch(first.result, /Đã đọc ghi chú của đội/, 'a member is not told its own note');
  assert.match(second.result, /Đã đọc ghi chú của đội/);
  assert.ok(done.feed.some((f) => /báo cho cả đội: Lệnh test ở đây là npm run t/.test(f.text)));
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
});

test('dependencies are linked into isolated branches, and never deleted through the link', async () => {
  const repo = ctx.makeRepo('with-deps');
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  git('add', '-A');
  git('commit', '-qm', 'ignore deps');
  fs.mkdirSync(path.join(repo, 'node_modules', 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'node_modules', 'pkg', 'index.js'), 'module.exports = 42;\n');
  // not ignored by git: linking it would let a worker commit it, so it must be left alone
  fs.mkdirSync(path.join(repo, 'vendor'));
  fs.writeFileSync(path.join(repo, 'vendor', 'lib.txt'), 'x');
  const ws = await ctx.api('POST', '/api/workspaces', { path: repo });

  const run = async () => {
    const mission = await ctx.api('POST', '/api/missions', {
      workspaceId: ws.id,
      goal: `Thêm tệp ${plan([{ key: 'a', title: 'Thêm tệp', role: 'build', tier: 'light', brief: 'Tạo. [[write:src/x.js|x]]', files: ['src/x.js'], dependsOn: [] }])}`,
    });
    const snap = await ctx.until(missionIs(mission.id, 'review'), 'mission in a repo with dependencies');
    return { mission: missionOf(snap, mission.id), task: tasksOf(snap, mission.id)[0] };
  };
  const original = path.join(repo, 'node_modules', 'pkg', 'index.js');

  const first = await run();
  assert.deepEqual(first.mission.worktree.links, ['node_modules']);
  assert.deepEqual(first.task.work.links, ['node_modules']);
  for (const dir of [first.mission.worktree.path, first.task.work.path]) {
    assert.equal(fs.lstatSync(path.join(dir, 'node_modules')).isSymbolicLink(), true, 'a link, not a copy');
    assert.equal(read(dir, 'node_modules/pkg/index.js'), 'module.exports = 42;\n', 'a worker there can load the dependency');
    assert.equal(fs.existsSync(path.join(dir, 'vendor')), false, 'a folder git would commit is not linked');
  }
  const diff = await ctx.api('GET', `/api/missions/${first.mission.id}/diff`);
  assert.deepEqual(diff.files.map((f) => f.path), ['src/x.js'], 'the link is not part of the change');
  assert.ok(first.mission.feed.some((f) => /dùng chung node_modules/.test(f.text)));

  await ctx.api('POST', `/api/missions/${first.mission.id}/discard`);
  assert.equal(fs.existsSync(first.mission.worktree.path), false);
  assert.equal(fs.existsSync(first.task.work.path), false);
  assert.equal(fs.readFileSync(original, 'utf8'), 'module.exports = 42;\n', 'discarding a mission leaves the real dependencies alone');

  const second = await run();
  await ctx.api('POST', `/api/missions/${second.mission.id}/merge`);
  assert.equal(fs.existsSync(second.mission.worktree.path), false);
  assert.equal(fs.readFileSync(original, 'utf8'), 'module.exports = 42;\n', 'so does merging one');
  assert.equal(read(repo, 'src/x.js'), 'x');

  // the user can turn sharing off
  await ctx.api('PATCH', `/api/workspaces/${ws.id}`, { settings: { shared: [] } });
  const third = await run();
  assert.deepEqual(third.mission.worktree.links, []);
  assert.equal(fs.existsSync(path.join(third.mission.worktree.path, 'node_modules')), false);
  await ctx.api('POST', `/api/missions/${third.mission.id}/discard`);
});

test("the project's own checks run on the result, and a failure goes back to the team", async () => {
  const repo = ctx.makeRepo('with-checks');
  const ws = await ctx.api('POST', '/api/workspaces', { path: repo });
  await assert.rejects(() => ctx.api('POST', '/api/missions/m_none/verify'), /Không tìm thấy nhiệm vụ/);
  const check = `node -e "process.exit(require('fs').existsSync('ok.txt')?0:3)"`;
  const saved = await ctx.api('PATCH', `/api/workspaces/${ws.id}`, { settings: { checks: `${check}\n\n` } });
  assert.deepEqual(saved.settings.checks, [check]);
  const give = (goal, extra = {}) => ctx.api('POST', '/api/missions', { workspaceId: ws.id, goal, ...extra });

  // passes: no leader, no tokens, a plain yes
  const good = await give(`Có tệp ok ${plan([{ key: 'a', title: 'Tạo ok', role: 'build', tier: 'light', brief: 'Tạo. [[write:ok.txt|ok]]', files: ['ok.txt'], dependsOn: [] }])}`);
  let snap = await ctx.until(missionIs(good.id, 'review'), 'mission whose checks pass');
  let done = missionOf(snap, good.id);
  assert.equal(done.checks.ok, true);
  assert.equal(done.checks.auto, true);
  assert.deepEqual(done.checks.results.map((r) => [r.command, r.ok, r.code]), [[check, true, 0]]);
  assert.deepEqual(runsOf(snap, good.id).map((r) => r.kind), ['plan', 'task'], 'the checks are not an agent run');
  assert.ok(done.feed.some((f) => f.type === 'verify-ok'));
  const again = await ctx.api('POST', `/api/missions/${good.id}/verify`);
  assert.equal(again.checks.auto, false, 'the user can run them again by hand');
  assert.equal(again.status, 'review');
  await ctx.api('POST', `/api/missions/${good.id}/discard`);

  // fails with nobody reviewing: handed over, and it says so
  const bad = await give(`Thiếu tệp ok ${plan([{ key: 'a', title: 'Tạo tệp khác', role: 'build', tier: 'light', brief: 'Tạo. [[write:other.txt|x]]', files: ['other.txt'], dependsOn: [] }])}`);
  snap = await ctx.until(missionIs(bad.id, 'review'), 'mission whose checks fail');
  done = missionOf(snap, bad.id);
  assert.equal(done.checks.ok, false);
  assert.equal(done.checks.results[0].code, 3);
  assert.ok(done.feed.some((f) => f.type === 'verify-bad'));
  await ctx.api('POST', `/api/missions/${bad.id}/discard`);

  // fails with the leader reviewing: the leader is told the outcome and sends the work back until it passes
  const fixed = await give(`Thiếu rồi được sửa ${plan([{ key: 'a', title: 'Tạo tệp khác', role: 'build', tier: 'light', brief: 'Tạo. [[write:other.txt|x]]', files: ['other.txt'], dependsOn: [] }])}`, { review: 'mission' });
  snap = await ctx.until(missionIs(fixed.id, 'review'), 'mission fixed after a failed check', 25_000);
  done = missionOf(snap, fixed.id);
  assert.deepEqual(runsOf(snap, fixed.id).map((r) => r.kind), ['plan', 'task', 'final', 'task', 'final']);
  assert.equal(done.checks.ok, true, 'run again after the fix');
  assert.equal(done.verdict.verdict, 'pass');
  assert.equal(read(done.worktree.path, 'ok.txt'), 'ok');
  assert.deepEqual(done.feed.filter((f) => f.type.startsWith('verify')).map((f) => f.type), ['verify-bad', 'verify-ok']);
  await ctx.api('POST', `/api/missions/${fixed.id}/discard`);

  // turned off: they only run when asked
  await ctx.api('PATCH', `/api/workspaces/${ws.id}`, { settings: { autoCheck: false } });
  const quiet = await give(`Không tự kiểm ${plan([{ key: 'a', title: 'Tạo ok', role: 'build', tier: 'light', brief: 'Tạo. [[write:ok.txt|ok]]', files: ['ok.txt'], dependsOn: [] }])}`);
  snap = await ctx.until(missionIs(quiet.id, 'review'), 'mission without automatic checks');
  assert.equal(missionOf(snap, quiet.id).checks ?? null, null);
  await ctx.api('POST', `/api/missions/${quiet.id}/discard`);
});

test('two unmerged missions that edit the same file are told so when the second starts', async () => {
  const give = (name) =>
    ctx.api('POST', '/api/missions', {
      workspaceId: workspace.id,
      goal: `${name} ${plan([{ key: 'a', title: name, role: 'build', tier: 'light', brief: `Sửa. [[write:shared/config.js|${name}]]`, files: ['shared/config.js'], dependsOn: [] }], { title: name })}`,
    });
  const first = await give('Nhiệm vụ một');
  await ctx.until(missionIs(first.id, 'review'), 'first mission waits to be merged');
  const second = await give('Nhiệm vụ hai');
  const snap = await ctx.until(missionIs(second.id, 'review'), 'second mission finished');
  const done = missionOf(snap, second.id);
  assert.deepEqual(done.overlaps.map((o) => [o.missionId, o.file]), [[first.id, 'shared/config.js']]);
  assert.ok(done.feed.some((f) => /sửa trùng tệp với «Nhiệm vụ một»/.test(f.text)));
  assert.equal(missionOf(snap, first.id).overlaps ?? null, null, 'the first had nothing to collide with when it started');
  await ctx.api('POST', `/api/missions/${first.id}/discard`);
  await ctx.api('POST', `/api/missions/${second.id}/discard`);
});
