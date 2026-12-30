// Who does a task: which provider and model, and why. Pure, so the policy is
// testable and every decision can be shown on the board in plain words.
import { spokenModel } from './util.mjs';

export const TIER_LABEL = { heavy: 'khó', medium: 'vừa', light: 'nhẹ' };
export const PROVIDER_IDS = ['claude', 'google', 'chatgpt', 'deepseek'];
const LABEL = { claude: 'Claude', google: 'Google', chatgpt: 'ChatGPT', deepseek: 'DeepSeek' };
/** Modes that keep every run on one provider: they wait rather than switch. */
export const STRICT_MODES = PROVIDER_IDS;

/**
 * Which quota group of a Google subscription a model draws on. agy offers Gemini models and,
 * in a group of their own with separate limits, Claude and GPT models.
 */
export const googleGroup = (model) => (/^(claude|gpt|o\d)/i.test(String(model || '')) ? '3p' : 'gemini');

/** The order providers take work in: the user's order, then any provider it leaves out. */
export function routingOrder(settings) {
  const wanted = Array.isArray(settings?.routing?.order) ? settings.routing.order.filter((id) => PROVIDER_IDS.includes(id)) : [];
  return [...new Set([...wanted, ...PROVIDER_IDS])];
}

/**
 * `claude:claude-opus-5-6`, `google:gemini-4-neon`, `chatgpt:gpt-6.3-astra` or
 * `deepseek:deepseek-flash` pins work to
 * a model, and `claude:claude-opus-5-6@max` pins the effort level too. Anything else means
 * the router decides.
 */
export function parseAssign(assign) {
  const m = /^(claude|google|chatgpt|deepseek):([^@\s]+)(?:@(low|medium|high|xhigh|max))?$/.exec(String(assign || ''));
  return m ? { provider: m[1], model: m[2], ...(m[3] ? { effort: m[3] } : {}) } : null;
}

export function nextTier(tier) {
  return tier === 'light' ? 'medium' : tier === 'medium' ? 'heavy' : null;
}

/** A seat's effort level on one provider. `effort` alone is the form older settings used. */
export const seatEffort = (seat, provider) => seat?.[`${provider}Effort`] ?? seat?.effort ?? '';

/**
 * @param o.tier          'heavy' | 'medium' | 'light'
 * @param o.assign        'auto' or a pinned `provider:model[@effort]`
 * @param o.mode          'auto' | 'save' | 'claude' | 'google' | 'chatgpt' | 'deepseek'
 * @param o.settings      Workboard settings (team seats, routing order and thresholds)
 * @param o.availability  { claude: {ok, reason, until, off}, google: {..., groups: {gemini, 3p}}, chatgpt: {...}, deepseek: {...} }
 *                        A provider missing here, or marked off (switched off, not installed),
 *                        is not part of the team: automatic routing passes over it in silence.
 * @param o.claudeUsed    fullest Claude limit window in %, or null when unknown
 * @param o.chatgptUsed   fullest ChatGPT limit window in %, or null when unknown
 * @param o.googleUsed    fullest window per Google quota group in % ({ gemini, 3p }), or null
 * @param o.isLeader      true for the leader's runs: planning and checking
 * @returns { provider, model, effort, reasons, wait? } - `wait` means nobody can take it right now;
 *          `wait.nobody` that the team is empty: whichever provider is connected first will take it
 */
