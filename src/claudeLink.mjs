// The "workboard" tools inside Claude Code: which copy of Workboard they lead to, and putting them there
// or taking them away. One machine may hold two copies, an older one at work and a newer one being tried.
// They share a single entry in Claude Code's settings, so a copy leaves the other's entry alone until the
// user has said that it should take over.
import os from 'node:os';
import path from 'node:path';
import { runCli } from './cli.mjs';
import { APP_ROOT, HOME, paths } from './paths.mjs';
import { fail, readJson } from './util.mjs';

const NAME = 'workboard';
const SERVER = path.join(APP_ROOT, 'mcp', 'server.mjs');
/** A copy that was given its own folder or port passes them on, or its tools would look for another board. */
const PLACE = ['WORKBOARD_HOME', 'WORKBOARD_PORT'];

const same = (a, b) => path.relative(a, b) === '';
const entryNow = () => readJson(paths.claudeUser, null)?.mcpServers?.[NAME] || null;
const scriptOf = (entry) => (entry?.args || []).find((arg) => /[\\/]mcp[\\/]server\.mjs$/.test(arg)) || '';

function isMine(entry) {
  const script = scriptOf(entry);
  return Boolean(script) && same(script, SERVER) && same(entry.env?.WORKBOARD_HOME || path.join(os.homedir(), '.workboard'), HOME) && (entry.env?.WORKBOARD_PORT || '') === (process.env.WORKBOARD_PORT || '');
}

/** { installed: they lead here, other: where else they lead, command: how to put them here by hand } */
export function claudeLink() {
  const entry = entryNow();
  const installed = isMine(entry);
  const script = scriptOf(entry);
  const elsewhere = script && !same(script, SERVER) ? path.dirname(path.dirname(script)) : entry?.env?.WORKBOARD_HOME || entry?.command || '';
  const env = PLACE.filter((key) => process.env[key]).map((key) => ` -e "${key}=${process.env[key]}"`);
  return { installed, other: entry && !installed ? elsewhere : '', command: `claude mcp add --scope user ${NAME}${env.join('')} -- node "${SERVER}"` };
}

async function mcp(...args) {
  const res = await runCli(['mcp', ...args], { timeoutMs: 40_000 });
  if (res.code !== 0) fail(502, (res.stderr || res.stdout || 'Claude Code không nhận lệnh.').trim().slice(0, 300));
}
const add = ({ command, args = [], env = {} }) => mcp('add', '--scope', 'user', NAME, ...Object.entries(env).flatMap(([key, value]) => ['-e', `${key}=${value}`]), '--', command, ...args);

/** Lead Claude Code's tools to this copy. Whatever had the name before gives way, and comes back if that fails. */
export async function linkClaude() {
  const before = entryNow();
  if (isMine(before)) return claudeLink();
  if (before) await mcp('remove', '--scope', 'user', NAME);
  try {
    await add({ command: process.execPath, args: [SERVER], env: Object.fromEntries(PLACE.filter((key) => process.env[key]).map((key) => [key, process.env[key]])) });
  } catch (error) {
    if (before?.command) await add(before).catch(() => {});
    throw error;
  }
  return claudeLink();
}

/** Take the tools out of Claude Code, but only this copy's own. */
export async function unlinkClaude() {
  if (!isMine(entryNow())) fail(409, 'Công cụ trong Claude Code không thuộc bản Workboard này, nên không gỡ ở đây.');
  await mcp('remove', '--scope', 'user', NAME);
  return claudeLink();
}
