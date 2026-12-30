// Git helpers: a mission works on its own branch in its own worktree, so the
// user's checkout is untouched until they merge.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sleep } from './util.mjs';

function git(args, cwd, { input, env } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = execFile(
        'git',
        // File names as they are: git would otherwise write "Tài liệu.md" in a coded form that no command takes back.
        ['-c', 'core.quotepath=off', ...args],
        { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', ...(env ? { env: { ...process.env, ...env } } : {}) },
        (error, stdout, stderr) => {
          resolve({ ok: !error, stdout: (stdout || '').replace(/\s+$/, ''), stderr: (stderr || '').trim() });
        },
      );
    } catch (error) {
      // It could not even be started (a command line too long for Windows, for one): a failed command
      // like any other. Every caller looks at `ok`; none expects git to throw.
      resolve({ ok: false, stdout: '', stderr: error.message });
      return;
    }
    if (input !== undefined) {
      // git may be done before it has read everything. What it says itself is the answer, not the broken pipe.
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}

// Windows takes a command line of 32,767 characters at most, and an agent that merged another branch
// has thousands of paths to ask about. `git add` and `git commit` read such a list from their input;
// `git diff` and `git ls-files` cannot, so they are asked in groups that each fit on a line.
const LINE_ROOM = 24_000;

/** Paths in groups that each fit on one command line. No path at all is one empty group: git is then not limited to any. */
function inGroups(files) {
  const groups = [[]];
  let size = 0;
  for (const file of files) {
    // A space before it, and the quotes it may need.
    const cost = file.length + 3;
    if (groups.at(-1).length && size + cost > LINE_ROOM) {
      groups.push([]);
      size = 0;
    }
    groups.at(-1).push(file);
    size += cost;
  }
  return groups;
}

/**
 * One git command over a list of paths of any length. What the groups print is put together.
 * @param o.enough  stop asking once this many characters have come
 */
async function overPaths(args, files, dir, { joint = '\n', enough = Infinity } = {}) {
  let stdout = '';
  for (const group of inGroups(files)) {
    const res = await git([...args, ...(group.length ? ['--', ...group] : [])], dir);
    if (!res.ok) return res;
    if (res.stdout) stdout += (stdout ? joint : '') + res.stdout;
    if (stdout.length > enough) break;
  }
  return { ok: true, stdout, stderr: '' };
}

// Commits made by Workboard must not fail on a machine with no git identity.
const IDENTITY = ['-c', 'user.name=Workboard', '-c', 'user.email=workboard@localhost'];

/** Where Git for Windows puts itself: a board started before it was installed does not have it on its PATH yet. */
const usualPlaces = () =>
  process.platform === 'win32' ? [[process.env.ProgramFiles, 'Git'], [process.env.LOCALAPPDATA, 'Programs', 'Git']].filter(([root]) => root).map((parts) => path.join(...parts, 'cmd')) : [];
const askVersion = async () => /\d+(?:\.\d+)+/.exec((await git(['--version'])).stdout)?.[0] || null;
let version = null;

/** Why the team cannot work with the git of this machine, or null when it can. */
export function lack() {
  if (!version) return 'Máy này chưa có Git';
  const [major, minor] = version.split('.').map(Number);
  return major > 2 || (major === 2 && minor >= 26) ? null : `Git trên máy này là bản ${version}, cũ quá`;
}

/** Look for git, again and again until there is one that will do. */
export async function findGit() {
  if (!lack()) return;
  version = await askVersion();
  const dir = lack() && usualPlaces().find((place) => fs.existsSync(path.join(place, 'git.exe')));
  const line = process.env.PATH || '';
  if (!dir || line.startsWith(dir)) return;
  // For the agents as well: they run git themselves.
  process.env.PATH = `${dir}${path.delimiter}${line}`;
  version = await askVersion();
}

export async function isRepo(dir) {
  if (!dir || !fs.existsSync(dir)) return false;
  const res = await git(['rev-parse', '--is-inside-work-tree'], dir);
  return res.ok && res.stdout === 'true';
}

export async function head(dir) {
  const sha = await git(['rev-parse', 'HEAD'], dir);
  if (!sha.ok) return null;
  const branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir);
  return { sha: sha.stdout, branch: branch.ok ? branch.stdout : 'HEAD' };
}

export async function repoInfo(dir) {
  if (!(await isRepo(dir))) return { isGit: false };
  const at = await head(dir);
  const status = await git(['status', '--porcelain'], dir);
  return {
    isGit: true,
    branch: at?.branch || null,
    head: at?.sha?.slice(0, 8) || null,
    sha: at?.sha || null,
    hasCommits: Boolean(at),
    dirty: status.ok ? status.stdout.split('\n').filter(Boolean).length : 0,
  };
}

