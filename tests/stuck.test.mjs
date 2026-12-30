// A task whose run has ended never goes on reading "running": not when the run touched thousands of
// files, not when the step after the run fails, not when the server stopped in between. And closing a
// mission neither leaves tasks waiting for a turn that will not come, nor throws away work that nobody
// had recorded.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setup } from './helpers.mjs';

const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Paths long enough that 400 of them no longer fit on a command line of Windows. */
const manyNames = (count) => Array.from({ length: count }, (_, i) => `src/mot-thu-muc-ten-that-dai-de-day-dong-lenh/nhom-${String(i % 40).padStart(2, '0')}/tep-so-${String(i).padStart(4, '0')}.txt`);
const BIG = 2400;

/** A branch that adds these files, made without writing them to disk. */
function branchWith(repo, branch, names) {
  const lines = ['blob', 'mark :1', 'data 2', '1', '', `commit refs/heads/${branch}`, 'committer Test <test@localhost> 1700000000 +0000', 'data 3', 'lon', `from ${git(repo, 'rev-parse', 'HEAD')}`, ...names.map((name) => `M 100644 :1 ${name}`), '', 'done', ''];
  execFileSync('git', ['fast-import', '--quiet', '--done'], { cwd: repo, input: lines.join('\n') });
}

// ---------------------------------------------------------------------- what an earlier server left behind

const LONG_AGO = '2026-01-01T08:00:00.000Z';

/** A state file, with its folders, as a server leaves it that stopped between the end of a run and what follows it. */
function leftBehind({ root, home }) {
  const repo = path.join(root, 'du-an-cu');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@localhost'], ['core.autocrlf', 'false']]) git(repo, 'config', key, value);
  fs.writeFileSync(path.join(repo, 'package.json'), '{ "name": "cu" }\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'init');
  const base = git(repo, 'rev-parse', 'HEAD');
  const stamp = { createdAt: LONG_AGO, updatedAt: LONG_AGO };
  const state = { version: 2, workspaces: [], threads: [], missions: [], tasks: [], runs: [] };
  state.workspaces.push({ id: 'ws_cu', name: 'Dự án cũ', path: repo, repo: { isGit: true, hasCommits: true, branch: 'main' }, settings: { isolation: 'worktree', allow: [], checks: [], handover: 'branch' }, ...stamp });

  const mission = (id, title, extra = {}) => {
    const dir = path.join(home, 'worktrees', 'du-an-cu', id);
    const branch = `wb/${id}`;
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    if (!extra.closed) git(repo, 'worktree', 'add', '-q', '-b', branch, dir, base);
    const record = {
      id, workspaceId: 'ws_cu', threadId: `th_${id}`, title, goal: title, summary: '', context: '', report: '', status: 'running', mode: 'manual', origin: 'board',
      approval: 'auto', autoStart: true, leaderAssign: 'auto', review: 'off', finalRounds: 0, requests: [], verdict: null, feed: [], rev: 0, startedAt: LONG_AGO, ...stamp,
      worktree: { path: dir, branch, baseBranch: 'main', baseSha: base, startSha: base, links: [], line: false, direct: false, ...(extra.closed || {}) },
      ...extra.mission,
    };
    state.missions.push(record);
    state.threads.push({ id: record.threadId, workspaceId: 'ws_cu', title, scope: [], memory: '', leaderAssign: 'auto', review: null, archived: false, ...stamp });
    return record;
  };
  let order = 0;
  const task = (m, key, { run, file, status = 'running', ...extra } = {}) => {
    const id = `t_${m.id}_${key}`;
    const record = {
      id, missionId: m.id, workspaceId: 'ws_cu', key, title: `${m.title} ${key}`, brief: `Làm ${key}`, role: 'build', tier: 'medium', files: [], deps: [], acceptance: '', status, assign: 'auto',
      runIds: [], lastRunId: null, attempts: 0, failovers: 0, escalations: 0, avoid: null, result: '', error: null, needs: null, note: null, wait: null, phase: null, reviewRounds: 0,
      touched: [], merged: false, work: null, changedFiles: [], order: (order += 1), ...stamp, ...extra,
    };
    if (run) {
      const dir = `${m.worktree.path}--${key}`;
      const branch = `wbt/${m.id}/${key}`;
      git(repo, 'worktree', 'add', '-q', '-b', branch, dir, m.worktree.branch);
      // Written by the run, never committed: recording it is the step that was lost.
      if (file) fs.writeFileSync(path.join(dir, file), `${key}\n`);
      record.work = { path: dir, branch, baseSha: base, tipSha: base, createdAt: LONG_AGO, links: [] };
      record.lastRunId = `r_${m.id}_${key}`;
      record.runIds = [record.lastRunId];
      record.attempts = 1;
      state.runs.push({
        id: record.lastRunId, kind: 'task', taskId: id, missionId: m.id, workspaceId: 'ws_cu', provider: 'claude', model: 'sonnet', status: 'done', startedAt: LONG_AGO, endedAt: LONG_AGO, cwd: dir,
        writes: true, attempt: 1, tools: 3, files: file ? [path.join(dir, file)] : [], usage: { in: 100, out: 50, cacheRead: 0, cacheWrite: 0 }, resultText: 'Đã làm xong phần việc.\n\nSTATUS: DONE', ...stamp, ...run,
      });
    }
    state.tasks.push(record);
    return record;
  };

  const night = mission('m_dem01', 'Đêm trước');
  const done = task(night, 'xong', { run: {}, file: 'xong.txt' });
  task(night, 'cat', { run: { status: 'running', endedAt: null, resultText: '' } });
  task(night, 'dung', { run: { status: 'stopped' }, file: 'dung.txt' });
  task(night, 'hong', { run: { status: 'failed', error: 'Lỗi lạ', resultText: '' }, assign: 'claude:sonnet' });
  task(night, 'hoi', { run: { resultText: 'Đã xem.\n\nSTATUS: NEEDS_INPUT - Dùng cổng nào?' } });
  task(night, 'sau', { status: 'todo', deps: [done.id] });

  const checked = mission('m_dem02', 'Đêm có soát', { mission: { review: 'task' } });
  task(checked, 'xong', { run: {}, file: 'soat.txt' });

  const kept = mission('m_dem03', 'Đã giữ nhánh', { closed: { removed: true, kept: true }, mission: { status: 'done' } });
  task(kept, 'chua', { status: 'todo' });
  task(kept, 'roi', { status: 'done' });
  const dropped = mission('m_dem04', 'Đã bỏ', { closed: { removed: true, discarded: true }, mission: { status: 'discarded' } });
  task(dropped, 'chua', { status: 'todo' });

  const early = mission('m_dem05', 'Đang dựng thư mục', { mission: { status: 'planned', starting: LONG_AGO, startedAt: null, worktree: null } });
  task(early, 'dau', { status: 'todo' });

  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'state.json'), JSON.stringify(state));
}

