// The small parts every screen is built from.
import { attr, cls, html, raw } from '../dom.js';
import { EFFORT, MISSION_STATUS, PROVIDER, TASK_STATUS, assignOptions, commandOf, effortOptions, fmtDuration, fmtMoney, fmtTokens, fmtWhen, modelLabel, short, splitAssign, usageTotal } from '../format.js';
import { glyph, icon } from '../icons.js';
import { isLive, leaderAsks, missionWait, outcome, runsOfMission, state, tasksOf, ui, waitsFor } from '../store.js';

/** { mission: 'm1' } as data-mission="m1". */
const dataAttrs = (data) => raw(Object.entries(data).map(([key, value]) => ` data-${key}="${String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join(''));

export const busy = (key) => ui.busy.has(key);

// ---------------------------------------------------------------- buttons, menus, tabs

/** A button wired to an action. `data` becomes data-* attributes the handler reads; `key` keeps it itself among buttons that come and go. */
export function button(label, action, { kind = '', iconName = '', data = {}, disabled = false, title = '', busyKey = '', key = '' } = {}) {
  const working = Boolean(busyKey) && busy(busyKey);
  return html`<button type="button" class="${cls('btn', kind, { 'icon-only': !label, busy: working })}"${dataAttrs(key ? { key } : {})} data-action="${action}"${dataAttrs(data)}${attr('disabled', disabled || working)}${title ? html` title="${title}"` : ''}${label ? '' : html` aria-label="${title}"`}
    >${working ? icon('spinner') : iconName ? icon(iconName) : ''}${label ? html`<span>${label}</span>` : ''}</button
  >`;
}

/** The button that sends a form. */
export const submit = (label, { kind = 'primary', iconName = '', busyKey = '', disabled = false, key = '' } = {}) => {
  const working = Boolean(busyKey) && busy(busyKey);
  return html`<button type="submit" class="${cls('btn', kind, { busy: working })}"${dataAttrs(key ? { key } : {})}${attr('disabled', disabled || working)}>${working ? icon('spinner') : iconName ? icon(iconName) : ''}<span>${label}</span></button>`;
};

/** The class and the style of a menu that had to leave its usual place, as app.js measured it. */
export function placed() {
  const { turn, x, y, max } = ui.menuAt || {};
  return { turn: turn ? `turned-${turn}` : '', style: x || y || max ? raw(` style="translate:${x}px ${y}px${max ? `;max-height:${max}px` : ''}"`) : '' };
}

/**
 * A button that opens a menu. One menu is open at a time, by its name.
 * @param trigger  what the button shows
 * @param content  () => the menu, built only while it is open
 */
export function menu(name, trigger, content, { kind = 'btn', title = '', klass = '' } = {}) {
  const open = ui.menu === name;
  const { turn, style } = open ? placed() : {};
  return html`<span class="pop-wrap" data-key="menu-${name}">
    <button type="button" class="${cls(kind, { open })}" data-action="toggle-menu" data-menu="${name}" aria-haspopup="true" aria-expanded="${open ? 'true' : 'false'}"${title ? html` title="${title}" aria-label="${title}"` : ''}>${trigger}</button>
    ${open ? html`<div class="${cls('pop', klass, turn)}" data-key="pop-${name}" data-leave="100"${style}>${content()}</div>` : ''}
  </span>`;
}

/** One line of a menu. */
export function option(label, action, { iconName = '', data = {}, hint = '', on = null, danger = false, disabled = false, busyKey = '' } = {}) {
  const working = Boolean(busyKey) && busy(busyKey);
  return html`<button type="button" class="${cls('opt', { on, danger })}" data-action="${action}"${dataAttrs(data)}${attr('disabled', disabled || working)}>
    ${working ? icon('spinner') : iconName ? icon(iconName) : ''}<span class="text"><span>${label}</span>${hint ? html`<small>${hint}</small>` : ''}</span>${on ? icon('check', 'tick') : ''}
  </button>`;
}

/** @param items  [id, label, count?, icon?] */
export const tabs = (items, current, action) => html`<div class="tabs" role="tablist">
  ${items
    .filter(Boolean)
    .map(
      ([id, label, count, iconName]) =>
        html`<button type="button" role="tab" data-key="tab-${id}" class="${cls({ on: id === current })}" aria-selected="${id === current ? 'true' : 'false'}" data-action="${action}" data-tab="${id}">${iconName ? icon(iconName) : ''}${label}${count ? html`<span class="count">${count}</span>` : ''}</button>`,
    )}
</div>`;

/** A few exclusive choices on one line. @param items  [value, label, title?] */
export const segmented = (items, current, action, data = {}, { small = false } = {}) => html`<div class="${cls('seg', { small })}" role="group">
  ${items.map(([value, label, title]) => html`<button type="button" class="${cls({ on: value === current })}" aria-pressed="${value === current ? 'true' : 'false'}" data-action="${action}" data-value="${value}"${dataAttrs(data)}${title ? html` title="${title}"` : ''}>${label}</button>`)}
</div>`;

// ---------------------------------------------------------------- fields

/**
 * A select. With `change` it acts at once and shows the stored value. Without it, it is
 * a form field: what the user picks stays put until the form is sent.
 */
export function select(name, options, value, { change = '', data = {}, disabled = false, klass = '', label = '' } = {}) {
  return html`<select class="select ${klass}" name="${name}"${change ? raw(` data-change="${change}"`) : raw(' data-draft')}${dataAttrs(data)}${label ? html` aria-label="${label}"` : ''}${attr('disabled', disabled)}>
    ${options.map((o) => html`<option value="${o.value}" data-key="o-${o.value}"${attr('selected', String(o.value) === String(value ?? ''))}>${o.label}</option>`)}
  </select>`;
}

const PINNED = /^(claude|google|chatgpt|deepseek):(.+)$/;

/**
 * A model and an effort level, the two choices the Claude apps offer side by side.
 * Both selects carry the same action; the handler reads the pair from their wrapper.
 * @param value  'auto' | '' | 'provider:model[@effort]'
 */
export function assignPair(value, { change, data = {}, first, firstValue = 'auto', only = null, klass = '', effortFirst } = {}) {
  const { base, effort } = splitAssign(value);
  const pinned = PINNED.test(base);
  // Inside a form nothing re-renders on a change, so the effort stays usable; it only counts with a model picked.
  return html`<span class="assign-pair">
    ${select('assignModel', assignOptions(state.settings, { first, firstValue, current: value, only }), pinned ? base : firstValue, { change, data, klass, label: 'Model' })}
    ${select('assignEffort', effortOptions(effortFirst), pinned ? effort : '', { change, data, klass, label: 'Mức suy nghĩ', disabled: Boolean(change) && !pinned })}
  </span>`;
}

/** A part of a settings page: its name, a sentence about it, then its rows. */
export const group = (title, body, { text = '', side = '', key = '' } = {}) => html`<section class="stack" data-key="set-${key || title}">
  <div class="group-head"><h2>${title}</h2>${side}${text ? html`<p class="muted">${text}</p>` : ''}</div>${body}
</section>`;

/**
 * A few exclusive choices as cards, each with its reason; a click acts at once.
 * @param items  [value, title, text, more?]: `more` shows below the words
 */
export const choices = (name, items, current, change, label) => html`<div class="choices" role="radiogroup" aria-label="${label}">
  ${items.map(([value, title, text, more = '']) => html`<label class="check" data-key="${name}-${value}"><input type="radio" name="${name}" value="${value}" data-change="${change}"${attr('checked', value === current)} /><span><b>${title}</b><small>${text}</small>${more}</span></label>`)}
</div>`;

/** Something to run in a terminal, or an address, with a button that copies it. */
export const command = (text, title = 'Chép lệnh') => html`<span class="command"><code>${text}</code>${button('', 'copy', { kind: 'ghost small', iconName: 'copy', data: { text }, title })}</span>`;

/** A row of settings: what it is on the left, its control on the right. */
export const setRow = (title, text, control, { tall = false, key = '' } = {}) => html`<div class="${cls('set', { tall })}"${key ? raw(` data-key="${key}"`) : ''}>
  <span class="about"><strong>${title}</strong>${text ? html`<small>${text}</small>` : ''}</span>${control}
</div>`;

/** A switch that acts at once. */
export const toggle = (change, on, { name = '', label = '', disabled = false } = {}) => html`<input class="switch" type="checkbox" role="switch" name="${name}" aria-label="${label}" data-change="${change}"${attr('checked', on)}${attr('disabled', disabled)} />`;

/** A tick box with its words; `text` says what it means. Without `change` it is a form field: what the user ticks stays. */
export const checkbox = (name, title, text, on, { change = '', data = {} } = {}) => html`<label class="check">
  <input type="checkbox" name="${name}"${change ? raw(` data-change="${change}"`) : raw(' data-draft')}${dataAttrs(data)}${attr('checked', on)} /><span>${title}${text ? html`<small>${text}</small>` : ''}</span>
</label>`;

// ---------------------------------------------------------------- states

/** A state in words. A running one turns, so its colour can stay out of the way. */
export const badge = (label, tone = 'idle', iconName = '') => html`<span class="badge t-${tone}">${iconName ? icon(iconName) : ''}${label}</span>`;

const live = (mission) => runsOfMission(mission.id).some(isLive);

/** A mission's state for its badge: { label, tone }. */
export function missionState(mission) {
  if (mission.redoing) return { label: 'Đang dọn để làm lại', tone: 'run' };
  if (mission.starting) return { label: 'Đang chuẩn bị', tone: 'run' };
  const wait = missionWait(mission);
  if (wait && !live(mission)) return { label: wait.on.until && wait.on.provider !== 'deepseek' ? 'Chờ hạn mức' : `Chờ ${waitsFor(wait.on)}`, tone: 'warn' };
  // Work that goes into the project folder never "waits to be merged": held back, it waits to be looked at.
  if (mission.status === 'review' && mission.worktree?.direct) return { label: 'Chờ bạn xem', tone: 'warn' };
  return MISSION_STATUS[mission.status] || { label: mission.status, tone: 'idle' };
}

/** A state as a small round sign. @param kind  todo, held, run, ok, warn, bad or idle */
export function mark(kind, iconName = '', { title = '', big = false } = {}) {
  const sign = iconName || { run: 'spinner', ok: 'check', warn: 'bang', bad: 'x', idle: 'minus' }[kind];
  const tone = ['ok', 'warn', 'bad', 'idle'].includes(kind) ? `t-${kind}` : `k-${kind === 'held' ? 'todo k-held' : kind}`;
  return html`<span class="${cls('mark', tone, { big })}"${title ? html` title="${title}"` : ''}>${sign ? icon(sign) : ''}</span>`;
}

const openDeps = (task) => {
  if (!task.deps?.length) return [];
  const siblings = tasksOf(task.missionId);
  return task.deps.map((id) => siblings.find((t) => t.id === id)).filter((t) => t && !['done', 'skipped'].includes(t.status));
};
const asks = (task) => [task.lastRunId, task.checkRunId].some((id) => state.runs.get(id)?.pendingPermission && isLive(state.runs.get(id)));

export function taskMark(task) {
  const title = TASK_STATUS[task.status]?.label;
  if (task.status === 'running') return asks(task) ? mark('warn', 'shield', { title: 'Chờ bạn duyệt lệnh' }) : mark('run', '', { title });
  if (task.status === 'todo') return mark(openDeps(task).length || task.waitOn ? 'held' : 'todo', '', { title });
  if (task.status === 'blocked') return mark('warn', task.needs?.type === 'question' ? 'question' : 'bang', { title });
  if (task.status === 'review') return mark('warn', 'flag', { title });
  if (task.status === 'failed') return mark('bad', '', { title });
  if (task.status === 'done') return mark('ok', '', { title });
  return mark('idle', '', { title });
}

export function missionMark(mission, { big = false } = {}) {
  const { label, tone } = missionState(mission);
  if (live(mission) || tone === 'run') {
    if (!mission.redoing && runsOfMission(mission.id).some((r) => r.pendingPermission && isLive(r))) return mark('warn', 'shield', { title: 'Chờ bạn duyệt lệnh', big });
    if (!mission.redoing && tasksOf(mission.id).some((t) => ['blocked', 'failed', 'review'].includes(t.status))) return mark('warn', '', { title: 'Có việc cần bạn', big });
    return mark('run', '', { title: label, big });
  }
  const sign = { review: 'flag', paused: 'pause', discarded: 'x' }[mission.status] || (missionWait(mission) ? 'clock' : '');
  if (mission.status === 'planned') return mark('todo', '', { title: label, big });
  return mark(tone, sign, { title: label, big });
}

const LEAD_AT = { plan: 'Trưởng nhóm lập kế hoạch', final: 'Trưởng nhóm soát kết quả so với mục tiêu', report: 'Trưởng nhóm viết tổng kết', followup: 'Trưởng nhóm xem yêu cầu thêm' };
/** What the leader is doing for a mission right now: "Trưởng nhóm lập kế hoạch: đọc src/gio-hang.js". */
function leading(mission, kind) {
  const run = runsOfMission(mission.id).find((r) => isLive(r) && r.kind === kind);
  return `${LEAD_AT[kind]}${run?.activity ? `: ${run.activity}` : ''}`;
}

/** Where the result of a finished mission is. */
function whereIsIt(mission) {
  const wt = mission.worktree;
  if (!wt) return '';
  if (wt.merged) return wt.line ? 'Đã nhận vào luồng.' : `Đã gộp vào ${wt.baseBranch}.`;
  if (wt.kept) return `Giữ trên nhánh ${wt.branch}.`;
  const d = wt.delivered;
  if (!wt.parked || !d || d.undone || !(d.all?.length || d.files?.length)) return '';
  return d.commit ? `Đã commit lên ${d.commit.branch || 'nhánh đang mở'}.` : wt.repo ? 'Đã vào thư mục dự án.' : 'Đã vào thư mục dự án, chưa commit.';
}

/** Where a mission stands, in one sentence: { text, tone }. */
export function missionLine(mission) {
  if (mission.redoing) return { text: 'Đang dừng các lượt đang chạy và dọn thư mục làm việc, vài giây nữa là chạy lại.', tone: '' };
  const tasks = tasksOf(mission.id);
  if (mission.starting) return { text: `Đang chuẩn bị thư mục làm việc rồi chạy ${mission.status === 'paused' ? 'tiếp' : `${tasks.length} việc`}`, tone: '' };
  const count = (...statuses) => tasks.filter((t) => statuses.includes(t.status)).length;
  const wait = missionWait(mission);
  const words = (...parts) => parts.filter(Boolean).join(', ');
  switch (mission.status) {
    case 'planning':
      return { text: leading(mission, 'plan'), tone: '' };
    case 'draft':
      return wait ? { text: wait.on.provider ? `Chờ ${PROVIDER[wait.on.provider]} để lập kế hoạch: ${wait.on.reason}` : `${wait.on.reason} để lập kế hoạch`, tone: 'warn' } : { text: mission.note || 'Chưa có kế hoạch', tone: 'warn' };
    case 'planned':
      return { text: `Kế hoạch ${tasks.length} việc đã sẵn sàng, chờ bạn cho chạy`, tone: '' };
    case 'running':
    case 'attention': {
      const asking = tasks.filter((t) => t.status === 'running' && asks(t)).length;
      const needs = count('blocked', 'failed', 'review') + asking;
      const queued = tasks.filter((t) => t.status === 'todo' && IN_LINE.test(t.wait || '')).length;
      const todo = count('todo') - queued - (wait?.count || 0);
      const now = count('running') - asking;
      const held = wait ? (wait.what === 'final' ? `chờ ${waitsFor(wait.on)} để soát kết quả` : `${wait.count} việc chờ ${waitsFor(wait.on)}`) + (wait.on.until ? ` tới ${fmtWhen(wait.on.until)}` : '') : '';
      const text = words(needs && `${needs} việc cần bạn`, now && `${now} việc đang chạy`, queued && `${queued} việc chờ lượt`, held, todo && `${todo} việc chưa tới lượt`);
      return { text: text ? `${text[0].toUpperCase()}${text.slice(1)}` : 'Đang chuẩn bị việc tiếp theo', tone: needs || (held && !now) ? 'warn' : '' };
    }
    case 'paused': {
      const now = count('running');
      const left = tasks.length - count('done', 'skipped') - now;
      return { text: now ? words(`Đang tạm dừng, ${now} việc chạy nốt`, left && `${left} việc chưa chạy`) : mission.note || `Đang tạm dừng, còn ${left} việc chưa xong`, tone: '' };
    }
    case 'checking': {
      const wants = leaderAsks(mission)?.pendingPermission.label;
      if (!wants) return { text: leading(mission, 'final'), tone: '' };
      return { text: commandOf(wants) === wants ? `Trưởng nhóm xin phép: ${wants}` : `Trưởng nhóm xin chạy: ${commandOf(wants)}`, tone: 'warn' };
    }
    case 'wrapping':
      return { text: leading(mission, 'report'), tone: '' };
    case 'verifying':
      return { text: 'Đang chạy lệnh kiểm tra của dự án', tone: '' };
    case 'review': {
      const wt = mission.worktree;
      if (mission.checks?.ok === false && !mission.checks.running) return { text: 'Lệnh kiểm tra của dự án báo lỗi, chờ bạn quyết định', tone: 'warn' };
      if (mission.verdict?.verdict === 'fix') return { text: 'Trưởng nhóm chưa duyệt kết quả, chờ bạn quyết định', tone: 'warn' };
      return { text: `${outcome(mission)} ${wt?.direct ? 'Chưa đưa vào thư mục dự án.' : wt?.line ? 'Chờ bạn nhận vào luồng.' : wt ? `Chờ bạn gộp vào ${wt.baseBranch}.` : ''}`.trim(), tone: 'warn' };
    }
    case 'done':
      return { text: `${outcome(mission)} ${whereIsIt(mission)}`.trim(), tone: '' };
    default:
      return { text: 'Đã bỏ', tone: '' };
  }
}

/** Why a task waits when as many agents as allowed are at work; the server words it (schedule). */
export const IN_LINE = /^Chờ lượt/;

const STRIP = 16;
/** One segment per task, in the order of the plan: done, running, waiting for the user, failed, still to come. */
export function strip(tasks, { small = false } = {}) {
  const shown = tasks.filter((t) => t.status !== 'skipped');
  if (!shown.length) return '';
  const done = shown.filter((t) => t.status === 'done').length;
  const label = `${done} trên ${shown.length} việc đã xong`;
  if (shown.length > STRIP) return meter((done / shown.length) * 100, done === shown.length ? 'ok' : '', { label });
  const kind = (t) => (t.status === 'running' ? (asks(t) ? 'wait' : 'run') : { done: 'ok', blocked: 'wait', review: 'wait', failed: 'bad' }[t.status] || '');
  return html`<span class="${cls('strip', { small })}" role="img" aria-label="${label}">${shown.map((t) => html`<i class="${kind(t)}" title="${t.title}: ${TASK_STATUS[t.status]?.label}"></i>`)}</span>`;
}

export const meter = (percent, tone = '', { thin = false, label = '' } = {}) => {
  const value = Math.max(0, Math.min(100, Math.round(percent || 0)));
  return html`<span class="${cls('meter', tone && `t-${tone}`, { thin })}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${value}" aria-label="${label}"><i style="width:${value}%"></i></span>`;
};

/** Something the user should know as long as it lasts, with what can be done about it. */
export function notice({ tone = '', iconName = '', title = '', text = '', actions = '', flat = false, key = '' }) {
  const sign = iconName || { bad: 'alert', warn: 'alert', ok: 'check' }[tone] || 'info';
  return html`<div class="${cls('notice', tone && `t-${tone}`, { flat })}"${key ? raw(` data-key="${key}"`) : ''}>
    ${icon(sign)}<div class="text">${title ? html`<strong>${title}</strong>` : ''}${text ? html`<div>${text}</div>` : ''}</div>${actions ? html`<div class="acts">${actions}</div>` : ''}
  </div>`;
}

export const empty = (text, action = '') => html`<div class="empty"><p>${text}</p>${action}</div>`;

// ---------------------------------------------------------------- who does the work

/** The provider's sign, then the model and the effort level. */
export function who(provider, model, { pinned = false, title = '', effort = '' } = {}) {
  if (!provider) return html`<span class="who" title="Workboard chọn model khi việc bắt đầu, theo cách điều phối">${icon('route')}<span>Tự động</span></span>`;
  const level = effort ? ` · ${EFFORT[effort] || effort}` : '';
  return html`<span class="who" title="${title || `${PROVIDER[provider]} ${model}${level}`}">${glyph(provider)}<span>${modelLabel(state.settings, provider, model)}${level}</span>${pinned ? icon('pin', 's') : ''}</span>`;
}

export function taskWho(task) {
  const { base, effort } = splitAssign(task.assign);
  const pin = PINNED.exec(base);
  if (task.route && task.status !== 'todo') return who(task.route.provider, task.route.model, { pinned: Boolean(pin), title: (task.route.reasons || []).join('\n') });
  if (pin) return who(pin[1], pin[2], { pinned: true, effort, title: 'Bạn ghim model này cho việc' });
  return who(null);
}

export const PRICED = {
  claude: 'Tiền là quy đổi theo giá API: gói tháng của Claude không tính tiền theo token.',
  google: 'Gói Google AI trả theo tháng: không tính tiền theo token, chỉ trừ vào hạn mức.',
  chatgpt: 'Gói ChatGPT trả theo tháng: không tính tiền theo token, chỉ trừ vào hạn mức.',
  deepseek: 'Tiền theo bảng giá DeepSeek.',
};

/** What a mission used, one part per provider that worked on it. */
export function spend(used) {
  return Object.entries(used)
    .filter(([, s]) => s.runs)
    .map(([provider, s]) => {
      const money = s.cost ? ` · ${provider === 'claude' ? '≈ ' : ''}${fmtMoney(s.cost)}` : '';
      const note = `${PROVIDER[provider]}: ${s.runs} lượt, ${fmtTokens(s.fresh)} token tính đủ giá (đầu vào mới và đầu ra), ${fmtTokens(s.cached)} token đọc lại từ cache với giá bằng một phần nhỏ. ${PRICED[provider]}`;
      return html`<span class="who" data-key="sp-${provider}" title="${note}">${glyph(provider)}<span>${fmtTokens(s.fresh)} token${money}</span></span>`;
    });
}

// ---------------------------------------------------------------- files

/**
 * Files waiting to go out with a message, and the button that adds more. The form
 * that holds it carries data-attach with the same box key, which is what pasting an
 * image or dropping a file onto the form looks for.
 */
export function attachBar(box) {
  const list = ui.attach.get(box) || [];
  if (!list.length) return '';
  return html`<div class="attached" data-key="ab-${box}">
    ${list.map(
      (f, index) => html`<span class="chip" title="${f.name}">
        ${f.loading ? icon('spinner') : f.image ? html`<img src="/api/attachments/${f.id}" alt="" />` : icon('file')}<span class="clip">${short(f.name, 28)}</span>
        <button type="button" class="x" data-action="attach-remove" data-box="${box}" data-index="${index}" title="Bỏ tệp này" aria-label="Bỏ tệp này">${icon('x', 's')}</button>
      </span>`,
    )}
  </div>`;
}
export const attachButton = (box, kind = 'btn ghost icon-only small') => html`<label class="${kind}" title="Đính kèm ảnh hoặc tệp, tối đa 20 MB mỗi tệp. Cũng có thể dán ảnh bằng Ctrl + V hoặc kéo thả tệp vào ô.">${icon('clip')}<input type="file" multiple hidden data-change="attach-pick" data-box="${box}" /></label>`;

/** Files that came with a request, as links that open them. */
export function attachedFiles(files) {
  if (!files?.length) return '';
  return html`<div class="attached">
    ${files.map(
      (f) => html`<a class="chip" href="/api/attachments/${f.id}" target="_blank" rel="noopener" title="${f.name}">${f.image ? html`<img src="/api/attachments/${f.id}" alt="" />` : icon('file')}<span class="clip">${short(f.name, 28)}</span></a>`,
    )}
  </div>`;
}

// ---------------------------------------------------------------- a task in one line

export const elapsed = (run) => (run?.startedAt ? fmtDuration((run.endedAt ? Date.parse(run.endedAt) : Date.now()) - Date.parse(run.startedAt)) : '');

/** The run that matters for a running task: the leader's while it reads the work, else the agent's. */
export const currentRun = (task) => state.runs.get(task.phase === 'checking' && task.checkRunId ? task.checkRunId : task.lastRunId) || null;

/** What a task is doing, what it waits for or how it ended: { text, side, tone }. */
export function taskLine(task, mission) {
  const run = task.lastRunId ? state.runs.get(task.lastRunId) : null;
  switch (task.status) {
    case 'running': {
      const now = currentRun(task);
      if (now?.pendingPermission) return { text: `Chờ bạn duyệt: ${now.pendingPermission.label}`, side: elapsed(now), tone: 'warn' };
      const lead = task.phase === 'checking' ? 'Trưởng nhóm soát: ' : task.phase === 'fixing' ? 'Sửa theo trưởng nhóm: ' : '';
      return { text: `${lead}${now?.activity || (task.phase === 'checking' ? 'đối chiếu với yêu cầu' : 'Đang làm việc')}`, side: elapsed(now), tone: '' };
    }
    case 'todo': {
      const open = openDeps(task);
      if (open.length) return { text: `Chờ ${open.map((t) => short(t.title, 40)).join(', ')}`, side: '', tone: 'muted' };
      const idle = !['running', 'attention'].includes(mission?.status);
      return { text: task.wait || (task.pendingCheck ? 'Chờ trưởng nhóm soát lại' : idle ? (task.fix ? 'Có yêu cầu sửa, chưa chạy' : 'Chưa bắt đầu') : task.note || 'Sẵn sàng'), side: '', tone: 'muted' };
    }
    case 'done': {
      const stat = task.diffStat;
      // The board keeps the last 800 runs: an older task is done without a time or a price.
      const used = usageTotal(run?.usage);
      return { text: [elapsed(run), used ? `${fmtTokens(used)} token` : ''].filter(Boolean).join(' · ') || 'Đã xong', side: stat?.files ? (stat.added === null ? `${stat.files} tệp` : `+${stat.added} −${stat.removed}`) : '', tone: 'muted' };
    }
    case 'failed':
      return { text: task.error || 'Thất bại', side: '', tone: 'bad' };
    case 'blocked':
      return { text: task.needs?.type === 'rejected' ? 'Trưởng nhóm chưa duyệt, chờ bạn quyết định' : task.needs?.text || 'Cần bạn xử lý', side: '', tone: 'warn' };
    case 'review':
      return { text: 'Chờ bạn duyệt kết quả', side: '', tone: 'warn' };
    default:
      return { text: 'Đã bỏ qua', side: '', tone: 'muted' };
  }
}
