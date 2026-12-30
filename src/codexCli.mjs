// Finding and speaking to the Codex CLI, the program that runs a ChatGPT plan outside the
// ChatGPT app. Workboard uses Codex's app-server protocol: a JSON-RPC stream over stdio
// that keeps a conversation alive across turns, asks for approvals and reports limits.
import { EventEmitter } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanEnv, compareVersions, killTree } from './cli.mjs';
import { getSettings } from './settings.mjs';
import { sleep } from './util.mjs';

const EXE = process.platform === 'win32' ? 'codex.exe' : 'codex';
const SOURCE_RANK = { npm: 0, native: 1, path: 2, desktop: 3 };
let cached = null;
let cachedAt = 0;
let cachedFor = '';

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

function versionOf(cmd, prefix = []) {
  try {
    const out = execFileSync(cmd, [...prefix, '--version'], { encoding: 'utf8', windowsHide: true, timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] });
    return /\d+\.\d+\.\d+/.exec(out)?.[0] || null;
  } catch {
    return null;
  }
}

const dirsIn = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
};

function npmPackage() {
  const roots = [];
  if (process.platform === 'win32' && process.env.APPDATA) roots.push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex'));
  roots.push(path.join(os.homedir(), '.npm-global', 'lib', 'node_modules', '@openai', 'codex'));
  roots.push(path.join(os.homedir(), '.local', 'share', 'npm', 'node_modules', '@openai', 'codex'));
  for (const root of roots) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
      const entry = path.join(root, 'bin', 'codex.js');
      if (fs.existsSync(entry)) return { entry, version: pkg.version || null };
    } catch {}
  }
  return null;
}

function desktopCopies() {
  const out = [];
  const roots = [];
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      roots.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Codex'));
      roots.push(path.join(process.env.LOCALAPPDATA, 'Codex'));
    }
    if (process.env.ProgramFiles) {
      const apps = path.join(process.env.ProgramFiles, 'WindowsApps');
      for (const name of dirsIn(apps).filter((n) => /^OpenAI\.Codex_/i.test(n)).sort().reverse()) {
        for (const rest of ['app/resources/codex.exe', 'app/resources/codex', 'codex.exe']) out.push(path.join(apps, name, rest));
      }
    }
  } else if (process.platform === 'darwin') {
    roots.push(path.join(os.homedir(), 'Applications', 'Codex.app', 'Contents', 'MacOS'));
  }
  for (const root of roots) {
    add(out, path.join(root, EXE), 'desktop');
    for (const name of dirsIn(root)) add(out, path.join(root, name, EXE), 'desktop');
  }
  return out.filter((p) => p && fs.existsSync(p.path));
}

function add(map, file, source, version = null) {
  if (!file || !fs.existsSync(file)) return;
  const full = path.resolve(file);
  const key = full.toLowerCase();
  if (map instanceof Map) {
    if (map.has(key)) return;
    map.set(key, { path: full, cmd: full, prefix: [], display: full, source, version: version || versionOf(full) });
  } else {
    map.push({ path: full, cmd: full, prefix: [], display: full, source, version: version || versionOf(full) });
  }
}

/** Every Codex CLI on this machine, newest first. */
export function findCodex({ refresh = false } = {}) {
  if (cached?.found && !refresh) return cached.found;
  const found = new Map();
  // The npm install keeps a Node launcher beside its platform binary.
  const npm = npmPackage();
  if (npm) {
    const full = path.resolve(npm.entry);
    found.set(full.toLowerCase(), {
      path: full,
      cmd: process.execPath,
      prefix: [full],
      display: full,
      source: 'npm',
      version: npm.version || versionOf(process.execPath, [full]),
    });
  }
  const home = os.homedir();
  add(found, path.join(home, '.local', 'bin', EXE), 'native');
  const hits = lookup(process.platform === 'win32' ? 'where' : 'which', 'codex');
  for (const hit of hits) {
    if (/\.(cmd|bat|ps1)$/i.test(hit) || !path.extname(hit)) {
      const dir = path.dirname(hit);
      const entry = path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (fs.existsSync(entry)) {
        const full = path.resolve(entry);
        if (!found.has(full.toLowerCase())) {
          let version = null;
          try {
            version = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', '@openai', 'codex', 'package.json'), 'utf8')).version || null;
          } catch {}
          found.set(full.toLowerCase(), { path: full, cmd: process.execPath, prefix: [full], display: full, source: 'path', version: version || versionOf(process.execPath, [full]) });
        }
      }
    } else {
      add(found, hit, 'path');
    }
  }
  for (const item of desktopCopies()) if (!found.has(item.path.toLowerCase())) found.set(item.path.toLowerCase(), item);
  const list = [...found.values()].sort((a, b) => compareVersions(b.version, a.version) || SOURCE_RANK[a.source] - SOURCE_RANK[b.source]);
  cached = { ...(cached || {}), found: list };
  return list;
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
  const known = findCodex().find((e) => e.path.toLowerCase() === (prefix[0] ? path.resolve(prefix[0]).toLowerCase() : path.resolve(cmd).toLowerCase()));
  const target = prefix[0] ? path.resolve(prefix[0]) : cmd;
  const missing = !fs.existsSync(target) && !(cmd === process.execPath && fs.existsSync(cmd));
  return {
    cmd,
    prefix,
    path: prefix[0] || cmd,
    display: parts.join(' '),
    source: 'explicit',
    version: known?.version || versionOf(cmd, prefix),
    missing,
  };
}

