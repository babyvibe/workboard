// The ChatGPT accounts (Plus, Team and the other ChatGPT plans) Workboard runs Codex with.
//
// The first is the machine's own Codex sign-in, shared with the Codex app. Every further
// account has a CODEX_HOME of its own under ~/.workboard/chatgpt, so adding one never signs
// the machine or the app out. The user's config.toml, AGENTS.md, skills, plugins and rules
// are copied or linked into it; its sign-in and conversations stay its own.
//
// One account is in use at a time, and only the user changes it. When it is full, or its sign-in is
// gone, work goes to the other providers by the routing policy, or waits. Codex itself, unmodified,
// signs in and does the work; its tokens are never read or used by anything else.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeAccountDir } from './agy.mjs';
import { CodexApp, codexInfo, readCodexAccount, resetCodexCache, resolveCodex } from './codexCli.mjs';
import { paths } from './paths.mjs';
import { getSettings } from './settings.mjs';
import { bus, list } from './store.mjs';
import { HOME } from './paths.mjs';
import { HttpError, clip, fail, fmtWhen, keptJson, readJson, sleep, uid, writeJsonAtomic } from './util.mjs';

export const MACHINE = 'machine';
const FILE = path.join(HOME, 'chatgpt.json');
const DIR = path.join(HOME, 'chatgpt');
const RUN_PAUSE = 30 * 60_000;
const LOGIN_KEEP = 15 * 60_000;
const SHARED_FILES = ['config.toml', 'AGENTS.md', 'instructions.md'];
const SHARED_DIRS = ['skills', 'plugins', 'rules', 'prompts', 'vendor_imports'];

const blankAccount = (id, kind, extra = {}) => ({
  id,
  kind,
  label: '',
  email: null,
  plan: null,
  workspace: null,
  addedAt: Date.now(),
  signedIn: null,
  checkedAt: null,
  limits: {},
  limitedUntil: null,
  limitAt: 0,
  ordinaryUsageAllowed: null,
  credits: null,
  lastError: null,
  ...extra,
});

const saved = readJson(FILE, {});
const state = {
  active: saved.active || MACHINE,
  accounts: Array.isArray(saved.accounts) && saved.accounts.length ? saved.accounts.map((a) => ({ ...blankAccount(a.id, a.kind), ...a, limits: a.limits || {} })) : [],
  catalog: saved.catalog || null,
};
if (!state.accounts.some((a) => a.id === MACHINE)) state.accounts.unshift(blankAccount(MACHINE, 'machine'));
if (!state.accounts.some((a) => a.id === state.active)) state.active = MACHINE;

const file = keptJson(FILE, () => ({ active: state.active, accounts: state.accounts, catalog: state.catalog }));
/** Sign-ins being added: id -> { id, fresh, home, startedAt, timer, client, loginId, url, userCode, expiresAt } */
const logins = new Map();
/** The trial run under way on an account: id -> its CodexRun. */
const trying = new Map();
const prepared = new Map();

function save() {
  file.changed();
  file.save();
  bus.emit('chatgpt-changed');
}

export const accountById = (id) => state.accounts.find((a) => a.id === id) || null;
export const activeAccount = () => accountById(state.active) || accountById(MACHINE);
export const machineHome = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
export const homeFor = (account) => (account?.kind === 'machine' ? machineHome() : account?.home || machineHome());
const fullName = (account) => (account.email && account.email !== nameOf(account) ? `${nameOf(account)} (${account.email})` : nameOf(account));
function nameOf(account) {
  if (account.label) return account.label;
  const at = state.accounts.length > 1 ? state.accounts.indexOf(account) : -1;
  return at >= 0 ? `Tài khoản ${at + 1}` : account.email || 'Tài khoản của máy';
}

// ------------------------------------------------------------------ sharing the user's setup

function isDir(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}
function dropLink(at) {
  try {
    fs.unlinkSync(at);
  } catch {
    try {
      fs.rmdirSync(at);
    } catch {}
  }
}
function linkDir(from, to) {
  if (!isDir(from)) return;
  try {
    const there = fs.lstatSync(to);
    if (there.isSymbolicLink() || !there.isDirectory()) return;
    fs.rmdirSync(to);
  } catch (error) {
    if (error.code !== 'ENOENT') return;
  }
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');
  } catch {}
}
function copyFile(from, to) {
  let data;
  try {
    data = fs.readFileSync(from);
  } catch {
    return false;
  }
  try {
    if (fs.readFileSync(to).equals(data)) return true;
  } catch {}
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, data);
  } catch {}
  return true;
}

