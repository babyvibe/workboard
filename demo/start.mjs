// The board with made-up projects and stand-in agents. Nothing here runs a real AI, reads an account or
// spends a token: the three CLIs are the fakes the tests use, following the steps in demo/content.mjs.
//
//   npm run demo                 http://127.0.0.1:7792, in a temporary folder that is emptied at each start:
//                                six projects with two weeks of made-up work behind them
//   npm run demo -- --all        adds one request for every situation the board has to show
//   npm run demo -- --empty      a first start: no project, nothing signed in
//   npm run demo -- --limit      Claude has reached its limit
//   npm run demo -- --port 8000
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// From here on nothing in src/ loads until WORKBOARD_HOME names the demo's own folder: src/paths.mjs
// refuses. The board's modules read their files as they load, and those would be the user's real ones.
process.env.WORKBOARD_DEMO = '1';
delete process.env.WORKBOARD_HOME;

const TESTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests');
const has = (flag) => process.argv.includes(flag);
const port = Number(process.argv[process.argv.indexOf('--port') + 1]) || 7792;
const empty = has('--empty');

const root = path.join(os.tmpdir(), `workboard-demo-${port}`);
const at = (...parts) => path.join(root, ...parts);
const put = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 1));
};
// The folder is emptied at each start, so not while a board that uses it is up.
const busy = await new Promise((resolve) => {
  const socket = net.connect(port, '127.0.0.1', () => {
    socket.destroy();
    resolve(true);
  });
  socket.on('error', () => resolve(false));
});
if (busy) {
  console.error(`Cổng ${port} đang bận, có lẽ vì một bảng mẫu đang chạy: http://127.0.0.1:${port}. Tắt nó trước, hoặc thêm --port để chạy ở cổng khác.`);
  process.exit(1);
}
try {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
} catch {
  console.error(`Không dọn được ${root}. Có chương trình đang mở tệp trong đó: tắt nó, hoặc thêm --port.`);
  process.exit(1);
}

// ---------------------------------------------------------------- the stand-ins and their made-up accounts

const { projects, requests, sessions } = await import('./content.mjs');
const cases = has('--all') ? await import('./cases.mjs') : null;
const all = [...requests, ...(cases?.requests || [])];

const script = { goals: {}, tasks: {}, tokens: [2600, 340, 21000] };
for (const request of all) {
  script.goals[request.goal.split('\n')[0]] = { plan: request.plan, final: request.final, ask: request.ask, wait: request.wait, fail: request.fail };
  Object.assign(script.tasks, request.tasks);
}
put(at('script.json'), script);

// DeepSeek's balance is asked over HTTP: a small server answers in its place.
const balance = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '18.42', granted_balance: '0', topped_up_balance: '18.42' }] }));
});
await new Promise((resolve) => balance.listen(0, '127.0.0.1', resolve));
const deepseekUrl = `http://127.0.0.1:${balance.address().port}/deepseek/anthropic`;

put(at('data', 'settings.json'), { run: { maxConcurrent: 6 }, providers: { deepseek: { baseUrl: deepseekUrl } }, ui: { notify: false } });
put(at('claude', 'settings.json'), empty ? {} : { env: { ANTHROPIC_BASE_URL: deepseekUrl, ANTHROPIC_AUTH_TOKEN: 'demo-not-a-key' } });
if (!empty) {
  put(at('agy-machine.json'), { email: 'demo@example.com', remaining: 0.29 });
  put(at('codex', 'auth.json'), { email: 'demo@example.com', planType: 'plus', workspaceName: null });
  put(at('codex', 'fake-codex.json'), { used: 34, week: 51, resetMs: 2.6 * 3600_000, weekResetMs: 4.2 * 86_400_000 });
}
fs.mkdirSync(at('user', '.gemini', 'config'), { recursive: true });

