// A stand-in for the Codex CLI's app-server, so the whole board can be exercised without a
// ChatGPT account or a token. It speaks the JSON-RPC stream Codex uses over stdio.
//
// Sign-in: the machine's own in <CODEX_HOME>/auth.json ({ "email", "planType", "workspaceName" });
// an added account's in its own CODEX_HOME. `account/login/start` completes after
// FAKE_CODEX_LOGIN_DELAY ms and writes auth.json, as the browser sign-in would.
//
// Requests the server sends to the client (approvals) are answered by the test's own engine,
// so the same ownership and publishing rules are exercised.
//
// Markers in the task brief / prompt:
//   [[write:path|text]]    a file change, offered for approval first
//   [[rawwrite:path|text]] write a file without asking (as a command would)
//   [[bash:command]]       a command, offered for approval first
//   [[slow:ms]]            pause mid-turn and take steering messages
//   [[pause:ms]]           pause without taking messages
//   [[cglimit]]            the account's ChatGPT usage limit runs out ([[cglimit:2h|name]])
//   [[cgauth]]             the ChatGPT sign-in is gone ([[cgauth:name]])
//   [[fail]] / [[overload]]  the turn fails in that way
//   [[burn:tokens]]        report a large token use
//   [[ask:question]] / [[blocked:reason]]  finish with that STATUS line
//   [[team:fact]]          add a TEAM line to the report
//   [[read:path]] [[run:command]] [[say:text]] [[wait:ms]]  steps for the demo board, in order
//   <<plan>>{...}<<end>>   the plan answer when an output schema asks for one
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { scripted } from '../demo/script.mjs';

const argv = process.argv.slice(2);
const flag = (name) => {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : null;
};
if (argv.includes('--version')) {
  console.log('codex-cli 9.9.9 (Fake Codex)');
  process.exit(0);
}
const HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const WORKBOARD_HOME = process.env.WORKBOARD_HOME || os.tmpdir();
const profile = Boolean(HOME && WORKBOARD_HOME && path.resolve(HOME).toLowerCase().startsWith(path.join(path.resolve(WORKBOARD_HOME), 'chatgpt').toLowerCase() + path.sep));
const profileId = profile ? path.basename(path.dirname(path.resolve(HOME))) : null;
const authFile = path.join(HOME, 'auth.json');
const limitsFile = path.join(HOME, 'fake-codex.json');
const readJson = (file, fallback = null) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
};
const writeJson = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
};
const auth = () => readJson(authFile);
const loginEmail = () => process.env.FAKE_CODEX_LOGIN_EMAIL || 'hai@example.com';
const loginPlan = () => process.env.FAKE_CODEX_LOGIN_PLAN || 'plus';
const machineEmail = () => process.env.FAKE_CODEX_EMAIL || 'may@example.com';
function loggedIn() {
  if (process.env.FAKE_CODEX_LOGGED_OUT === '1') return false;
  if (auth()) return true;
  return !profile && Boolean(process.env.FAKE_CODEX_EMAIL || process.env.FAKE_CODEX_ALWAYS_IN);
}
function accountInfo() {
  if (!loggedIn()) return null;
  const file = auth() || {};
  return {
    type: 'chatgpt',
    email: file.email || (profile ? loginEmail() : machineEmail()),
    planType: file.planType || (profile ? loginPlan() : process.env.FAKE_CODEX_PLAN || 'plus'),
    workspaceName: file.workspaceName || null,
  };
}
function accountName() {
  if (!profile) return 'machine';
  const email = accountInfo()?.email || '';
  return email ? email.split('@')[0] : profileId || 'profile';
}
const markApplies = (mark) => {
  if (!mark?.arg) return true;
  const wanted = mark.arg.trim();
  const names = new Set([profile ? null : 'machine', accountName(), accountInfo()?.email, profileId, 'chatgpt'].filter(Boolean).map((v) => String(v).toLowerCase()));
  if (names.has(wanted.toLowerCase())) return true;
  const after = wanted.includes('|') ? wanted.slice(wanted.lastIndexOf('|') + 1) : wanted;
  return names.has(after.toLowerCase());
};
const durationMs = (text) => {
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/i.exec(String(text || '').trim());
  if (!m) return null;
  return Number(m[1]) * { ms: 1, s: 1000, m: 60_000, h: 3600_000, d: 86_400_000 }[(m[2] || 's').toLowerCase()];
};
const limitReset = (mark) => {
  const arg = mark?.arg || '';
  if (!arg) return 3600_000;
  const before = arg.includes('|') ? arg.slice(0, arg.lastIndexOf('|')) : arg;
  return durationMs(before) || 3600_000;
};
/** "path|text" split at the first bar only: the text may hold bars of its own. */
const cut = (arg) => {
  const at = arg.indexOf('|');
  return at < 0 ? [arg] : [arg.slice(0, at), arg.slice(at + 1)];
};
const marksIn = (text) => [...String(text || '').matchAll(/\[\[(\w+)(?::([^\]\n]*))?\]\]/g)].map((m) => ({ name: m[1], arg: m[2] || '' }));

