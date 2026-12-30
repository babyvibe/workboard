// One live Codex app-server: a run on a ChatGPT account. It has the same face as RunProcess
// (engine.mjs), so the dispatcher starts, steers and reads it alike.
//
// Codex's app-server speaks JSON-RPC over stdio. Workboard starts a conversation in the task
// folder, asks questions in turns, answers Codex's approval requests itself (the same decision
// policy as Claude Code), and stops or steers a turn in place. The sandbox is read-only so
// every write and every command is offered for approval first: that is what lets Workboard
// keep the file ownership and publishing rules for a ChatGPT run too.
import { EventEmitter } from 'node:events';
import { fitEffort } from './agy.mjs';
import { CodexApp, codexWords } from './codexCli.mjs';
import { classifyFailure, summarizeTool } from './stream.mjs';
import { clip, relPath, uid } from './util.mjs';

const firstLine = (text) => String(text || '').trim().split(/\r?\n/)[0] || '';

function jsonFromText(text) {
  let value = String(text || '').trim();
  value = value.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(value);
  } catch {}
  const start = value.indexOf('{');
  const end = value.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(value.slice(start, end + 1));
    } catch {}
  }
  return null;
}

const ZERO = { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };
function subtract(a = ZERO, b = ZERO) {
  return {
    inputTokens: Math.max(0, (a.inputTokens || 0) - (b.inputTokens || 0)),
    cachedInputTokens: Math.max(0, (a.cachedInputTokens || 0) - (b.cachedInputTokens || 0)),
    cacheWriteInputTokens: Math.max(0, (a.cacheWriteInputTokens || 0) - (b.cacheWriteInputTokens || 0)),
    outputTokens: Math.max(0, (a.outputTokens || 0) - (b.outputTokens || 0)),
    reasoningOutputTokens: Math.max(0, (a.reasoningOutputTokens || 0) - (b.reasoningOutputTokens || 0)),
    totalTokens: Math.max(0, (a.totalTokens || 0) - (b.totalTokens || 0)),
  };
}

function verdictOf(decided) {
  const verdict = typeof decided === 'string' ? decided : decided?.verdict;
  const message = typeof decided === 'object' ? decided?.message : '';
  return { verdict: verdict === 'allow' || verdict === 'deny' ? verdict : 'ask', message: message || '' };
}

/** Why a Codex run failed, in the router's terms. */
export function classifyCodexFailure(text) {
  const t = String(text || '');
  if (/usage limit|rate limit|quota|hit your limit|limit reached|too many requests|\b429\b|exceeded your/i.test(t)) return 'limit';
  if (/not logged in|login required|sign in again|authentication|unauthorized|invalid api key|invalid bearer|refresh token|token expired|session expired|\b401\b|\b403\b/i.test(t)) return 'auth';
  if (/insufficient (quota|balance)|billing|payment required|out of credits|credit balance/i.test(t)) return 'balance';
  if (/invalid model|model .*(not exist|not found|not available)|unknown model|unsupported model/i.test(t)) return 'model';
  if (/overloaded|temporarily unavailable|service unavailable|\b503\b|\b529\b/i.test(t)) return 'overload';
  return classifyFailure({ text: t });
}