// ---------------------------------------------------------------------- the board

let t;
let store;
let dispatcher;
let repo;
let workspace;

before(async () => {
  t = await setup({ prepare: leftBehind });
  // The server runs in this process, so its own modules can be asked and disturbed directly.
  store = await import('../src/store.mjs');
  dispatcher = await import('../src/dispatcher.mjs');
  repo = t.makeRepo('kho');
  branchWith(repo, 'lon', manyNames(BIG));
  workspace = await t.api('POST', '/api/workspaces', { path: repo });
});
after(async () => {
  await t.cleanup();
});

const start = (title, tasks, extra = {}) => t.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'manual', title, tasks: tasks.map((task) => ({ role: 'build', tier: 'medium', ...task })), ...extra });
const missionIn = (s, id) => s.missions.find((m) => m.id === id);
const tasksIn = (s, id) => s.tasks.filter((task) => task.missionId === id).sort((a, b) => a.order - b.order);
const firstTask = (s, id) => tasksIn(s, id)[0];
const taskAt = (id, status) => (s) => (firstTask(s, id)?.status === status ? firstTask(s, id) : null);
/** The file that makes every git command which writes the index of this folder fail, as another program that holds it does. */
const lockOf = (dir) => path.join(path.resolve(dir, git(dir, 'rev-parse', '--git-dir')), 'index.lock');
const running = (id) => (s) => {
  const task = firstTask(s, id);
  return task?.work && s.runs.some((r) => r.id === task.lastRunId && r.status === 'running' && r.sessionId) ? task : null;
};

