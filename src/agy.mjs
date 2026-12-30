// Antigravity CLI (agy): how a Google AI Pro or Ultra subscription runs work outside the
// Antigravity app. Gemini CLI stopped serving personal accounts on 18 June 2026 and agy took
// its place. Workboard starts it headless: print mode, stream-json both ways.
//
// agy keeps one Google sign-in per machine, in the OS keyring, shared with the Antigravity
// app. Every further account lives in a folder of its own: agy takes its data folder from
// USERPROFILE (its home on Windows), and AGY_CLI_FORCE_FILE_TOKEN_STORAGE makes it keep that
// account's sign-in in a file inside the folder, never in the shared keyring entry.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, compareVersions, killTree } from './cli.mjs';
import { getSettings } from './settings.mjs';
import { readJson, renameRetry, writeJsonAtomic } from './util.mjs';

const EXE = process.platform === 'win32' ? 'agy.exe' : 'agy';
/** The effort words agy knows, weakest first. A model offers some of them. */
export const EFFORT_WORDS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
/** What agy prints when a run has no usable sign-in. It then opens a browser and waits for ever. */
export const AUTH_PROMPT = /Authentication required|visit the URL to log in/i;

let cached = null;
let cachedAt = 0;
let cachedFor = '';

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

function lookup(name) {
  try {
    return execFileSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function versionOf(file) {
  try {
    const out = execFileSync(file, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] });
    return /\d+\.\d+\.\d+/.exec(out)?.[0] || null;
  } catch {
    return null;
  }
}

/**
 * Every agy on this machine, newest first. winget puts the portable binary in its package
 * folder and only reaches PATH in shells started afterwards, so the usual places are looked
 * at directly: a Workboard started before the install still finds it.
 */
export function findAgy() {
  const found = new Map();
  const add = (file, source) => {
    if (!file || !fs.existsSync(file)) return;
    const full = path.resolve(file);
    if (found.has(full.toLowerCase())) return;
    found.set(full.toLowerCase(), { path: full, source, version: versionOf(full) });
  };
  const local = process.env.LOCALAPPDATA;
  if (process.platform === 'win32' && local) {
    const packages = path.join(local, 'Microsoft', 'WinGet', 'Packages');
    for (const name of dirsIn(packages)) if (/^Google\.AntigravityCLI/i.test(name)) add(path.join(packages, name, EXE), 'winget');
    add(path.join(local, 'Microsoft', 'WinGet', 'Links', EXE), 'winget');
    add(path.join(local, 'agy', 'bin', EXE), 'script');
    add(path.join(local, 'Antigravity', EXE), 'script');
  }
  add(path.join(os.homedir(), '.local', 'bin', EXE), 'script');
  for (const hit of lookup('agy')) if (process.platform !== 'win32' || /\.exe$/i.test(hit)) add(hit, 'path');
  return [...found.values()].sort((a, b) => compareVersions(b.version, a.version));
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
  const absent = !prefix.length && path.isAbsolute(cmd) && !fs.existsSync(cmd);
  return { cmd, prefix, display: parts.join(' '), source: 'explicit', version: prefix.length || absent || !fs.existsSync(cmd) ? null : versionOf(cmd), ...(absent ? { missing: true } : {}) };
}

/** `{ cmd, prefix, display, source, version, missing }`: the agy that runs Google work. */
export function resolveAgy() {
  const explicit = process.env.WORKBOARD_AGY_BIN || getSettings().providers?.google?.bin || '';
  if (cached && cachedFor === explicit) {
    const gone = path.isAbsolute(cached.cmd) && !fs.existsSync(cached.cmd);
    const stale = cached.missing && Date.now() - cachedAt > 30_000;
    if (!gone && !stale) return cached;
  }
  cachedAt = Date.now();
  cachedFor = explicit;
  if (explicit) {
    cached = fromExplicit(explicit);
    return cached;
  }
  const best = findAgy()[0];
  cached = best
    ? { cmd: best.path, prefix: [], display: best.path, source: best.source, version: best.version }
    : { cmd: 'agy', prefix: [], display: 'agy (chưa cài)', source: null, version: null, missing: true };
  return cached;
}

export function resetAgyCache() {
  cached = null;
}

