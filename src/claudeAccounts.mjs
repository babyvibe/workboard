// The Claude accounts Workboard runs the Claude Code CLI with.
//
// The first is the machine's own sign-in, the one Claude Code shares with the Claude app.
// Every further account has a config folder of its own under ~/.workboard/claude, passed to
// the CLI as CLAUDE_CONFIG_DIR, so adding one never signs the machine or the app out. The
// user's settings, skills, plugins and MCP servers are copied or linked into it; its sign-in
// and conversations stay its own.
//
// One account is in use at a time, and the user chooses it. With providers.claude.autoSwitch
// on, Workboard also moves on by itself: once the account in use is full, or its sign-in is
// gone, work goes to another account that has room (see makeWay). When there is none, or the
// switch is off, the routing policy decides whether another provider takes over or the work
// waits for a limit to open or for the user to choose another account.
// Whichever account runs, it is Claude Code itself, unmodified, that signs in and does the
// work; its tokens are never read or used by anything else.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeAccountDir } from './agy.mjs';
import { killTree, resolveCli, runCli, spawnCli } from './cli.mjs';
import { HOME, paths } from './paths.mjs';
import { getSettings } from './settings.mjs';
import { bus, list } from './store.mjs';
import { HttpError, clip, fail, fmtWhen, keptJson, readJson, sleep, uid, writeJsonAtomic } from './util.mjs';

export const MACHINE = 'machine';
const FILE = path.join(HOME, 'claude.json');
const DIR = path.join(HOME, 'claude');
const RUN_PAUSE = 30 * 60_000;
const HAS_ROOM = 97;
const URL_FRESH = 5 * 60_000;
const LOGIN_KEEP = 12 * 60 * 60_000;
const SHARED_FILES = ['settings.json', 'CLAUDE.md', 'AGENTS.md'];
const SHARED_DIRS = ['agents', 'commands', 'hooks', 'output-styles', 'plugins', 'skills', 'local-mods', 'dev-mods'];

const blankAccount = (id, kind, extra = {}) => ({
  id,
  kind,
  label: '',
  email: null,
  plan: null,
  method: null,
  addedAt: Date.now(),
  signedIn: null,
  checkedAt: null,
  limits: {},
  limitedUntil: null,
  limitAt: 0,
  lastError: null,
  ...extra,
});

const saved = readJson(FILE, null);
const state = {
  active: saved?.active || MACHINE,
  // How the account in use came to be: { at, to, text } when Workboard moved to it by itself, null when the user chose it.
  switched: saved?.switched || null,
  accounts: Array.isArray(saved?.accounts) && saved.accounts.length ? saved.accounts.map((a) => ({ ...blankAccount(a.id, a.kind), ...a, limits: a.limits || {} })) : [],
};
if (!state.accounts.some((a) => a.id === MACHINE)) state.accounts.unshift(blankAccount(MACHINE, 'machine'));
if (!state.accounts.some((a) => a.id === state.active)) state.active = MACHINE;

// An install from before Claude had several accounts kept its one sign-in and readings in
// providers/state.json. They become the first account, so nothing measured before is lost.
if (!saved) {
  const old = readJson(paths.providerState, {})?.claude;
  if (old) {
    Object.assign(state.accounts[0], {
      signedIn: old.connected ?? null,
      method: old.method || null,
      plan: old.plan || null,
      email: old.email || null,
      checkedAt: old.checkedAt || null,
      limits: old.limits || {},
      limitedUntil: old.limitedUntil || null,
      lastError: old.lastError || null,
    });
  }
}

const file = keptJson(FILE, () => ({ active: state.active, switched: state.switched, accounts: state.accounts }));
/** Sign-ins being added: id -> { id, fresh, home, startedAt, timer, turn } (`turn`: the Claude CLI waiting for a code now). */
const logins = new Map();
/** The trial run under way on an account: id -> its RunProcess. */
const trying = new Map();
/** Accounts whose sign-in was not answered when work wanted to move there: id -> when. */
const passed = new Map();
const PASS = 2 * 60_000;
/** When each added account's folder was last brought up to date with the machine's. */
const prepared = new Map();

function save() {
  file.changed();
  file.save();
  bus.emit('claude-changed');
}

