// How many agents work at the same time is the user's own number, not one from a short list.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setup } from './helpers.mjs';

let ctx;
before(async () => {
  ctx = await setup();
});
after(() => ctx.cleanup());

const choose = async (n) => (await ctx.api('PATCH', '/api/settings', { run: { maxConcurrent: n } })).run.maxConcurrent;

test('any number is kept, within what a machine can be asked for', async () => {
  assert.deepEqual([await choose(9), await choose(24), await choose(0), await choose(5000)], [9, 24, 1, 50]);
  const machine = await ctx.api('GET', '/api/machine');
  assert.equal(machine.most, 50);
  assert.ok(machine.cores >= 1 && machine.memory > machine.free && machine.free > 0, 'what the machine has is there to choose by');
});

test('that many agents work at the same time, and a higher number takes in the rest at once', async () => {
  await choose(10);
  const workspace = await ctx.api('POST', '/api/workspaces', { path: ctx.makeRepo('many') });
  const mission = await ctx.api('POST', '/api/missions', {
    workspaceId: workspace.id,
    mode: 'manual',
    goal: 'Mười hai câu hỏi',
    tasks: Array.from({ length: 12 }, (_, i) => ({ key: `q${i}`, title: `Câu ${i}`, role: 'scout', tier: 'light', brief: '[[slow:60000]]' })),
  });
  const at = (snap) => ({
    live: snap.runs.filter((r) => r.missionId === mission.id && r.status === 'running').length,
    waits: snap.tasks.filter((t) => t.missionId === mission.id && t.status === 'todo').map((t) => t.wait),
  });
  const full = at(await ctx.until((snap) => (at(snap).live >= 10 ? snap : null), 'ten agents at work'));
  assert.deepEqual(full, { live: 10, waits: ['Chờ lượt: đang chạy 10/10', 'Chờ lượt: đang chạy 10/10'] });
  await choose(12);
  await ctx.until((snap) => at(snap).live === 12, 'the last two');
  await ctx.api('POST', `/api/missions/${mission.id}/stop`);
});
