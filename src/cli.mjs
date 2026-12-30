// Finding and spawning the Claude Code CLI. Both providers run through this one binary.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getSettings } from './settings.mjs';
import { windowsExe } from './util.mjs';

const EXE = process.platform === 'win32' ? 'claude.exe' : 'claude';
/** Stable install locations win a tie: the desktop app's copy moves with every update. */
const SOURCE_RANK = { npm: 0, native: 1, path: 2, desktop: 3 };

let cached = null;
let cachedAt = 0;
let engines = null;

export function compareVersions(a, b) {
  const pa = String(a || '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

function lookup(tool, name) {
  try {
    return execFileSync(tool, [name], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function versionOf(file) {
  try {
    const out = execFileSync(file, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
    return /\d+\.\d+\.\d+/.exec(out)?.[0] || null;
  } catch {
    return null;
  }
}

const dirsIn = (dir) => {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
};

/** The Claude desktop app keeps its own engines in `claude-code/<version>/[<build>/]claude`. */
function desktopEngines() {
  const roots = [];
  const home = os.homedir();
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA;
    if (local) {
      for (const profile of dirsIn(path.join(local, 'Claude-Data'))) roots.push(path.join(local, 'Claude-Data', profile, 'claude-code'));
      roots.push(path.join(local, 'Claude', 'claude-code'));
    }
    if (process.env.APPDATA) roots.push(path.join(process.env.APPDATA, 'Claude', 'claude-code'));
  } else if (process.platform === 'darwin') {
    roots.push(path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code'));
  } else {
    roots.push(path.join(home, '.config', 'Claude', 'claude-code'));
  }
  const out = [];
  for (const root of roots) {
    for (const version of dirsIn(root)) {
      if (!/^\d+\.\d+\.\d+/.test(version)) continue;
      const dir = path.join(root, version);
      const files = [path.join(dir, EXE), ...dirsIn(dir).map((build) => path.join(dir, build, EXE))].filter((file) => fs.existsSync(file));
      if (!files.length) continue;
      files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      out.push({ path: files[0], source: 'desktop', version });
    }
  }
  return out;
}

/**
 * Every Claude Code engine on this machine, newest first. There can be several: the
 * one installed with npm, the native installer's, and the copies the Claude desktop
 * app keeps for itself. They are the same program at different versions, and only a
 * recent one can run the newest models, so Workboard uses the newest it finds.
 */
export function findEngines({ refresh = false } = {}) {
  if (engines && !refresh) return engines;
  const found = new Map();
  const add = (file, source, version) => {
    if (!file || !fs.existsSync(file)) return;
    const full = path.resolve(file);
    const key = full.toLowerCase();
    if (found.has(key)) return;
    found.set(key, { path: full, source, version: version || versionOf(full) });
  };
  const home = os.homedir();
  if (process.platform === 'win32' && process.env.APPDATA) {
    const pkg = path.join(process.env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code');
    let version = null;
    try {
      version = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).version || null;
    } catch {}
    add(path.join(pkg, 'bin', EXE), 'npm', version);
  }
  add(path.join(home, '.local', 'bin', EXE), 'native');
  for (const hit of lookup(process.platform === 'win32' ? 'where' : 'which', 'claude')) {
    if (process.platform !== 'win32' || /\.exe$/i.test(hit)) add(hit, 'path');
    else add(path.join(path.dirname(hit), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', EXE), 'npm');
  }
  const desktop = desktopEngines().sort((a, b) => compareVersions(b.version, a.version));
  // Older copies the desktop app has not cleaned up yet are of no use.
  if (desktop[0]) add(desktop[0].path, 'desktop', desktop[0].version);

  engines = [...found.values()].sort((a, b) => compareVersions(b.version, a.version) || SOURCE_RANK[a.source] - SOURCE_RANK[b.source]);
  return engines;
}

function fromExplicit(value) {
  let parts = null;
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.length) parts = parsed.map(String);
  } catch {}
  if (!parts) parts = [String(value)];
  const [first, ...prefix] = parts;
  const cmd = first === 'node' ? process.execPath : first;
  const known = findKnown(cmd);
  return { cmd, prefix, display: parts.join(' '), source: 'explicit', version: known?.version || (prefix.length || !fs.existsSync(cmd) ? null : versionOf(cmd)) };
}

const findKnown = (file) => (engines || []).find((e) => e.path.toLowerCase() === path.resolve(file).toLowerCase());

/** `{ cmd, prefix, display, source, version }`: the executable, any leading arguments, and what the UI shows. */
export function resolveCli() {
  if (cached) {
    const gone = path.isAbsolute(cached.cmd) && !fs.existsSync(cached.cmd);
    const stale = cached.missing && Date.now() - cachedAt > 30_000;
    if (!gone && !stale) return cached;
    engines = null;
  }
  cachedAt = Date.now();
  const explicit = process.env.WORKBOARD_CLAUDE_BIN || getSettings().cli?.bin;
  if (explicit) {
    cached = fromExplicit(explicit);
    return cached;
  }
  const best = findEngines()[0];
  cached = best
    ? { cmd: best.path, prefix: [], display: best.path, source: best.source, version: best.version }
    : { cmd: 'claude', prefix: [], display: 'claude (không tìm thấy đường dẫn)', source: null, version: null, missing: true };
  return cached;
}

export function resetCliCache() {
  cached = null;
  engines = null;
}

/** What the settings screen shows: the engine in use and the others it could use. */
export function cliInfo() {
  const cli = resolveCli();
  const explicit = Boolean(process.env.WORKBOARD_CLAUDE_BIN || getSettings().cli?.bin);
  return {
    path: cli.display,
    version: cli.version,
    source: cli.source,
    explicit,
    locked: Boolean(process.env.WORKBOARD_CLAUDE_BIN),
    missing: Boolean(cli.missing),
    engines: process.env.WORKBOARD_CLAUDE_BIN ? [] : findEngines(),
  };
}

/**
 * The environment a worker starts with. A Workboard launched from inside a Claude
 * session inherits that session's ANTHROPIC_* and CLAUDE_* variables; they would
 * silently change which account and mode the worker uses, so they are dropped here.
 * The provider's own settings file then says exactly where the worker connects.
 * WORKBOARD_WORKER marks every process Workboard starts, so the user's own hooks
 * and mods (the workboard-mode mod) can tell a team run from a person's chat.
 */
const KEEP_ENV = /^(WORKBOARD_|FAKE_|CLAUDE_CONFIG_DIR$|CODEX_HOME$|NODE_TEST_CONTEXT$)/i;
const DROP_ENV =
  /^(ANTHROPIC_|CLAUDE_|CLAUDECODE|AWS_|AZURE_|GCP_|GOOGLE_APPLICATION_CREDENTIALS$|GOOGLE_API_KEY$|GEMINI_API_KEY$|OPENAI_|DEEPSEEK_|GITHUB_|GH_TOKEN$|GH_ENTERPRISE_TOKEN$|GITLAB_|BITBUCKET_|NPM_TOKEN$|YARN_NPM_AUTH_TOKEN$|PYPI_|STRIPE_|SUPABASE_|FIREBASE_|VERCEL_|NETLIFY_|CLOUDFLARE_|CF_API_|SENTRY_AUTH_TOKEN$|HF_TOKEN$|DATABASE_URL$|DIRECT_URL$|REDIS_URL$|MONGODB_URI$|POSTGRES_URL$|MYSQL_URL$|AMQP_URL$)/i;
const SECRET_SUFFIX = /_(SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|ACCESS_KEY|AUTH_TOKEN|CLIENT_SECRET|CREDENTIALS)$/i;

export function cleanEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!KEEP_ENV.test(key) && (DROP_ENV.test(key) || SECRET_SUFFIX.test(key))) continue;
    env[key] = value;
  }
  return { ...env, WORKBOARD_WORKER: '1', ...extra };
}

export function spawnCli(args, { cwd, env } = {}) {
  const cli = resolveCli();
  return spawn(cli.cmd, [...cli.prefix, ...args], {
    cwd,
    env: cleanEnv(env),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

/** Run the CLI to completion and collect its output. Never rejects. */
export function runCli(args, { cwd, env, timeoutMs = 30_000, input } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnCli(args, { cwd, env });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: error.message });
      return;
    }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => killTree(child), timeoutMs);
    child.stdout.on('data', (chunk) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk) => (stderr += chunk.toString('utf8')));
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr || error.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

/** The CLI starts helper processes of its own, so stopping it means stopping the whole tree. */
export function killTree(child) {
  if (!child || child.exitCode !== null || !child.pid) return;
  if (process.platform === 'win32') {
    // By full path (a trimmed PATH may not reach System32); when taskkill cannot start, at least the CLI itself stops.
    spawn(windowsExe('System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {
      try {
        child.kill('SIGKILL');
      } catch {}
    });
  } else {
    try {
      child.kill('SIGKILL');
    } catch {}
  }
}
