// What agents changed in a folder git does not track, rebuilt from Claude Code's own records.
//
// Every Edit and Write a Claude Code session makes goes into the session's transcript with
// the file's path, the change as hunks, and in most cases the whole file as it was before.
// In a folder without git that is the only record of what a file looked like before the
// agents touched it, so the board's diff for such a folder is rebuilt from it, and git
// compares the two versions.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { paths } from './paths.mjs';

/** Lines of context that show a whole file. */
export const FULL_CONTEXT = 100_000;
const PATCH_LIMIT = 600_000;

/** Claude Code keeps a session's transcript in a folder named after the folder the session ran in. */
function transcriptOf(id, cwd) {
  const projects = path.join(paths.claudeConfig, 'projects');
  const direct = cwd ? path.join(projects, cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`) : null;
  if (direct && fs.existsSync(direct)) return direct;
  try {
    for (const name of fs.readdirSync(projects)) {
      const file = path.join(projects, name, `${id}.jsonl`);
      if (fs.existsSync(file)) return file;
    }
  } catch {}
  return null;
}

/**
 * Every file edit the sessions recorded, oldest first, by file.
 * @param sessions [{ id, cwd, since }]  since: entries older than this (ms) are left out; a forked
 *                                       session starts with a copy of the history it came from
 */
async function editsOf(sessions) {
  const byFile = new Map();
  const seen = new Set();
  for (const s of sessions) {
    if (!s?.id || seen.has(s.id)) continue;
    seen.add(s.id);
    const file = transcriptOf(s.id, s.cwd);
    if (!file) continue;
    const lines = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!line.includes('"toolUseResult"') || !line.includes('"filePath"')) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      const r = entry.toolUseResult;
      const at = Date.parse(entry.timestamp) || 0;
      if (!r || typeof r !== 'object' || typeof r.filePath !== 'string' || at < (s.since || 0)) continue;
      // Edit, Write and MultiEdit carry hunks; a read or a search does not.
      if (!('structuredPatch' in r)) continue;
      const original = typeof r.originalFile === 'string' ? r.originalFile : typeof r.originalFileContents === 'string' ? r.originalFileContents : null;
      const abs = path.resolve(r.filePath);
      const key = abs.toLowerCase();
      if (!byFile.has(key)) byFile.set(key, []);
      byFile.get(key).push({ at, file: abs, created: r.type === 'create', original, hunks: Array.isArray(r.structuredPatch) ? r.structuredPatch : null });
    }
  }
  for (const list of byFile.values()) list.sort((a, b) => a.at - b.at);
  return byFile;
}

const same = (a, b) => a === b || a.replace(/\r$/, '') === b.replace(/\r$/, '');

/** Take one recorded change back out of a text. Null when the text is not what the change left. */
function unapply(text, hunks) {
  if (!Array.isArray(hunks)) return null;
  const lines = text.split('\n');
  for (const hunk of [...hunks].sort((a, b) => b.newStart - a.newStart)) {
    const body = (hunk.lines || []).filter((l) => typeof l === 'string' && !l.startsWith('\\'));
    const after = body.filter((l) => l[0] !== '-').map((l) => l.slice(1));
    const before = body.filter((l) => l[0] !== '+').map((l) => l.slice(1));
    // In a hunk whose new side is empty, newStart is the line it follows.
    const at = after.length ? hunk.newStart - 1 : hunk.newStart;
    if (!(at >= 0)) return null;
    for (let i = 0; i < after.length; i += 1) {
      if (lines[at + i] === undefined || !same(lines[at + i], after[i])) return null;
    }
    lines.splice(at, after.length, ...before);
  }
  return lines.join('\n');
}

/**
 * The content a file had before the first recorded change: undefined when that cannot be
 * known, null when the file did not exist yet.
 */
export function baselineOf(list, current) {
  const first = list[0];
  if (!first) return undefined;
  if (first.original !== null) return first.original;
  if (first.created) return null;
  // The first record did not keep the whole file. Start from the next whole copy (or the file
  // as it is now) and take the changes before it back out, newest first.
  let k = list.findIndex((e, i) => i > 0 && e.original !== null);
  let text = k > 0 ? list[k].original : current;
  if (k < 0) k = list.length;
  if (typeof text !== 'string') return undefined;
  for (let i = k - 1; i >= 0; i -= 1) {
    text = unapply(text, list[i].hunks);
    if (text === null) return undefined;
  }
  return text;
}

/** What these sessions changed under `root`: each file before the first change, and as it is now. */
async function changesOf(root, sessions) {
  const base = path.resolve(root);
  const entries = [];
  const unknown = [];
  for (const list of (await editsOf(sessions)).values()) {
    const rel = path.relative(base, list[0].file);
    // Outside the project (scratch files the agents wrote to a temp folder): not part of the change.
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    let now = null;
    try {
      now = fs.readFileSync(list[0].file, 'utf8');
    } catch {}
    const before = baselineOf(list, now);
    const name = rel.split(path.sep).join('/');
    if (before === undefined) unknown.push(name);
    else entries.push({ path: name, before, after: now });
  }
  return { entries, unknown };
}

function runGit(args, cwd) {
  return new Promise((resolve) => {
    // Exit code 1 only means that there are differences: the patch is in stdout either way.
    execFile('git', args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => resolve(String(stdout || '').replace(/\s+$/, '')));
  });
}

/** Files and line counts read off a patch. */
function countFiles(patch) {
  const files = [];
  let current = null;
  let inHunk = false;
  for (const line of patch.split('\n')) {
    const head = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (head) {
      current = { path: head[2], added: 0, removed: 0 };
      files.push(current);
      inHunk = false;
      continue;
    }
    if (!current) continue;
    if (line.startsWith('@@')) inHunk = true;
    else if (inHunk) {
      if (line[0] === '+') current.added += 1;
      else if (line[0] === '-') current.removed += 1;
    } else if (line.startsWith('new file mode')) current.isNew = true;
    else if (line.startsWith('deleted file mode')) current.deleted = true;
    else if (line.startsWith('Binary files')) current.binary = true;
  }
  return files;
}

/**
 * Compare contents that are in no repository the way `git diff` shows a change. Each entry is a
 * file with `before` and `after` contents (null: not there on that side). They are written into
 * two scratch folders, a/ and b/, so the patch names every file a/<path> and b/<path>.
 */
export async function diffTexts(entries, { context = 3 } = {}) {
  const root = path.join(os.tmpdir(), `workboard-cmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    for (const side of ['a', 'b']) fs.mkdirSync(path.join(root, side), { recursive: true });
    for (const e of entries) {
      for (const [side, text] of [
        ['a', e.before],
        ['b', e.after],
      ]) {
        if (typeof text !== 'string') continue;
        const file = path.join(root, side, e.path);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      }
    }
    // --ignore-cr-at-eol: a file recorded with other line endings than it has on disk is not "all changed".
    const raw = await runGit(['-c', 'core.quotepath=false', '-c', 'core.autocrlf=false', 'diff', '--no-index', '--no-color', '--no-prefix', '--no-renames', '--ignore-cr-at-eol', `-U${context}`, 'a', 'b'], root);
    // A file on one side only is named from that side twice ("diff --git b/x b/x"): write every
    // header the usual way, a/<path> b/<path>. Both halves hold the same path, which gives its length.
    const patch = raw
      .split('\n')
      .map((line) => {
        const rest = line.startsWith('diff --git ') ? line.slice(11) : null;
        const n = rest && !rest.startsWith('"') ? (rest.length - 5) / 2 : 0;
        if (!Number.isInteger(n) || n < 1) return line;
        const name = rest.slice(2, 2 + n);
        return `diff --git a/${name} b/${name}`;
      })
      .join('\n');
    const files = countFiles(patch);
    const truncated = patch.length > PATCH_LIMIT;
    return {
      files,
      added: files.reduce((n, f) => n + f.added, 0),
      removed: files.reduce((n, f) => n + f.removed, 0),
      patch: truncated ? `${patch.slice(0, PATCH_LIMIT)}\n… (đã cắt bớt, mở thư mục để xem đầy đủ)` : patch,
      truncated,
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/**
 * The diff of what these runs changed in a folder git does not track: for each file the agents
 * edited, its content before their first edit (from the transcripts) against the file now.
 * `files` are the paths the tasks reported; one without a usable record (changed by a shell
 * command, or recorded without its earlier content) is listed with no content.
 */
export async function historyDiff(root, runs, files = [], { full = false } = {}) {
  const starts = runs.map((r) => Date.parse(r.startedAt)).filter(Number.isFinite);
  const since = starts.length ? Math.min(...starts) - 2000 : 0;
  const sessions = runs.filter((r) => r.sessionId).map((r) => ({ id: r.sessionId, cwd: r.cwd || root, since }));
  const { entries, unknown } = await changesOf(root, sessions);
  const diff = entries.length ? await diffTexts(entries, { context: full ? FULL_CONTEXT : 3 }) : { files: [], added: 0, removed: 0, patch: '' };
  const covered = new Set(entries.map((e) => e.path.toLowerCase()));
  const extra = new Map();
  for (const f of [...unknown, ...files.map((x) => String(x).split('\\').join('/'))]) {
    const k = f.toLowerCase();
    if (f && !covered.has(k) && !extra.has(k) && !path.isAbsolute(f) && !f.startsWith('../')) extra.set(k, f);
  }
  return {
    ...diff,
    files: [...diff.files, ...[...extra.values()].map((f) => ({ path: f, added: 0, removed: 0, unknown: true }))],
    inplace: true,
    noGit: true,
    history: true,
    unknown: extra.size,
  };
}