const fake = (name) => JSON.stringify(['node', path.join(TESTS, name)]);
Object.assign(process.env, {
  WORKBOARD_HOME: at('data'),
  WORKBOARD_PORT: String(port),
  WORKBOARD_USER_HOME: at('user'),
  CLAUDE_CONFIG_DIR: at('claude'),
  CODEX_HOME: at('codex'),
  WORKBOARD_CLAUDE_BIN: fake('fake-claude.mjs'),
  WORKBOARD_AGY_BIN: fake('fake-agy.mjs'),
  WORKBOARD_CODEX_BIN: fake('fake-codex.mjs'),
  FAKE_SCRIPT: at('script.json'),
  FAKE_CLAUDE_TRANSCRIPTS: '1',
  FAKE_CLAUDE_DELAY: '150',
  FAKE_CODEX_DELAY: '150',
  FAKE_CLAUDE_EMAIL: 'demo@example.com',
  FAKE_CLAUDE_UTIL: '0.82',
  FAKE_CLAUDE_UTIL_5H: '0.36',
  FAKE_CLAUDE_LOGGED_OUT: empty ? '1' : '',
  FAKE_AGY_MACHINE: at('agy-machine.json'),
  FAKE_CODEX_LOGIN_EMAIL: 'congty@example.com',
});

// ---------------------------------------------------------------- the projects on disk

function makeProject(project) {
  const dir = at('du-an', project.folder);
  for (const [file, content] of Object.entries(project.files || {})) put(path.join(dir, file), content);
  fs.mkdirSync(dir, { recursive: true });
  if (project.git === false) return dir;
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Demo');
  git('config', 'user.email', 'demo@example.com');
  git('config', 'core.autocrlf', 'false');
  git('add', '-A');
  git('commit', '-qm', 'Bản đầu', '--allow-empty');
  return dir;
}

/** What Claude Code would have on this machine for a folder: its own list of sessions. */
function makeSessions(dir, list) {
  const folder = at('claude', 'projects', path.resolve(dir).replace(/[^a-zA-Z0-9]/g, '-'));
  list.forEach((s, i) => {
    const id = `11111111-aaaa-4bbb-8ccc-${String(folder.length * 100 + i).padStart(12, '0')}`;
    const time = new Date(Date.now() - s.agoMin * 60_000);
    const line = (obj) => `${JSON.stringify({ sessionId: id, ...obj })}\n`;
    const file = path.join(folder, `${id}.jsonl`);
    put(
      file,
      line({ type: 'user', cwd: dir, entrypoint: s.entry, timestamp: time.toISOString(), message: { role: 'user', content: s.first } }) +
        line({ type: 'assistant', timestamp: time.toISOString(), message: { role: 'assistant', model: s.model, content: [{ type: 'text', text: 'Xong.' }], usage: { input_tokens: 12, cache_read_input_tokens: s.context, cache_creation_input_tokens: 900, output_tokens: 40 } } }) +
        line({ type: 'custom-title', customTitle: s.title }) +
        line({ type: 'last-prompt', lastPrompt: s.last }),
    );
    fs.utimesSync(file, time, time);
  });
}

// ---------------------------------------------------------------- the server, and the requests

const { HOME } = await import('../src/paths.mjs');
if (path.resolve(HOME) !== path.resolve(at('data'))) throw new Error(`Bảng mẫu phải chạy trong ${at('data')}, không phải ${HOME}.`);
const { startServer } = await import('../src/app.mjs');
const store = await import('../src/store.mjs');
const { writeHistory } = await import('./history.mjs');
const app = await startServer({ port, check: false });
console.log(`Bảng mẫu: ${app.url}   (agent giả lập, không tốn token nào)`);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function api(method, route, body) {
  const ask = () => fetch(`${app.url}${route}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  // Client and server share this process: while it is busy, a kept connection may close under a request.
  const res = await ask().catch(ask);
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${route}: ${data.error}`);
  return data;
}
const mission = (id) => store.get('missions', id);
const tasksOf = (id) => store.list('tasks').filter((t) => t.missionId === id);
const runsOf = (id) => store.list('runs').filter((r) => r.missionId === id);

/** By chance, but always the same for the same words. */
const chance = (text) => {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 1000) / 1000;
};
const MIN = 60_000;
/** How many minutes real work of each kind would take: at least, and by chance up to this much more. */
const TOOK = { plan: [1.8, 1.6], check: [0.8, 1.2], final: [1.5, 1.4], report: [0.6, 0.6], followup: [0.8, 1], light: [3, 4], medium: [7, 9], heavy: [12, 10] };
const TOKENS_A_MINUTE = 46_000;

