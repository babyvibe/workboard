// One live agy process: a run on a Google AI Pro or Ultra account. It has the same face
// as RunProcess (engine.mjs), so the dispatcher starts, steers and reads both alike.
//
// What agy cannot do headless, and how Workboard copes:
// - It never asks for approval on stdio. What a run may do is decided up front, as agy
//   permission rules: deny rules hold even with --dangerously-skip-permissions. A tool agy
//   would have asked about is refused and the turn ends; the run then reports it is blocked.
// - It has no system prompt option: the worker's standing instructions open the first message.
// - It cannot be interrupted mid-turn: stopping ends the process.
import { EventEmitter } from 'node:events';
import { AUTH_PROMPT, EFFORT_WORDS, fitEffort, spawnAgy } from './agy.mjs';
import { killTree } from './cli.mjs';
import { effortsOf } from './google.mjs';
import { classifyFailure } from './stream.mjs';
import { clip, relPath } from './util.mjs';

const firstLine = (text) => String(text || '').trim().split(/\r?\n/)[0] || '';
const escapeRe = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A model id that already names its effort level ("gemini-helium-low"): agy refuses a second one. */
const NAMES_EFFORT = new RegExp(`-(${EFFORT_WORDS.join('|')})$`, 'i');
/** What agy prints when it refused a tool because nobody can be asked in headless mode. */
const SOFT_DENY = /headless mode cannot prompt|was auto-denied/i;

/** A parameter of an agy tool call, whatever case its name is written in. */
function param(input, ...names) {
  if (!input || typeof input !== 'object') return '';
  const keys = Object.keys(input);
  for (const name of names) {
    const key = keys.find((k) => k.toLowerCase() === name.toLowerCase());
    if (key && input[key] != null && input[key] !== '') return input[key];
  }
  return '';
}

const fileOf = (input) => String(param(input, 'TargetFile', 'AbsolutePath', 'Path', 'FilePath', 'File', 'file_path', 'path') || '');

/** A one-line label for an agy tool call, in the same terms the board uses for Claude's tools. */
export function summarizeAgyTool(name, input = {}, cwd = '') {
  const tool = String(name || '');
  const rel = relPath(cwd, fileOf(input));
  if (/^(read_file|view_file|view_file_outline|view_code_item)$/.test(tool)) return { kind: 'read', label: `Đọc ${rel}` };
  if (/^(edit_file|replace_file_content|multi_replace_file_content)$/.test(tool)) return { kind: 'edit', label: `Sửa ${rel}`, file: rel };
  if (/^(write_file|write_to_file|create_file)$/.test(tool)) return { kind: 'edit', label: `Ghi ${rel}`, file: rel };
  if (/^(run_command|execute_command)$/.test(tool)) return { kind: 'run', label: `Chạy: ${clip(firstLine(param(input, 'CommandLine', 'Command', 'command')), 140)}` };
  if (/^(command_status|send_command_input|read_terminal)$/.test(tool)) return { kind: 'run', label: 'Đọc kết quả lệnh nền' };
  if (/^(grep_search|codebase_search)$/.test(tool)) {
    const where = param(input, 'SearchPath', 'SearchDirectory', 'Path');
    return { kind: 'search', label: `Tìm "${clip(param(input, 'Query', 'Pattern', 'query'), 60)}"${where ? ` trong ${relPath(cwd, where)}` : ''}` };
  }
  if (tool === 'find_by_name') return { kind: 'search', label: `Liệt kê ${clip(param(input, 'Pattern', 'pattern') || relPath(cwd, param(input, 'SearchDirectory')), 80)}` };
  if (tool === 'list_dir') return { kind: 'search', label: `Liệt kê ${relPath(cwd, param(input, 'DirectoryPath', 'Path')) || '.'}` };
  if (tool === 'search_web') return { kind: 'web', label: `Tìm web: ${clip(param(input, 'query', 'Query'), 100)}` };
  if (/^(read_url_content|read_url)$/.test(tool)) return { kind: 'web', label: `Tải ${clip(param(input, 'Url', 'url'), 100)}` };
  if (tool.startsWith('browser_')) return { kind: 'web', label: `Trình duyệt: ${tool.slice(8).replace(/_/g, ' ')}` };
  if (/subagent/.test(tool)) return { kind: 'agent', label: `Giao cho agent phụ: ${clip(firstLine(param(input, 'Task', 'Prompt', 'Description', 'task', 'prompt')), 100)}` };
  if (/^mcp_/.test(tool)) return { kind: 'other', label: tool.replace(/^mcp_+/, '').replace(/_/g, ' ') };
  return { kind: 'other', label: tool.replace(/_/g, ' ') || 'công cụ' };
}