export const accountById = (id) => state.accounts.find((a) => a.id === id) || null;
export const activeAccount = () => accountById(state.active) || accountById(MACHINE);
const machineDir = () => paths.claudeConfig;
/** Where one account keeps its Claude Code config, or its sign-in and conversations. */
export const configDirFor = (account) => (account?.kind === 'machine' ? machineDir() : account?.home || machineDir());
/** Where Claude Code keeps its own config file for an account. */
function accountJsonPath(account) {
  if (account?.kind === 'machine' || configDirFor(account) === machineDir()) {
    return process.env.CLAUDE_CONFIG_DIR ? path.join(machineDir(), '.claude.json') : path.join(os.homedir(), '.claude.json');
  }
  return path.join(configDirFor(account), '.claude.json');
}
/** What an account is called: the label the user gave it, else its place on the list. */
function nameOf(account) {
  if (account.label) return account.label;
  const at = state.accounts.length > 1 ? state.accounts.indexOf(account) : -1;
  return at >= 0 ? `Tài khoản ${at + 1}` : account.email || 'Tài khoản của máy';
}
const fullName = (account) => (account.email && account.email !== nameOf(account) ? `${nameOf(account)} (${account.email})` : nameOf(account));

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

/**
 * Bring an added account's config folder up to date: the user's settings and Claude Code setup
 * are copied or linked in, while the account's own sign-in, conversations and history stay its own.
 */
export function prepareConfig(home, real = machineDir()) {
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

  // The list of MCP servers and the user's preferences live in .claude.json. The sign-in
  // identity in it must not follow the new account, and the account's own state is kept.
  const from = accountJsonPath(accountById(MACHINE));
  const source = readJson(from, null);
  const to = path.join(home, '.claude.json');
  if (source) {
    const machine = { ...source };
    delete machine.oauthAccount;
    const own = readJson(to, null);
    if (!own) writeJsonAtomic(to, machine);
    else {
      const next = { ...own };
      if (source.mcpServers && typeof source.mcpServers === 'object') next.mcpServers = { ...(own.mcpServers || {}), ...source.mcpServers };
      if (source.enabledPlugins && typeof source.enabledPlugins === 'object') next.enabledPlugins = { ...(own.enabledPlugins || {}), ...source.enabledPlugins };
      if (JSON.stringify(next) !== JSON.stringify(own)) writeJsonAtomic(to, next);
    }
  }
}

/** What Claude Code needs to run as one account: its config folder, up to date with the machine's. */
export const runAs = (id) => {
  const account = accountById(id || state.active);
  if (!account || account.kind === 'machine') return { id: account?.id || MACHINE, kind: 'machine', configDir: machineDir() };
  if (Date.now() - (prepared.get(account.id) || 0) > 30_000) {
    prepared.set(account.id, Date.now());
    try {
      prepareConfig(account.home);
    } catch (error) {
      console.error(`[workboard] Could not bring the folder of Claude account ${account.id} up to date: ${error.message}`);
    }
  }
  return { id: account.id, kind: 'profile', home: account.home, configDir: account.home };
};
/**
 * The environment a Claude Code process runs with for one account. The machine's own account
 * changes nothing: it uses Claude Code's normal config folder, which the app shares. A further
 * account gets its own folder through CLAUDE_CONFIG_DIR.
 */
export const envFor = (account) => {
  const kind = account?.kind || accountById(account?.id)?.kind;
  return kind === 'profile' ? { CLAUDE_CONFIG_DIR: account?.configDir || account?.home || configDirFor(accountById(account?.id)) } : {};
};

// ------------------------------------------------------------------ reading an account

function accountJsonFor(dir) {
  if (dir === machineDir()) return process.env.CLAUDE_CONFIG_DIR ? path.join(dir, '.claude.json') : path.join(os.homedir(), '.claude.json');
  return path.join(dir, '.claude.json');
}

function authArgs(sub) {
  const settings = path.join(paths.providers, 'claude.lean.settings.json');
  return [...(fs.existsSync(settings) ? ['--settings', settings] : []), 'auth', sub];
}

