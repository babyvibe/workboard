// The charts of the home page, drawn to the size of the box they stand in: tokens a day, and what ran when.
// Each box is left alone by the page's own redraws (data-static) and drawn again only when it must be.
import { cls, html, morph, raw } from './dom.js';
import { colour } from './flow.js';
import { PROVIDER, PROVIDERS, atWork, commandOf, compact, fmtClock, fmtDay, fmtSpan, modelLabel, num } from './format.js';
import { isVi, lang, t } from './i18n.js';
import { glyph, icon } from './icons.js';
import { HOUR, MIN } from './numbers.js';
import { state } from './store.js';

/** Draw into a box when what it shows, or the room it has, changed. */
function redraw(el, key, draw) {
  const now = `${el.clientWidth}x${el.clientHeight}|${key}`;
  if (el.drawn === now) return;
  morph(el, draw());
  el.drawn = `${el.clientWidth}x${el.clientHeight}|${key}`;
}

// ---------------------------------------------------------------- tokens a day, stacked by provider

const twoVi = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 });
const twoEn = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const two = (n) => (isVi() ? twoVi : twoEn).format(n);
const most = (days) => Math.max(...days.map((d) => d.total));
/** What the token chart counts in: millions, or thousands on a board that has used little. */
export const tokenUnit = (days) => (most(days) >= 1e6 ? { word: t('M', 'triệu'), size: 1e6 } : { word: t('K', 'nghìn'), size: 1e3 });

/** Round steps up to `max`, five at most. */
function ticksTo(max) {
  const size = 10 ** Math.floor(Math.log10(max / 5));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * size).find((n) => max / n <= 5);
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}

export function drawTokens(el, s) {
  const { days } = s;
  redraw(el, `${lang()}|${JSON.stringify(days.map((d) => [d.at, d.tok]))}`, () => {
    const W = el.clientWidth;
    const H = el.clientHeight;
    const pad = { l: 36, r: 4, t: 12, b: 24 };
    const unit = tokenUnit(days).size;
    const ticks = ticksTo(Math.max(most(days) / unit, 1)).map((n) => n * unit);
    const top = ticks.at(-1);
    const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
    const slot = (W - pad.l - pad.r) / days.length;
    const bar = Math.min(24, slot * 0.62);
    const every = slot < 22 ? 3 : slot < 40 ? 2 : 1;
    const wide = slot > 46;
    const columns = days.map((d, i) => {
      const x = pad.l + slot * i + (slot - bar) / 2;
      const last = i === days.length - 1;
      const parts = PROVIDERS.filter((v) => d.tok[v]);
      let base = 0;
      const marks = parts.map((v, n) => {
        const from = y(base);
        base += d.tok[v];
        const h = Math.max(1, from - y(base) - (n ? 2 : 0));
        const r = n === parts.length - 1 ? Math.min(4, h) : 0;
        return html`<path fill="${colour(v)}" d="M${x},${y(base) + h}V${y(base) + r}q0,${-r} ${r},${-r}h${bar - 2 * r}q${r},0 ${r},${r}V${y(base) + h}z"/>`;
      });
      const label = last
        ? html`<text class="axis on" x="${wide ? x + bar / 2 : W - pad.r}" y="${H - 6}" text-anchor="${wide ? 'middle' : 'end'}">${t('today', 'hôm nay')}</text>`
        : i % every === (days.length - 1) % every && (wide || x + bar / 2 < W - 84)
          ? html`<text class="axis" x="${x + bar / 2}" y="${H - 6}" text-anchor="middle">${fmtDay(d.at)}</text>`
          : '';
      return html`<g class="col" data-key="d${d.at}" data-day="${i}" tabindex="0" role="img" aria-label="${fmtDay(d.at)}: ${compact(d.total)} ${t('tokens', 'token')}, ${num(d.done)} ${t(d.done === 1 ? 'task done' : 'tasks done', 'việc xong')}">
        <rect class="hit" x="${pad.l + slot * i}" y="${pad.t}" width="${slot}" height="${H - pad.t}"/>
        <g class="grow-up" style="--i:${i};transform-origin:0 ${y(0)}px">${marks}</g>${label}</g>`;
    });
    return html`<svg width="${W}" height="${H}" role="group" aria-label="${t('Tokens per day, last 14 days', 'Token mỗi ngày, 14 ngày gần nhất')}">
      ${ticks.map((tk) => html`<line class="grid${tk ? '' : ' base'}" x1="${pad.l}" x2="${W - pad.r}" y1="${y(tk)}" y2="${y(tk)}"/><text class="axis" x="${pad.l - 8}" y="${y(tk) + 4}" text-anchor="end">${two(tk / unit)}</text>`)}
      ${columns}</svg>`;
  });
  el.tip = (target) => {
    const d = days[target.closest?.('[data-day]')?.dataset.day];
    if (!d) return '';
    return html`<b>${fmtDay(d.at)}</b><span>${compact(d.total)} ${t('tokens', 'token')}, ${num(d.done)} ${t(d.done === 1 ? 'task done' : 'tasks done', 'việc xong')}</span>${[...PROVIDERS].reverse().filter((v) => d.tok[v]).map((v) => html`<span class="tip-row"><i style="background:${colour(v)}"></i><b>${compact(d.tok[v])}</b><span>${PROVIDER[v]}</span></span>`)}`;
  };
}

