// What the board shows of a change: in a folder without git too, and whole files on request.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setup } from './helpers.mjs';

// The fake CLI writes what Claude Code writes to a session's transcript for every file edit.
process.env.FAKE_CLAUDE_TRANSCRIPTS = '1';

let ctx;
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', encoding: 'utf8' }).trim();
const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
/** A file of n numbered lines, some of them replaced. */
const numbered = (n, replace = {}) => `${Array.from({ length: n }, (_, i) => replace[i + 1] ?? `dòng ${i + 1}`).join('\n')}\n`;
/** The same text as a write directive of the fake CLI carries it. */
const inline = (text) => text.replace(/\n/g, '\\n');
const settled = (id, status) => (snap) => {
  const mission = snap.missions.find((m) => m.id === id);
  return mission && status.includes(mission.status) ? mission : null;
};

before(async () => {
  ctx = await setup();
});
after(async () => {
  await ctx.cleanup();
});

test('in a folder without git, each file is compared with what it held before the agents first changed it', async () => {
  const dir = path.join(ctx.root, 'plain');
  write(dir, 'src/a.txt', numbered(12));
  write(dir, 'mine.txt', 'của tôi\n');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: dir });
  // A folder without git normally gets a private repository and real git diffs. A mission that works in
  // the folder itself (one from before that, or a workspace set that way) has only Claude Code's records.
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { isolation: 'inplace' } });
  // The first line becomes the task's title, so the fake CLI's directives go on the next one.
  const goal = `Sửa dòng 10, thêm một tệp\n[[write:src/a.txt|${inline(numbered(12, { 10: 'DÒNG MƯỜI' }))}]] [[write:src/moi.txt|mới]]`;
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal });
  await ctx.until(settled(mission.id, ['done']), 'the mission');
  write(dir, 'mine.txt', 'của tôi, sửa sau\n');

  const diff = await ctx.api('GET', `/api/missions/${mission.id}/diff`);
  assert.equal(diff.history, true);
  assert.deepEqual(diff.files.map((f) => [f.path, f.added, f.removed, Boolean(f.isNew)]).sort(), [
    ['src/a.txt', 1, 1, false],
    ['src/moi.txt', 1, 0, true],
  ]);
  assert.match(diff.patch, /^-dòng 10$/m);
  assert.match(diff.patch, /^\+DÒNG MƯỜI$/m);
  assert.match(diff.patch, /^diff --git a\/src\/moi\.txt b\/src\/moi\.txt$/m, 'a new file is named the usual way');
  assert.doesNotMatch(diff.patch, /^ dòng 1$/m, 'only the change and a few lines around it');
  assert.doesNotMatch(diff.patch, /mine\.txt/, "the user's own file is not part of the agents' change");

  const full = await ctx.api('GET', `/api/missions/${mission.id}/diff?full=1`);
  assert.match(full.patch, /^ dòng 1$/m, 'the whole file, every line');
  assert.match(full.patch, /^ dòng 12$/m);

  const task = (await ctx.snapshot()).tasks.find((t) => t.missionId === mission.id);
  const own = await ctx.api('GET', `/api/tasks/${task.id}/diff`);
  assert.deepEqual(own.files.map((f) => f.path).sort(), ['src/a.txt', 'src/moi.txt']);
});

test('a first change recorded without the whole file is taken back out of the file as it is now', async () => {
  const { baselineOf } = await import('../src/editHistory.mjs');
  const first = { original: null, created: false, hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [' a', '-b', '+B'] }] };
  const second = { original: null, created: false, hunks: [{ oldStart: 3, oldLines: 3, newStart: 3, newLines: 3, lines: [' c', '-d', '+D', ' e'] }] };
  assert.equal(baselineOf([first, second], 'a\nB\nc\nD\ne\n'), 'a\nb\nc\nd\ne\n');
  // A whole copy kept by a later record is a better starting point than the file as it is now.
  assert.equal(baselineOf([first, { ...second, original: 'a\nB\nc\nd\ne\n' }], 'something else entirely\n'), 'a\nb\nc\nd\ne\n');
  // Changed since in a way the records do not explain: unknown, rather than a wrong answer.
  assert.equal(baselineOf([first, second], 'a\nX\nc\nD\ne\n'), undefined);
  // A file the first record created did not exist before.
  assert.equal(baselineOf([{ original: null, created: true, hunks: [] }], 'x\n'), null);
});

test('whole files can be shown for work on a branch too', async () => {
  const repo = ctx.makeRepo('full');
  write(repo, 'list.txt', numbered(12));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'list');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: `Sửa dòng 10\n[[write:list.txt|${inline(numbered(12, { 10: 'DÒNG MƯỜI' }))}]]` });
  await ctx.until(settled(mission.id, ['review']), 'the mission');

  const short = await ctx.api('GET', `/api/missions/${mission.id}/diff`);
  const full = await ctx.api('GET', `/api/missions/${mission.id}/diff?full=1`);
  assert.doesNotMatch(short.patch, /^ dòng 1$/m);
  assert.match(full.patch, /^ dòng 1$/m);
  assert.deepEqual([full.added, full.removed], [1, 1], 'the counts stay the same, only what is shown changes');
  const task = (await ctx.snapshot()).tasks.find((t) => t.missionId === mission.id);
  assert.match((await ctx.api('GET', `/api/tasks/${task.id}/diff?full=1`)).patch, /^ dòng 1$/m);
});