/** Signed in or not, what plan and which address, read by the CLI itself. Costs no tokens. */
async function readStatus(dir, env = {}) {
  const res = await runCli(authArgs('status'), { env, timeoutMs: 25_000 });
  let info = null;
  try {
    info = JSON.parse(res.stdout.slice(res.stdout.indexOf('{')));
  } catch {}
  const meta = readJson(accountJsonFor(dir), {})?.oauthAccount || {};
  if (!info) return { known: false, signedIn: null, text: (res.stderr || res.stdout || 'Không gọi được Claude CLI.').trim().slice(0, 300) };
  const signedIn = info.loggedIn === true;
  return {
    known: true,
    signedIn,
    method: info.authMethod || null,
    plan: info.subscriptionType || meta.seatTier || meta.userRateLimitTier || null,
    email: info.email || meta.emailAddress || null,
    text: signedIn ? '' : 'Chưa đăng nhập, hoặc đăng nhập đã hết hiệu lực.',
  };
}

/** Signed in or not, which address and plan. Costs no tokens. */
export async function checkAccount(id, { quota = true } = {}) {
  const account = accountById(id) || fail(404, 'Không có tài khoản Claude này.');
  if (resolveCli().missing) {
    account.lastError = 'Chưa cài Claude Code.';
    save();
    return account;
  }
  const status = await readStatus(configDirFor(account), envFor(account));
  account.checkedAt = Date.now();
  if (status.known) {
    account.signedIn = status.signedIn;
    if (status.method) account.method = status.method;
    if (status.plan) account.plan = status.plan;
    if (status.email) account.email = status.email;
    account.lastError = status.signedIn ? null : status.text;
  } else {
    account.lastError = clip(`Chưa kiểm tra được đăng nhập: ${status.text}`, 300);
  }
  if (status.signedIn) passed.delete(id);
  save();
  return account;
}

let checking = null;
/** Every account, read by Claude Code itself. */
export function checkClaudeAccounts() {
  if (checking) return checking;
  checking = (async () => {
    for (const account of [...state.accounts]) {
      try {
        await checkAccount(account.id);
      } catch (error) {
        account.lastError = clip(error.message, 300);
      }
    }
    save();
  })().finally(() => {
    checking = null;
  });
  return checking;
}
export { checkClaudeAccounts as checkClaude };

// ------------------------------------------------------------------ what runs report

/** When a full window opens again, if one of the account's readings is full now. */
function fullUntil(account) {
  const full = Object.values(account?.limits || {}).filter((w) => typeof w.percent === 'number' && w.percent >= 100 && w.resetsAt > Date.now());
  return full.length ? Math.max(...full.map((w) => w.resetsAt)) : null;
}
function rejectedReset(account) {
  const rejected = Object.values(account?.limits || {}).filter((w) => w.status === 'rejected' && w.resetsAt > Date.now());
  return rejected.length ? Math.max(...rejected.map((w) => w.resetsAt)) : null;
}