// A further account's home is a folder of its own, because that is where agy keeps an account's
// sign-in and conversations. Everything else an agent or a tool looks for in the user's home (SSH
// keys, package caches, models already downloaded, the Desktop) is linked in from the real one,
// so work goes the same way whichever account runs it.
const NOT_LINKED = [
  '.gemini', // the account's own; only agy's settings are shared (AGY_FILES, AGY_DIRS)
  '.workboard', // holds the account homes themselves
  'AppData', // programs find it through APPDATA and LOCALAPPDATA, which stay as they are
  // Links Windows keeps for old programs.
  ...['Application Data', 'Cookies', 'Local Settings', 'My Documents', 'NetHood', 'PrintHood', 'Recent', 'SendTo', 'Start Menu', 'Templates'],
].map((name) => name.toLowerCase());
const HOME_FILES = ['.gitconfig', '.npmrc', '.yarnrc', '.yarnrc.yml', '.condarc', '.netrc', '.bunfig.toml'];
// agy's settings on this machine, the same for every account: permissions, global rules, MCP
// servers, hooks, skills, plugins. Never the sign-in, the conversations or the project list.
const AGY_FILES = [
  ...['GEMINI.md', 'AGENTS.md', 'settings.json', 'antigravity-cli/settings.json'],
  ...['config.json', 'mcp_config.json', 'hooks.json', 'skills.json', 'plugins.json', 'workflows.json', 'GEMINI.md', 'AGENTS.md'].map((name) => `config/${name}`),
];
const AGY_DIRS = ['commands', 'extensions', 'config/skills', 'config/plugins', 'config/workflows', 'config/global_workflows', 'config/rules'];

const isDir = (dir) => {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

function linkDir(from, to) {
  if (!isDir(from)) return;
  try {
    const there = fs.lstatSync(to);
    if (there.isSymbolicLink() || !there.isDirectory()) return;
    // A folder some tool made there before it was linked: only an empty one gives way.
    fs.rmdirSync(to);
  } catch (error) {
    if (error.code !== 'ENOENT') return;
  }
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');
  } catch {}
}

function linkFile(from, to) {
  let real;
  try {
    real = fs.statSync(from, { bigint: true });
  } catch {
    return;
  }
  if (!real.isFile()) return;
  try {
    const there = fs.lstatSync(to, { bigint: true });
    if (there.ino === real.ino && there.dev === real.dev) return;
    // The user's file was replaced since: the link still holds the old one.
    fs.unlinkSync(to);
  } catch (error) {
    if (error.code !== 'ENOENT') return;
  }
  try {
    fs.linkSync(from, to);
  } catch {
    try {
      fs.copyFileSync(from, to);
    } catch {}
  }
}

/** Copied, not linked: an account's agy may write to its own settings, never to the user's. */
function copyFile(from, to) {
  let data;
  try {
    data = fs.readFileSync(from);
  } catch {
    return false;
  }
  try {
    if (fs.readFileSync(to).equals(data)) return true;
  } catch {}
  const temp = `${to}.${process.pid}.wb`;
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(temp, data);
    renameRetry(temp, to);
  } catch {
    fs.rmSync(temp, { force: true });
  }
  return true;
}

/**
 * Make a folder fit to be an account's home, or bring one up to date: agy's data stays in it,
 * the rest of the user's home is linked in, and agy's settings on this machine are copied. Run
 * before the account's agy starts, so a setting changed since reaches it. WORKBOARD_USER_HOME
 * stands in for the user's home in the tests, which must never link to the real one.
 */