test('at start, tasks whose run had ended are settled by that run, and nothing starts by itself', async () => {
  const s = await t.until((now) => {
    const all = tasksIn(now, 'm_dem01');
    return ['running'].some((status) => all.some((task) => task.status === status)) || tasksIn(now, 'm_dem02')[0].status === 'running' ? null : now;
  }, 'the tasks of the night settled');
  const [done, cut, stopped, failed, asks, later] = tasksIn(s, 'm_dem01');

  assert.equal(done.status, 'done');
  assert.equal(done.merged, true);
  assert.deepEqual(done.changedFiles, ['xong.txt']);
  assert.equal(done.result, 'Đã làm xong phần việc.');
  const wt = missionIn(s, 'm_dem01').worktree;
  assert.equal(git(wt.path, 'show', 'HEAD:xong.txt'), 'xong', 'what the run wrote is in the mission now');

  assert.equal(cut.status, 'todo', 'a run the restart cut off is to be done again');
  assert.match(cut.note, /khởi động lại/);

  assert.equal(stopped.status, 'blocked');
  assert.equal(stopped.needs.type, 'stopped');
  assert.equal(git(stopped.work.path, 'show', 'HEAD:dung.txt'), 'dung', 'its half-done work is safe on its own branch');

  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'Lỗi lạ');

  assert.equal(asks.status, 'blocked');
  assert.equal(asks.needs.type, 'question');
  assert.match(asks.needs.text, /cổng nào/);

  assert.equal(later.status, 'todo');
  assert.equal(missionIn(s, 'm_dem01').status, 'paused', 'the user lets it go on');

  // The leader's look is still owed; it starts an agent, so it waits as well.
  const [owed] = tasksIn(s, 'm_dem02');
  assert.equal(owed.status, 'todo');
  assert.equal(owed.pendingCheck, true);
  assert.deepEqual(owed.changedFiles, ['soat.txt']);

  await pause(400);
  assert.equal((await t.snapshot()).runs.length, s.runs.length, 'no run was started');
  assert.equal(s.runs.filter((r) => ['starting', 'running'].includes(r.status)).length, 0);
});

test('once the mission goes on, the check that was owed is done, and the work is merged', async () => {
  await t.api('POST', '/api/missions/m_dem02/start');
  const s = await t.until((now) => (missionIn(now, 'm_dem02').status === 'review' ? now : null), 'the checked mission finished');
  const [task] = tasksIn(s, 'm_dem02');
  assert.equal(task.status, 'done');
  assert.equal(task.attempts, 1, 'the work itself was not done a second time');
  assert.equal(task.verdict.verdict, 'pass');
  assert.equal(git(missionIn(s, 'm_dem02').worktree.path, 'show', 'HEAD:soat.txt'), 'xong');
});

test('at start, missions that were closed have no tasks waiting for a turn', async () => {
  const s = await t.snapshot();
  const [never, finished] = tasksIn(s, 'm_dem03');
  assert.equal(never.status, 'skipped');
  assert.match(never.note, /đã đóng/);
  assert.equal(finished.status, 'done', 'what was finished stays finished');
  assert.equal(tasksIn(s, 'm_dem04')[0].status, 'skipped');
});

test('at start, a mission that was cut off while its folder was set up waits for the user, and can be started', async () => {
  const s = await t.snapshot();
  assert.equal(missionIn(s, 'm_dem05').status, 'planned');
  assert.equal(missionIn(s, 'm_dem05').starting, null, 'nobody is setting it up any more');
  await t.api('POST', '/api/missions/m_dem05/start');
  const done = await t.until((now) => (missionIn(now, 'm_dem05').status === 'review' ? now : null), 'the mission to run');
  assert.equal(missionIn(done, 'm_dem05').starting, null);
  assert.equal(tasksIn(done, 'm_dem05')[0].status, 'done');
});

// ---------------------------------------------------------------------- what the agents changed

test('a file with Vietnamese letters in its name goes from the agent through the hand-over to a commit', async () => {
  const dir = t.makeRepo('kho-viet');
  const place = await t.api('POST', '/api/workspaces', { path: dir });
  await t.api('PATCH', `/api/workspaces/${place.id}`, { settings: { handover: 'direct' } });
  const m = await start('Tên tiếng Việt', [{ key: 'viet', title: 'Viết', brief: '[[rawwrite:Hướng dẫn/Bắt đầu.md|Mở ứng dụng]]' }], { workspaceId: place.id });
  await t.until((s) => missionIn(s, m.id).status === 'done', 'handed over');
  assert.deepEqual((await t.api('GET', `/api/missions/${m.id}/diff`)).files.map((f) => f.path), ['Hướng dẫn/Bắt đầu.md']);
  await t.api('POST', `/api/missions/${m.id}/commit`);
  assert.equal(git(dir, '-c', 'core.quotepath=off', 'show', '--name-only', '--format=', 'HEAD'), 'Hướng dẫn/Bắt đầu.md');
});