/** A `rate_limit_event` from the CLI: the real fill of the limit windows of the account that ran. */
export function recordRateLimit(info, accountId) {
  if (!info) return;
  const account = accountById(accountId || state.active);
  if (!account) return;
  const at = Date.now();
  const put = (kind, w, overage = false) => {
    if (!kind || !w || typeof w !== 'object') return null;
    const prev = account.limits[kind];
    const prevFresh = prev && !(prev.resetsAt && prev.resetsAt <= at);
    const resetsAt = w.resetsAt ? Number(w.resetsAt) * 1000 : prevFresh ? prev.resetsAt : null;
    const status = w.status || 'allowed';
    const percent =
      typeof w.utilization === 'number'
        ? Math.round(w.utilization * 1000) / 10
        : status === 'rejected'
          ? 100
          : prevFresh && typeof prev.percent === 'number'
            ? prev.percent
            : null;
    account.limits[kind] = {
      status,
      percent,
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
    account.limitedUntil = resetsAt || Date.now() + RUN_PAUSE;
    account.limitAt = at;
  } else if (account.limitedUntil && account.limitedUntil <= at) account.limitedUntil = null;
  save();
}

export function recordFailure(accountId, kind, { text, resetAt } = {}) {
  const account = accountById(accountId || state.active);
  if (!account) return;
  if (kind === 'limit') {
    account.limitedUntil = resetAt || rejectedReset(account) || fullUntil(account) || Date.now() + RUN_PAUSE;
    account.limitAt = Date.now();
  }
  if (kind === 'auth') account.signedIn = false;
  // A limit is told by `limited`, with the time it opens; the message would outlive it.
  account.lastError = text && kind !== 'limit' ? clip(text, 300) : null;
  save();
}

/** @param startedAt when the run began: a run under way before the limit was hit says nothing about now. */
export function recordSuccess(accountId, { startedAt = Date.now() } = {}) {
  const account = accountById(accountId || state.active);
  if (!account) return;
  account.signedIn = true;
  // Work does run there, whatever the trial made when it was added said.
  if (account.trial?.ok === false) account.trial = null;
  if (account.limitedUntil && (account.limitedUntil <= Date.now() || (account.limitAt || 0) <= startedAt)) account.limitedUntil = null;
  if (!account.limitedUntil) account.lastError = null;
  save();
}

// ------------------------------------------------------------------ availability

const freshLimits = (account) =>
  Object.fromEntries(Object.entries(account?.limits || {}).filter(([, limit]) => !(limit.resetsAt && limit.resetsAt <= Date.now())));

/** How full the account is: its fullest window still in force, 0-100, or null when none was reported. */
export function usedOf(account = activeAccount()) {
  const values = Object.values(freshLimits(account))
    .map((l) => l.percent)
    .filter((p) => typeof p === 'number');
  return values.length ? Math.max(...values) : null;
}

/** The five hours and the week always, in that order, then any other window Claude Code has reported. */
export function limitWindows(account = activeAccount()) {
  const kinds = [...new Set(['five_hour', 'seven_day', ...Object.keys(account?.limits || {})])];
  return kinds.map((kind) => {
    const l = account?.limits?.[kind];
    if (!l) return { kind, known: false };
    const expired = Boolean(l.resetsAt && l.resetsAt <= Date.now());
    return { kind, known: true, expired, percent: expired ? null : l.percent, status: expired ? 'allowed' : l.status, resetsAt: expired ? null : l.resetsAt, at: l.at };
  });
}

/** When the account's limit ends, or null when it has none now. */
const limitedUntil = (account) => (account?.limitedUntil > Date.now() ? account.limitedUntil : null);
/** Whether an account can take work as it is known now. */
const open = (account) => account.signedIn !== false && !limitedUntil(account);

/** Whether Workboard may move Claude work to another account by itself: the user allows it, and there is another. */
export const switching = () => Boolean(getSettings().providers?.claude?.autoSwitch) && state.accounts.length > 1;

/** An account work may move to once it has room: signed in for certain, and no trial run failed on it. */
const fit = (account) =>
  account.id !== state.active &&
  account.signedIn === true &&
  account.trial?.ok !== false &&
  !trying.has(account.id) &&
  !logins.has(account.id) &&
  Date.now() - (passed.get(account.id) || 0) > PASS;

/** The account that would take over from the one in use: of those with room, the emptiest. */
function spareFor() {
  if (!switching()) return null;
  const used = (account) => usedOf(account) ?? 0;
  return state.accounts.filter((a) => fit(a) && open(a)).sort((a, b) => used(a) - used(b))[0] || null;
}

/** One account as the router reads it. `spare`: another account can take over, once makeWay has moved there. */
function accountState(account) {
  if (open(account)) return { ok: true };
  const signedOut = account.signedIn === false;
  const own = signedOut ? null : limitedUntil(account);
  const shut = {
    ok: false,
    reason: signedOut ? `${fullName(account)} chưa đăng nhập Claude` : `Claude đã chạm giới hạn, mở lại lúc ${fmtWhen(own)}`,
    ...(own ? { until: own } : {}),
  };
  if (spareFor()) return { ...shut, spare: true };
  // Moving on by itself, work goes on wherever a limit ends first.
  const full = switching() ? state.accounts.filter((a) => fit(a) && limitedUntil(a)) : [];
  if (!full.length) return shut;
  const until = Math.min(...full.map(limitedUntil), own || Infinity);
  if (signedOut) return { ok: false, reason: `${shut.reason}, ${full.length === 1 ? nameOf(full[0]) : `${full.length} tài khoản khác`} hết hạn mức tới ${fmtWhen(until)}`, until };
  const count = full.length + 1;
  return { ok: false, reason: `Claude đã hết hạn mức ở ${count === state.accounts.length ? 'cả ' : ''}${count} tài khoản, sớm nhất mở lại lúc ${fmtWhen(until)}`, until };
}

/**
 * Whether Claude can take a run now. `account`: a run that continues a conversation must stay
 * on the account that holds it.
 */
export function availability({ account: id } = {}) {
  if (!getSettings().providers?.claude?.enabled) return { ok: false, off: true, reason: 'Claude đang tắt trong cài đặt' };
  if (resolveCli().missing) return { ok: false, off: true, reason: 'Chưa cài Claude Code' };
  const account = id ? accountById(id) : activeAccount();
  if (!account) return { ok: false, reason: 'Tài khoản Claude này đã bị gỡ khỏi Workboard' };
  if (id && id !== state.active) return { ok: false, reason: `Đang dùng tài khoản Claude khác, không phải ${fullName(account)}`, account: account.id };
  const stateOf = accountState(account);
  if (stateOf.ok) return { ok: true, account: account.id };
  return { ...stateOf, account: account.id };
}

/**
 * How full Claude is, in %, for the router: as full as the account in use, or, when work moves on
 * by itself, as the emptiest one it can go to. Claude has room as long as one of them has.
 */
export function usedForRouting() {
  const account = activeAccount();
  const used = usedOf(account);
  const spare = spareFor();
  if (!spare) return used;
  const other = usedOf(spare) ?? 0;
  if (!open(account)) return other;
  return typeof used === 'number' ? Math.min(used, other) : used;
}

/** Moves to another account under way: work that asks meanwhile joins it. */
let move = null;
/**
 * Move Claude work to another account when the one in use cannot take work.
 * @returns the account in use once it can take the work, or null when no account can
 */
export function makeWay() {
  if (!move) move = moveOn().finally(() => { move = null; });
  return move;
}

async function moveOn() {
  // What is known of an account nobody works on may be days old. Each is read again before work
  // goes there, and what that shows, or what the user did meanwhile, counts from the start.
  const read = new Set();
  for (;;) {
    const from = activeAccount();
    if (open(from)) return from;
    const next = spareFor();
    if (!next) return null;
    if (read.has(next.id)) {
      const why = from.signedIn === false ? 'mất đăng nhập' : `hết hạn mức Claude tới ${fmtWhen(limitedUntil(from))}`;
      const text = `${nameOf(from)} ${why}, việc Claude chuyển sang ${nameOf(next)}`;
      take(next, { at: Date.now(), to: next.id, text });
      bus.emit('claude-switched', { text });
      return next;
    }
    read.add(next.id);
    const known = await checkAccount(next.id).catch(() => null);
    if (!known || (known.signedIn && known.lastError)) passed.set(next.id, Date.now());
  }
}

// ------------------------------------------------------------------ choosing and adding accounts

/** Claude work runs on this account from now on. A run under way finishes on the account it began with. */
function take(account, switched = null) {
  state.active = account.id;
  state.switched = switched;
  save();
}

/** The user chooses the account in use. Its sign-in is checked first, so they hear at once when it cannot take work. */
export async function setActive(id) {
  const account = accountById(id) || fail(404, 'Không có tài khoản Claude này.');
  await checkAccount(id);
  if (account.signedIn === false) fail(409, `${fullName(account)} chưa đăng nhập.`);
  if (accountById(id) !== account) fail(404, 'Không có tài khoản Claude này.');
  take(account);
  return publicClaude();
}

export function renameAccount(id, label) {
  const account = accountById(id) || fail(404, 'Không có tài khoản Claude này.');
  account.label = clip(String(label || '').trim(), 40);
  save();
  return publicClaude();
}

const AGAIN = 'Bấm lại "trang đăng nhập Claude" để lấy mã mới.';

/** Start Claude Code's sign-in. It prints an address and waits for the code the page shows. */
async function openTurn(entry) {
  const known = accountById(entry.id);
  const email = known?.email;
  const args = [...authArgs('login'), ...(email ? ['--email', email] : [])];
  const child = spawnCli(args, { cwd: HOME, env: envFor(known || { id: entry.id, kind: entry.fresh ? 'profile' : undefined, configDir: entry.home }) });
  const turn = { child, url: null, output: '', startedAt: Date.now(), exited: false };
  const before = entry.turn;
  entry.turn = turn;
  if (before && !before.exited) killTree(before.child);
  child.stdin.on('error', () => {});
  const take = (chunk) => {
    turn.output = (turn.output + chunk.toString('utf8')).slice(-4000);
    if (!turn.url) {
      const urls = turn.output.match(/https:\/\/[^\s"'<>]+/g) || [];
      const hit = urls.find((u) => /\/oauth\/authorize|\/login|\/signin/i.test(u)) || urls[0];
      if (hit) turn.url = hit.replace(/[.,;]+$/, '');
    }
  };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  turn.done = new Promise((resolve) => {
    const over = (code) => {
      turn.exited = true;
      resolve(code);
      if (logins.get(entry.id)?.turn === turn) bus.emit('claude-changed');
    };
    child.on('close', over);
    child.on('error', () => over(-1));
  });
  const expiry = setTimeout(() => {
    if (!turn.exited) killTree(child);
  }, LOGIN_KEEP);
  expiry.unref?.();
  for (let i = 0; i < 100 && !turn.url && !turn.exited; i += 1) await sleep(200);
  if (!turn.url) {
    if (!turn.exited) killTree(child);
    fail(502, clip(turn.output.trim() || 'Claude Code không đưa địa chỉ đăng nhập.', 300));
  }
  bus.emit('claude-changed');
  return turn.url;
}

/**
 * Begin a sign-in. By default it adds an account in a folder of its own. `account` signs an
 * account on the list in again, once its sign-in is gone; for the machine's own that is the
 * sign-in it shares with the Claude app, so it is never replaced while it works.
 */
export async function startLogin({ account } = {}) {
  const known = account ? accountById(account) || fail(404, 'Không có tài khoản Claude này.') : null;
  if (known && known.signedIn !== false) await checkAccount(known.id);
  if (known?.signedIn) {
    fail(409, known.kind === MACHINE ? 'Máy này đã đăng nhập Claude. Đổi tài khoản của máy ở app Claude, hoặc thêm một tài khoản khác.' : `${fullName(known)} vẫn đang đăng nhập.`);
  }
  // A new account that is still waiting for its code is the one meant: a second box would only confuse.
  const id = known?.id || [...logins.values()].find((e) => e.fresh)?.id || uid('ca');
  if (logins.has(id)) return { id, url: await loginAddress(id) };
  const entry = { id, fresh: !known, home: known ? configDirFor(known) : path.join(DIR, id, 'home'), startedAt: Date.now(), turn: null };
  prepareConfig(entry.home);
  logins.set(id, entry);
  entry.timer = setTimeout(() => cancelLogin(id), LOGIN_KEEP);
  entry.timer.unref?.();
  try {
    return { id, url: await loginAddress(id) };
  } catch (error) {
    cancelLogin(id);
    throw error;
  }
}

/** Claude's sign-in address for a sign-in on the board. Every click gets a fresh one. */
export function loginAddress(id) {
  const entry = logins.get(id) || fail(404, 'Lần đăng nhập này đã đóng. Hãy bấm Thêm tài khoản lần nữa.');
  if (entry.finishing) fail(409, 'Đang xác nhận mã vừa dán, đợi một chút.');
  const turn = entry.turn;
  if (!entry.opening && turn?.url && !turn.exited && Date.now() - turn.startedAt < URL_FRESH) return turn.url;
  entry.opening ||= openTurn(entry).finally(() => {
    entry.opening = null;
  });
  return entry.opening;
}

/**
 * Pass the code Claude showed after sign-in to the waiting CLI, then read who signed in. A code
 * that does not work leaves the sign-in open: the next click on the address starts it over.
 */
export async function finishLogin(id, code) {
  const entry = logins.get(id) || fail(404, 'Lần đăng nhập này đã đóng hoặc hết hạn. Hãy bấm Thêm tài khoản lần nữa.');
  const value = String(code || '').trim();
  if (!value || /\s/.test(value)) fail(400, 'Hãy dán mã xác thực (hoặc cả địa chỉ trang Claude chuyển tới).');
  if (entry.finishing) fail(409, 'Đang xác nhận mã vừa dán, đợi một chút.');
  const turn = entry.turn;
  if (!turn || turn.exited) fail(409, `Địa chỉ đăng nhập đã hết hạn: ${AGAIN}`);
  entry.finishing = true;
  let account;
  try {
    try {
      turn.child.stdin.write(`${value}\n`);
    } catch {
      fail(409, `Cửa sổ đăng nhập đã đóng: ${AGAIN}`);
    }
    let wait;
    const outcome = await Promise.race([turn.done, new Promise((resolve) => (wait = setTimeout(() => resolve('timeout'), 90_000)))]);
    clearTimeout(wait);
    if (outcome === 'timeout') {
      killTree(turn.child);
      fail(504, `Claude Code không xác nhận đăng nhập sau 90 giây. ${AGAIN}`);
    }
    const status = await readStatus(entry.home, envFor(accountById(id) || { id, kind: 'profile', configDir: entry.home }));
    if (!status.signedIn) fail(400, `Chưa đăng nhập được: ${clip(turn.output.split(/\r?\n/).filter(Boolean).pop() || status.text, 200)}. ${AGAIN}`);
    if (entry.fresh || accountById(id)?.kind !== MACHINE) {
      const twin = state.accounts.find((a) => a.id !== id && a.email && status.email && a.email.toLowerCase() === status.email.toLowerCase());
      if (twin) {
        await runCli(authArgs('logout'), { env: { CLAUDE_CONFIG_DIR: entry.home }, timeoutMs: 30_000 });
        fail(409, `${status.email} đã có trong danh sách. Bấm lại "trang đăng nhập Claude" rồi chọn tài khoản khác.`);
      }
    }
    account = entry.fresh ? blankAccount(id, 'profile', { home: entry.home }) : accountById(id);
    account.email = status.email || account.email;
    account.plan = status.plan || account.plan;
    account.method = status.method || account.method;
  } finally {
    entry.finishing = false;
  }
  clearTimeout(entry.timer);
  logins.delete(id);
  if (entry.fresh) state.accounts.push(account);
  account.signedIn = true;
  // A sign-in just made says nothing of the old trial; a fresh account is tried right below.
  account.trial = null;
  account.checkedAt = Date.now();
  account.lastError = null;
  save();
  if (entry.fresh) tryAccount(id).catch(() => {});
  return { account: publicAccount(account), warning: null };
}

function cleanupLogin(entry) {
  if (entry.fresh && entry.home) {
    try {
      removeAccountDir(path.dirname(entry.home));
    } catch {}
  }
}

export function cancelLogin(id) {
  const entry = logins.get(id);
  if (!entry) return publicClaude();
  logins.delete(id);
  clearTimeout(entry.timer);
  const turn = entry.turn;
  if (turn && !turn.exited) killTree(turn.child);
  Promise.resolve(turn?.done).then(() => cleanupLogin(entry));
  bus.emit('claude-changed');
  return publicClaude();
}

/** A sign-in under way as the board shows it. */
function loginView(entry) {
  const turn = entry.turn;
  const live = Boolean(turn?.url && !turn.exited && Date.now() - turn.startedAt < URL_FRESH);
  return { id: entry.id, startedAt: entry.startedAt, url: live ? turn.url : null, expiresAt: live ? turn.startedAt + URL_FRESH : null, open: `/api/claude/logins/${entry.id}/open` };
}

/** Sign an added account out and forget it. The machine's own stays. */
export async function removeAccount(id) {
  const account = accountById(id) || fail(404, 'Không có tài khoản Claude này.');
  if (account.kind === 'machine') fail(400, 'Tài khoản Claude của máy dùng chung với app Claude, không gỡ ở đây.');
  if (list('runs').some((r) => r.account === id && ['starting', 'running'].includes(r.status))) fail(409, `Đang có việc chạy trên ${fullName(account)}. Đợi xong hoặc dừng việc đó rồi hãy gỡ.`);
  cancelLogin(id);
  if (trying.get(id)) killTree(trying.get(id));
  await runCli(authArgs('logout'), { env: { CLAUDE_CONFIG_DIR: configDirFor(account) }, timeoutMs: 30_000 });
  state.accounts = state.accounts.filter((a) => a.id !== id);
  if (state.active === id) {
    state.active = MACHINE;
    state.switched = null;
  }
  save();
  try {
    removeAccountDir(path.dirname(account.home));
  } catch (error) {
    throw new HttpError(500, `Đã đăng xuất nhưng chưa xoá được thư mục của tài khoản: ${error.message}`);
  }
  return publicClaude();
}

/**
 * One short question on an account, to see that work runs there. Also takes the account's
 * first limit reading, so the board knows it before a mission needs it.
 */
export async function tryAccount(id) {
  const account = accountById(id) || fail(404, 'Không có tài khoản Claude này.');
  const model = getSettings().team?.tiers?.light?.claude;
  if (!model || trying.has(id)) return publicClaude();
  trying.set(id, null);
  account.trial = null;
  save();
  const at = Date.now();
  const { RunProcess } = await import('./engine.mjs');
  const proc = new RunProcess({
    provider: 'claude',
    model,
    effort: getSettings().team?.tiers?.light?.claudeEffort || undefined,
    cwd: paths.providers,
    prompt: 'Reply with the single word: ok',
    tools: '',
    toolset: 'lean',
    decide: () => 'deny',
    maxTokens: 200_000,
    account: id,
    env: envFor(runAs(id)),
  });
  trying.set(id, proc);
  let got = false;
  proc.on('ratelimit', (info) => {
    got = true;
    recordRateLimit(info, id);
  });
  await new Promise((resolve) => {
    proc.on('exit', (out) => {
      if (out.status === 'done') recordSuccess(id, { startedAt: at });
      else if (out.failKind === 'limit' || out.failKind === 'auth') recordFailure(id, out.failKind, { text: out.error });
      account.trial = { ok: out.status === 'done', note: out.status === 'done' ? '' : clip(out.error || 'Claude không trả lời.', 300), model, ms: Date.now() - at, at };
      if (out.status === 'done') account.signedIn = true;
      resolve();
    });
    proc.start();
  });
  trying.delete(id);
  save();
  return publicClaude();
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
    method: account.method,
    signedIn: account.signedIn,
    checkedAt: account.checkedAt,
    quotaAt: readings.length ? Math.max(...readings) : null,
    limits: freshLimits(account),
    windows: limitWindows(account),
    used: { claude: used },
    usedPercent: used,
    limited: until ? { claude: until } : {},
    limitedUntil: until,
    lastError: account.lastError,
    trial: account.trial || null,
    trying: trying.has(account.id),
    active: account.id === state.active,
    signingIn: login ? loginView(login) : null,
  };
}

export function publicClaude() {
  const active = activeAccount();
  const until = limitedUntil(active);
  const readings = Object.values(active?.limits || {}).map((l) => l.at).filter(Boolean);
  return {
    enabled: Boolean(getSettings().providers?.claude?.enabled),
    // The user's switch, and the last time Workboard used it: null once the user has chosen an account again.
    autoSwitch: Boolean(getSettings().providers?.claude?.autoSwitch),
    switched: state.switched,
    active: state.active,
    accounts: state.accounts.map(publicAccount),
    // A sign-in of a new account that is still waiting for its code.
    pending: [...logins.values()].filter((e) => e.fresh).map(loginView),
    available: availability(),
    // The account in use, as earlier versions showed it.
    connected: active?.signedIn ?? null,
    method: active?.method || null,
    plan: active?.plan || null,
    email: active?.email || null,
    checkedAt: active?.checkedAt || null,
    quotaAt: readings.length ? Math.max(...readings) : null,
    limits: freshLimits(active),
    windows: limitWindows(active),
    usedPercent: usedOf(active),
    limitedUntil: until,
    lastError: active?.lastError || null,
  };
}

/** Stop the sign-ins and trials in progress when the server stops. */
export function stopClaude() {
  for (const id of [...logins.keys()]) cancelLogin(id);
  for (const proc of trying.values()) proc?.stop?.();
  trying.clear();
}
