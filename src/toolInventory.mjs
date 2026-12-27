// What the full tool profile adds on this machine: the MCP servers, plugins and skills Claude
// Code loads for it. The leader reads this list to decide which task needs the full profile, and
// a task no leader planned gets it when its request names one of them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { paths } from './paths.mjs';
import { clip, readJson } from './util.mjs';

const cache = new Map();
const TTL = 15_000;

const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

/** Skills in one folder: each sub-folder holding a SKILL.md, named and described by its front matter. */
function skillsIn(dir) {
  let folders = [];
  try {
    folders = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
  const out = [];
  for (const folder of folders) {
    const text = readText(path.join(dir, folder, 'SKILL.md'));
    if (!text) continue;
    const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] || '';
    const field = (key) => (new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(head)?.[1] || '').trim().replace(/^["']|["']$/g, '');
    out.push({ name: field('name') || folder, description: field('description') });
  }
  return out;
}

/** The MCP servers, plugins and skills the full profile would give an agent working in `repo`. */
export function toolInventory(repo) {
  const key = String(repo || '');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const configDir = paths.claudeConfig;
  // MCP servers of the user and of each project live in .claude.json, beside the config folder unless that folder was moved.
  const user = readJson(process.env.CLAUDE_CONFIG_DIR ? path.join(configDir, '.claude.json') : path.join(os.homedir(), '.claude.json'), {}) || {};
  const local = repo ? Object.entries(user.projects || {}).find(([dir]) => path.resolve(dir).toLowerCase() === path.resolve(repo).toLowerCase())?.[1] : null;
  const project = repo ? readJson(path.join(repo, '.mcp.json'), {}) || {} : {};
  // Workboard's own tools are never given to its agents.
  const servers = [...new Set([...Object.keys(user.mcpServers || {}), ...Object.keys(local?.mcpServers || {}), ...Object.keys(project.mcpServers || {})])].filter((name) => name !== 'workboard');
  const settings = readJson(path.join(configDir, 'settings.json'), {}) || {};
  const plugins = Object.entries(settings.enabledPlugins || {})
    .filter(([, on]) => on)
    .map(([id]) => id.split('@')[0]);
  const skills = [...skillsIn(path.join(configDir, 'skills')), ...(repo ? skillsIn(path.join(repo, '.claude', 'skills')) : [])];
  const value = { servers, plugins, skills };
  cache.set(key, { at: Date.now(), value });
  return value;
}

/** The list as the leader reads it. Kept short: it is part of every plan. */
export function inventoryText(inv) {
  const lines = [];
  if (inv.servers.length) lines.push(`- MCP servers: ${inv.servers.join(', ')}`);
  if (inv.plugins.length) lines.push(`- Plugins: ${inv.plugins.join(', ')}`);
  if (inv.skills.length) {
    lines.push(`- Skills: ${inv.skills.slice(0, 30).map((s) => (s.description ? `${s.name} (${clip(s.description, 70)})` : s.name)).join('; ')}`);
  }
  return lines.join('\n');
}

const quote = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The first skill, MCP server or plugin of this machine that a request names, or null. */
export function namesFullTool(text, inv) {
  const hay = String(text || '').toLowerCase();
  const names = [...inv.servers, ...inv.plugins, ...inv.skills.map((s) => s.name)].filter((name) => name && name.length >= 4);
  return names.find((name) => new RegExp(`(^|[^a-z0-9_-])/?${quote(name.toLowerCase())}($|[^a-z0-9_-])`).test(hay)) || null;
}
