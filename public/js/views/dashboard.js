// Home: the whole system at a glance. What the team does now, what waits for the user, work flowing from
// the projects through the leader to the four providers, and how the last days went.
import { LANES, count, drawTimeline, drawTokens, flying, lanes, modelOf, runTip, spark, tokenUnit } from '../charts.js';
import { cls, html, raw } from '../dom.js';
import { colour, drawFlow, flow, flowTip, flyHome, litNodes, rowsOf } from '../flow.js';
import { PROVIDER, PROVIDERS, atWork, compact, fmtAgo, fmtClock, fmtDay, fmtMoney, fmtSeconds, fmtSpan, fmtWhen, modelLabel, num, one } from '../format.js';
import { glyph, icon } from '../icons.js';
import { HOUR, readBoard } from '../numbers.js';
import { heading, meterTone, providers } from '../providers.js';
import { attention, invalidate, state, ui } from '../store.js';
import { gitNotice, providerPanel } from './accounts.js';
import { asksBlock } from './asks.js';
import { giveBox } from './composer.js';
import { button, menu, segmented } from './parts.js';

/** The page plays its entrance once, the first time it is opened. */
let entering = true;
let s = null;

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const still = () => !ui.motion || reduced.matches;
const working = (p) => ['ready', 'full', 'checking', 'broken'].includes(p.state);

/** Everything this page draws, read once per render. */
function scene() {
  const board = readBoard();
  const all = providers().map((p) => ({ ...p, ghost: !p.known }));
  const team = Object.fromEntries(all.map((p) => [p.id, p]));
  return {
    ...board,
    team,
    all,
    asks: attention(),
    /** Nothing was ever given to the team: the picture shows the way in. */
    first: !state.missions.size,
    rows: rowsOf(board.projects),
  };
}

// ---------------------------------------------------------------- the sentence on top

const COUNT = ['không', 'một', 'hai', 'ba', 'bốn'];
const names = (list) => list.map((p) => p.name).join(', ');

/** The steps up to the first piece of work that are still to do, in order. */
const stepsLeft = () => [!state.workspaces.size && 'project', !s.all.some(working) && 'team', 'work'].filter(Boolean);
/** "Bước 2. …": numbered among what is left, so nobody looks for a step that is done already. */
function stepWords(step, words) {
  const left = stepsLeft();
  return left.length > 1 && left.includes(step) ? `Bước ${left.indexOf(step) + 1}. ${words}` : words;
}

/** Until when the first of the full providers takes no work. */
const opensFirst = (list) => [...list].sort((a, b) => a.until - b.until)[0];

function firstStart() {
  if (s.all.some((p) => p.state === 'checking')) return { tone: 'idle', sign: 'spinner', text: 'Đang xem máy này đã nối những bên nào', sub: 'Vài giây nữa là xong.' };
  const left = stepsLeft();
  const [project, team] = ['project', 'team'].map((step) => !left.includes(step));
  const sub = project
    ? team
      ? 'Viết việc cần làm vào ô giao việc. Trưởng nhóm chia nhỏ rồi giao cho từng bên.'
      : 'Nối một nhà cung cấp rồi giao việc.'
    : team
      ? 'Thêm một dự án rồi giao việc.'
      : 'Thêm một dự án, nối một nhà cung cấp rồi giao việc.';
  return { tone: 'idle', sign: 'route', text: `Còn ${COUNT[left.length]} bước là đội bắt đầu làm việc`, sub };
}

