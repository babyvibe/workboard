// HTTP API, live updates over SSE, and the static board.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as attachments from './attachments.mjs';
import * as chatgpt from './chatgpt.mjs';
import * as claude from './claudeAccounts.mjs';
import { claudeLink, linkClaude, unlinkClaude } from './claudeLink.mjs';
import { knownProjects, sessionInfo, sessionsFor } from './claudeSessions.mjs';
import * as desktop from './desktop.mjs';
import * as google from './google.mjs';
import { measureClaude } from './limits.mjs';
import * as d from './dispatcher.mjs';
import { nodeFault } from './env.mjs';
import { HOME, paths } from './paths.mjs';
import { ROLES } from './prompts.mjs';
import * as providers from './providers.mjs';
import { MAX_AGENTS, getSettings, updateSettings } from './settings.mjs';
import * as store from './store.mjs';
import { HttpError, fail } from './util.mjs';

const { bus } = store;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
};

/** A run as the board needs it: the full report lives in the event log, not in every update. */
const publicRun = ({ resultText, ...run }) => run;
const publicItem = (kind, item) => (kind === 'runs' ? publicRun(item) : item);

function snapshot(port) {
  const data = store.snapshot();
  return {
    ...data,
    runs: data.runs.map(publicRun),
    providers: providers.publicProviders(),
    settings: getSettings(),
    roles: Object.fromEntries(Object.entries(ROLES).map(([id, r]) => [id, { label: r.label, readOnly: r.readOnly, tier: r.tier }])),
    server: { port, home: paths.claudeConfig, now: Date.now(), version: '2.0.0', platform: process.platform, checkMinutes: d.CHECK_MINUTES, nodeFault: nodeFault(), claudeLink: claudeLink() },
  };
}

// ---------------------------------------------------------------------- SSE

const clients = new Set();
const pending = new Map();
let batch = [];
let flushTimer = null;

function queue(message, key) {
  if (key) pending.set(key, message);
  else batch.push(message);
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    const messages = [...pending.values(), ...batch];
    pending.clear();
    batch = [];
    if (!messages.length || !clients.size) return;
    const payload = `data: ${JSON.stringify(messages)}\n\n`;
    for (const res of clients) {
      try {
        res.write(payload);
      } catch {}
    }
  }, 90);
}

bus.on('change', ({ op, kind, item, id }) => {
  if (op === 'remove') {
    pending.delete(`${kind}:${id}`);
    queue({ type: 'remove', kind, id });
  } else {
    queue({ type: 'upsert', kind, item: publicItem(kind, item) }, `${kind}:${item.id}`);
  }
});
bus.on('run-event', ({ runId, event }) => queue({ type: 'run-event', runId, event }));
bus.on('providers', (value) => queue({ type: 'providers', value }, 'providers'));
// Accounts change outside the provider checks too: a sign-in, a trial, a limit reading after a run.
for (const event of ['claude-changed', 'google-changed', 'chatgpt-changed']) {
  bus.on(event, () => queue({ type: 'providers', value: providers.publicProviders() }, 'providers'));
}
bus.on('settings', (value) => queue({ type: 'settings', value }, 'settings'));
bus.on('notify', (value) => queue({ type: 'notify', value }));

// ---------------------------------------------------------------------- plumbing

function send(res, status, body) {
  const text = JSON.stringify(body ?? {});
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 4_000_000) {
        reject(new HttpError(413, 'Nội dung gửi lên quá lớn.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, 'Nội dung gửi lên không phải JSON hợp lệ.'));
      }
    });
    req.on('error', reject);
  });
}

