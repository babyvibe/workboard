// What happened in one run, in the order it happened: what the agent said, the steps it took, what it
// asked to be allowed. Steps that follow each other are folded into one line, so its words stand out.
import { cls, html, raw } from '../dom.js';
import { LIMIT_KIND, RUN_KIND, RUN_STATUS, commandOf, fmtDuration, fmtMoney, fmtSeconds, fmtTokens, fmtWhen, modelLabel, num, plainText, short, usageTotal } from '../format.js';
import { icon } from '../icons.js';
import { isVi, t } from '../i18n.js';
import { rich } from '../rich.js';
import { isLive, state, ui } from '../store.js';
import { PRICED, button, elapsed, meter, select, who } from './parts.js';

const SIGN = { read: 'read', edit: 'edit', run: 'terminal', search: 'search', agent: 'agent', web: 'web', plan: 'list' };
/** Entries drawn at first; the older ones are a click away. */
const ROWS = 400;
/** How many of the newest steps stand open while the run goes on. */
const LAST = 3;

/** The last line of an agent tells the dispatcher how it ended; it is not for reading. */
const STATUS_LINE = /\n*^[ \t>*_`#-]*STATUS\s*:\s*(DONE|BLOCKED|NEEDS_INPUT)\b[^\n]*$/im;
const said = (text) => String(text || '').replace(STATUS_LINE, '').trim() || String(text || '');

// ---------------------------------------------------------------- one entry

/** What a step was given, without what its line says already. */
export function given(event) {
  const detail = event.detail || '';
  if (commandOf(event.label) === detail) return '';
  if (event.kind === 'edit' || detail[0] !== '{') return detail;
  try {
    const { file_path, notebook_path, path, ...rest } = JSON.parse(detail);
    return Object.entries(rest)
      .map(([name, value]) => `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join('\n');
  } catch {
    return detail;
  }
}

const at = (event) => raw(` data-key="e${event.i}" title="${fmtSeconds(event.t)}"`);

function step(event, end, live) {
  const failed = Boolean(end && !end.ok);
  const sign = failed ? icon('x') : !end && live ? icon('spinner') : '';
  const count = typeof end?.added === 'number' ? html`<span class="lg-count"><span class="add">+${num(end.added)}</span> <span class="del">−${num(end.removed)}</span></span>` : '';
  const head = html`${icon(SIGN[event.kind] || 'dot')}<span class="clip" title="${event.label}">${event.label}</span>${count}${sign}`;
  const [input, output] = [given(event), end?.text || ''];
  const klass = cls('lg-step', { bad: failed, sub: event.parent, now: !end && live });
  if (!input && !output) return html`<div class="${klass}"${at(event)}>${head}</div>`;
  return html`<details class="${klass}"${at(event)}><summary>${head}</summary>${input ? html`<pre class="out">${input}</pre>` : ''}${output ? html`<pre class="out">${output}</pre>` : ''}</details>`;
}

const thought = (event) =>
  html`<details class="${cls('lg-step think', { sub: event.parent })}"${at(event)}><summary>${icon('dot')}<span class="clip">${short(event.text.split('\n')[0], 120)}</span></summary><div class="lg-think">${event.text}</div></details>`;

/** What was asked to be allowed and what became of it. */
function asked(event, answer, pending) {
  const [sign, words] = pending
    ? ['shield', t('Waiting for your approval', 'Đang chờ bạn cho phép')]
    : answer
      ? answer.allow
        ? ['check', t('Allowed', 'Đã cho phép')]
        : ['x', t('Denied', 'Đã từ chối')]
      : ['minus', t('Requested permission', 'Đã xin phép')];
  return html`<div class="${cls('lg-ask', { wait: pending })}"${at(event)}>${icon(sign)}<span>${words}${answer?.by === 'policy' ? t(' by project rule', ' theo quy tắc của dự án') : ''}: <code>${commandOf(event.label)}</code></span></div>`;
}

const note = (event, sign, text) => html`<p class="lg-note"${at(event)}>${icon(sign, 's')}<span>${text}</span></p>`;

function limitWords({ rateLimitType, utilization, status } = {}) {
  const used = typeof utilization === 'number' ? t(`${Math.round(utilization * 100)}% used`, `đã dùng ${Math.round(utilization * 100)}%`) : t('nearly reached', 'đang gần hết');
  const kind = LIMIT_KIND[rateLimitType] || rateLimitType || t('general', 'chung');
  return t(`Claude limit (${kind}): ${status === 'rejected' ? 'reached' : used}`, `Hạn mức Claude (${kind}): ${status === 'rejected' ? 'đã hết' : used}`);
}