/** Nobody can take work: who is full until when, and what happens to the work meanwhile. */
function standstill() {
  const { mode } = state.settings.routing;
  const only = PROVIDERS.includes(mode) ? s.team[mode] : null;
  const team = only ? [only] : s.all.filter((p) => p.known);
  if (!team.length) return { tone: 'warn', sign: 'link', text: 'Chưa nối nhà cung cấp nào', sub: 'Nối ít nhất một bên ở hình dưới để đội làm việc.' };
  if (team.some((p) => ['ready', 'checking'].includes(p.state))) return null;
  const full = team.filter((p) => p.state === 'full');
  const who = team.length === 1 ? team[0].name : `Cả ${COUNT[team.length]} bên`;
  if (!full.length) return { tone: 'warn', sign: 'alert', text: `${who} ${team.length === 1 ? '' : 'đều '}chưa nhận việc được`, sub: team.map((p) => `${p.name}: ${(p.error || p.word).replace(/\.$/, '')}`).join('. ') };
  const next = opensFirst(full);
  const wait = s.held.n ? `${s.held.n} việc đang chờ, tự chạy tiếp` : 'Việc giao bây giờ sẽ chờ, rồi tự chạy';
  const other = only && s.all.find((p) => p.id !== mode && p.state === 'ready');
  return {
    tone: 'warn',
    sign: 'clock',
    text: full.length === team.length ? `${who} ${team.length === 1 ? '' : 'đều '}hết hạn mức` : `${who} đều chưa nhận việc được`,
    sub: html`${wait} lúc ${fmtWhen(next.until)} khi ${next.name} có lại.${other ? html` ${button('Giao tự động cho bên khác', 'set-mode', { kind: 'as-link', data: { mode: 'auto' } })}` : ''}`,
  };
}

/** What goes on in a mission no agent is at work for. */
const stepOf = (mission) => (mission.redoing ? 'Đang dọn thư mục để làm lại' : mission.starting ? 'Đang chuẩn bị thư mục làm việc' : 'Đang chạy lệnh kiểm tra của dự án');

function sentence() {
  const running = s.live.filter((r) => r.st === 'run');
  const need = s.asks.length;
  const needs = need ? html`, <span class="need">${need} việc cần bạn</span>` : '';
  if (s.lost) return { tone: 'bad', sign: 'alert', text: 'Mất kết nối với Workboard', sub: `Số liệu là của lúc ${fmtSeconds(s.at)}. Trang tự nối lại.` };
  if (s.first) return firstStart();
  if (running.length) {
    const where = new Set(running.map((r) => r.p)).size;
    const full = s.all.filter((p) => p.state === 'full');
    const sub = full.length
      ? `${names(full)} hết hạn mức tới ${fmtWhen(opensFirst(full).until)}${s.held.n ? `, ${s.held.n} việc đang chờ` : ', việc mới giao cho bên khác'}.`
      : `Cập nhật ${fmtSeconds(s.at)}`;
    return { tone: need ? 'warn' : 'run', sign: need ? 'bell' : 'spinner', text: html`${running.length} agent đang chạy trên ${where} dự án${needs}`, sub };
  }
  const stopped = standstill();
  if (stopped) return { ...stopped, text: html`${stopped.text}${needs}` };
  if (s.between.length) {
    const [mission, ...more] = s.between;
    return { tone: need ? 'warn' : 'run', sign: need ? 'bell' : 'spinner', text: html`${stepOf(mission)}${needs}`, sub: `${mission.title}${more.length ? ` và ${more.length} nhiệm vụ khác` : ''}.` };
  }
  const last = s.finished[0];
  return {
    tone: need ? 'warn' : 'ok',
    sign: need ? 'bell' : 'check',
    text: html`Đội đang rảnh${needs}`,
    sub: last ? `Việc gần nhất xong ${last.t >= s.today.at ? `lúc ${fmtClock(last.t)}` : fmtAgo(last.t)}: ${last.task.title}.` : 'Chưa có việc nào xong.',
  };
}

function status() {
  const { tone, sign, text, sub } = sentence();
  return html`<div class="status t-${tone}"><span class="status-sign">${icon(sign)}</span><div><h1>${text}</h1><p class="muted">${sub}</p></div></div>`;
}

// ---------------------------------------------------------------- the picture

const RUNS_SHOWN = 3;