test('a task that merged a branch of thousands of files is recorded, merged and done', async () => {
  const m = await start('Gộp nhánh lớn', [{ key: 'gop', title: 'Gộp', brief: 'Gộp nhánh lon. [[git:merge --no-edit lon]]' }]);
  const s = await t.until((now) => (missionIn(now, m.id).status === 'review' ? now : null), 'the big merge finished', 120_000);
  const [task] = tasksIn(s, m.id);
  assert.equal(task.status, 'done');
  assert.equal(task.merged, true);
  assert.equal(task.changedFiles.length, BIG);
  assert.deepEqual(task.diffStat, { files: BIG, added: BIG, removed: 0 });
  assert.equal(task.note, null);
  assert.equal(git(missionIn(s, m.id).worktree.path, 'ls-files', 'src').split('\n').length, BIG);
  assert.equal((await t.api('GET', `/api/tasks/${task.id}/diff`)).files.length, BIG);
  assert.equal((await t.api('GET', `/api/missions/${m.id}/diff`)).files.length, BIG);
});

// ---------------------------------------------------------------------- the step after a run fails

test('when only the count of changed lines fails, the task is done all the same and says so', async () => {
  const m = await start('Đếm lỗi', [{ key: 'dem', title: 'Đếm', brief: '[[rawwrite:dem.txt|dem]] [[slow:1500]]' }]);
  const task = await t.until(running(m.id), 'the worker at work');
  store.update('tasks', task.id, { work: { ...store.get('tasks', task.id).work, baseSha: 'f'.repeat(40) } });
  const s = await t.until((now) => (missionIn(now, m.id).status === 'review' ? now : null), 'done without the count');
  const after = firstTask(s, m.id);
  assert.equal(after.status, 'done');
  assert.equal(after.merged, true);
  assert.deepEqual(after.changedFiles, ['dem.txt']);
  assert.deepEqual(after.diffStat, { files: 1, added: null, removed: null });
  assert.match(after.note, /Không đếm được số dòng thay đổi/);
  assert.ok(missionIn(s, m.id).feed.some((f) => f.type === 'note' && /Không đếm được/.test(f.text)));
});

test('when the work cannot be saved, the task stops and says why; it can be recorded later', async () => {
  const m = await start('Bị khoá', [{ key: 'khoa', title: 'Khoá', brief: '[[rawwrite:khoa.txt|khoa]] [[slow:1500]]' }]);
  const { work } = await t.until(running(m.id), 'the worker at work');
  const lock = lockOf(work.path);
  fs.writeFileSync(lock, '');
  let task = await t.until(taskAt(m.id, 'blocked'), 'the task stopped');
  assert.equal(task.needs.type, 'record');
  assert.match(task.needs.text, /index\.lock/);
  assert.match(task.result, /Đã làm xong phần việc/, 'the report is there');
  assert.equal(fs.existsSync(path.join(work.path, 'khoa.txt')), true, 'the work is where the agent left it');
  const s = await t.until((now) => (missionIn(now, m.id).status === 'attention' ? now : null), 'the user is asked');
  assert.equal(s.runs.filter((r) => r.missionId === m.id && ['starting', 'running'].includes(r.status)).length, 0);

  await assert.rejects(t.api('POST', `/api/tasks/${task.id}/approve`), (error) => error.status === 409 && /Vẫn chưa ghi nhận được/.test(error.message));
  assert.equal(firstTask(await t.snapshot(), m.id).needs.type, 'record');

  fs.rmSync(lock);
  task = await t.api('POST', `/api/tasks/${task.id}/approve`);
  assert.equal(task.status, 'done');
  assert.equal(task.merged, true);
  assert.deepEqual(task.changedFiles, ['khoa.txt']);
  assert.equal(task.attempts, 1, 'no second run for it');
  const end = await t.until((now) => (missionIn(now, m.id).status === 'review' ? now : null), 'the mission finished');
  assert.equal(git(missionIn(end, m.id).worktree.path, 'show', 'HEAD:khoa.txt'), 'khoa');
});