export async function createWorktree(repo, target, branch, fromSha) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const res = await git(['worktree', 'add', '-b', branch, target, fromSha], repo);
  return res.ok ? { ok: true } : { ok: false, error: res.stderr || res.stdout || 'git worktree add thất bại' };
}

/**
 * Copy the project's untracked Claude Code setup (.claude: settings, skills, agents, hooks)
 * into a fresh worktree, so workers there have the same tools as in the main checkout.
 */
export async function carryClaudeDir(repo, target) {
  const source = path.join(repo, '.claude');
  const dest = path.join(target, '.claude');
  if (!fs.existsSync(source) || fs.existsSync(dest)) return false;
  const skip = new Set(['worktrees', 'tmp', 'projects', 'sessions', 'cache', 'file-history', 'shell-snapshots']);
  try {
    fs.cpSync(source, dest, {
      recursive: true,
      filter: (src) => !skip.has(path.basename(src)),
    });
    return true;
  } catch {
    return false;
  }
}

const cleanRel = (name) =>
  String(name || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.?\/+/, '')
    .replace(/\/+$/, '');

const ENV_TEMPLATES = ['.env.example', '.env.sample', '.env.template'];
function isRealEnvFile(rel) {
  const base = path.posix.basename(rel).toLowerCase();
  if (ENV_TEMPLATES.includes(base)) return false;
  return base === '.env' || base.startsWith('.env.');
}

/**
 * A worktree starts without the folders git does not track, and without installed
 * dependencies no test can run there. So those folders are linked in from the
 * user's checkout instead of copied (they can be gigabytes). Only a folder git
 * ignores is linked: an ignored link can never be committed, stashed or merged.
 * @returns the names that were linked
 */
export async function linkShared(repo, target, names = [], { gitDir = null, envMode = 'copy' } = {}) {
  const linked = [];
  for (const name of names) {
    const rel = cleanRel(name);
    if (!rel || rel.split('/').includes('..')) continue;
    const source = path.join(repo, rel);
    const dest = path.join(target, rel);
    let kind;
    try {
      kind = fs.statSync(source);
    } catch {
      continue;
    }
    let present = true;
    try {
      fs.lstatSync(dest);
    } catch {
      present = false;
    }
    if (present) continue;
    // For a folder without git, the ignore rules are those of Workboard's private repository for it.
    const ignored = await git(['check-ignore', '-q', rel], repo, gitDir ? { env: { GIT_DIR: gitDir, GIT_WORK_TREE: repo } } : {});
    if (!ignored.ok) continue;
    // A small file git ignores (local settings such as .env) is copied: without it the project
    // often cannot run its tests. Being ignored, the copy can never be committed or handed back.
    if (kind.isFile()) {
      if (isRealEnvFile(rel) && envMode !== 'copy') {
        if (envMode === 'none') continue;
        if (envMode === 'example') {
          const dir = path.posix.dirname(rel);
          const candidateDir = dir === '.' ? repo : path.join(repo, dir);
          let copiedTemplate = false;
          for (const tpl of ENV_TEMPLATES) {
            const tplSource = path.join(candidateDir, tpl);
            let tplStat;
            try {
              tplStat = fs.statSync(tplSource);
            } catch {
              continue;
            }
            if (!tplStat.isFile() || tplStat.size > 1024 * 1024) continue;
            try {
              fs.mkdirSync(path.dirname(dest), { recursive: true });
              fs.copyFileSync(tplSource, dest);
              linked.push(rel);
              copiedTemplate = true;
            } catch {}
            break;
          }
          void copiedTemplate;
          continue;
        }
      }
      if (kind.size > 1024 * 1024) continue;
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(source, dest);
        linked.push(rel);
      } catch {}
      continue;
    }
    if (!kind.isDirectory()) continue;
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      // A junction needs no special rights on Windows; elsewhere a plain directory symlink does.
      fs.symlinkSync(source, dest, process.platform === 'win32' ? 'junction' : 'dir');
      linked.push(rel);
    } catch {}
  }
  return linked;
}

const isLink = (file) => {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
};

function dropLink(file) {
  try {
    fs.unlinkSync(file);
  } catch {
    try {
      fs.rmdirSync(file);
    } catch {}
  }
}

/**
 * Take links out of a folder that is about to be deleted, so that nothing ever
 * deletes through a link into the user's own files. The named links go first;
 * then the top two levels are swept for any other link.
 * @returns how many links were removed
 */
export function unlinkShared(target, names = []) {
  let removed = 0;
  for (const name of names) {
    const dest = path.join(target, cleanRel(name));
    if (isLink(dest)) {
      dropLink(dest);
      removed += 1;
    }
  }
  const sweep = (dir, depth) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink() || isLink(full)) {
        dropLink(full);
        removed += 1;
      } else if (depth > 0 && entry.isDirectory() && entry.name !== '.git') sweep(full, depth - 1);
    }
  };
  sweep(target, 2);
  return removed;
}

