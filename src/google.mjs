// The Google accounts Workboard runs agy with.
//
// The first is the machine's own sign-in, the one agy shares with the Antigravity app.
// Every further account has a folder of its own under ~/.workboard/google (see agy.mjs),
// so adding one never signs the machine or the app out.
//
// One account is in use at a time, and only the user changes it. When it is full, or its sign-in is
// gone, Google work goes to the other providers by the routing policy, or waits when no other may
// take it: until a limit opens again, or the user picks another account.
// Whichever account runs, it is agy itself, unmodified, that signs in and does the work; its
// tokens are never read or used by anything else.
import fs from 'node:fs';
import path from 'node:path';
import { AUTH_PROMPT, parseLoginStatus, parseModels, parseResetTime, parseUsage, prepareHome, removeAccountDir, resetAgyCache, resolveAgy, runAgy, spawnAgy } from './agy.mjs';
import { killTree } from './cli.mjs';
import { HOME } from './paths.mjs';
import { googleGroup } from './router.mjs';
import { getSettings } from './settings.mjs';
import { bus, list } from './store.mjs';
import { HttpError, clip, fail, fmtWhen, keptJson, readJson, sleep, uid } from './util.mjs';

export const MACHINE = 'machine';
export const GROUP_LABEL = { gemini: 'Gemini', '3p': 'Claude và GPT' };
const FILE = path.join(HOME, 'google.json');
const DIR = path.join(HOME, 'google');

const blankAccount = (id, kind, extra = {}) => ({
  id,
  kind,
  label: '',
  email: null,
  addedAt: Date.now(),
  signedIn: null,
  checkedAt: null,
  quota: null,
  quotaAt: null,
  limited: {},
  lastError: null,
  ...extra,
});

const saved = readJson(FILE, {});
const state = {
  active: saved.active || MACHINE,
  accounts: Array.isArray(saved.accounts) && saved.accounts.length ? saved.accounts : [],
  catalog: saved.catalog || null,
};
if (!state.accounts.some((a) => a.id === MACHINE)) state.accounts.unshift(blankAccount(MACHINE, 'machine'));
if (!state.accounts.some((a) => a.id === state.active)) state.active = MACHINE;

const file = keptJson(FILE, () => ({ active: state.active, accounts: state.accounts, catalog: state.catalog }));
/** Sign-ins being added: id -> { id, fresh, home, startedAt, timer, turn } (`turn`: the agy that waits for a code now). */
const logins = new Map();
/** How long agy waits for the code before it gives up; it has no flag for it (agy 1.6.2). */
const AGY_WAIT = 5 * 60_000;
/** An address this young is handed out again: a second click must not end the sign-in in the first tab. */
const ADDRESS_FRESH = 60_000;
/** A sign-in nobody finishes stays open on the board this long: nothing runs for it once agy has given up on its address. */
const LOGIN_KEEP = 12 * 60 * 60_000;

function save() {
  file.changed();
  file.save();
  bus.emit('google-changed');
}

export const accountById = (id) => state.accounts.find((a) => a.id === id) || null;
export const activeAccount = () => accountById(state.active) || accountById(MACHINE);
/** When each account's folder was last brought up to date with this machine's settings. */
const prepared = new Map();
/** What agy needs to run as one account: its folder when it has one, up to date with the user's home. */
export const runAs = (id) => {
  const account = accountById(id || state.active);
  if (!account?.home) return { id: account?.id || MACHINE };
  if (Date.now() - (prepared.get(account.id) || 0) > 30_000) {
    prepared.set(account.id, Date.now());
    try {
      prepareHome(account.home);
    } catch (error) {
      console.error(`[workboard] Could not bring the folder of Google account ${account.id} up to date: ${error.message}`);
    }
  }
  return { id: account.id, home: account.home };
};
/**
 * What an account is called: the label the user gave it, else its place on the list. Two
 * addresses may differ by a single letter, so an address alone is easily taken for the other.
 */
