// The providers' quotas and accounts wherever they show: the block in the sidebar, the menus to choose
// an account from, and the notice on work that waits for a provider. Which account is in use changes
// only when the user clicks one (or asks Claude to change it).
import { html } from '../dom.js';
import { PROVIDER, PROVIDERS, fmtUntil, fmtWhen, short } from '../format.js';
import { glyph, icon } from '../icons.js';
import { fullUntil, meterTone, provider, providers, windowsOf } from '../providers.js';
import { missionWait, otherAccounts, state, ui, waitsFor } from '../store.js';
import { button, command, menu, meter, notice } from './parts.js';

/** An account in a sentence: what it is called (Tài khoản 2), with its address. */
export const accountFull = (a) => (a.email && a.email !== a.name ? `${a.name} (${a.email})` : a.name);
/** The plan an account is on, as people write it: Gói Max. */
export const planOf = (plan) => (plan ? `Gói ${plan[0].toUpperCase()}${plan.slice(1)}` : '');
/** Which account a sign-in button means: signing in happens on the settings screen. */
export const signIn = (a) => (a.kind === 'machine' ? { machine: 1 } : { account: a.id });
export const connectLink = (label, kind = 'btn ghost small') => html`<a class="${kind}" href="#/settings/connect">${label}</a>`;