function ring(p, size = 44) {
  const r = size / 2 - 3;
  const round = 2 * Math.PI * r;
  const part = p.state === 'full' || p.state === 'broken' ? 1 : p.state === 'ready' ? Math.min(1, (p.used || 0) / 100) : 0;
  const tone = p.state === 'broken' ? 'bad' : meterTone(p);
  const circle = (klass, style = '') => html`<circle class="${klass}" cx="${size / 2}" cy="${size / 2}" r="${r}"${style ? raw(` style="${style}"`) : ''}/>`;
  return html`<span class="${cls('ring', tone, { off: p.ghost })}" style="--v:${colour(p.id)};width:${size}px;height:${size}px"><svg viewBox="0 0 ${size} ${size}" aria-hidden="true">${circle('track')}${part ? circle('fill', `--len:${round};--at:${round * (1 - part)}`) : ''}</svg>${glyph(p.id)}</span>`;
}

/** What is left at a provider: one value and one line. */
function limitWords(p) {
  const until = (w) => (w.resetsAt ? `làm mới ${fmtWhen(w.resetsAt)}` : '');
  if (p.ghost) return { line: p.state === 'off' ? 'Đang tắt' : 'Chưa kết nối' };
  if (p.state === 'out') return { line: 'Đã đăng xuất', tone: 'warn' };
  if (p.state === 'checking') return { line: 'Đang kiểm tra' };
  if (p.state === 'full') return { value: 'Hết', line: `có lại lúc ${fmtWhen(p.until)}, sau ${fmtSpan(p.until - s.at)}`, tone: 'bad' };
  if (p.id === 'deepseek') {
    const left = (state.providers.deepseek.balance || []).find((b) => b.currency === 'USD') || state.providers.deepseek.balance?.[0];
    const money = left ? (left.currency === 'USD' ? fmtMoney(left.total) : `${one(left.total)} ${left.currency}`) : '';
    if (p.state === 'broken') return { value: money, line: left && left.total <= 0 ? 'Hết tiền, cần nạp thêm' : p.error || p.word, tone: 'bad' };
    const spent = s.today.cost.deepseek;
    return { value: money, line: spent >= 0.05 ? `hôm nay dùng ${fmtMoney(spent)}` : 'hôm nay chưa tốn gì' };
  }
  const [top, other] = p.counted;
  if (!top) return { line: 'Sẵn sàng, chưa đo hạn mức' };
  const nearly = top.percent >= 80 && heading(top, s.at).warn;
  const about = nearly ? top : other || top;
  const line = [nearly ? 'sắp hết' : other ? `${other.unit} ${other.percent}%` : '', until(about)];
  return { value: `${top.percent}%`, unit: top.unit, line: line.filter(Boolean).join(', '), tip: about.note, tone: meterTone(p) };
}

const runRow = (r) => html`<li data-key="fr-${r.id}"><button type="button" class="${cls('fr', { wait: r.st === 'wait' })}" data-action="open-attention" data-mission="${r.run.missionId}" data-task="${r.run.taskId || ''}" data-run="${r.id}">${r.st === 'wait' ? icon('shield') : icon('spinner', 's')}<span class="clip">${r.title}</span><time>${r.st === 'wait' ? 'chờ bạn' : fmtSpan(s.at - r.s)}</time></button></li>`;