/** Bring an added account's CODEX_HOME up to date with the user's Codex setup, never its sign-in. */
export function prepareConfig(home = '', real = machineHome()) {
  if (!home) return;
  fs.mkdirSync(home, { recursive: true });
  if (path.resolve(home).toLowerCase() === path.resolve(real).toLowerCase()) return;
  for (const entry of fs.readdirSync(home, { withFileTypes: true })) {
    const at = path.join(home, entry.name);
    if (entry.isSymbolicLink() && !fs.existsSync(at)) dropLink(at);
  }
  for (const name of SHARED_DIRS) linkDir(path.join(real, name), path.join(home, name));
  const copied = SHARED_FILES.filter((name) => copyFile(path.join(real, name), path.join(home, name)));
  const listFile = path.join(path.dirname(home), 'shared.json');
  const before = readJson(listFile, []);
  for (const name of before) if (!copied.includes(name) && SHARED_FILES.includes(name)) fs.rmSync(path.join(home, name), { force: true });
  if (JSON.stringify(before) !== JSON.stringify(copied)) writeJsonAtomic(listFile, copied);
}

const LEAN_FILES = ['auth.json', 'fake-codex.json'];
const LEAN_DIRS = ['sessions', 'rollouts'];

/** Remove [mcp_servers], [mcp_servers.*], [plugins], [plugins.*] tables from a Codex config.toml. */
export function stripLeanToml(text) {
  const out = [];
  let skip = false;
  for (const line of String(text || '').split(/\r?\n/)) {
    const header = /^\s*\[{1,2}\s*([^\]]+?)\s*\]{1,2}\s*(?:#.*)?$/.exec(line);
    if (header) {
      const name = header[1].trim().replace(/^["']|["']$/g, '');
      skip = /^(mcp_servers|plugins)(\.|$)/i.test(name);
      if (!skip) out.push(line);
      continue;
    }
    if (!skip) out.push(line);
  }
  const cleaned = out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return cleaned ? `${cleaned}\n` : '';
}

/**
 * Prepare a lean CODEX_HOME without MCP servers, plugins, skills, prompts or AGENTS.md.
 * Keeps auth.json (and fake-codex.json for tests) synced, plus sessions/rollouts linked
 * so thread/resume still sees prior conversations.
 */
export function prepareLeanConfig(leanHome, sourceHome = machineHome()) {
  if (!leanHome) return;
  fs.mkdirSync(leanHome, { recursive: true });
  if (path.resolve(leanHome).toLowerCase() === path.resolve(sourceHome).toLowerCase()) return;
  for (const entry of fs.readdirSync(leanHome, { withFileTypes: true })) {
    const at = path.join(leanHome, entry.name);
    if (entry.isSymbolicLink() && !fs.existsSync(at)) dropLink(at);
  }
  for (const name of LEAN_FILES) {
    const from = path.join(sourceHome, name);
    const to = path.join(leanHome, name);
    if (!fs.existsSync(from)) fs.rmSync(to, { force: true });
    else copyFile(from, to);
  }
  for (const name of LEAN_DIRS) linkDir(path.join(sourceHome, name), path.join(leanHome, name));
  const srcToml = path.join(sourceHome, 'config.toml');
  const dstToml = path.join(leanHome, 'config.toml');
  if (fs.existsSync(srcToml)) {
    const stripped = stripLeanToml(fs.readFileSync(srcToml, 'utf8'));
    let same = false;
    try {
      same = fs.readFileSync(dstToml, 'utf8') === stripped;
    } catch {}
    if (!same) fs.writeFileSync(dstToml, stripped, 'utf8');
  } else {
    fs.rmSync(dstToml, { force: true });
  }
}

export const leanHomeFor = (account) => {
  const id = account?.id || MACHINE;
  const kind = account?.kind || accountById(id)?.kind;
  return kind === 'profile' ? path.join(DIR, id, 'lean') : path.join(paths.providers, 'codex-lean');
};

export const runAs = (id, { lean = false } = {}) => {
  const account = accountById(id || state.active);
  if (!account || account.kind === 'machine') {
    const home = machineHome();
    if (!lean) return { id: account?.id || MACHINE, kind: 'machine', home, env: {} };
    const leanHome = path.join(paths.providers, 'codex-lean');
    try {
      prepareLeanConfig(leanHome, home);
    } catch (error) {
      console.error(`[workboard] Could not prepare lean Codex folder for machine account: ${error.message}`);
    }
    return { id: account?.id || MACHINE, kind: 'machine', home, leanHome, env: { CODEX_HOME: leanHome } };
  }
  if (Date.now() - (prepared.get(account.id) || 0) > 30_000) {
    prepared.set(account.id, Date.now());
    try {
      prepareConfig(account.home);
    } catch (error) {
      console.error(`[workboard] Could not bring the folder of ChatGPT account ${account.id} up to date: ${error.message}`);
    }
  }
  if (!lean) return { id: account.id, kind: 'profile', home: account.home, env: { CODEX_HOME: account.home } };
  const leanHome = path.join(DIR, account.id, 'lean');
  try {
    prepareLeanConfig(leanHome, account.home);
  } catch (error) {
    console.error(`[workboard] Could not prepare lean Codex folder for ChatGPT account ${account.id}: ${error.message}`);
  }
  return { id: account.id, kind: 'profile', home: account.home, leanHome, env: { CODEX_HOME: leanHome } };
};
export const envFor = (account, { lean = false } = {}) => {
  const kind = account?.kind || accountById(account?.id)?.kind;
  if (lean) {
    const leanHome = account?.leanHome || leanHomeFor(account);
    const sourceHome = kind === 'profile' ? account?.home || account?.codexHome || homeFor(accountById(account?.id)) : machineHome();
    try {
      prepareLeanConfig(leanHome, sourceHome);
    } catch {}
    return { CODEX_HOME: leanHome };
  }
  return kind === 'profile' ? { CODEX_HOME: account?.home || account?.codexHome || homeFor(accountById(account?.id)) } : {};
};

// ------------------------------------------------------------------ limits and account details

/** When a limit that has no reading opens again: the windows at 100%, the later reset, else a short rest. */
function fullUntil(limits) {
  const full = Object.values(limits || {}).filter((w) => typeof w.percent === 'number' && w.percent >= 100 && w.resetsAt > Date.now());
  return full.length ? Math.max(...full.map((w) => w.resetsAt)) : null;
}

function windowKey(minutes, fallback) {
  if (Number(minutes) === 300) return 'five_hour';
  if (Number(minutes) === 10080) return 'seven_day';
  return minutes ? `window_${minutes}m` : fallback;
}

/** Turn a Codex RateLimitSnapshot into the windows the board and router read. */
function applyRateLimits(account, snapshot, { at = Date.now(), ordinaryUsageAllowed = undefined, credits = undefined } = {}) {
  if (!snapshot || typeof snapshot !== 'object') return;
  const limits = {};
  const add = (fallback, w) => {
    if (!w || typeof w !== 'object') return;
    const key = windowKey(w.windowDurationMins, fallback);
    limits[key] = {
      status: w.usedPercent >= 100 ? 'rejected' : 'allowed',
      percent: typeof w.usedPercent === 'number' ? Math.max(0, Math.min(100, w.usedPercent)) : null,
      resetsAt: w.resetsAt ? Number(w.resetsAt) * 1000 : null,
      windowDurationMins: w.windowDurationMins ?? null,
      at,
    };
  };
  add('primary', snapshot.primary);
  add('secondary', snapshot.secondary);
  account.limits = limits;
  if (credits !== undefined) account.credits = credits;
  if (ordinaryUsageAllowed !== undefined) account.ordinaryUsageAllowed = ordinaryUsageAllowed;
  if (snapshot.planType) account.plan = snapshot.planType;
  const shut = fullUntil(limits);
  const refusedByBackend = snapshot.rateLimitReachedType || snapshot.spendControlReached === true || ordinaryUsageAllowed === false;
  if (shut) {
    account.limitedUntil = shut;
  } else if (refusedByBackend) {
    const resets = [snapshot.primary?.resetsAt, snapshot.secondary?.resetsAt].filter(Boolean).map((s) => Number(s) * 1000).filter((t) => t > Date.now());
    account.limitedUntil = resets.length ? Math.max(...resets) : at + RUN_PAUSE;
  } else if (!(at - (account.limitAt || 0) < RUN_PAUSE)) {
    account.limitedUntil = null;
  }
}

/** Signed in or not, which plan, and how full the 5-hour and weekly windows are. */
export async function checkAccount(id) {
  const account = accountById(id) || fail(404, 'Không có tài khoản ChatGPT này.');
  if (resolveCodex().missing) {
    account.lastError = 'Chưa cài Codex CLI (ChatGPT).';
    save();
    return account;
  }
  const res = await readCodexAccount(envFor(account), { cwd: paths.providers });
  account.checkedAt = Date.now();
  const info = res.account?.account || null;
  const rates = res.rates && !res.rates.error ? res.rates : null;
  if (info) {
    account.signedIn = true;
    account.email = info.email || account.email;
    account.plan = info.planType || account.plan;
    account.workspace = info.workspaceName || account.workspace;
    account.lastError = null;
    if (rates) {
      const snapshot = rates.rateLimitsByLimitId?.codex || rates.rateLimits;
      applyRateLimits(account, snapshot, { at: account.checkedAt, ordinaryUsageAllowed: rates.ordinaryUsageAllowed, credits: snapshot?.credits });
    }
  } else {
    account.signedIn = false;
    account.lastError = res.account?.error ? clip(res.account.error, 300) : 'Chưa đăng nhập ChatGPT.';
  }
  save();
  return account;
}

let checking = null;
export function checkChatGPT() {
  if (checking) return checking;
  checking = (async () => {
    // It may have been installed since the last time.
    resetCodexCache();
    for (const account of [...state.accounts]) {
      try {
        await checkAccount(account.id);
      } catch (error) {
        account.lastError = clip(error.message, 300);
      }
    }
    const stale = !state.catalog?.at || Date.now() - state.catalog.at > 24 * 3600_000 || state.catalog.account !== state.active;
    if (stale && activeAccount()?.signedIn) {
      try {
        await refreshCatalog();
      } catch {}
    }
    save();
  })().finally(() => {
    checking = null;
  });
  return checking;
}

const limitsSignature = (limits) =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(limits || {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, { status: v?.status ?? null, percent: v?.percent ?? null, resetsAt: v?.resetsAt ?? null }]),
    ),
  );