export function prepareHome(home, real = process.env.WORKBOARD_USER_HOME || os.homedir()) {
  fs.mkdirSync(home, { recursive: true });
  if (path.resolve(home).toLowerCase() === path.resolve(real).toLowerCase()) return;
  const skip = new Set(NOT_LINKED);
  // Never a link that leads back to the folder this home is in.
  const inside = path.relative(real, home);
  if (inside && !inside.startsWith('..') && !path.isAbsolute(inside)) skip.add(inside.split(path.sep)[0].toLowerCase());
  for (const entry of fs.readdirSync(home, { withFileTypes: true })) {
    // The user deleted what this led to.
    const at = path.join(home, entry.name);
    if (entry.isSymbolicLink() && !fs.existsSync(at)) dropLink(at);
  }
  let names = [];
  try {
    names = fs.readdirSync(real);
  } catch {}
  for (const name of names) if (!skip.has(name.toLowerCase())) linkDir(path.join(real, name), path.join(home, name));
  for (const name of HOME_FILES) linkFile(path.join(real, name), path.join(home, name));

  const own = path.join(home, '.gemini');
  const machine = path.join(real, '.gemini');
  for (const rel of AGY_DIRS) linkDir(path.join(machine, rel), path.join(own, rel));
  // What was copied before and is gone from the machine now (a hook the user deleted) goes here too.
  const list = path.join(path.dirname(home), 'shared.json');
  const before = readJson(list, []);
  const copied = AGY_FILES.filter((rel) => copyFile(path.join(machine, rel), path.join(own, rel)));
  for (const rel of before) if (!copied.includes(rel) && AGY_FILES.includes(rel)) fs.rmSync(path.join(own, rel), { force: true });
  if (JSON.stringify(before) !== JSON.stringify(copied)) writeJsonAtomic(list, copied);
}

function dropLink(at) {
  try {
    fs.unlinkSync(at);
  } catch {
    // Some directory links only go this way. It never touches what they lead to.
    fs.rmdirSync(at);
  }
}

/** Take out every link below a folder, as a link: what it leads to stays as it is. */
function dropLinks(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, entry.name);
    try {
      if (entry.isSymbolicLink()) dropLink(at);
      else if (entry.isFile() && fs.lstatSync(at).nlink > 1) fs.unlinkSync(at);
    } catch {
      // Left in place, the folder is kept rather than removed through a link.
      throw new Error(`Không gỡ được liên kết ${at}`);
    }
    if (entry.isDirectory() && !entry.isSymbolicLink()) dropLinks(at);
  }
}

/**
 * Delete an account's folder. Its links into the user's real home are taken out first, one by
 * one and as links, so removing the folder can never reach what they lead to.
 */
export function removeAccountDir(dir) {
  if (fs.existsSync(dir)) dropLinks(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * The environment agy runs with for one account. The machine's own account changes nothing;
 * a further account gets its folder as USERPROFILE and the file token store. HOME stays the
 * user's own, so Git and the shells an agent starts still find the user's settings.
 */
export function agyEnv(account, extra = {}) {
  const env = cleanEnv(extra);
  if (account?.home) {
    for (const key of Object.keys(env)) if (/^(userprofile|home|agy_cli_force_file_token_storage)$/i.test(key)) delete env[key];
    env.USERPROFILE = account.home;
    env.HOME = process.env.HOME || os.homedir();
    env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1';
  }
  return env;
}

export function spawnAgy(args, { cwd, account, env } = {}) {
  const agy = resolveAgy();
  return spawn(agy.cmd, [...agy.prefix, ...args], {
    cwd,
    env: agyEnv(account, env),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

/**
 * Run agy to completion and collect its output. Never rejects. A command that finds no
 * sign-in would open a browser and wait: it is stopped at once and reported as `auth`.
 */
export function runAgy(args, { cwd, account, timeoutMs = 60_000, input, started } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnAgy(args, { cwd, account });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: error.message, auth: false });
      return;
    }
    started?.(child);
    let stdout = '';
    let stderr = '';
    let auth = false;
    const timer = setTimeout(() => killTree(child), timeoutMs);
    child.stdout.on('data', (chunk) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      if (!auth && AUTH_PROMPT.test(stderr)) {
        auth = true;
        killTree(child);
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: stderr || error.message, auth });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, auth });
    });
    child.stdin.on('error', () => {});
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

// ------------------------------------------------------------------ reading agy's answers

/**
 * `agy login --status`: exit 0 and "Signed in as <email> (...)" when signed in. `known` is
 * false when the answer says nothing either way (agy timed out, or was being updated).
 */
export function parseLoginStatus(res) {
  const text = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  const email = /Signed in as\s+(\S+@[^\s()]+)/i.exec(text)?.[1] || null;
  const signedIn = res.code === 0 && /signed in as/i.test(text);
  return { signedIn, known: signedIn || Boolean(res.auth) || /not signed in|agy(\.exe)? login/i.test(text), email, text };
}

