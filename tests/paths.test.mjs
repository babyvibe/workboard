// Lists of paths given to git, of any length and in any language, and what a branch holds. Only git
// is needed here, no board.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import * as helpers from '../src/git.mjs';
import { checkPrompt, finalPrompt } from '../src/prompts.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workboard-paths-'));
after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
function makeRepo(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@localhost'], ['core.autocrlf', 'false']]) git(dir, 'config', key, value);
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "fixture" }\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

/** Paths long enough that 400 of them no longer fit on a command line of Windows. */
const manyNames = (count) => Array.from({ length: count }, (_, i) => `src/mot-thu-muc-ten-that-dai-de-day-dong-lenh/nhom-${String(i % 40).padStart(2, '0')}/tep-so-${String(i).padStart(4, '0')}.txt`);
const BIG = 2400;

/** A branch that adds these files, made without writing them to disk. */
function branchWith(repo, branch, names) {
  const lines = ['blob', 'mark :1', 'data 2', '1', '', `commit refs/heads/${branch}`, 'committer Test <test@localhost> 1700000000 +0000', 'data 3', 'lon', `from ${git(repo, 'rev-parse', 'HEAD')}`, ...names.map((name) => `M 100644 :1 ${name}`), '', 'done', ''];
  execFileSync('git', ['fast-import', '--quiet', '--done'], { cwd: repo, input: lines.join('\n') });
}

const repo = makeRepo('kho');
branchWith(repo, 'lon', manyNames(BIG));

