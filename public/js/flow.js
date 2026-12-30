// The picture of the whole system on the home page: projects on the left, the leader in the middle, the four
// providers on the right. A ribbon is as wide as the tasks it carried in the last seven days, and the dots
// on it are work running now. The nodes are ordinary page elements (views/dashboard.js); this file measures
// where they stand, then draws the ribbons and moves the dots between them.
import { cls, html, morph, raw } from './dom.js';
import { Dots } from './dots.js';
import { PROVIDER, PROVIDERS, num } from './format.js';
import { t } from './i18n.js';
import { glyph } from './icons.js';
import { invalidate } from './store.js';

export const flow = {
  /** What the pointer or the keyboard is on: { p: project row, v: provider, run }, or null. */
  focus: null,
  /** How many projects the picture has room for: six, or three across on a phone. */
  most: 6,
  /** Projects a task has just come home to. */
  flash: new Set(),
};

export const colour = (v) => `var(--${v})`;

/** The projects with a place in the picture, the busy ones first; the rest stand together as one. */
export function rowsOf(projects) {
  const rows = projects.map((p) => ({ ...p, members: [p.id] }));
  if (rows.length <= flow.most) return rows;
  const rest = rows.slice(flow.most - 1);
  const sum = (key) => rest.reduce((t, r) => t + r[key], 0);
  return [...rows.slice(0, flow.most - 1), { id: 'more', name: t(`${rest.length} other projects`, `${rest.length} dự án khác`), members: rest.map((r) => r.id), rest, n: sum('n'), live: sum('live'), waits: sum('waits') }];
}

/** Tasks per row of the picture and provider. */
const ribbonsOf = (s) =>
  s.rows.flatMap((row, at) =>
    PROVIDERS.map((v) => {
      const mine = s.links.filter((l) => l.v === v && row.members.includes(l.p));
      return mine.length ? { row, at, v, n: mine.reduce((t, l) => t + l.n, 0) } : null;
    }).filter(Boolean),
  );

const rowOf = (s, r) => s.rows.find((row) => row.members.includes(r.p));
const hits = (f, p, v) => (!f.p || f.p === p) && (!f.v || f.v === v);

/** The nodes at the ends of the ribbons that are pointed at, or null when there are none: then nothing steps back. */
export function litNodes(s) {
  const mine = flow.focus ? ribbonsOf(s).filter((l) => hits(flow.focus, l.row.id, l.v)) : [];
  if (!mine.length) return null;
  return { p: new Set(mine.map((l) => l.row.id)), v: new Set(mine.map((l) => l.v)) };
}

// ---------------------------------------------------------------- geometry

const STEPS = 24;
/** The middle line of a ribbon from a to b, as points. */
function middle(a, b, down) {
  const m = down ? (a.y + b.y) / 2 : (a.x + b.x) / 2;
  const at = (t, p0, p1, p2, p3) => (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t ** 2 * p2 + t ** 3 * p3;
  return Array.from({ length: STEPS + 1 }, (_, i) => {
    const t = i / STEPS;
    return down ? [at(t, a.x, a.x, b.x, b.x), at(t, a.y, m, m, b.y)] : [at(t, a.x, m, m, b.x), at(t, a.y, a.y, b.y, b.y)];
  });
}
const line = (pts) => `M${pts.map((p) => p.map((n) => n.toFixed(1)).join(',')).join('L')}`;

/** The outline of a ribbon `w` wide from a to b. */
function outline(a, b, wide, down) {
  const [h, k] = wide.map((w) => w / 2);
  if (down) {
    const m = (a.y + b.y) / 2;
    return `M${a.x - h},${a.y}C${a.x - h},${m} ${b.x - k},${m} ${b.x - k},${b.y}L${b.x + k},${b.y}C${b.x + k},${m} ${a.x + h},${m} ${a.x + h},${a.y}Z`;
  }
  const m = (a.x + b.x) / 2;
  return `M${a.x},${a.y - h}C${m},${a.y - h} ${m},${b.y - k} ${b.x},${b.y - k}L${b.x},${b.y + k}C${m},${b.y + k} ${m},${a.y + h} ${a.x},${a.y + h}Z`;
}

/** Ribbons side by side around `centre`: the middle of each. */
function stack(list, centre, part = 1) {
  let from = centre - (part * thick(list)) / 2;
  return new Map(list.map((l) => [l, (from += part * l.w) - (part * l.w) / 2]));
}
const thick = (list) => list.reduce((t, l) => t + l.w, 0);
/** Ribbons that are thicker together than the box they come to get narrower on their way there, by this part. */
const squeeze = (list, room) => Math.min(1, Math.max(8, room - 8) / (thick(list) || 1));

/** Where every node stands inside the picture. */
function measure(box) {
  const origin = box.getBoundingClientRect();
  const place = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left - origin.left), y: Math.round(r.top - origin.top), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const all = (selector, key) => Object.fromEntries([...box.querySelectorAll(selector)].map((el) => [el.dataset[key], place(el)]));
  return {
    W: box.clientWidth,
    H: box.clientHeight,
    down: getComputedStyle(box).flexDirection === 'column',
    hub: place(box.querySelector('.hub-ring')),
    left: place(box.querySelector('.flow-left')),
    right: place(box.querySelector('.flow-right')),
    p: all('.fp', 'p'),
    v: all('.fv', 'v'),
  };
}

