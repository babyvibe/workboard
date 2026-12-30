// The providers' quotas and accounts wherever they show: the block in the sidebar, the menus to choose
// an account from, and the notice on work that waits for a provider. Which account is in use changes when
// the user clicks one (or asks Claude to change it) and, where they switched that on, when it is full.
import { html } from '../dom.js';
import { PROVIDER, PROVIDERS, fmtAgo, fmtUntil, fmtWhen, short } from '../format.js';
import { isVi, lang, t } from '../i18n.js';
import { glyph, icon } from '../icons.js';
import { fullUntil, meterTone, provider, providers, windowsOf } from '../providers.js';
import { missionWait, otherAccounts, state, ui, waitsFor } from '../store.js';
import { button, command, menu, meter, notice, setRow, toggle } from './parts.js';

/** An account in a sentence: what it is called (Account 2), with its address. */
export const accountFull = (a) => (a.email && a.email !== a.name ? `${a.name} (${a.email})` : a.name);
/** The plan an account is on, as people write it: Max plan. */
export const planOf = (plan) => (plan ? t(`${plan[0].toUpperCase()}${plan.slice(1)} plan`, `Gói ${plan[0].toUpperCase()}${plan.slice(1)}`) : '');
/** Which account a sign-in button means: signing in happens on the settings screen. */
export const signIn = (a) => (a.kind === 'machine' ? { machine: 1 } : { account: a.id });
export const connectLink = (label, kind = 'btn ghost small') => html`<a class="${kind}" href="#/settings/connect">${label}</a>`;

/** In a narrow column a line breaks before its brackets, not within them. */
const together = (text) => String(text || '').replace(/\(.*\)/, (part) => part.replace(/ /g, '\u00a0'));
/** One limit window: its name and what is used of it, the meter, and when it starts over. */
export const quota = (w, { compact = false } = {}) => html`<div class="quota" data-key="q-${w.key}" title="${w.label}: ${w.percent === null ? w.note : t(`${w.percent}% used${w.note ? `, ${w.note}` : ''}`, `đã dùng ${w.percent}%${w.note ? `, ${w.note}` : ''}`)}">
  <span class="quota-top"><span class="clip">${w.label}</span><b class="${w.tone === 'bad' ? 'tone-bad' : ''}">${w.percent === null ? '–' : `${w.percent}%`}</b></span>
  ${meter(w.percent, w.tone, { thin: true, label: w.label })}
  <small>${compact && w.percent !== null && w.resetsAt ? t(`resets ${fmtWhen(w.resetsAt)}`, `làm mới ${fmtWhen(w.resetsAt)}`) : together(w.note)}</small>
</div>`;

// ---------------------------------------------------------------- choosing an account

/** One account as a row to click: who it is and how much of its quota is used. */
function accountOption(id, a) {
  const out = a.signedIn === false;
  const until = fullUntil(id, a);
  const counted = windowsOf(id, a).filter((w) => id !== 'google' || w.group === 'gemini');
  const known = counted.filter((w) => w.percent !== null);
  const working = ui.busy.has(`${id}-use:${a.id}`);
  const line = out
    ? html`<small class="tone-warn">${t('Signed out', 'Chưa đăng nhập')}</small>`
    : until
      ? html`<small class="tone-bad">${t(`At limit until ${fmtWhen(until)}`, `Hết hạn mức tới ${fmtWhen(until)}`)}</small>`
      : a.trial && !a.trial.ok
        ? html`<small class="tone-bad" title="${a.trial.note || ''}">${t(`Test failed: ${short(a.trial.note || '', 70)}`, `Chạy thử không được: ${short(a.trial.note || '', 70)}`)}</small>`
        : html`<small>${known.length ? known.map((w) => `${w.label.replace(/^Gemini · /, '')} ${w.percent}%`).join(' · ') : t('Quota unavailable', 'Chưa đọc được hạn mức')}</small>`;
  const used = known.length ? Math.max(...known.map((w) => w.percent)) : 0;
  const inside = html`<span class="radio ${a.active ? 'on' : ''}">${working ? icon('spinner') : ''}</span>
    <span class="text"><span>${a.name}${a.email && a.email !== a.name ? html` <small class="muted">${a.email}</small>` : ''}</span>${line}${out || !known.length ? '' : meter(until ? 100 : used, until || used >= 100 ? 'bad' : used >= 80 ? 'warn' : '', { thin: true, label: a.name })}</span>`;
  if (a.active && !out) return html`<div class="opt on still" data-key="ac-${a.id}">${inside}</div>`;
  const sign = signIn(a);
  return out
    ? html`<button type="button" class="opt" data-key="ac-${a.id}" data-action="${id}-add" data-account="${sign.account || ''}" data-machine="${sign.machine || ''}">${inside}</button>`
    : html`<button type="button" class="opt" data-key="ac-${a.id}" data-stay data-action="${id}-use" data-account="${a.id}" title="${t(`Run ${PROVIDER[id]} tasks on ${accountFull(a)}`, `Chạy việc ${PROVIDER[id]} trên ${accountFull(a)}`)}">${inside}</button>`;
}