function providerCard(p, i, lit) {
  const mine = s.live.filter((r) => r.v === p.id);
  const w = limitWords(p);
  const tone = w.tone ? `tone-${w.tone}` : '';
  const head = html`${ring(p)}<span class="fv-text"><b>${p.name}</b><small class="${w.tone && p.state !== 'ready' ? tone : 'muted'}" title="${w.tip || ''}">${w.line}</small></span>`;
  const value = w.value ? html`<span class="fv-value ${tone}">${w.value}${w.unit ? html`<small>${w.unit}</small>` : ''}</span>` : '';
  const way =
    p.state === 'off'
      ? button('Bật', 'enable-provider', { kind: 'small', data: { provider: p.id }, title: `Cho ${p.name} vào đội` })
      : p.ghost || p.state === 'out'
        ? html`<a class="btn small" href="#/settings/connect">${p.ghost ? 'Kết nối' : 'Đăng nhập'}</a>`
        : '';
  return html`<li class="${cls('fv', { ghost: p.ghost, lit })}" data-key="fv-${p.id}" data-v="${p.id}">
    ${way ? html`<div class="fv-head">${head}${way}</div>` : menu(`card-${p.id}`, html`${head}${value}`, () => providerPanel(p.id), { kind: 'fv-head', klass: `fv-pop${i > 1 ? ' up' : ''}` })}
    ${mine.length ? html`<ul class="fv-runs">${mine.slice(0, RUNS_SHOWN).map(runRow)}${mine.length > RUNS_SHOWN ? html`<li class="fr muted" data-key="more"><span></span>và ${mine.length - RUNS_SHOWN} việc nữa</li>` : ''}</ul>` : ''}</li>`;
}

const busyWords = (row) => (row.live ? html`<i class="${cls('live-dot', { wait: row.live === row.waits })}"></i><span>${atWork(row.live, row.waits).map((words, i) => (i ? html`<span class="also">, ${words}</span>` : words))}</span>` : row.n ? `${num(row.n)} việc trong 7 ngày` : 'chưa có việc trong 7 ngày');

function projectNode(row, lit) {
  const inside = html`<span class="fp-name clip" title="${row.name}">${row.name}</span><small class="${row.live ? '' : 'muted'}">${busyWords(row)}</small>`;
  const klass = cls('fp', { lit, flash: flow.flash.has(row.id) });
  if (row.id !== 'more') return html`<li data-key="fp-${row.id}"><a class="${klass}" data-p="${row.id}" href="#/w/${row.id}">${inside}</a></li>`;
  return html`<li data-key="fp-more" class="fp-more">${menu('card-more', html`<span class="${klass}" data-p="more">${inside}</span>`, () => row.rest.map((r) => html`<a class="opt" data-key="mo-${r.id}" href="#/w/${r.id}">${icon('folder')}<span class="text"><span>${r.name}</span><small>${busyWords(r)}</small></span></a>`), { kind: 'fp-open', klass: 'left up more-pop' })}</li>`;
}

/** One arc for every agent at work, in its provider's colour; amber while it waits for the user. */
function arcs() {
  const r = 74;
  const round = 2 * Math.PI * r;
  if (!s.live.length) return html`<circle class="idle" cx="80" cy="80" r="${r}"/>`;
  const list = PROVIDERS.flatMap((v) => s.live.filter((q) => q.v === v));
  const slot = round / list.length;
  const gap = list.length > 1 ? 10 : 0;
  return list.map((q, i) => html`<circle cx="80" cy="80" r="${r}" class="${q.st === 'wait' ? 'wait' : ''}" style="stroke:${q.st === 'wait' ? 'var(--meter-warn)' : colour(q.v)};stroke-dasharray:${slot - gap} ${round};stroke-dashoffset:${-slot * i}"/>`);
}

/** The model that leads: the leader seat at the first provider that would get the work. */
function leaderName() {
  const { mode, order = PROVIDERS } = state.settings.routing;
  const only = PROVIDERS.includes(mode) ? mode : null;
  const id = only || order.find((v) => s.team[v]?.state === 'ready') || order.find((v) => s.team[v]?.known);
  return id ? modelLabel(state.settings, id, state.settings.team.leader[id]) : 'chờ kết nối';
}

function hub() {
  const n = s.live.filter((r) => r.st === 'run').length;
  const next = !n && s.between[0];
  const word = n ? 'agent đang chạy' : next ? (next.status === 'verifying' ? 'đang kiểm tra' : 'đang chuẩn bị') : s.held.n ? `${s.held.n} việc chờ` : 'đang rảnh';
  return html`<div class="hub"><svg class="${cls('hub-ring', { on: n && !s.lost })}" viewBox="0 0 160 160" aria-hidden="true">${arcs()}</svg>
    <div class="hub-core">${n ? html`<b data-num="live" data-static="live" data-key="n"></b>` : icon(next ? 'spinner' : s.held.n ? 'clock' : 'route', 'l')}<span>${word}</span></div>
    <p class="hub-name">${s.first ? stepWords('work', 'Giao việc đầu tiên') : html`Trưởng nhóm<br /><span class="muted">${leaderName()}</span>`}</p></div>`;
}

