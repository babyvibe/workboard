// Turning the CLI's stream-json messages into the short lines the board shows.
// Pure functions only: no process or file access here.
import { clip, relPath } from './util.mjs';

const firstLine = (text) => String(text || '').trim().split(/\r?\n/)[0] || '';

/**
 * A one-line Vietnamese label for a tool call, plus a rough category for its icon.
 * `file` is set for calls that change a file, so a run can list what it touched.
 */
export function summarizeTool(name, input = {}, cwd = '') {
  const file = input.file_path || input.notebook_path || input.path || '';
  const rel = relPath(cwd, file);
  switch (name) {
    case 'Read':
      return { kind: 'read', label: `Đọc ${rel}` };
    case 'Edit':
    case 'MultiEdit':
      return { kind: 'edit', label: `Sửa ${rel}`, file: rel };
    case 'Write':
      return { kind: 'edit', label: `Ghi ${rel}`, file: rel };
    case 'NotebookEdit':
      return { kind: 'edit', label: `Sửa notebook ${rel}`, file: rel };
    case 'Bash':
    case 'PowerShell':
      return { kind: 'run', label: `Chạy: ${clip(firstLine(input.command), 140)}` };
    case 'BashOutput':
    case 'TaskOutput':
      return { kind: 'run', label: 'Đọc kết quả lệnh nền' };
    case 'KillShell':
    case 'KillBash':
      return { kind: 'run', label: 'Dừng lệnh nền' };
    case 'Grep':
      return { kind: 'search', label: `Tìm "${clip(input.pattern, 60)}"${input.path ? ` trong ${relPath(cwd, input.path)}` : ''}` };
    case 'Glob':
      return { kind: 'search', label: `Liệt kê ${clip(input.pattern, 80)}` };
    case 'Task':
    case 'Agent':
      return { kind: 'agent', label: `Giao cho ${input.subagent_type || 'agent phụ'}: ${clip(input.description || firstLine(input.prompt), 100)}` };
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
    case 'TaskList':
    case 'TaskGet':
      return { kind: 'plan', label: 'Cập nhật danh sách bước' };
    case 'WebFetch':
      return { kind: 'web', label: `Tải ${clip(input.url, 100)}` };
    case 'WebSearch':
      return { kind: 'web', label: `Tìm web: ${clip(input.query, 100)}` };
    case 'Skill':
      return { kind: 'other', label: `Dùng skill ${input.skill || input.command || ''}`.trim() };
    case 'ToolSearch':
      return { kind: 'other', label: 'Tìm công cụ' };
    case 'StructuredOutput':
      return { kind: 'plan', label: 'Trả kết quả có cấu trúc' };
    default: {
      const mcp = /^mcp__(.+?)__(.+)$/.exec(name || '');
      if (mcp) return { kind: 'other', label: `${mcp[1]}: ${mcp[2].replace(/_/g, ' ')}` };
      return { kind: 'other', label: String(name || 'công cụ') };
    }
  }
}

/** The part of a tool call worth showing when a row is expanded. */
export function toolDetail(name, input = {}) {
  if (name === 'Bash' || name === 'PowerShell') return clip(input.command, 2000);
  if (name === 'Edit') return clip(`- ${input.old_string ?? ''}\n+ ${input.new_string ?? ''}`, 2000);
  if (name === 'Write') return clip(input.content, 1500);
  if (name === 'Task' || name === 'Agent') return clip(input.prompt, 2000);
  if (name === 'TodoWrite') return '';
  const text = JSON.stringify(input);
  return text === '{}' ? '' : clip(text, 800);
}

function resultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part?.type === 'text' ? part.text : part?.type ? `[${part.type}]` : ''))
      .join('\n');
  }
  return content == null ? '' : JSON.stringify(content);
}

/** What came back from a tool: whether it worked, a short text, and line counts for an edit. */
export function summarizeResult(block, extra) {
  const out = { ok: block.is_error !== true, text: clip(resultText(block.content).trim(), 1200) };
  const patch = extra?.structuredPatch;
  if (Array.isArray(patch)) {
    let added = 0;
    let removed = 0;
    for (const hunk of patch) {
      for (const line of hunk.lines || []) {
        if (line.startsWith('+')) added += 1;
        else if (line.startsWith('-')) removed += 1;
      }
    }
    out.added = added;
    out.removed = removed;
  }
  if (extra?.type === 'create' && typeof extra.content === 'string') {
    out.added = extra.content.split('\n').length;
    out.removed = 0;
  }
  return out;
}

/** The checklist a worker keeps for itself, from a TodoWrite call. */
export function todosFrom(input) {
  if (!Array.isArray(input?.todos)) return null;
  return input.todos.slice(0, 40).map((todo) => ({
    text: clip(todo.status === 'in_progress' ? todo.activeForm || todo.content : todo.content, 160),
    status: todo.status === 'completed' ? 'done' : todo.status === 'in_progress' ? 'doing' : 'todo',
  }));
}

/**
 * Why a run failed, in the terms the router cares about:
 * limit (try the other provider), auth, balance, model, overload, or other.
 */
export function classifyFailure({ apiStatus, text } = {}) {
  const t = String(text || '');
  if (apiStatus === 402 || /insufficient balance|số dư|payment required/i.test(t)) return 'balance';
  if (apiStatus === 429 || /usage limit|rate limit|limit reached|hit your limit|reached your .*limit|quota/i.test(t)) return 'limit';
  if (apiStatus === 401 || apiStatus === 403 || /not logged in|\/login|invalid api key|authentication|unauthorized|invalid bearer/i.test(t)) return 'auth';
  if (apiStatus === 529 || apiStatus === 503 || /overloaded|temporarily unavailable/i.test(t)) return 'overload';
  if (/issue with the selected model|model .*(not exist|not found|not available)|invalid model|unknown model/i.test(t)) return 'model';
  return 'other';
}

/**
 * Workers end their report with one status line. It tells the board whether the
 * task is really finished or is waiting on a person.
 */
export function parseStatus(text) {
  const lines = String(text || '').trim().split(/\r?\n/).reverse();
  for (const line of lines.slice(0, 6)) {
    const m = /^\W*STATUS\s*:\s*(DONE|BLOCKED|NEEDS_INPUT)\b\s*[-:–]?\s*(.*)$/i.exec(line.trim());
    if (m) return { state: m[1].toLowerCase(), detail: m[2].replace(/[*`_]+$/g, '').trim() };
  }
  return { state: null, detail: '' };
}

/** The report without its trailing status line. */
export function stripStatus(text) {
  const value = String(text || '').trim();
  // Anchored to a line start, so punctuation ending the previous line is kept.
  const match = /^[ \t>*_`#-]*STATUS\s*:\s*(DONE|BLOCKED|NEEDS_INPUT)\b[^\n]*$/im.exec(value);
  return match ? value.slice(0, match.index).trim() : value;
}