/** With several accounts: whether work moves to another one by itself, and when that last happened. */
export function autoSwitch(id, { brief = false } = {}) {
  const { switched } = state.providers[id];
  if (!movable(id)) return '';
  return setRow(
    t('Auto-switch at limit', 'Tự chuyển khi hết hạn mức'),
    html`${brief ? t('Tasks move immediately to another account with room.', 'Việc sang ngay tài khoản còn chỗ.') : t('When the active account hits its limit or signs out, tasks switch to another available account. Tasks only wait or move to another provider when all accounts are full.', 'Tài khoản đang dùng hết hạn mức hoặc mất đăng nhập thì việc sang ngay tài khoản còn chỗ. Mọi tài khoản đều hết thì việc mới chờ hoặc sang bên khác.')}${switched ? html`<br />${t(`Last switched ${fmtWhen(switched.at)}: ${switched.text}.`, `Lần gần nhất ${fmtWhen(switched.at)}: ${switched.text}.`)}` : ''}`,
    toggle('set-auto-switch', movesByItself(id), { name: id, label: t(`Auto-switch ${PROVIDER[id]} account at limit`, `Tự chuyển tài khoản ${PROVIDER[id]} khi hết hạn mức`) }),
    { key: 'auto' },
  );
}
export const movable = (id) => 'autoSwitch' in state.providers[id] && state.providers[id].accounts.length > 1;
export const movesByItself = (id) => Boolean(state.settings.providers[id]?.autoSwitch);

/** What a provider's row opens: its limits and accounts, and what can be done here. */
export function providerPanel(id) {
  const p = provider(id);
  const choose = p.accounts.length > 0 && p.state !== 'missing';
  return html`<div class="pop-head">${glyph(id, 'l')}<strong>${p.name}</strong><small class="muted clip">${choose && p.several ? p.account?.name || '' : [planOf(p.account?.plan), p.account?.email].filter(Boolean).join(' · ')}</small></div>
    <div class="pop-body">
      ${p.state === 'full' ? html`<p class="tone-bad">${t(`At limit, resets ${fmtWhen(p.until)} (${fmtUntil(p.until)}).`, `Hết hạn mức, mở lại ${fmtWhen(p.until)} (${fmtUntil(p.until)}).`)}</p>` : ''}
      ${!['ready', 'full'].includes(p.state) ? html`<p class="${p.tone === 'bad' ? 'tone-bad' : 'muted'}">${p.error || p.word}</p>` : ''}
      ${p.windows.length ? html`<div class="quotas">${p.windows.map((w) => quota(w, { compact: true }))}</div>` : ''}
      ${id !== 'deepseek' && p.account?.quotaAt ? html`<p class="small muted">${t(`Updated ${fmtAgo(p.account.quotaAt)}`, `Cập nhật ${fmtAgo(p.account.quotaAt)}`)}${id === 'claude' ? ` · ${t('manual re-measure (CLI has no free usage endpoint)', 'đo thủ công (Claude CLI chưa có API usage miễn phí)')}` : ` · ${t('auto-refreshes every 2m', 'tự đo lại mỗi 2 phút')}`}</p>` : ''}
      ${id === 'deepseek' && p.money ? html`<p><strong>${p.money}</strong> <span class="muted">${t(`balance${p.moneyAt ? `, updated ${p.moneyAt}` : ''}`, `số dư${p.moneyAt ? `, cập nhật ${p.moneyAt}` : ''}`)}</span></p>` : ''}
    </div>
    ${choose && p.several ? html`<hr /><div class="pop-note">${t(`Click an account to run ${p.name} tasks on it. Queued tasks resume immediately.`, `Bấm một tài khoản để việc ${p.name} chạy trên nó. Việc đang chờ chạy tiếp ngay.`)}</div>${p.accounts.map((a) => accountOption(id, a))}${movable(id) ? html`<hr />${autoSwitch(id, { brief: true })}` : ''}` : ''}
    <hr />
    <div class="pop-acts">
      ${id === 'claude' ? button(t('Re-measure', 'Đo lại'), 'measure-claude', { kind: 'ghost small', iconName: 'retry', busyKey: 'measure-claude', disabled: ['off', 'missing', 'out'].includes(p.state), title: t('Send a short prompt to Claude to read current usage. Uses a few thousand tokens.', 'Hỏi Claude một câu rất ngắn để đọc mức đã dùng lúc này. Tốn vài nghìn token.') }) : ''}
      ${choose && id !== 'claude' ? button(t('Refresh', 'Đọc lại'), `${id}-refresh`, { kind: 'ghost small', iconName: 'retry', busyKey: `${id}-refresh`, title: t('Refresh sign-in and quota. Uses no tokens.', 'Đọc lại đăng nhập và hạn mức. Không tốn token.') }) : ''}
      ${choose ? button(t('Add account', 'Thêm tài khoản'), `${id}-add`, { kind: 'ghost small', iconName: 'plus', busyKey: `${id}-add`, disabled: p.state === 'off' }) : ''}
      ${connectLink(t('Manage', 'Quản lý'))}
    </div>`;
}