/** Folders this server has set up and not removed again: never cleared away for being in the way. */
const standing = new Set();

/** Remove a worktree and its branch. Windows may hold a file handle for a moment, so retry. */
export async function removeWorktree(repo, target, branch, links = []) {
  let error = null;
  standing.delete(target);
  if (fs.existsSync(target)) unlinkShared(target, links);
  // Forced twice, and also when the folder is gone: git keeps a folder locked in its list until it is set
  // up, so one whose server was stopped meanwhile would stay there, and its branch taken, for good.
  const res = await git(['worktree', 'remove', '-f', '-f', target], repo);
  if (!res.ok && fs.existsSync(target)) {
    error = res.stderr || res.stdout;
    for (let attempt = 0; attempt < 6 && fs.existsSync(target); attempt += 1) {
      try {
        fs.rmSync(target, { recursive: true, force: true, maxRetries: 2 });
        error = null;
      } catch (e) {
        error = e.message;
        await sleep(400);
      }
    }
  }
  await git(['worktree', 'prune'], repo);
  if (branch) await git(['branch', '-D', branch], repo);
  return { ok: !fs.existsSync(target), error };
}

/** Commit everything in a worktree. Returns the new HEAD, or the old one when nothing changed. */
export async function commitAll(dir, message) {
  const added = await git(['add', '-A'], dir);
  // Nothing is staged when one file cannot be read (another program holds it): that must not pass for "nothing changed".
  if (!added.ok) return { ok: false, error: added.stderr || added.stdout };
  const staged = await git(['diff', '--cached', '--quiet'], dir);
  if (!staged.ok) {
    const res = await git([...IDENTITY, 'commit', '-m', message, '--no-verify'], dir);
    if (!res.ok) return { ok: false, error: res.stderr || res.stdout };
  }
  const at = await head(dir);
  return { ok: true, sha: at?.sha || null, committed: !staged.ok };
}

function parseNumstat(text) {
  const files = [];
  for (const line of text.split('\n').filter(Boolean)) {
    const [add, del, ...rest] = line.split('\t');
    files.push({ path: rest.join('\t'), added: add === '-' ? 0 : Number(add), removed: del === '-' ? 0 : Number(del), binary: add === '-' });
  }
  return files;
}

const PATCH_LIMIT = 600_000;

/** What changed between two commits, optionally limited to some paths. `context`: lines shown around each change (a very large number shows whole files). */
export async function diffRange(dir, from, to, only = [], { context } = {}) {
  const stat = await overPaths(['diff', '--numstat', from, to], only, dir);
  const patch = await overPaths(['diff', '--patch', '--no-color', ...(context ? [`-U${context}`] : []), from, to], only, dir, { enough: PATCH_LIMIT });
  const files = stat.ok ? parseNumstat(stat.stdout) : [];
  return summarize(files, patch.ok ? patch.stdout : '');
}

/** How much changed between two commits, in numbers only: { ok, files, added, removed }. */
export async function diffNumbers(dir, from, to, only = []) {
  const stat = await overPaths(['diff', '--numstat', from, to], only, dir);
  if (!stat.ok) return { ok: false, error: stat.stderr || stat.stdout || 'git diff thất bại' };
  const { files, added, removed } = summarize(parseNumstat(stat.stdout), '');
  return { ok: true, files: files.length, added, removed };
}

/**
 * The folder as it is now against a commit (HEAD by default), optionally limited to
 * some paths. Files git does not track yet are listed too, with a preview.
 */
export async function diffWorking(dir, { base = 'HEAD', only = [], context } = {}) {
  const stat = await overPaths(['diff', base, '--numstat'], only, dir);
  const patch = await overPaths(['diff', base, '--patch', '--no-color', ...(context ? [`-U${context}`] : [])], only, dir, { enough: PATCH_LIMIT });
  const files = stat.ok ? parseNumstat(stat.stdout) : [];
  const untracked = await overPaths(['ls-files', '--others', '--exclude-standard'], only, dir);
  let extra = '';
  if (untracked.ok) {
    for (const file of untracked.stdout.split('\n').filter(Boolean).slice(0, 60)) {
      let lines = [];
      try {
        const raw = fs.readFileSync(path.join(dir, file));
        if (raw.includes(0)) {
          files.push({ path: file, added: 0, removed: 0, binary: true, isNew: true });
          continue;
        }
        lines = raw.toString('utf8').split('\n');
      } catch {
        continue;
      }
      files.push({ path: file, added: lines.length, removed: 0, isNew: true });
      extra += `diff --git a/${file} b/${file}\nnew file\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${lines.length} @@\n${lines
        .slice(0, context ? lines.length : 400)
        .map((l) => `+${l}`)
        .join('\n')}\n`;
    }
  }
  return summarize(files, (patch.ok ? patch.stdout : '') + (extra ? `\n${extra}` : ''));
}

