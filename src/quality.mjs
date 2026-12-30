// Pure quality helpers: smart log/check clipping (C4), repeated-failure detection (C3),
// baseline check comparison (C1), risk-based review policy (C5), mission token totals (D3),
// critical-path task prioritization (D4), and stamped memory freshness checks (E2).
import { normClaim, pathInClaims } from './claims.mjs';
import { clip } from './util.mjs';

const ANSI_RE = /\x1B\[[0-9;?]*[ -/]*[@-~]/g;
const ERROR_LINE_RE = /(?:^|\b)(?:error|ERR!|FAIL|AssertionError|TypeError|SyntaxError|ReferenceError|not ok\b|Exception)/im;
const CLIP_MARKER = '\n… (đã lược phần giữa, giữ lỗi đầu tiên và đoạn cuối) …\n';

const stripAnsi = (text) => String(text ?? '').replace(ANSI_RE, '');

function smartSlice(text, maxChars = 8000) {
  const clean = stripAnsi(text);
  if (clean.length <= maxChars) return clean;
  if (maxChars <= CLIP_MARKER.length + 20) return clip(clean, maxChars);

  const avail = maxChars - CLIP_MARKER.length;
  const headBudget = Math.floor(avail * 0.4);
  const tailBudget = avail - headBudget;

  const match = ERROR_LINE_RE.exec(clean);
  let head;
  let headEnd;

  if (!match) {
    head = clean.slice(0, headBudget);
    headEnd = headBudget;
  } else if (match.index < headBudget) {
    head = clean.slice(0, headBudget);
    headEnd = headBudget;
  } else {
    const lineStart = clean.lastIndexOf('\n', match.index) + 1;
    const errStart = Math.max(0, lineStart - 120);
    const openingBudget = Math.min(400, Math.floor(headBudget * 0.25));
    const sep = '\n…\n';
    const errBudget = Math.max(0, headBudget - openingBudget - sep.length);
    const opening = clean.slice(0, openingBudget);
    const errSlice = clean.slice(errStart, errStart + errBudget);
    head = `${opening}${sep}${errSlice}`;
    headEnd = errStart + errSlice.length;
  }

  const tailStart = clean.length - tailBudget;
  if (tailStart <= headEnd) return clean.length <= maxChars ? clean : `${clean.slice(0, headBudget)}${CLIP_MARKER}${clean.slice(-tailBudget)}`;
  return `${head}${CLIP_MARKER}${clean.slice(tailStart)}`;
}

/** C4: Buffer command output, stripping ANSI and keeping both the first error and the tail. */
export function createLogBuffer(maxChars = 8000) {
  const chunks = [];
  let total = 0;
  const compactLimit = Math.max(maxChars * 4, 64_000);
  const maxKept = Math.max(maxChars * 2, 16_000);

  return {
    push(chunk) {
      if (chunk === null || chunk === undefined) return;
      const text = stripAnsi(chunk);
      if (!text) return;
      chunks.push(text);
      total += text.length;
      if (total > compactLimit * 4) {
        const compacted = smartSlice(chunks.join(''), maxKept);
        chunks.length = 0;
        chunks.push(compacted);
        total = compacted.length;
      }
    },
    toString() {
      return smartSlice(chunks.join(''), maxChars);
    },
  };
}

/** C4: Clip check output while preserving the first error block and the tail. */
export function clipCheckOutput(text, maxChars = 1800) {
  return smartSlice(text, maxChars);
}

// ---------------------------------------------------------------- C3: repeated failures

function normalizeErrorText(text) {
  return stripAnsi(text)
    .replace(/\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '')
    .replace(/\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g, '')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|sec|s)\b/gi, '')
    .replace(/(?:\/tmp\/|\/var\/folders\/|[a-zA-Z]:\\[^\s"'`]*\\(?:temp|tmp)\\)[^\s"'`:)]*/gi, '<tmp>')
    .replace(/:\d+(?::\d+)?\b/g, '')
    .replace(/\bline\s+\d+\b/gi, 'line')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** C3: Extract a normalized core signature from error/check output. */
export function errorSignature(text) {
  const clean = stripAnsi(text);
  if (!clean.trim()) return '';
  const lines = clean.split(/\r?\n/);
  const errLines = lines.filter((line) => ERROR_LINE_RE.test(line));
  const target = errLines.length ? errLines.join(' ') : clean;
  return normalizeErrorText(target).slice(0, 600);
}

function tokenSet(text) {
  const words = normalizeErrorText(text).match(/[a-z0-9_./\u00C0-\u024F\u1E00-\u1EFF-]{2,}/gi) || [];
  return new Set(words);
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const item of a) if (b.has(item)) common += 1;
  return common / (a.size + b.size - common);
}

/** C3: Detect whether two consecutive rounds failed in the same way or made no code change. */
export function isRepeatedFailure(prevText, nextText, { sameSha = false } = {}) {
  if (sameSha === true) return true;
  const sigA = errorSignature(prevText);
  const sigB = errorSignature(nextText);
  if (!sigA || !sigB) return false;
  if (sigA === sigB) return true;
  return jaccard(tokenSet(sigA), tokenSet(sigB)) >= 0.8;
}

// ---------------------------------------------------------------- C1: baseline comparison

function extractErrorLines(text) {
  const lines = stripAnsi(text).split(/\r?\n/);
  const found = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/(?:^|\b)(?:not ok\b|FAIL\b|ERR!|AssertionError|TypeError|SyntaxError|ReferenceError|Exception|Error:)/i.test(trimmed)) {
      found.push(trimmed);
    }
  }
  return found;
}