/** `{ cmd, prefix, display, source, version, missing }`: the program and what the UI shows. */
export function resolveCodex() {
  const explicit = process.env.WORKBOARD_CODEX_BIN || process.env.WORKBOARD_CHATGPT_BIN || getSettings().providers?.chatgpt?.bin || '';
  if (cached && cachedFor === explicit) {
    const gone = path.isAbsolute(cached.cmd) && !fs.existsSync(cached.cmd);
    const stale = cached.missing && Date.now() - cachedAt > 30_000;
    if (!gone && !stale) return cached;
    cached.found = null;
  }
  cachedAt = Date.now();
  cachedFor = explicit;
  if (explicit) {
    cached = fromExplicit(explicit);
    return cached;
  }
  const best = findCodex({ refresh: !cached?.found })[0];
  cached = best
    ? { ...best, missing: false }
    : { cmd: 'codex', prefix: [], path: 'codex', display: 'codex (chưa cài)', source: null, version: null, missing: true };
  return cached;
}

export function resetCodexCache() {
  cached = null;
  cachedFor = '';
}

export function codexInfo() {
  const codex = resolveCodex();
  const explicit = Boolean(process.env.WORKBOARD_CODEX_BIN || process.env.WORKBOARD_CHATGPT_BIN || getSettings().providers?.chatgpt?.bin);
  return {
    path: codex.display,
    version: codex.version,
    source: codex.source,
    explicit,
    locked: Boolean(process.env.WORKBOARD_CODEX_BIN || process.env.WORKBOARD_CHATGPT_BIN),
    missing: Boolean(codex.missing),
    engines: explicit ? [] : findCodex(),
  };
}