function summarize(files, patch) {
  return {
    files,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
    patch: patch.length > PATCH_LIMIT ? `${patch.slice(0, PATCH_LIMIT)}\n… (đã cắt bớt, mở thư mục để xem đầy đủ)` : patch,
    truncated: patch.length > PATCH_LIMIT,
  };
}

/** Merge a mission branch into the branch it started from, in the user's own checkout. */
export async function mergeBranch(repo, branch, baseBranch, message) {
  const current = await git(['rev-parse', '--abbrev-ref', 'HEAD'], repo);
  if (!current.ok) return { ok: false, error: current.stderr };
  if (baseBranch && current.stdout !== baseBranch) {
    return { ok: false, error: `Repo đang ở nhánh "${current.stdout}". Hãy chuyển về "${baseBranch}" rồi gộp lại.` };
  }
  const res = await git([...IDENTITY, 'merge', '--no-ff', branch, '-m', message], repo);
  if (res.ok) return { ok: true };
  const detail = res.stderr || res.stdout;
  // Leave the checkout as it was rather than half-merged.
  await git(['merge', '--abort'], repo);
  return { ok: false, error: `Git không gộp được: ${detail.split('\n').slice(0, 6).join(' ')}` };
}

export async function branchExists(repo, branch) {
  const res = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo);
  return res.ok;
}

// ---------------------------------------------------------------- merging with care
// Rules these helpers keep: a failed merge never leaves a checkout half-merged,
// and every task's work stays on its own branch until it is safely integrated.

export async function tip(dir, ref = 'HEAD') {
  const res = await git(['rev-parse', ref], dir);
  return res.ok ? res.stdout : null;
}

export async function mergeBase(dir, a, b) {
  const res = await git(['merge-base', a, b], dir);
  return res.ok ? res.stdout : null;
}

export async function dirtyFiles(dir) {
  const res = await git(['status', '--porcelain'], dir);
  if (!res.ok) return [];
  return res.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop());
}

export async function unmerged(dir) {
  const res = await git(['diff', '--name-only', '--diff-filter=U'], dir);
  return res.ok ? res.stdout.split('\n').filter(Boolean) : [];
}

/** The files that differ between two commits. One that moved counts under both names: where it was, it is gone. */
export async function changedBetween(dir, from, to) {
  const res = await git(['diff', '--name-only', '--no-renames', from, to], dir);
  return res.ok ? res.stdout.split('\n').filter(Boolean) : [];
}

/**
 * Which of these files are in the folder just as the last commit has them, deleted ones included: somebody
 * committed them, or put them back. Null when git cannot say.
 */
