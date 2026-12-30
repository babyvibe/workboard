// Handing finished work over into the project folder: for someone who keeps one
// branch, reviews in their own editor, and commits and pushes themselves. The team
// still works on branches of its own; the result arrives as uncommitted edits, and
// nothing of the user's is ever written over.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setup, startMcp } from './helpers.mjs';

let ctx;

const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', encoding: 'utf8' }).trim();
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const missionOf = (snap, id) => snap.missions.find((m) => m.id === id);
const taskOf = (snap, missionId) => snap.tasks.find((t) => t.missionId === missionId);
const settled = (id, status = ['done']) => (snap) => {
  const mission = missionOf(snap, id);
  return mission && status.includes(mission.status) ? mission : null;
};
const running = (id) => (snap) => snap.tasks.some((t) => t.missionId === id && t.status === 'running');
/** Only the user's branch, only the user's folder: nothing of the team is left in the repository. */
function assertClean(repo, label = '') {
  assert.equal(git(repo, 'branch', '--list', '--format=%(refname:short)'), 'main', `no branch is left behind ${label}`);
  assert.equal(git(repo, 'worktree', 'list').split('\n').length, 1, `no working folder is left behind ${label}`);
}

async function workspaceFor(repo, settings = {}) {
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  if (Object.keys(settings).length) await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings });
  return workspace;
}
const give = (workspace, goal, extra = {}) => ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal, ...extra });

before(async () => {
  ctx = await setup({ handover: 'direct' });
});
after(async () => {
  await ctx.cleanup();
});

