// What Claude Code already has on this machine: the folders it has worked in, and
// the sessions it keeps for each one. Read-only. Workboard uses it to offer those
// folders as workspaces and to continue an existing session instead of starting
// from nothing.
//
// Claude Code stores a session as `<config>/projects/<slug>/<sessionId>.jsonl`, one
// JSON object per line, where the slug is the folder's path with every character
// that is not a letter or a digit turned into a dash. Files grow to hundreds of
// megabytes, so only the first and last part of a file is ever read.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as claude from './claudeAccounts.mjs';
import { paths } from './paths.mjs';
import { clip, readJson } from './util.mjs';

const HEAD_BYTES = 96 * 1024;
const TAIL_BYTES = 384 * 1024;
const TAIL_BYTES_WIDE = 6 * 1024 * 1024;
const ACTIVE_WITHIN = 3 * 60_000;

/** Sessions belong to the account in use: each Claude account keeps its own config folder. */
const projectsRoot = () => path.join(claude.configDirFor(claude.activeAccount()), 'projects');
const sameText = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

export const projectSlug = (dir) => path.resolve(dir).replace(/[^a-zA-Z0-9]/g, '-');

/** The folder that holds a workspace's sessions, whatever letter case it was created with. */
function projectDirOf(dir) {
  const root = projectsRoot();
  const slug = projectSlug(dir);
  const direct = path.join(root, slug);
  if (fs.existsSync(direct)) return direct;
  try {
    const hit = fs.readdirSync(root).find((name) => sameText(name, slug));
    return hit ? path.join(root, hit) : null;
  } catch {
    return null;
  }
}

function chunk(fd, start, length) {
  const buffer = Buffer.alloc(length);
  const read = fs.readSync(fd, buffer, 0, length, start);
  return buffer.toString('utf8', 0, read);
}

function parse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

/** The words a person typed, without the wrappers Claude Code puts around commands and reminders. */
function plainText(content) {
  const parts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text) : [];
  for (const part of parts) {
    const text = String(part || '').trim();
    if (!text || text.startsWith('<') || text.startsWith('Caveat:')) continue;
    return text;
  }
  return '';
}

const providerOf = (model) => (/^deepseek/i.test(model || '') ? 'deepseek' : /^claude/i.test(model || '') ? 'claude' : null);

function readTail(fd, size, bytes, out) {
  const start = Math.max(0, size - bytes);
  const lines = chunk(fd, start, size - start).split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line) continue;
    if (!out.title && line.includes('"custom-title"')) out.title = parse(line)?.customTitle || '';
    if (!out.agentName && line.includes('"agent-name"')) out.agentName = parse(line)?.agentName || '';
    if (!out.lastPrompt && line.includes('"last-prompt"')) out.lastPrompt = parse(line)?.lastPrompt || '';
    if (!out.model && line.includes('"type":"assistant"') && line.includes('"usage"')) {
      const obj = parse(line);
      const message = obj?.message;
      if (obj && !obj.isSidechain && message?.usage && message.model && message.model !== '<synthetic>') {
        const u = message.usage;
        out.model = message.model;
        out.context = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        out.lastAt = obj.timestamp || out.lastAt;
      }
    }
    if (out.title && out.model && out.lastPrompt) break;
  }
}

/** Everything the board shows about one saved session, from the two ends of its file. */
function scanSession(file) {
  const stat = fs.statSync(file);
  const out = {
    id: path.basename(file, '.jsonl'),
    bytes: stat.size,
    updatedAt: stat.mtimeMs,
    startedAt: null,
    title: '',
    agentName: '',
    firstPrompt: '',
    lastPrompt: '',
    cwd: null,
    entrypoint: null,
    model: null,
    context: null,
    lastAt: null,
  };
  const fd = fs.openSync(file, 'r');
  try {
    for (const line of chunk(fd, 0, Math.min(stat.size, HEAD_BYTES)).split('\n')) {
      if (!line || line.length > 60_000) continue;
      const obj = parse(line);
      if (!obj) continue;
      if (!out.cwd && obj.cwd) out.cwd = obj.cwd;
      if (!out.entrypoint && obj.entrypoint) out.entrypoint = obj.entrypoint;
      if (!out.startedAt && obj.timestamp) out.startedAt = obj.timestamp;
      if (!out.firstPrompt && obj.type === 'user' && !obj.isSidechain && !obj.isMeta) out.firstPrompt = plainText(obj.message?.content);
      if (out.cwd && out.firstPrompt) break;
    }
    readTail(fd, stat.size, TAIL_BYTES, out);
    // One huge last line (a pasted image, a long tool result) can fill the whole tail.
    if (!out.model && stat.size > TAIL_BYTES) readTail(fd, stat.size, TAIL_BYTES_WIDE, out);
  } finally {
    fs.closeSync(fd);
  }
  return out;
}

const WORKBOARD_OPENERS = ['You are the lead of', '# Mission', 'Review round:', 'The lead checked your work', '# Merge conflict', 'You are the lead closing'];

/**
 * Sessions Claude Code keeps for a folder, newest first.
 * @param ownIds  session ids of Workboard's own runs, which are not offered for reuse
 */