export async function asCommitted(dir, files) {
  if (!files.length) return [];
  // Files that git ignores are listed too: one of those was never committed, however quiet git is about it.
  const res = await overPaths(['--no-optional-locks', '--literal-pathspecs', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignored=traditional'], files, dir, { joint: '' });
  if (!res.ok) return null;
  const open = new Set(res.stdout.split('\0').filter(Boolean).map((line) => line.slice(3)));
  return files.filter((file) => !open.has(file));
}

/** Merge `ref` into the branch checked out in `dir`. On a conflict the checkout is put back exactly as it was. */
export async function mergeClean(dir, ref, message) {
  const res = await git([...IDENTITY, 'merge', '--no-ff', '-m', message, ref], dir);
  if (res.ok) return { ok: true, sha: await tip(dir) };
  const conflicts = await unmerged(dir);
  await git(['merge', '--abort'], dir);
  return { ok: false, conflicts, error: (res.stderr || res.stdout).split('\n').slice(0, 6).join(' ') };
}

/** Merge `ref` but stop before committing; on a conflict the markers stay in the files to be resolved. */
export async function mergeOpen(dir, ref) {
  const res = await git([...IDENTITY, 'merge', '--no-ff', '--no-commit', ref], dir);
  const conflicts = await unmerged(dir);
  return { clean: res.ok && !conflicts.length, conflicts, error: res.ok ? null : (res.stderr || res.stdout).split('\n').slice(0, 6).join(' ') };
}

export async function abortMerge(dir) {
  await git(['merge', '--abort'], dir);
}

/** Finish a merge that was left open: stage everything and commit. */
export async function concludeMerge(dir, message) {
  await git(['add', '-A'], dir);
  const res = await git([...IDENTITY, 'commit', '--no-verify', '-m', message], dir);
  return res.ok ? { ok: true, sha: await tip(dir) } : { ok: false, error: res.stderr || res.stdout };
}

/** Files that still carry conflict markers. */
export function markersIn(dir, files) {
  const left = [];
  for (const file of files) {
    try {
      const text = fs.readFileSync(path.join(dir, file), 'utf8');
      if (/^(<{7}|>{7}) /m.test(text) || /^={7}\s*$/m.test(text)) left.push(file);
    } catch {}
  }
  return left;
}

/** The lines a change added to one file. */
async function addedLines(dir, from, to, file) {
  const res = await git(['diff', '-U0', '--no-color', from, to, '--', file], dir);
  const lines = new Set();
  if (!res.ok) return lines;
  for (const line of res.stdout.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) lines.add(line.slice(1).trim());
  }
  return lines;
}

/**
 * After a conflict was resolved by hand or by an agent: is the code each side added
 * still there? For every file, counts each side's added lines and how many are gone.
 */
export async function lossCheck(dir, { base, ours, theirs, files }) {
  const report = [];
  for (const file of files) {
    let merged = null;
    try {
      merged = fs.readFileSync(path.join(dir, file), 'utf8');
    } catch {}
    if (merged === null) {
      report.push({ file, deleted: true, suspicious: true });
      continue;
    }
    const present = new Set(merged.split('\n').map((line) => line.trim()));
    const side = async (to) => {
      const meaningful = [...(await addedLines(dir, base, to, file))].filter((line) => line.length >= 4);
      const missing = meaningful.filter((line) => !present.has(line));
      return { added: meaningful.length, missing: missing.length, sample: missing.slice(0, 3) };
    };
    const mine = await side(ours);
    const other = await side(theirs);
    const lost = (s) => s.missing >= 3 && s.missing / Math.max(1, s.added) > 0.3;
    report.push({ file, ours: mine, theirs: other, suspicious: lost(mine) || lost(other) });
  }
  return report;
}

export async function deleteBranch(repo, branch) {
  await git(['branch', '-D', branch], repo);
}

// ---------------------------------------------------------------- a line of work's own branch

/** Create a branch at a commit without checking it out. */
export async function createBranch(repo, branch, at) {
  const res = await git(['branch', branch, at], repo);
  return res.ok ? { ok: true } : { ok: false, error: res.stderr || res.stdout };
}

/** True when everything on `ref` is already contained in `into`. */
export async function isAncestor(repo, ref, into) {
  const res = await git(['merge-base', '--is-ancestor', ref, into], repo);
  return res.ok;
}

/**
 * Move a branch that is checked out nowhere to a commit that already contains it.
 * Refuses anything that is not a fast-forward, so no commit can be dropped.
 */
export async function fastForward(repo, branch, to) {
  const current = await tip(repo, `refs/heads/${branch}`);
  if (!current) return { ok: false, error: `Không có nhánh ${branch}.` };
  if (current === to) return { ok: true, sha: to };
  if (!(await isAncestor(repo, current, to))) return { ok: false, error: `Nhánh ${branch} đã có thay đổi khác, không thể tiến thẳng.` };
  // Somebody has the branch checked out: moving the ref under them would leave their
  // files behind it. Let git move the checkout too; it refuses when their edits are in the way.
  const holder = await checkedOutAt(repo, branch);
  if (holder) {
    const res = await git(['merge', '--ff-only', to], holder);
    return res.ok ? { ok: true, sha: to } : { ok: false, error: `Nhánh ${branch} đang được mở ở ${holder} và có thay đổi chưa commit cản đường: ${(res.stderr || res.stdout).split('\n').slice(0, 3).join(' ')}` };
  }
  const res = await git(['update-ref', `refs/heads/${branch}`, to, current], repo);
  return res.ok ? { ok: true, sha: to } : { ok: false, error: res.stderr || res.stdout };
}

/** The folder where a branch is checked out (the main checkout or a worktree), or null. */
export async function checkedOutAt(repo, branch) {
  const res = await git(['worktree', 'list', '--porcelain'], repo);
  if (!res.ok) return null;
  let dir = null;
  for (const line of res.stdout.split('\n')) {
    if (line.startsWith('worktree ')) dir = line.slice(9).trim();
    else if (line.trim() === `branch refs/heads/${branch}`) return dir;
  }
  return null;
}

/** The address of a remote, or null when the repo has none of that name. */
export async function remoteUrl(repo, name = 'origin') {
  const res = await git(['remote', 'get-url', name], repo);
  return res.ok && res.stdout ? res.stdout : null;
}

/** Publish a branch. Only ever called from a button the user pressed. */
export async function push(repo, branch, remote = 'origin') {
  const res = await git(['push', '--set-upstream', remote, `refs/heads/${branch}:refs/heads/${branch}`], repo);
  return res.ok ? { ok: true } : { ok: false, error: (res.stderr || res.stdout).split('\n').slice(-6).join(' ') };
}

/** Where a pull request for a branch can be opened, for the hosts whose address says so. */
export function compareUrl(remote, base, branch) {
  const m = /^(?:https?:\/\/|git@|ssh:\/\/git@)([^/:]+)[/:](.+?)(?:\.git)?\/?$/.exec(String(remote || '').trim());
  if (!m) return null;
  const [, host, repoPath] = m;
  const enc = (s) => encodeURIComponent(s).replace(/%2F/g, '/');
  if (/github/i.test(host)) return `https://${host}/${repoPath}/compare/${enc(base)}...${enc(branch)}?expand=1`;
  if (/gitlab/i.test(host)) return `https://${host}/${repoPath}/-/merge_requests/new?merge_request[source_branch]=${enc(branch)}&merge_request[target_branch]=${enc(base)}`;
  if (/bitbucket/i.test(host)) return `https://${host}/${repoPath}/pull-requests/new?source=${enc(branch)}&dest=${enc(base)}`;
  return null;
}

// Windows takes a path of 259 characters at most, unless git is told otherwise, and one file of the
// project that would be longer makes git refuse the whole folder.
const LONGEST_PATH = 259;
const TOO_LONG = /Filename too long/i;

/** How long the path of a folder may be so that every file of this commit fits below it. */
export async function roomFor(repo, sha) {
  if (process.platform !== 'win32') return Infinity;
  if ((await git(['config', '--type=bool', 'core.longpaths'], repo)).stdout === 'true') return Infinity;
  const { stdout } = await git(['ls-tree', '-r', '-z', '--name-only', sha], repo);
  return LONGEST_PATH - 1 - stdout.split('\0').reduce((most, name) => Math.max(most, name.length), 0);
}

/**
 * Create a worktree on `branch`, resetting the branch if a stale one of that name is left over. Whoever
 * calls this knows of nobody who worked at `target`: a folder that stands there is one an earlier server was
 * still setting up when it was stopped, or one that could not be deleted in its time, and is cleared away.
 * @param links  names that may be linked into it (see linkShared), so that nothing is deleted through them
 */
export async function createWorktreeAt(repo, target, branch, from, links = []) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  let res;
  // Several members start in the same instant, and git reads its list of worktrees while another one
  // is still being written to it. That passes by itself.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt) await sleep(300 * attempt);
    await git(['worktree', 'prune'], repo);
    // Quietly: the lines of its progress would hide the reason when it fails.
    res = await git(['worktree', 'add', '-q', '-B', branch, target, from], repo);
    if (res.ok || TOO_LONG.test(res.stderr)) break;
    if (!standing.has(target)) await removeWorktree(repo, target, null, links);
    else if (fs.existsSync(target)) break;
  }
  if (res.ok) {
    standing.add(target);
    return { ok: true };
  }
  const said = res.stderr || res.stdout || 'git worktree add thất bại';
  return { ok: false, error: TOO_LONG.test(said) ? `có tệp mà đường dẫn dài quá ${LONGEST_PATH} ký tự, git trên Windows không nhận. Cho phép bằng lệnh: git config --global core.longpaths true` : said };
}