export class CodexRun extends EventEmitter {
  /**
   * Same spec RunProcess takes, plus:
   * @param spec.account  the ChatGPT account id it runs as
   * @param spec.env      CODEX_HOME of an added account; empty for the machine's own
   * @param spec.efforts  the effort levels the model has, when known
   */
  constructor(spec) {
    super();
    this.spec = spec;
    this.app = null;
    this.stderrTail = '';
    this.userStopped = false;
    this.exited = false;
    this.gotResult = false;
    this.overBudget = false;
    this.activeTurnId = null;
    this.startingTurn = false;
    this.turnDone = false;
    this.queued = [];
    this.steers = new Set();
    this.items = new Map();
    this.finalAnswerText = null;
    this.sent = 0;
    this.pending = new Map();
    this.finishTimer = null;
    this.stopTimer = null;
    this.closeTimer = null;
    this.outcome = null;
    this.emitted = false;
    this.usageBase = null;
    this.stats = {
      sessionId: spec.resume || null,
      actualModel: null,
      usage: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 },
      models: {},
      costCli: 0,
      turns: 0,
      tools: 0,
      files: [],
      todos: [],
      activity: '',
      denials: [],
      resultText: null,
      structured: null,
      apiStatus: null,
      isError: false,
      errorSubtype: null,
    };
  }

  effort() {
    const s = this.spec;
    if (!s.effort) return undefined;
    return fitEffort(s.efforts, s.effort);
  }

  start() {
    this.begin().catch((error) => this.finish(-1, error.message));
    return this;
  }

  async begin() {
    const s = this.spec;
    let env = s.env;
    if (s.toolset !== 'full') {
      const chatgpt = await import('./chatgpt.mjs');
      const acct = chatgpt.runAs(s.account, { lean: true });
      env = { ...(env || {}), ...chatgpt.envFor(acct, { lean: true }) };
    }
    this.app = new CodexApp({ cwd: s.cwd, env });
    this.app.on('notification', (method, params) => this.onNotification(method, params));
    this.app.on('stderr', (text) => {
      this.stderrTail = (this.stderrTail + text).slice(-4000);
    });
    this.app.on('exit', ({ code }) => {
      if (this.outcome) this.emitOutcome();
      else if (!this.exited) this.finish(code);
    });
    this.app.onRequest = (request) => this.onServerRequest(request);
    await this.app.start();

    const params = {
      cwd: s.cwd,
      model: s.model,
      modelProvider: 'openai',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: 'read-only',
      ...(s.system ? { developerInstructions: s.system } : {}),
    };
    const res = s.resume
      ? await this.app.request(s.fork ? 'thread/fork' : 'thread/resume', { threadId: s.resume, ...params })
      : await this.app.request('thread/start', params);
    const thread = res.thread || res;
    const st = this.stats;
    st.sessionId = thread.id || st.sessionId;
    st.actualModel = res.model || thread.model || s.model;
    this.push({
      k: 'init',
      model: st.actualModel,
      session: st.sessionId,
      tools: null,
      mcp: [],
    });
    this.emit('update');
    await this.startTurn(s.prompt, { echo: Boolean(s.echo) });
  }

  // ---------------------------------------------------------------- outbound

  push(event) {
    this.emit('event', { t: Date.now(), ...event });
  }

  send(text) {
    if (this.exited || !this.app) return false;
    const value = String(text ?? '');
    this.sent += 1;
    this.push({ k: 'user', text: clip(value, 4000) });
    this.steerOrStart(value);
    return true;
  }

  steerOrStart(text) {
    if (this.exited || !this.app) return;
    if (this.activeTurnId) {
      const turnId = this.activeTurnId;
      const task = this.app
        .request('turn/steer', { threadId: this.stats.sessionId, expectedTurnId: turnId, input: [{ type: 'text', text }] })
        .then(
          () => undefined,
          () => text,
        );
      this.steers.add(task);
      task.then((retry) => {
        this.steers.delete(task);
        if (retry !== undefined && !this.exited && !this.userStopped) {
          // The turn may have ended between the check and the steer. Start a fresh turn for
          // the message then; a steer the server refused while the turn was still open is not
          // retried in a circle.
          if (this.activeTurnId === turnId) this.push({ k: 'note', text: `Không chuyển được tin nhắn vào lượt đang chạy: ${clip(retry, 120)}` });
          else this.steerOrStart(retry);
        }
        this.maybeFinish();
      });
      return;
    }
    if (this.startingTurn) {
      this.queued.push(text);
      return;
    }
    this.startTurn(text, { echo: false }).catch(() => {});
  }

  interrupt() {
    if (this.userStopped) return false;
    if (this.activeTurnId && this.app) {
      this.app.request('turn/interrupt', { threadId: this.stats.sessionId, turnId: this.activeTurnId }).catch(() => {});
      return true;
    }
    return false;
  }

  stop() {
    if (this.exited || this.userStopped) return;
    this.userStopped = true;
    for (const item of this.pending.values()) this.settle(item, false, 'Lượt chạy đã bị dừng.');
    this.interrupt();
    this.stopTimer = setTimeout(() => {
      if (!this.exited) {
        this.app?.stop();
        this.finish(0);
      }
    }, 2000);
    this.stopTimer.unref?.();
  }

  closeInput() {}

  answer(requestId, allow, message) {
    const item = this.pending.get(requestId);
    if (!item) return false;
    this.settle(item, allow === true, message);
    this.push({ k: 'perm_end', requestId, allow: allow === true, by: item.by || 'person' });
    if (!allow) this.stats.denials.push(item.label);
    this.stats.activity = '';
    this.emit('update');
    return true;
  }

  settle(item, allow, message) {
    this.pending.delete(item.requestId);
    if (item.kind === 'permissions') {
      item.resolve({ permissions: allow ? item.permissions || {} : {}, scope: 'turn' });
    } else {
      item.resolve({ decision: allow ? 'accept' : 'decline' });
    }
    if (!allow && message) this.push({ k: 'note', text: `Từ chối ${item.label}: ${clip(message, 300)}` });
  }

  // ---------------------------------------------------------------- decisions on server requests

  async onServerRequest(request) {
    const { method, params = {}, id } = request;
    if (method === 'item/commandExecution/requestApproval') {
      const command = typeof params.command === 'string' ? params.command : '';
      const label = command ? summarizeTool('Bash', { command }, params.cwd || this.spec.cwd).label : 'Gõ vào lệnh đang chạy';
      return this.decideRequest({
        kind: 'command',
        tool: 'Bash',
        input: { command },
        label,
        detail: clip(command, 2000),
        reason: params.reason || '',
        serverId: id,
        reply: (allow) => ({ decision: allow ? 'accept' : 'decline' }),
      });
    }
    if (method === 'item/fileChange/requestApproval') {
      const item = this.items.get(params.itemId);
      const changes = Array.isArray(item?.changes) ? item.changes : [];
      const paths = changes.map((c) => pathOf(c.path)).filter(Boolean);
      const first = paths[0] || params.grantRoot || '';
      const label = first
        ? `${changes[0]?.kind?.type === 'add' ? 'Ghi' : 'Sửa'} ${relPath(this.spec.cwd, first)}${paths.length > 1 ? ` (${paths.length} tệp)` : ''}`
        : 'Sửa tệp';
      return this.decideRequest({
        kind: 'fileChange',
        tool: changes[0]?.kind?.type === 'add' ? 'Write' : 'Edit',
        input: { file_path: first },
        label,
        detail: paths.map((p) => relPath(this.spec.cwd, p)).join('\n') || clip(params.reason || '', 500),
        reason: params.reason || '',
        serverId: id,
        files: paths,
        reply: (allow) => ({ decision: allow ? 'accept' : 'decline' }),
      });
    }
    if (method === 'item/permissions/requestApproval') {
      const what = [];
      const fs = params.permissions?.fileSystem || {};
      if (fs.write?.length) what.push(`ghi ${fs.write.join(', ')}`);
      if (fs.read?.length) what.push(`đọc ${fs.read.join(', ')}`);
      if (params.permissions?.network?.enabled) what.push('mạng');
      return this.decideRequest({
        kind: 'permissions',
        tool: 'Permissions',
        input: { cwd: params.cwd, permissions: params.permissions, reason: params.reason },
        label: `Quyền thêm: ${what.join('; ') || 'không rõ'}`,
        detail: clip(params.reason || JSON.stringify(params.permissions || {}), 1200),
        reason: params.reason || '',
        serverId: id,
        permissions: params.permissions || {},
        reply: (allow) => ({ permissions: allow ? params.permissions || {} : {}, scope: 'turn' }),
      });
    }
    if (method === 'item/tool/requestUserInput') {
      const questions = (params.questions || []).map((q) => q.question || q.header || '').filter(Boolean);
      if (questions.length) this.push({ k: 'note', text: `ChatGPT muốn hỏi: ${clip(questions.join(' / '), 300)}` });
      return { answers: {} };
    }
    if (method === 'mcpServer/elicitation/request') {
      this.push({ k: 'note', text: 'ChatGPT hỏi thêm qua một máy chủ MCP: Workboard từ chối để việc không bị treo.' });
      return { action: 'decline' };
    }
    if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
      // Older Codex servers used these. Keep them moving on the same path.
      this.push({ k: 'note', text: `Codex xin duyệt một thao tác cũ (${method}); Workboard không hỗ trợ dạng này.` });
      return { decision: 'decline' };
    }
    return undefined;
  }

  decideRequest(base) {
    let decided;
    try {
      decided = this.spec.decide ? this.spec.decide(base) : 'ask';
    } catch {
      decided = 'deny';
    }
    const { verdict, message } = verdictOf(decided);
    if (verdict === 'allow' || verdict === 'deny') {
      if (verdict === 'deny') {
        this.stats.denials.push(base.label);
        this.push({ k: 'note', text: `Bị chặn: ${base.label}. ${message || 'Quyền đặt cho dự án này không cho phép thao tác này.'}` });
      }
      return base.reply(verdict === 'allow');
    }
    return new Promise((resolve) => {
      const item = {
        ...base,
        requestId: uid('cx'),
        at: Date.now(),
        resolve,
        tool: base.tool,
        label: base.label,
        input: base.input,
        detail: base.detail,
        reason: base.reason,
      };
      this.pending.set(item.requestId, item);
      this.stats.activity = `Chờ duyệt: ${item.label}`;
      this.push({ k: 'perm', requestId: item.requestId, tool: item.tool, label: item.label, detail: item.detail, reason: item.reason });
      this.emit('permission', item);
      this.emit('update');
    });
  }

  // ---------------------------------------------------------------- notifications

  onNotification(method, params) {
    switch (method) {
      case 'turn/started':
        if (params?.turn?.id) this.turnActive(params.turn.id);
        return;
      case 'turn/completed':
        this.onTurnDone(params);
        return;
      case 'item/started':
        this.onItem(params?.item, false);
        return;
      case 'item/completed':
        this.onItem(params?.item, true);
        return;
      case 'item/agentMessage/delta': {
        const seen = this.itemSeen(params?.itemId);
        seen.text = `${seen.text || ''}${params?.delta || ''}`;
        this.stats.activity = clip(firstLine(seen.text) || 'Đang trả lời', 160);
        this.emit('update');
        return;
      }
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta': {
        const seen = this.itemSeen(params?.itemId);
        seen.text = `${seen.text || ''}${params?.delta || ''}`;
        this.stats.activity = 'Đang suy nghĩ';
        return;
      }
      case 'thread/tokenUsage/updated':
        this.onTokenUsage(params?.tokenUsage || {});
        return;
      case 'account/rateLimits/updated':
        this.emit('ratelimit', params || {});
        return;
      case 'thread/compacted':
        this.push({ k: 'note', text: 'Đã nén ngữ cảnh để tiếp tục.' });
        return;
      case 'error':
        this.push({ k: 'note', text: clip(params?.message || params?.error || JSON.stringify(params || {}), 500) });
        return;
      case 'warning':
        if (params?.message && !/unrecognized configuration settings|ignoring .*unknown/i.test(params.message)) this.push({ k: 'note', text: clip(params.message, 500) });
        return;
      default:
        return;
    }
  }

  itemSeen(id) {
    const key = String(id || '');
    if (!this.items.has(key)) this.items.set(key, {});
    return this.items.get(key);
  }

  onItem(item, completed) {
    if (!item) return;
    const st = this.stats;
    const key = String(item.id || '');
    const seen = this.items.get(key) || {};
    Object.assign(seen, item);
    this.items.set(key, seen);
    if (item.type === 'reasoning') {
      if (!completed) {
        st.activity = 'Đang suy nghĩ';
        this.emit('update');
      } else {
        const text = [...(item.summary || []), ...(item.content || [])].filter(Boolean).join('\n');
        if (text.trim()) {
          this.push({ k: 'think', text: clip(text.trim(), 3000), parent: null });
          st.activity = 'Đang suy nghĩ';
        }
        this.emit('update');
      }
      return;
    }
    if (item.type === 'agentMessage') {
      if (!completed) {
        st.activity = 'Đang trả lời';
        this.emit('update');
        return;
      }
      const text = String(item.text ?? seen.text ?? '').trim();
      if (text) {
        this.push({ k: 'say', text: clip(text, 8000), parent: null });
        st.activity = clip(firstLine(text), 160);
      }
      if (item.phase === 'final_answer' || !this.finalAnswerText) this.finalAnswerText = text;
      this.emit('update');
      return;
    }
    if (item.type === 'commandExecution') {
      if (!completed) {
        if (!seen.started) {
          seen.started = true;
          st.tools += 1;
          const summary = summarizeTool('Bash', { command: item.command || '' }, item.cwd || this.spec.cwd);
          this.push({ k: 'tool', id: key, name: 'Bash', kind: 'run', label: summary.label, detail: clip(item.command || '', 2000), parent: null });
          st.activity = summary.label;
        }
        this.emit('update');
        return;
      }
      const failed = item.status === 'failed' || item.status === 'declined' || (item.exitCode !== null && item.exitCode !== undefined && item.exitCode !== 0);
      if (failed && item.status === 'declined') st.denials.push(`Chạy: ${clip(firstLine(item.command), 80)}`);
      this.push({
        k: 'tool_end',
        id: key,
        parent: null,
        ok: !failed,
        text: clip(item.status === 'declined' ? 'Bị từ chối.' : item.aggregatedOutput || (item.exitCode ? `Thoát với mã ${item.exitCode}.` : ''), 1200),
      });
      this.emit('update');
      return;
    }
    if (item.type === 'fileChange') {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const paths = changes.map((c) => c.path).filter(Boolean);
      if (!completed) {
        if (!seen.started) {
          seen.started = true;
          st.tools += 1;
          for (const p of paths) {
            const rel = relPath(this.spec.cwd, p);
            if (rel && !st.files.includes(rel)) st.files.push(rel);
          }
          const first = paths[0] || '';
          const summary = summarizeTool(changes[0]?.kind?.type === 'add' ? 'Write' : 'Edit', { file_path: first }, this.spec.cwd);
          this.push({
            k: 'tool',
            id: key,
            name: changes[0]?.kind?.type === 'add' ? 'Write' : 'Edit',
            kind: 'edit',
            label: paths.length > 1 ? `${summary.label} (+${paths.length - 1} tệp)` : summary.label,
            detail: clip(changes.map((c) => relPath(this.spec.cwd, c.path)).join('\n'), 2000),
            parent: null,
          });
          st.activity = summary.label;
        }
        this.emit('update');
        return;
      }
      const failed = item.status === 'failed' || item.status === 'declined';
      if (failed && item.status === 'declined') st.denials.push(`Sửa ${paths.map((p) => relPath(this.spec.cwd, p)).join(', ') || 'tệp'}`);
      this.push({
        k: 'tool_end',
        id: key,
        parent: null,
        ok: !failed,
        text: clip(item.status === 'declined' ? 'Bị từ chối.' : item.status === 'failed' ? 'Không ghi được.' : `${paths.length} tệp`, 1200),
      });
      this.emit('update');
      return;
    }
    if (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') {
      if (!seen.started) {
        seen.started = true;
        st.tools += 1;
        const name = item.type === 'mcpToolCall' ? `${item.server}: ${item.tool}` : String(item.tool || 'công cụ');
        this.push({ k: 'tool', id: key, name, kind: 'other', label: name, detail: clip(JSON.stringify(item.arguments || {}), 800), parent: null });
        st.activity = name;
      }
      if (completed) {
        const failed = item.status === 'failed' || item.success === false;
        const output = item.error?.message || item.contentItems || item.result || '';
        this.push({ k: 'tool_end', id: key, parent: null, ok: !failed, text: clip(typeof output === 'string' ? output : JSON.stringify(output), 1200) });
      }
      this.emit('update');
      return;
    }
    if (item.type === 'webSearch') {
      if (!completed) {
        seen.started = true;
        st.tools += 1;
        const label = `Tìm web: ${clip(item.query || '', 100)}`;
        this.push({ k: 'tool', id: key, name: 'WebSearch', kind: 'web', label, detail: clip(item.query || '', 600), parent: null });
        st.activity = label;
      } else {
        this.push({ k: 'tool_end', id: key, parent: null, ok: true, text: clip(Array.isArray(item.results) ? `${item.results.length} kết quả` : '', 600) });
      }
      this.emit('update');
      return;
    }
    if (item.type === 'imageView') {
      if (!completed) {
        seen.started = true;
        st.tools += 1;
        const label = `Xem ảnh ${relPath(this.spec.cwd, item.path)}`;
        this.push({ k: 'tool', id: key, name: 'ImageView', kind: 'read', label, detail: '', parent: null });
        st.activity = label;
        this.emit('update');
      }
      return;
    }
    if (item.type === 'contextCompaction' && completed) {
      this.push({ k: 'note', text: 'Đã nén ngữ cảnh để tiếp tục.' });
      return;
    }
    if (item.type === 'plan' && completed && item.text) {
      this.push({ k: 'note', text: `Kế hoạch của agent:\n${clip(item.text, 800)}` });
      return;
    }
    if (item.type === 'collabAgentToolCall' || item.type === 'subAgentActivity') {
      if (!seen.started) {
        seen.started = true;
        st.tools += 1;
        const label = item.type === 'subAgentActivity' ? `Agent phụ: ${item.kind || ''}` : `Giao cho agent phụ: ${clip(item.prompt || item.tool || '', 100)}`;
        this.push({ k: 'tool', id: key, name: 'Agent', kind: 'agent', label, detail: clip(item.prompt || '', 1200), parent: null });
        st.activity = label;
      }
      if (completed) this.push({ k: 'tool_end', id: key, parent: null, ok: true, text: '' });
      this.emit('update');
      return;
    }
  }

  onTokenUsage(tokenUsage) {
    if (!tokenUsage || !tokenUsage.total) return;
    if (!this.usageBase) this.usageBase = subtract(tokenUsage.total, tokenUsage.last || ZERO);
    const used = subtract(tokenUsage.total, this.usageBase);
    const usage = {
      in: Math.max(0, used.inputTokens - used.cachedInputTokens),
      out: used.outputTokens,
      cacheRead: used.cachedInputTokens,
      cacheWrite: used.cacheWriteInputTokens,
    };
    this.stats.usage = usage;
    this.stats.models = { [this.stats.actualModel || this.spec.model]: { ...usage, cost: 0 } };
    const limit = this.spec.maxTokens;
    if (limit && !this.overBudget && usage.in + usage.out + usage.cacheRead + usage.cacheWrite > limit) {
      this.overBudget = true;
      this.push({ k: 'note', text: `Dừng lượt này: đã vượt giới hạn ${Math.round(limit / 1000)} nghìn token cho một lượt.` });
      this.stop();
    }
    this.emit('update');
  }

  turnActive(id) {
    if (this.activeTurnId && this.activeTurnId !== id) return;
    this.activeTurnId = id;
    this.startingTurn = false;
    this.turnDone = false;
    if (this.queued.length) {
      const pending = this.queued.splice(0);
      for (const text of pending) this.steerOrStart(text);
    }
  }

  async startTurn(text, { echo = false } = {}) {
    if (this.exited || !this.app) return;
    this.startingTurn = true;
    this.turnDone = false;
    this.gotResult = false;
    this.stats.isError = false;
    this.stats.resultText = null;
    this.stats.structured = null;
    this.finalAnswerText = null;
    if (echo) this.push({ k: 'user', text: clip(text, 4000) });
    const params = {
      threadId: this.stats.sessionId,
      input: [{ type: 'text', text: String(text) }],
      model: this.spec.model,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
    };
    const effort = this.effort();
    if (effort) params.effort = effort;
    if (this.spec.schema) params.outputSchema = this.spec.schema;
    try {
      const res = await this.app.request('turn/start', params);
      this.startingTurn = false;
      if (!this.turnDone && res?.turn?.id) this.turnActive(res.turn.id);
    } catch (error) {
      this.startingTurn = false;
      if (!this.exited) this.finish(-1, error.message);
    }
  }

  onTurnDone(params) {
    const turn = params?.turn || {};
    const st = this.stats;
    st.turns += 1;
    this.turnDone = true;
    this.activeTurnId = null;
    this.startingTurn = false;
    if (turn.status === 'completed') {
      const messages = (turn.items || []).filter((i) => i?.type === 'agentMessage');
      const final = [...messages].reverse().find((i) => i.phase === 'final_answer') || messages.at(-1);
      let text = String(final?.text ?? this.finalAnswerText ?? '').trim();
      if (!text) text = 'ChatGPT đã trả lời nhưng không có nội dung.';
      st.isError = false;
      st.errorSubtype = null;
      st.resultText = text;
      st.structured = this.spec.schema ? jsonFromText(text) : null;
      st.activity = '';
      this.gotResult = true;
      this.push({ k: 'result', ok: true, text: clip(text, 12000), subtype: 'success', turns: st.turns, ms: turn.durationMs });
      this.emit('update');
      this.maybeFinish();
      return;
    }
    if (turn.status === 'interrupted' && this.userStopped) {
      st.isError = true;
      st.errorSubtype = 'interrupted';
      st.resultText = 'Bạn đã dừng lượt chạy.';
      this.gotResult = true;
      this.push({ k: 'result', ok: false, text: st.resultText, subtype: 'interrupted', turns: st.turns, ms: turn.durationMs });
      this.emit('update');
      this.maybeFinish(50);
      return;
    }
    st.isError = true;
    st.errorSubtype = turn.status || 'failed';
    const error = turn.error?.message || (turn.status === 'interrupted' ? 'Lượt chạy bị ngắt.' : 'ChatGPT dừng với lỗi.');
    st.resultText = error;
    st.activity = '';
    this.gotResult = true;
    this.push({ k: 'result', ok: false, text: clip(error, 12000), subtype: turn.status || 'failed', turns: st.turns, ms: turn.durationMs });
    this.emit('update');
    this.maybeFinish(50);
  }

  maybeFinish(delay = 250) {
    if (this.exited) return;
    clearTimeout(this.finishTimer);
    this.finishTimer = setTimeout(() => {
      if (this.exited) return;
      if (this.activeTurnId || this.startingTurn || this.steers.size || this.queued.length) {
        if (!this.activeTurnId && !this.startingTurn && this.queued.length) {
          const text = this.queued.shift();
          this.startTurn(text, { echo: false }).catch(() => {});
        }
        this.maybeFinish(100);
        return;
      }
      if (this.userStopped || this.overBudget) {
        this.finish(0);
        return;
      }
      if (this.gotResult) this.finish(0);
    }, delay);
    this.finishTimer.unref?.();
  }

  finish(code, spawnError) {
    if (this.exited) return;
    this.exited = true;
    clearTimeout(this.finishTimer);
    clearTimeout(this.stopTimer);
    for (const item of this.pending.values()) this.settle(item, false, 'Lượt chạy đã kết thúc.');
    const st = this.stats;
    let status;
    let error = null;
    let failKind = null;
    if (this.overBudget) {
      status = 'failed';
      error = `Vượt giới hạn ${Math.round(this.spec.maxTokens / 1000)} nghìn token cho một lượt. Hãy chia việc nhỏ hơn hoặc nâng giới hạn ở Cài đặt > An toàn.`;
      failKind = 'budget';
    } else if (this.userStopped) {
      status = 'stopped';
    } else if (this.gotResult && !st.isError) {
      status = 'done';
    } else {
      status = 'failed';
      error = spawnError || st.resultText || codexWords(this.stderrTail) || `ChatGPT thoát với mã ${code}.`;
      failKind = classifyCodexFailure(`${error}\n${this.stderrTail}`);
    }
    this.outcome = { status, code, error: error ? clip(error, 2000) : null, failKind };
    try {
      this.app?.stop();
    } catch {}
    if (!this.app?.child || this.app.child.exitCode !== null) this.emitOutcome();
    else {
      this.closeTimer = setTimeout(() => this.emitOutcome(), 1500);
      this.closeTimer.unref?.();
    }
  }

  emitOutcome() {
    if (this.emitted || !this.outcome) return;
    this.emitted = true;
    clearTimeout(this.closeTimer);
    this.emit('exit', this.outcome);
  }
}

function pathOf(value) {
  return typeof value === 'string' ? value : '';
}