// ---------------------------------------------------------------- what ran when

const EVERY = { wide: { 1: 10, 3: 30, 6: 60, 24: 240 }, narrow: { 1: 20, 3: 60, 6: 120, 24: 480 } };
const ROW = 28;
/** Lanes shown before the rest is folded away. */
export const LANES = 5;

const projectOf = (r) => state.workspaces.get(r.p)?.name || t('Deleted project', 'Dự án đã xoá');
export const modelOf = (r) => modelLabel(state.settings, r.v, r.model);

/** The runs of the last `hours`, by project: those at work now first, then the one that worked last. */
export function lanes(s, hours) {
  const from = s.at - hours * HOUR;
  const byProject = new Map();
  for (const r of s.runs) {
    if ((r.e ?? s.at) <= from) continue;
    if (!byProject.has(r.p)) byProject.set(r.p, []);
    byProject.get(r.p).push(r);
  }
  return [...byProject.entries()]
    .map(([p, mine]) => ({
      p,
      name: projectOf(mine[0]),
      mine: mine.sort((a, b) => a.s - b.s),
      last: Math.max(...mine.map((r) => r.e ?? Infinity)),
      open: mine.filter((r) => r.e === null).length,
      waits: mine.filter((r) => r.st === 'wait').length,
    }))
    .sort((a, b) => b.open - a.open || b.last - a.last);
}

/** Bars that overlap go into rows of their own, as few as it takes. */
function intoRows(runs) {
  const ends = [];
  const placed = runs.map((r) => {
    let row = ends.findIndex((end) => end <= r.s);
    if (row < 0) row = ends.push(0) - 1;
    ends[row] = r.e ?? Infinity;
    return { r, row };
  });
  return { placed, rows: ends.length };
}