fs.mkdirSync(WORKBOARD_HOME, { recursive: true });
fs.appendFileSync(path.join(WORKBOARD_HOME, 'fake-codex.log'), `${JSON.stringify({ argv, codexHome: HOME, profile: profileId, cwd: process.cwd() })}\n`);

if (argv[0] !== 'app-server') {
  process.stderr.write(`fake codex: unknown call ${argv.join(' ')}\n`);
  process.exit(2);
}

// The real one remarks on settings it does not know at every start, in colours, whatever is asked of it afterwards.
if (/^base_url/m.test(fs.existsSync(path.join(HOME, 'config.toml')) ? fs.readFileSync(path.join(HOME, 'config.toml'), 'utf8') : '')) {
  process.stderr.write(`\x1b[2m2026-12-26T20:01:07.505817Z\x1b[0m \x1b[31mERROR\x1b[0m \x1b[2mcodex_app_server\x1b[0m\x1b[2m:\x1b[0m Codex is ignoring 1 unrecognized configuration settings. Check for typos or deprecated settings.\n  user (${path.join(HOME, 'config.toml')}): \`base_url\` is ignored.\n`);
}

const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const respond = (id, result) => out({ id, result });
const fail = (id, message, code = -32000) => out({ id, error: { code, message } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let initialized = false;
let serverNext = 0;
const waiting = new Map();
const threads = new Map();
let active = null;

function rateLimits(usedPercent, weekPercent, resetMs = 3600_000, weekResetMs = 7 * 86400_000) {
  const plan = accountInfo()?.planType || 'plus';
  const snapshot = {
    limitId: 'codex',
    limitName: null,
    normalModelSlug: null,
    primary: { usedPercent, windowDurationMins: 300, resetsAt: Math.floor((Date.now() + resetMs) / 1000) },
    secondary: { usedPercent: weekPercent, windowDurationMins: 10080, resetsAt: Math.floor((Date.now() + weekResetMs) / 1000) },
    credits: { hasCredits: false, unlimited: false, balance: null },
    individualLimit: null,
    spendControlReached: usedPercent >= 100 || weekPercent >= 100,
    planType: plan,
    rateLimitReachedType: usedPercent >= 100 || weekPercent >= 100 ? 'rate_limit_reached' : null,
  };
  return snapshot;
}

function currentLimits() {
  const file = readJson(limitsFile, {}) || {};
  const used = Number(file.used ?? process.env.FAKE_CODEX_USED ?? 0);
  const week = Number(file.week ?? process.env.FAKE_CODEX_WEEK ?? 0);
  return {
    used: Math.max(0, Math.min(100, used)),
    week: Math.max(0, Math.min(100, week)),
    ordinaryUsageAllowed: file.ordinaryUsageAllowed !== false && used < 100 && week < 100,
    resetMs: Number(file.resetMs || 3600_000),
    weekResetMs: Number(file.weekResetMs || 7 * 86400_000),
  };
}

function threadOf(id, params = {}) {
  const existing = threads.get(id);
  const thread = existing || {
    id,
    sessionId: id,
    cwd: params.cwd || process.cwd(),
    model: params.model || 'gpt-6.1-sol',
    modelProvider: 'openai',
    approvalPolicy: params.approvalPolicy || 'on-request',
    approvalsReviewer: 'user',
    sandbox: params.sandbox || 'read-only',
    status: { type: 'idle' },
    usage: { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 },
    items: [],
  };
  Object.assign(thread, {
    cwd: params.cwd || thread.cwd,
    model: params.model || thread.model,
    modelProvider: params.modelProvider || thread.modelProvider,
    approvalPolicy: params.approvalPolicy || thread.approvalPolicy,
    approvalsReviewer: params.approvalsReviewer || thread.approvalsReviewer,
    sandbox: params.sandbox || thread.sandbox,
  });
  threads.set(id, thread);
  return thread;
}

function askClient(method, params) {
  const id = serverNext++;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    out({ id, method, params });
  });
}