export function sessionsFor(dir, { limit = 30, ownIds = new Set() } = {}) {
  const folder = projectDirOf(dir);
  if (!folder) return [];
  let files = [];
  try {
    files = fs
      .readdirSync(folder)
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => {
        const file = path.join(folder, name);
        return { file, mtime: fs.statSync(file).mtimeMs };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return [];
  }
  const out = [];
  for (const { file } of files) {
    if (out.length >= limit) break;
    let info;
    try {
      info = scanSession(file);
    } catch {
      continue;
    }
    if (ownIds.has(info.id)) continue;
    const opener = info.firstPrompt || info.lastPrompt;
    if (WORKBOARD_OPENERS.some((start) => opener.startsWith(start))) continue;
    // A session with no assistant turn holds nothing worth continuing.
    if (!info.model) continue;
    out.push({
      id: info.id,
      title: clip((info.title || info.agentName || info.firstPrompt || info.lastPrompt || 'Phiên không tên').replace(/\s+/g, ' '), 110),
      lastPrompt: clip((info.lastPrompt || '').replace(/\s+/g, ' '), 200),
      model: info.model,
      provider: providerOf(info.model),
      context: info.context,
      bytes: info.bytes,
      startedAt: info.startedAt,
      updatedAt: info.updatedAt,
      entrypoint: info.entrypoint,
      active: Date.now() - info.updatedAt < ACTIVE_WITHIN,
    });
  }
  return out;
}

export function sessionInfo(dir, sessionId) {
  const folder = projectDirOf(dir);
  if (!folder || !/^[\w-]{8,80}$/.test(String(sessionId))) return null;
  const file = path.join(folder, `${sessionId}.jsonl`);
  if (!fs.existsSync(file)) return null;
  try {
    const info = scanSession(file);
    return { ...info, provider: providerOf(info.model), title: clip((info.title || info.agentName || info.firstPrompt || info.lastPrompt || '').replace(/\s+/g, ' '), 110) };
  } catch {
    return null;
  }
}

let projectCache = null;

/** Whether an agent of a Workboard works there: this copy's or that of another one on the same machine, with a data folder of its own. */
function ofWorkboard(dir) {
  const home = /^(.+?)[\\/]worktrees[\\/]/.exec(dir)?.[1];
  return Boolean(home) && ['state.json', 'providers'].every((name) => fs.existsSync(path.join(home, name)));
}

/**
 * Folders Claude Code has worked in on this machine, most recently used first.
 * Folders that no longer exist, scratch folders of the desktop app, temporary
 * folders and the working folders of Workboard's agents are left out.
 */
export function knownProjects({ refresh = false, includeTemp = false } = {}) {
  const activeId = claude.activeAccount().id;
  if (projectCache && !refresh && projectCache.account === activeId && Date.now() - projectCache.at < 20_000) return projectCache.list;
  const root = projectsRoot();
  const byPath = new Map();
  const note = (dir) => {
    if (!dir) return null;
    const full = path.resolve(String(dir));
    const key = full.toLowerCase();
    if (!byPath.has(key)) byPath.set(key, { path: full, sessions: 0, lastUsed: 0 });
    return byPath.get(key);
  };

  // Claude Code keeps its list of projects beside its config folder, or inside it when the folder is set by hand.
  const account = claude.activeAccount();
  const dir = claude.configDirFor(account);
  const config =
    account?.kind === 'machine' && !process.env.CLAUDE_CONFIG_DIR
      ? readJson(path.join(os.homedir(), '.claude.json'), null)
      : readJson(path.join(dir, '.claude.json'), null);
  const bySlug = new Map();
  for (const dir of Object.keys(config?.projects || {})) {
    const entry = note(dir);
    if (entry) bySlug.set(projectSlug(entry.path).toLowerCase(), entry);
  }

  let folders = [];
  try {
    folders = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {}
  for (const folder of folders) {
    const dir = path.join(root, folder.name);
    let files = [];
    try {
      files = fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl'));
    } catch {
      continue;
    }
    if (!files.length) continue;
    let newest = { mtime: 0, file: null };
    for (const name of files) {
      try {
        const mtime = fs.statSync(path.join(dir, name)).mtimeMs;
        if (mtime > newest.mtime) newest = { mtime, file: path.join(dir, name) };
      } catch {}
    }
    let entry = bySlug.get(folder.name.toLowerCase());
    if (!entry && newest.file) {
      // The slug cannot be turned back into a path, so ask the newest session where it ran.
      try {
        entry = note(scanSession(newest.file).cwd);
      } catch {}
    }
    if (!entry) continue;
    entry.sessions += files.length;
    entry.lastUsed = Math.max(entry.lastUsed, newest.mtime);
  }

  const skip = [paths.worktrees, path.dirname(paths.state), ...(includeTemp ? [] : [os.tmpdir()])].map((p) => path.resolve(p).toLowerCase());
  const list = [...byPath.values()]
    .filter((p) => {
      const key = p.path.toLowerCase();
      if (!p.sessions) return false;
      if (key.includes('scratch-workspaces') || /[\\/]\.claude([\\/]|$)/.test(key)) return false;
      if (skip.some((prefix) => key === prefix || key.startsWith(prefix + path.sep)) || ofWorkboard(p.path)) return false;
      try {
        return fs.statSync(p.path).isDirectory();
      } catch {
        return false;
      }
    })
    .map((p) => ({ ...p, name: path.basename(p.path) }))
    .sort((a, b) => b.lastUsed - a.lastUsed)
    .slice(0, 60);
  projectCache = { at: Date.now(), list, account: activeId };
  return list;
}