export function decideRoute({ tier = 'medium', assign = 'auto', mode = 'auto', settings, availability, claudeUsed = null, chatgptUsed = null, googleUsed = null, isLeader = false }) {
  const seat = isLeader ? settings.team.leader : settings.team.tiers[tier] || settings.team.tiers.medium;
  const effortOn = (provider) => seatEffort(seat, provider) || undefined;
  const modelOn = (provider) => seat?.[provider];
  const reasons = [];

  // Whether a provider can take a model now. Google answers per quota group.
  const stateOf = (provider, model = modelOn(provider)) => {
    const a = availability?.[provider];
    if (!a) return null;
    if (provider === 'google' && a.groups) return a.groups[googleGroup(model)] || a;
    return a;
  };
  const waitFor = (state) => ({ reason: state.reason, until: state.until, ...(state.spare ? { spare: true } : {}), ...(state.nobody ? { nobody: true } : {}) });
  const inTeam = (provider) => Boolean(modelOn(provider) && availability?.[provider] && !availability[provider].off);
  const meter = (provider) => {
    const value = provider === 'claude' ? claudeUsed : provider === 'chatgpt' ? chatgptUsed : provider === 'google' ? googleUsed?.[googleGroup(modelOn(provider))] : null;
    return typeof value === 'number' ? value : null;
  };
  const meterName = (provider) => (provider === 'google' && googleGroup(modelOn(provider)) === '3p' ? 'Google (Claude và GPT)' : LABEL[provider]);
  const done = (provider, extra = {}) => ({ provider, model: modelOn(provider), effort: effortOn(provider), reasons, ...extra });

  const pinned = parseAssign(assign);
  if (pinned) {
    const route = { provider: pinned.provider, model: pinned.model, effort: pinned.effort || effortOn(pinned.provider) };
    const name = settings.models?.[pinned.provider]?.find((m) => m.id === pinned.model)?.label || spokenModel(pinned.model);
    reasons.push(`${isLeader ? 'Trưởng nhóm được chọn riêng' : 'Bạn ghim'}: ${LABEL[pinned.provider]} ${name}${pinned.effort ? `, effort ${pinned.effort}` : ''}`);
    const state = stateOf(pinned.provider, pinned.model) || { ok: false, reason: `${LABEL[pinned.provider]} chưa được thiết lập` };
    if (!state.ok) return { ...route, reasons, wait: waitFor(state) };
    return { ...route, reasons };
  }

  const what = isLeader ? 'việc của trưởng nhóm' : `việc ${TIER_LABEL[tier] || tier}`;
  // Light work leaves a provider with a limit first, hard work last.
  const step = isLeader || tier === 'heavy' ? 20 : tier === 'medium' ? 10 : 0;
  const threshold = settings.routing.shiftFrom + step;
  const over = (provider) => {
    const used = meter(provider);
    return used !== null && threshold <= 100 && used >= threshold;
  };

  /**
   * Down the routing order: a provider with a limit meter (Claude, Google, ChatGPT) keeps the work until
   * its meter passes the threshold for this kind of work; one without (DeepSeek bills per token)
   * takes whatever reaches it. When every one has passed its threshold, the one with the most room left.
   */
  const walk = (candidates) => {
    if (!candidates.length) return null;
    for (const [index, provider] of candidates.entries()) {
      const used = meter(provider);
      if (over(provider)) continue;
      const before = candidates.slice(0, index);
      for (const [i, passed] of before.entries()) {
        reasons.push(`Hạn mức ${meterName(passed)} đã dùng ${meter(passed)}%, vượt ngưỡng ${threshold}% của ${what}: chuyển ${LABEL[candidates[i + 1]]}`);
      }
      if (used !== null) reasons.push(`Hạn mức ${meterName(provider)} đã dùng ${used}%, còn đủ cho ${what}`);
      else if (index === 0 && provider !== 'deepseek') reasons.push(`${LABEL[provider]} ưu tiên (chưa có số liệu hạn mức)`);
      return provider;
    }
    const roomiest = [...candidates].sort((a, b) => meter(a) - meter(b))[0];
    reasons.push(`Mọi nhà cung cấp đã qua ngưỡng ${threshold}% của ${what}: giao ${meterName(roomiest)}, còn nhiều hạn mức nhất (đã dùng ${meter(roomiest)}%)`);
    return roomiest;
  };

  const order = routingOrder(settings);
  let want;
  if (STRICT_MODES.includes(mode)) {
    want = mode;
    reasons.push(`Chế độ chỉ dùng ${LABEL[mode]}`);
  } else if (mode === 'save' && (isLeader || tier === 'heavy')) {
    want = 'claude';
    reasons.push(`Tiết kiệm Claude: ${what} vẫn giao Claude`);
  } else if (mode === 'save') {
    const others = order.filter((p) => p !== 'claude' && inTeam(p));
    want = walk(others) || 'claude';
    reasons.unshift(`Tiết kiệm Claude: ${what} giao ${want === 'claude' ? 'Claude (không còn nhà cung cấp khác)' : LABEL[want]}`);
  } else {
    want = walk(order.filter(inTeam)) || 'claude';
  }

  let state = stateOf(want) || { ok: false, reason: `${LABEL[want]} chưa được thiết lập` };
  if (!state.ok && !STRICT_MODES.includes(mode) && !order.some(inTeam)) state = { ok: false, reason: 'Chưa kết nối nhà cung cấp nào', nobody: true };
  if (!state.ok && !state.spare && !STRICT_MODES.includes(mode) && settings.routing.failover) {
    const alt = fallback(want);
    if (alt) {
      reasons.push(`${state.reason}: chuyển ${LABEL[alt]}`);
      want = alt;
      state = stateOf(alt);
    }
  }
  if (state.ok) return done(want);
  reasons.push(state.reason);
  return done(want, { wait: waitFor(state) });

  /** The provider that takes over from one that cannot: next in the order, one with room left first. */
  function fallback(from) {
    const at = order.indexOf(from);
    const ring = [...order.slice(at + 1), ...order.slice(0, at)].filter((p) => modelOn(p) && (stateOf(p)?.ok || stateOf(p)?.spare));
    return ring.find((p) => !over(p)) || ring[0] || null;
  }
}