/** The log of a run that is over, with its lines where they would have come in real work. */
function stretchLog(runId, move) {
  const run = store.get('runs', runId);
  const file = at('data', 'runs', `${runId}.jsonl`);
  if (!run.endedAt || !fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const took = Date.parse(run.endedAt) - Date.parse(run.startedAt);
  fs.writeFileSync(file, lines.map((line) => `${JSON.stringify({ ...line, t: Math.round(move(line.t)), ...(line.k === 'result' && { ms: took }) })}\n`).join(''));
}

/**
 * The stand-ins are done in seconds. Move everything about a mission to where it would be had it been real
 * work: its runs take minutes and read real amounts, each after the ones that were over when it began.
 * @param ago  minutes since it ended. Agents that are still at work are a few minutes into it.
 */
function lifelike(id, ago = 0) {
  const now = Date.now();
  const runs = runsOf(id).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  if (!runs.length) return;
  const placed = [];
  for (const run of runs) {
    const task = run.taskId && store.get('tasks', run.taskId);
    const [least, more] = TOOK[run.kind] || TOOK[task?.tier] || TOOK.medium;
    const share = chance(`${run.kind} ${task?.title || mission(id).title} ${run.attempt}`);
    const old = [Date.parse(run.startedAt), run.endedAt ? Date.parse(run.endedAt) : Infinity];
    const from = Math.max(0, ...placed.filter((p) => p.old[1] <= old[0] + 40).map((p) => p.to)) + 0.2;
    placed.push({ run, old, from, to: run.endedAt ? from + (run.status === 'done' ? least + more * share : 0.4) : Infinity, share });
  }
  const over = placed.filter((p) => p.run.endedAt);
  const end = Math.max(0, ...over.map((p) => p.to), ...placed.filter((p) => !p.run.endedAt).map((p) => p.from + 3 + 5 * p.share)) + ago;
  const when = (minute) => now - (end - minute) * MIN;

  // Every other time stands between two of these, and keeps its place between them.
  let high = 0;
  const marks = placed
    .flatMap((p) => [[p.old[0], when(p.from)], ...(p.run.endedAt ? [[p.old[1], when(p.to)]] : [])])
    .sort((a, b) => a[0] - b[0])
    .map(([was, is]) => [was, (high = Math.max(high, is))]);
  const move = (t) => {
    if (t > now) return t;
    const i = marks.findIndex(([was]) => was >= t);
    if (i === 0) return marks[0][1] - (marks[0][0] - t);
    if (i < 0) return Math.min(now, marks.at(-1)[1] + (t - marks.at(-1)[0]));
    const [[a, x], [b, y]] = [marks[i - 1], marks[i]];
    return b > a ? x + ((t - a) / (b - a)) * (y - x) : y;
  };
  const moved = (value) => {
    if (typeof value === 'number') return value > now - 60 * MIN ? Math.round(move(value)) : value;
    if (typeof value === 'string') return /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) ? new Date(move(Date.parse(value))).toISOString() : value;
    if (Array.isArray(value)) return value.map(moved);
    return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, moved(v)])) : value;
  };
  const quiet = { quiet: true };
  for (const { run, from, to } of placed) {
    const total = Object.values(run.usage || {}).reduce((sum, n) => sum + (Number(n) || 0), 0);
    const grow = total ? Math.max(1, (TOKENS_A_MINUTE * Math.min(to - from, end - from)) / total) : 1;
    const usage = run.usage && Object.fromEntries(Object.entries(run.usage).map(([k, n]) => [k, Math.round(n * grow)]));
    store.update('runs', run.id, { ...moved({ createdAt: run.createdAt, updatedAt: run.updatedAt }), startedAt: new Date(when(from)).toISOString(), endedAt: run.endedAt && new Date(when(to)).toISOString(), usage, costUsd: run.costUsd && run.costUsd * grow }, quiet);
  }
  for (const { run } of placed) stretchLog(run.id, move);
  for (const t of tasksOf(id)) {
    const { createdAt, updatedAt, mergedAt, reviews, verdict, asks } = t;
    store.update('tasks', t.id, moved({ createdAt, updatedAt, mergedAt, reviews, verdict, asks }), quiet);
  }
  const m = mission(id);
  const { createdAt, updatedAt, startedAt, endedAt, feed, verdict, checks, requests, worktree } = m;
  // "done in 3 seconds, 120K tokens" becomes what the run now says of itself.
  const told = (entry) => {
    const run = entry.type === 'task-done' && entry.runId && store.get('runs', entry.runId);
    if (!run?.endedAt) return entry;
    const seconds = Math.round((Date.parse(run.endedAt) - Date.parse(run.startedAt)) / 1000);
    const tokens = Object.values(run.usage || {}).reduce((sum, n) => sum + (Number(n) || 0), 0);
    return { ...entry, text: entry.text.replace(/(» xong: [^,]+).*$/, `$1, ${Math.floor(seconds / 60)} phút ${seconds % 60} giây, ${Math.round(tokens / 1000)}K token`) };
  };
  store.update('missions', id, { ...moved({ createdAt, updatedAt, startedAt, endedAt, verdict, checks, requests, worktree }), feed: moved(feed || []).map(told) }, quiet);
  const thread = store.get('threads', m.threadId);
  if (mission(id).createdAt < thread.createdAt) store.update('threads', thread.id, { createdAt: mission(id).createdAt }, quiet);
}