test('any error in that step ends the same way, and the user\'s message is not lost', async () => {
  const m = await start('Lỗi bất ngờ', [{ key: 'loi', title: 'Lỗi', brief: '[[rawwrite:loi.txt|loi]] [[pause:1500]]' }]);
  const { id } = await t.until(running(m.id), 'the worker at work');
  // A record nobody expects: the code that follows the run throws on it.
  store.update('tasks', id, { changedFiles: 5, queuedFix: 'Thêm tệp hai. [[rawwrite:hai.txt|hai]]' });
  const task = await t.until(taskAt(m.id, 'blocked'), 'the task stopped');
  assert.equal(task.needs.type, 'record');
  assert.match(task.needs.text, /not iterable/);
  assert.ok(missionIn(await t.snapshot(), m.id).feed.some((f) => f.type === 'error' && f.taskId === id));

  store.update('tasks', id, { changedFiles: [] });
  await t.api('POST', `/api/tasks/${id}/approve`);
  const s = await t.until((now) => (missionIn(now, m.id).status === 'review' ? now : null), 'the message was worked on');
  const end = firstTask(s, m.id);
  assert.equal(end.status, 'done');
  assert.equal(end.attempts, 2, 'the held message went back to the agent');
  assert.deepEqual(end.changedFiles.sort(), ['hai.txt', 'loi.txt']);
});

test('a run that failed keeps its unsaved work in its folder, and the task reads failed', async () => {
  const m = await start('Hỏng và khoá', [{ key: 'hk', title: 'Hỏng', brief: '[[rawwrite:do.txt|do]] [[slow:1500]] [[fail]]', assign: 'claude:sonnet' }]);
  const { work } = await t.until(running(m.id), 'the worker at work');
  const lock = lockOf(work.path);
  fs.writeFileSync(lock, '');
  const task = await t.until(taskAt(m.id, 'failed'), 'the task failed');
  assert.match(task.note, /chưa lưu được vào nhánh riêng/);
  fs.rmSync(lock);
  // Giving the mission up for a branch of its own keeps that work too, although no record knows of it.
  await t.until((s) => missionIn(s, m.id).status === 'attention', 'the user is asked');
  const kept = await t.api('POST', `/api/missions/${m.id}/keep`);
  assert.equal(kept.worktree.kept, true);
  assert.equal(git(repo, 'show', `${task.work.branch}:do.txt`), 'do');
  assert.equal(fs.existsSync(work.path), false, 'the folder is cleared away');
});

test('a run whose folder cannot be set up has ended, and the task can be tried again', async () => {
  const m = await start('Không mở được', [{ key: 'mo', title: 'Mở', brief: '[[rawwrite:mo.txt|mo]]' }], { autoStart: false });
  const [task] = tasksIn(await t.snapshot(), m.id);
  // Its branch is open in a folder of the user's own, and git lets no second folder have it.
  const elsewhere = path.join(t.root, 'cho-khac');
  git(repo, 'worktree', 'add', '-q', '-b', `wbt/${m.id.slice(-6)}/mo-${task.id.slice(-6)}`, elsewhere);
  await t.api('POST', `/api/missions/${m.id}/start`);
  const failed = await t.until(taskAt(m.id, 'failed'), 'the task could not start');
  assert.match(failed.error, /Không khởi động được: Không tạo được thư mục làm việc: .*cho-khac/, 'with what git said about it');
  assert.ok(fs.existsSync(path.join(elsewhere, 'package.json')), 'that folder is not ours to clear away');
  const s = await t.until((now) => (missionIn(now, m.id).status === 'attention' ? now : null), 'the user is asked');
  assert.equal(s.runs.find((r) => r.id === failed.lastRunId).status, 'failed');
  assert.ok(s.runs.find((r) => r.id === failed.lastRunId).endedAt);
  git(repo, 'worktree', 'remove', '--force', elsewhere);
  await t.api('POST', `/api/tasks/${task.id}/retry`);
  await t.until((now) => missionIn(now, m.id).status === 'review', 'the second try worked');
});