const UNIT = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
/** When a limit message says the limit ends ("Resets in 1h54m39s."), as a time; null when it does not say. */
export function parseResetTime(text, now = Date.now()) {
  const part = '\\d+(?:\\.\\d+)?\\s*(?:days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|[dhms])(?![a-z])';
  const said = new RegExp(`resets?\\s+in\\s+(${part}(?:[\\s,]*(?:and\\s+)?${part})*)`, 'i').exec(String(text || ''))?.[1];
  if (!said) return null;
  let ms = 0;
  for (const [, n, unit] of said.matchAll(/(\d+(?:\.\d+)?)\s*([a-z])/gi)) ms += Number(n) * UNIT[unit.toLowerCase()];
  // No plan has a window longer than a week.
  return ms > 0 && ms <= 8 * UNIT.d ? now + ms : null;
}

/**
 * `agy models` prints one line per model and effort level ("gemini-4-neon-high<TAB>Gemini Neon (High)").
 * Workboard keeps a model as its family and passes the level with --effort, the way it does for
 * Claude: agy takes `--model gemini-4-neon --effort high`, and refuses a level the family lacks.
 */
export function parseModels(text) {
  const families = new Map();
  for (const raw of String(text || '').split(/\r?\n/)) {
    const m = /^([\w.\-]+)\t+(.+)$/.exec(raw.trim());
    if (!m) continue;
    const [, slug, label] = m;
    let id = slug;
    let name = label.trim();
    let effort = null;
    const level = /^(.*?)\s*\(([A-Za-z]+)\)$/.exec(name);
    const word = level?.[2].toLowerCase();
    if (word && EFFORT_WORDS.includes(word) && slug.toLowerCase().endsWith(`-${word}`)) {
      id = slug.slice(0, -(word.length + 1));
      name = level[1];
      effort = word;
    }
    const family = families.get(id) || { id, label: name, efforts: [] };
    if (effort && !family.efforts.includes(effort)) family.efforts.push(effort);
    families.set(id, family);
  }
  const out = [...families.values()];
  for (const family of out) family.efforts.sort((a, b) => EFFORT_WORDS.indexOf(a) - EFFORT_WORDS.indexOf(b));
  return out;
}

/**
 * The effort level a family runs at: the one asked for when the family has it, else the
 * nearest it has (the higher one on a tie). `efforts` unknown (no catalog yet): passed on as
 * asked, and agy says if it is wrong. A family without levels (the orchestrators) takes none.
 */
export function fitEffort(efforts, wanted) {
  if (!wanted) return undefined;
  if (!Array.isArray(efforts)) return wanted;
  if (!efforts.length) return undefined;
  if (efforts.includes(wanted)) return wanted;
  const at = EFFORT_WORDS.indexOf(wanted);
  const distance = (level) => Math.abs(EFFORT_WORDS.indexOf(level) - at);
  return [...efforts].sort((a, b) => distance(a) - distance(b) || EFFORT_WORDS.indexOf(b) - EFFORT_WORDS.indexOf(a))[0];
}

function groupKey(group) {
  const ids = (group.buckets || []).map((b) => String(b.id || ''));
  if (ids.some((id) => id.startsWith('gemini'))) return 'gemini';
  if (ids.some((id) => id.startsWith('3p'))) return '3p';
  return String(group.name || 'khac')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
}

/**
 * `agy usage --json`: models share a five-hour and a weekly window per group (Gemini models in
 * one, Claude and GPT models in another). Turned into the shape Workboard keeps for Claude:
 * percent used, when the window opens again.
 */
export function parseUsage(text) {
  const value = String(text || '');
  let data;
  try {
    data = JSON.parse(value.slice(value.indexOf('{')));
  } catch {
    return null;
  }
  const groups = data?.command?.data?.groups;
  if (!Array.isArray(groups)) return null;
  return groups.map((group) => ({
    key: groupKey(group),
    name: String(group.name || ''),
    models: (/:\s*(.+)$/.exec(group.description || '')?.[1] || '').split(/,\s*/).filter(Boolean),
    windows: (group.buckets || []).map((bucket) => ({
      kind: bucket.window === '5h' ? 'five_hour' : bucket.window === 'weekly' ? 'seven_day' : String(bucket.window || bucket.id || ''),
      percent: typeof bucket.remaining_fraction === 'number' ? Math.round((1 - bucket.remaining_fraction) * 1000) / 10 : null,
      resetsAt: bucket.reset_time ? Date.parse(bucket.reset_time) || null : null,
    })),
  }));
}
