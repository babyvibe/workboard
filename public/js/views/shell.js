// The frame around every screen: the sidebar, the bar on top, what waits for the user, toasts.
import { attr, cls, html, raw, same } from '../dom.js';
import { MODE, PROVIDERS, commandOf, fmtAgo } from '../format.js';
import { isVi, lang, t } from '../i18n.js';
import { glyph, icon } from '../icons.js';
import { attention, isLive, liveRuns, missionHash, missionWait, missionsOfThread, runsOfMission, state, threadHash, threadsOf, ui, workspaces } from '../store.js';
import { limitsBlock } from './accounts.js';
import { WAITS } from './asks.js';
import { button, mark, menu, missionMark, notice } from './parts.js';

// ---------------------------------------------------------------- what waits for the user

function attentionRow(item, { place = true } = {}) {
  const [label, tone, sign] = WAITS[item.kind];
  const project = state.workspaces.get(item.mission.workspaceId)?.name || '';
  const where = [project, item.task ? item.mission.title : ''].filter(Boolean).join(' · ');
  return html`<button type="button" class="item" data-key="at-${item.key}" data-action="open-attention" data-mission="${item.mission.id}" data-task="${item.task?.id || ''}" data-run="${item.run?.id || ''}">
    ${mark(tone, sign, { big: true })}
    <span class="body"><span class="title"><span class="muted">${label}:</span> ${item.task ? item.task.title : item.mission.title}</span><span class="sub two" title="${item.text}">${item.kind === 'permission' ? html`<span class="mono">${commandOf(item.text)}</span>` : item.text}</span>${place ? html`<span class="sub">${where}</span>` : ''}</span>
    <span class="meta">${fmtAgo(item.at)}</span>
  </button>`;
}

function inbox() {
  const items = attention();
  const list = () => html`<div class="pop-title">${t('Needs your attention', 'Cần bạn xử lý')}${items.length ? html` <span class="count">${items.length}</span>` : ''}</div>
    ${items.length ? items.slice(0, 40).map((item) => attentionRow(item)) : html`<p class="empty">${t('Nothing waiting for you.', 'Không có gì đang chờ bạn.')}</p>`}`;
  return menu('inbox', html`${icon('bell')}${items.length ? html`<span class="bubble">${items.length > 99 ? '99+' : items.length}</span>` : ''}`, list, {
    kind: 'btn ghost icon-only top-btn',
    klass: 'inbox-pop',
    title: items.length
      ? t(`${items.length} ${items.length === 1 ? 'item needs' : 'items need'} your attention`, `${items.length} việc cần bạn xử lý`)
      : t('Nothing waiting for you', 'Không có gì đang chờ bạn'),
  });
}

// ---------------------------------------------------------------- top bar

function modeMenu() {
  const mode = state.settings?.routing?.mode || 'auto';
  const sign = (id) => (PROVIDERS.includes(id) ? glyph(id) : icon(id === 'save' ? 'gauge' : 'route'));
  return menu(
    'mode',
    html`${sign(mode)}<span class="top-word"><span class="muted">${t('Routing:', 'Giao việc:')}</span> ${MODE[mode].label}</span>${icon('down', 'top-word')}`,
    () => html`<div class="pop-title">${t('Who handles what', 'Ai làm việc gì')}</div>
      ${Object.entries(MODE).map(
        ([id, m]) => html`<button type="button" class="${cls('opt', { on: id === mode })}" data-key="mode-${id}" data-action="set-mode" data-mode="${id}">${sign(id)}<span class="text"><span>${m.label}</span><small>${m.hint}</small></span>${id === mode ? icon('check', 'tick') : ''}</button>`,
      )}
      <hr /><a class="opt" href="#/settings/routing">${icon('settings')}<span class="text"><span>${t('Configure order, concurrency, and models', 'Chỉnh thứ tự, số agent và model')}</span></span></a>`,
    { kind: 'btn ghost top-btn', klass: 'mode-pop', title: t(`Routing: ${MODE[mode].label}`, `Cách giao việc: ${MODE[mode].label}`) },
  );
}

/** Where this screen is: what lies above it as links, then itself. The last step up also serves as "back". */
function trail() {
  const r = ui.route;
  if (r.name === 'settings') return { up: '#/', steps: [], here: t('Settings', 'Cài đặt') };
  if (r.name !== 'workspace') return { up: '', steps: [], here: t('Overview', 'Tổng quan') };
  const workspace = state.workspaces.get(r.workspaceId);
  const home = [workspace?.name || t('Project', 'Dự án'), `#/w/${r.workspaceId}`];
  const mission = r.missionId ? state.missions.get(r.missionId) : null;
  const thread = state.threads.get(r.threadId || mission?.threadId);
  if (mission) {
    const line = thread ? missionsOfThread(thread.id) : [];
    return { up: thread ? threadHash(thread) : home[1], steps: [home, ...(thread && (line.length > 1 || thread.title !== mission.title) ? [[thread.title, threadHash(thread)]] : [])], here: mission.title, line, mission };
  }
  if (thread) return { up: home[1], steps: [home], here: thread.title };
  return { up: '#/', steps: [], here: home[0] };
}