function nameOf(account) {
  if (account.label) return account.label;
  const at = state.accounts.length > 1 ? state.accounts.indexOf(account) : -1;
  return at >= 0 ? `Tài khoản ${at + 1}` : account.email || 'Tài khoản của máy';
}
/** The same with its address, for a sentence. */
const fullName = (account) => (account.email && account.email !== nameOf(account) ? `${nameOf(account)} (${account.email})` : nameOf(account));
/** How long a group rests after a run hit its limit, when nothing says when it opens again. */
const RUN_PAUSE = 15 * 60_000;
/** A reading below this opens a group a run found closed; closer to full, the next run would only hit it again. */
const HAS_ROOM = 97;

/** When a quota group opens again, if a window of it is full now: the latest such reset, else null. */
function fullUntil(groups, key) {
  const group = (groups || []).find((g) => g.key === key);
  const full = (group?.windows || []).filter((w) => typeof w.percent === 'number' && w.percent >= 100 && w.resetsAt > Date.now());
  return full.length ? Math.max(...full.map((w) => w.resetsAt)) : null;
}

// ------------------------------------------------------------------ reading an account

/** Signed in or not, which email, and how full its quota windows are. Costs no tokens. */
export async function checkAccount(id, { quota = true } = {}) {
  const account = accountById(id) || fail(404, 'Không có tài khoản Google này.');
  if (resolveAgy().missing) {
    account.lastError = 'Chưa cài Antigravity CLI (agy).';
    save();
    return account;
  }
  const res = await runAgy(['login', '--status'], { account: runAs(id), timeoutMs: 40_000 });
  const status = parseLoginStatus(res);
  account.checkedAt = Date.now();
  // An answer that says nothing either way leaves what is known as it is.
  if (status.known) account.signedIn = status.signedIn;
  if (status.email) account.email = status.email;
  account.lastError = status.signedIn ? null : status.known ? 'Chưa đăng nhập, hoặc đăng nhập đã hết hiệu lực.' : clip(`Chưa kiểm tra được đăng nhập: ${status.text || 'agy không trả lời.'}`, 300);
  if (status.signedIn && quota) await readQuota(account);
  save();
  return account;
}

async function readQuota(account) {
  const res = await runAgy(['usage', '--json'], { account: runAs(account.id), timeoutMs: 40_000 });
  const groups = res.auth ? null : parseUsage(res.stdout);
  if (res.auth) {
    account.signedIn = false;
    account.lastError = 'Đăng nhập Google đã hết hiệu lực.';
    return;
  }
  if (!groups) return;
  account.quota = groups;
  account.quotaAt = Date.now();
  // A window at 100% closes its group until it opens again. A reading with room left opens it,
  // but not right after a run was refused: the reading may lag behind, or the limit be one it
  // does not show, and the next run would only be refused again.
  const limited = { ...account.limited };
  const used = usedOf(account);
  for (const group of groups) {
    const until = fullUntil(groups, group.key);
    const refused = Date.now() - (account.limitAt?.[group.key] || 0) < RUN_PAUSE;
    if (until) limited[group.key] = until;
    else if (!refused && !(used[group.key] >= HAS_ROOM)) delete limited[group.key];
  }
  account.limited = limited;
}

/** The models agy offers to the account in use, as families with their effort levels. */
export async function refreshCatalog() {
  if (resolveAgy().missing) fail(409, 'Chưa cài Antigravity CLI (agy).');
  const res = await runAgy(['models'], { account: runAs(state.active), timeoutMs: 60_000 });
  if (res.auth) fail(409, 'Tài khoản Google đang dùng chưa đăng nhập.');
  const models = parseModels(res.stdout);
  if (!models.length) fail(502, clip((res.stderr || res.stdout || 'agy không trả danh sách model.').trim(), 300));
  state.catalog = { models, at: Date.now(), account: state.active };
  save();
  return state.catalog;
}

/** The effort levels agy knows for a family, or undefined when the catalog has not seen it. */
export const effortsOf = (model) => state.catalog?.models?.find((m) => m.id === model)?.efforts;

