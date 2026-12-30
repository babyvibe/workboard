// One reading of the four providers for every screen: whether it is in the team, how much of its quota
// is used, and what keeps it from taking work. The server describes each of them in its own words.
import { GOOGLE_GROUP, LIMIT_KIND, PROVIDER, PROVIDERS, fmtClock, fmtMoney, fmtUntil, fmtWhen } from './format.js';
import { bi, t } from './i18n.js';
import { state } from './store.js';

/** From how much of a quota on the meter turns amber. */
const NEARLY = 80;

const WORDS = bi(
  {
    off: ['Off', 'idle'],
    missing: ['Not installed', 'idle'],
    out: ['Signed out', 'warn'],
    nokey: ['No API key', 'idle'],
    checking: ['Checking', 'idle'],
    full: ['Limit reached', 'bad'],
    broken: ['Unavailable', 'bad'],
    ready: ['Ready', 'ok'],
  },
  {
    off: ['Đang tắt', 'idle'],
    missing: ['Chưa cài', 'idle'],
    out: ['Chưa đăng nhập', 'warn'],
    nokey: ['Chưa có khoá', 'idle'],
    checking: ['Đang kiểm tra', 'idle'],
    full: ['Hết hạn mức', 'bad'],
    broken: ['Không dùng được', 'bad'],
    ready: ['Sẵn sàng', 'ok'],
  },
);

const HOUR = 3600_000;
const LENGTH = { five_hour: 5 * HOUR, seven_day: 168 * HOUR, seven_day_opus: 168 * HOUR, seven_day_sonnet: 168 * HOUR, seven_day_fable: 168 * HOUR };
const UNIT = bi(
  { five_hour: 'session', seven_day: 'weekly', seven_day_opus: 'Opus weekly', seven_day_sonnet: 'Sonnet weekly', seven_day_fable: 'Fable weekly', spend_limit: 'spend' },
  { five_hour: 'phiên', seven_day: 'tuần', seven_day_opus: 'tuần Opus', seven_day_sonnet: 'tuần Sonnet', seven_day_fable: 'tuần Fable', spend_limit: 'chi tiêu' },
);

/** One limit window as a meter shows it. A window that has started over since it was measured says so. */
function reading(w, name) {
  const over = Boolean(w.resetsAt && w.resetsAt <= Date.now()) || w.expired;
  const percent = !over && w.known !== false && typeof w.percent === 'number' ? Math.round(w.percent) : null;
  const full = percent !== null && (percent >= 100 || w.status === 'rejected');
  return {
    key: `${name || ''}${w.kind}`,
    kind: w.kind,
    label: `${name ? `${name} · ` : ''}${LIMIT_KIND[w.kind] || w.kind}`,
    unit: UNIT[w.kind] || w.kind,
    length: LENGTH[w.kind] || null,
    percent,
    tone: full ? 'bad' : percent >= NEARLY ? 'warn' : '',
    note: percent !== null ? (w.resetsAt ? t(`resets ${fmtWhen(w.resetsAt)} (${fmtUntil(w.resetsAt)})`, `làm mới ${fmtWhen(w.resetsAt)} (${fmtUntil(w.resetsAt)})`) : '') : over ? t('reset, not measured yet', 'đã sang lượt mới, chưa đo lại') : t('unmeasured', 'chưa đo'),
    resetsAt: over ? null : w.resetsAt || null,
  };
}

const BY_LENGTH = ['five_hour', 'seven_day'];
const shortFirst = (a, b) => ((BY_LENGTH.indexOf(a.kind) + 9) % 9) - ((BY_LENGTH.indexOf(b.kind) + 9) % 9);

/**
 * Where the use of a window is heading, on a straight line from its start until now. It warns only when that
 * matters: from 80%, or from 50% when the window would be full well before it starts over.
 */
export function heading(w, at = Date.now()) {
  if (!w.length || !w.resetsAt || !w.percent) return { warn: w.percent >= NEARLY, fullAt: null };
  const gone = 1 - (w.resetsAt - at) / w.length;
  const fullAt = gone > 0 ? at + ((100 - w.percent) / w.percent) * gone * w.length : null;
  const early = fullAt ? (w.resetsAt - fullAt) / w.length : 0;
  return { warn: w.percent >= NEARLY || (w.percent >= 50 && early >= 0.05), fullAt: early > 0 ? fullAt : null };
}