// ---------------------------------------------------------------- the block in the sidebar

const barOf = (p) => (['ready', 'full'].includes(p.state) && p.used !== null ? meter(p.used, meterTone(p), { thin: true, label: t(`${p.name} quota used`, `Hạn mức ${p.name} đã dùng`) }) : '');

/** The team's quotas at the foot of the sidebar: one row per provider, the unconnected ones together. */
export function limitsBlock() {
  const all = providers();
  const team = all.filter((p) => p.known);
  const rest = all.filter((p) => !p.known);
  const row = (p) =>
    menu(
      `limit-${p.id}`,
      html`${glyph(p.id)}<span class="limit-name">${p.name}</span><span class="limit-value${p.tone === 'bad' ? ' tone-bad' : p.tone === 'warn' ? ' tone-warn' : ''}">${p.value}</span>${barOf(p)}`,
      () => providerPanel(p.id),
      { kind: 'limit', klass: 'limit-pop', title: `${p.name}: ${p.state === 'ready' && p.used !== null ? t(`${p.used}% quota used`, `đã dùng ${p.used}% hạn mức`) : p.value}` },
    );
  return html`<div class="limits">
    ${team.length ? html`<div class="side-title"><span>${t('Quotas', 'Hạn mức')}</span></div>${team.map(row)}` : ''}
    ${rest.length
      ? html`<a class="limit more" href="#/settings/connect" title="${t(`Connect ${rest.map((p) => p.name).join(', ')}`, `Kết nối ${rest.map((p) => p.name).join(', ')}`)}">${icon('plus')}<span class="limit-name">${team.length ? t('Connect more', 'Kết nối thêm') : t('Connect team', 'Kết nối đội')}</span><span class="glyphs">${rest.map((p) => glyph(p.id))}</span></a>`
      : ''}
  </div>`;
}

// ---------------------------------------------------------------- work that waits for a provider

/**
 * How to sign Claude in: in Claude Code itself, on this machine. The engine that comes with the
 * Claude app is not a command of its own, so it is named by its path.
 */
export function claudeSignIn() {
  const { source, path } = state.providers.cli;
  const line = ['desktop', 'explicit'].includes(source) ? `${state.server?.platform === 'win32' ? '& ' : ''}"${path}" auth login` : 'claude auth login';
  return notice({
    tone: 'warn',
    flat: true,
    iconName: 'key',
    text: html`${t('Run this command in your terminal to sign into Claude Code, then click Refresh.', 'Chạy lệnh này trong terminal để đăng nhập Claude Code, xong bấm Đọc lại.')}${command(line)}`,
    actions: button(t('Refresh', 'Đọc lại'), 'claude-refresh', { iconName: 'retry', busyKey: 'claude-refresh', title: t('Check whether Claude Code is signed in. Uses no tokens.', 'Hỏi lại Claude Code xem đã đăng nhập chưa. Không tốn token.') }),
  });
}

const HELD = {
  plan: () => t('Planning is waiting', 'Kế hoạch chưa lập được'),
  final: () => t('Tasks are done, waiting for final leader review', 'Các việc đã xong, trưởng nhóm chưa soát được cả nhiệm vụ'),
  check: ({ count }) => t(`${count} ${count === 1 ? 'task' : 'tasks'} done, waiting for leader review`, `${count} việc đã xong, chờ trưởng nhóm soát`),
  tasks: ({ count, on }) => t(`${count} ${count === 1 ? 'task' : 'tasks'} waiting for ${waitsFor(on)}`, `${count} việc đang chờ ${waitsFor(on)}`),
};

/** On a mission whose work waits for a provider: why, until when, and what the user can do about it now. */
export function waitNotice(mission) {
  const wait = missionWait(mission);
  if (!wait) return '';
  const { on } = wait;
  const signedOut = on.provider === 'claude' && !state.providers.claude.accounts && state.providers.claude.connected === false;
  return html`${notice({
    tone: 'warn',
    iconName: 'clock',
    key: `wait-${mission.id}`,
    title: HELD[wait.what](wait),
    text: `${on.reason}. ${on.until ? t('Work will resume automatically then.', 'Tới lúc đó việc tự chạy tiếp.') : on.provider ? t(`Work will resume automatically when ${PROVIDER[on.provider]} is available again.`, `Việc tự chạy tiếp khi ${PROVIDER[on.provider]} nhận việc lại.`) : t('Connect at least one provider to start automatically.', 'Nối ít nhất một bên thì việc tự chạy.')}`,
    actions: !on.provider ? connectLink(t('Open connections', 'Mở phần kết nối'), 'btn') : state.providers[on.provider]?.accounts ? accountButtons(on) : '',
  })}${signedOut ? claudeSignIn() : ''}`;
}