/** The ribbons as SVG, and the path of each for the dots: 'row:provider' -> points. */
function draw(s, g) {
  const { down, hub } = g;
  const c = { x: hub.x + hub.w / 2, y: hub.y + hub.h / 2 };
  const half = hub.h / 2 - 4;
  const all = ribbonsOf(s);
  const total = all.reduce((t, l) => t + l.n, 0) || 1;
  for (const l of all) l.w = Math.max(1.6, (l.n / total) * hub.h * (down ? 0.62 : 0.76));
  const rank = (l) => PROVIDERS.indexOf(l.v);
  const atHub = stack([...all].sort((a, b) => rank(a) - rank(b) || a.at - b.at), down ? c.x : c.y);
  const paths = new Map();
  const parts = [];
  const docks = [];
  const dock = (p, w, v, side) =>
    docks.push(
      down
        ? html`<rect x="${p.x - w / 2}" y="${side === 'out' ? p.y : p.y - 4}" width="${w}" height="4" fill="${colour(v)}"/>`
        : html`<rect x="${side === 'out' ? p.x : p.x - 4}" y="${p.y - w / 2}" width="4" height="${w}" fill="${colour(v)}"/>`,
    );

  const starts = new Map();
  for (const row of s.rows) {
    const r = g.p[row.id];
    const mine = all.filter((l) => l.row === row);
    if (!r || !mine.length) continue;
    const part = squeeze(mine, down ? r.w : r.h);
    const pos = stack(mine, down ? r.x + r.w / 2 : r.y + r.h / 2, part);
    for (const l of mine) {
      const p = down ? { x: pos.get(l), y: r.y + r.h + 4 } : { x: r.x + r.w + 4, y: pos.get(l) };
      starts.set(l, { ...p, part });
      dock(p, part * l.w, l.v, 'in');
    }
  }

  for (const v of PROVIDERS) {
    const r = g.v[v];
    if (!r) continue;
    const mine = all.filter((l) => l.v === v && starts.has(l));
    if (!mine.length) {
      // Connected but without work: a dotted line says that it could take some.
      if (!s.first && s.team[v].ghost) continue;
      const a = down ? { x: c.x, y: c.y + half } : { x: c.x + half, y: c.y };
      const b = down ? { x: r.x + r.w / 2, y: r.y } : { x: r.x, y: r.y + r.h / 2 };
      parts.push(html`<path class="thread" d="${line(middle(a, b, down))}"/>`);
      continue;
    }
    const part = squeeze(mine, down ? r.w : r.h);
    // As level with its name as the ribbons are thin enough to be.
    const pos = stack(mine, down ? r.x + r.w / 2 : r.y + Math.min(r.h / 2, Math.max(34, (part * thick(mine)) / 2 + 4)), part);
    for (const l of mine) {
      const h = atHub.get(l);
      const from = starts.get(l);
      const into = down ? { x: h, y: c.y - half } : { x: c.x - half, y: h };
      const out = down ? { x: h, y: c.y + half } : { x: c.x + half, y: h };
      const to = down ? { x: pos.get(l), y: r.y - 4 } : { x: r.x - 4, y: pos.get(l) };
      const seen = (n) => Math.max(1, n - (n > 4 ? 1.5 : 0));
      const w = seen(l.w);
      const key = `${l.row.id}:${v}`;
      const mark = raw(`class="${cls('ribbon', { shut: s.team[v].state !== 'ready' })}" data-link="${key}"`);
      // Straight on under the leader's circle, so no ribbon ends in the open.
      const under = down ? { x: h - w / 2, y: c.y - half, w, h: half * 2 } : { x: c.x - half, y: h - w / 2, w: half * 2, h: w };
      parts.push(html`<path ${mark} fill="url(#in-${v})" d="${outline(from, into, [seen(from.part * l.w), w], down)}"/>
        <rect ${mark} x="${under.x}" y="${under.y}" width="${under.w}" height="${under.h}" fill="${colour(v)}" fill-opacity="0.18"/>
        <path ${mark} fill="url(#out-${v})" d="${outline(out, to, [w, seen(part * l.w)], down)}"/>`);
      dock(to, part * l.w, v, 'out');
      paths.set(key, { ...l, pts: [...middle(from, into, down), ...middle(out, to, down)] });
    }
  }

  const add = g.p.add;
  if (s.first && add) {
    const a = down ? { x: add.x + add.w / 2, y: add.y + add.h } : { x: add.x + add.w, y: add.y + add.h / 2 };
    const b = down ? { x: c.x, y: c.y - half } : { x: c.x - half, y: c.y };
    parts.push(html`<path class="thread" d="${line(middle(a, b, down))}"/>`);
  }

  const fade = (id, v, a, b, from, to) => html`<linearGradient id="${id}-${v}" gradientUnits="userSpaceOnUse" ${raw(down ? `x1="0" x2="0" y1="${from}" y2="${to}"` : `x1="${from}" x2="${to}" y1="0" y2="0"`)}><stop offset="0" stop-color="${colour(v)}" stop-opacity="${a}"/><stop offset="1" stop-color="${colour(v)}" stop-opacity="${b}"/></linearGradient>`;
  const ends = down ? [g.left.y + g.left.h, c.y - half, c.y + half, g.right.y] : [g.left.x + g.left.w, c.x - half, c.x + half, g.right.x];
  const svg = html`<svg width="${g.W}" height="${g.H}"><defs>${PROVIDERS.map((v) => [fade('in', v, 0.5, 0.18, ends[0], ends[1]), fade('out', v, 0.18, 0.55, ends[2], ends[3])])}</defs>${parts}<g>${docks}</g></svg>`;
  return { svg, paths };
}