function emit(method, params) {
  out({ method, params });
}

function itemEvent(method, thread, turnId, item) {
  const at = Date.now();
  emit(method, {
    item,
    threadId: thread.id,
    turnId,
    ...(method === 'item/started' ? { startedAtMs: at } : { completedAtMs: at }),
  });
}

function addUsage(thread, last) {
  const total = {
    inputTokens: thread.usage.inputTokens + (last.inputTokens || 0),
    cachedInputTokens: thread.usage.cachedInputTokens + (last.cachedInputTokens || 0),
    cacheWriteInputTokens: thread.usage.cacheWriteInputTokens + (last.cacheWriteInputTokens || 0),
    outputTokens: thread.usage.outputTokens + (last.outputTokens || 0),
    reasoningOutputTokens: thread.usage.reasoningOutputTokens + (last.reasoningOutputTokens || 0),
    totalTokens: thread.usage.totalTokens + (last.totalTokens || 0),
  };
  thread.usage = total;
  return { total, last };
}

function sendAgentMessage(thread, turn, text, phase = 'final_answer') {
  const id = `msg_${crypto.randomUUID()}`;
  const item = { type: 'agentMessage', id, text: '', phase, memoryCitation: null };
  itemEvent('item/started', thread, turn.id, item);
  itemEvent('item/completed', thread, turn.id, { ...item, text });
  emit('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: id, delta: text });
  turn.items.push({ ...item, text });
}

function finishTurn(thread, turn, status, { error = null, text = '', extra = [] } = {}) {
  if (status === 'completed' && text) sendAgentMessage(thread, turn, text);
  const last = turn.usageLast || { inputTokens: 800, cachedInputTokens: 200, cacheWriteInputTokens: 0, outputTokens: 40, reasoningOutputTokens: 0, totalTokens: 840 };
  const usage = addUsage(thread, last);
  emit('thread/tokenUsage/updated', { threadId: thread.id, turnId: turn.id, tokenUsage: { total: usage.total, last: usage.last, modelContextWindow: 400000 } });
  emit('turn/completed', {
    threadId: thread.id,
    turn: {
      id: turn.id,
      rootTurnId: turn.id,
      items: [...turn.items, ...extra],
      itemsView: 'summary',
      status,
      error,
      startedAt: turn.startedAt,
      completedAt: Math.floor(Date.now() / 1000),
      durationMs: Date.now() - turn.startedMs,
    },
  });
  if (active?.id === turn.id) active = null;
}

async function slow(thread, turn, ms, { steer = false } = {}) {
  const until = Date.now() + ms;
  while (Date.now() < until && !turn.interrupted) {
    if (steer) {
      while (turn.steers.length) {
        const say = turn.steers.shift();
        turn.notes.push(`Đã nhận chỉ dẫn: ${say}`);
        const item = { type: 'userMessage', id: `usr_${crypto.randomUUID()}`, content: [{ type: 'text', text: say }] };
        itemEvent('item/started', thread, turn.id, item);
        itemEvent('item/completed', thread, turn.id, item);
      }
    }
    await sleep(20);
  }
}

async function change(thread, turn, rel, content, { raw = false } = {}) {
  const file = path.resolve(thread.cwd, rel);
  const exists = fs.existsSync(file);
  const id = `exec-${crypto.randomUUID()}`;
  const changes = [{ path: file, kind: { type: exists ? 'update' : 'add' }, diff: content }];
  const item = { type: 'fileChange', id, changes, status: 'inProgress' };
  if (!raw) {
    itemEvent('item/started', thread, turn.id, item);
    const answer = await askClient('item/fileChange/requestApproval', {
      threadId: thread.id,
      turnId: turn.id,
      itemId: id,
      startedAtMs: Date.now(),
      reason: null,
      grantRoot: null,
    });
    const accepted = answer?.result?.decision === 'accept';
    if (accepted) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content.replace(/\\n/g, '\n'));
      turn.notes.push(exists ? `Đã sửa ${rel}` : `Đã ghi ${rel}`);
    } else turn.notes.push(`Không được sửa ${rel}`);
    itemEvent('item/completed', thread, turn.id, { ...item, status: accepted ? 'completed' : 'declined' });
    turn.items.push({ ...item, status: accepted ? 'completed' : 'declined' });
    return accepted;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content.replace(/\\n/g, '\n'));
  turn.notes.push(`Đã ghi ${rel}`);
  return true;
}