test('folders that a stopped server was still setting up are set up again', async () => {
  const { slugify } = await import('../src/util.mjs');
  const m = await start('Bị tắt giữa chừng', [{ key: 'do', title: 'Dở', brief: '[[rawwrite:dodang.txt|xong]]' }], { autoStart: false });
  const [task] = tasksIn(await t.snapshot(), m.id);
  const own = path.join(t.root, 'cua-nguoi-dung');
  fs.mkdirSync(own);
  fs.writeFileSync(path.join(own, 'giu.txt'), 'giữ');
  const place = path.join(process.env.WORKBOARD_HOME, 'worktrees', `${slugify(workspace.name, 20)}-${workspace.id.slice(-4)}`, `${slugify(m.title, 28)}-${m.id.slice(-6)}`);
  const half = [[place, `wb/${path.basename(place)}`], [`${place}--${task.id.slice(2)}`, `wbt/${m.id.slice(-6)}/do-${task.id.slice(-6)}`]];
  for (const [dir, branch] of half) {
    // As git leaves it: on its list and locked, its index too, with some of the files. And a link Workboard had made by then.
    git(repo, 'worktree', 'add', '-q', '-b', branch, dir);
    git(repo, 'worktree', 'lock', '--reason', 'initializing', dir);
    fs.rmSync(path.join(dir, 'package.json'));
    fs.writeFileSync(lockOf(dir), '');
    fs.symlinkSync(own, path.join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  }
  await t.api('POST', `/api/missions/${m.id}/start`);
  const s = await t.until((now) => (missionIn(now, m.id).status === 'review' ? now : null), 'the mission finished');
  assert.equal(missionIn(s, m.id).worktree.path, place, 'in a folder of its own, not in the project itself');
  assert.equal(firstTask(s, m.id).attempts, 1);
  assert.deepEqual(firstTask(s, m.id).changedFiles, ['dodang.txt'], 'the files that were missing did not count as deleted');
  assert.equal(git(place, 'show', 'HEAD:dodang.txt'), 'xong');
  assert.equal(fs.readFileSync(path.join(own, 'giu.txt'), 'utf8'), 'giữ', 'nothing was deleted through a link');
});

test('a project with very long paths gets folders with short names, and hears what to do when even those are too long', { skip: process.platform !== 'win32' && 'only Windows has the limit' }, async () => {
  const { slugify } = await import('../src/util.mjs');
  const root = path.join(process.env.WORKBOARD_HOME, 'worktrees');
  const title = 'Một nhiệm vụ có cái tên thật là dài';
  /** A project whose longest file does not fit, by one character, below a folder of this length. */
  const project = async (name, tooLong) => {
    const dir = t.makeRepo(name);
    const file = `dai/${'thu-muc-'.repeat(5)}/`.padEnd(259 - tooLong, 'x');
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), 'dài\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'tệp có đường dẫn dài');
    return { file, ws: await t.api('POST', '/api/workspaces', { path: dir }) };
  };
  const go = async ({ ws }) => {
    const m = await t.api('POST', '/api/missions', { workspaceId: ws.id, mode: 'manual', title, tasks: [{ key: 'mot-viec-ten-cung-dai-nua', title: 'Việc', role: 'build', tier: 'medium', brief: '[[rawwrite:moi.txt|moi]]' }] });
    return t.until((s) => (['review', 'done'].includes(missionIn(s, m.id).status) ? { m: missionIn(s, m.id), task: firstTask(s, m.id) } : null), 'the mission finished');
  };

  const full = path.join(root, `${slugify('kho-dai', 20)}-0000`, `${slugify(title, 28)}-000000`);
  const long = await project('kho-dai', full.length);
  const one = await go(long);
  assert.equal(one.m.worktree.path, path.join(root, one.m.id.slice(2)));
  assert.equal(one.task.work.path, `${one.m.worktree.path}--${one.task.id.slice(2)}`);
  assert.ok(fs.existsSync(path.join(one.m.worktree.path, long.file)));
  assert.deepEqual(one.task.changedFiles, ['moi.txt']);

  const none = await go(await project('kho-qua-dai', path.join(root, '0000000000').length));
  assert.equal(none.m.worktree, null, 'the team works in the project folder instead');
  assert.match(none.m.feed.map((f) => f.text).join('\n'), /quá 259 ký tự.*git config --global core\.longpaths true/);
});

// ---------------------------------------------------------------------- tasks that got lost while the server runs