const normErrLine = (line) => normalizeErrorText(line);

/** C1: Compare a check result at base SHA (baseline) against the current result. */
export function compareBaselineCheck(baseline, current) {
  if (!current || current.ok) {
    return { preExistingOnly: false, regression: false, newErrors: [], summary: '' };
  }
  const curLines = extractErrorLines(current.output || '');
  if (!baseline || baseline.ok) {
    return {
      preExistingOnly: false,
      regression: true,
      newErrors: curLines.slice(0, 10),
      summary: 'Lỗi mới phát sinh so với mã gốc.',
    };
  }
  const baseLines = extractErrorLines(baseline.output || '');
  const baseSet = new Set(baseLines.map(normErrLine).filter(Boolean));
  const newErrors = curLines.filter((line) => !baseSet.has(normErrLine(line)));

  if (curLines.length > 0 && newErrors.length === 0) {
    return {
      preExistingOnly: true,
      regression: false,
      newErrors: [],
      summary: 'Chỉ gồm lỗi đã có sẵn ở mã gốc trước khi sửa.',
    };
  }
  if (curLines.length === 0) {
    const sigBase = errorSignature(baseline.output || '');
    const sigCur = errorSignature(current.output || '');
    if (sigBase && sigBase === sigCur) {
      return {
        preExistingOnly: true,
        regression: false,
        newErrors: [],
        summary: 'Cùng lỗi đã có sẵn ở mã gốc trước khi sửa.',
      };
    }
  }
  return {
    preExistingOnly: false,
    regression: true,
    newErrors: newErrors.slice(0, 10),
    summary: newErrors.length ? `Phát sinh ${newErrors.length} lỗi mới so với mã gốc.` : 'Lỗi mới phát sinh so với mã gốc.',
  };
}

// ---------------------------------------------------------------- C5: risk-based review

export const DEFAULT_HIGH_RISK = [
  '**/auth/**',
  '**/payment*/**',
  '**/billing/**',
  '**/security/**',
  '**/crypto/**',
  '**/keychain*',
  '**/migrations/**',
  '**/*secret*',
];

export const DEFAULT_LOW_RISK = ['docs/**', '**/*.md', '**/*.txt', 'LICENSE*'];

function listPatterns(value, fallback = []) {
  return Array.isArray(value) && value.length ? value.map(normClaim).filter(Boolean) : fallback.map(normClaim);
}

/** C5: Decide whether a finished task needs per-task review under the mission policy and risk paths. */
export function effectiveTaskReview(mission, task, workspace) {
  const mode = mission?.review || 'mission';
  if (mode === 'off') return { check: false, escalated: false, matchedPaths: [] };

  const paths = [...new Set([...(task?.changedFiles || []), ...(task?.files || [])])];
  const customRisk = listPatterns(workspace?.settings?.riskPaths, []);
  const highPatterns = mode === 'risk' ? [...new Set([...DEFAULT_HIGH_RISK.map(normClaim), ...customRisk])] : customRisk;
  const matchedPaths = highPatterns.length ? paths.filter((p) => pathInClaims(p, highPatterns)) : [];

  if (matchedPaths.length) {
    return {
      check: true,
      escalated: !['task', 'both'].includes(mode),
      matchedPaths,
    };
  }
  if (mode === 'task' || mode === 'both') {
    return { check: true, escalated: false, matchedPaths: [] };
  }
  return { check: false, escalated: false, matchedPaths: [] };
}

/** C5: Decide whether the whole mission needs a final leader review. */
export function effectiveMissionReview(mission, tasks, workspace) {
  const mode = mission?.review || 'mission';
  if (mode === 'mission' || mode === 'both') return true;
  if (mode === 'risk') {
    const lowPatterns = listPatterns(workspace?.settings?.lowRiskPaths, DEFAULT_LOW_RISK);
    const changed = [...new Set((tasks || []).flatMap((t) => [...(t?.changedFiles || [])]))];
    if (changed.length && changed.every((p) => pathInClaims(p, lowPatterns))) return false;
    return changed.length > 0;
  }
  return false;
}

// ---------------------------------------------------------------- D3: mission token budget