// ---------------------------------------------------------------- drawing after each render

let dots = null;
let drawn = { key: '', paths: new Map() };
let scene = null;

const shiftOf = (id) => [...id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 9973, 7) % 104;

/** Bring the ribbons and the dots in line with the nodes as they stand now. */
export function drawFlow(box, s, { still }) {
  scene = s;
  const canvas = box.querySelector('canvas');
  if (dots?.canvas !== canvas) {
    dots = new Dots(canvas);
    drawn = { key: '', paths: new Map() };
  }
  const g = measure(box);
  const most = g.down ? 3 : 6;
  if (flow.most !== most) {
    flow.most = most;
    invalidate();
  }
  const key = JSON.stringify([g, s.first, ribbonsOf(s).map((l) => [l.row.id, l.v, l.n]), PROVIDERS.map((v) => [s.team[v].state, s.team[v].ghost])]);
  if (key !== drawn.key) {
    if (dots.w !== g.W || dots.h !== g.H) dots.size(g.W, g.H);
    const { svg, paths } = draw(s, g);
    morph(box.querySelector('.flow-links'), svg);
    drawn = { key, paths };
  }
  for (const el of box.querySelectorAll('.ribbon')) {
    const [p, v] = el.dataset.link.split(':');
    el.classList.toggle('lit', Boolean(flow.focus && hits(flow.focus, p, v)));
  }

  const css = getComputedStyle(box);
  const ink = (name) => css.getPropertyValue(name).trim();
  const f = litNodes(s) && flow.focus;
  const streams = s.live.map((r) => {
    const row = rowOf(s, r);
    const path = row && drawn.paths.get(`${row.id}:${r.v}`);
    if (!path) return null;
    const waits = r.st === 'wait';
    const dim = Boolean(f) && (f.run ? f.run !== r.id : !hits(f, row.id, r.v));
    return { pts: path.pts, waits, color: ink(waits ? '--meter-warn' : `--${r.v}`), head: ink(`--${r.v}-glow`), dim, shift: shiftOf(r.id) };
  });
  dots.set(streams.filter(Boolean), { still, glow: document.documentElement.dataset.theme === 'dark' });
}