function entry(event, { answers, run, live, first }) {
  const { k } = event;
  if (k === 'say') return html`<div class="${cls('lg-say', { sub: event.parent })}"${at(event)}>${rich(said(event.text))}</div>`;
  if (k === 'user') return html`<div class="lg-you"${at(event)}><p>${plainText(event.text)}</p></div>`;
  if (k === 'init')
    return note(
      event,
      'play',
      html`${first ? t('Started', 'Bắt đầu') : t('Resumed session', 'Làm tiếp trong phiên cũ')} ${t('with', 'với')} ${modelLabel(state.settings, run.provider, event.model)}${event.tools ? t(`, ${event.tools} ${event.tools === 1 ? 'tool' : 'tools'}`, `, ${event.tools} công cụ`) : ''}${event.mcp?.length ? t(`, ${event.mcp.length} MCP ${event.mcp.length === 1 ? 'server' : 'servers'}`, `, ${event.mcp.length} máy chủ MCP`) : ''}`,
    );
  if (k === 'perm') return asked(event, answers.get(event.requestId), live && run.pendingPermission?.requestId === event.requestId);
  if (k === 'limit') return note(event, 'gauge', limitWords(event.info));
  if (k === 'result') {
    const facts = [
      event.ms ? t(`in ${fmtDuration(event.ms)}`, `sau ${fmtDuration(event.ms)}`) : '',
      event.turns ? t(`${event.turns} ${event.turns === 1 ? 'step' : 'steps'}`, `${event.turns} bước`) : '',
    ]
      .filter(Boolean)
      .join(', ');
    if (event.ok) return note(event, 'check', t(`Run finished ${facts}`, `Hết lượt ${facts}`).trim());
    return html`<div class="lg-end bad"${at(event)}><p>${icon('alert')}<b>${t(`Run failed ${facts}`, `Lượt này lỗi ${facts}`).trim()}</b></p>${event.text ? html`<pre class="out">${short(event.text, 1200)}</pre>` : ''}</div>`;
  }
  return note(event, 'dot', event.text || '');
}

// ---------------------------------------------------------------- steps in a row

const COUNTED = [
  ['read', (n) => t(`read ${n} ${n === 1 ? 'file' : 'files'}`, `đọc ${n} tệp`)],
  ['search', (n) => t(`searched ${n} ${n === 1 ? 'time' : 'times'}`, `tìm ${n} lần`)],
  ['edit', (n) => t(`edited ${n} ${n === 1 ? 'file' : 'files'}`, `sửa ${n} tệp`)],
  ['run', (n) => t(`ran ${n} ${n === 1 ? 'command' : 'commands'}`, `chạy ${n} lệnh`)],
  ['web', (n) => t(`checked web ${n} ${n === 1 ? 'time' : 'times'}`, `tra web ${n} lần`)],
  ['agent', (n) => t(`delegated ${n} ${n === 1 ? 'subtask' : 'subtasks'}`, `giao ${n} việc con`)],
  ['other', (n) => t(`${n} other ${n === 1 ? 'action' : 'actions'}`, `${n} thao tác khác`)],
];

/** Folded steps in words: "Read 8 files, edited 2 files, ran 3 commands". A file counts once however often it is opened. */
function summary(steps, ends) {
  const tools = steps.filter((e) => e.k === 'tool');
  const kinds = new Map();
  for (const e of tools) {
    const kind = COUNTED.some(([name]) => name === e.kind) ? e.kind : e.kind === 'plan' ? '' : 'other';
    if (!kind) continue;
    if (!kinds.has(kind)) kinds.set(kind, new Set());
    kinds.get(kind).add(['read', 'edit'].includes(kind) ? e.label.replace(/^\S+ /, '') : e.i);
  }
  const words = COUNTED.filter(([kind]) => kinds.has(kind)).map(([kind, say]) => say(kinds.get(kind).size));
  const text = words.join(', ') || (tools.length ? t('Updated task list', 'Sắp lại danh sách bước') : t('Thinking', 'Suy nghĩ'));
  const failed = tools.filter((e) => ends.get(e.id)?.ok === false).length;
  return html`<span class="clip">${text[0].toUpperCase()}${text.slice(1)}</span>${failed ? html`<span class="lg-count">${t(`${failed} failed`, `${failed} bước lỗi`)}</span>` : ''}`;
}