let pollingQuotas = null;
/** Refresh quota readings for signed-in ChatGPT accounts (zero tokens). */
export function refreshQuotas() {
  if (pollingQuotas) return pollingQuotas;
  if (!getSettings().providers?.chatgpt?.enabled || resolveCodex().missing) return Promise.resolve();
  const signedIn = state.accounts.filter((a) => a.signedIn === true);
  if (!signedIn.length) return Promise.resolve();
  pollingQuotas = (async () => {
    let changed = false;
    for (const account of [...signedIn]) {
      try {
        const res = await readCodexAccount(envFor(account), { cwd: paths.providers });
        // Transient RPC/transport/timeout errors must never sign the account out or stop future polling.
        if (!res.account || res.account.error) continue;
        const info = res.account.account || null;
        if (!info) {
          if (account.signedIn !== false) {
            account.signedIn = false;
            account.lastError = 'Chưa đăng nhập ChatGPT.';
            changed = true;
          }
          continue;
        }
        const rates = res.rates && !res.rates.error ? res.rates : null;
        const before = {
          limits: limitsSignature(account.limits),
          limitedUntil: account.limitedUntil ?? null,
          ordinaryUsageAllowed: account.ordinaryUsageAllowed ?? null,
          credits: JSON.stringify(account.credits ?? null),
          plan: account.plan ?? null,
          email: account.email ?? null,
          workspace: account.workspace ?? null,
          lastError: account.lastError ?? null,
        };
        const prevLimits = account.limits;
        const prevLimitedUntil = account.limitedUntil;
        const prevOrdinary = account.ordinaryUsageAllowed;
        const prevCredits = account.credits;
        const prevPlan = account.plan;
        if (rates) {
          const snapshot = rates.rateLimitsByLimitId?.codex || rates.rateLimits;
          applyRateLimits(account, snapshot, { at: Date.now(), ordinaryUsageAllowed: rates.ordinaryUsageAllowed, credits: snapshot?.credits });
        }
        const email = info.email || account.email;
        const plan = info.planType || account.plan;
        const workspace = info.workspaceName || account.workspace;
        const afterLimits = limitsSignature(account.limits);
        const didChange =
          afterLimits !== before.limits ||
          (account.limitedUntil ?? null) !== before.limitedUntil ||
          (account.ordinaryUsageAllowed ?? null) !== before.ordinaryUsageAllowed ||
          JSON.stringify(account.credits ?? null) !== before.credits ||
          (plan ?? null) !== before.plan ||
          (email ?? null) !== before.email ||
          (workspace ?? null) !== before.workspace ||
          before.lastError !== null;
        if (didChange) {
          account.email = email;
          account.plan = plan;
          account.workspace = workspace;
          account.lastError = null;
          changed = true;
        } else {
          account.limits = prevLimits;
          account.limitedUntil = prevLimitedUntil;
          account.ordinaryUsageAllowed = prevOrdinary;
          account.credits = prevCredits;
          account.plan = prevPlan;
        }
      } catch {}
    }
    if (changed) save();
  })().finally(() => {
    pollingQuotas = null;
  });
  return pollingQuotas;
}