test('git is asked about more than two thousand long paths, whatever a command line can hold', async () => {
  const names = manyNames(BIG);
  assert.ok(names.join(' ').length > 4 * 32_767, 'far more than one command line of Windows');
  assert.equal((await helpers.changedBetween(repo, 'main', 'lon')).length, BIG);

  const range = await helpers.diffRange(repo, 'main', 'lon', names);
  assert.equal(range.files.length, BIG);
  assert.equal(range.added, BIG);
  assert.equal(range.patch.match(/^diff --git /gm).length, new Set(range.patch.match(/^diff --git .*$/gm)).size, 'no file twice');
  assert.deepEqual(await helpers.diffNumbers(repo, 'main', 'lon', names), { ok: true, files: BIG, added: BIG, removed: 0 });
  assert.equal((await helpers.diffNumbers(repo, 'main', 'lon', names.slice(0, 3))).files, 3, 'only the paths asked for');
  assert.equal((await helpers.diffRange(repo, 'main', 'lon')).files.length, BIG, 'no path at all means all of them');
  const failed = await helpers.diffNumbers(repo, 'khong-co', 'lon', names);
  assert.equal(failed.ok, false);
  assert.match(failed.error, /khong-co/);

  // The folder against a commit. These files were never written to it, so each reads as deleted.
  git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/lon');
  const folder = await helpers.diffWorking(repo, { only: names });
  git(repo, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  assert.equal(folder.files.length, BIG);
  assert.equal(folder.removed, BIG);
});

test('a hand-over of many files is committed in one go, and nothing of the user\'s with it', async () => {
  // Fewer, as they have to be on the disk, but still more than one command line holds.
  const names = manyNames(600);
  assert.ok(names.join(' ').length > 32_767);
  const dir = makeRepo('kho-lon');
  for (const folder of new Set(names.map((name) => path.dirname(name)))) fs.mkdirSync(path.join(dir, folder), { recursive: true });
  for (const name of names) fs.writeFileSync(path.join(dir, name), '1\n');
  fs.writeFileSync(path.join(dir, 'cua-toi.txt'), 'không phải của đội\n');
  assert.equal((await helpers.diffWorking(dir, { only: names })).files.length, 60, 'the preview of untracked files keeps its cap');
  const saved = await helpers.commitPaths(dir, names, 'nhiều tệp');
  assert.equal(saved.ok, true, saved.error);
  assert.equal(git(dir, 'show', '--name-only', '--format=', 'HEAD').split('\n').length, names.length);
  assert.equal(git(dir, 'status', '--porcelain'), '?? cua-toi.txt', 'the user\'s own file is left alone');

  // A part of it, named by its files, is taken out again: more names than a command line holds, and one patch.
  const part = names.slice(20);
  assert.ok(part.join(' ').length > 32_767);
  assert.deepEqual(await helpers.applyDiff(dir, 'HEAD~1', 'HEAD', { reverse: true, only: part }), { ok: true });
  assert.equal(names.filter((name) => fs.existsSync(path.join(dir, name))).length, 20);
  assert.deepEqual(await helpers.asCommitted(dir, names), names.slice(0, 20), 'and what is left is as it was committed');
  // Not a byte is written when one of them is not what it was.
  assert.deepEqual(await helpers.applyDiff(dir, 'HEAD~1', 'HEAD', { only: part }), { ok: true });
  fs.writeFileSync(path.join(dir, names.at(-1)), 'sửa tiếp\n');
  assert.equal((await helpers.applyDiff(dir, 'HEAD~1', 'HEAD', { reverse: true, only: part })).ok, false);
  assert.equal(names.filter((name) => fs.existsSync(path.join(dir, name))).length, names.length);
});

test('a command that cannot even be started is a failed command, not an exception', async () => {
  // One argument alone that is longer than any command line.
  const res = await helpers.changedBetween(repo, 'main', 'x'.repeat(3_000_000));
  assert.deepEqual(res, []);
  assert.equal(await helpers.aheadCount(repo, 'HEAD', 'khong-co-nhanh-nay'), null, 'not known is not the same as none');
});

test('file names with Vietnamese letters are named as they are', async () => {
  const dir = makeRepo('kho-viet');
  fs.writeFileSync(path.join(dir, 'Tài liệu.md'), 'xin chào\n');
  assert.deepEqual(await helpers.dirtyFiles(dir), ['Tài liệu.md']);
  assert.equal((await helpers.commitPaths(dir, ['Tài liệu.md'], 'thêm')).ok, true);
  assert.deepEqual(await helpers.changedBetween(dir, 'HEAD~1', 'HEAD'), ['Tài liệu.md']);
  assert.equal((await helpers.diffRange(dir, 'HEAD~1', 'HEAD', ['Tài liệu.md'])).added, 1);
});

test('a branch counts as having work of its own by what it changes, not by its commits', async () => {
  const dir = makeRepo('kho-nhanh');
  git(dir, 'branch', 'dung-yen');
  git(dir, 'branch', 'co-viec');
  fs.writeFileSync(path.join(dir, 'chung.txt'), 'chung\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'của đội');
  // Brought up to date by a merge commit, with nothing of its own.
  git(dir, 'checkout', '-q', 'dung-yen');
  git(dir, 'merge', '-q', '--no-ff', '--no-edit', 'main');
  git(dir, 'checkout', '-q', 'co-viec');
  fs.writeFileSync(path.join(dir, 'rieng.txt'), 'rieng\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'của việc');
  git(dir, 'checkout', '-q', 'main');
  assert.ok((await helpers.aheadCount(dir, 'main', 'dung-yen')) > 0);
  assert.equal(await helpers.holdsOwnWork(dir, 'main', 'dung-yen'), false);
  assert.equal(await helpers.holdsOwnWork(dir, 'main', 'co-viec'), true);
  assert.equal(await helpers.holdsOwnWork(dir, 'main', 'khong-co'), false);
});

test('a check that was stopped is told to the leader as no answer, not as a failure', () => {
  const task = { key: 'a', title: 'A', brief: 'A', status: 'done', result: 'xong', files: [] };
  const told = (...results) => finalPrompt({ mission: { goal: 'g', checks: { ok: false, results } }, tasks: [task], diff: { files: [], patch: '' }, round: 1 });
  const stopped = { command: 'composer check', ok: false, code: 1, timedOut: true, ms: 15 * 60_000 + 80, output: '3480 / 4033 (86%)' };
  assert.match(told(stopped), /`composer check`: NO ANSWER \(stopped after 15 minutes, before it was done\)\n3480 \/ 4033/);
  assert.match(told(stopped), /says nothing about the result/);
  const wrong = told({ command: 'npm test', ok: false, code: 2, ms: 900, output: 'x' });
  assert.match(wrong, /`npm test`: FAILED \(exit code 2\)/);
  assert.doesNotMatch(wrong, /says nothing about the result|NO ANSWER/);
});

test('the leader is not sent a list of thousands of files', () => {
  const diff = { files: manyNames(BIG).map((name) => ({ path: name, added: 1, removed: 0 })), added: BIG, removed: 0, patch: '' };
  const task = { key: 'gop', title: 'Gộp', brief: 'Gộp', status: 'done', result: 'xong', files: [] };
  for (const text of [checkPrompt({ mission: { goal: 'g' }, task, diff, round: 1 }), finalPrompt({ mission: { goal: 'g' }, tasks: [task], diff, round: 1 })]) {
    assert.match(text, /… and 2200 more files \(2400 in all, \+2400 -0\)/);
    assert.equal(text.match(/tep-so-/g).length, 200);
  }
});