test('a task that reads running with nobody on it is settled by its last run, after a moment\'s grace', async () => {
  const m = await start('Bị lạc', [{ key: 'lac', title: 'Lạc', brief: '[[rawwrite:lac.txt|lac]]' }]);
  const s = await t.until((now) => (missionIn(now, m.id).status === 'review' ? now : null), 'finished once');
  const { id, lastRunId, work } = firstTask(s, m.id);
  const runs = s.runs.length;
  // As the board stood when the step after a run was lost: the work in its folder, nothing recorded.
  fs.writeFileSync(path.join(work.path, 'them.txt'), 'them\n');
  store.update('missions', m.id, { status: 'running' });
  store.update('tasks', id, { status: 'running', merged: false });
  store.update('runs', lastRunId, { endedAt: new Date().toISOString() });
  assert.equal(await dispatcher.settleStuck(), 0, 'its run has only just ended: what follows it may still be under way');
  assert.equal(store.get('tasks', id).status, 'running');

  store.update('runs', lastRunId, { endedAt: new Date(Date.now() - 60_000).toISOString() });
  assert.equal(await dispatcher.settleStuck(), 1);
  assert.equal(store.get('tasks', id).status, 'done');
  const end = await t.until((now) => (missionIn(now, m.id).status === 'review' ? now : null), 'finished again');
  assert.equal(git(missionIn(end, m.id).worktree.path, 'show', 'HEAD:them.txt'), 'them');
  assert.equal(end.runs.length, runs, 'settled from the record, without a run');
  assert.equal(await dispatcher.settleStuck(), 0);
});

test('a live run is never mistaken for a lost one', async () => {
  const m = await start('Đang chạy thật', [{ key: 'that', title: 'Thật', brief: '[[slow:1200]] [[rawwrite:that.txt|that]]' }]);
  const { id, lastRunId } = await t.until(running(m.id), 'the worker at work');
  store.update('runs', lastRunId, { startedAt: new Date(Date.now() - 3600_000).toISOString() });
  store.get('tasks', id).updatedAt = new Date(Date.now() - 3600_000).toISOString();
  assert.equal(await dispatcher.settleStuck(), 0);
  assert.equal(store.get('runs', lastRunId).status, 'running');
  await t.until((s) => missionIn(s, m.id).status === 'review', 'it finished by itself');
});

// ---------------------------------------------------------------------- what a program that follows the mission sees

test('the mission in the API carries the last run of every task', async () => {
  const m = await start('Cho phiên khác xem', [
    { key: 'mot', title: 'Một', brief: '[[rawwrite:mot.txt|1]]' },
    { key: 'hai', title: 'Hai', brief: '[[rawwrite:hai2.txt|2]]', dependsOn: ['mot'] },
  ]);
  await t.until((s) => missionIn(s, m.id).status === 'review', 'both finished');
  const state = await t.api('GET', `/api/missions/${m.id}`);
  assert.deepEqual(state.runs, [], 'nothing is under way');
  assert.equal(state.lastRuns.length, 2);
  for (const task of state.tasks) {
    const run = state.lastRuns.find((r) => r.id === task.lastRunId);
    assert.equal(run.status, 'done');
    assert.ok(run.endedAt);
    assert.equal(run.resultText, undefined, 'the report is on the task already');
  }
});

// ---------------------------------------------------------------------- closing a mission

test('keeping a mission\'s branch marks what never ran as left out', async () => {
  const m = await start('Đóng sớm', [
    { key: 'truoc', title: 'Trước', brief: '[[slow:900]] [[rawwrite:truoc.txt|1]]' },
    { key: 'sau', title: 'Sau', brief: '[[rawwrite:sau.txt|2]]', dependsOn: ['truoc'] },
  ]);
  await t.until(running(m.id), 'the first at work');
  await t.api('POST', `/api/missions/${m.id}/pause`);
  await t.until(taskAt(m.id, 'done'), 'the first finished');
  await t.api('POST', `/api/missions/${m.id}/keep`);
  const s = await t.snapshot();
  const [first, second] = tasksIn(s, m.id);
  assert.equal(first.status, 'done');
  assert.equal(second.status, 'skipped');
  assert.equal(second.note, 'Nhiệm vụ đã đóng khi việc này chưa chạy');
  assert.ok(missionIn(s, m.id).feed.some((f) => f.type === 'skip' && /còn 1 việc chưa xong.*«Sau»/.test(f.text)));
});

test('giving a mission up leaves no task waiting either', async () => {
  const m = await start('Bỏ sớm', [{ key: 'mot', title: 'Một', brief: 'x' }], { autoStart: false });
  await t.api('POST', `/api/missions/${m.id}/discard`);
  assert.equal(firstTask(await t.snapshot(), m.id).status, 'skipped');
});