function picture() {
  const lit = litNodes(s);
  const add = html`<li class="fp ghost" data-p="add" data-key="fp-add">${button('Thêm dự án', 'add-workspace', { iconName: 'plus' })}<small class="muted">${stepWords('project', 'Chọn thư mục mã nguồn trên máy.')}</small></li>`;
  return html`<div class="${cls('flow', { 'first-time': s.first, focused: lit })}" data-key="flow"${tall.px ? raw(` style="min-height:${tall.px}px"`) : ''}>
      <div class="flow-links" data-static="1" aria-hidden="true"></div><canvas class="flow-dots" data-static="1" aria-hidden="true"></canvas>
      <ol class="flow-left">${s.rows.length ? s.rows.map((row) => projectNode(row, lit?.p.has(row.id))) : add}</ol>
      ${hub()}
      <ol class="flow-right">${s.first && stepsLeft().includes('team') ? html`<li class="step-word" data-key="step">${stepWords('team', 'Nối ít nhất một bên')}</li>` : ''}${s.all.map((p, i) => providerCard(p, i, lit?.v.has(p.id)))}</ol>
    </div>
    ${s.live.length ? html`<ul class="flow-list" data-key="flow-list">${s.live.map(runRow)}</ul>` : ''}`;
}

// ---------------------------------------------------------------- four numbers

const cell = (label, name, sub, values, { unit = '', good = false } = {}) => html`<div class="num" data-key="num-${name}"><span class="num-label">${label}</span><span class="num-value"><span data-num="${name}" data-static="${name}"></span>${unit}</span><span class="${cls('num-sub', { good })}">${sub}</span>${spark(values)}</div>`;

/** What today would have cost, said only as far as it is known: Google and ChatGPT plans give no price. */
function priceLine({ cost, runs }) {
  const { claude, deepseek } = cost;
  if (claude >= 0.05) return `riêng Claude bằng ${fmtMoney(claude)} theo giá API`;
  if (deepseek >= 0.05) return `đã trả DeepSeek ${fmtMoney(deepseek)}`;
  return runs ? `trong ${num(runs)} lượt chạy` : 'chưa có lượt chạy nào';
}

function numbers() {
  const { today, days } = s;
  const more = today.done - s.yesterdayByNow;
  const lines = today.add + today.del;
  const compared = !more ? 'bằng giờ này hôm qua' : html`${icon(more > 0 ? 'up' : 'down', 's')}${more > 0 ? 'hơn' : 'kém'} giờ này hôm qua ${num(Math.abs(more))} việc`;
  return html`<div class="nums">
    ${cell('Việc xong hôm nay', 'done', compared, days.map((d) => d.done), { good: more > 0 })}
    ${cell('Làm song song', 'times', today.clock ? `${fmtSpan(today.agent)} việc trong ${fmtSpan(today.clock)}` : 'hôm nay chưa có việc chạy', days.map((d) => (d.clock ? d.agent / d.clock : 0)), { unit: ' lần' })}
    ${cell('Dòng mã đã đổi', 'lines', lines || !today.files ? `+${num(today.add)} −${num(today.del)}` : `${num(today.files)} tệp, chưa đếm được dòng`, days.map((d) => d.add + d.del))}
    ${cell('Token hôm nay', 'tokens', priceLine(today), days.map((d) => d.total))}
  </div>`;
}
const values = () => ({
  live: [s.live.filter((r) => r.st === 'run').length, num],
  done: [s.today.done, num],
  times: [s.today.clock ? s.today.agent / s.today.clock : 0, one],
  lines: [s.today.add + s.today.del, num],
  tokens: [s.today.total, compact],
});