export function spawnCodex(args, { cwd, env } = {}) {
  const codex = resolveCodex();
  return spawn(codex.cmd, [...codex.prefix, ...args], {
    cwd,
    env: cleanEnv(env),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

/**
 * What Codex wrote beside its answers, for people to read: without colours and times, and without the remark
 * on settings it does not know, which it makes at every start when there are any.
 */
export function codexWords(text) {
  return String(text || '')
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
    .split(/\r?\n/)
    .filter((line) => !/ignoring \d+ unrecognized configuration setting|`[^`]*` is ignored\.?$/.test(line))
    .map((line) => line.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s+(?:ERROR|WARN)\s+[\w:]+:\s*/, ''))
    .filter((line) => !/^\d{4}-\d\d-\d\dT[\d:.]+Z\s+(?:INFO|DEBUG|TRACE)\s/.test(line))
    .join('\n')
    .trim();
}

/** Run Codex to completion and collect its output. Never rejects. */
export function runCodex(args, { cwd, env, timeoutMs = 30_000, input } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnCodex(args, { cwd, env });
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

/**
 * One Codex app-server process: JSON-RPC over stdio. A request carries an id; a server request
 * carries a method and an id too (and may use id 0), and must be answered with `{ id, result }`.
 * Notifications carry a method and no id.
 */
export class CodexApp extends EventEmitter {
  /**
   * @param o.cwd    folder the server starts in
   * @param o.env    the account's CODEX_HOME, when it is an added one
   * @param o.initialize  false for a bare process (the run sets its own conversation)
   */
  constructor({ cwd, env, initialize = true } = {}) {
    super();
    this.cwd = cwd;
    this.env = env;
    this.initialize = initialize;
    this.child = null;
    this.buffer = '';
    this.stderrTail = '';
    this.nextId = 1;
    this.waiting = new Map();
    this.exited = false;
    this.initialized = false;
    this.onRequest = null;
    this.ready = null;
  }

  start() {
    try {
      this.child = spawnCodex(['app-server', '--stdio'], { cwd: this.cwd, env: this.env });
    } catch (error) {
      return Promise.reject(error);
    }
    const child = this.child;
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk) => this.onStdout(chunk));
    child.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-4000);
      this.emit('stderr', chunk.toString('utf8'));
    });
    child.on('error', (error) => {
      this.exited = true;
      this.failAll(error);
      this.emit('exit', { code: -1, error });
    });
    child.on('close', (code) => {
      this.exited = true;
      this.failAll(new Error(`Codex app-server exited (${code})`));
      this.emit('exit', { code });
    });
    this.ready = this.initialize ? this.handshake() : Promise.resolve(this);
    return this.ready;
  }

  async handshake() {
    // The server may not be listening yet when the first line arrives. Retry the handshake
    // until one is answered; a duplicate gets "Already initialized", which is success too.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (this.exited) throw new Error(codexWords(this.stderrTail) || 'Codex app-server không chạy.');
      const id = this.nextId++;
      const task = this.requestRaw(id, 'initialize', {
        clientInfo: { name: 'workboard', title: 'Workboard', version: '2.0.0' },
        capabilities: {},
      });
      const outcome = await Promise.race([task, sleep(500).then(() => 'timeout')]);
      if (outcome !== 'timeout') {
        if (outcome.error && !/already initialized/i.test(outcome.error.message || '')) throw new Error(outcome.error.message || 'Codex không nhận initialize.');
        this.initialized = true;
        this.notify('initialized', {});
        return this;
      }
    }
    throw new Error(codexWords(this.stderrTail) || 'Codex app-server không trả lời initialize.');
  }

  requestRaw(id, method, params, { timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      if (this.exited || !this.child || this.child.stdin.destroyed) return reject(new Error('Codex app-server đã đóng.'));
      let timer = null;
      const done = (fn) => (value) => {
        if (timer) clearTimeout(timer);
        fn(value);
      };
      this.waiting.set(id, { resolve: done(resolve), reject: done(reject) });
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.waiting.delete(id);
          const error = new Error(`Codex RPC ${method} timed out after ${timeoutMs}ms.`);
          error.timeout = true;
          reject(error);
        }, timeoutMs);
        timer.unref?.();
      }
      try {
        this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      } catch (error) {
        if (timer) clearTimeout(timer);
        this.waiting.delete(id);
        reject(error);
      }
    });
  }

  request(method, params, opts) {
    const id = this.nextId++;
    return this.requestRaw(id, method, params, opts).then((msg) => {
      if (msg.error) {
        const error = new Error(msg.error.message || `Codex refused ${method}.`);
        error.code = msg.error.code;
        throw error;
      }
      return msg.result;
    });
  }

  notify(method, params) {
    if (this.exited || !this.child || this.child.stdin.destroyed) return false;
    try {
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
      return true;
    } catch {
      return false;
    }
  }

  respond(id, result) {
    if (this.exited || !this.child || this.child.stdin.destroyed) return false;
    try {
      this.child.stdin.write(`${JSON.stringify({ id, result })}\n`);
      return true;
    } catch {
      return false;
    }
  }

  respondError(id, message, code = -32603) {
    if (this.exited || !this.child || this.child.stdin.destroyed) return false;
    try {
      this.child.stdin.write(`${JSON.stringify({ id, error: { code, message } })}\n`);
      return true;
    } catch {
      return false;
    }
  }

  failAll(error) {
    for (const entry of this.waiting.values()) entry.reject(error);
    this.waiting.clear();
  }

  onStdout(chunk) {
    this.buffer += chunk.toString('utf8');
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line) this.onLine(line);
    }
  }

  onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      this.emit('garbage', line);
      return;
    }
    if (msg.method !== undefined) {
      if (msg.id !== undefined) {
        Promise.resolve()
          .then(() => (this.onRequest ? this.onRequest(msg) : undefined))
          .then(
            (result) => {
              if (result !== undefined) this.respond(msg.id, result);
              else this.respondError(msg.id, 'Không nhận yêu cầu này.', -32601);
            },
            (error) => this.respondError(msg.id, error?.message || 'Lỗi không rõ.'),
          );
      } else {
        this.emit('notification', msg.method, msg.params || {});
      }
      return;
    }
    if (msg.id !== undefined && this.waiting.has(msg.id)) {
      const entry = this.waiting.get(msg.id);
      this.waiting.delete(msg.id);
      entry.resolve(msg);
    }
  }

  stop() {
    if (this.exited) return;
    this.exited = true;
    try {
      this.child?.stdin.end();
    } catch {}
    killTree(this.child);
  }
}

/** Read the account behind one CODEX_HOME and its 5-hour/weekly limits. */
export async function readCodexAccount(env, { cwd = process.cwd(), models = false, timeoutMs = 35_000 } = {}) {
  const app = new CodexApp({ cwd, env });
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1_000, deadline - Date.now());
  const toError = (error) => ({ error: error.message, ...(error.timeout ? { timeout: true } : {}) });
  let startTimer = null;
  try {
    await Promise.race([
      app.start(),
      new Promise((_, reject) => {
        startTimer = setTimeout(() => {
          const error = new Error(`Codex app-server start timed out after ${timeoutMs}ms.`);
          error.timeout = true;
          reject(error);
        }, timeoutMs);
        startTimer.unref?.();
      }),
    ]);
    clearTimeout(startTimer);
    startTimer = null;
    const account = await app.request('account/read', { refreshToken: false }, { timeoutMs: remaining() }).catch(toError);
    const rates = account.timeout ? null : await app.request('account/rateLimits/read', null, { timeoutMs: remaining() }).catch(toError);
    const catalog = models && !account.timeout ? await app.request('model/list', { includeHidden: false }, { timeoutMs: remaining() }).catch(toError) : null;
    return { account, rates, catalog };
  } catch (error) {
    return { account: toError(error), rates: null, catalog: null };
  } finally {
    if (startTimer) clearTimeout(startTimer);
    app.stop();
  }
}