/** The models Codex offers to the account in use, with the effort levels each one takes. */
export async function refreshCatalog() {
  if (resolveCodex().missing) fail(409, 'Chưa cài Codex CLI (ChatGPT).');
  const account = activeAccount();
  const res = await readCodexAccount(envFor(account), { cwd: paths.providers, models: true });
  if (!res.account?.account) fail(409, 'Tài khoản ChatGPT đang dùng chưa đăng nhập.');
  const data = res.catalog?.data;
  if (!Array.isArray(data)) fail(502, clip(res.catalog?.error || 'Codex không trả danh sách model.', 300));
  const models = data
    .filter((m) => m && !m.hidden && m.id)
    .map((m) => ({
      id: String(m.id),
      label: String(m.displayName || m.id),
      efforts: (m.supportedReasoningEfforts || []).map((e) => e.reasoningEffort).filter(Boolean),
      defaultEffort: m.defaultReasoningEffort || null,
      vision: !Array.isArray(m.inputModalities) || m.inputModalities.includes('image'),
    }));
  state.catalog = { models, at: Date.now(), account: state.active };
  save();
  return state.catalog;
}
export const effortsOf = (model) => state.catalog?.models?.find((m) => m.id === model)?.efforts;

/** A `rate_limit_event` from Codex: the account's limit snapshot. */
export function recordRateLimit(info, accountId) {
  const account = accountById(accountId || state.active);
  if (!account || !info) return;
  const snapshot = info.rateLimits || info.rateLimitsByLimitId?.codex || info;
  const at = Date.now();
  account.signedIn = true;
  applyRateLimits(account, snapshot, { at, ordinaryUsageAllowed: info.ordinaryUsageAllowed, credits: snapshot?.credits });
  save();
}