function agyToolDetail(name, input = {}) {
  const command = param(input, 'CommandLine', 'Command');
  if (command) return clip(command, 2000);
  const content = param(input, 'CodeContent', 'Content', 'ReplacementContent');
  if (content) return clip(content, 1500);
  const text = JSON.stringify(input || {});
  return text === '{}' ? '' : clip(text, 800);
}

/**
 * A Claude Code rule for a command ("Bash(git push:*)") as an agy rule. On Windows agy
 * matches a command rule against the whole line, so the rule is a regular expression
 * that finds the command at the start of the line or after ; & | ( or a space.
 */
export function agyCommandRule(rule) {
  const m = /^(?:Bash|PowerShell)\((.+?)(?::\*)?\)$/.exec(String(rule || '').trim());
  if (!m) return null;
  const [head, ...rest] = m[1].trim().split(/\s+/);
  if (!head) return null;
  // git -C <folder> push is git push too.
  const lead = `${escapeRe(head)}(\\.exe|\\.cmd)?${head === 'git' ? '(\\s+-C\\s+\\S+)?' : ''}`;
  const body = [lead, ...rest.map(escapeRe)].join('\\s+');
  return `command(regex:(?is)(.*[;&|(\\s])?${body}(\\s.*)?)`;
}

/** A command the workspace always allows, as an agy allow rule. It never covers a chain of commands. */
function allowRule(prefix) {
  const words = String(prefix || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  return `command(regex:(?i)${words.map(escapeRe).join('\\s+')}(\\s[^;&|\`$\\r\\n]*)?)`;
}

/**
 * How a run may act, as an agy mode and permission rules.
 * - spec.tools: the Claude tool names this kind of run gets ('Read,Grep,Glob' for the plan).
 *   Without Bash no command runs; without Edit and Write no file is written.
 * - spec.policy: the workspace's choice for commands. allow: everything no rule refuses runs.
 *   ask: agy's own auto mode decides, commands run in its sandbox, and what it would ask about
 *   is refused (nobody can answer). deny: no command runs.
 * - spec.deny: Claude Code rules every run carries (publishing, package changes).
 * - spec.protect: files other tasks hold, which this run must not write.
 */
export function agyPermissions(spec) {
  const listed = spec.tools === undefined ? null : String(spec.tools).split(',').map((t) => t.trim());
  const has = (tool) => !listed || listed.includes(tool);
  const policy = spec.policy || 'ask';
  const shell = (has('Bash') || has('PowerShell')) && policy !== 'deny';
  const deny = new Set();
  const allow = [];
  if (!shell) deny.add('command(*)');
  if (spec.readOnly || (!has('Edit') && !has('Write'))) deny.add('write_file(*)');
  // The lean profile has no web and no MCP servers, and neither has a run with a tool list of its own.
  if (spec.toolset !== 'full' || listed) for (const rule of ['read_url(*)', 'execute_url(*)', 'mcp(*)']) deny.add(rule);
  for (const rule of spec.deny || []) {
    const translated = agyCommandRule(rule);
    if (translated) deny.add(translated);
  }
  for (const file of spec.protect || []) deny.add(`write_file(${file})`);
  if (shell && policy === 'ask') for (const prefix of spec.allow || []) {
    const rule = allowRule(prefix);
    if (rule) allow.push(rule);
  }
  return { mode: policy === 'allow' || !shell ? 'skip' : 'auto', permissions: { allow, deny: [...deny] } };
}

export class AgyRun extends EventEmitter {
  /**
   * The spec RunProcess takes (provider, model, effort, cwd, prompt, system, readOnly, schema,
   * resume, toolset, addDirs, deny, tools, echo, maxTokens), plus:
   * @param spec.account  { id, home }: the Google account it runs as (home: a further account's folder)
   * @param spec.policy   'ask' | 'allow' | 'deny': the workspace's choice for commands
   * @param spec.allow    command prefixes the workspace always allows
   * @param spec.protect  absolute paths other tasks hold
   * @param spec.efforts  the effort levels the model has, when known (else from the model list)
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
    this.turnOpen = false;
    this.authFailed = false;
    this.softDenied = false;
    // agy never asks; kept so the dispatcher's approval path finds nothing to answer.
    this.pending = new Map();
    this.steps = new Map();
    this.stepUsage = new Map();
    this.lastTool = null;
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
    if (!s.effort || NAMES_EFFORT.test(String(s.model))) return undefined;
    return fitEffort(s.efforts ?? effortsOf(s.model), s.effort);
  }

  args() {
    const s = this.spec;
    const args = ['-p=', '--input-format', 'stream-json', '--output-format', 'stream-json', '--no-server', '--disable-slash-commands', '--model', s.model];
    const effort = this.effort();
    if (effort) args.push('--effort', effort);
    if (s.resume) args.push('--conversation', s.resume);
    for (const dir of s.addDirs || []) args.push('--add-dir', dir);
    if (s.schema) args.push('--json-schema', JSON.stringify(s.schema));
    const { mode, permissions } = agyPermissions(s);
    if (mode === 'skip') args.push('--dangerously-skip-permissions');
    else args.push('--mode', mode);
    args.push('--settings', JSON.stringify({ permissions }));
    return args;
  }

  /** The first message: the standing instructions first, since agy has no system prompt option. */
  firstMessage() {
    const { system, prompt, resume } = this.spec;
    if (!system || resume) return String(prompt);
    return `<workboard_instructions>\n${system}\n</workboard_instructions>\n\n${prompt}`;
  }

  start() {
    try {
      this.child = spawnAgy(this.args(), { cwd: this.spec.cwd, account: this.spec.account });
    } catch (error) {
      queueMicrotask(() => this.finish(-1, `Không khởi động được Antigravity CLI (agy): ${error.message}`));
      return this;
    }
    const child = this.child;
    child.stdin.on('error', () => {});
    child.stdout.on('data', (chunk) => this.onStdout(chunk));
    child.stderr.on('data', (chunk) => this.onStderr(chunk));
    child.on('error', (error) => this.finish(-1, `Không khởi động được Antigravity CLI (agy): ${error.message}`));
    child.on('close', (code) => this.finish(code));
    this.write({ event: 'user', message: { content: this.firstMessage() } });
    this.sent += 1;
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

  /** Message the run while it works. agy takes it as the next turn, once the one under way ends. */
  send(text) {
    if (!this.write({ event: 'user', message: { content: String(text) } })) return false;
    this.sent += 1;
    this.push({ k: 'user', text: clip(text, 4000) });
    return true;
  }

  /** agy cannot stop a turn and carry on; only stop() ends one. */
  interrupt() {
    return false;
  }

  stop() {
    if (this.exited) return;
    this.userStopped = true;
    this.closeInput();
    setTimeout(() => {
      if (!this.exited) killTree(this.child);
    }, 1500);
  }

  closeInput() {
    if (this.inputClosed) return;
    this.inputClosed = true;
    try {
      this.child?.stdin.end();
    } catch {}
  }

  answer() {
    return false;
  }

  // ---------------------------------------------------------------- inbound

  onStderr(chunk) {
    const text = chunk.toString('utf8');
    this.stderrTail = (this.stderrTail + text).slice(-3000);
    // No usable sign-in: agy would open a browser and wait for ever.
    if (!this.authFailed && AUTH_PROMPT.test(this.stderrTail)) {
      this.authFailed = true;
      killTree(this.child);
    }
    if (!this.softDenied && SOFT_DENY.test(this.stderrTail)) this.softDenied = true;
  }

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
      this.push({ k: 'note', text: `Không đọc được một sự kiện của agy: ${error.message}` });
    }
  }

  push(event) {
    this.emit('event', { t: Date.now(), ...event });
  }

  handle(obj) {
    const st = this.stats;
    switch (obj.event) {
      case 'init': {
        const init = obj.init || {};
        st.sessionId = obj.conversation_id || init.conversation_id || st.sessionId;
        st.actualModel = init.model || st.actualModel;
        this.push({ k: 'init', model: init.model, session: st.sessionId, tools: Array.isArray(init.tools) ? init.tools.length : null, mcp: [] });
        this.emit('update');
        return;
      }
      case 'step_update':
        this.onStep(obj.step_update || {});
        return;
      case 'result':
        this.onResult(obj.result || {});
        return;
      default:
        return;
    }
  }

  onStep(step) {
    const st = this.stats;
    const index = step.step_index;
    if (step.conversation_id) st.sessionId = step.conversation_id;
    if (step.usage && index !== undefined) {
      this.stepUsage.set(index, step.usage);
      this.liveUsage();
    }
    const seen = this.steps.get(index) || { text: '', shown: false, ended: false };
    this.steps.set(index, seen);
    const ended = step.state === 'DONE' || step.state === 'ERROR';
    switch (step.step_type) {
      case 'user_input':
        // agy took a message: the first one, or one sent while it worked.
        if (!seen.shown) {
          seen.shown = true;
          this.acked += 1;
          this.turnOpen = true;
        }
        return;
      case 'agent_response': {
        this.turnOpen = true;
        if (step.text_delta) seen.text += step.text_delta;
        if (!ended) {
          st.activity = seen.text.trim() ? clip(firstLine(seen.text), 160) : 'Đang suy nghĩ';
          this.emit('update');
          return;
        }
        if (seen.ended) return;
        seen.ended = true;
        const text = seen.text.trim();
        if (text) {
          this.push({ k: 'say', text: clip(text, 8000), parent: null });
          st.activity = clip(firstLine(text), 160);
        }
        this.emit('update');
        return;
      }
      case 'tool': {
        this.turnOpen = true;
        const info = step.tool_info || {};
        const name = step.tool_name || info.name || 'tool';
        const input = info.parameters || {};
        if (!seen.shown) {
          seen.shown = true;
          st.tools += 1;
          const summary = summarizeAgyTool(name, input, this.spec.cwd);
          if (summary.file && !st.files.includes(summary.file)) st.files.push(summary.file);
          this.lastTool = summary.label;
          this.push({ k: 'tool', id: `s${index}`, name, kind: summary.kind, label: summary.label, detail: agyToolDetail(name, input), parent: null });
          st.activity = summary.label;
        }
        if (ended && !seen.ended) {
          seen.ended = true;
          const failed = step.state === 'ERROR' || Boolean(info.error);
          const text = failed ? info.error?.message || info.output || 'Lỗi' : info.output || '';
          if (failed && /permission denied|deny rule|auto-denied/i.test(String(text))) st.denials.push(this.lastTool);
          this.push({ k: 'tool_end', id: `s${index}`, parent: null, ok: !failed, text: clip(String(text).trim(), 1200) });
        }
        this.emit('update');
        return;
      }
      case 'system_message':
        if (ended && !seen.ended && step.text_delta) {
          seen.ended = true;
          this.push({ k: 'note', text: clip(step.text_delta, 500) });
        }
        return;
      default:
        return;
    }
  }

  /** Tokens so far: every model step reports its own use, once. */
  liveUsage() {
    const usage = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
    // agy's input count includes what came from the cache, and its output count the thinking
    // (input + output = total): split the way Workboard counts Claude's.
    for (const u of this.stepUsage.values()) {
      const cached = u.cache_read_tokens || 0;
      usage.in += Math.max(0, (u.input_tokens || 0) - cached);
      usage.out += u.output_tokens || 0;
      usage.cacheRead += cached;
    }
    this.stats.usage = usage;
    this.stats.turns = this.stepUsage.size;
    this.stats.models = { [this.stats.actualModel || this.spec.model]: { ...usage, cost: 0 } };
    const limit = this.spec.maxTokens;
    if (limit && !this.overBudget && usage.in + usage.out + usage.cacheRead > limit) {
      this.overBudget = true;
      this.push({ k: 'note', text: `Dừng lượt này: đã vượt giới hạn ${Math.round(limit / 1000)} nghìn token cho một lượt.` });
      this.stop();
    }
  }

  onResult(result) {
    const st = this.stats;
    this.gotResult = true;
    const status = String(result.status || '').toUpperCase();
    st.isError = status !== 'SUCCESS';
    st.errorSubtype = status.toLowerCase() || null;
    st.sessionId = result.conversation_id || st.sessionId;
    let text = typeof result.response === 'string' ? result.response : '';
    if (st.isError) {
      const error = result.error?.message || result.error || text;
      text = typeof error === 'string' ? error : JSON.stringify(error);
    } else if (!text.trim() && this.softDenied) {
      // agy refused a tool it would have asked about, and ended the turn without a word.
      const what = this.lastTool ? `«${this.lastTool}»` : 'một thao tác';
      text = `Google (agy) dừng giữa chừng: ${what} cần được duyệt, mà chạy nền thì agy không hỏi được nên đã từ chối.\nSTATUS: BLOCKED - ${what} cần duyệt. Cho dự án này tự chạy lệnh (Cài đặt dự án > Khi agent cần chạy lệnh) hoặc giao việc này cho Claude.`;
      st.denials.push(this.lastTool || 'thao tác cần duyệt');
      this.softDenied = false;
    }
    st.resultText = text;
    if (result.structured_output !== undefined) st.structured = result.structured_output;
    st.activity = '';
    this.push({ k: 'result', ok: !st.isError, text: clip(text, 12000), subtype: st.errorSubtype, turns: st.turns, ms: Math.round((result.duration_seconds || 0) * 1000) });
    this.emit('update');
    this.turnOpen = false;
    // As in RunProcess: the input closes once agy is quiet after a result with every message taken.
    setTimeout(() => {
      if (this.userStopped) return this.closeInput();
      if (this.turnOpen) return undefined;
      if (this.acked >= this.sent) return this.closeInput();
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
    let failKind = null;
    if (this.overBudget) {
      status = 'failed';
      error = `Vượt giới hạn ${Math.round(this.spec.maxTokens / 1000)} nghìn token cho một lượt. Hãy chia việc nhỏ hơn hoặc nâng giới hạn ở Cài đặt > An toàn.`;
      failKind = 'budget';
    } else if (this.authFailed) {
      status = 'failed';
      error = 'Tài khoản Google chưa đăng nhập hoặc đăng nhập đã hết hạn. Đăng nhập lại ở Cài đặt > Kết nối.';
      failKind = 'auth';
    } else if (this.userStopped) status = 'stopped';
    else if (this.gotResult && !st.isError) status = 'done';
    else {
      status = 'failed';
      error = spawnError || (this.gotResult ? st.resultText || `Lượt chạy kết thúc với lỗi (${st.errorSubtype || 'không rõ'}).` : this.stderrTail.trim() || `agy thoát với mã ${code}.`);
      failKind = classifyGoogleFailure(`${error}\n${this.stderrTail}`);
    }
    this.emit('exit', { status, code, error: error ? clip(error, 2000) : null, failKind });
  }
}

/** Why a Google run failed, in the router's terms. */
export function classifyGoogleFailure(text) {
  const t = String(text || '');
  if (/RESOURCE_EXHAUSTED|quota|exhausted|usage limit|limit reached|rate limit|\b429\b/i.test(t)) return 'limit';
  if (/not signed in|agy(\.exe)? login|sign in again|unauthenticated|UNAUTHENTICATED|PERMISSION_DENIED.*(account|subscription)/i.test(t)) return 'auth';
  if (/invalid model|model selection|conflicts with --effort|unknown model|not available for your/i.test(t)) return 'model';
  if (/UNAVAILABLE|overloaded|\b503\b|temporarily/i.test(t)) return 'overload';
  return classifyFailure({ text: t });
}