/** Rules for a run that may only answer: no command, no file written, no web, no MCP. */
export const ANSWER_ONLY = { permissions: { deny: ['command(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'] } };

/** Ask one model for one word on an account (the one in use): whether it runs. */
export async function checkGoogleModel(model, { account = state.active, started } = {}) {
  const dir = path.join(DIR, 'probe');
  fs.mkdirSync(dir, { recursive: true });
  const res = await runAgy(
    ['-p', 'Reply with exactly: OK', '--output-format', 'json', '--no-server', '--disable-slash-commands', '--model', model, '--dangerously-skip-permissions', '--settings', JSON.stringify(ANSWER_ONLY)],
    { cwd: dir, account: runAs(account), timeoutMs: 120_000, started },
  );
  if (res.auth) return { ok: false, runsAs: null, note: 'Tài khoản Google này chưa đăng nhập.' };
  let data = null;
  try {
    data = JSON.parse(res.stdout.slice(res.stdout.indexOf('{')));
  } catch {}
  const ok = String(data?.status || '').toUpperCase() === 'SUCCESS';
  const error = data?.error?.message || data?.error;
  return {
    ok,
    runsAs: ok ? model : null,
    note: ok ? '' : clip(String((typeof error === 'string' && error) || res.stderr || res.stdout || 'agy không trả lời.').trim(), 300),
    cli: resolveAgy().version || null,
  };
}

/** The trial run under way on an account: id -> its agy process. */
const trying = new Map();
/**
 * One word on an account, with the model that does light work: whether work runs there at all.
 * Done once when an account is added, so a plan that is not active yet, or an account agy does
 * not serve, shows on the board now and not in the middle of a mission.
 */
export async function tryAccount(id) {
  const account = accountById(id) || fail(404, 'Không có tài khoản Google này.');
  const model = getSettings().team?.tiers?.light?.google;
  if (!model || trying.has(id)) return publicGoogle();
  trying.set(id, null);
  account.trial = null;
  save();
  const at = Date.now();
  const res = await checkGoogleModel(model, { account: id, started: (child) => trying.set(id, child) });
  trying.delete(id);
  account.trial = { ok: res.ok, note: res.note, model, ms: Date.now() - at, at };
  if (res.ok) account.signedIn = true;
  save();
  readSoon(id, 2_000);
  return publicGoogle();
}