test('reading the project folder changes nothing in it', async () => {
  const { snapshot } = await import('../src/git.mjs');
  const repo = ctx.makeRepo('snapshot');
  write(repo, '.gitignore', 'secret.env\n');
  write(repo, 'app.js', 'v1\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'app');
  write(repo, 'app.js', 'v1, edited and not committed\n');
  write(repo, 'staged.js', 'staged\n');
  git(repo, 'add', 'staged.js');
  write(repo, 'notes.txt', 'not tracked\n');
  write(repo, 'secret.env', 'KEY=1\n');
  fs.writeFileSync(path.join(repo, 'big.bin'), Buffer.alloc(6 * 1024 * 1024, 1));
  const before = { head: git(repo, 'rev-parse', 'HEAD'), status: git(repo, 'status', '--porcelain'), staged: git(repo, 'diff', '--cached', '--name-only') };

  const first = await snapshot(repo);
  assert.equal(first.changed, true);
  assert.equal(first.skipped, 1, 'a very large file git does not track is left out');
  assert.equal(git(repo, 'show', `${first.sha}:app.js`), 'v1, edited and not committed');
  assert.equal(git(repo, 'show', `${first.sha}:staged.js`), 'staged');
  assert.equal(git(repo, 'show', `${first.sha}:notes.txt`), 'not tracked');
  assert.throws(() => git(repo, 'show', `${first.sha}:secret.env`), 'what git ignores stays out');
  assert.throws(() => git(repo, 'show', `${first.sha}:big.bin`));

  assert.deepEqual({ head: git(repo, 'rev-parse', 'HEAD'), status: git(repo, 'status', '--porcelain'), staged: git(repo, 'diff', '--cached', '--name-only') }, before, 'the folder, the index and the branch are as they were');
  const again = await snapshot(repo, first.sha);
  assert.deepEqual([again.sha, again.changed], [first.sha, false], 'an unchanged folder gives the same snapshot');
});

test('finished work lands in the project folder as uncommitted edits, and leaves no branch', async () => {
  const repo = ctx.makeRepo('direct');
  write(repo, 'app.js', 'v1\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'app');
  // What the user has lying around: an edit, a staged file, a file git does not know.
  write(repo, 'app.js', 'v1, edited and not committed\n');
  write(repo, 'staged.js', 'staged\n');
  git(repo, 'add', 'staged.js');
  write(repo, 'notes.txt', 'mine\n');
  const head = git(repo, 'rev-parse', 'HEAD');
  const workspace = await workspaceFor(repo);

  const mission = await give(workspace, 'Thêm tính năng [[write:feature.js|feature]] [[write:lib/util.js|util]]');
  const done = await ctx.until(settled(mission.id), 'the mission to be handed over');
  assert.equal(done.worktree.parked, true);
  assert.deepEqual([...done.worktree.delivered.files].sort(), ['feature.js', 'lib/util.js']);
  assert.equal(git(repo, 'show', `${done.worktree.startSha}:app.js`), 'v1, edited and not committed', 'the team started from the folder as it was, not from the last commit');
  assert.equal(git(repo, 'show', `${done.worktree.startSha}:notes.txt`), 'mine');

  assert.equal(read(repo, 'feature.js'), 'feature');
  assert.equal(read(repo, 'lib/util.js'), 'util');
  assert.equal(read(repo, 'app.js'), 'v1, edited and not committed\n', "the user's own edit is untouched");
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head, 'nothing was committed');
  assert.equal(git(repo, 'diff', '--cached', '--name-only'), 'staged.js', 'the index holds what the user staged, nothing more');
  const status = git(repo, 'status', '--porcelain').split('\n').map((line) => line.trim()).sort();
  assert.deepEqual(status, ['M app.js', '?? feature.js', '?? lib/', '?? notes.txt', 'A  staged.js'].sort(), 'the new files are there untracked, the rest is as the user left it');
  assertClean(repo);
  assert.match(git(repo, 'for-each-ref', '--format=%(refname)', 'refs/workboard'), new RegExp(mission.id), 'the result stays reachable under a name that is not a branch');

  const state = await ctx.api('GET', `/api/missions/${mission.id}`);
  assert.equal(state.folder.toLowerCase(), repo.toLowerCase(), 'the place to try the result is the project folder');
  const diff = await ctx.api('GET', `/api/missions/${mission.id}/diff`);
  assert.deepEqual(diff.files.map((f) => f.path).sort(), ['feature.js', 'lib/util.js']);
  await assert.rejects(ctx.api('POST', `/api/missions/${mission.id}/pr`), /không có nhánh để đẩy/);

  // A change asked for afterwards goes back to the agent that wrote it, in its own session,
  // and is handed over again. What the user did in between stays.
  write(repo, 'notes.txt', 'mine, written after the hand-over\n');
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Đổi nội dung [[write:feature.js|feature v2]]' });
  const again = await ctx.until((snap) => {
    const m = missionOf(snap, mission.id);
    return m.status === 'done' && m.worktree.delivered.count === 2 ? m : null;
  }, 'the second hand-over');
  assert.equal(read(repo, 'feature.js'), 'feature v2');
  assert.equal(read(repo, 'notes.txt'), 'mine, written after the hand-over\n');
  assert.deepEqual(again.worktree.delivered.files, ['feature.js'], 'the second hand-over brought one file');
  assert.deepEqual([...again.worktree.delivered.all].sort(), ['feature.js', 'lib/util.js'], 'a commit would take everything the mission handed over');
  const snap = await ctx.snapshot();
  assert.equal(taskOf(snap, mission.id).attempts, 2);
  assert.equal(snap.runs.filter((r) => r.missionId === mission.id).at(-1).resumed, true, 'the fix ran in the session that did the work');
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
  assertClean(repo, 'after the second hand-over');

  await ctx.api('DELETE', `/api/missions/${mission.id}`);
  assert.equal(git(repo, 'for-each-ref', 'refs/workboard'), '', 'deleting the mission lets go of the kept result');
  assert.equal(read(repo, 'feature.js'), 'feature v2', 'and leaves the folder alone');
});

test('what the user edits meanwhile is kept, and an edit to the very same lines stops the hand-over with nothing written', async () => {
  const repo = ctx.makeRepo('meanwhile');
  write(repo, 'page.txt', 'line1\nline2\nline3\nline4\nline5\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'page');
  const workspace = await workspaceFor(repo);

  // The team rewrites line 1 while the user rewrites line 5 and adds a file.
  const a = await give(workspace, 'Sửa dòng đầu [[slow:1500]] [[write:page.txt|line1 TEAM\\nline2\\nline3\\nline4\\nline5\\n]]');
  await ctx.until(running(a.id), 'the task to be at work');
  write(repo, 'page.txt', 'line1\nline2\nline3\nline4\nline5 MINE\n');
  write(repo, 'mine.txt', 'mine\n');
  await ctx.until(settled(a.id), 'the first mission');
  assert.equal(read(repo, 'page.txt'), 'line1 TEAM\nline2\nline3\nline4\nline5 MINE\n', 'both edits are there');
  assert.equal(read(repo, 'mine.txt'), 'mine\n');

  // Now both rewrite line 1.
  const b = await give(workspace, 'Sửa dòng đầu lần nữa [[slow:1500]] [[write:page.txt|line1 TEAM AGAIN\\nline2\\nline3\\nline4\\nline5 MINE\\n]]');
  await ctx.until(running(b.id), 'the second task to be at work');
  write(repo, 'page.txt', 'line1 MINE TOO\nline2\nline3\nline4\nline5 MINE\n');
  const held = await ctx.until(settled(b.id, ['review']), 'the second mission to be held');
  assert.match(held.note, /đúng chỗ đội cũng sửa.*page\.txt/);
  assert.equal(read(repo, 'page.txt'), 'line1 MINE TOO\nline2\nline3\nline4\nline5 MINE\n', "the user's file is exactly as they left it");
  assert.ok(fs.existsSync(held.worktree.path), "the team's result is still in its own folder");
  await assert.rejects(ctx.api('POST', `/api/missions/${b.id}/deliver`), /đúng chỗ đội cũng sửa/);
  assert.equal(read(repo, 'page.txt'), 'line1 MINE TOO\nline2\nline3\nline4\nline5 MINE\n');

  // The user takes their edit back, and asks again.
  write(repo, 'page.txt', 'line1 TEAM\nline2\nline3\nline4\nline5 MINE\n');
  const done = await ctx.api('POST', `/api/missions/${b.id}/deliver`);
  assert.equal(done.status, 'done');
  assert.equal(read(repo, 'page.txt'), 'line1 TEAM AGAIN\nline2\nline3\nline4\nline5 MINE\n');
  assertClean(repo);
});

test('a result the project checks reject is not handed over by itself', async () => {
  const repo = ctx.makeRepo('held');
  write(repo, 'check.js', "process.exit(require('fs').existsSync('ok.txt') ? 0 : 1);\n");
  write(repo, '.gitignore', '.env\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'check');
  write(repo, '.env', 'DB_HOST=localhost\n');
  const workspace = await workspaceFor(repo, { checks: ['node check.js'] });

  const mission = await give(workspace, 'Thêm tệp [[write:new.js|new]]');
  const held = await ctx.until(settled(mission.id, ['review']), 'the mission to be held');
  assert.match(held.note, /lệnh kiểm tra của dự án đang lỗi/);
  assert.equal(fs.existsSync(path.join(repo, 'new.js')), false, 'nothing reached the project folder');
  assert.equal(read(held.worktree.path, '.env'), 'DB_HOST=localhost\n', "the team's folder has the local settings the project needs to run, though git ignores them");
  await assert.rejects(ctx.api('POST', `/api/missions/${mission.id}/keep`), /không giữ nhánh/);

  // The user looks at it and takes it anyway.
  const done = await ctx.api('POST', `/api/missions/${mission.id}/deliver`);
  assert.equal(done.status, 'done');
  assert.equal(read(repo, 'new.js'), 'new');
  assertClean(repo);
});

test('dropping a handed-over mission takes its changes out again, unless the files were edited since', async () => {
  const repo = ctx.makeRepo('undo');
  write(repo, 'keep.js', 'old\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'keep');
  const workspace = await workspaceFor(repo);

  const a = await give(workspace, 'Sửa và thêm [[write:keep.js|new]] [[write:added.js|added]]');
  await ctx.until(settled(a.id), 'the first mission');
  assert.equal(read(repo, 'keep.js'), 'new');
  const dropped = await ctx.api('POST', `/api/missions/${a.id}/discard`);
  assert.equal(dropped.status, 'discarded');
  assert.equal(read(repo, 'keep.js'), 'old\n', 'the edit is taken back');
  assert.equal(fs.existsSync(path.join(repo, 'added.js')), false, 'and the new file is gone');
  assert.equal(git(repo, 'status', '--porcelain'), '');

  const b = await give(workspace, 'Thêm lần nữa [[write:added.js|added]]');
  await ctx.until(settled(b.id), 'the second mission');
  write(repo, 'added.js', 'added, and then edited by me');
  await assert.rejects(ctx.api('POST', `/api/missions/${b.id}/discard`), /đã được sửa tiếp/);
  assert.equal(read(repo, 'added.js'), 'added, and then edited by me', "the user's later edit is not thrown away");
  assert.equal(missionOf(await ctx.snapshot(), b.id).status, 'done');
});

test('dropping a mission brings back an edit of the user that the team had undone', async () => {
  const repo = ctx.makeRepo('undone-edit');
  write(repo, 'mine.js', 'committed');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'mine');
  write(repo, 'mine.js', 'my edit, not committed\n');
  const workspace = await workspaceFor(repo);

  const mission = await give(workspace, 'Bỏ phần đang sửa dở [[write:mine.js|committed]]');
  await ctx.until(settled(mission.id), 'the mission');
  assert.equal(git(repo, 'status', '--porcelain'), '', 'the folder looks as if somebody had committed');
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
  assert.equal(read(repo, 'mine.js'), 'my edit, not committed\n');
});

test('a file the team moved is committed as moved: its old name goes with it', async () => {
  const repo = ctx.makeRepo('moved');
  write(repo, 'src/before.js', Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join(''));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'before');
  const workspace = await workspaceFor(repo);

  const mission = await give(workspace, 'Đổi tên tệp [[git:mv src/before.js src/after.js]]');
  const done = await ctx.until(settled(mission.id), 'the mission');
  assert.deepEqual([...done.worktree.delivered.files].sort(), ['src/after.js', 'src/before.js']);
  await ctx.api('POST', `/api/missions/${mission.id}/commit`);
  assert.equal(git(repo, 'status', '--porcelain'), '', 'nothing of it is left behind uncommitted');
  assert.equal(git(repo, 'ls-files', 'src'), 'src/after.js');
});

test('a part of a difference is taken by the names of its files, whatever characters they have', async () => {
  const { applyDiff, asCommitted, changedBetween } = await import('../src/git.mjs');
  const repo = ctx.makeRepo('names');
  const names = ['app/[id]/page.js', 'app/i/page.js', 'app/*.js', 'Tài liệu.md'].filter((name) => process.platform !== 'win32' || !name.includes('*'));
  for (const name of names) write(repo, name, 'v1\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'v1');
  const from = git(repo, 'rev-parse', 'HEAD');
  for (const name of names) write(repo, name, 'v2\n');
  git(repo, 'commit', '-qam', 'v2');
  assert.deepEqual((await changedBetween(repo, from, 'HEAD')).sort(), [...names].sort());

  const only = ['app/[id]/page.js', 'Tài liệu.md'];
  assert.deepEqual(await applyDiff(repo, from, 'HEAD', { reverse: true, only }), { ok: true });
  assert.deepEqual(names.filter((name) => read(repo, name) === 'v1\n').sort(), [...only].sort());
  assert.deepEqual((await asCommitted(repo, names)).sort(), names.filter((name) => !only.includes(name)).sort());
  assert.deepEqual(await applyDiff(repo, from, 'HEAD', { reverse: true, only: [] }), { ok: true, empty: true }, 'no file is not every file');
});

test('the handed-over files can be committed on request: as the user, and only those files', async () => {
  const repo = ctx.makeRepo('commit');
  write(repo, 'other.js', 'old\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'other');
  write(repo, 'other.js', 'my own unfinished edit\n');
  const workspace = await workspaceFor(repo);

  const mission = await give(workspace, 'Thêm trang giỏ hàng [[write:cart.js|cart]]', { title: 'Thêm trang giỏ hàng' });
  await ctx.until(settled(mission.id), 'the mission');
  const head = git(repo, 'rev-parse', 'HEAD');
  const committed = await ctx.api('POST', `/api/missions/${mission.id}/commit`);
  assert.notEqual(git(repo, 'rev-parse', 'HEAD'), head);
  assert.equal(committed.worktree.delivered.commit.sha, git(repo, 'rev-parse', 'HEAD'));
  assert.equal(git(repo, 'log', '-1', '--format=%an|%s'), 'Test|Thêm trang giỏ hàng', 'the commit is the user\'s own, named after the request');
  assert.equal(git(repo, 'show', '--name-only', '--format=', 'HEAD'), 'cart.js');
  assert.equal(git(repo, 'status', '--porcelain'), 'M other.js', "the user's unfinished edit is still uncommitted");
  await assert.rejects(ctx.api('POST', `/api/missions/${mission.id}/commit`), /đã được commit/);
  await assert.rejects(ctx.api('POST', `/api/missions/${mission.id}/discard`), /đã được commit/);

  // A workspace may ask for the commit to be made as part of the hand-over.
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { autoCommit: true } });
  const auto = await give(workspace, 'Thêm trang thanh toán [[write:pay.js|pay]]', { title: 'Thêm trang thanh toán' });
  await ctx.until((snap) => missionOf(snap, auto.id)?.worktree?.delivered?.commit, 'the commit of the second mission');
  assert.equal(git(repo, 'log', '-1', '--format=%s'), 'Thêm trang thanh toán');
  assert.equal(git(repo, 'show', '--name-only', '--format=', 'HEAD'), 'pay.js');
  assert.equal(git(repo, 'status', '--porcelain'), 'M other.js');
});

test('files with Windows line endings are handed over intact', async () => {
  const repo = ctx.makeRepo('crlf');
  git(repo, 'config', 'core.autocrlf', 'true');
  write(repo, 'win.txt', 'a\r\nb\r\nc\r\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'win');
  const workspace = await workspaceFor(repo);

  const mission = await give(workspace, 'Sửa dòng giữa [[write:win.txt|a\\nB\\nc\\n]] [[write:fresh.txt|x\\ny\\n]]');
  await ctx.until(settled(mission.id), 'the mission');
  assert.equal(read(repo, 'win.txt').replace(/\r\n/g, '\n'), 'a\nB\nc\n');
  assert.equal(read(repo, 'fresh.txt').replace(/\r\n/g, '\n'), 'x\ny\n');
  assert.equal(git(repo, 'diff', '--stat', '--', 'win.txt').includes('1 insertion(+), 1 deletion(-)'), true, 'only the edited line shows as changed');
});

test('a workspace can still keep finished work on its own branch', async () => {
  const repo = ctx.makeRepo('branchy');
  const workspace = await workspaceFor(repo, { handover: 'branch' });
  const mission = await give(workspace, 'Thêm tệp [[write:b.js|b]]');
  const waiting = await ctx.until(settled(mission.id, ['review']), 'the mission to wait on its branch');
  assert.equal(Boolean(waiting.worktree.direct), false);
  assert.equal(fs.existsSync(path.join(repo, 'b.js')), false);
  await assert.rejects(ctx.api('POST', `/api/missions/${mission.id}/deliver`), /không giao kết quả thẳng/);
  await ctx.api('POST', `/api/missions/${mission.id}/merge`);
  assert.equal(read(repo, 'b.js'), 'b');
});

// ---------------------------------------------------------------------- the chat session's loop, with the hand-over

test('a chat session tests the handed-over result in the project folder, and its feedback reopens the mission', async () => {
  const repo = ctx.makeRepo('chat');
  const mcp = startMcp(ctx.app.port);
  try {
    const started = await mcp.tool('delegate', { workspace_path: repo, request: 'Đặt tiêu đề [[write:title.txt|Mới]]', mode: 'one', tier: 'light' });
    const view = await mcp.tool('wait', { mission_id: started.mission.id, timeout_sec: 50 });
    assert.equal(view.mission.status, 'done');
    assert.equal(view.mission.folder.toLowerCase(), repo.toLowerCase());
    assert.match(view.mission.where, /handed over.*uncommitted/);
    assert.equal(view.mission.branch, undefined);
    assert.match(view.next, /uncommitted edits.*Test it now/);
    assert.equal(read(repo, 'title.txt'), 'Mới', 'the session can try it where the app runs');

    await mcp.tool('feedback', { mission_id: started.mission.id, text: 'Tiêu đề phải viết hoa. [[write:title.txt|MỚI]]' });
    const again = await mcp.tool('wait', { mission_id: started.mission.id, timeout_sec: 50 });
    assert.equal(again.mission.status, 'done');
    assert.equal(read(repo, 'title.txt'), 'MỚI');
    assert.equal(git(repo, 'status', '--porcelain'), '?? title.txt', 'still nothing committed');
    assertClean(repo);
  } finally {
    mcp.child.kill();
  }
});
