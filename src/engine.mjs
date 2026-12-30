// One live CLI process: a worker (or the leader) doing one run.
// It speaks stream-json both ways, which is what makes a run steerable:
// a person can message it mid-task, interrupt it, and answer its permission requests.
import { EventEmitter } from 'node:events';
import { killTree, spawnCli } from './cli.mjs';
import { providerArgs, providerEnv } from './providers.mjs';
import { classifyFailure, summarizeResult, summarizeTool, todosFrom, toolDetail } from './stream.mjs';
import { clip, uid } from './util.mjs';

export const CORE_TOOLS = 'Read,Edit,Write,Bash,Grep,Glob';
export const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit']);

export class RunProcess extends EventEmitter {
  /**
   * @param spec.provider     'claude' | 'deepseek'
   * @param spec.model        model id or alias for that provider
   * @param spec.effort       optional effort level
   * @param spec.cwd          folder the run works in
   * @param spec.prompt       first message
   * @param spec.system       text appended to the CLI's system prompt
   * @param spec.readOnly     true for roles that must not edit files
   * @param spec.schema       JSON schema for a structured final answer (the leader's plan)
   * @param spec.resume       session id to continue
   * @param spec.fork         continue from that session in a new one, leaving the original untouched
   * @param spec.toolset      'full' | 'lean' (lean drops MCP servers)
   * @param spec.addDirs      folders outside cwd the run may read
   * @param spec.deny         permission rules that refuse a command outright, e.g. "Bash(npm install:*)"
   * @param spec.decide       (request) => 'allow' | 'deny' | 'ask' for a tool that needs approval
   * @param spec.env         extra environment for the CLI, e.g. the config folder of the Claude account it runs as
   */
  constructor(spec) {
    super();
    this.spec = spec;
    this.child = null;
    this.buffer = '';
    this.stderrTail = '';
    this.sent = 0;
    this.acked = 0;
    this.inputClosed = false;
    this.userStopped = false;
    this.gotResult = false;
    this.exited = false;
    this.messageUsage = new Map();
    this.pending = new Map();
    this.stats = {
      sessionId: spec.fork ? null : spec.resume || null,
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

  /**
   * The command line. Two things here decide what a run costs:
   * - Every step of an agent re-sends the system prompt and the tool descriptions.
   *   The lean profile keeps six core tools and drops MCP servers and skills, which
   *   makes that fixed part about four to five times smaller.
   * - Everything that shapes that fixed part is the same for every worker, and the
   *   per-folder details are moved out of it, so one worker's prompt cache serves
   *   the next worker's session too. That is why roles are not told apart by
   *   different tool lists: a read-only role is refused when it asks to edit.
   */
  args() {
    const s = this.spec;
    const lean = s.toolset !== 'full';
    const args = [
      ...providerArgs(s.provider, lean),
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--replay-user-messages',
      '--model', s.model,
      // Edits ask too, so the dispatcher can check them against file ownership.
      '--permission-mode', 'default',
      '--permission-prompt-tool', 'stdio',
      '--exclude-dynamic-system-prompt-sections',
    ];
    if (s.effort) args.push('--effort', s.effort);
    if (s.resume) args.push('--resume', s.resume);
    // A fork continues from a session without writing to it: the new turns go to a session of their own.
    if (s.resume && s.fork) args.push('--fork-session');
    // Folders outside the working folder the run may read: where the user's attached files are.
    for (const dir of s.addDirs || []) args.push('--add-dir', dir);
    if (s.system) args.push('--append-system-prompt', s.system);
    if (s.schema) args.push('--json-schema', JSON.stringify(s.schema));
    if (lean || s.tools !== undefined) {
      args.push('--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands');
      args.push('--tools', s.tools ?? CORE_TOOLS);
    }
    // Nobody sits at this run's terminal, so a question dialog would only stall it.
    // spec.deny: commands this run must never be allowed, whatever the user's own permission
    // rules say (a deny rule of the command line wins over every allow rule).
    args.push('--disallowedTools', 'AskUserQuestion', ...(s.deny || []));
    return args;
  }

  start() {
    try {
      const env = { ...providerEnv(this.spec.provider), ...(this.spec.env || {}) };
      this.child = spawnCli(this.args(), { cwd: this.spec.cwd, env });
    } catch (error) {
      queueMicrotask(() => this.finish(-1, `Không khởi động được Claude CLI: ${error.message}`));
      return this;
    }
    const child = this.child;
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk) => this.onStdout(chunk));
    child.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-2000);
    });
    child.on('error', (error) => this.finish(-1, `Không khởi động được Claude CLI: ${error.message}`));
    child.on('close', (code) => this.finish(code));
    this.write(userMessage(this.spec.prompt));
    this.sent += 1;
    // A follow-up from the user opens the log of the run it starts.
    if (this.spec.echo) this.push({ k: 'user', text: clip(this.spec.prompt, 4000) });
    return this;
  }

  // ---------------------------------------------------------------- outbound

  write(obj) {
    if (this.inputClosed || !this.child || this.child.stdin.destroyed) return false;
    try {
      this.child.stdin.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  /** Message the run while it works. The CLI folds it into the turn in progress. */
  send(text) {
    if (!this.write(userMessage(text))) return false;
    this.sent += 1;
    this.push({ k: 'user', text: clip(text, 4000) });
    return true;
  }

  interrupt() {
    return this.write({ type: 'control_request', request_id: uid('int'), request: { subtype: 'interrupt' } });
  }

  /** Stop for good: ask nicely, then close its input, then end the process tree. */
  stop() {
    if (this.exited) return;
    this.userStopped = true;
    for (const id of this.pending.keys()) this.answer(id, false, 'Lượt chạy đã bị dừng.');
    this.interrupt();
    setTimeout(() => this.closeInput(), 1200);
    setTimeout(() => killTree(this.child), 5000);
  }

  closeInput() {
    if (this.inputClosed) return;
    this.inputClosed = true;
    try {
      this.child?.stdin.end();
    } catch {}
  }

  /** Answer a tool approval the CLI is waiting on. */
  answer(requestId, allow, message) {
    const item = this.pending.get(requestId);
    if (!item) return false;
    this.pending.delete(requestId);
    const response = allow
      ? { behavior: 'allow', updatedInput: item.input }
      : { behavior: 'deny', message: message || 'Người điều phối từ chối thao tác này.' };
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
    if (!item.quiet) {
      if (item.by === 'policy' && !allow) this.push({ k: 'note', text: `Bị chặn: ${item.label}. ${response.message}` });
      else this.push({ k: 'perm_end', requestId, allow, by: item.by || 'person' });
    }
    this.emit('update');
    return true;
  }

  // ---------------------------------------------------------------- inbound

  onStdout(chunk) {
    this.buffer += chunk.toString('utf8');
    let index;
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line) this.onLine(line);
    }
  }

  onLine(line) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      this.push({ k: 'note', text: clip(line, 500) });
      return;
    }
    this.emit('raw', line);
    try {
      this.handle(obj);
    } catch (error) {
      this.push({ k: 'note', text: `Không đọc được một sự kiện của CLI: ${error.message}` });
    }
  }

  push(event) {
    this.emit('event', { t: Date.now(), ...event });
  }

  handle(obj) {
    const st = this.stats;
    // Anything the CLI says other than "this turn is over" means a turn is under way.
    if (obj.type === 'assistant' || obj.type === 'user' || obj.type === 'control_request') this.turnOpen = true;
    switch (obj.type) {
      case 'system': {
        if (obj.subtype === 'init') {
          st.sessionId = obj.session_id || st.sessionId;
          st.actualModel = obj.model || st.actualModel;
          this.push({
            k: 'init',
            model: obj.model,
            session: obj.session_id,
            tools: Array.isArray(obj.tools) ? obj.tools.length : null,
            mcp: (obj.mcp_servers || []).filter((s) => s.status === 'connected').map((s) => s.name),
          });
          this.emit('update');
        } else if (obj.subtype === 'compact_boundary') {
          this.push({ k: 'note', text: 'Đã nén ngữ cảnh để tiếp tục.' });
        } else if (obj.subtype === 'api_retry' || obj.subtype === 'api_error') {
          this.push({ k: 'note', text: `API gặp lỗi, đang thử lại${obj.error ? `: ${clip(JSON.stringify(obj.error), 200)}` : ''}` });
        }
        return;
      }
      case 'assistant': {
        const message = obj.message || {};
        const parent = obj.parent_tool_use_id || null;
        if (!parent && message.model) st.actualModel = message.model;
        if (message.id && message.usage) {
          this.messageUsage.set(message.id, message.usage);
          this.liveUsage();
        }
        for (const block of message.content || []) {
          if (block.type === 'text' && block.text?.trim()) {
            this.push({ k: 'say', text: clip(block.text.trim(), 8000), parent });
            if (!parent) st.activity = clip(block.text.trim().split(/\r?\n/)[0], 160);
          } else if (block.type === 'thinking' && block.thinking?.trim()) {
            this.push({ k: 'think', text: clip(block.thinking.trim(), 3000), parent });
            if (!parent) st.activity = 'Đang suy nghĩ';
          } else if (block.type === 'tool_use') {
            st.tools += 1;
            const summary = summarizeTool(block.name, block.input, this.spec.cwd);
            if (summary.file && !st.files.includes(summary.file)) st.files.push(summary.file);
            const todos = block.name === 'TodoWrite' ? todosFrom(block.input) : null;
            if (todos && !parent) st.todos = todos;
            this.push({
              k: 'tool',
              id: block.id,
              name: block.name,
              kind: summary.kind,
              label: summary.label,
              detail: toolDetail(block.name, block.input),
              parent,
            });
            st.activity = summary.label;
          }
        }
        this.emit('update');
        return;
      }
      case 'user': {
        if (obj.isReplay) {
          this.acked += 1;
          return;
        }
        const content = obj.message?.content;
        if (!Array.isArray(content)) return;
        for (const block of content) {
          if (block.type !== 'tool_result') continue;
          const result = summarizeResult(block, obj.tool_use_result);
          this.push({ k: 'tool_end', id: block.tool_use_id, parent: obj.parent_tool_use_id || null, ...result });
        }
        return;
      }
      case 'rate_limit_event': {
        if (obj.rate_limit_info) {
          this.push({ k: 'limit', info: obj.rate_limit_info });
          this.emit('ratelimit', obj.rate_limit_info);
        }
        return;
      }
      case 'control_request':
        this.onControlRequest(obj);
        return;
      case 'result':
        this.onResult(obj);
        return;
      default:
        return;
    }
  }

  /** Token count while the run is still going, from the messages seen so far. */
  liveUsage() {
    if (this.gotResult && !this.turnOpen) return;
    const usage = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
    for (const u of this.messageUsage.values()) {
      usage.in += u.input_tokens || 0;
      usage.out += u.output_tokens || 0;
      usage.cacheRead += u.cache_read_input_tokens || 0;
      usage.cacheWrite += u.cache_creation_input_tokens || 0;
    }
    this.stats.usage = usage;
    // A run that keeps going past its budget is stopped rather than left to burn tokens.
    const limit = this.spec.maxTokens;
    if (limit && !this.overBudget && usage.in + usage.out + usage.cacheRead + usage.cacheWrite > limit) {
      this.overBudget = true;
      this.push({ k: 'note', text: `Dừng lượt này: đã vượt giới hạn ${Math.round(limit / 1000)} nghìn token cho một lượt.` });
      this.stop();
    }
  }

  onControlRequest(obj) {
    const request = obj.request || {};
    if (request.subtype !== 'can_use_tool') {
      this.write({ type: 'control_response', response: { subtype: 'error', request_id: obj.request_id, error: 'Workboard does not handle this request.' } });
      return;
    }
    const summary = summarizeTool(request.tool_name, request.input, this.spec.cwd);
    const item = {
      requestId: obj.request_id,
      tool: request.tool_name,
      input: request.input || {},
      label: summary.label,
      detail: toolDetail(request.tool_name, request.input),
      reason: request.decision_reason || '',
      at: Date.now(),
    };
    this.pending.set(item.requestId, item);
    const decided = this.spec.decide ? this.spec.decide(item) : 'ask';
    const verdict = typeof decided === 'string' ? decided : decided?.verdict;
    if (verdict === 'allow' || verdict === 'deny') {
      item.by = 'policy';
      // File edits are checked on every call; logging each silent approval would only bury the log.
      item.quiet = verdict === 'allow' && EDIT_TOOLS.has(item.tool);
      this.answer(item.requestId, verdict === 'allow', decided?.message || 'Quyền đặt cho dự án này không cho phép thao tác này.');
      return;
    }
    this.stats.activity = `Chờ duyệt: ${item.label}`;
    this.push({ k: 'perm', requestId: item.requestId, tool: item.tool, label: item.label, detail: item.detail, reason: item.reason });
    this.emit('permission', item);
    this.emit('update');
  }

  onResult(obj) {
    const st = this.stats;
    this.gotResult = true;
    st.isError = obj.is_error === true;
    st.errorSubtype = obj.subtype || null;
    st.apiStatus = obj.api_error_status ?? null;
    st.resultText = typeof obj.result === 'string' ? obj.result : null;
    st.structured = obj.structured_output ?? st.structured;
    st.turns += obj.num_turns || 0;
    st.costCli = Number(obj.total_cost_usd) || st.costCli;
    st.sessionId = obj.session_id || st.sessionId;
    if (Array.isArray(obj.permission_denials) && obj.permission_denials.length) {
      st.denials = obj.permission_denials.map((d) => summarizeTool(d.tool_name, d.tool_input, this.spec.cwd).label);
    }
    if (obj.modelUsage && Object.keys(obj.modelUsage).length) {
      const total = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
      st.models = {};
      for (const [model, u] of Object.entries(obj.modelUsage)) {
        const one = {
          in: u.inputTokens || 0,
          out: u.outputTokens || 0,
          cacheRead: u.cacheReadInputTokens || 0,
          cacheWrite: u.cacheCreationInputTokens || 0,
          cost: u.costUSD || 0,
        };
        st.models[model] = one;
        for (const key of Object.keys(total)) total[key] += one[key];
      }
      st.usage = total;
    }
    st.activity = '';
    this.push({
      k: 'result',
      ok: !st.isError,
      text: clip(st.resultText || '', 12000),
      subtype: obj.subtype,
      turns: obj.num_turns,
      ms: obj.duration_ms,
    });
    this.emit('update');
    this.turnOpen = false;
    // A message that reached the CLI as this turn was ending starts another turn. The
    // input must stay open through that turn, or an approval it asks for could never
    // be answered and the run would hang. So the input is closed only when the CLI
    // has gone quiet after a result, with nothing sent that it has not picked up.
    setTimeout(() => {
      if (this.userStopped) return this.closeInput();
      if (this.turnOpen) return undefined;
      if (this.acked === 0 || this.acked >= this.sent) return this.closeInput();
      // Something was sent that the CLI never picked up. Give it a while, then let the run end
      // rather than wait for ever; the caller delivers the message another way.
      setTimeout(() => {
        if (!this.turnOpen && !this.exited) this.closeInput();
      }, 15_000);
      return undefined;
    }, 400);
  }

  finish(code, spawnError) {
    if (this.exited) return;
    this.exited = true;
    if (this.buffer.trim()) this.onLine(this.buffer.trim());
    const st = this.stats;
    let status;
    let error = null;
    if (this.overBudget) {
      status = 'failed';
      error = `Vượt giới hạn ${Math.round(this.spec.maxTokens / 1000)} nghìn token cho một lượt. Hãy chia việc nhỏ hơn hoặc nâng giới hạn ở Cài đặt > An toàn.`;
    } else if (this.userStopped) status = 'stopped';
    else if (this.gotResult && !st.isError) status = 'done';
    else {
      status = 'failed';
      error =
        spawnError ||
        (this.gotResult ? st.resultText || `Lượt chạy kết thúc với lỗi (${st.errorSubtype || 'không rõ'}).` : this.stderrTail.trim() || `Claude CLI thoát với mã ${code}.`);
    }
    const failKind = status !== 'failed' ? null : this.overBudget ? 'budget' : classifyFailure({ apiStatus: st.apiStatus, text: error });
    this.emit('exit', { status, code, error: error ? clip(error, 2000) : null, failKind });
  }
}

function userMessage(text) {
  return { type: 'user', message: { role: 'user', content: [{ type: 'text', text: String(text) }] } };
}