/** An entry is written out once for as long as what it says stays the same. */
const drawn = new WeakMap();
function once(event, token, draw) {
  const full = `${isVi() ? 'vi' : 'en'}|${token}`;
  const before = drawn.get(event);
  if (before?.token === full) return before.markup;
  const markup = draw();
  drawn.set(event, { token: full, markup });
  return markup;
}

function rows(run, all) {
  const events = all.length > ROWS && !ui.open.has(`log:${run.id}`) ? all.slice(-ROWS) : all;
  const live = isLive(run);
  const ends = new Map();
  const answers = new Map();
  for (const e of all) {
    if (e.k === 'tool_end') ends.set(e.id, e);
    else if (e.k === 'perm_end') answers.set(e.requestId, e);
  }
  const start = all.find((e) => e.k === 'init');
  const one = (e) => {
    const end = e.k === 'tool' ? ends.get(e.id) : null;
    if (e.k === 'tool') return once(e, `${end?.i || ''}|${!end && live}`, () => step(e, end, live));
    if (e.k === 'think') return once(e, '', () => thought(e));
    const pending = live && run.pendingPermission?.requestId === e.requestId;
    return once(e, `${answers.get(e.requestId)?.i || ''}|${e.k === 'perm' && pending}`, () => entry(e, { answers, run, live, first: e === start }));
  };
  // Steps, what was thought between them and what was simply allowed go together; anything else stands by itself.
  const groups = [];
  for (const e of events) {
    if (e.k === 'tool_end' || e.k === 'perm_end') continue;
    const folds = e.k === 'tool' || e.k === 'think' || (e.k === 'perm' && answers.get(e.requestId)?.allow);
    if (!folds) groups.push(e);
    else if (Array.isArray(groups.at(-1))) groups.at(-1).push(e);
    else groups.push([e]);
  }
  const older = all.length - events.length;
  return html`${older ? html`<p class="lg-older" data-key="older">${button(t(`Show ${num(older)} older entries`, `Xem ${num(older)} dòng cũ hơn`), 'open-part', { kind: 'ghost small', data: { part: `log:${run.id}` } })}</p>` : ''}
    ${groups.map((g, i) => {
      if (!Array.isArray(g)) return one(g);
      const open = live && i === groups.length - 1 ? LAST : 0;
      const folded = g.slice(0, Math.max(0, g.length - open));
      if (folded.length < 3) return g.map(one);
      return html`<details class="lg-steps" data-key="s${g[0].i}"><summary>${icon('chevron', 's')}${summary(folded, ends)}</summary>${folded.map(one)}</details>${g.slice(folded.length).map(one)}`;
    })}`;
}

/**
 * The log of a run. It is drawn again only when something was added to it: a long one stays cheap although
 * the page draws itself every second.
 */
export function runLog(run) {
  const known = state.events.get(run.id);
  const live = isLive(run);
  const all = known?.list || [];
  const token = [isVi() ? 'vi' : 'en', run.id, known?.loaded ? all.length : -1, live, run.pendingPermission?.requestId || '', ui.open.has(`log:${run.id}`)].join('|');
  const there = document.getElementById('log');
  const same = there?.getAttribute('data-static') === token && !there.closest('[data-leaving]');
  const body = () => {
    if (!known?.loaded) return html`<p class="empty">${t('Loading log…', 'Đang tải diễn biến…')}</p>`;
    if (!all.length) return html`<p class="empty">${live ? t('Agent is starting up…', 'Agent đang khởi động…') : t('No log entries were kept for this run.', 'Lượt chạy này không còn diễn biến nào được giữ lại.')}</p>`;
    return rows(run, all);
  };
  return html`<div class="log" id="log" data-run="${run.id}" data-static="${token}">${same ? '' : body()}</div>`;
}

// ---------------------------------------------------------------- the run itself

/** What a run was for, in a few words. */
export function purpose(run) {
  const round = run.round > 1 ? t(` #${run.round}`, ` lần ${run.round}`) : '';
  if (run.kind !== 'task') return `${RUN_KIND[run.kind] || t('Leader', 'Trưởng nhóm')}${round}`;
  return run.resolving
    ? t('Merge both sides', 'Gộp hai bên')
    : run.fixing
      ? t('Fix from feedback', 'Sửa theo yêu cầu')
      : run.seeded
        ? t('Continue Claude session', 'Làm tiếp phiên Claude')
        : run.resumed
          ? t('Continue', 'Làm tiếp')
          : t('Work', 'Làm việc');
}

