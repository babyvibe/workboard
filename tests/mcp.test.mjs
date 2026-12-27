// The tools a Claude session uses to lead the team, driven over the real stdio protocol.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setup, startMcp } from './helpers.mjs';

let ctx;
let repo;
let mcp;

before(async () => {
  ctx = await setup();
  repo = ctx.makeRepo();
  mcp = startMcp(ctx.app.port);
});
after(async () => {
  mcp.child.kill();
  await ctx.cleanup();
});

test('handshake lists the tools and explains how to lead', async () => {
  const init = await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert.equal(init.result.serverInfo.name, 'workboard');
  assert.match(init.result.instructions, /start_mission/);
  assert.ok(init.result.instructions.length <= 4096, 'Claude Code cuts off what is longer, and the session never reads it');
  assert.match(init.result.instructions.slice(0, 2048), /only the user chooses which \(google_accounts, chatgpt_accounts: use, add\)/, 'older versions cut it off sooner');
  const { result } = await mcp.request('tools/list', {});
  assert.deepEqual(
    result.tools.map((t) => t.name),
    ['team', 'delegate', 'feedback', 'verify', 'start_mission', 'wait', 'task_result', 'mission_diff', 'add_tasks', 'task_action', 'mission_action', 'google_accounts', 'chatgpt_accounts'],
  );
});

test('team reports the routing policy and the seats', async () => {
  const team = await mcp.tool('team', { workspace_path: repo });
  assert.equal(team.routing_mode, 'auto');
  assert.equal(team.tiers.heavy.claude, 'claude-opus-5-6');
  assert.equal(team.tiers.heavy.claude_effort, 'high');
  assert.equal(team.leader.claude, 'claude-opus-5-6');
  assert.equal(team.tiers.light.deepseek, 'deepseek-flash');
  assert.equal(team.tiers.light.google, 'gemini-helium');
  assert.equal(team.routing_order, 'claude → google → chatgpt → deepseek');
  assert.equal(team.workspace.isolation, 'worktree');
  // the test harness turns Google off
  assert.equal(team.google.enabled, false);
});

test('google_accounts lists the accounts, refuses an unknown one, and hands sign-in to the board', async () => {
  const list = await mcp.tool('google_accounts', {});
  assert.equal(list.accounts.length, 1);
  assert.equal(list.accounts[0].id, 'machine');
  assert.equal(list.accounts[0].in_use, true);
  const refreshed = await mcp.tool('google_accounts', { action: 'refresh' });
  assert.equal(refreshed.accounts[0].email, 'may@example.com');
  assert.equal(refreshed.account_in_use, 'may@example.com');
  assert.ok(refreshed.accounts[0].quota.gemini_models['5h'].used_percent >= 0);
  await assert.rejects(() => mcp.tool('google_accounts', { action: 'use', account: 'ai-do@example.com' }), /No Google account/);
  await assert.rejects(() => mcp.tool('google_accounts', { action: 'remove' }), /account is required/);
});

test('chatgpt_accounts lists the account, reads its plan, and refuses an unknown one', async () => {
  const list = await mcp.tool('chatgpt_accounts', {});
  assert.equal(list.accounts.length, 1);
  assert.equal(list.accounts[0].id, 'machine');
  assert.equal(list.accounts[0].in_use, true);
  assert.equal(list.enabled, false, 'the test harness turns ChatGPT off');
  const refreshed = await mcp.tool('chatgpt_accounts', { action: 'refresh' });
  assert.equal(refreshed.accounts[0].signed_in, true);
  assert.equal(refreshed.accounts[0].plan, 'plus');
  assert.equal(refreshed.account_in_use, 'may@example.com');
  await assert.rejects(() => mcp.tool('chatgpt_accounts', { action: 'use', account: 'khong-co@example.com' }), /No ChatGPT account/);
  await assert.rejects(() => mcp.tool('chatgpt_accounts', { action: 'remove' }), /account is required/);
});

test('a session leads a mission from plan to merge', async () => {
  const started = await mcp.tool('start_mission', {
    workspace_path: repo,
    title: 'Thêm ghi chú',
    goal: 'Tạo tệp ghi chú và rà soát',
    tasks: [
      { key: 'write', title: 'Viết ghi chú', role: 'docs', tier: 'light', brief: 'Tạo tệp. [[write:NOTES.md|hello]]', files: ['NOTES.md'] },
      { key: 'check', title: 'Rà soát', role: 'review', tier: 'heavy', brief: 'Đọc lại. [[ask:Giữ tiếng Anh hay đổi sang tiếng Việt?]]', depends_on: ['write'] },
    ],
  });
  assert.match(started.mission.board, /#\/w\/ws_\w+\/m\/m_\w+$/);
  const id = started.mission.id;

  let view;
  for (let i = 0; i < 30; i += 1) {
    view = await mcp.tool('wait', { mission_id: id, timeout_sec: 5 });
    if (view.mission.status === 'attention') break;
  }
  assert.equal(view.mission.status, 'attention');
  const check = view.tasks.find((t) => t.key === 'check');
  assert.equal(check.status, 'blocked');
  assert.equal(check.needs.text, 'Giữ tiếng Anh hay đổi sang tiếng Việt?');
  assert.match(view.next, /task_action/);

  await mcp.tool('task_action', { task_id: 'check', action: 'message', text: 'Giữ tiếng Anh.' });
  for (let i = 0; i < 30; i += 1) {
    view = await mcp.tool('wait', { mission_id: id, timeout_sec: 5 });
    if (view.mission.status === 'review') break;
  }
  assert.equal(view.mission.status, 'review');
  assert.equal(view.mission.done, '2/2');

  const result = await mcp.tool('task_result', { task_id: 'write', include_diff: true });
  assert.equal(result.model, 'claude:claude-haiku-5-5');
  assert.deepEqual(result.changed_files, ['NOTES.md']);
  assert.match(result.diff.patch, /\+hello/);

  const diff = await mcp.tool('mission_diff', { mission_id: id });
  assert.deepEqual(diff.files.map((f) => f.path), ['NOTES.md']);

  const added = await mcp.tool('add_tasks', { mission_id: id, tasks: [{ key: 'polish', title: 'Chỉnh câu chữ', role: 'docs', tier: 'light', brief: 'Sửa. [[write:NOTES.md|hello again]]', depends_on: ['check'] }] });
  assert.equal(added.added[0].key, 'polish');
  await mcp.tool('mission_action', { mission_id: id, action: 'resume' });
  for (let i = 0; i < 30; i += 1) {
    view = await mcp.tool('wait', { mission_id: id, timeout_sec: 5 });
    if (view.mission.status === 'review') break;
  }
  assert.equal(view.mission.done, '3/3');

  const merged = await mcp.tool('mission_action', { mission_id: id, action: 'merge' });
  assert.equal(merged.mission.status, 'done');
});

test('a bad call comes back as a tool error, not a crash', async () => {
  await assert.rejects(() => mcp.tool('wait', { mission_id: 'm_missing' }), /Không tìm thấy nhiệm vụ/);
  await assert.rejects(() => mcp.tool('start_mission', { workspace_path: repo, title: 'x', goal: 'y', tasks: [] }), /non-empty/);
});
