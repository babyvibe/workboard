// Test harness: a throwaway Workboard home, the fake CLI in place of the real one,
// and a small git repo to work in. Nothing here touches the user's real settings.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * @param o.review    what the leader checks by default in this run of the tests. Off, so that a
 *                    test counts only the runs it asked for; the review tests turn it on per mission.
 * @param o.handover  what happens to finished work. 'branch' here (it waits to be merged), which
 *                    is what most tests are about; the hand-over tests ask for 'direct'.
 * @param o.google    whether Google (agy) takes work. Off, so that the other tests route between
 *                    Claude and DeepSeek as they always did; the Google tests turn it on.
 * @param o.chatgpt   whether ChatGPT (Codex) takes work. Off for the same reason; the ChatGPT
 *                    tests turn it on (codex and openai are accepted as aliases).
 * @param o.machine   the e-mail the machine's own agy sign-in has (null: not signed in).
 * @param o.prepare   called with { root, home } before the server starts: what an earlier one left behind.
 */
export async function setup({ util = '0.35', review = 'off', handover = 'branch', google = false, chatgpt = false, codex = false, openai = false, machine = 'may@example.com', prepare = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workboard-test-'));
  const claudeDir = path.join(root, 'claude');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.writeFileSync(
    path.join(claudeDir, 'settings.json'),
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: 'sk-test-not-a-real-key' } }),
  );
  process.env.WORKBOARD_HOME = path.join(root, 'home');
  process.env.CLAUDE_CONFIG_DIR = claudeDir;
  const codexDir = path.join(root, 'codex');
  fs.mkdirSync(codexDir, { recursive: true });
  fs.writeFileSync(path.join(codexDir, 'auth.json'), JSON.stringify({ email: 'may@example.com', planType: 'plus', workspaceName: null }));
  process.env.CODEX_HOME = codexDir;
  process.env.WORKBOARD_CODEX_BIN = JSON.stringify(['node', path.join(HERE, 'fake-codex.mjs')]);
  process.env.WORKBOARD_CLAUDE_BIN = JSON.stringify(['node', path.join(HERE, 'fake-claude.mjs')]);
  process.env.FAKE_CLAUDE_DELAY = '4';
  process.env.FAKE_CLAUDE_UTIL = util;
  // Never the real agy on this machine: it would run on the user's Google account.
  process.env.WORKBOARD_AGY_BIN = JSON.stringify(['node', path.join(HERE, 'fake-agy.mjs')]);
  process.env.FAKE_AGY_MACHINE = path.join(root, 'agy-machine.json');
  if (machine) fs.writeFileSync(process.env.FAKE_AGY_MACHINE, JSON.stringify({ email: machine }));
  // What an added Google account's folder links to: a home of the test's own, never the user's.
  process.env.WORKBOARD_USER_HOME = path.join(root, 'user');
  for (const dir of ['.ssh', '.cache/models', '.gemini/config', 'Desktop', 'AppData']) fs.mkdirSync(path.join(root, 'user', dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'user', '.gemini', 'config', 'config.json'), '{"userSettings":{"enableTerminalSandbox":true}}');

  await prepare?.({ root, home: process.env.WORKBOARD_HOME });

  const { startServer } = await import('../src/app.mjs');
  const app = await startServer({ port: 0, check: false });
  // Server and test share one process here. Git work that holds it up for some seconds must not have
  // the server drop an idle connection (after 5 seconds by default) just as the next request uses it.
  app.server.keepAliveTimeout = 120_000;

  const api = async (method, route, body) => {
    const res = await fetch(`${app.url}${route}`, {
      method,
      headers: body ? { 'content-type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
    return data;
  };

  await api('PATCH', '/api/settings', { run: { review, handover }, providers: { google: { enabled: google }, chatgpt: { enabled: Boolean(chatgpt || codex || openai) } } });

  const snapshot = () => api('GET', '/api/snapshot');

  /** Poll the board until `check(snapshot)` returns something truthy. The time allowed is for a machine that is busy with other work. */
  const until = async (check, label = 'condition', timeout = 60_000) => {
    const start = Date.now();
    let last;
    while (Date.now() - start < timeout) {
      last = await snapshot();
      const value = check(last);
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    const brief = {
      missions: last?.missions.map((m) => `${m.title}:${m.status}${m.note ? ` (${m.note})` : ''}`),
      tasks: last?.tasks.map((t) => `${t.title}:${t.status}${t.error ? ` (${t.error})` : ''}${t.wait ? ` [${t.wait}]` : ''}`),
    };
    throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(brief)}`);
  };

  const makeRepo = (name = 'repo') => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@localhost');
    git('config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "fixture" }\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    return dir;
  };

  const cleanup = async () => {
    await app.close();
    // Windows may still hold a worktree file for a moment after a run ends.
    for (let i = 0; i < 5; i += 1) {
      try {
        fs.rmSync(root, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  };

  const logged = (name) => {
    try {
      return fs
        .readFileSync(path.join(process.env.WORKBOARD_HOME, name), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  /** What the fake agy was started with, one entry per call. */
  const agyCalls = () => logged('fake-agy.log');
  /** Every message its headless runs were given: { conversation, account, text }. */
  const agyMessages = () => logged('fake-agy-messages.log');
  /** Every message the fake Claude Code was given: { kind, session, provider, model, cwd, text }. */
  const claudeMessages = () => logged('fake-claude-messages.log');

  return { app, api, snapshot, until, makeRepo, root, cleanup, agyCalls, agyMessages, claudeMessages };
}

/** Workboard's tools as a Claude session has them: the MCP server over its real stdio protocol. */
export function startMcp(port, env = {}) {
  const child = spawn(process.execPath, [path.join(HERE, '..', 'mcp', 'server.mjs')], {
    env: { ...process.env, WORKBOARD_PORT: String(port), ...env },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const waiting = new Map();
  let nextId = 1;
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  const request = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const tool = async (name, args) => {
    const res = await request('tools/call', { name, arguments: args });
    const text = res.result.content[0].text;
    if (res.result.isError) throw new Error(text);
    return JSON.parse(text);
  };
  return { child, request, tool };
}

export const plan = (tasks, extra = {}) => `<<plan>>${JSON.stringify({ title: 'Kế hoạch thử', summary: 'Tóm tắt thử.', tasks, ...extra })}<<end>>`;
