// Claude, as Claude Code is signed in on this machine.
//
// Workboard runs the Claude Code that is installed here, unmodified, on the account the user has
// signed it in to: the one it shares with the Claude app or, when Workboard is started with
// CLAUDE_CONFIG_DIR, the one of that folder. Signing in and out happens in Claude Code itself,
// never on the board, and its tokens are never read or used by anything here. This module keeps
// what Claude Code tells about the account: who it is, its plan, how full its limit windows are.
import fs from 'node:fs';
import path from 'node:path';
import { resolveCli, runCli } from './cli.mjs';
import { HOME, paths } from './paths.mjs';
import { getSettings } from './settings.mjs';
import { bus } from './store.mjs';
import { clip, fmtWhen, keptJson, readJson } from './util.mjs';

const FILE = path.join(HOME, 'claude-code.json');
/** How long Claude rests after a limit that came without the time it opens again. */
const RUN_PAUSE = 30 * 60_000;

const UNMEASURED = { limits: {}, limitedUntil: null, limitAt: 0 };
const state = { signedIn: null, email: null, plan: null, method: null, checkedAt: null, lastError: null, ...UNMEASURED, ...readJson(FILE, {}) };
const file = keptJson(FILE, () => state);

function save() {
  file.changed();
  file.save();
  bus.emit('claude-changed');
}

// ------------------------------------------------------------------ the sign-in

async function readSignIn() {
  if (resolveCli().missing) {
    state.lastError = 'Chưa cài Claude Code.';
    save();
    return;
  }
  const lean = path.join(paths.providers, 'claude.lean.settings.json');
  const res = await runCli([...(fs.existsSync(lean) ? ['--settings', lean] : []), 'auth', 'status'], { timeoutMs: 25_000 });
  let info = null;
  try {
    info = JSON.parse(res.stdout.slice(res.stdout.indexOf('{')));
  } catch {}
  state.checkedAt = Date.now();
  if (info) {
    // Another account than before: what was measured says nothing about this one.
    if (info.email && state.email && info.email !== state.email) Object.assign(state, UNMEASURED, { limits: {} });
    state.signedIn = info.loggedIn === true;
    state.email = info.email || (state.signedIn ? null : state.email);
    state.plan = info.subscriptionType || null;
    state.method = info.authMethod || null;
    state.lastError = state.signedIn ? null : 'Claude Code chưa đăng nhập trên máy này, hoặc đăng nhập đã hết hiệu lực.';
  } else {
    state.lastError = clip(`Chưa kiểm tra được đăng nhập: ${(res.stderr || res.stdout || 'Claude Code không trả lời.').trim()}`, 300);
  }
  save();
}

let checking = null;
/** Signed in or not, which address and which plan, as Claude Code itself tells it. Costs no tokens. */
export function checkClaude() {
  checking ||= readSignIn().finally(() => {
    checking = null;
  });
  return checking;
}

// ------------------------------------------------------------------ what runs report

/** A `rate_limit_event` from the CLI: the real fill of the limit windows. */
export function recordRateLimit(info) {
  if (!info) return;
  const at = Date.now();
  const put = (kind, w, overage = false) => {
    if (!kind || !w || typeof w !== 'object') return null;
    const resetsAt = w.resetsAt ? Number(w.resetsAt) * 1000 : null;
    state.limits[kind] = {
      status: w.status || 'allowed',
      percent: typeof w.utilization === 'number' ? Math.round(w.utilization * 1000) / 10 : null,
      resetsAt,
      overage,
      at,
    };
    return resetsAt;
  };
  // Newer engines report every window with each reply: the five hours and the week.
  for (const [kind, w] of Object.entries(info.unifiedWindows || {})) put(kind, w);
  // And always the window closest to its limit, with whether that is a warning or a stop.
  const resetsAt = info.rateLimitType ? put(info.rateLimitType, info, info.isUsingOverage === true) : null;
  if (info.status === 'rejected') {
    state.limitedUntil = resetsAt || at + RUN_PAUSE;
    state.limitAt = at;
  } else if (state.limitedUntil && state.limitedUntil <= at) state.limitedUntil = null;
  save();
}

/** When the window that is shut now opens again, as the last reading told it. */
function readReset() {
  const shut = Object.values(state.limits).filter((w) => (w.status === 'rejected' || w.percent >= 100) && w.resetsAt > Date.now());
  return shut.length ? Math.max(...shut.map((w) => w.resetsAt)) : null;
}

export function recordFailure(kind, { text, resetAt } = {}) {
  if (kind === 'limit') {
    state.limitedUntil = resetAt || readReset() || Date.now() + RUN_PAUSE;
    state.limitAt = Date.now();
  }
  if (kind === 'auth') state.signedIn = false;
  // A limit is told by `limitedUntil`, with the time it opens; the message would outlive it.
  state.lastError = text && kind !== 'limit' ? clip(text, 300) : null;
  save();
}

/** @param startedAt when the run began: a run under way before the limit was hit says nothing about now. */
export function recordSuccess({ startedAt = Date.now() } = {}) {
  state.signedIn = true;
  if (state.limitedUntil && (state.limitedUntil <= Date.now() || state.limitAt <= startedAt)) state.limitedUntil = null;
  if (!state.limitedUntil) state.lastError = null;
  save();
}

// ------------------------------------------------------------------ for the router and the page

const limitedUntil = () => (state.limitedUntil > Date.now() ? state.limitedUntil : null);

/** How full Claude is: its fullest window still in force, 0-100, or null when no run has reported one yet. */
export function usedPercent() {
  const values = Object.values(state.limits)
    .filter((l) => !(l.resetsAt && l.resetsAt <= Date.now()))
    .map((l) => l.percent)
    .filter((p) => typeof p === 'number');
  return values.length ? Math.max(...values) : null;
}

/**
 * The five hours and the week always, in that order, then any other window Claude Code has
 * reported. A window whose reading is from before its reset is listed without a number: it has
 * started again and nobody measured it yet.
 */
export function limitWindows() {
  const kinds = [...new Set(['five_hour', 'seven_day', ...Object.keys(state.limits)])];
  return kinds.map((kind) => {
    const l = state.limits[kind];
    if (!l) return { kind, known: false };
    const expired = Boolean(l.resetsAt && l.resetsAt <= Date.now());
    return { kind, known: true, expired, percent: expired ? null : l.percent, status: expired ? 'allowed' : l.status, resetsAt: expired ? null : l.resetsAt, at: l.at };
  });
}

/** Whether Claude can take a run now. */
export function availability() {
  if (!getSettings().providers?.claude?.enabled) return { ok: false, off: true, reason: 'Claude đang tắt trong cài đặt' };
  if (resolveCli().missing) return { ok: false, off: true, reason: 'Chưa cài Claude Code' };
  if (state.signedIn === false) return { ok: false, reason: 'Claude Code chưa đăng nhập' };
  const until = limitedUntil();
  if (until) return { ok: false, reason: `Claude đã chạm giới hạn, mở lại lúc ${fmtWhen(until)}`, until };
  return { ok: true };
}

export function publicClaude() {
  const readings = Object.values(state.limits).map((l) => l.at).filter(Boolean);
  return {
    enabled: Boolean(getSettings().providers?.claude?.enabled),
    available: availability(),
    connected: state.signedIn,
    method: state.method,
    plan: state.plan,
    email: state.email,
    checkedAt: state.checkedAt,
    // When the windows below were last measured.
    quotaAt: readings.length ? Math.max(...readings) : null,
    windows: limitWindows(),
    usedPercent: usedPercent(),
    limitedUntil: limitedUntil(),
    lastError: state.lastError,
  };
}