export function recordFailure(accountId, kind, { text, resetAt } = {}) {
  const account = accountById(accountId || state.active);
  if (!account) return;
  if (kind === 'limit') {
    account.limitedUntil = resetAt || fullUntil(account.limits) || Date.now() + RUN_PAUSE;
    account.limitAt = Date.now();
  }
  if (kind === 'auth') account.signedIn = false;
  account.lastError = text && kind !== 'limit' ? clip(text, 300) : null;
  save();
}

export function recordSuccess(accountId, { startedAt = Date.now() } = {}) {
  const account = accountById(accountId || state.active);
  if (!account) return;
  account.signedIn = true;
  if (account.trial?.ok === false) account.trial = null;
  if (account.limitedUntil && (account.limitedUntil <= Date.now() || (account.limitAt || 0) <= startedAt)) account.limitedUntil = null;
  if (!account.limitedUntil) account.lastError = null;
  save();
}

// ------------------------------------------------------------------ availability

const freshLimits = (account) =>
  Object.fromEntries(Object.entries(account?.limits || {}).filter(([, limit]) => !(limit.resetsAt && limit.resetsAt <= Date.now())));

export function usedOf(account = activeAccount()) {
  const values = Object.values(freshLimits(account))
    .map((l) => l.percent)
    .filter((p) => typeof p === 'number');
  return values.length ? Math.max(...values) : null;
}

export function limitWindows(account = activeAccount()) {
  const kinds = [...new Set(['five_hour', 'seven_day', ...Object.keys(account?.limits || {})])];
  return kinds.map((kind) => {
    const l = account?.limits?.[kind];
    if (!l) return { kind, known: false };
    const expired = Boolean(l.resetsAt && l.resetsAt <= Date.now());
    return { kind, known: true, expired, percent: expired ? null : l.percent, status: expired ? 'allowed' : l.status, resetsAt: expired ? null : l.resetsAt, at: l.at };
  });
}

const limitedUntil = (account) => (account?.limitedUntil > Date.now() ? account.limitedUntil : null);