export function drawTimeline(el, s, { hours, all }) {
  const groups = lanes(s, hours).slice(0, all ? undefined : LANES);
  // Now moves on by itself: every few seconds while work runs, every half minute when nothing does.
  const beat = Math.floor(s.at / (s.live.length ? 5000 : 30_000));
  const key = JSON.stringify([lang(), hours, all, beat, s.lost, groups.map((g) => [g.name, g.mine.map((r) => [r.id, r.st, r.title])])]);
  redraw(el, key, () => {
    const W = el.clientWidth;
    const narrow = W < 640;
    const left = narrow ? 0 : Math.min(176, Math.round(W * 0.19));
    const right = narrow ? 12 : 28;
    const from = s.at - hours * HOUR;
    const x = (t) => left + ((t - from) / (s.at - from)) * (W - left - right);
    const step = EVERY[narrow ? 'narrow' : 'wide'][hours] * MIN;
    // Whole hours by the clock on the wall, whatever the time zone.
    const zone = new Date(s.at).getTimezoneOffset() * MIN;
    const ticks = [];
    for (let t = Math.ceil((from - zone) / step) * step + zone; t < s.at - step * 0.35; t += step) ticks.push(t);

    const head = narrow ? 24 : 0;
    let y = 32;
    const parts = groups.map((g) => {
      const { placed, rows } = intoRows(g.mine);
      const top = y;
      const height = head + rows * ROW;
      y += height + 12;
      return html`<div class="tl-lane" data-key="l-${g.p}" style="top:${top - 4}px;height:${height + 8}px"></div>
        <a class="tl-name" data-key="n-${g.p}" href="#/w/${g.p}" style="top:${narrow ? top - 2 : top + (rows * ROW) / 2 - (g.open ? 18 : 12)}px" title="${g.name}"><b class="clip">${g.name}</b>${g.open && !narrow ? html`<small class="muted">${atWork(g.open, g.waits).join(', ')}</small>` : ''}</a>
        ${placed.map(({ r, row }) => bar(r, x, { left, end: W - right, top: top + head + row * ROW }))}`;
    });
    el.style.height = `${y}px`;
    return html`${ticks.map((t) => html`<span class="tl-tick" style="left:${x(t)}px"></span><span class="tl-hour" style="left:${x(t)}px">${fmtClock(t)}</span>`)}${parts}
      <span class="${cls('tl-now', { off: s.lost })}" data-key="now" style="left:${W - right}px"></span><span class="tl-hour on" data-key="clock" style="left:${W - right}px">${fmtClock(s.at)}</span>
      ${groups.length ? '' : html`<p class="tl-empty muted" data-key="none">${t(`No tasks ran in the last ${hours}h.`, `Không có việc nào chạy trong ${hours} giờ qua.`)}</p>`}`;
  });
  el.tip = (target) => {
    const id = target.closest?.('[data-run]')?.dataset.run;
    const r = id && s.runs.find((q) => q.id === id);
    return r ? runTip(s, r) : '';
  };
}

const SIGN = { wait: 'shield', fail: 'x', stop: 'stop' };

function bar(r, x, { left, end, top }) {
  const from = Math.max(x(r.s), left);
  const width = Math.max(3, (r.e ? x(r.e) : end) - from - 2);
  const kind = r.work ? r.st : 'lead';
  const sign = r.work && width > 30 ? (SIGN[r.st] ? icon(SIGN[r.st]) : glyph(r.v)) : '';
  return html`<button type="button" class="${cls('tl-bar', `s-${kind}`, { now: r.e === null })}" data-key="${r.id}" data-action="open-attention" data-mission="${r.run.missionId}" data-task="${r.run.taskId || ''}" data-run="${r.id}" aria-label="${r.title}, ${modelOf(r)}, ${timing(r)}"
    style="left:${from}px;top:${top}px;width:${width}px;--c:${colour(r.v)}">${sign}${r.work && width > 74 ? html`<span class="clip">${r.title}</span>` : ''}</button>`;
}

const timing = (r) => (r.e ? t(`${fmtClock(r.s)} to ${fmtClock(r.e)}, ${fmtSpan(r.e - r.s)}`, `${fmtClock(r.s)} đến ${fmtClock(r.e)}, ${fmtSpan(r.e - r.s)}`) : t(`started ${fmtClock(r.s)}, running`, `bắt đầu ${fmtClock(r.s)}, đang chạy`));

