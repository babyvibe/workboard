// A folder without git: the team still works on branches, in parallel, in a repository of
// Workboard's own kept outside the folder, and the result is handed back into the folder.
// And a mission that works in the folder itself still runs tasks on different files together.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { plan, setup } from './helpers.mjs';

let ctx;
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const write = (dir, file, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
};
const missionOf = (snap, id) => snap.missions.find((m) => m.id === id);
const taskOf = (snap, id, key) => snap.tasks.find((t) => t.missionId === id && t.key === key);
const runningCount = (snap, id) => snap.tasks.filter((t) => t.missionId === id && t.status === 'running').length;

before(async () => {
  ctx = await setup({ handover: 'direct' });
});
after(async () => {
  await ctx.cleanup();
});

test('in a folder without git, tasks on different files run side by side on branches, then land in the folder', async () => {
  const dir = path.join(ctx.root, 'plain');
  write(dir, 'app.txt', 'một\n');
  write(dir, '.gitignore', 'node_modules/\nartifacts/\n');
  write(dir, 'node_modules/dep/index.js', 'module.exports = 1;\n');
  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  const workspace = await ctx.api('POST', '/api/workspaces', { path: dir });
  assert.equal(workspace.settings.isolation, 'worktree', 'a folder without git works on branches too');

  // The first line becomes the title, so the plan for the fake leader goes on the next one.
  const tasks = [
    { key: 'a', title: 'Việc A', role: 'build', tier: 'light', brief: 'Làm A [[slow:1500]] [[write:a.txt|A]]', files: ['a.txt'], dependsOn: [] },
    { key: 'b', title: 'Việc B', role: 'build', tier: 'light', brief: 'Làm B [[slow:1500]] [[write:b.txt|B]] [[rawwrite:artifacts/goi.zip|zip]]', files: ['b.txt'], dependsOn: [] },
  ];
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'plan', goal: `Hai việc\n${plan(tasks)}` });
  await ctx.until((snap) => runningCount(snap, mission.id) === 2, 'both tasks at work at the same time');
  write(dir, 'mine.txt', 'của tôi\n');
  const done = await ctx.until((snap) => (missionOf(snap, mission.id)?.status === 'done' ? missionOf(snap, mission.id) : null), 'the hand-over', 30_000);

  assert.equal(read(dir, 'a.txt'), 'A');
  assert.equal(read(dir, 'b.txt'), 'B');
  assert.equal(read(dir, 'app.txt'), 'một\n');
  assert.equal(read(dir, 'mine.txt'), 'của tôi\n', 'what the user wrote meanwhile stays');
  assert.equal(read(dir, 'artifacts/goi.zip'), 'zip', 'a packaged build in an ignored output folder lands in the folder');
  assert.equal(fs.existsSync(path.join(dir, '.git')), false, 'the folder gets no .git');
  assert.ok(done.worktree.repo && !done.worktree.repo.toLowerCase().startsWith(dir.toLowerCase()), 'the repository lives outside the folder');
  assert.equal(fs.existsSync(done.worktree.path), false, "the team's folders are gone");
  const diff = await ctx.api('GET', `/api/missions/${mission.id}/diff`);
  assert.deepEqual(diff.files.map((f) => f.path).sort(), ['a.txt', 'b.txt']);
  await assert.rejects(ctx.api('POST', `/api/missions/${mission.id}/commit`), /không dùng git/);

  // A change asked for later reopens the mission and hands over again.
  const taskA = taskOf(await ctx.snapshot(), mission.id, 'a');
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Đổi A [[write:a.txt|A2]]', target: taskA.id });
  await ctx.until((snap) => missionOf(snap, mission.id)?.worktree?.delivered?.count === 2 && missionOf(snap, mission.id).status === 'done', 'the second hand-over', 30_000);
  assert.equal(read(dir, 'a.txt'), 'A2');
  assert.equal(read(dir, 'b.txt'), 'B');

  // Taking what it gave back out works without git too: both hand-overs go, and the folder is as it was before the mission.
  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
  assert.equal(fs.existsSync(path.join(dir, 'a.txt')), false, 'both versions of a.txt are out');
  assert.equal(fs.existsSync(path.join(dir, 'b.txt')), false, 'what the first hand-over brought is out too');
  assert.equal(read(dir, 'app.txt'), 'một\n');
  assert.equal(read(dir, 'mine.txt'), 'của tôi\n', 'what the user wrote stays');
});

test('a mission that works in the folder itself still runs tasks on different files side by side', async () => {
  await ctx.api('PATCH', '/api/settings', { run: { maxConcurrent: 3 } });
  const dir = path.join(ctx.root, 'inplace');
  write(dir, 'x.txt', 'x\n');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: dir });
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { isolation: 'inplace' } });

  const tasks = [
    { key: 'a', title: 'Việc A', role: 'build', tier: 'light', brief: 'A [[slow:1500]] [[write:a.txt|A]]', files: ['a.txt'], dependsOn: [] },
    { key: 'b', title: 'Việc B', role: 'build', tier: 'light', brief: 'B [[slow:500]] [[write:a.txt|từ B]] [[write:b.txt|B]]', files: ['b.txt'], dependsOn: [] },
    { key: 'c', title: 'Việc C', role: 'build', tier: 'light', brief: 'C [[write:c.txt|C]]', files: [], dependsOn: [] },
  ];
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'plan', goal: `Ba việc\n${plan(tasks)}` });
  await ctx.until((snap) => runningCount(snap, mission.id) === 2, 'the two tasks with files of their own at work together');
  const c = taskOf(await ctx.snapshot(), mission.id, 'c');
  assert.equal(c.status, 'todo');
  // The plan already puts it after the others; failing that, the folder would hold it back.
  assert.ok((c.deps || []).length || /chưa khai báo tệp/.test(c.wait || ''), 'a task that named no files runs on its own');

  await ctx.until((snap) => missionOf(snap, mission.id)?.status === 'done', 'the mission', 30_000);
  assert.equal(read(dir, 'a.txt'), 'A', 'an edit to a file another running task holds is refused');
  assert.match(taskOf(await ctx.snapshot(), mission.id, 'b').result, /Không được ghi a\.txt/);
  assert.equal(read(dir, 'b.txt'), 'B');
  assert.equal(read(dir, 'c.txt'), 'C');
});