export function availability({ account: id } = {}) {
  if (!getSettings().providers?.chatgpt?.enabled) return { ok: false, off: true, reason: 'ChatGPT đang tắt trong cài đặt' };
  if (resolveCodex().missing) return { ok: false, off: true, reason: 'Chưa cài Codex CLI (ChatGPT)' };
  const account = id ? accountById(id) : activeAccount();
  if (!account) return { ok: false, reason: 'Tài khoản ChatGPT này đã bị gỡ khỏi Workboard' };
  if (id && id !== state.active) return { ok: false, reason: `Đang dùng tài khoản ChatGPT khác, không phải ${fullName(account)}`, account: account.id };
  if (account.signedIn === false) return { ok: false, reason: `${fullName(account)} chưa đăng nhập ChatGPT`, account: account.id };
  const until = limitedUntil(account);
  if (until) return { ok: false, reason: `ChatGPT đã chạm giới hạn, mở lại lúc ${fmtWhen(until)}`, until, account: account.id };
  return { ok: true, account: account.id };
}

// ------------------------------------------------------------------ choosing and adding accounts

export async function setActive(id) {
  const account = accountById(id) || fail(404, 'Không có tài khoản ChatGPT này.');
  await checkAccount(id);
  if (account.signedIn === false) fail(409, `${fullName(account)} chưa đăng nhập.`);
  if (accountById(id) !== account) fail(404, 'Không có tài khoản ChatGPT này.');
  // ChatGPT work runs on this account from now on. A run under way finishes on the account it began with.
  state.active = account.id;
  save();
  return publicChatGPT();
}

export function renameAccount(id, label) {
  const account = accountById(id) || fail(404, 'Không có tài khoản ChatGPT này.');
  account.label = clip(String(label || '').trim(), 40);
  save();
  return publicChatGPT();
}

/** Start Codex's device-code sign-in for an account. */
export async function startLogin({ account } = {}) {
  if (resolveCodex().missing) fail(409, 'Chưa cài Codex CLI (ChatGPT). Cài bằng: npm i -g @openai/codex');
  const known = account ? accountById(account) || fail(404, 'Không có tài khoản ChatGPT này.') : null;
  if (known && known.signedIn !== false) await checkAccount(known.id);
  if (known?.signedIn) fail(409, known.kind === MACHINE ? 'Máy này đã đăng nhập ChatGPT trong Codex. Đổi tài khoản của máy ở app Codex, hoặc thêm một tài khoản khác.' : `${fullName(known)} vẫn đang đăng nhập.`);
  const id = known?.id || [...logins.values()].find((e) => e.fresh)?.id || uid('cg');
  if (logins.has(id)) {
    const e = logins.get(id);
    return { id, url: e.url, userCode: e.userCode, expiresAt: e.expiresAt };
  }
  const entry = {
    id,
    fresh: !known,
    home: known ? homeFor(known) : path.join(DIR, id, 'home'),
    startedAt: Date.now(),
    timer: null,
    client: null,
    loginId: null,
    url: null,
    userCode: null,
    expiresAt: null,
  };
  prepareConfig(entry.home);
  const client = new CodexApp({ cwd: HOME, env: known?.kind === 'machine' ? {} : { CODEX_HOME: entry.home } });
  entry.client = client;
  logins.set(id, entry);
  entry.timer = setTimeout(() => cancelLogin(id), LOGIN_KEEP);
  entry.timer.unref?.();
  client.on('notification', (method, params) => {
    if (method !== 'account/login/completed' || !params) return;
    if (entry.loginId && params.loginId && params.loginId !== entry.loginId) return;
    if (params.success) finishLogin(entry).catch((error) => console.error('[workboard] ChatGPT sign-in:', error));
    else failLogin(entry, params.error || 'Đăng nhập ChatGPT không thành công.');
  });
  try {
    await client.start();
    const started = await client.request('account/login/start', { type: 'chatgptDeviceCode' });
    entry.loginId = started.loginId || null;
    entry.url = started.verificationUrl || started.authUrl || null;
    entry.userCode = started.userCode || null;
    entry.expiresAt = entry.startedAt + LOGIN_KEEP;
    if (!entry.url) throw new Error('Codex không đưa địa chỉ đăng nhập.');
    bus.emit('chatgpt-changed');
    return { id, url: entry.url, userCode: entry.userCode, expiresAt: entry.expiresAt };
  } catch (error) {
    cancelLogin(id);
    throw error;
  }
}