// ---------------------------------------------------------------- the charts

const isTable = (id) => ui.open.has(`home:${id}`);
/** @param words  how many columns hold words, on the left; the rest are numbers, on the right */
const table = (head, rows, words = 1) => html`<div class="tbl" tabindex="0"><table><thead><tr>${head.map((h, i) => html`<th scope="col" class="${i >= words ? 'n' : ''}">${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.map((c, i) => html`<td class="${i >= words ? 'n' : ''}">${c}</td>`)}</tr>`)}</tbody></table></div>`;

function block(title, hint, body, { right = '', id = '', klass = '' } = {}) {
  const asTable = id && isTable(id);
  const words = asTable ? 'Xem dạng biểu đồ' : 'Xem dạng bảng';
  return html`<section class="${cls('block', klass)}" data-key="block-${title}">
    <header><h2>${title}</h2>${hint ? html`<span class="hint">${hint}</span>` : ''}<span class="grow"></span>${right}${id ? button('', 'open-part', { kind: 'ghost small', iconName: asTable ? 'chart' : 'list', title: words, data: { part: `home:${id}` } }) : ''}</header>
    ${body}
  </section>`;
}

const HOURS = [[1, '1 giờ'], [3, '3 giờ'], [6, '6 giờ'], [24, '24 giờ']];

function timeline() {
  const groups = lanes(s, ui.hours);
  const rest = groups.length - LANES;
  const all = ui.open.has('home:lanes');
  const rows = () =>
    s.runs
      .filter((r) => r.work && (r.e ?? s.at) > s.at - ui.hours * HOUR)
      .sort((a, b) => b.s - a.s)
      .map((r) => [r.title, state.workspaces.get(r.p)?.name || '', modelOf(r), fmtClock(r.s), r.e ? fmtSpan(r.e - r.s) : `${fmtSpan(s.at - r.s)}, đang chạy`]);
  return block(
    'Việc chạy lúc nào',
    'Vạch xám là lúc trưởng nhóm chia việc và soát lại',
    isTable('time')
      ? table(['Việc', 'Dự án', 'Model', 'Bắt đầu', 'Kéo dài'], rows(), 3)
      : html`<div class="tl" data-key="tl" data-draw="time" data-static="time" role="group" aria-label="Các việc đã chạy, theo giờ"></div>
        ${rest > 0 ? button(all ? 'Thu gọn' : `Xem thêm ${rest} dự án`, 'open-part', { kind: 'ghost small', data: { part: 'home:lanes' } }) : ''}`,
    { id: 'time', right: segmented(HOURS, ui.hours, 'set-hours', {}, { small: true }) },
  );
}

const legend = () => html`<ul class="legend">${PROVIDERS.map((v) => html`<li><i style="background:${colour(v)}"></i>${PROVIDER[v]}</li>`)}</ul>`;

function tokens() {
  const rows = () => [...s.days].reverse().map((d) => [fmtDay(d.at), ...PROVIDERS.map((v) => compact(d.tok[v])), compact(d.total)]);
  return block(
    'Token mỗi ngày',
    `${tokenUnit(s.days).word} token, 14 ngày`,
    isTable('tokens') ? table(['Ngày', ...PROVIDERS.map((v) => PROVIDER[v]), 'Cộng'], rows()) : html`<div class="chart" data-key="chart" data-draw="tokens" data-static="tokens"></div>`,
    { id: 'tokens', right: legend(), klass: 'tokens' },
  );
}

function rates() {
  const body = s.rates.length
    ? html`<ul class="rates">${s.rates.map((r, i) => html`<li data-key="rate-${r.model}" style="--i:${i}" title="${num(r.ok)} trong ${num(r.n)} việc đạt ngay lần soát đầu"><span class="who">${glyph(r.v)}<span>${modelLabel(state.settings, r.v, r.model)}</span></span><span class="rate"><i style="width:${r.rate * 100}%"></i></span><b>${Math.round(r.rate * 100)}%</b><small class="muted">${num(r.n)} việc</small></li>`)}</ul>`
    : html`<p class="block-empty muted">Chưa có việc nào được trưởng nhóm soát trong 14 ngày qua.</p>`;
  return block('Đạt ngay lần soát đầu', '14 ngày', body);
}