let checking = null;
/** Every account, then the model list when it is missing or a day old. */
export function checkGoogle() {
  if (checking) return checking;
  checking = (async () => {
    resetAgyCache();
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

let pollingQuotas = null;
/** Refresh quota readings only for signed-in Google accounts (zero tokens). */
export function refreshQuotas() {
  if (pollingQuotas) return pollingQuotas;
  if (!getSettings().providers?.google?.enabled || resolveAgy().missing) return Promise.resolve();
  const signedIn = state.accounts.filter((a) => a.signedIn === true);
  if (!signedIn.length) return Promise.resolve();
  pollingQuotas = (async () => {
    let changed = false;
    for (const account of [...signedIn]) {
      try {
        const before = account.quotaAt;
        await readQuota(account);
        if (account.quotaAt !== before || account.signedIn === false) changed = true;
      } catch {}
    }
    if (changed) save();
  })().finally(() => {
    pollingQuotas = null;
  });
  return pollingQuotas;
}

// After a run: a fresh quota reading, at most once a minute per account.
const soon = new Map();
function readSoon(id, delay = 15_000) {
  if (soon.has(id)) return;
  soon.set(
    id,
    setTimeout(async () => {
      soon.delete(id);
      const account = accountById(id);
      if (!account?.signedIn || resolveAgy().missing) return;
      try {
        await readQuota(account);
        save();
      } catch {}
    }, delay),
  );
  soon.get(id).unref?.();
}

// ------------------------------------------------------------------ what runs report

export function recordGoogleFailure(id, kind, { text, model } = {}) {
  const account = accountById(id || state.active);
  if (!account) return;
  if (kind === 'limit') {
    // Until the time the message names, else until the full window of the last reading opens,
    // else a short rest, which the reading taken right after may lengthen.
    const group = googleGroup(model);
    const until = parseResetTime(text) || fullUntil(account.quota, group) || Date.now() + RUN_PAUSE;
    account.limited = { ...account.limited, [group]: until };
    account.limitAt = { ...account.limitAt, [group]: Date.now() };
    // The user may want to carry on with another account: what each has left is read now as well.
    for (const other of state.accounts) if (other !== account && other.signedIn) readSoon(other.id, 2_500);
  }
  if (kind === 'auth') account.signedIn = false;
  // A limit is told by `limited`, with the time it opens; the message would outlive it.
  account.lastError = text && kind !== 'limit' ? clip(text, 300) : null;
  save();
  readSoon(account.id, 2_000);
}

/** @param startedAt when the run began: one that was under way before the limit was hit says nothing about now. */
export function recordGoogleSuccess(id, { model, startedAt = Date.now() } = {}) {
  const account = accountById(id || state.active);
  if (!account) return;
  account.signedIn = true;
  // Work does run there, whatever the trial made when it was added said.
  if (account.trial?.ok === false) account.trial = null;
  const limited = { ...account.limited };
  const group = model && googleGroup(model);
  // A run on the group went through: it is open, whatever an older reading said.
  if (group && !((account.limitAt?.[group] || 0) > startedAt)) delete limited[group];
  for (const [key, until] of Object.entries(limited)) if (until <= Date.now()) delete limited[key];
  if (!Object.keys(limited).length) account.lastError = null;
  account.limited = limited;
  save();
  readSoon(account.id);
}

// ------------------------------------------------------------------ availability

/** How full each quota group of an account is: its fullest window still in force, 0-100. */
export function usedOf(account = activeAccount()) {
  const out = {};
  for (const group of account?.quota || []) {
    const values = group.windows.filter((w) => typeof w.percent === 'number' && !(w.resetsAt && w.resetsAt <= Date.now())).map((w) => w.percent);
    out[group.key] = values.length ? Math.max(...values) : null;
  }
  return out;
}

/** When an account's limit on a quota group ends, or null when it has none now. */
const limitedUntil = (account, group) => (account.limited?.[group] > Date.now() ? account.limited[group] : null);
/** Whether an account can take work of a quota group as it is known now. */
const open = (account, group) => account.signedIn !== false && !limitedUntil(account, group);

/** One quota group of an account as the router reads it. */
function groupState(account, group) {
  if (open(account, group)) return { ok: true };
  if (account.signedIn === false) return { ok: false, reason: `${fullName(account)} chưa đăng nhập Google` };
  const until = limitedUntil(account, group);
  return { ok: false, reason: `Google (${GROUP_LABEL[group]}) đã hết hạn mức, mở lại lúc ${fmtWhen(until)}`, until };
}

/**
 * Whether Google can take a run now. `account`: a run that continues a conversation must stay
 * on the account that holds it. The answer carries one entry per quota group, because a seat
 * on a Gemini model can still run when the Claude and GPT group is spent, and the other way round.
 */
export function googleAvailability({ account: id } = {}) {
  if (!getSettings().providers?.google?.enabled) return { ok: false, off: true, reason: 'Google đang tắt trong cài đặt' };
  if (resolveAgy().missing) return { ok: false, off: true, reason: 'Chưa cài Antigravity CLI (agy)' };
  const account = id ? accountById(id) : activeAccount();
  if (!account) return { ok: false, reason: 'Tài khoản Google này đã bị gỡ khỏi Workboard' };
  if (id && id !== state.active) return { ok: false, reason: `Đang dùng tài khoản Google khác, không phải ${fullName(account)}` };
  const groups = Object.fromEntries(Object.keys(GROUP_LABEL).map((group) => [group, groupState(account, group)]));
  if (account.signedIn !== false) return { ok: true, account: account.id, groups };
  return { ok: false, reason: `${fullName(account)} chưa đăng nhập Google`, account: account.id, groups };
}

// ------------------------------------------------------------------ choosing and adding accounts

/** The user chooses the account in use. Its sign-in is checked first, so they hear at once when it cannot take work. */
export async function setActive(id) {
  const account = accountById(id) || fail(404, 'Không có tài khoản Google này.');
  if (!resolveAgy().missing) await checkAccount(id, { quota: false });
  if (account.signedIn === false) fail(409, `${fullName(account)} chưa đăng nhập.`);
  // Removed while its sign-in was being read.
  if (accountById(id) !== account) fail(404, 'Không có tài khoản Google này.');
  // Google work runs on this account from now on. A run under way finishes on the account it began with.
  state.active = account.id;
  save();
  // What this account's plan offers may differ from the last one's.
  if (account.signedIn && state.catalog?.account !== account.id) refreshCatalog().catch(() => {});
  readSoon(id, 0);
  return publicGoogle();
}

export function renameAccount(id, label) {
  const account = accountById(id) || fail(404, 'Không có tài khoản Google này.');
  account.label = clip(String(label || '').trim(), 40);
  save();
  return publicGoogle();
}

/**
 * Begin a sign-in. agy prints Google's sign-in address and waits for the code Google shows
 * after the user signs in; the board opens the address (loginAddress) and passes the code
 * back (finishLogin). By default it adds an account in a folder of its own. `account` signs an
 * account on the list in again, once its sign-in is gone; for the machine's own that is the
 * sign-in it shares with the Antigravity app, so it is never replaced while it works.
 */
export async function startLogin({ account } = {}) {
  if (resolveAgy().missing) fail(409, 'Chưa cài Antigravity CLI (agy). Cài bằng: winget install Google.AntigravityCLI');
  const known = account ? accountById(account) || fail(404, 'Không có tài khoản Google này.') : null;
  if (known && known.signedIn !== false) await checkAccount(known.id, { quota: false });
  if (known?.signedIn) fail(409, known.id === MACHINE ? 'Máy này đã đăng nhập Google. Đổi tài khoản của máy ở app Antigravity, hoặc thêm một tài khoản khác.' : `${fullName(known)} vẫn đang đăng nhập.`);
  // A new account that is still waiting for its code is the one meant: a second box would only confuse.
  const id = known?.id || [...logins.values()].find((e) => e.fresh)?.id || uid('ga');
  if (logins.has(id)) return { id, url: await loginAddress(id) };
  const entry = { id, fresh: !known, home: known ? known.home || null : path.join(DIR, id, 'home'), startedAt: Date.now(), turn: null };
  if (entry.home) prepareHome(entry.home);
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

/** Start agy's sign-in and wait for the address it prints. */
async function openTurn(entry) {
  const child = spawnAgy(['login', '--no-browser'], { cwd: entry.home || HOME, account: entry.home ? { id: entry.id, home: entry.home } : null });
  const turn = { child, url: null, output: '', startedAt: Date.now(), exited: false };
  const before = entry.turn;
  entry.turn = turn;
  if (before && !before.exited) killTree(before.child);
  child.stdin.on('error', () => {});
  const take = (chunk) => {
    turn.output = (turn.output + chunk.toString('utf8')).slice(-4000);
    turn.url ||= /https:\/\/accounts\.google\.com\/\S+/.exec(turn.output)?.[0] || null;
  };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  turn.done = new Promise((resolve) => {
    const over = (code) => {
      turn.exited = true;
      resolve(code);
      // agy gave up on this address: the board says so.
      if (logins.get(entry.id)?.turn === turn) bus.emit('google-changed');
    };
    child.on('close', over);
    child.on('error', () => over(-1));
  });
  for (let i = 0; i < 100 && !turn.url && !turn.exited; i += 1) await sleep(200);
  if (!turn.url) {
    if (!turn.exited) killTree(child);
    fail(502, clip(turn.output.trim() || 'agy không đưa địa chỉ đăng nhập.', 300));
  }
  bus.emit('google-changed');
  return turn.url;
}

/**
 * Google's sign-in address for a sign-in on the board. agy gives an address five minutes, which
 * a password and a second factor can use up, so every click gets one of its own.
 */
export function loginAddress(id) {
  const entry = logins.get(id) || fail(404, 'Lần đăng nhập này đã đóng. Hãy bấm Thêm tài khoản lần nữa.');
  if (entry.finishing) fail(409, 'Đang xác nhận mã vừa dán, đợi một chút.');
  const turn = entry.turn;
  if (!entry.opening && turn?.url && !turn.exited && Date.now() - turn.startedAt < ADDRESS_FRESH) return turn.url;
  entry.opening ||= openTurn(entry).finally(() => {
    entry.opening = null;
  });
  return entry.opening;
}

const AGAIN = 'Bấm lại "trang đăng nhập Google" để lấy mã mới.';

/**
 * Pass the code Google showed after sign-in to the waiting agy, then read who signed in. A code
 * that does not work leaves the sign-in open: the next click on the address starts it over.
 */
export async function finishLogin(id, code) {
  const entry = logins.get(id) || fail(404, 'Lần đăng nhập này đã đóng hoặc hết hạn. Hãy bấm Thêm tài khoản lần nữa.');
  const value = String(code || '').trim();
  if (!value || /\s/.test(value)) fail(400, 'Hãy dán mã xác thực (hoặc cả địa chỉ trang Google chuyển tới).');
  if (entry.finishing) fail(409, 'Đang xác nhận mã vừa dán, đợi một chút.');
  const turn = entry.turn;
  if (!turn || turn.exited) fail(409, `Địa chỉ đăng nhập đã hết hạn: agy chỉ chờ 5 phút. ${AGAIN}`);
  entry.finishing = true;
  let account;
  try {
    turn.child.stdin.write(`${value}\n`);
    let wait;
    const outcome = await Promise.race([turn.done, new Promise((resolve) => (wait = setTimeout(() => resolve('timeout'), 90_000)))]);
    clearTimeout(wait);
    if (outcome === 'timeout') {
      killTree(turn.child);
      fail(504, `agy không xác nhận đăng nhập sau 90 giây. ${AGAIN}`);
    }
    const as = entry.home ? { id, home: entry.home } : null;
    const status = parseLoginStatus(await runAgy(['login', '--status'], { account: as, timeoutMs: 40_000 }));
    if (!status.signedIn) fail(400, `Chưa đăng nhập được: ${clip(turn.output.split(/\r?\n/).filter(Boolean).pop() || status.text, 200)}. ${AGAIN}`);
    if (entry.home) {
      const twin = state.accounts.find((a) => a.id !== id && a.email && status.email && a.email.toLowerCase() === status.email.toLowerCase());
      if (twin) {
        await runAgy(['logout'], { account: as, timeoutMs: 30_000 });
        fail(409, `${status.email} đã có trong danh sách. Bấm lại "trang đăng nhập Google" rồi chọn tài khoản khác, hoặc mở bảng này trong cửa sổ trình duyệt của tài khoản kia.`);
      }
    }
    account = entry.fresh ? blankAccount(id, 'profile', { home: entry.home }) : accountById(id);
    account.email = status.email;
  } finally {
    entry.finishing = false;
  }
  clearTimeout(entry.timer);
  logins.delete(id);
  if (entry.fresh) state.accounts.push(account);
  account.signedIn = true;
  account.checkedAt = Date.now();
  account.lastError = null;
  await readQuota(account).catch(() => {});
  // The machine's sign-in must not have moved. If agy wrote the new account into the shared
  // keyring after all, the machine (and the Antigravity app) now runs as it: say so.
  let warning = null;
  const own = accountById(MACHINE);
  if (entry.home && own?.email) {
    const machine = parseLoginStatus(await runAgy(['login', '--status'], { timeoutMs: 40_000 }));
    if (machine.email && machine.email.toLowerCase() !== own.email.toLowerCase()) {
      warning = `agy đã đổi cả tài khoản của máy sang ${machine.email}. Hãy đăng nhập lại ${own.email} trong app Antigravity.`;
      own.email = machine.email;
      own.lastError = warning;
    }
  }
  save();
  if (entry.fresh) tryAccount(id).catch(() => {});
  return { account: publicAccount(account), warning };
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
  if (!entry) return publicGoogle();
  logins.delete(id);
  clearTimeout(entry.timer);
  const turn = entry.turn;
  if (turn && !turn.exited) killTree(turn.child);
  // The folder goes once the process has let go of it.
  Promise.resolve(turn?.done).then(() => cleanupLogin(entry));
  bus.emit('google-changed');
  return publicGoogle();
}

/** A sign-in under way as the board shows it. `url` is null once agy has given up on it; `open` always works. */
function loginView(entry) {
  const turn = entry.turn;
  const live = Boolean(turn?.url && !turn.exited);
  return { id: entry.id, startedAt: entry.startedAt, url: live ? turn.url : null, expiresAt: live ? turn.startedAt + AGY_WAIT : null, open: `/api/google/logins/${entry.id}/open` };
}

/** Sign a further account out (its token file is deleted) and forget it. The machine's own stays. */
export async function removeAccount(id) {
  const account = accountById(id) || fail(404, 'Không có tài khoản Google này.');
  if (account.kind === 'machine') fail(400, 'Tài khoản của máy dùng chung với app Antigravity, không gỡ ở đây.');
  if (list('runs').some((r) => r.account === id && ['starting', 'running'].includes(r.status))) fail(409, `Đang có việc chạy trên ${fullName(account)}. Đợi xong hoặc dừng việc đó rồi hãy gỡ.`);
  cancelLogin(id);
  if (trying.get(id)) killTree(trying.get(id));
  await runAgy(['logout'], { account: runAs(id), timeoutMs: 30_000 });
  state.accounts = state.accounts.filter((a) => a.id !== id);
  if (state.active === id) state.active = MACHINE;
  save();
  try {
    removeAccountDir(path.join(DIR, id));
  } catch (error) {
    throw new HttpError(500, `Đã đăng xuất nhưng chưa xoá được thư mục của tài khoản: ${error.message}`);
  }
  return publicGoogle();
}

// ------------------------------------------------------------------ public view

function publicAccount(account) {
  const login = logins.get(account.id);
  return {
    id: account.id,
    kind: account.kind,
    label: account.label,
    email: account.email,
    name: nameOf(account),
    signedIn: account.signedIn,
    checkedAt: account.checkedAt,
    quota: account.quota,
    quotaAt: account.quotaAt,
    used: usedOf(account),
    limited: Object.fromEntries(Object.entries(account.limited || {}).filter(([, until]) => until > Date.now())),
    lastError: account.lastError,
    // The one-word run made when the account was added: null when there was none, or while it runs.
    trial: account.trial || null,
    trying: trying.has(account.id),
    active: account.id === state.active,
    signingIn: login ? loginView(login) : null,
  };
}

export function publicGoogle() {
  const agy = resolveAgy();
  return {
    enabled: Boolean(getSettings().providers?.google?.enabled),
    agy: { path: agy.display, version: agy.version, source: agy.source, missing: Boolean(agy.missing), explicit: agy.source === 'explicit' },
    active: state.active,
    accounts: state.accounts.map(publicAccount),
    // A sign-in of a new account that is still waiting for its code.
    pending: [...logins.values()].filter((e) => e.fresh).map(loginView),
    used: usedOf(),
    available: googleAvailability(),
    catalog: state.catalog,
  };
}

/** Stop the sign-ins in progress when the server stops. */
export function stopGoogle() {
  for (const id of [...logins.keys()]) cancelLogin(id);
  for (const timer of soon.values()) clearTimeout(timer);
  soon.clear();
}

export { AUTH_PROMPT };