/** In a narrow column a line breaks before its brackets, not within them. */
const together = (text) => String(text || '').replace(/\(.*\)/, (part) => part.replace(/ /g, '\u00a0'));
/** One limit window: its name and what is used of it, the meter, and when it starts over. */
export const quota = (w, { compact = false } = {}) => html`<div class="quota" data-key="q-${w.key}" title="${w.label}: ${w.percent === null ? w.note : `đã dùng ${w.percent}%${w.note ? `, ${w.note}` : ''}`}">
  <span class="quota-top"><span class="clip">${w.label}</span><b class="${w.tone === 'bad' ? 'tone-bad' : ''}">${w.percent === null ? '–' : `${w.percent}%`}</b></span>
  ${meter(w.percent, w.tone, { thin: true, label: w.label })}
  <small>${compact && w.percent !== null && w.resetsAt ? `làm mới ${fmtWhen(w.resetsAt)}` : together(w.note)}</small>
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
    ? html`<small class="tone-warn">Chưa đăng nhập</small>`
    : until
      ? html`<small class="tone-bad">Hết hạn mức tới ${fmtWhen(until)}</small>`
      : a.trial && !a.trial.ok
        ? html`<small class="tone-bad" title="${a.trial.note || ''}">Chạy thử không được: ${short(a.trial.note || '', 70)}</small>`
        : html`<small>${known.length ? known.map((w) => `${w.label.replace(/^Gemini · /, '')} ${w.percent}%`).join(' · ') : 'Chưa đọc được hạn mức'}</small>`;
  const used = known.length ? Math.max(...known.map((w) => w.percent)) : 0;
  const inside = html`<span class="radio ${a.active ? 'on' : ''}">${working ? icon('spinner') : ''}</span>
    <span class="text"><span>${a.name}${a.email && a.email !== a.name ? html` <small class="muted">${a.email}</small>` : ''}</span>${line}${out || !known.length ? '' : meter(until ? 100 : used, until || used >= 100 ? 'bad' : used >= 80 ? 'warn' : '', { thin: true, label: a.name })}</span>`;
  if (a.active && !out) return html`<div class="opt on still" data-key="ac-${a.id}">${inside}</div>`;
  const sign = signIn(a);
  return out
    ? html`<button type="button" class="opt" data-key="ac-${a.id}" data-action="${id}-add" data-account="${sign.account || ''}" data-machine="${sign.machine || ''}">${inside}</button>`
    : html`<button type="button" class="opt" data-key="ac-${a.id}" data-stay data-action="${id}-use" data-account="${a.id}" title="Chạy việc ${PROVIDER[id]} trên ${accountFull(a)}">${inside}</button>`;
}

/** What a provider's row opens: its limits and accounts, and what can be done here. */
export function providerPanel(id) {
  const p = provider(id);
  const choose = ['google', 'chatgpt'].includes(id) && p.accounts.length > 0 && p.state !== 'missing';
  return html`<div class="pop-head">${glyph(id, 'l')}<strong>${p.name}</strong><small class="muted clip">${choose && p.several ? p.account?.name || '' : [planOf(p.account?.plan), p.account?.email].filter(Boolean).join(' · ')}</small></div>
    <div class="pop-body">
      ${p.state === 'full' ? html`<p class="tone-bad">Hết hạn mức, mở lại ${fmtWhen(p.until)} (${fmtUntil(p.until)}).</p>` : ''}
      ${!['ready', 'full'].includes(p.state) ? html`<p class="${p.tone === 'bad' ? 'tone-bad' : 'muted'}">${p.error || p.word}</p>` : ''}
      ${p.windows.length ? html`<div class="quotas">${p.windows.map((w) => quota(w, { compact: true }))}</div>` : ''}
      ${id === 'deepseek' && p.money ? html`<p><strong>${p.money}</strong> <span class="muted">số dư${p.moneyAt ? `, cập nhật ${p.moneyAt}` : ''}</span></p>` : ''}
    </div>
    ${choose && p.several ? html`<hr /><div class="pop-note">Bấm một tài khoản để việc ${p.name} chạy trên nó. Việc đang chờ chạy tiếp ngay.</div>${p.accounts.map((a) => accountOption(id, a))}` : ''}
    <hr />
    <div class="pop-acts">
      ${id === 'claude' ? button('Đo lại', 'measure-claude', { kind: 'ghost small', iconName: 'retry', busyKey: 'measure-claude', disabled: ['off', 'missing', 'out'].includes(p.state), title: 'Hỏi Claude một câu rất ngắn để đọc mức đã dùng lúc này. Tốn vài nghìn token.' }) : ''}
      ${choose ? button('Đọc lại', `${id}-refresh`, { kind: 'ghost small', iconName: 'retry', busyKey: `${id}-refresh`, title: 'Đọc lại đăng nhập và hạn mức. Không tốn token.' }) : ''}
      ${choose ? button('Thêm tài khoản', `${id}-add`, { kind: 'ghost small', iconName: 'plus', busyKey: `${id}-add`, disabled: p.state === 'off' }) : ''}
      ${connectLink('Quản lý')}
    </div>`;
}

// ---------------------------------------------------------------- the block in the sidebar

const barOf = (p) => (['ready', 'full'].includes(p.state) && p.used !== null ? meter(p.used, meterTone(p), { thin: true, label: `Hạn mức ${p.name} đã dùng` }) : '');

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
      { kind: 'limit', klass: 'limit-pop', title: `${p.name}: ${p.state === 'ready' && p.used !== null ? `đã dùng ${p.used}% hạn mức` : p.value}` },
    );
  return html`<div class="limits">
    ${team.length ? html`<div class="side-title"><span>Hạn mức</span></div>${team.map(row)}` : ''}
    ${rest.length
      ? html`<a class="limit more" href="#/settings/connect" title="Kết nối ${rest.map((p) => p.name).join(', ')}">${icon('plus')}<span class="limit-name">${team.length ? 'Kết nối thêm' : 'Kết nối đội'}</span><span class="glyphs">${rest.map((p) => glyph(p.id))}</span></a>`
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
    text: html`Chạy lệnh này trong terminal để đăng nhập Claude Code, xong bấm Đọc lại.${command(line)}`,
    actions: button('Đọc lại', 'claude-refresh', { iconName: 'retry', busyKey: 'claude-refresh', title: 'Hỏi lại Claude Code xem đã đăng nhập chưa. Không tốn token.' }),
  });
}

const HELD = {
  plan: () => 'Kế hoạch chưa lập được',
  final: () => 'Các việc đã xong, trưởng nhóm chưa soát được cả nhiệm vụ',
  check: ({ count }) => `${count} việc đã xong, chờ trưởng nhóm soát`,
  tasks: ({ count, on }) => `${count} việc đang chờ ${waitsFor(on)}`,
};