const settled = (request, id) => {
  const m = mission(id);
  if (request.settle) {
    const runs = runsOf(id).filter((r) => ['starting', 'running'].includes(r.status));
    return request.settle({ running: runs.filter((r) => !r.pendingPermission).length, waiting: runs.filter((r) => r.pendingPermission).length, tasks: tasksOf(id), mission: m });
  }
  return (request.until || ['done', 'review']).includes(m.status) && !runsOf(id).some((r) => ['starting', 'running'].includes(r.status));
};

async function give(request, workspaces) {
  const workspace = workspaces[request.project];
  await api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { handover: request.handover || null } });
  const { goal, mode, tier, role, autoStart, review, approval, plan, stack } = request;
  const manual = mode === 'manual' ? { title: plan.title, summary: plan.summary, tasks: plan.tasks } : {};
  const { id } = await api('POST', '/api/missions', { workspaceId: workspace.id, thread: request.line, goal, mode, tier, role, autoStart, review, approval, stack, ...manual });
  for (let i = 0; i < 1200 && !settled(request, id); i += 1) await sleep(100);
  await request.then?.({ api, id, mission, tasksOf, sleep });
  lifelike(id, request.age);
  return id;
}

if (empty) await api('POST', '/api/providers/check');
else {
  const workspaces = {};
  for (const [key, project] of Object.entries({ ...projects, ...cases?.projects })) {
    const dir = makeProject(project);
    workspaces[key] = await api('POST', '/api/workspaces', { path: dir, name: project.name });
    if (project.checks?.length) await api('PATCH', `/api/workspaces/${workspaces[key].id}`, { settings: { checks: project.checks } });
  }
  makeSessions(at('du-an', projects.shop.folder), sessions);
  // A folder Claude Code knows that is not on the board yet.
  const known = at('du-an', 'ban-tin');
  fs.mkdirSync(known, { recursive: true });
  makeSessions(known, [{ ...sessions[0], title: 'Bản tin tuần', agoMin: 60 * 30 }]);

  await api('POST', '/api/providers/check');
  // A second Google and a second ChatGPT account, to choose between by hand.
  const google = await api('POST', '/api/google/accounts', {});
  await api('POST', `/api/google/logins/${google.id}/code`, { code: 'code-congty' });
  await api('POST', '/api/chatgpt/accounts', {});
  writeHistory({ workspaces, runsDir: at('data', 'runs') });
  await cases?.before?.({ api, workspaces });

  // Requests of one project go one after the other, projects side by side.
  const queues = Object.keys(workspaces).map((key) => all.filter((r) => r.project === key));
  await Promise.all(
    queues.map(async (queue) => {
      for (const request of queue) await give(request, workspaces).catch((error) => console.error(`[demo] ${request.key}: ${error.message}`));
    }),
  );
  if (has('--limit')) await api('POST', '/api/missions', { workspaceId: workspaces.shop.id, thread: 'Kho hàng', goal: 'Xuất báo cáo tồn kho theo tuần\n[[limit:2h]]', mode: 'single', assign: 'claude:claude-opus-5-6' });
}
console.log('Đã dựng xong dữ liệu mẫu. Nhấn Ctrl + C để tắt.');

process.on('SIGINT', async () => {
  await app.close();
  process.exit(0);
});