/** The address a pending ChatGPT sign-in is waiting at. */
export function loginAddress(id) {
  const entry = logins.get(id) || fail(404, 'Lần đăng nhập này đã đóng. Hãy bấm Thêm tài khoản lần nữa.');
  if (!entry.url) fail(404, 'Lần đăng nhập này chưa có địa chỉ.');
  return entry.url;
}

async function finishLogin(entry) {
  const id = entry.id;
  if (!logins.has(id) || entry.finishing) return false;
  entry.finishing = true;
  try {
    const [accountInfo, rates] = await Promise.all([
      entry.client.request('account/read', { refreshToken: false }),
      entry.client.request('account/rateLimits/read', null).catch(() => null),
    ]);
    const info = accountInfo?.account;
    if (!info) throw new Error('Chưa đăng nhập được ChatGPT.');
    const account = entry.fresh ? blankAccount(id, 'profile', { home: entry.home }) : accountById(id);
    account.email = info.email || account.email;
    account.plan = info.planType || account.plan;
    account.workspace = info.workspaceName || account.workspace;
    account.signedIn = true;
    account.trial = null;
    account.checkedAt = Date.now();
    account.lastError = null;
    if (rates) {
      const snapshot = rates.rateLimitsByLimitId?.codex || rates.rateLimits;
      applyRateLimits(account, snapshot, { at: account.checkedAt, ordinaryUsageAllowed: rates.ordinaryUsageAllowed, credits: snapshot?.credits });
    }
    clearTimeout(entry.timer);
    logins.delete(id);
    entry.client?.stop();
    if (entry.fresh) state.accounts.push(account);
    save();
    if (entry.fresh) tryAccount(id).catch(() => {});
    return true;
  } catch (error) {
    failLogin(entry, error.message);
    return false;
  } finally {
    entry.finishing = false;
  }
}

/** Check a pending ChatGPT sign-in by hand: the browser may have finished where the notification was missed. */
export async function completeLogin(id) {
  const entry = logins.get(id);
  if (!entry) {
    if (accountById(id)) return publicChatGPT();
    fail(404, 'Lần đăng nhập này đã đóng hoặc đã xong.');
  }
  if (!entry.client) fail(409, 'Lần đăng nhập này không còn chờ.');
  let info = null;
  for (let attempt = 0; attempt < 12 && !info?.account; attempt += 1) {
    if (!logins.has(id)) return publicChatGPT();
    info = await entry.client.request('account/read', { refreshToken: false }).catch((error) => {
      if (attempt === 11) fail(409, `Chưa đọc được đăng nhập: ${error.message}`);
      return null;
    });
    if (!info?.account) await sleep(150);
  }
  if (!info?.account) fail(409, 'Chưa đăng nhập ChatGPT. Hãy đăng nhập trong trang vừa mở rồi thử lại.');
  const done = await finishLogin(entry);
  if (!done) fail(409, 'Chưa xác nhận được đăng nhập ChatGPT. Hãy thử lại.');
  return publicChatGPT();
}

function failLogin(entry, message) {
  const id = entry.id;
  if (!logins.has(id)) return;
  clearTimeout(entry.timer);
  logins.delete(id);
  entry.client?.stop();
  if (entry.fresh) {
    try {
      removeAccountDir(path.dirname(entry.home));
    } catch {}
  }
  console.error(`[workboard] ChatGPT sign-in failed: ${message}`);
  bus.emit('chatgpt-changed');
}

export function cancelLogin(id) {
  const entry = logins.get(id);
  if (!entry) return publicChatGPT();
  logins.delete(id);
  clearTimeout(entry.timer);
  entry.client?.stop();
  if (entry.fresh) {
    try {
      removeAccountDir(path.dirname(entry.home));
    } catch {}
  }
  bus.emit('chatgpt-changed');
  return publicChatGPT();
}

function loginView(entry) {
  return {
    id: entry.id,
    startedAt: entry.startedAt,
    url: entry.url,
    userCode: entry.userCode,
    expiresAt: entry.expiresAt,
    open: `/api/chatgpt/logins/${entry.id}/open`,
  };
}