/** A command that needs nobody's approval, and what it printed. */
async function looked(thread, turn, text, output = 'ok') {
  const item = { type: 'commandExecution', id: `exec-${crypto.randomUUID()}`, command: text, cwd: thread.cwd, status: 'inProgress', commandActions: [{ type: 'unknown', command: text }] };
  itemEvent('item/started', thread, turn.id, item);
  await sleep(Number(process.env.FAKE_CODEX_DELAY || 10));
  itemEvent('item/completed', thread, turn.id, { ...item, status: 'completed', exitCode: 0, aggregatedOutput: `${output}\n` });
}

async function command(thread, turn, text) {
  const id = `exec-${crypto.randomUUID()}`;
  const item = {
    type: 'commandExecution',
    id,
    pluginId: null,
    scriptPath: null,
    command: text,
    cwd: thread.cwd,
    processId: null,
    source: 'agent',
    status: 'inProgress',
    commandActions: [{ type: 'unknown', command: text }],
  };
  itemEvent('item/started', thread, turn.id, item);
  const answer = await askClient('item/commandExecution/requestApproval', {
    kind: 'command',
    threadId: thread.id,
    turnId: turn.id,
    itemId: id,
    startedAtMs: Date.now(),
    environmentId: 'local',
    reason: 'Run this command?',
    command: text,
    cwd: thread.cwd,
    commandActions: [{ type: 'unknown', command: text }],
    availableDecisions: ['accept', 'cancel'],
  });
  const accepted = answer?.result?.decision === 'accept';
  turn.notes.push(accepted ? `Đã chạy ${text}` : `Không được chạy ${text}`);
  itemEvent('item/completed', thread, turn.id, {
    ...item,
    status: accepted ? 'completed' : 'declined',
    exitCode: accepted ? 0 : null,
    aggregatedOutput: accepted ? 'ok\n' : '',
  });
  turn.items.push({ ...item, status: accepted ? 'completed' : 'declined' });
  return accepted;
}

function schemaKind(schema) {
  if (!schema) return null;
  try {
    const props = Object.keys(schema.properties || {});
    if (props.includes('fixes') && props.includes('tasks')) return 'followup';
    if (props.includes('fixes')) return 'final';
    if (props.includes('fix')) return 'check';
  } catch {}
  return 'plan';
}

function defaultPlan(text) {
  const goal = (/GOAL \(from the user\)\n([\s\S]*?)\n\nREPOSITORY/.exec(text)?.[1] || 'Việc mẫu').trim();
  return {
    title: goal.split('\n')[0].slice(0, 50),
    summary: 'Kế hoạch mẫu của Codex giả lập.',
    context: 'Kiểm thử bằng lệnh npm test.',
    tasks: [
      { key: 'khao-sat', title: 'Khảo sát mã hiện có', role: 'scout', tier: 'light', brief: 'Đọc mã liên quan.', files: [], dependsOn: [] },
      { key: 'thuc-hien', title: 'Thực hiện thay đổi', role: 'build', tier: 'medium', brief: 'Sửa theo mục tiêu. [[write:fake-output.txt|done]]', files: ['fake-output.txt'], dependsOn: ['khao-sat'] },
      { key: 'ra-soat', title: 'Rà soát kết quả', role: 'review', tier: 'heavy', brief: 'Đọc thay đổi và báo cáo.', files: [], dependsOn: ['thuc-hien'] },
    ],
  };
}

