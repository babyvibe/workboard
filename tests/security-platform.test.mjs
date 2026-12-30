import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workboard-sec-plat-'));
const wbHome = path.join(tmpRoot, 'home');
const codexHome = path.join(tmpRoot, 'codex');
const claudeDir = path.join(tmpRoot, 'claude');
fs.mkdirSync(wbHome, { recursive: true });
fs.mkdirSync(codexHome, { recursive: true });
fs.mkdirSync(claudeDir, { recursive: true });
process.env.WORKBOARD_HOME = wbHome;
process.env.CODEX_HOME = codexHome;
process.env.CLAUDE_CONFIG_DIR = claudeDir;
process.env.WORKBOARD_CODEX_BIN = JSON.stringify(['node', path.join(HERE, 'fake-codex.mjs')]);

const { cleanEnv } = await import('../src/cli.mjs');
const { linkShared, repoInfo } = await import('../src/git.mjs');
const keychain = await import('../src/keychain.mjs');
const providers = await import('../src/providers.mjs');
const chatgpt = await import('../src/chatgpt.mjs');
const { CodexRun } = await import('../src/codexEngine.mjs');
const { paths } = await import('../src/paths.mjs');
const store = await import('../src/store.mjs');

test.after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

// ------------------------------------------------------------------ A1
test('A1: cleanEnv drops secrets and preserves OS + Workboard vars', () => {
  const saved = { ...process.env };
  try {
    process.env.ANTHROPIC_API_KEY = 'ant-secret';
    process.env.CLAUDE_CODE_USE_BEDROCK = '1';
    process.env.CLAUDECODE = '1';
    process.env.AWS_SECRET_ACCESS_KEY = 'aws-secret';
    process.env.GITHUB_TOKEN = 'ghp_xxx';
    process.env.GH_TOKEN = 'ghp_yyy';
    process.env.NPM_TOKEN = 'npm_xxx';
    process.env.DATABASE_URL = 'postgres://user:pass@localhost/db';
    process.env.REDIS_URL = 'redis://localhost';
    process.env.OPENAI_API_KEY = 'sk-openai';
    process.env.DEEPSEEK_API_KEY = 'sk-deepseek';
    process.env.GEMINI_API_KEY = 'gm-secret';
    process.env.CUSTOM_MY_SECRET = 'shh';
    process.env.APP_PASSWORD = 'pw';
    process.env.SERVICE_PRIVATE_KEY = 'pem';
    process.env.WORKBOARD_TEST_KEEP = 'keep-wb';
    process.env.FAKE_CODEX_TEST_KEEP = 'keep-fake';

    const env = cleanEnv({ EXTRA_VAR: 'from-extra', ANTHROPIC_AUTH_TOKEN: 'explicit' });

    for (const key of [
      'ANTHROPIC_API_KEY',
      'CLAUDE_CODE_USE_BEDROCK',
      'CLAUDECODE',
      'AWS_SECRET_ACCESS_KEY',
      'GITHUB_TOKEN',
      'GH_TOKEN',
      'NPM_TOKEN',
      'DATABASE_URL',
      'REDIS_URL',
      'OPENAI_API_KEY',
      'DEEPSEEK_API_KEY',
      'GEMINI_API_KEY',
      'CUSTOM_MY_SECRET',
      'APP_PASSWORD',
      'SERVICE_PRIVATE_KEY',
    ]) {
      assert.equal(env[key], undefined, `${key} should be stripped`);
    }

    assert.equal(env.WORKBOARD_WORKER, '1');
    assert.equal(env.WORKBOARD_TEST_KEEP, 'keep-wb');
    assert.equal(env.FAKE_CODEX_TEST_KEEP, 'keep-fake');
    assert.equal(env.CLAUDE_CONFIG_DIR, claudeDir);
    assert.equal(env.CODEX_HOME, codexHome);
    assert.equal(env.EXTRA_VAR, 'from-extra');
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, 'explicit');
    assert.ok(env.PATH || env.Path, 'PATH should be preserved');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

// ------------------------------------------------------------------ A2
test('A2: linkShared handles copy, example, none and repoInfo includes sha', async () => {
  const repo = path.join(tmpRoot, 'git-repo');
  fs.mkdirSync(repo, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@localhost');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env\n.env.local\n');
  fs.writeFileSync(path.join(repo, 'README.md'), 'hi\n');
  fs.writeFileSync(path.join(repo, '.env.example'), 'PORT=3000\n');
  git('add', '-A');
  git('commit', '-qm', 'init');

  fs.writeFileSync(path.join(repo, '.env'), 'SECRET=real\n');
  fs.writeFileSync(path.join(repo, '.env.local'), 'LOCAL=secret\n');

  const info = await repoInfo(repo);
  assert.equal(info.isGit, true);
  assert.match(info.sha, /^[0-9a-f]{40}$/);
  assert.equal(info.head, info.sha.slice(0, 8));

  const tCopy = path.join(tmpRoot, 'wt-copy');
  fs.mkdirSync(tCopy, { recursive: true });
  const copied = await linkShared(repo, tCopy, ['.env'], { envMode: 'copy' });
  assert.deepEqual(copied, ['.env']);
  assert.equal(fs.readFileSync(path.join(tCopy, '.env'), 'utf8'), 'SECRET=real\n');

  const tExample = path.join(tmpRoot, 'wt-example');
  fs.mkdirSync(tExample, { recursive: true });
  const ex = await linkShared(repo, tExample, ['.env'], { envMode: 'example' });
  assert.deepEqual(ex, ['.env']);
  assert.equal(fs.readFileSync(path.join(tExample, '.env'), 'utf8'), 'PORT=3000\n');

  const tNone = path.join(tmpRoot, 'wt-none');
  fs.mkdirSync(tNone, { recursive: true });
  const none = await linkShared(repo, tNone, ['.env'], { envMode: 'none' });
  assert.deepEqual(none, []);
  assert.equal(fs.existsSync(path.join(tNone, '.env')), false);

  // Fallback when no template exists in repo subdir
  const sub = path.join(repo, 'sub');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, '.env'), 'SUB=secret\n');
  const tSub = path.join(tmpRoot, 'wt-sub-example');
  fs.mkdirSync(tSub, { recursive: true });
  const subEx = await linkShared(repo, tSub, ['sub/.env'], { envMode: 'example' });
  assert.deepEqual(subEx, []);
  assert.equal(fs.existsSync(path.join(tSub, 'sub/.env')), false);
});

