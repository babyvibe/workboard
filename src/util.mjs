// Small shared helpers. No dependencies.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const now = () => new Date().toISOString();

/** A time as the user reads it: the hour alone when it is today, with the date on any other day. */
export function fmtWhen(ms, today = new Date()) {
  const at = new Date(ms);
  const two = (n) => String(n).padStart(2, '0');
  const hour = `${two(at.getHours())}:${two(at.getMinutes())}`;
  return at.toDateString() === today.toDateString() ? hour : `${hour} ngày ${two(at.getDate())}/${two(at.getMonth() + 1)}`;
}

export const uid = (prefix) => `${prefix}_${crypto.randomBytes(5).toString('hex')}`;

/** Fold Vietnamese (and other) diacritics so a title can become a branch or folder name. */
export function slugify(text, max = 32) {
  const folded = String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return folded.slice(0, max).replace(/-+$/g, '') || 'x';
}

/** A Claude id as people say it: 'claude-opus-5-5' is Opus 5.5. Any other id stays as it is. */
export const spokenModel = (id) =>
  String(id || '').replace(/^claude-([a-z])([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/, (all, first, rest, major, minor) => `${first.toUpperCase()}${rest} ${major}${minor ? `.${minor}` : ''}`);

export function clip(text, max = 400) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** Long text cut in its middle: how it begins and how it ends both stay. */
export function clipMiddle(text, max = 400) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  const tail = Math.floor(max / 4);
  return `${value.slice(0, max - tail - 3)}\n…\n${value.slice(-tail)}`;
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

const pauseCell = new Int32Array(new SharedArrayBuffer(4));
/** Wait without returning to the event loop, for callers that must stay synchronous. */
export function sleepSync(ms) {
  if (ms > 0) Atomics.wait(pauseCell, 0, 0, ms);
}

// Windows refuses a rename for a moment while another program (antivirus, the search
// indexer, a reader) has the target or the fresh temp file open.
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** Pauses between tries: 10 tries over about 1.1 s, the way graceful-fs rides out the same locks. */
export const RENAME_PAUSES = [10, 20, 40, 60, 100, 150, 200, 250, 300];

/** `fs.renameSync` that tries again while Windows reports the file busy. Returns how many retries it took. */
export function renameRetry(from, to, { pauses = RENAME_PAUSES } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return attempt;
    } catch (error) {
      if (!BUSY_CODES.has(error?.code) || attempt >= pauses.length) throw error;
      sleepSync(pauses[attempt]);
    }
  }
}

/**
 * Write through a temp file so a crash never leaves a half-written state file. The rename
 * is retried while the target is held open; when it still fails, the temp file is removed
 * and the error is thrown: callers that run from a timer or an event use `keptJson`.
 */
export function writeJsonAtomic(file, data, { pauses } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    renameRetry(tmp, file, { pauses });
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
    throw error;
  }
}

/** Whether a process with this id is running (one we may not signal is running too). */
export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/**
 * Remove `<name>.json.<pid>.tmp` files that a process left behind when it died between
 * writing and renaming. A file of a process that still runs is a write under way, unless it
 * is older than any write takes: Windows soon gives a free process id to another program.
 */
export function removeStaleTemps(dir, { alive = pidAlive, maxAgeMs = 10 * 60_000 } = {}) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const removed = [];
  for (const name of names) {
    const pid = Number(/\.json\.(\d+)\.tmp$/.exec(name)?.[1]);
    if (!pid) continue;
    const file = path.join(dir, name);
    try {
      const old = Date.now() - fs.statSync(file).mtimeMs > maxAgeMs;
      if (pid !== process.pid && !old && alive(pid)) continue;
      fs.rmSync(file, { force: true });
      removed.push(name);
    } catch {}
  }
  return removed;
}

/** Pauses before saving again after a failed write: 2 s, 5 s, 15 s, then every 30 s. */
export const SAVE_RETRY_PAUSES = [2_000, 5_000, 15_000, 30_000];

/**
 * A JSON file that follows a value kept in memory. `changed()` marks it out of date and
 * `save()` writes it. A write that fails (the file held by another program past the rename
 * retries) is logged, the value stays in memory, and the write is tried again after a growing
 * pause; until then `save()` leaves it to that retry, so a long lock does not stall every
 * change. `save({ force: true })` tries at once (shutdown). Never throws: saves run from
 * timers and event handlers, where an exception ends the server.
 */
export function keptJson(file, read, { pauses = SAVE_RETRY_PAUSES, log = console.error, write = writeJsonAtomic } = {}) {
  let dirty = false;
  let failures = 0;
  let resumeAt = 0;
  let timer = null;
  const save = ({ force = false } = {}) => {
    if (!dirty) return true;
    if (!force && Date.now() < resumeAt) return false;
    clearTimeout(timer);
    timer = null;
    try {
      write(file, read());
    } catch (error) {
      failures += 1;
      const pause = pauses[Math.min(failures, pauses.length) - 1];
      resumeAt = Date.now() + pause;
      log(`[workboard] Could not save ${file} (${error?.code || error?.message || error}), failure ${failures}: kept in memory, trying again in ${pause / 1000} s.`);
      timer = setTimeout(() => save({ force: true }), pause);
      timer.unref?.();
      return false;
    }
    dirty = false;
    if (failures) log(`[workboard] Saved ${file} again after ${failures} failed ${failures === 1 ? 'try' : 'tries'}.`);
    failures = 0;
    resumeAt = 0;
    return true;
  };
  return {
    changed() {
      dirty = true;
    },
    save,
    get failures() {
      return failures;
    },
    get pending() {
      return dirty;
    },
  };
}

/** A program of Windows itself, by full path when it is there: a server started with a trimmed PATH may not find it by name. */
export function windowsExe(...parts) {
  const full = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', ...parts);
  return fs.existsSync(full) ? full : parts[parts.length - 1];
}

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Objects merge key by key, everything else (arrays included) is replaced. */
export function deepMerge(base, patch) {
  if (!isPlain(patch)) return patch === undefined ? base : patch;
  const out = isPlain(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    out[key] = isPlain(value) ? deepMerge(out[key], value) : value;
  }
  return out;
}

export function debounce(fn, ms) {
  let timer = null;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, ms);
  };
  wrapped.flush = (...args) => {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    fn(...args);
  };
  wrapped.cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  return wrapped;
}

/** A path as the user reads it: relative to the run's folder when it lives inside it. */
export function relPath(cwd, file) {
  if (!file) return '';
  const value = String(file);
  if (!cwd) return value;
  const rel = path.relative(cwd, value);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return value;
  return rel.replace(/\\/g, '/');
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const fail = (status, message) => {
  throw new HttpError(status, message);
};
