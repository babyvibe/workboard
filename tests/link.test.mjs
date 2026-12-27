// The "workboard" tools inside Claude Code when a machine holds two copies of Workboard: each knows
// whether they are its own, and neither takes the other's away unasked.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { setup } from './helpers.mjs';

let w;
const file = () => path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json');
const entry = () => JSON.parse(fs.readFileSync(file(), 'utf8')).mcpServers?.workboard;
const link = async () => (await w.snapshot()).server.claudeLink;
const other = { type: 'stdio', command: 'node', args: [path.join('D:', 'khac', 'workboard', 'mcp', 'server.mjs')], env: {} };
const put = (servers) => fs.writeFileSync(file(), JSON.stringify({ projects: { '/a': {} }, mcpServers: servers }));

before(async () => {
  w = await setup();
});
after(() => w.cleanup());
beforeEach(() => {
  delete process.env.FAKE_MCP_FAIL;
  put({});
});

test('installing leads the tools to this copy and to its own data folder', async () => {
  assert.equal((await link()).installed, false);
  assert.equal((await link()).other, '');
  const now = await w.api('POST', '/api/claude-link', { op: 'install' });
  assert.equal(now.installed, true);
  assert.match(entry().args[0], /mcp[\\/]server\.mjs$/);
  assert.equal(entry().env.WORKBOARD_HOME, process.env.WORKBOARD_HOME, 'the tools have to find the board that installed them');
  assert.ok(now.command.includes(process.env.WORKBOARD_HOME));
  assert.equal((await w.api('POST', '/api/claude-link', { op: 'remove' })).installed, false);
  assert.equal(entry(), undefined);
});

test('the tools of another copy are named as such, and not removed from here', async () => {
  put({ workboard: other });
  const now = await link();
  assert.equal(now.installed, false);
  assert.equal(now.other, path.join('D:', 'khac', 'workboard'));
  await assert.rejects(w.api('POST', '/api/claude-link', { op: 'remove' }), (error) => error.status === 409);
  assert.deepEqual(entry(), other);
});

test('the same copy with another data folder is another board', async () => {
  await w.api('POST', '/api/claude-link', { op: 'install' });
  const mine = entry();
  put({ workboard: { ...mine, env: { WORKBOARD_HOME: path.join(w.root, 'khac') } } });
  const now = await link();
  assert.equal(now.installed, false);
  assert.equal(now.other, path.join(w.root, 'khac'));
});

test('taking over replaces the entry; when that fails the other copy keeps it', async () => {
  put({ workboard: other });
  process.env.FAKE_MCP_FAIL = path.basename(process.execPath);
  put({ workboard: { ...other, command: 'khac' } });
  await assert.rejects(w.api('POST', '/api/claude-link', { op: 'install' }), /Could not write/);
  assert.equal(entry().command, 'khac', 'what was there is put back');
  assert.deepEqual(entry().args, other.args);
  delete process.env.FAKE_MCP_FAIL;
  const now = await w.api('POST', '/api/claude-link', { op: 'install' });
  assert.equal(now.installed, true);
  assert.equal(now.other, '');
  assert.notDeepEqual(entry().args, other.args);
});