export async function removeAccount(id) {
  const account = accountById(id) || fail(404, 'Không có tài khoản ChatGPT này.');
  if (account.kind === MACHINE) fail(400, 'Tài khoản ChatGPT của máy dùng chung với app Codex, không gỡ ở đây.');
  if (list('runs').some((r) => r.account === id && ['starting', 'running'].includes(r.status))) fail(409, `Đang có việc chạy trên ${fullName(account)}. Đợi xong hoặc dừng việc đó rồi hãy gỡ.`);
  cancelLogin(id);
  if (trying.get(id)) trying.get(id).stop?.();
  const app = new CodexApp({ cwd: HOME, env: envFor(account) });
  try {
    await app.start();
    await app.request('account/logout', null).catch(() => {});
  } catch {} finally {
    app.stop();
  }
  state.accounts = state.accounts.filter((a) => a.id !== id);
  if (state.active === id) state.active = MACHINE;
  save();
  try {
    removeAccountDir(path.dirname(account.home));
  } catch (error) {
    throw new HttpError(500, `Đã đăng xuất nhưng chưa xoá được thư mục của tài khoản: ${error.message}`);
  }
  return publicChatGPT();
}

/** One short turn on an account, to see that work runs there. */
export async function tryAccount(id) {
  const account = accountById(id) || fail(404, 'Không có tài khoản ChatGPT này.');
  const model = getSettings().team?.tiers?.light?.chatgpt;
  if (!model || trying.has(id)) return publicChatGPT();
  trying.set(id, null);
  account.trial = null;
  save();
  const at = Date.now();
  const { CodexRun } = await import('./codexEngine.mjs');
  const proc = new CodexRun({
    provider: 'chatgpt',
    model,
    effort: getSettings().team?.tiers?.light?.chatgptEffort || undefined,
    efforts: effortsOf(model),
    cwd: paths.providers,
    prompt: 'Reply with the single word: ok',
    readOnly: true,
    schema: null,
    decide: () => 'deny',
    maxTokens: 200_000,
    account: id,
    env: envFor(runAs(id)),
    toolset: 'lean',
  });
  trying.set(id, proc);
  proc.on('ratelimit', (info) => recordRateLimit(info, id));
  await new Promise((resolve) => {
    proc.on('exit', (out) => {
      if (out.status === 'done') recordSuccess(id, { startedAt: at });
      else if (out.failKind === 'limit' || out.failKind === 'auth') recordFailure(id, out.failKind, { text: out.error });
      account.trial = { ok: out.status === 'done', note: out.status === 'done' ? '' : clip(out.error || 'ChatGPT không trả lời.', 300), model, ms: Date.now() - at, at };
      if (out.status === 'done') account.signedIn = true;
      resolve();
    });
    proc.start();
  });
  trying.delete(id);
  save();
  return publicChatGPT();
}

// ------------------------------------------------------------------ public view

function publicAccount(account) {
  const login = logins.get(account.id);
  const until = limitedUntil(account);
  const used = usedOf(account);
  const readings = Object.values(account.limits || {}).map((l) => l.at).filter(Boolean);
  return {
    id: account.id,
    kind: account.kind,
    label: account.label,
    email: account.email,
    name: nameOf(account),
    plan: account.plan,
    workspace: account.workspace,
    signedIn: account.signedIn,
    checkedAt: account.checkedAt,
    quotaAt: readings.length ? Math.max(...readings) : null,
    limits: freshLimits(account),
    windows: limitWindows(account),
    used: { chatgpt: used },
    usedPercent: used,
    limited: until ? { chatgpt: until } : {},
    limitedUntil: until,
    credits: account.credits || null,
    lastError: account.lastError,
    trial: account.trial || null,
    trying: trying.has(account.id),
    active: account.id === state.active,
    signingIn: login ? loginView(login) : null,
  };
}

export function publicChatGPT() {
  const active = activeAccount();
  const until = limitedUntil(active);
  const readings = Object.values(active?.limits || {}).map((l) => l.at).filter(Boolean);
  return {
    enabled: Boolean(getSettings().providers?.chatgpt?.enabled),
    active: state.active,
    accounts: state.accounts.map(publicAccount),
    pending: [...logins.values()].filter((e) => e.fresh).map(loginView),
    available: availability(),
    catalog: state.catalog,
    cli: codexInfo(),
    connected: active?.signedIn ?? null,
    email: active?.email || null,
    plan: active?.plan || null,
    workspace: active?.workspace || null,
    checkedAt: active?.checkedAt || null,
    quotaAt: readings.length ? Math.max(...readings) : null,
    limits: freshLimits(active),
    windows: limitWindows(active),
    usedPercent: usedOf(active),
    limitedUntil: until,
    lastError: active?.lastError || null,
  };
}

export function stopChatGPT() {
  for (const id of [...logins.keys()]) cancelLogin(id);
  for (const proc of trying.values()) proc?.stop?.();
  trying.clear();
}