/** A finished task goes home: one green dot from the provider back to its project. */
export function flyHome(r, done) {
  const row = scene && rowOf(scene, r);
  const path = row && drawn.paths.get(`${row.id}:${r.v}`);
  if (!path || !dots?.canvas.isConnected) return done();
  const green = getComputedStyle(dots.canvas).getPropertyValue('--ok').trim();
  return dots.pulse(path.pts, green, () => {
    flow.flash.add(row.id);
    setTimeout(() => {
      flow.flash.delete(row.id);
      invalidate();
    }, 900);
    done();
  });
}

// ---------------------------------------------------------------- pointing at something

/** Light up what belongs to the node, the ribbon or the task under the pointer or the keyboard. */
export function pointAt(target) {
  if (!scene) return;
  const inside = target?.closest?.('.hero');
  const run = inside && scene.live.find((r) => r.id === target.closest('.fr[data-run]')?.dataset.run);
  const node = inside && target.closest('.fp[data-p], .fv[data-v]');
  const link = inside && target.closest('.ribbon')?.dataset.link?.split(':');
  const next = run ? { run: run.id, p: rowOf(scene, run)?.id, v: run.v } : link ? { p: link[0], v: link[1] } : node ? { p: node.dataset.p, v: node.dataset.v } : null;
  if (JSON.stringify(next) === JSON.stringify(flow.focus)) return;
  flow.focus = next;
  invalidate();
}

/** What a ribbon or a project says when it is pointed at. */
export function flowTip(target) {
  const link = target.closest?.('.ribbon')?.dataset.link;
  if (link) {
    const l = drawn.paths.get(link);
    if (!l) return '';
    const total = [...drawn.paths.values()].reduce((acc, p) => acc + p.n, 0) || 1;
    const pct = Math.round((l.n / total) * 100);
    return html`<b>${num(l.n)} ${t(l.n === 1 ? 'task' : 'tasks', 'việc')}</b><span>${t(`${l.row.name} routed to ${PROVIDER[l.v]} in 7 days, ${pct}% of total`, `${l.row.name} giao cho ${PROVIDER[l.v]} trong 7 ngày, ${pct}% tất cả`)}</span>`;
  }
  const id = target.closest?.('.fp[data-p]')?.dataset.p;
  const row = id && scene?.rows.find((r) => r.id === id);
  const mine = row ? ribbonsOf(scene).filter((l) => l.row === row && l.n) : [];
  if (!mine.length) return '';
  return html`<b>${row.name}</b><span>${t(`${num(row.n)} ${row.n === 1 ? 'task' : 'tasks'} in 7 days`, `${num(row.n)} việc trong 7 ngày`)}</span>${mine.map((l) => html`<span class="tip-row">${glyph(l.v)}<b>${num(l.n)}</b><span>${PROVIDER[l.v]}</span></span>`)}`;
}