/** How a finished piece of work ended, in a line. */
function ending(r) {
  if (!r.work || !r.e) return '';
  if (r.st === 'fail') return r.run.failKind === 'limit' ? t('Stopped due to quota limit', 'Dừng vì hết hạn mức') : t('Failed mid-run', 'Lỗi giữa chừng');
  if (r.st === 'stop') return t('Stopped', 'Bị dừng');
  const d = r.task?.diffStat;
  const lines = d?.files ? (d.added === null ? `, ${num(d.files)} ${t(d.files === 1 ? 'file' : 'files', 'tệp')}` : `, +${num(d.added)} −${num(d.removed)}`) : '';
  const back = r.task?.reviews?.some((v) => v.verdict === 'fix') || ['task', 'final'].includes(r.task?.lastFix?.from);
  const passed = r.task?.verdict?.verdict === 'pass' || (r.task?.status === 'done' && r.mission?.verdict?.verdict === 'pass');
  return `${passed ? (back ? t('Passed after fixes', 'Đạt sau khi sửa lại') : t('Passed on first review', 'Đạt ngay lần soát đầu')) : t('Completed', 'Đã làm xong')}${lines}`;
}

/** The provider a task was on before this run, when it had to change. */
function movedFrom(s, r) {
  if (!r.work || r.run.attempt < 2) return '';
  const before = s.runs.filter((q) => q.work && q.run.taskId === r.run.taskId && q.s < r.s).sort((a, b) => b.s - a.s)[0];
  return before && before.v !== r.v ? t(`, switched from ${PROVIDER[before.v]}`, `, chuyển từ ${PROVIDER[before.v]}`) : '';
}

export function runTip(s, r) {
  const end = ending(r);
  return html`<b>${r.title}</b><span>${projectOf(r)}</span><span class="tip-row">${glyph(r.v)}<span>${modelOf(r)}${movedFrom(s, r)}</span></span>
    <span>${r.e ? timing(r) : `${fmtSpan(s.at - r.s)}, ${r.st === 'wait' ? `${t('waiting for approval', 'chờ bạn duyệt')}: ${commandOf(r.run.pendingPermission.label)}` : r.run.activity || t('working', 'đang làm việc')}`}</span>${end ? html`<span>${end}</span>` : ''}`;
}

// ---------------------------------------------------------------- numbers that change in sight

const shown = new Map();
/** Numbers on their way to a new value stop here until this many green dots are home. */
export const flying = { n: 0 };

/** Words that read the same are not written again: with every write the browser lays out the whole page. */
function write(el, words) {
  const text = el.firstChild;
  if (!text || text.nodeType !== Node.TEXT_NODE || text.nextSibling) el.textContent = words;
  else if (text.data !== String(words)) text.data = words;
}

/** Every number goes from what it was to what it is, so a change is seen. @param values  name -> [value, words] */
export function count(root, values, { still, first }) {
  const curLang = lang();
  for (const el of root.querySelectorAll('[data-num]')) {
    const [to, words] = values[el.dataset.num];
    const now = shown.get(el.dataset.num);
    if (now?.el === el && now.to === to && now.lang === curLang) continue;
    if (flying.n && now?.el === el && ['done', 'lines'].includes(el.dataset.num)) continue;
    const from = first ? 0 : (now?.at ?? to);
    const item = { el, to, at: from, lang: curLang };
    shown.set(el.dataset.num, item);
    if (still || from === to) {
      item.at = to;
      write(el, words(to));
      continue;
    }
    const start = performance.now();
    const step = (t) => {
      if (shown.get(el.dataset.num) !== item || !el.isConnected) return;
      const part = Math.min(1, Math.max(0, (t - start) / 700));
      item.at = from + (to - from) * (1 - (1 - part) ** 3);
      write(el, words(part === 1 ? to : item.at));
      if (part < 1) requestAnimationFrame(step);
    };
    write(el, words(from));
    requestAnimationFrame(step);
  }
}

/** Fourteen small columns beside a number, today in full colour. */
export function spark(values) {
  const top = Math.max(...values, 1);
  const last = values.length - 1;
  return raw(`<svg class="spark" viewBox="0 0 ${values.length * 8 - 2} 28" preserveAspectRatio="none" aria-hidden="true">${values.map((v, i) => `<rect x="${i * 8}" y="${28 - Math.max(2, (v / top) * 28)}" width="6" height="${Math.max(2, (v / top) * 28)}" rx="1.5"${i === last ? ' class="on"' : ''}/>`).join('')}</svg>`);
}