// ---------------------------------------------------------------- the page

export function dashboard() {
  s = scene();
  const motion = button('', 'toggle-motion', { kind: 'ghost small', iconName: ui.motion ? 'pause' : 'play', title: ui.motion ? 'Dừng chuyển động trên trang này' : 'Bật lại chuyển động' });
  return html`<div class="${cls('dash', { enter: entering && !still(), stale: s.lost })}" data-motion="${still() ? 'off' : 'on'}">
    <div class="top-row" data-key="top">${status()}${s.rows.length ? giveBox() : ''}</div>
    ${gitNotice()}${asksBlock(s.asks, 'home:asks')}
    <section class="block hero" data-key="hero">
      ${s.first ? '' : html`<header><h2>Hệ thống lúc này</h2><span class="hint">Dải dày mỏng theo số việc trong 7 ngày. Chấm đang chạy là việc đang làm.</span><span class="grow"></span>${reduced.matches ? '' : motion}</header>`}
      ${picture()}${s.first ? '' : numbers()}
    </section>
    ${s.first ? '' : html`${timeline()}<div class="two" data-key="two">${tokens()}${rates()}</div>`}
  </div>`;
}

/** The picture keeps the height it has had, so the page does not jump each time work starts or ends. */
const tall = { at: 0, px: 0, busy: 0 };
function steady(box) {
  if (s.live.length) tall.busy = Date.now();
  // Once the team has rested for a while the picture may be small again.
  if (tall.at !== innerWidth || Date.now() - tall.busy > 60_000) {
    Object.assign(tall, { at: innerWidth, px: 0 });
    box.style.minHeight = '';
  }
  tall.px = Math.max(tall.px, box.offsetHeight);
}

/** Task states at the last draw, to see which ones have just come home. */
let before = null;
function homecoming() {
  const now = new Map([...state.tasks.values()].map((t) => [t.id, t.status]));
  const home = before ? [...now].filter(([id, st]) => st === 'done' && before.has(id) && before.get(id) !== 'done').slice(0, 4) : [];
  before = now;
  for (const [id] of home) {
    const task = state.tasks.get(id);
    flying.n += 1;
    flyHome({ p: task.workspaceId, v: task.route?.provider }, () => {
      flying.n = Math.max(0, flying.n - 1);
      invalidate();
    });
  }
}

/** After each render: measure where things stand, then draw the ribbons, the charts and the numbers. */
export function drawDashboard() {
  const root = document.querySelector('.dash');
  if (!root) {
    // Away from this page nothing flies, and what finishes meanwhile is not played on return.
    before = null;
    flying.n = 0;
    flow.focus = null;
    return;
  }
  const box = root.querySelector('.flow');
  const quiet = still() || s.lost;
  steady(box);
  drawFlow(box, s, { still: quiet });
  homecoming();
  for (const el of root.querySelectorAll('[data-draw]')) {
    if (el.dataset.draw === 'time') drawTimeline(el, s, { hours: ui.hours, all: ui.open.has('home:lanes') });
    else drawTokens(el, s);
  }
  count(root, values(), { still: quiet, first: entering });
  if (entering) {
    setTimeout(() => {
      entering = false;
      invalidate();
    }, 1700);
  }
  box.closest('.hero').tip = (target) => {
    const id = target.closest('.fr[data-run]')?.dataset.run;
    const run = id && s.live.find((r) => r.id === id);
    return run ? runTip(s, run) : flowTip(target);
  };
}

// Quota times and the edge of the timeline move on when nothing runs, too.
setInterval(() => {
  if (s && ui.route.name === 'home' && !document.hidden && !s.live.length) invalidate();
}, 10_000);