function crumbs() {
  const { up, steps, here, line = [], mission } = trail();
  const last = line.length > 1
    ? menu(
        'line',
        html`<span class="clip">${here}</span>${icon('down')}`,
        () => html`<div class="pop-title">${t('Missions in thread', 'Nhiệm vụ trong luồng')}</div>${line.slice(0, 30).map((m) => html`<a class="${cls('opt', { on: m.id === mission.id })}" data-key="ln-${m.id}" href="${missionHash(m)}">${missionMark(m)}<span class="text"><span>${m.title}</span></span>${m.id === mission.id ? icon('check', 'tick') : ''}</a>`)}`,
        { kind: 'crumb here', klass: 'left line-pop', title: t('Other missions in this thread', 'Các nhiệm vụ khác trong luồng này') },
      )
    : html`<span class="crumb here clip" title="${here}">${here}</span>`;
  return html`${up ? html`<a class="btn ghost icon-only top-btn go-up" href="${up}" title="${t('Back', 'Quay lại')}" aria-label="${t('Back', 'Quay lại')}">${icon('back')}</a>` : ''}
    <nav class="crumbs" aria-label="${t('Breadcrumb', 'Vị trí')}">${steps.map(([label, href]) => html`<a class="crumb clip" href="${href}" title="${label}">${label}</a><span class="crumb-sep">/</span>`)}${last}</nav>`;
}

// ---------------------------------------------------------------- sidebar

const NEEDS_YOU = ['attention', 'review', 'draft'];

/** Where a line of work stands: running, waiting for the user, still open, or quiet. */
function lineSign(missions) {
  const live = missions.some((m) => m.redoing || m.starting || runsOfMission(m.id).some(isLive));
  if (missions.some((m) => !m.redoing && (NEEDS_YOU.includes(m.status) || missionWait(m))) || missions.some((m) => runsOfMission(m.id).some((r) => isLive(r) && r.pendingPermission))) return html`<i class="dot warn"></i>`;
  if (live) return icon('spinner', 's');
  if (missions.some((m) => ['running', 'paused', 'planned'].includes(m.status))) return html`<i class="dot open"></i>`;
  return html`<i class="dot"></i>`;
}

const LINES = 8;

function sideLines(workspace) {
  const r = ui.route;
  const open = r.threadId || state.missions.get(r.missionId)?.threadId || null;
  const lines = threadsOf(workspace.id).filter((t) => !t.archived);
  // The one that is open is always on the list, however long ago it moved.
  const shown = lines.filter((t, i) => i < LINES || t.id === open);
  return html`<div class="side-lines">
    ${shown.map((thread) => html`<a class="${cls('side-line', { on: thread.id === open })}" data-key="st-${thread.id}" href="${threadHash(thread)}" title="${thread.title}">${lineSign(missionsOfThread(thread.id))}<span class="clip">${thread.title}</span></a>`)}
    ${lines.length > shown.length ? html`<a class="side-line more" data-key="st-more" href="#/w/${workspace.id}"><span></span><span class="clip">${t(`All ${lines.length} threads`, `Tất cả ${lines.length} luồng`)}</span></a>` : ''}
  </div>`;
}

const initials = (name) => {
  const words = String(name || '?').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ');
  return ((words[0]?.[0] || '?') + (words[1]?.[0] || '')).toUpperCase();
};