async function runTurn(thread, turn, text, outputSchema) {
  const kind = schemaKind(outputSchema);
  const demo = scripted(text);
  if (demo.tokens) {
    const [input, output, cached] = demo.tokens;
    turn.usageLast = { inputTokens: input + cached, cachedInputTokens: cached, cacheWriteInputTokens: 0, outputTokens: output, reasoningOutputTokens: 0, totalTokens: input + cached + output };
  }
  emit('account/rateLimits/updated', { rateLimits: rateLimits(currentLimits().used, currentLimits().week, currentLimits().resetMs, currentLimits().weekResetMs) });
  emit('turn/started', { threadId: thread.id, turn: { id: turn.id, rootTurnId: turn.id, items: [], itemsView: 'notLoaded', status: 'inProgress', error: null, startedAt: turn.startedAt, completedAt: null, durationMs: null } });
  await sleep(Number(process.env.FAKE_CODEX_DELAY || 10));
  const workerBrief = !kind && text.includes('# Your task');
  const retried = /Another agent began this task and was cut off|Your last turn was cut off/.test(text);
  const limit = marksIn(text).find((m) => (m.name === 'cglimit' || (m.name === 'limit' && m.arg === 'chatgpt')) && markApplies(m));
  if (limit && !workerBrief) {
    const reset = limitReset(limit);
    emit('account/rateLimits/updated', { rateLimits: rateLimits(100, currentLimits().week, reset, currentLimits().weekResetMs) });
    finishTurn(thread, turn, 'failed', { error: { message: `You've hit your usage limit. Try again in ${Math.round(reset / 60000)} minutes.` } });
    return;
  }
  const authMark = marksIn(text).find((m) => (m.name === 'cgauth' || (m.name === 'auth' && m.arg === 'chatgpt')) && markApplies(m));
  if (authMark && !workerBrief) {
    try {
      fs.rmSync(authFile, { force: true });
    } catch {}
    finishTurn(thread, turn, 'failed', { error: { message: 'Not logged in. Please sign in again.' } });
    return;
  }
  if (!retried && marksIn(text).some((m) => m.name === 'overload')) {
    finishTurn(thread, turn, 'failed', { error: { message: 'The service is temporarily unavailable (529 overloaded).' } });
    return;
  }
  if (kind) {
    await sleep(Number(process.env.FAKE_CODEX_DELAY || 10));
    let answer;
    if (kind === 'plan') {
      if (marksIn(text).some((m) => m.name === 'planfail')) {
        finishTurn(thread, turn, 'failed', { error: { message: 'Simulated planning failure' } });
        return;
      }
      const custom = /<<plan>>([\s\S]*?)<<end>>/.exec(text);
      answer = custom ? JSON.parse(custom[1]) : demo.plan || defaultPlan(text);
    } else if (kind === 'followup') {
      answer = { summary: 'Không thêm việc.', fixes: [], tasks: [] };
    } else {
      answer = { verdict: 'pass', summary: demo.verdict || 'Đạt (ChatGPT).', fix: '', fixes: [] };
    }
    finishTurn(thread, turn, 'completed', { text: JSON.stringify(answer) });
    return;
  }

  let scope = String(text || '');
  if (scope.includes('# Your task')) {
    scope = scope.slice(scope.indexOf('# Your task'));
    const next = scope.indexOf('\n# ', 5);
    if (next > 0) scope = scope.slice(0, next);
  }
  const directives = demo.steps || marksIn(scope);
  const find = (name) => directives.find((d) => d.name === name);
  const notes = [];
  for (const directive of directives) {
    if (turn.interrupted) break;
    if (directive.name === 'read' || directive.name === 'run') await looked(thread, turn, directive.name === 'read' ? `Get-Content ${directive.arg}` : directive.arg, directive.out);
    else if (directive.name === 'say') {
      sendAgentMessage(thread, turn, directive.arg, 'commentary');
      await sleep(Number(process.env.FAKE_CODEX_DELAY || 10));
    } else if (directive.name === 'slow' || directive.name === 'wait') {
      await slow(thread, turn, Number(directive.arg || 200), { steer: true });
    } else if (directive.name === 'pause') {
      await slow(thread, turn, Number(directive.arg || 200), { steer: false });
    } else if (directive.name === 'write') {
      const [rel, content = 'x'] = cut(directive.arg);
      await change(thread, turn, rel, content);
      await sleep(Number(process.env.FAKE_CODEX_DELAY || 10));
    } else if (directive.name === 'rawwrite') {
      const [rel, content = 'x'] = cut(directive.arg);
      await change(thread, turn, rel, content, { raw: true });
    } else if (directive.name === 'bash') {
      await command(thread, turn, directive.arg);
    } else if (
      (directive.name === 'cglimit' && markApplies(directive)) ||
      (directive.name === 'limit' && (directive.arg === 'chatgpt' || (!retried && markApplies(directive))))
    ) {
      const reset = limitReset(directive);
      emit('account/rateLimits/updated', { rateLimits: rateLimits(100, currentLimits().week, reset, currentLimits().weekResetMs) });
      finishTurn(thread, turn, 'failed', { error: { message: `You've hit your usage limit. Try again in ${Math.round(reset / 60000)} minutes.` } });
      return;
    } else if (
      (directive.name === 'cgauth' && markApplies(directive)) ||
      (directive.name === 'auth' && (directive.arg === 'chatgpt' || (!retried && markApplies(directive))))
    ) {
      try {
        fs.rmSync(authFile, { force: true });
      } catch {}
      finishTurn(thread, turn, 'failed', { error: { message: 'Not logged in. Please sign in again.' } });
      return;
    } else if (directive.name === 'burn') {
      turn.usageLast = { inputTokens: Number(directive.arg || 100000), cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 20, reasoningOutputTokens: 0, totalTokens: Number(directive.arg || 100000) + 20 };
    } else if (directive.name === 'team') {
      notes.push(`TEAM: ${directive.arg}`);
    }
  }
  if (turn.interrupted) {
    finishTurn(thread, turn, 'interrupted', { error: null });
    return;
  }
  if (find('fail')) {
    finishTurn(thread, turn, 'failed', { error: { message: 'Simulated failure' } });
    return;
  }
  let closing = 'STATUS: DONE';
  if (find('ask')) closing = `STATUS: NEEDS_INPUT - ${find('ask').arg}`;
  else if (find('blocked')) closing = `STATUS: BLOCKED - ${find('blocked').arg}`;
  const body = `${demo.report || `Đã làm xong phần việc (${thread.model}).`}${notes.length || turn.notes.length ? `\n${[...notes, ...turn.notes].join('\n')}` : ''}\n\n${closing}`;
  finishTurn(thread, turn, 'completed', { text: body });
}