/** On a mission whose work waits for a provider: why, until when, and what the user can do about it now. */
export function waitNotice(mission) {
  const wait = missionWait(mission);
  if (!wait) return '';
  const { on } = wait;
  const signedOut = on.provider === 'claude' && state.providers?.claude?.connected === false;
  return html`${notice({
    tone: 'warn',
    iconName: 'clock',
    key: `wait-${mission.id}`,
    title: HELD[wait.what](wait),
    text: `${on.reason}. ${on.until ? 'Tới lúc đó việc tự chạy tiếp.' : on.provider ? `Việc tự chạy tiếp khi ${PROVIDER[on.provider]} nhận việc lại.` : 'Nối ít nhất một bên thì việc tự chạy.'}`,
    actions: !on.provider ? connectLink('Mở phần kết nối', 'btn') : ['google', 'chatgpt'].includes(on.provider) ? accountButtons(on) : '',
  })}${signedOut ? claudeSignIn() : ''}`;
}

function accountButtons(on) {
  const id = on.provider;
  const active = state.providers?.[id]?.accounts?.find((a) => a.active);
  const others = otherAccounts(on);
  const used = (a) => (id === 'google' ? a.used?.[on.group || 'gemini'] : a.usedPercent);
  return html`${active?.signedIn === false ? button('Đăng nhập lại', `${id}-add`, { iconName: 'user', data: signIn(active), busyKey: `${id}-add` }) : ''}
    ${others.length
      ? others.slice(0, 3).map((a) =>
          button(`Dùng ${short(a.name, 24)}${typeof used(a) === 'number' ? ` · ${Math.round(used(a))}%` : ''}`, `${id}-use`, {
            iconName: 'user',
            data: { account: a.id },
            busyKey: `${id}-use:${a.id}`,
            title: `Chạy việc ${PROVIDER[id]} trên ${accountFull(a)}, việc đang chờ chạy tiếp ngay`,
          }),
        )
      : button(`Thêm tài khoản ${PROVIDER[id]}`, `${id}-add`, { iconName: 'plus', busyKey: `${id}-add` })}`;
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
    text: html`Đội cần Git từ bản 2.26 để làm ở thư mục riêng và để bạn gỡ được thay đổi ra. ${line ? html`Chạy lệnh này trong terminal, xong bấm Đọc lại.${command(line)}` : html`Cài theo <a class="link" href="https://git-scm.com/downloads" target="_blank" rel="noopener noreferrer">git-scm.com</a>, xong bấm Đọc lại.`}`,
    actions: button('Đọc lại', 'check-providers', { iconName: 'retry', busyKey: 'check-providers' }),
  });
}

/** When the team cannot take work right now: what is missing on this machine, or who is in what state, and what would help. */
export function teamNotice() {
  if (state.providers?.gitLack) return gitNotice();
  const { mode } = state.settings.routing;
  const team = providers().filter((p) => (PROVIDERS.includes(mode) ? p.id === mode : p.known));
  if (team.some((p) => ['ready', 'checking'].includes(p.state))) return '';
  const only = PROVIDERS.includes(mode) && providers().some((p) => p.id !== mode && p.state === 'ready');
  const words = team.map((p) => `${p.name} ${p.state === 'full' ? `hết hạn mức tới ${fmtWhen(p.until)}` : p.word.toLowerCase()}`).join(', ');
  return notice({
    tone: 'warn',
    key: 'team-notice',
    title: team.length ? 'Chưa bên nào nhận việc được lúc này' : 'Chưa kết nối nhà cung cấp nào',
    text: team.length ? `${words}. Việc giao bây giờ sẽ chờ rồi tự chạy khi có bên nhận.` : 'Kết nối ít nhất một trong bốn bên: Claude, Google, ChatGPT hoặc DeepSeek.',
    actions: only ? button('Chuyển sang giao tự động', 'set-mode', { data: { mode: 'auto' }, iconName: 'route' }) : connectLink('Mở phần kết nối', 'btn'),
  });
}