/** The Google or ChatGPT account a run used, told when there are several to tell apart. */
function accountOf(run) {
  const all = state.providers?.[run.provider]?.accounts || [];
  const account = all.length > 1 ? all.find((a) => a.id === run.account) : null;
  return account ? html`<span title="${account.email || ''}">${account.name}</span>` : '';
}

/** The agent's own list: where it is, and all of it on a click. */
function ownList(run) {
  const list = run.todos || [];
  if (!list.length) return '';
  const done = list.filter((item) => item.status === 'done').length;
  const now = list.find((item) => item.status === 'doing') || list.find((item) => item.status !== 'done');
  return html`<details class="lg-list" data-key="list-${run.id}">
    <summary>${icon('chevron', 's')}<span class="clip" title="${t('Agent’s own checklist', 'Danh sách bước agent tự đặt ra')}">${now ? now.text : t('Completed all planned steps', 'Đã xong mọi bước tự đặt ra')}</span><span class="small muted">${t(`${done}/${list.length} steps`, `${done}/${list.length} bước`)}</span>${meter((done / list.length) * 100, done === list.length ? 'ok' : '', { thin: true, label: t(`${done} of ${list.length} steps done`, `${done} trên ${list.length} bước đã xong`) })}</summary>
    <ol>${list.map((item) => html`<li class="is-${item.status}">${icon({ done: 'check', doing: isLive(run) ? 'spinner' : 'dot' }[item.status] || 'dot', 's')}<span>${item.text}</span></li>`)}</ol>
  </details>`;
}

/**
 * @param change  the action that shows another of the runs
 * @param told    the model named above the bar already: it is said again only where the run had another one
 */
export function runBar(runs, run, change, told = null) {
  const u = run.usage || {};
  const fresh = usageTotal(u) - (u.cacheRead || 0);
  const used = t(
    `Fresh input ${fmtTokens(u.in)}, cache write ${fmtTokens(u.cacheWrite)}, output ${fmtTokens(u.out)}. Cache read ${fmtTokens(u.cacheRead)} at a fraction of the price. ${PRICED[run.provider] || ''}`,
    `Đầu vào mới ${fmtTokens(u.in)}, ghi cache ${fmtTokens(u.cacheWrite)}, đầu ra ${fmtTokens(u.out)}. Đọc lại từ cache ${fmtTokens(u.cacheRead)}, giá bằng một phần nhỏ. ${PRICED[run.provider] || ''}`,
  );
  const model = (r) => modelLabel(state.settings, r.provider, r.model);
  const same = told && ['provider', 'model', 'effort'].every((k) => (told[k] || '') === (run[k] || '')) && (!run.actualModel || run.actualModel === run.model);
  return html`<div class="lg-bar" data-key="bar">
    ${runs.length > 1
      ? select('run', runs.map((r, i) => ({ value: r.id, label: t(`Run ${i + 1}: ${purpose(r)}, ${model(r)}, ${(RUN_STATUS[r.status] || r.status).toLowerCase()} ${fmtWhen(r.startedAt)}`, `Lượt ${i + 1}: ${purpose(r)}, ${model(r)}, ${(RUN_STATUS[r.status] || r.status).toLowerCase()} ${fmtWhen(r.startedAt)}`) })), run.id, { change, klass: 'small wide', label: t('Run', 'Lượt chạy') })
      : ''}
    <p class="lg-facts">${same ? '' : who(run.provider, run.model, { effort: run.effort, title: run.actualModel && run.actualModel !== run.model ? t(`Model responded: ${run.actualModel}`, `Model trả lời: ${run.actualModel}`) : '' })}${accountOf(run)}<span>${isLive(run) ? icon('spinner', 's') : ''}${RUN_STATUS[run.status] || run.status}, ${elapsed(run)}</span>${usageTotal(u) ? html`<span title="${used}">${fmtTokens(fresh)} ${t('tokens', 'token')}${u.cacheRead ? ` + ${fmtTokens(u.cacheRead)} cache` : ''}${run.costUsd ? ` · ${run.provider === 'claude' ? '≈ ' : ''}${fmtMoney(run.costUsd)}` : ''}</span>` : ''}</p>
    ${ownList(run)}
  </div>`;
}

/** Why this model, as the first line of the log. */
export const why = (reasons) => (reasons?.length ? html`<p class="lg-note" data-key="why">${icon('route', 's')}<span>${reasons.join('. ')}</span></p>` : '');