/** How many commits `ref` has that `base` does not. Null when git could not say: that must not pass for "none". */
export async function aheadCount(dir, base, ref) {
  const res = await git(['rev-list', '--count', `${base}..${ref}`], dir);
  return res.ok ? Number(res.stdout) || 0 : null;
}

/** Whether `branch` holds changes that `into` does not have. When git cannot say, yes: a branch too many is better than work lost. */
export async function holdsOwnWork(repo, into, branch) {
  if (!(await branchExists(repo, branch))) return false;
  const base = await mergeBase(repo, into, branch);
  if (!base) return true;
  // Commits do not tell: bringing a branch up to date leaves a merge commit on it even when nobody worked there.
  return !(await git(['diff', '--quiet', base, branch], repo)).ok;
}

/**
 * Merge into an integration folder that nobody edits by hand. If stray files there
 * are in the way, they are put in a git stash (never deleted) and the merge is retried.
 */
export async function mergeInto(dir, ref, message) {
  let res = await mergeClean(dir, ref, message);
  if (!res.ok && !res.conflicts.length && /would be overwritten|local changes|untracked working tree/i.test(res.error || '')) {
    const stash = await git(['stash', 'push', '--include-untracked', '-m', 'workboard: thay đổi ngoài luồng trong thư mục tích hợp'], dir);
    if (stash.ok) {
      res = await mergeClean(dir, ref, message);
      res.stashed = true;
    }
  }
  return res;
}

/** Put anything uncommitted in a folder into a stash, so removing the folder loses nothing. */
export async function stashStrays(dir, note) {
  if (!(await dirtyFiles(dir)).length) return false;
  const res = await git(['stash', 'push', '--include-untracked', '-m', note], dir);
  return res.ok;
}

// ---------------------------------------------------------------- handing work over into the project folder
//
// For someone who works on one branch and reviews in their own editor: the team still
// works on branches of its own, but what it hands over is put into the project folder
// as plain edits, the way an editor leaves them. Three rules keep that safe:
// the folder is read through a private copy of the index (nothing of the user's is
// staged, stashed or reset), the team starts from the folder as it really is (committed
// or not), and the hand-over is all or nothing: a file that is no longer what the team
// merged against stops it before anything is written.