/** A request body as bytes: an attached file is sent as it is, not wrapped in JSON. */
function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > max) {
        reject(new HttpError(413, `Tệp lớn hơn ${Math.round(max / 1024 / 1024)} MB nên không đính kèm được.`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Every attachment that already belongs to a mission. */
const claimedAttachments = () => store.list('missions').flatMap((m) => m.attachments || []);

function serveAttachment(res, id) {
  const file = attachments.locate(id, claimedAttachments());
  if (!file) return send(res, 404, { error: 'Không tìm thấy tệp đính kèm.' });
  const type = MIME[path.extname(file).toLowerCase()];
  const image = Boolean(type && type.startsWith('image/') && type !== 'image/svg+xml');
  fs.readFile(file, (error, data) => {
    if (error) return send(res, 404, { error: 'Không tìm thấy tệp đính kèm.' });
    res.writeHead(200, {
      // Only images are shown in the page; anything else is offered as a download, never run.
      'content-type': image ? type : 'application/octet-stream',
      'content-disposition': `${image ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=3600',
    });
    res.end(data);
  });
}

/** The board's sign-in page link: on to an address the CLI has just made (see loginAddress). */
async function openSignIn(res, id, provider) {
  try {
    const address = await (provider === 'claude' ? claude.loginAddress(id) : provider === 'chatgpt' ? chatgpt.loginAddress(id) : google.loginAddress(id));
    res.writeHead(302, { location: address, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    res.end();
  } catch (error) {
    const text = String(error.message || 'Lỗi không rõ.').replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const label = provider === 'claude' ? 'Claude' : provider === 'chatgpt' ? 'ChatGPT' : 'Google';
    res.writeHead(error instanceof HttpError ? error.status : 500, { 'content-type': MIME['.html'], 'cache-control': 'no-store' });
    res.end(`<!doctype html><html lang="vi"><meta charset="utf-8"><title>Workboard</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 24px"><h1 style="font-size:20px">Chưa mở được trang đăng nhập ${label}</h1><p>${text}</p><p>Đóng thẻ này và quay lại bảng Workboard, mục Tài khoản ${provider === 'claude' ? 'Claude' : provider === 'chatgpt' ? 'ChatGPT' : 'Google AI'}.</p></body></html>`);
  }
}

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(paths.public, rel);
  if (!file.startsWith(path.resolve(paths.public) + path.sep) && file !== path.resolve(paths.public)) return send(res, 403, { error: 'Không được phép.' });
  fs.readFile(file, (error, data) => {
    if (error) return send(res, 404, { error: 'Không tìm thấy.' });
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}

// ---------------------------------------------------------------------- routes

const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const source = pattern.replace(/:(\w+)/g, (_, key) => {
    keys.push(key);
    return '([\\w-]+)';
  });
  routes.push({ method, regex: new RegExp(`^${source}$`), keys, handler });
};

const ok = { ok: true };

/** What this machine has, for choosing how many agents work at the same time: each is a process of its own. */
route('GET', '/api/machine', () => ({ cores: os.availableParallelism(), memory: os.totalmem(), free: os.freemem(), most: MAX_AGENTS }));

/** `home` tells another copy of Workboard on this machine whether this board is its own (running.mjs). */
route('GET', '/api/health', () => ({ ok: true, app: 'workboard', home: HOME, runs: d.liveRunCount() }));
// Stop the server. It may be running in the background with no window to close, so the
// board and the launcher need a way to end it. Runs under way are stopped only when asked to.
route('POST', '/api/quit', ({ body }) => {
  const live = d.liveRunCount();
  if (live && !body.force) fail(409, `Còn ${live} lượt đang chạy. Dừng chúng trước, hoặc chọn tắt cả khi đang chạy.`);
  setTimeout(() => bus.emit('quit'), 150);
  return { ok: true, stopped: live };
});

// workspaces
route('POST', '/api/workspaces', ({ body }) => d.addWorkspace(body));
route('PATCH', '/api/workspaces/:id', ({ params, body }) => d.updateWorkspace(params.id, body));
route('DELETE', '/api/workspaces/:id', async ({ params }) => {
  await d.removeWorkspace(params.id);
  return ok;
});
route('POST', '/api/workspaces/:id/refresh', ({ params }) => d.refreshWorkspace(params.id));
// The desktop helpers resolve once the program has started, and reject when it cannot: always awaited,
// so a failure is an answer to this request instead of an unhandled rejection.
route('POST', '/api/workspaces/:id/open', async ({ params }) => {
  await desktop.openFolder(store.get('workspaces', params.id)?.path);
  return ok;
});
route('POST', '/api/pick-folder', async () => ({ path: await desktop.pickFolder() }));

// what Claude Code already has on this machine
route('GET', '/api/claude/projects', ({ query }) => {
  const added = new Map(store.list('workspaces').map((w) => [path.resolve(w.path).toLowerCase(), w.id]));
  return {
    projects: knownProjects({ refresh: query.get('refresh') === '1' }).map((p) => ({ ...p, workspaceId: added.get(p.path.toLowerCase()) || null })),
  };
});
/** Sessions of Workboard's own runs are its working memory, not something to offer for reuse. */
const ownSessions = () => new Set(store.list('runs').map((r) => r.sessionId).filter(Boolean));
const needWorkspace = (id) => store.get('workspaces', id) || fail(404, 'Không tìm thấy dự án.');
route('GET', '/api/workspaces/:id/sessions', ({ params }) => ({
  sessions: sessionsFor(needWorkspace(params.id).path, { ownIds: ownSessions() }),
}));
route('POST', '/api/workspaces/:id/sessions/:sid/continue', ({ params, body }) => d.continueSession(params.id, params.sid, body));
route('POST', '/api/workspaces/:id/sessions/:sid/open', async ({ params }) => {
  const workspace = needWorkspace(params.id);
  const session = sessionInfo(workspace.path, params.sid) || fail(404, 'Không tìm thấy phiên này.');
  if (!session.provider) fail(409, 'Không xác định được phiên này chạy bằng Claude hay DeepSeek.');
  await desktop.openClaudeTerminal({
    cwd: workspace.path,
    settingsFile: providers.providerArgs(session.provider)[1],
    args: ['--resume', session.id],
    title: `Claude: ${workspace.name}`,
    ...(session.provider === 'claude' ? { env: claude.envFor(claude.runAs(claude.activeAccount().id)) } : {}),
  });
  return ok;
});

// lines of work
route('POST', '/api/threads', ({ body }) => d.createThread(body));
route('PATCH', '/api/threads/:id', ({ params, body }) => d.updateThread(params.id, body));
route('DELETE', '/api/threads/:id', async ({ params }) => ({ ok: true, ...(await d.removeThread(params.id)) }));
route('GET', '/api/threads/:id/diff', ({ params, query }) => d.threadDiff(params.id, { full: query.get('full') === '1' }));
route('POST', '/api/threads/:id/merge', ({ params }) => d.mergeThread(params.id));
// Pushing a branch and opening a pull request leave the machine: only ever from the user's button.
route('POST', '/api/threads/:id/pr', ({ params }) => d.pullRequestForThread(params.id));

// missions
route('POST', '/api/missions', ({ body }) => d.createMission(body));
route('POST', '/api/missions/:id/followup', ({ params, body }) => d.followUp(params.id, body.text, { target: body.target || 'auto', attachments: body.attachments, from: body.from }));
route('POST', '/api/missions/:id/pr', ({ params }) => d.pullRequestForMission(params.id));
route('POST', '/api/missions/:id/verify', ({ params }) => d.verifyMission(params.id));
route('PATCH', '/api/missions/:id', ({ params, body }) => d.setMissionOptions(params.id, body));
route('POST', '/api/missions/:id/review', ({ params }) => d.reviewMission(params.id));
route('DELETE', '/api/missions/:id', async ({ params }) => {
  await d.deleteMission(params.id);
  return ok;
});
route('POST', '/api/missions/:id/plan', async ({ params }) => {
  await d.planMission(params.id);
  return ok;
});
route('POST', '/api/missions/:id/start', ({ params }) => d.startMission(params.id));
route('POST', '/api/missions/:id/pause', ({ params }) => d.pauseMission(params.id));
route('POST', '/api/missions/:id/stop', ({ params }) => d.stopMission(params.id));
// Do it again: the unfinished part, every task, or from a new plan. Answers once everything is put back.
route('POST', '/api/missions/:id/redo', ({ params, body }) => d.redoMission(params.id, body));
route('POST', '/api/missions/:id/merge', ({ params }) => d.mergeMission(params.id));
route('POST', '/api/missions/:id/resolve-merge', ({ params }) => d.resolveMissionConflict(params.id));
route('POST', '/api/missions/:id/keep', ({ params }) => d.keepMission(params.id));
// Put a finished mission's changes into the project folder as uncommitted edits.
route('POST', '/api/missions/:id/deliver', ({ params }) => d.deliverMission(params.id));
// Commit the handed-over files on the branch that is checked out. Only ever from the user's button (or their own setting).
route('POST', '/api/missions/:id/commit', ({ params }) => d.commitMission(params.id));
route('POST', '/api/missions/:id/discard', ({ params }) => d.discardMission(params.id));
// full=1: whole files, every line, with the changes marked.
route('GET', '/api/missions/:id/diff', ({ params, query }) => d.missionDiff(params.id, { full: query.get('full') === '1' }));
/** Where a mission's result can be run and looked at: its own folder while it has one, else the project folder. */
function missionFolder(mission) {
  // Handed over into the project folder: that is where the result is now.
  if (mission.worktree && !mission.worktree.removed && !mission.worktree.parked) return mission.worktree.path;
  if (mission.worktree?.parked) return store.get('workspaces', mission.workspaceId)?.path || null;
  // Before the first start nobody knows yet: the mission's own folder is made when it starts.
  if (!mission.startedAt && !mission.inplace) return null;
  return store.get('workspaces', mission.workspaceId)?.path || null;
}
const missionState = (id) => ({
  mission: store.get('missions', id) || fail(404, 'Không tìm thấy nhiệm vụ.'),
  folder: missionFolder(store.get('missions', id)),
  checks: store.get('workspaces', store.get('missions', id).workspaceId)?.settings?.checks || [],
  tasks: store.list('tasks').filter((t) => t.missionId === id),
  runs: store
    .list('runs')
    .filter((r) => r.missionId === id && (['starting', 'running'].includes(r.status) || r.pendingPermission))
    .map(publicRun),
  // The last run of every task, ended or not, for a program that follows the mission: `runs` above holds only what is under way.
  lastRuns: store
    .list('tasks')
    .filter((t) => t.missionId === id && t.lastRunId)
    .map((t) => store.get('runs', t.lastRunId))
    .filter(Boolean)
    .map(publicRun),
});
route('GET', '/api/missions/:id', ({ params }) => missionState(params.id));
route('GET', '/api/missions/:id/wait', async ({ params, query }) => {
  const result = await d.waitMission(params.id, Number(query.get('rev') || 0), Number(query.get('timeout') || 30) * 1000);
  return { ...result, ...missionState(params.id) };
});
route('POST', '/api/missions/:id/open', async ({ params }) => {
  const mission = store.get('missions', params.id) || fail(404, 'Không tìm thấy nhiệm vụ.');
  const workspace = store.get('workspaces', mission.workspaceId);
  await desktop.openFolder(mission.worktree && !mission.worktree.removed && !mission.worktree.parked ? mission.worktree.path : workspace?.path);
  return ok;
});

// tasks
route('POST', '/api/missions/:id/tasks', ({ params, body }) => d.addTask(params.id, body));
route('PATCH', '/api/tasks/:id', ({ params, body }) => d.updateTask(params.id, body));
route('DELETE', '/api/tasks/:id', ({ params }) => {
  d.removeTask(params.id);
  return ok;
});
route('POST', '/api/tasks/:id/retry', ({ params, body }) => d.retryTask(params.id, body));
route('POST', '/api/tasks/:id/skip', ({ params }) => d.skipTask(params.id));
route('POST', '/api/tasks/:id/approve', ({ params }) => d.approveTask(params.id));
route('POST', '/api/tasks/:id/resolve', ({ params }) => d.resolveTask(params.id));
route('POST', '/api/tasks/:id/message', async ({ params, body }) => {
  await d.continueTask(params.id, body.text, { attachments: body.attachments });
  return ok;
});
route('GET', '/api/tasks/:id/diff', ({ params, query }) => d.taskDiff(params.id, { full: query.get('full') === '1' }));

// runs
route('GET', '/api/runs/:id/events', ({ params, query }) => ({ events: d.runEvents(params.id, Number(query.get('after') || 0)) }));
route('POST', '/api/runs/:id/stop', ({ params }) => publicRun(d.stopRun(params.id)));
route('POST', '/api/runs/:id/message', async ({ params, body }) => d.messageRun(params.id, body.text));
route('POST', '/api/runs/:id/permission', ({ params, body }) => publicRun(d.answerPermission(params.id, body.requestId, body)));
route('POST', '/api/runs/:id/open', async ({ params }) => {
  const run = store.get('runs', params.id) || fail(404, 'Không tìm thấy lượt chạy.');
  if (!run.sessionId) fail(409, 'Lượt chạy này chưa có phiên để mở.');
  if (run.provider === 'google') {
    // The conversation lives in the account that ran it.
    const account = google.accountById(run.account || google.MACHINE) || fail(409, 'Tài khoản Google của lượt chạy này đã bị gỡ.');
    await desktop.openAgyTerminal({ cwd: run.cwd, account: google.runAs(account.id), args: ['--conversation', run.sessionId], title: `Workboard google ${run.model}` });
    return ok;
  }
  if (run.provider === 'claude') {
    // The conversation lives in the config folder of the account that ran it.
    const account = claude.accountById(run.account || claude.MACHINE) || fail(409, 'Tài khoản Claude của lượt chạy này đã bị gỡ.');
    await desktop.openClaudeTerminal({
      cwd: run.cwd,
      settingsFile: providers.providerArgs('claude')[1],
      args: ['--resume', run.sessionId],
      title: `Workboard claude ${run.model}`,
      env: claude.envFor(claude.runAs(account.id)),
    });
    return ok;
  }
  if (run.provider === 'chatgpt') {
    // The conversation lives in the CODEX_HOME of the account that ran it.
    const account = chatgpt.accountById(run.account || chatgpt.MACHINE) || fail(409, 'Tài khoản ChatGPT của lượt chạy này đã bị gỡ.');
    await desktop.openCodexTerminal({
      cwd: run.cwd,
      args: ['resume', run.sessionId],
      title: `Workboard ChatGPT ${run.model}`,
      env: chatgpt.envFor(chatgpt.runAs(account.id)),
    });
    return ok;
  }
  await desktop.openClaudeTerminal({
    cwd: run.cwd,
    settingsFile: providers.providerArgs(run.provider)[1],
    args: ['--resume', run.sessionId],
    title: `Workboard ${run.provider} ${run.model}`,
  });
  return ok;
});

// providers and settings
route('GET', '/api/providers', () => providers.publicProviders());
route('POST', '/api/providers/check', () => providers.checkAll());
// Claude accounts. Each seat signs in through Claude Code, in a config folder of its own.
route('POST', '/api/providers/claude/check', async () => {
  await providers.checkCli();
  await claude.checkClaudeAccounts();
  d.tick();
  return providers.publicProviders();
});
route('POST', '/api/providers/deepseek/key', async ({ body }) => {
  providers.setDeepseekKey(typeof body.key === 'string' && body.key.trim() ? body.key : null);
  await providers.checkDeepseek();
  // Work that waits for DeepSeek, or for anyone at all, may go on.
  d.tick();
  return providers.publicProviders();
});
// Google accounts. Adding one: agy gives Google's sign-in address, the user signs in in their
// browser and pastes the code Google shows; Workboard never sees a password.
route('POST', '/api/providers/google/check', async () => {
  await google.checkGoogle();
  return providers.publicProviders();
});
route('POST', '/api/google/accounts', ({ body }) => google.startLogin({ account: body.machine === true ? google.MACHINE : body.account }));
route('POST', '/api/google/logins/:id/code', ({ params, body }) => google.finishLogin(params.id, body.code));
route('DELETE', '/api/google/logins/:id', ({ params }) => google.cancelLogin(params.id));
route('POST', '/api/google/accounts/:id/use', async ({ params }) => {
  const out = await google.setActive(params.id);
  // Work that waits for Google goes on, now on this account.
  d.tick();
  return out;
});
route('POST', '/api/google/accounts/:id/refresh', async ({ params }) => {
  await google.checkAccount(params.id);
  d.tick();
  return google.publicGoogle();
});
route('POST', '/api/google/accounts/:id/try', ({ params }) => google.tryAccount(params.id));
route('PATCH', '/api/google/accounts/:id', ({ params, body }) => google.renameAccount(params.id, body.label));
route('DELETE', '/api/google/accounts/:id', ({ params }) => google.removeAccount(params.id));
// Claude accounts. Each further seat signs in through Claude Code itself, in a config folder
// of its own; the board shows the address Claude prints and passes the pasted code back.
route('GET', '/api/claude/accounts', () => claude.publicClaude());
route('POST', '/api/claude/accounts', ({ body }) => claude.startLogin({ account: body.machine === true ? claude.MACHINE : body.account }));
route('POST', '/api/claude/logins/:id/code', ({ params, body }) => claude.finishLogin(params.id, body.code));
route('DELETE', '/api/claude/logins/:id', ({ params }) => claude.cancelLogin(params.id));
route('POST', '/api/claude/accounts/:id/use', async ({ params }) => {
  const out = await claude.setActive(params.id);
  d.tick();
  return out;
});
route('POST', '/api/claude/accounts/:id/refresh', async ({ params }) => {
  await claude.checkAccount(params.id);
  d.tick();
  return claude.publicClaude();
});
route('POST', '/api/claude/accounts/:id/try', ({ params }) => claude.tryAccount(params.id));
route('PATCH', '/api/claude/accounts/:id', ({ params, body }) => claude.renameAccount(params.id, body.label));
route('DELETE', '/api/claude/accounts/:id', ({ params }) => claude.removeAccount(params.id));
// ChatGPT accounts. Each runs Codex in a CODEX_HOME of its own; the sign-in is Codex's
// device-code flow, which the board shows as a link and a code and follows to the end.
route('POST', '/api/providers/chatgpt/check', async () => {
  await chatgpt.checkChatGPT();
  return providers.publicProviders();
});
route('POST', '/api/chatgpt/accounts', ({ body }) => chatgpt.startLogin({ account: body.machine === true ? chatgpt.MACHINE : body.account }));
route('POST', '/api/chatgpt/logins/:id/finish', ({ params }) => chatgpt.completeLogin(params.id));
route('DELETE', '/api/chatgpt/logins/:id', ({ params }) => chatgpt.cancelLogin(params.id));
route('POST', '/api/chatgpt/accounts/:id/use', async ({ params }) => {
  const out = await chatgpt.setActive(params.id);
  d.tick();
  return out;
});
route('POST', '/api/chatgpt/accounts/:id/refresh', async ({ params }) => {
  await chatgpt.checkAccount(params.id);
  d.tick();
  return chatgpt.publicChatGPT();
});
route('POST', '/api/chatgpt/accounts/:id/try', ({ params }) => chatgpt.tryAccount(params.id));
route('PATCH', '/api/chatgpt/accounts/:id', ({ params, body }) => chatgpt.renameAccount(params.id, body.label));
route('DELETE', '/api/chatgpt/accounts/:id', ({ params }) => chatgpt.removeAccount(params.id));
route('POST', '/api/chatgpt/models/sync', async () => {
  const catalog = await chatgpt.refreshCatalog();
  const mine = getSettings().models.chatgpt || [];
  const synced = catalog.models.map((m) => {
    const known = mine.find((k) => k.id === m.id);
    return { id: m.id, label: known?.label || m.label, ...(typeof known?.vision === 'boolean' ? { vision: known.vision } : {}) };
  });
  const extra = mine.filter((k) => !synced.some((m) => m.id === k.id));
  updateSettings({ models: { chatgpt: [...synced, ...extra] } });
  return { catalog, settings: getSettings() };
});
// The model list from agy itself, for the account in use. Labels the user gave are kept.
route('POST', '/api/google/models/sync', async () => {
  const catalog = await google.refreshCatalog();
  const mine = getSettings().models.google || [];
  const synced = catalog.models.map((m) => {
    const known = mine.find((k) => k.id === m.id);
    return { id: m.id, label: known?.label || m.label, ...(typeof known?.vision === 'boolean' ? { vision: known.vision } : {}) };
  });
  const extra = mine.filter((k) => !synced.some((m) => m.id === k.id));
  updateSettings({ models: { google: [...synced, ...extra] } });
  return { catalog, settings: getSettings() };
});
// One very short question to the Claude model for light work, only to read how full the limit windows are.
route('POST', '/api/providers/claude/measure', () => measureClaude());
route('POST', '/api/providers/claude/login', async () => {
  return claude.startLogin({ account: claude.activeAccount().id });
});
// Registering the tools with Claude Code edits the user's Claude config, so it only
// ever happens from this explicit button.
route('POST', '/api/claude-link', ({ body }) => (body.op === 'remove' ? unlinkClaude() : linkClaude()));
// One model, one word: does it run, and as which model. Costs a few thousand tokens of that model.
route('POST', '/api/models/check', async ({ body }) => {
  const provider = String(body.provider || '');
  const model = String(body.model || '').trim();
  if (!providers.PROVIDERS.includes(provider) || !/^[\w.\-:\[\]]{1,80}$/.test(model)) fail(400, 'Model không hợp lệ.');
  return { provider, model, ...(await providers.checkModel(provider, model)) };
});
route('PATCH', '/api/settings', async ({ body }) => {
  const before = getSettings().cli?.bin || null;
  const next = updateSettings(body);
  if ((next.cli?.bin || null) !== before) {
    await providers.checkCli();
  }
  providers.refreshSettingsFiles();
  // Whether a provider is switched on is part of what the board shows about it.
  if (body?.providers) bus.emit('providers', providers.publicProviders());
  d.tick();
  return next;
});

// ---------------------------------------------------------------------- app

export function createApp({ port }) {
  const allowedHosts = () => new Set([`127.0.0.1:${port()}`, `localhost:${port()}`]);

  return async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://127.0.0.1');
    } catch {
      return send(res, 400, { error: 'Địa chỉ không hợp lệ.' });
    }
    const { pathname } = url;

    // This server can start agents on the user's files, so it only answers pages
    // it served itself: a foreign site's request carries another Origin or Host.
    const hosts = allowedHosts();
    if (!hosts.has(req.headers.host || '')) return send(res, 403, { error: 'Máy chủ này chỉ phục vụ trên 127.0.0.1.' });
    const origin = req.headers.origin;
    if (origin && !hosts.has(origin.replace(/^https?:\/\//, ''))) return send(res, 403, { error: 'Yêu cầu từ trang khác bị từ chối.' });

    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Không hỗ trợ.' });
      return serveStatic(res, pathname);
    }

    if (pathname === '/api/snapshot' && req.method === 'GET') return send(res, 200, snapshot(port()));

    // Attached files travel as raw bytes, so they do not go through the JSON routes below.
    if (pathname === '/api/attachments' && req.method === 'POST') {
      try {
        if (origin === undefined && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') fail(403, 'Yêu cầu từ trang khác bị từ chối.');
        const buffer = await readRaw(req, attachments.MAX_UPLOAD);
        if (!buffer.length) fail(400, 'Tệp rỗng.');
        return send(res, 200, attachments.saveUpload(url.searchParams.get('name') || 'tep', buffer));
      } catch (error) {
        return send(res, error instanceof HttpError ? error.status : 500, { error: error.message || 'Không nhận được tệp.' });
      }
    }
    const attached = /^\/api\/attachments\/(at_[a-z0-9]+)$/.exec(pathname);
    if (attached && req.method === 'GET') return serveAttachment(res, attached[1]);

  // Opened as a page in a new tab: it answers with Google's address, or with a page that says why not.
  const signIn = /^\/api\/google\/logins\/([\w-]+)\/open$/.exec(pathname);
  if (signIn && req.method === 'GET') return openSignIn(res, signIn[1], 'google');
  const claudeSignIn = /^\/api\/claude\/logins\/([\w-]+)\/open$/.exec(pathname);
  if (claudeSignIn && req.method === 'GET') return openSignIn(res, claudeSignIn[1], 'claude');
  const chatgptSignIn = /^\/api\/chatgpt\/logins\/([\w-]+)\/open$/.exec(pathname);
  if (chatgptSignIn && req.method === 'GET') return openSignIn(res, chatgptSignIn[1], 'chatgpt');

    if (pathname === '/api/stream' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
      res.write(': connected\n\n');
      clients.add(res);
      const ping = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {}
      }, 20_000);
      req.on('close', () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }

    for (const r of routes) {
      if (r.method !== req.method) continue;
      const match = r.regex.exec(pathname);
      if (!match) continue;
      try {
        if (req.method !== 'GET' && origin === undefined && req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') {
          fail(403, 'Yêu cầu từ trang khác bị từ chối.');
        }
        const body = req.method === 'GET' ? {} : await readBody(req);
        const params = Object.fromEntries(r.keys.map((key, i) => [key, match[i + 1]]));
        const result = await r.handler({ params, body, query: url.searchParams, req });
        return send(res, 200, result ?? ok);
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 500;
        if (status >= 500) console.error('[workboard]', error);
        return send(res, status, { error: error.message || 'Lỗi không rõ.' });
      }
    }
    return send(res, 404, { error: `Không có ${req.method} ${pathname}` });
  };
}
