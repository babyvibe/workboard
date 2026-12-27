// What Workboard reads from the machine: saved settings from an earlier version,
// the projects Claude Code knows, and the Claude Code engines that are installed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workboard-machine-'));
const home = path.join(root, 'home');
const claudeDir = path.join(root, 'claude');
const saved = { ...process.env };

before(() => {
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(claudeDir, 'projects'), { recursive: true });
  fs.writeFileSync(
    path.join(home, 'settings.json'),
    JSON.stringify({
      version: 2,
      team: {
        leader: { claude: 'opus', deepseek: 'deepseek-v4-pro', effort: 'max' },
        tiers: { light: { claude: 'haiku', deepseek: 'deepseek-flash', effort: 'low' } },
      },
      models: {
        claude: [
          { id: 'opus', label: 'Opus' },
          { id: 'sonnet', label: 'Sonnet' },
          { id: 'haiku', label: 'Haiku' },
          { id: 'claude-opus-4-8', label: 'Opus 4.8' },
        ],
      },
      run: { maxConcurrent: 3 },
    }),
  );
  process.env.WORKBOARD_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = claudeDir;
  delete process.env.WORKBOARD_CLAUDE_BIN;
});
after(() => {
  for (const key of ['WORKBOARD_HOME', 'CLAUDE_CONFIG_DIR', 'LOCALAPPDATA', 'APPDATA', 'WORKBOARD_CLAUDE_BIN']) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('settings saved by an earlier version move to full model ids and an effort per provider', async () => {
  const { getSettings } = await import('../src/settings.mjs');
  const s = getSettings();
  assert.equal(s.version, 7);
  assert.equal(s.run.toolset, 'auto', 'the tool profile is chosen per task unless the user chose otherwise');
  assert.equal(s.run.handover, 'direct', 'finished work goes into the project folder unless the user chose otherwise');
  // A seat saved before Google joined keeps what the user chose and takes Google's defaults.
  assert.deepEqual(s.team.leader, {
    claude: 'claude-opus-5-6',
    claudeEffort: 'max',
    google: 'gemini-4-neon',
    googleEffort: 'high',
    chatgpt: 'gpt-6.3-astra',
    chatgptEffort: 'high',
    deepseek: 'deepseek-v4-pro',
    deepseekEffort: 'max',
  });
  assert.deepEqual(s.team.tiers.light, {
    claude: 'claude-haiku-5-5',
    claudeEffort: 'low',
    google: 'gemini-helium',
    googleEffort: 'low',
    chatgpt: 'gpt-6.1-sol',
    chatgptEffort: 'low',
    deepseek: 'deepseek-flash',
    deepseekEffort: 'low',
  });
  assert.deepEqual(s.routing.order, ['claude', 'google', 'chatgpt', 'deepseek']);
  assert.equal(s.providers.google.enabled, true);
  assert.equal(s.team.tiers.medium.claude, 'claude-sonnet-5-6', 'seats that were never saved take the new defaults');
  assert.deepEqual(
    s.models.claude.map((m) => m.id),
    ['claude-opus-5-6', 'claude-fable-5-2', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-opus-4-8'],
    'aliases are replaced by the models they stood for, a model the user added is kept',
  );
  assert.equal(s.run.maxConcurrent, 3, 'what the user chose is kept');
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8')).version, 7, 'and it is done once');
});

test('projects Claude Code has worked in are found, with the junk left out', async () => {
  const { knownProjects, projectSlug, sessionsFor } = await import('../src/claudeSessions.mjs');
  const projects = path.join(claudeDir, 'projects');
  const session = (dir, id, cwd, when) => {
    fs.mkdirSync(path.join(projects, dir), { recursive: true });
    const file = path.join(projects, dir, `${id}.jsonl`);
    fs.writeFileSync(
      file,
      `${JSON.stringify({ type: 'user', sessionId: id, cwd, message: { role: 'user', content: '<command-name>/clear</command-name>' } })}\n` +
        `${JSON.stringify({ type: 'user', sessionId: id, cwd, message: { role: 'user', content: [{ type: 'text', text: 'Việc thật đầu tiên' }] } })}\n` +
        `${JSON.stringify({ type: 'assistant', sessionId: id, message: { model: 'deepseek-flash', usage: { input_tokens: 23000, output_tokens: 9 } } })}\n`,
    );
    fs.utimesSync(file, when, when);
  };
  const real = path.join(root, 'proj-a');
  const other = path.join(root, 'proj-b');
  fs.mkdirSync(real);
  fs.mkdirSync(other);
  // one project is listed in Claude's own config, the other is only known from its sessions
  fs.writeFileSync(path.join(claudeDir, '.claude.json'), JSON.stringify({ projects: { [real.replace(/\\/g, '/')]: {}, [path.join(root, 'never-used')]: {} } }));
  session(projectSlug(real), 'aaaaaaaa-0000-4000-8000-000000000001', real, new Date('2026-11-10T10:00:00Z'));
  session(projectSlug(real), 'aaaaaaaa-0000-4000-8000-000000000002', real, new Date('2026-11-12T10:00:00Z'));
  session(projectSlug(other), 'bbbbbbbb-0000-4000-8000-000000000001', other, new Date('2026-11-13T10:00:00Z'));
  session('C--gone-folder', 'cccccccc-0000-4000-8000-000000000001', path.join(root, 'gone'), new Date('2026-11-13T11:00:00Z'));
  const scratch = path.join(root, 'scratch-workspaces', 'x');
  fs.mkdirSync(scratch, { recursive: true });
  session(projectSlug(scratch), 'dddddddd-0000-4000-8000-000000000001', scratch, new Date('2026-11-13T12:00:00Z'));
  // where agents of a second Workboard on this machine work; and a worktree the user made
  const copy = path.join(root, 'workboard-khac');
  const theirs = path.join(copy, 'worktrees', 'cua-hang-1a2b', 'gio-hang-x1');
  const mine = path.join(root, 'proj-c', 'worktrees', 'nhanh-moi');
  for (const dir of [theirs, mine, path.join(copy, 'providers')]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(copy, 'state.json'), '{}');
  session(projectSlug(theirs), 'eeeeeeee-0000-4000-8000-000000000001', theirs, new Date('2026-11-13T13:00:00Z'));
  session(projectSlug(mine), 'eeeeeeee-0000-4000-8000-000000000002', mine, new Date('2026-11-13T09:00:00Z'));

  const list = knownProjects({ refresh: true, includeTemp: true });
  assert.deepEqual(
    list.map((p) => [p.name, p.sessions]),
    [
      ['proj-b', 1],
      ['nhanh-moi', 1],
      ['proj-a', 2],
    ],
    'most recently used first; folders that are gone, never used, scratch, or where agents work are left out',
  );
  assert.deepEqual(knownProjects({ refresh: true }), [], 'temporary folders are not offered');

  const sessions = sessionsFor(real);
  assert.deepEqual(sessions.map((s) => s.id.slice(-1)), ['2', '1'], 'newest first');
  assert.deepEqual([sessions[0].title, sessions[0].provider, sessions[0].context], ['Việc thật đầu tiên', 'deepseek', 23000], 'a command wrapper is not taken for the title');
  assert.deepEqual(sessionsFor(real, { ownIds: new Set(['aaaaaaaa-0000-4000-8000-000000000002']) }).length, 1, "Workboard's own sessions are not offered");
});

test('a program installed while the board runs is found when the user has it looked for again', { skip: process.platform !== 'win32' }, async () => {
  const kept = { PATH: process.env.PATH, USERPROFILE: process.env.USERPROFILE };
  const bare = path.join(root, 'may-trong');
  Object.assign(process.env, { PATH: path.join(bare, 'khong-co'), USERPROFILE: path.join(bare, 'user'), LOCALAPPDATA: path.join(bare, 'local'), APPDATA: path.join(bare, 'roaming') });
  try {
    const providers = await import('../src/providers.mjs');
    const { resolveCli } = await import('../src/cli.mjs');
    const { resolveCodex } = await import('../src/codexCli.mjs');
    await providers.checkCli();
    assert.deepEqual([resolveCli().missing, resolveCodex().missing], [true, true]);
    assert.equal(providers.availability('claude').off, true);

    const engine = path.join(bare, 'local', 'Claude', 'claude-code', '99.1.0');
    const codex = path.join(bare, 'roaming', 'npm', 'node_modules', '@openai', 'codex');
    for (const dir of [engine, path.join(codex, 'bin')]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(engine, 'claude.exe'), '');
    fs.writeFileSync(path.join(codex, 'package.json'), '{ "version": "9.8.7" }');
    fs.writeFileSync(path.join(codex, 'bin', 'codex.js'), 'process.exit(1);\n');
    await providers.checkCli();
    await providers.checkChatGPT();
    assert.deepEqual([resolveCli().version, resolveCodex().version], ['99.1.0', '9.8.7'], 'at once, not half a minute later');
    assert.equal(providers.publicProviders().cli.version, '99.1.0');
  } finally {
    Object.assign(process.env, kept);
  }
});

test('without git no work is taken, and it is found once it is there', async () => {
  const git = await import('../src/git.mjs');
  const { addWorkspace } = await import('../src/dispatcher.mjs');
  const { publicProviders } = await import('../src/providers.mjs');
  const kept = Object.fromEntries(['PATH', 'ProgramFiles', 'LOCALAPPDATA'].map((key) => [key, process.env[key]]));
  const project = path.join(root, 'khong-git');
  fs.mkdirSync(project);
  try {
    for (const key of Object.keys(kept)) process.env[key] = path.join(root, 'khong-co');
    await git.findGit();
    assert.equal(git.lack(), 'Máy này chưa có Git');
    assert.equal(publicProviders().gitLack, 'Máy này chưa có Git', 'the pages say so');
    await assert.rejects(() => addWorkspace({ path: project }), /^Error: Máy này chưa có Git\. .*Cài ở https:\/\/git-scm\.com rồi thử lại\.$/);
    // Installed since, and not on the PATH of a board that was started before.
    const usual = path.join(kept.ProgramFiles || '', 'Git', 'cmd');
    const there = process.platform === 'win32' && fs.existsSync(path.join(usual, 'git.exe'));
    if (there) process.env.ProgramFiles = kept.ProgramFiles;
    else process.env.PATH = kept.PATH;
    assert.equal((await addWorkspace({ path: project })).repo.isGit, false);
    assert.equal(git.lack(), null);
    if (there) assert.equal(process.env.PATH.split(path.delimiter)[0], usual, 'for the agents as well');
  } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('the newest Claude Code engine on the machine is the one used', { skip: process.platform !== 'win32' }, async () => {
  const { compareVersions, findEngines, resetCliCache, resolveCli } = await import('../src/cli.mjs');
  assert.ok(compareVersions('2.1.325', '2.1.159') > 0);
  assert.ok(compareVersions('2.1.9', '2.1.10') < 0, 'numbers, not text');
  assert.equal(compareVersions('2.1.0', '2.1'), 0);

  // a machine where only the Claude desktop app brought an engine, in two versions
  const local = path.join(root, 'local');
  const engine = (version, build) => {
    const dir = path.join(local, 'Claude-Data', 'claude_profile', 'claude-code', version, build);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'claude.exe'), '');
    return path.join(dir, 'claude.exe');
  };
  engine('98.0.1', 'aaa');
  const newest = engine('99.0.0', 'bbb');
  process.env.LOCALAPPDATA = local;
  process.env.APPDATA = path.join(root, 'roaming');
  resetCliCache();
  const engines = findEngines({ refresh: true });
  const desktop = engines.filter((e) => e.source === 'desktop');
  assert.equal(desktop.length, 1, 'older copies the desktop app left behind are ignored');
  assert.deepEqual([desktop[0].version, desktop[0].path], ['99.0.0', path.resolve(newest)]);
  assert.equal(engines[0].path, path.resolve(newest), 'the highest version wins over any other install');
  const cli = resolveCli();
  assert.deepEqual([cli.cmd, cli.version, cli.source], [path.resolve(newest), '99.0.0', 'desktop']);

  // an engine the user chose by hand always wins
  process.env.WORKBOARD_CLAUDE_BIN = JSON.stringify(['node', 'somewhere/fake.mjs']);
  resetCliCache();
  assert.equal(resolveCli().source, 'explicit');
  resetCliCache();
});
