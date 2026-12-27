// File ownership rules and the command line a run is started with.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

// The engine reads provider files from the Workboard home: point it at a throwaway one.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workboard-core-'));
fs.mkdirSync(path.join(root, 'claude'), { recursive: true });
fs.writeFileSync(
  path.join(root, 'claude', 'settings.json'),
  JSON.stringify({
    env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: 'sk-test-not-a-real-key' },
    enabledPlugins: { 'postman@claude-plugins-official': true },
  }),
);
process.env.WORKBOARD_HOME = path.join(root, 'home');
process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude');
after(() => fs.rmSync(root, { recursive: true, force: true }));

const { claimsOf, claimsOverlap, entriesOverlap, normClaim, pathInClaims } = await import('../src/claims.mjs');
const { CORE_TOOLS, RunProcess } = await import('../src/engine.mjs');
const { WORKER_SYSTEM, taskPrompt } = await import('../src/prompts.mjs');

const overlap = (a, b) => entriesOverlap(normClaim(a), normClaim(b));

test('two claims overlap when they can name the same file', () => {
  assert.equal(overlap('src/a.js', 'src/a.js'), true);
  assert.equal(overlap('src/a.js', 'src/b.js'), false);
  assert.equal(overlap('src', 'src/api/user.js'), true, 'a folder holds everything under it');
  assert.equal(overlap('src/api/', 'src/apiary.js'), false, 'a folder name is not a prefix of another name');
  assert.equal(overlap('.\\src\\A.js', 'src/a.js'), process.platform === 'win32', 'Windows paths are compared without case or slash style');
});

test('wildcards are matched, and err towards overlapping', () => {
  assert.equal(overlap('src/**/*.test.js', 'src/a.js'), false);
  assert.equal(overlap('src/**/*.test.js', 'src/x/a.test.js'), true);
  assert.equal(overlap('src/**', 'src/util'), true);
  assert.equal(overlap('**', 'README.md'), true);
  assert.equal(overlap('lib', 'src/**'), false);
  assert.equal(overlap('src/api/*.ts', 'src/api'), true, 'a folder may contain what the pattern matches');
  assert.equal(overlap('src/*.js', 'src/**/*.ts'), true, 'two patterns under one folder are treated as overlapping');
});

test('an editor that names no files claims everything; a reader claims nothing', () => {
  assert.deepEqual(claimsOf({ files: [] }), ['**']);
  assert.deepEqual(claimsOf({ files: ['a.js'], touched: ['b.js'] }), ['a.js', 'b.js'], 'files it touched along the way count too');
  assert.deepEqual(claimsOf({ files: ['a.js'] }, { readOnly: true }), []);
  assert.deepEqual(claimsOverlap(['a.js', 'docs'], ['docs/readme.md']), ['docs', 'docs/readme.md']);
  assert.equal(claimsOverlap(['a.js'], ['b.js']), null);
  assert.equal(pathInClaims('src/api/user.js', ['src/api']), true);
  assert.equal(pathInClaims('src/web/user.js', ['src/api']), false);
});

const argsOf = (spec) => new RunProcess({ provider: 'claude', model: 'sonnet', cwd: root, prompt: 'x', ...spec }).args();
const valueOf = (args, name) => args[args.indexOf(name) + 1];

test('a worker runs on the lean profile: six tools, no MCP servers, no skills, no plugins', () => {
  const args = argsOf({ system: WORKER_SYSTEM });
  assert.equal(valueOf(args, '--tools'), CORE_TOOLS);
  assert.equal(CORE_TOOLS, 'Read,Edit,Write,Bash,Grep,Glob');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.equal(valueOf(args, '--mcp-config'), '{"mcpServers":{}}');
  assert.ok(args.includes('--disable-slash-commands'));
  const settings = JSON.parse(fs.readFileSync(valueOf(args, '--settings'), 'utf8'));
  assert.deepEqual(settings.enabledPlugins, { 'postman@claude-plugins-official': false });
  assert.equal(settings.env.ANTHROPIC_BASE_URL, '', 'and it talks to Claude, not to whatever the user settings point at');
});

test('every worker starts with the same cached opening, whatever its role or folder', () => {
  const a = argsOf({ system: WORKER_SYSTEM, cwd: path.join(root, 'one') });
  const b = argsOf({ system: WORKER_SYSTEM, cwd: path.join(root, 'two'), effort: 'low' });
  for (const args of [a, b]) {
    assert.ok(args.includes('--exclude-dynamic-system-prompt-sections'), 'per-folder details stay out of the cached part');
    assert.equal(valueOf(args, '--permission-mode'), 'default', 'edits ask, so ownership can be checked');
    assert.equal(valueOf(args, '--permission-prompt-tool'), 'stdio');
    assert.equal(valueOf(args, '--append-system-prompt'), WORKER_SYSTEM);
  }
  // What differs per task is in the message, not in the system text.
  const mission = { title: 'M', goal: 'G', context: 'npm test' };
  const prompt = taskPrompt({ mission, task: { title: 'T', role: 'review', brief: 'B' }, others: [{ title: 'Other', files: ['x.js'] }] });
  assert.match(prompt, /read-only role/);
  assert.match(prompt, /Shared context from the lead\nnpm test/);
  assert.match(prompt, /Other members' tasks \(not yours\)\n- Other \(owns: x\.js\)/);
  assert.doesNotMatch(WORKER_SYSTEM, /read-only role/);
});

test('the leader carries three read tools; the full profile keeps everything', () => {
  assert.equal(valueOf(argsOf({ tools: 'Read,Grep,Glob', toolset: 'full' }), '--tools'), 'Read,Grep,Glob');
  const full = argsOf({ toolset: 'full' });
  assert.equal(full.includes('--tools'), false);
  assert.equal(full.includes('--strict-mcp-config'), false);
  assert.equal(JSON.parse(fs.readFileSync(valueOf(full, '--settings'), 'utf8')).enabledPlugins, undefined, 'the user’s plugins stay on');
  assert.equal(valueOf(argsOf({ tools: '' }), '--tools'), '', 'a run that only writes text carries no tool at all');
});