const BIG_UNTRACKED = 5 * 1024 * 1024;
const scratch = (kind) => path.join(os.tmpdir(), `workboard-${kind}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

/**
 * The project folder exactly as it is now, committed or not, as a commit that sits on no
 * branch. Nothing in the folder or in its index changes. `parent` is the commit or the
 * earlier snapshot this one follows; when the folder is identical to it, it is returned
 * as it is. Files git ignores are left out, and so are very large files git does not track.
 */
export async function snapshot(repo, parent = null, { tree = null } = {}) {
  // `tree`: `repo` is Workboard's private repository for that folder, which is not a git repository.
  if (tree) return snapshotTree(repo, tree, parent);
  const at = await tip(repo);
  if (!at) return null;
  const from = parent || at;
  const real = await git(['rev-parse', '--git-path', 'index'], repo);
  const tmp = scratch('index');
  const env = { GIT_INDEX_FILE: tmp };
  try {
    // A copy of the real index keeps what git already knows about each file, so only
    // the files that changed are read again.
    let seeded = false;
    try {
      fs.copyFileSync(path.resolve(repo, real.stdout), tmp);
      seeded = true;
    } catch {}
    if (!seeded && !(await git(['read-tree', at], repo, { env })).ok) return null;
    if (!(await git(['add', '-u'], repo, { env })).ok) return null;
    const others = await git(['ls-files', '--others', '--exclude-standard', '-z'], repo, { env });
    let skipped = 0;
    if (others.ok && others.stdout) {
      const keep = [];
      for (const file of others.stdout.split('\0').filter(Boolean)) {
        let size;
        try {
          size = fs.statSync(path.join(repo, file)).size;
        } catch {
          continue;
        }
        if (size > BIG_UNTRACKED) skipped += 1;
        else keep.push(file);
      }
      if (keep.length && !(await git(['add', '--pathspec-from-file=-', '--pathspec-file-nul'], repo, { env, input: keep.join('\0') })).ok) return null;
    }
    const tree = await git(['write-tree'], repo, { env });
    if (!tree.ok) return null;
    const before = await git(['rev-parse', `${from}^{tree}`], repo);
    if (before.ok && before.stdout === tree.stdout) return { sha: from, changed: false, skipped };
    const commit = await git([...IDENTITY, 'commit-tree', tree.stdout, '-p', from, '-m', 'workboard: thư mục dự án'], repo);
    return commit.ok ? { sha: commit.stdout, changed: true, skipped } : null;
  } finally {
    for (const file of [tmp, `${tmp}.lock`]) fs.rmSync(file, { force: true });
  }
}

/**
 * Put the difference between two commits into the folder as uncommitted edits (or take
 * it out again with `reverse`). All or nothing: git first checks that every file is
 * exactly what the difference expects, and writes nothing when one is not. The index
 * is not touched. The patch goes through a file, so no byte of it passes through text.
 * @param o.only  just these files of the difference; left out, all of it
 */
export async function applyDiff(repo, from, to, { reverse = false, tree = null, only = null } = {}) {
  if (only && !only.length) return { ok: true, empty: true };
  const file = scratch('patch');
  const part = `${file}.part`;
  try {
    for (const group of inGroups(only || [])) {
      const made = await git(['--literal-pathspecs', 'diff', '--binary', '--full-index', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', `--output=${part}`, from, to, ...(group.length ? ['--', ...group] : [])], repo);
      if (!made.ok) return { ok: false, error: made.stderr || 'git diff thất bại' };
      if (fs.existsSync(part)) fs.appendFileSync(file, fs.readFileSync(part));
    }
    if (!fs.existsSync(file) || !fs.statSync(file).size) return { ok: true, empty: true };
    const flags = ['--whitespace=nowarn', ...(reverse ? ['-R'] : [])];
    const brief = (res) => (res.stderr || res.stdout).split('\n').slice(0, 6).join(' ');
    // For a private repository the patch goes into its folder, byte for byte (no line-ending conversion).
    const apply = tree ? ['-c', 'core.autocrlf=false', 'apply'] : ['apply'];
    const where = tree || repo;
    const check = await git([...apply, '--check', ...flags, file], where);
    if (!check.ok) return { ok: false, error: brief(check) };
    const done = await git([...apply, ...flags, file], where);
    return done.ok ? { ok: true } : { ok: false, error: brief(done) };
  } finally {
    for (const each of [file, part]) fs.rmSync(each, { force: true });
  }
}

/** Keep a commit alive under a name that is not a branch, so it shows up nowhere but can be brought back. */
export async function keepRef(repo, name, sha) {
  return (await git(['update-ref', name, sha], repo)).ok;
}

export async function dropRef(repo, name) {
  await git(['update-ref', '-d', name], repo);
}

/**
 * Commit exactly these paths on the branch that is checked out, as the user (their own
 * git identity, their own hooks). Whatever else is staged or edited stays as it is.
 */
export async function commitPaths(repo, files, message) {
  if (!files.length) return { ok: false, error: 'Không có tệp nào để commit.' };
  const known = await overPaths(['ls-files', '-z'], files, repo, { joint: '' });
  const tracked = new Set(known.ok ? known.stdout.split('\0').filter(Boolean) : []);
  const fresh = files.filter((file) => !tracked.has(file) && fs.existsSync(path.join(repo, file)));
  // One commit has to take every path at once, so the list goes through git's input: it has no length limit.
  const listed = ['--pathspec-from-file=-', '--pathspec-file-nul'];
  if (fresh.length) {
    const added = await git(['add', ...listed], repo, { input: fresh.join('\0') });
    if (!added.ok) return { ok: false, error: added.stderr || added.stdout };
  }
  const isFresh = new Set(fresh);
  const present = files.filter((file) => tracked.has(file) || isFresh.has(file));
  if (!present.length) return { ok: false, error: 'Các tệp này không còn thay đổi nào để commit.' };
  const res = await git(['commit', '--only', '-m', message, ...listed], repo, { input: present.join('\0') });
  if (!res.ok) return { ok: false, error: (res.stderr || res.stdout).split('\n').slice(0, 6).join(' ') };
  return { ok: true, sha: await tip(repo) };
}

// ---------------------------------------------------------------- a private repository for a folder without git
//
// A folder that is not a git repository still gets the team's safety net. Workboard keeps a
// bare repository of its own for it, outside the folder (the folder gets no .git): snapshots of
// the folder go into it, the team works on branches and worktrees of it, and the result goes
// back into the folder as plain edits, through the same hand-over as for a real repository.

// Left out of snapshots on top of the folder's own .gitignore: installed dependencies and caches.
const SHADOW_EXCLUDE = ['node_modules/', 'bower_components/', 'vendor/', '.venv/', 'venv/', '__pycache__/', '.cache/', '.parcel-cache/', '.turbo/', '.next/', '.nuxt/', '.svelte-kit/', '.env', '.env.local', '*.log', '.DS_Store', 'Thumbs.db'];

/** Make sure the private repository exists, with its ignore rules. Returns its path, or null. */
export async function ensureShadow(gitDir) {
  if (!fs.existsSync(path.join(gitDir, 'HEAD'))) {
    fs.mkdirSync(path.dirname(gitDir), { recursive: true });
    if (!(await git(['init', '--bare', '--quiet', gitDir], path.dirname(gitDir))).ok) return null;
    // Byte for byte: what goes back into the folder must be exactly what the agents wrote.
    await git(['config', 'core.autocrlf', 'false'], gitDir);
  }
  fs.mkdirSync(path.join(gitDir, 'info'), { recursive: true });
  fs.writeFileSync(path.join(gitDir, 'info', 'exclude'), `${SHADOW_EXCLUDE.join('\n')}\n`);
  return gitDir;
}

// Snapshots of one private repository share its index, so they are taken one at a time.
const treeQueue = new Map();
function snapshotTree(gitDir, folder, parent) {
  const job = (treeQueue.get(gitDir) || Promise.resolve()).then(() => takeTree(gitDir, folder, parent));
  treeQueue.set(gitDir, job.catch(() => {}));
  return job;
}

async function takeTree(gitDir, folder, parent) {
  // The index is kept between snapshots, so a file git has seen before is only read again when it changed.
  const env = { GIT_DIR: gitDir, GIT_WORK_TREE: folder, GIT_INDEX_FILE: path.join(gitDir, 'workboard-index') };
  if (!(await git(['add', '-u'], folder, { env })).ok) return null;
  const others = await git(['ls-files', '--others', '--exclude-standard', '-z'], folder, { env });
  if (!others.ok) return null;
  let skipped = 0;
  const keep = [];
  for (const file of others.stdout.split('\0').filter(Boolean)) {
    let size;
    try {
      size = fs.statSync(path.join(folder, file)).size;
    } catch {
      continue;
    }
    if (size > BIG_UNTRACKED) skipped += 1;
    else keep.push(file);
  }
  if (keep.length && !(await git(['add', '--pathspec-from-file=-', '--pathspec-file-nul'], folder, { env, input: keep.join('\0') })).ok) return null;
  const tree = await git(['write-tree'], folder, { env });
  if (!tree.ok) return null;
  if (parent) {
    const before = await git(['rev-parse', `${parent}^{tree}`], folder, { env });
    if (before.ok && before.stdout === tree.stdout) return { sha: parent, changed: false, skipped };
  }
  const commit = await git([...IDENTITY, 'commit-tree', tree.stdout, ...(parent ? ['-p', parent] : []), '-m', 'workboard: thư mục dự án'], folder, { env });
  return commit.ok ? { sha: commit.stdout, changed: true, skipped } : null;
}