function handleRequest(message) {
  const { id, method } = message;
  const params = message.params || {};
  const thread = params.threadId ? threadOf(params.threadId, params) : null;
  switch (method) {
    case 'initialize':
      if (initialized) return fail(id, 'Already initialized', -32600);
      initialized = true;
      return respond(id, { codexHome: HOME, platformFamily: process.platform === 'win32' ? 'windows' : 'unix', platformOs: process.platform === 'win32' ? 'windows' : 'linux', userAgent: 'fake-codex/9.9.9' });
    case 'account/read': {
      const lim = currentLimits();
      if (lim.accountError) return fail(id, lim.accountError);
      const info = accountInfo();
      return respond(id, { account: info, requiresOpenaiAuth: true, userId: info ? 'user-fake' : null });
    }
    case 'account/rateLimits/read': {
      if (!loggedIn()) return fail(id, 'Not logged in');
      const lim = currentLimits();
      const snapshot = rateLimits(lim.used, lim.week, lim.resetMs, lim.weekResetMs);
      return respond(id, {
        ordinaryUsageAllowed: lim.ordinaryUsageAllowed,
        rateLimits: snapshot,
        rateLimitsByLimitId: { codex: snapshot },
        rateLimitResetCredits: { availableCount: 0, credits: [] },
        accountId: 'fake-account',
        rateLimitUpsell: null,
      });
    }
    case 'model/list':
      return respond(id, {
        data: [
          ['gpt-6.3-astra', 'GPT-6.3-Astra', 'low', ['low', 'medium', 'high', 'xhigh', 'max']],
          ['gpt-6.2-astra', 'GPT-6.2-Astra', 'low', ['low', 'medium', 'high', 'xhigh', 'max']],
          ['gpt-6.2-sol', 'GPT-6.2-Sol', 'medium', ['low', 'medium', 'high', 'xhigh', 'max']],
          ['gpt-6.1-terra', 'GPT-6.1 Terra', 'low', ['low', 'medium', 'high', 'xhigh', 'max']],
          ['gpt-6.1-sol', 'GPT-6.1-Sol', 'medium', ['low', 'medium', 'high', 'xhigh', 'max']],
          ['gpt-6-astra', 'GPT-6-Astra', 'low', ['low', 'medium', 'high', 'xhigh', 'max']],
          ['gpt-6-sol', 'GPT-6-Sol', 'medium', ['low', 'medium', 'high', 'xhigh', 'max']],
        ].map(([mid, label, def, efforts]) => ({
          id: mid,
          model: mid,
          displayName: label,
          defaultReasoningEffort: def,
          supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort, description: '' })),
          inputModalities: ['text', 'image'],
          hidden: false,
          isDefault: mid === 'gpt-6.3-astra',
        })),
        nextCursor: null,
      });
    case 'account/login/start': {
      const loginId = `cg_${crypto.randomUUID()}`;
      const userCode = `FAKE-${loginId.slice(-4).toUpperCase()}`;
      const verificationUrl = 'https://auth.openai.com/codex/device';
      const type = params.type === 'chatgpt' ? 'chatgpt' : 'chatgptDeviceCode';
      respond(id, type === 'chatgpt' ? { type, loginId, authUrl: verificationUrl } : { type, loginId, userCode, verificationUrl });
      setTimeout(() => {
        if (!loggedIn() || profile) writeJson(authFile, { email: loginEmail(), planType: loginPlan(), workspaceName: process.env.FAKE_CODEX_WORKSPACE || null });
        emit('account/login/completed', { success: true, loginId, error: null });
      }, Number(process.env.FAKE_CODEX_LOGIN_DELAY || 250));
      return;
    }
    case 'account/logout':
      try {
        fs.rmSync(authFile, { force: true });
      } catch {}
      return respond(id, {});
    case 'thread/start': {
      const threadId = crypto.randomUUID();
      const thread = threadOf(threadId, params);
      emit('thread/started', { thread });
      return respond(id, {
        approvalPolicy: thread.approvalPolicy,
        approvalsReviewer: thread.approvalsReviewer,
        cwd: thread.cwd,
        model: thread.model,
        modelProvider: thread.modelProvider,
        sandbox: thread.sandbox,
        reasonEffort: null,
        thread,
      });
    }
    case 'thread/resume':
    case 'thread/fork': {
      const parent = params.threadId;
      const idNew = method === 'thread/fork' ? crypto.randomUUID() : parent;
      const thread = threadOf(idNew, { ...params, cwd: params.cwd || threads.get(parent)?.cwd });
      if (method === 'thread/fork' && threads.has(parent)) thread.model = threads.get(parent).model;
      emit('thread/started', { thread });
      return respond(id, {
        approvalPolicy: thread.approvalPolicy,
        approvalsReviewer: thread.approvalsReviewer,
        cwd: thread.cwd,
        model: thread.model,
        modelProvider: thread.modelProvider,
        sandbox: thread.sandbox,
        reasonEffort: null,
        thread,
      });
    }
    case 'turn/start': {
      if (!loggedIn()) return fail(id, 'Not logged in');
      if (!thread) return fail(id, 'thread not found');
      if (active) return fail(id, 'A turn is already running', -32001);
      const turn = {
        id: crypto.randomUUID(),
        threadId: thread.id,
        startedAt: Math.floor(Date.now() / 1000),
        startedMs: Date.now(),
        items: [],
        notes: [],
        steers: [],
        interrupted: false,
        usageLast: null,
      };
      active = turn;
      respond(id, { turn: { id: turn.id, rootTurnId: turn.id, items: [], itemsView: 'notLoaded', status: 'inProgress', error: null, startedAt: turn.startedAt, completedAt: null, durationMs: null } });
      const text = (params.input || []).map((p) => p?.text || '').join('\n');
      setImmediate(() => {
        runTurn(thread, turn, text, params.outputSchema || null).catch((error) => {
          finishTurn(thread, turn, 'failed', { error: { message: error.message } });
        });
      });
      return;
    }
    case 'turn/steer': {
      if (!active || active.id !== params.expectedTurnId) return fail(id, 'No active turn');
      active.steers.push((params.input || []).map((p) => p?.text || '').join('\n'));
      return respond(id, {});
    }
    case 'turn/interrupt': {
      if (!active || active.id !== params.turnId) return fail(id, 'No active turn');
      active.interrupted = true;
      return respond(id, {});
    }
    default:
      return fail(id, `fake codex: unknown method ${method}`, -32601);
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method !== undefined) {
    if (message.id === undefined) return; // client notification
    try {
      handleRequest(message);
    } catch (error) {
      fail(message.id, error.message);
    }
    return;
  }
  if (message.id !== undefined && waiting.has(message.id)) {
    const resolve = waiting.get(message.id);
    waiting.delete(message.id);
    resolve(message);
  }
});
rl.on('close', () => process.exit(0));