// ------------------------------------------------------------------ A3
test('A3: keychain stores secrets, migrates legacy secrets.json, and settings files omit ANTHROPIC_AUTH_TOKEN', () => {
  const secretValue = 'sk-deepseek-super-secret-1234';
  // Write legacy plaintext secret directly into secrets.json
  fs.writeFileSync(paths.secrets, JSON.stringify({ deepseekKey: secretValue }));

  // Calling deepseekKey() triggers migration into keychain and removes plaintext
  assert.equal(keychain.keychainBackend(), 'test-file');
  const read = providers.deepseekKey();
  assert.equal(read.key, secretValue);
  assert.equal(read.source, 'stored');

  const after = JSON.parse(fs.readFileSync(paths.secrets, 'utf8'));
  assert.equal(after.deepseekKey, undefined, 'plaintext deepseekKey must be removed from secrets.json');

  // refreshSettingsFiles must NOT write ANTHROPIC_AUTH_TOKEN into deepseek*.settings.json
  providers.refreshSettingsFiles();
  for (const name of ['deepseek.settings.json', 'deepseek.lean.settings.json']) {
    const file = path.join(paths.providers, name);
    assert.ok(fs.existsSync(file), `${name} should exist`);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!text.includes(secretValue), `${name} must not contain secret`);
    const parsed = JSON.parse(text);
    assert.equal(parsed.env.ANTHROPIC_AUTH_TOKEN, undefined, `${name} must not blank ANTHROPIC_AUTH_TOKEN`);
    assert.ok(parsed.env.ANTHROPIC_BASE_URL, `${name} should keep ANTHROPIC_BASE_URL`);
  }

  // providerEnv supplies the key in memory
  assert.deepEqual(providers.providerEnv('deepseek'), { ANTHROPIC_AUTH_TOKEN: secretValue });
  assert.deepEqual(providers.providerEnv('claude'), {});

  // Delete secret clears it
  providers.setDeepseekKey('');
  assert.equal(keychain.getSecret('deepseekKey'), null);
  assert.equal(providers.deepseekKey().key, null);
});