function sidebar() {
  const r = ui.route;
  const waiting = attention();
  const running = liveRuns();
  const all = workspaces();
  return html`<aside class="side" id="side"${attr('inert', ui.dialog)}>
    <div class="side-top"><a class="brand" href="#/" title="Workboard">${icon('route', 'brand-sign')}<span>Workboard</span></a>${button('', 'toggle-side', { kind: 'ghost small side-fold', iconName: 'panel', title: ui.rail ? t('Expand sidebar', 'Mở rộng thanh bên') : t('Collapse sidebar', 'Thu gọn thanh bên') })}</div>
    <div class="side-list">
      <a class="${cls('side-item', { on: r.name === 'home' })}" href="#/" title="${t('Overview', 'Tổng quan')}">${icon('home')}<span class="clip">${t('Overview', 'Tổng quan')}</span></a>
      <div class="side-title"><span>${t('Projects', 'Dự án')}</span>${button('', 'add-workspace', { kind: 'ghost small', iconName: 'plus', title: t('Add project', 'Thêm dự án') })}</div>
      ${all.map((w) => {
        const here = r.name === 'workspace' && r.workspaceId === w.id;
        const needs = waiting.filter((a) => a.mission.workspaceId === w.id).length;
        const busy = running.filter((run) => run.workspaceId === w.id).length;
        return html`<div class="side-project" data-key="sw-${w.id}">
          <a class="${cls('side-item', { on: here && !r.threadId && !r.missionId, within: here })}" href="#/w/${w.id}" title="${w.name}\n${w.path}">
            ${icon('folder')}<span class="initials">${initials(w.name)}</span><span class="clip">${w.name}</span>${needs
              ? html`<span class="side-count tone-warn" title="${t(`${needs} ${needs === 1 ? 'item needs' : 'items need'} you`, `${needs} việc cần bạn`)}">${needs}</span>`
              : busy
                ? html`<span class="side-count" title="${t(`${busy} ${busy === 1 ? 'agent' : 'agents'} running`, `${busy} agent đang chạy`)}">${icon('spinner', 's')}${busy}</span>`
                : ''}
          </a>
          ${here ? sideLines(w) : ''}
        </div>`;
      })}
      ${all.length ? '' : html`<button type="button" class="side-item" data-action="add-workspace">${icon('plus')}<span class="clip">${t('Add your first project', 'Thêm dự án đầu tiên')}</span></button>`}
    </div>
    <div class="side-foot">
      ${r.name === 'home' ? '' : limitsBlock()}
      <a class="${cls('side-item', { on: r.name === 'settings' })}" href="#/settings" title="${t('Settings', 'Cài đặt')}">${icon('settings')}<span class="clip">${t('Settings', 'Cài đặt')}</span></a>
    </div>
  </aside>`;
}

// ---------------------------------------------------------------- the whole frame

const TOAST = { ok: 'check', warn: 'alert', bad: 'alert', info: 'info' };
/** Good news goes by itself; what went wrong stays until it is closed. */
const toasts = () => html`<div class="toasts" aria-live="polite">
  ${state.toasts.map((toast) => html`<div class="toast t-${toast.tone}" data-key="toast-${toast.id}" data-leave="200"${toast.stay ? raw(' role="alert"') : ''}>${icon(TOAST[toast.tone] || 'info', 'l')}<p>${toast.text}</p>${toast.stay ? button('', 'close-toast', { kind: 'ghost small', iconName: 'x', title: t('Close', 'Đóng'), data: { toast: toast.id } }) : ''}</div>`)}
</div>`;

export function shell(content, overlays = '') {
  const theme = state.settings?.ui?.theme || 'dark';
  const langTitle = t('Switch to Vietnamese', 'Chuyển sang tiếng Anh');
  return html`<div class="${cls('frame', { rail: ui.rail, 'side-open': ui.sideOpen, full: ui.full })}">
    <div class="side-shade" data-action="toggle-side"></div>
    ${same('side', sidebar())}
    <div class="body">
      ${same('top', html`<header class="top"${attr('inert', ui.dialog)}>
        ${button('', 'toggle-side', { kind: 'ghost top-btn side-open-btn', iconName: 'menu', title: t('Open sidebar', 'Mở thanh bên') })}
        ${crumbs()}
        <div class="top-right">
          ${modeMenu()}${inbox()}
          <button type="button" class="btn ghost top-btn lang-btn" data-action="toggle-lang" title="${langTitle}" aria-label="${langTitle}"><span>${isVi() ? 'VI' : 'EN'}</span></button>
          ${button('', 'toggle-theme', { kind: 'ghost top-btn theme-btn', iconName: theme === 'dark' ? 'sun' : 'moon', title: theme === 'dark' ? t('Switch to light theme', 'Đổi sang nền sáng') : t('Switch to dark theme', 'Đổi sang nền tối') })}
        </div>
      </header>`)}
      ${!state.connected && state.ready && ui.route.name !== 'home' ? html`<div class="lost" data-key="lost">${notice({ tone: 'bad', flat: true, title: t('Lost connection to Workboard', 'Mất kết nối với Workboard'), text: t('Data shown is from earlier. This page will reconnect automatically when the server is back.', 'Số liệu trên trang là của lúc trước. Trang tự nối lại khi máy chủ chạy.') })}</div>` : ''}
      <main class="main" id="main"${attr('inert', ui.dialog)}>${content}</main>
      ${toasts()}
    </div>
    ${overlays}
  </div>`;
}

