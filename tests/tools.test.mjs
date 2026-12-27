// The tool profile per task: chosen by the leader on "auto", forced by the user when asked.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { plan, setup } from './helpers.mjs';

let ctx;
const settled = (id) => (snap) => {
  const mission = snap.missions.find((m) => m.id === id);
  return mission && ['done', 'review'].includes(mission.status) ? mission : null;
};
/** The profile the last run of a task had. */
const toolsetOf = (snap, missionId, key) => {
  const task = snap.tasks.find((t) => t.missionId === missionId && t.key === key);
  return snap.runs.filter((r) => r.taskId === task.id).at(-1)?.toolset;
};

before(async () => {
  ctx = await setup();
  // A skill installed on this (test) machine: only the full profile would load it.
  const skill = path.join(process.env.CLAUDE_CONFIG_DIR, 'skills', 'bao-cao-tuan');
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: bao-cao-tuan\ndescription: Viết báo cáo tuần từ git log\n---\n# Báo cáo tuần\n');
});
after(async () => {
  await ctx.cleanup();
});

test('on auto, the leader gives the full profile only to the task that needs it', async () => {
  assert.equal((await ctx.snapshot()).settings.run.toolset, 'auto');
  const repo = ctx.makeRepo('auto');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  const tasks = [
    { key: 'code', title: 'Sửa mã', role: 'build', tier: 'light', brief: 'Sửa [[write:a.txt|a]]', files: ['a.txt'], dependsOn: [] },
    { key: 'report', title: 'Báo cáo', role: 'docs', tier: 'light', brief: 'Dùng skill bao-cao-tuan [[write:r.md|r]]', files: ['r.md'], dependsOn: [], tools: 'full' },
  ];
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, goal: `Hai việc\n${plan(tasks)}` });
  await ctx.until(settled(mission.id), 'the mission');
  const snap = await ctx.snapshot();
  assert.equal(toolsetOf(snap, mission.id, 'code'), 'lean');
  assert.equal(toolsetOf(snap, mission.id, 'report'), 'full');
  assert.ok(snap.runs.filter((r) => r.missionId === mission.id && r.kind === 'plan').every((r) => r.toolset === 'lean'), "the leader's own run only reads, so it is lean");
});

test('a request no leader planned gets the full profile only when it names a tool of this machine', async () => {
  const repo = ctx.makeRepo('single');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  const plain = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: 'Sửa lỗi chính tả\n[[write:a.txt|a]]' });
  const named = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: 'Dùng bao-cao-tuan viết báo cáo\n[[write:r.md|r]]' });
  await ctx.until(settled(plain.id), 'the plain request');
  await ctx.until(settled(named.id), 'the request naming a skill');
  const snap = await ctx.snapshot();
  assert.equal(toolsetOf(snap, plain.id, 'viec'), 'lean');
  assert.equal(toolsetOf(snap, named.id, 'viec'), 'full');
  assert.equal(snap.tasks.find((t) => t.missionId === named.id).toolset, 'full', 'the choice is kept with the task, for the board and for its later runs');
});

test('the user can force a profile, for every task or for one request', async () => {
  const repo = ctx.makeRepo('forced');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  await ctx.api('PATCH', '/api/settings', { run: { toolset: 'lean' } });
  try {
    const named = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: 'Dùng bao-cao-tuan\n[[write:r.md|r]]' });
    await ctx.until(settled(named.id), 'the request under forced lean');
    assert.equal(toolsetOf(await ctx.snapshot(), named.id, 'viec'), 'lean', 'a forced lean wins over what the request names');
    const picked = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: 'Sửa\n[[write:b.txt|b]]', toolset: 'full' });
    await ctx.until(settled(picked.id), 'the request with its own pick');
    assert.equal(toolsetOf(await ctx.snapshot(), picked.id, 'viec'), 'full', 'what the user picked for the request wins');
  } finally {
    await ctx.api('PATCH', '/api/settings', { run: { toolset: 'auto' } });
  }
});

test('the list of extra tools is read from this machine, without Workboard itself', async () => {
  const { inventoryText, namesFullTool, toolInventory } = await import('../src/toolInventory.mjs');
  const repo = ctx.makeRepo('inventory');
  fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { 'kho-du-lieu': { command: 'x' }, workboard: { command: 'y' } } }));
  const inv = toolInventory(repo);
  assert.ok(inv.servers.includes('kho-du-lieu'));
  assert.ok(!inv.servers.includes('workboard'), "Workboard's own tools are never offered to its agents");
  assert.match(inventoryText(inv), /bao-cao-tuan \(Viết báo cáo tuần/);
  assert.equal(namesFullTool('Hãy dùng bao-cao-tuan cho tuần này', inv), 'bao-cao-tuan');
  assert.equal(namesFullTool('Sửa hàm baocaotuan trong mã', inv), null);
});