// ------------------------------------------------------------------ D1
test('D1: approvedLedger computes approvedTasks, firstPassRate and tokensPerApproved', () => {
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 30 * 86_400_000).toISOString();

  store.insert('missions', { id: 'm-ok', title: 'OK Mission', status: 'done' });
  store.insert('missions', { id: 'm-disc', title: 'Discarded', status: 'discarded' });

  // First-pass claude task
  store.insert('tasks', { id: 't1', missionId: 'm-ok', status: 'done', reviewRounds: 0, reviews: [], completedAt: now });
  store.insert('runs', { id: 'r1', kind: 'task', taskId: 't1', provider: 'claude', model: 'sonnet', status: 'done', startedAt: now, durationMs: 2000, usage: { in: 1000, out: 500, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.05 });

  // Second task reworked once (reviewRounds: 1), should not count as first-pass
  store.insert('tasks', { id: 't2', missionId: 'm-ok', status: 'done', reviewRounds: 1, reviews: [{ verdict: 'fix' }], completedAt: now });
  store.insert('runs', { id: 'r2a', kind: 'task', taskId: 't2', provider: 'claude', model: 'sonnet', status: 'done', startedAt: now, durationMs: 1000, usage: { in: 1000, out: 200, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.02 });
  store.insert('runs', { id: 'r2b', kind: 'task', taskId: 't2', provider: 'claude', model: 'sonnet', status: 'done', startedAt: now, durationMs: 3000, usage: { in: 2000, out: 300, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.03 });

  // Discarded mission task (must be excluded)
  store.insert('tasks', { id: 't3', missionId: 'm-disc', status: 'done', reviewRounds: 0, completedAt: now });
  store.insert('runs', { id: 'r3', kind: 'task', taskId: 't3', provider: 'claude', model: 'sonnet', status: 'done', startedAt: now, durationMs: 1000, usage: { in: 500, out: 100 }, costUsd: 0.01 });

  // Old task outside 14-day window (must be excluded)
  store.insert('tasks', { id: 't4', missionId: 'm-ok', status: 'done', reviewRounds: 0, completedAt: old });
  store.insert('runs', { id: 'r4', kind: 'task', taskId: 't4', provider: 'google', model: 'gemini', status: 'done', startedAt: old, durationMs: 1000, usage: { in: 500, out: 100 }, costUsd: 0.01 });

  const ledger = providers.approvedLedger({ days: 14 });
  assert.equal(ledger.windowDays, 14);
  assert.equal(ledger.byProvider.claude.approvedTasks, 2);
  assert.equal(ledger.byProvider.claude.firstPassTasks, 1);
  assert.equal(ledger.byProvider.claude.firstPassRate, 0.5);
  assert.equal(ledger.byProvider.claude.tokens, 5000);
  assert.equal(ledger.byProvider.claude.tokensPerApproved, 2500);
  assert.equal(ledger.byProvider.claude.avgMs, 3000);
  assert.equal(ledger.byProvider.google.approvedTasks, 0);

  const modelRow = ledger.models.find((m) => m.provider === 'claude' && m.model === 'sonnet');
  assert.ok(modelRow);
  assert.equal(modelRow.approvedTasks, 2);

  const pub = providers.publicProviders();
  assert.ok(pub.approved);
  assert.equal(pub.approved.byProvider.claude.approvedTasks, 2);
});

// ------------------------------------------------------------------ D2
test('D2: Codex lean CODEX_HOME strips MCP/plugins/skills and works with fake-codex', async () => {
  fs.writeFileSync(path.join(codexHome, 'auth.json'), JSON.stringify({ email: 'lean@example.com', planType: 'plus' }));
  fs.writeFileSync(
    path.join(codexHome, 'config.toml'),
    [
      'model = "gpt-6.1-sol"',
      '',
      '[mcp_servers.demo]',
      'command = "node"',
      '',
      '[plugins.extra]',
      'enabled = true',
      '',
      '[sandbox]',
      'mode = "read-only"',
      '',
    ].join('\n'),
  );
  fs.mkdirSync(path.join(codexHome, 'skills'), { recursive: true });
  fs.mkdirSync(path.join(codexHome, 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(codexHome, 'AGENTS.md'), '# Agents\n');

  const stripped = chatgpt.stripLeanToml(fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8'));
  assert.ok(stripped.includes('model = "gpt-6.1-sol"'));
  assert.ok(stripped.includes('[sandbox]'));
  assert.ok(!stripped.includes('mcp_servers'));
  assert.ok(!stripped.includes('[plugins'));

  const acct = chatgpt.runAs(chatgpt.MACHINE, { lean: true });
  assert.ok(acct.leanHome.includes('codex-lean'));
  assert.ok(!acct.leanHome.startsWith(path.join(wbHome, 'chatgpt') + path.sep), 'machine lean home must not be under HOME/chatgpt');
  assert.ok(fs.existsSync(path.join(acct.leanHome, 'auth.json')));
  assert.ok(fs.existsSync(path.join(acct.leanHome, 'config.toml')));
  assert.ok(fs.existsSync(path.join(acct.leanHome, 'sessions')));
  assert.equal(fs.existsSync(path.join(acct.leanHome, 'skills')), false);
  assert.equal(fs.existsSync(path.join(acct.leanHome, 'AGENTS.md')), false);

  const leanToml = fs.readFileSync(path.join(acct.leanHome, 'config.toml'), 'utf8');
  assert.ok(!leanToml.includes('mcp_servers'));
  assert.ok(!leanToml.includes('plugins'));

  // Run CodexRun in lean mode against fake-codex.mjs
  const outcome = await new Promise((resolve) => {
    const proc = new CodexRun({
      provider: 'chatgpt',
      model: 'gpt-6.1-sol',
      cwd: tmpRoot,
      prompt: 'Reply OK',
      toolset: 'lean',
      account: chatgpt.MACHINE,
      decide: () => 'deny',
    });
    proc.on('exit', resolve);
    proc.start();
  });
  assert.equal(outcome.status, 'done');
});

// ------------------------------------------------------------------ B5
test('B5: cross-platform symlinks, SIGBREAK guard, and CI workflow', () => {
  for (const rel of ['src/chatgpt.mjs', 'src/claudeAccounts.mjs', 'src/agy.mjs']) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(src.includes("process.platform === 'win32' ? 'junction' : 'dir'"), `${rel} must use cross-platform symlink type`);
    assert.ok(!src.includes("symlinkSync(from, to, 'junction')"), `${rel} must not hardcode junction`);
  }
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.ok(serverSrc.includes("process.platform === 'win32'"), 'server.mjs must guard SIGBREAK by platform');

  const ciFile = path.join(ROOT, '.github', 'workflows', 'ci.yml');
  assert.ok(fs.existsSync(ciFile), 'ci.yml must exist');
  const ci = fs.readFileSync(ciFile, 'utf8');
  for (const osName of ['ubuntu-latest', 'macos-latest', 'windows-latest']) {
    assert.ok(ci.includes(osName), `ci.yml must include ${osName}`);
  }
  assert.ok(ci.includes('22'), 'ci.yml must use Node 22');
  assert.ok(ci.includes('npm test'), 'ci.yml must run npm test');
});