/** D3: Total tokens processed across a mission's runs. */
export function missionTokensUsed(runs) {
  let total = 0;
  for (const run of runs || []) {
    const u = run?.usage || run || {};
    total += (u.in || 0) + (u.out || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
  }
  return total;
}

// ---------------------------------------------------------------- D4: critical-path priority

function isUnfinished(task) {
  return !['done', 'skipped'].includes(task?.status);
}

function closingEarlyRank(task) {
  if (task?.pendingCheck || task?.phase === 'checking' || task?.fix || task?.halted) return 0;
  return 1;
}

/** D4: Sort tasks so lock-releasing work and critical-path blockers run first. */
export function prioritizeTasks(tasks) {
  const list = Array.isArray(tasks) ? [...tasks] : [];
  if (list.length <= 1) return list;

  const byKey = new Map();
  const orderOf = new Map();
  const dependents = new Map();

  list.forEach((task, idx) => {
    const key = task.key || task.id;
    byKey.set(key, task);
    orderOf.set(key, task.order ?? idx);
    dependents.set(key, []);
  });

  for (const task of list) {
    if (!isUnfinished(task)) continue;
    const key = task.key || task.id;
    for (const dep of task.dependsOn || []) {
      if (dependents.has(dep)) dependents.get(dep).push(key);
    }
  }

  const transCache = new Map();
  const depthCache = new Map();

  const getTransitive = (key) => {
    if (transCache.has(key)) return transCache.get(key);
    const seen = new Set();
    const stack = [...(dependents.get(key) || [])];
    while (stack.length) {
      const next = stack.pop();
      if (seen.has(next) || next === key) continue;
      seen.add(next);
      for (const child of dependents.get(next) || []) stack.push(child);
    }
    transCache.set(key, seen.size);
    return seen.size;
  };

  const getDepth = (key, visiting = new Set()) => {
    if (depthCache.has(key)) return depthCache.get(key);
    if (visiting.has(key)) return 0;
    visiting.add(key);
    let max = 0;
    for (const child of dependents.get(key) || []) {
      const d = 1 + getDepth(child, visiting);
      if (d > max) max = d;
    }
    visiting.delete(key);
    depthCache.set(key, max);
    return max;
  };

  return list.sort((a, b) => {
    const rankDiff = closingEarlyRank(a) - closingEarlyRank(b);
    if (rankDiff !== 0) return rankDiff;
    const keyA = a.key || a.id;
    const keyB = b.key || b.id;
    const transDiff = getTransitive(keyB) - getTransitive(keyA);
    if (transDiff !== 0) return transDiff;
    const depthDiff = getDepth(keyB) - getDepth(keyA);
    if (depthDiff !== 0) return depthDiff;
    return (orderOf.get(keyA) ?? 0) - (orderOf.get(keyB) ?? 0);
  });
}

// ---------------------------------------------------------------- E2: stamped memory

const REF_RE = /(?:^|[\s`'"(\[,;])((?:[\w.-]+\/)+[\w.-]+|[\w.-]+\.(?:mjs|js|ts|tsx|jsx|json|md|css|html|ya?ml|toml|py))(?=$|[\s`'")\],;:.])/g;

function extractMentionedPaths(text) {
  const refs = new Set();
  const str = String(text || '');
  REF_RE.lastIndex = 0;
  let match;
  while ((match = REF_RE.exec(str))) {
    const cleaned = normClaim(match[1].replace(/[.,;:]+$/, ''));
    if (cleaned) refs.add(cleaned);
  }
  return [...refs];
}

/** E2: Stamp memory with its commit SHA and flag when referenced files or HEAD have moved. */
export function formatStampedMemory({ label = 'Memory', memory = '', memorySha = '', headSha = '', ahead = 0, changedFiles = [] } = {}) {
  const body = String(memory || '').trim();
  if (!body) return { text: '', stale: false, touchedRefs: [] };

  const mentioned = extractMentionedPaths(body);
  const changedNorm = new Set((changedFiles || []).map(normClaim).filter(Boolean));
  const touchedRefs = [];
  for (const file of changedFiles || []) {
    const n = normClaim(file);
    if (mentioned.some((ref) => ref === n || (changedNorm.has(ref) && ref === n))) {
      touchedRefs.push(file);
    }
  }
  const uniqueTouched = [...new Set(touchedRefs)];
  const shaChanged = Boolean(memorySha && headSha && memorySha !== headSha);
  const stale = Boolean(shaChanged && (uniqueTouched.length > 0 || ahead > 0));

  const shortMem = memorySha ? String(memorySha).slice(0, 7) : '';
  const shortHead = headSha ? String(headSha).slice(0, 7) : '';
  const header = shortMem ? `${label} (at ${shortMem}):` : `${label}:`;
  const lines = [header];
  if (stale) {
    const detail = uniqueTouched.length
      ? `Các tệp được nhắc tới đã thay đổi kể từ đó: ${uniqueTouched.slice(0, 12).join(', ')}.`
      : `Nhánh hiện tại đã đi trước ${ahead} commit (HEAD ${shortHead}).`;
    lines.push(`[CẢNH BÁO GHI NHỚ CŨ] ${detail} Hãy kiểm chứng lại trước khi dựa vào ghi nhớ này.`);
  }
  lines.push(body);
  return { text: lines.join('\n'), stale, touchedRefs: uniqueTouched };
}