function accountButtons(on) {
  const id = on.provider;
  const active = state.providers?.[id]?.accounts?.find((a) => a.active);
  const others = otherAccounts(on);
  const used = (a) => (id === 'google' ? a.used?.[on.group || 'gemini'] : a.usedPercent);
  return html`${active?.signedIn === false ? button(t('Sign in again', 'Đăng nhập lại'), `${id}-add`, { iconName: 'user', data: signIn(active), busyKey: `${id}-add` }) : ''}
    ${others.length
      ? others.slice(0, 3).map((a) =>
          button(`${t('Use', 'Dùng')} ${short(a.name, 24)}${typeof used(a) === 'number' ? ` · ${Math.round(used(a))}%` : ''}`, `${id}-use`, {
            iconName: 'user',
            data: { account: a.id },
            busyKey: `${id}-use:${a.id}`,
            title: t(`Run ${PROVIDER[id]} tasks on ${accountFull(a)}; queued tasks resume immediately`, `Chạy việc ${PROVIDER[id]} trên ${accountFull(a)}, việc đang chờ chạy tiếp ngay`),
          }),
        )
      : button(t(`Add ${PROVIDER[id]} account`, `Thêm tài khoản ${PROVIDER[id]}`), `${id}-add`, { iconName: 'plus', busyKey: `${id}-add` })}`;
}

const GIT_INSTALL = { win32: 'winget install --id Git.Git -e', darwin: 'xcode-select --install' };

/** Without git the team takes no work at all: what to install, and how to say that it is done. */
export function gitNotice() {
  const lack = state.providers?.gitLack;
  if (!lack) return '';
  const line = GIT_INSTALL[state.server?.platform];
  return notice({
    tone: 'warn',
    key: 'no-git',
    iconName: 'terminal',
    title: lack,
    text: html`${t('The team needs Git 2.26+ to work in isolated folders and let you undo changes.', 'Đội cần Git từ bản 2.26 để làm ở thư mục riêng và để bạn gỡ được thay đổi ra.')} ${line ? html`${t('Run this command in your terminal, then click Refresh.', 'Chạy lệnh này trong terminal, xong bấm Đọc lại.')}${command(line)}` : html`${t('Install from', 'Cài theo')} <a class="link" href="https://git-scm.com/downloads" target="_blank" rel="noopener noreferrer">git-scm.com</a>${t(', then click Refresh.', ', xong bấm Đọc lại.')}`}`,
    actions: button(t('Refresh', 'Đọc lại'), 'check-providers', { iconName: 'retry', busyKey: 'check-providers' }),
  });
}

/** When the team cannot take work right now: what is missing on this machine, or who is in what state, and what would help. */
export function teamNotice() {
  if (state.providers?.gitLack) return gitNotice();
  const { mode } = state.settings.routing;
  const team = providers().filter((p) => (PROVIDERS.includes(mode) ? p.id === mode : p.known));
  if (team.some((p) => ['ready', 'checking'].includes(p.state))) return '';
  const only = PROVIDERS.includes(mode) && providers().some((p) => p.id !== mode && p.state === 'ready');
  const words = team.map((p) => `${p.name} ${p.state === 'full' ? t(`at limit until ${fmtWhen(p.until)}`, `hết hạn mức tới ${fmtWhen(p.until)}`) : p.word.toLowerCase()}`).join(', ');
  return notice({
    tone: 'warn',
    key: 'team-notice',
    title: team.length ? t('No providers can take work right now', 'Chưa bên nào nhận việc được lúc này') : t('No providers connected', 'Chưa kết nối nhà cung cấp nào'),
    text: team.length
      ? t(`${words}. New tasks will queue and start automatically when a provider is available.`, `${words}. Việc giao bây giờ sẽ chờ rồi tự chạy khi có bên nhận.`)
      : t('Connect at least one of the four providers: Claude, Google, ChatGPT, or DeepSeek.', 'Kết nối ít nhất một trong bốn bên: Claude, Google, ChatGPT hoặc DeepSeek.'),
    actions: only ? button(t('Switch to auto routing', 'Chuyển sang giao tự động'), 'set-mode', { data: { mode: 'auto' }, iconName: 'route' }) : connectLink(t('Open connections', 'Mở phần kết nối'), 'btn'),
  });
}