/** The limit windows of one account, shortest first; Google has them per group of models. */
export function windowsOf(id, account) {
  if (id === 'google') return (account?.quota || []).flatMap((g) => [...g.windows].sort(shortFirst).map((w) => ({ ...reading(w, GOOGLE_GROUP[g.key] || g.name), group: g.key })));
  return [...(account?.windows || [])].sort(shortFirst).map((w) => reading(w));
}

/** When the full quota of an account opens again, or null. */
export function fullUntil(id, account) {
  const until = id === 'google' ? account?.limited?.gemini : account?.limitedUntil;
  return until > Date.now() ? until : null;
}

/**
 * @returns {{ id, name, state, word, tone, account, accounts, windows, counted, used, until, value, known, error }}
 *   state   off, missing, out (signed out), nokey, checking, full, broken or ready
 *   used    the fullest window in %, or null
 *   value   what a narrow row shows at its end: 82%, $18.42, tới 14:05
 *   known   this provider was set up on this machine at some time: worth a row even when it is out
 */
export function provider(id) {
  const p = state.providers?.[id];
  if (!p) return null;
  const accounts = p.accounts || [];
  const account = accounts.find((a) => a.active) || accounts[0] || (id === 'claude' ? p : null);
  const signedIn = id === 'claude' && !accounts.length ? p.connected : id === 'deepseek' ? p.configured : account?.signedIn;
  // DeepSeek runs through Claude Code.
  const missing = ['claude', 'deepseek'].includes(id) ? state.providers.cli?.missing : id === 'google' ? p.agy?.missing : p.cli?.missing;
  const until = id === 'deepseek' ? null : fullUntil(id, account);
  const windows = id === 'deepseek' ? [] : windowsOf(id, account);
  // Google's other group (Claude and GPT) has a quota of its own and does not stop Gemini.
  const counted = windows.filter((w) => w.percent !== null && (id !== 'google' || w.group === 'gemini')).sort((a, b) => b.percent - a.percent);
  const used = counted[0]?.percent ?? null;

  let what = 'ready';
  if (!p.enabled) what = 'off';
  else if (missing) what = 'missing';
  else if (signedIn === false) what = id === 'deepseek' ? 'nokey' : 'out';
  else if (until) what = 'full';
  else if (id === 'deepseek' && (p.ok === false || p.available?.ok === false)) what = 'broken';
  else if (signedIn == null) what = 'checking';

  const balance = (p.balance || []).find((b) => b.currency === 'USD') || p.balance?.[0];
  const money = balance ? (balance.currency === 'USD' ? fmtMoney(balance.total) : `${balance.total} ${balance.currency}`) : '';
  const [word, tone] = WORDS[what];
  const ran = state.providers.usage?.[id]?.week?.runs > 0;
  return {
    id,
    name: PROVIDER[id],
    state: what,
    word,
    tone,
    enabled: p.enabled,
    account,
    accounts,
    several: accounts.length > 1,
    windows,
    /** The windows that count and were measured, the fullest first. */
    counted,
    used: what === 'full' ? 100 : used,
    until,
    money,
    moneyAt: p.balanceAt ? fmtClock(p.balanceAt) : '',
    value: what === 'full' ? t(`until ${fmtWhen(until)}`, `tới ${fmtWhen(until)}`) : what !== 'ready' ? word.toLowerCase() : id === 'deepseek' ? money || t('ready', 'sẵn sàng') : used === null ? t('unmeasured', 'chưa đo') : `${used}%`,
    known: !['off', 'missing', 'nokey'].includes(what) && (what !== 'out' || ran || Boolean(account?.email)),
    error: p.lastError || account?.lastError || '',
    week: state.providers.usage?.[id]?.week || null,
  };
}

export const providers = () => PROVIDERS.map(provider).filter(Boolean);

/** How much of the quota a model draws on is used, in % or null: Claude and GPT models have one of their own at Google. */
export function usedBy(p, model) {
  if (p.id !== 'google' || !/^(claude|gpt|o\d)/i.test(model || '')) return p.used;
  const own = p.windows.filter((w) => w.group === '3p' && w.percent !== null).map((w) => w.percent);
  return own.length ? Math.max(...own) : null;
}
export const meterTone = (p) => (p.state === 'full' || p.used >= 100 ? 'bad' : p.used >= NEARLY ? 'warn' : '');
