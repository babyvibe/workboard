// Every level of a project as one picture of connected nodes that runs from top to bottom: the project, its
// lines of work beside each other, below each line its missions, and in a mission its tasks. The picture is
// folded to what the window has room for: finished missions into a group and then into one box, a step with
// many tasks into several rows. canvas.js moves the window over it.
import { READ, frame, gridLook, moves, page, panning, room, scene, stageLook, thumbLook, viewOf, windowLook } from '../canvas.js';
import { cls, html, raw, same } from '../dom.js';
import { bi, isVi, t } from '../i18n.js';
import { icon } from '../icons.js';
import { crowded, findOf, isDone, lanesOf, matching } from '../lanes.js';
import { fitted, layered, lengthOf, packed, road, split } from '../layout.js';
import { attention, isLive, missionsOf, missionsOfThread, runsOfMission, runsOfTask, state, tasksOf, threadHash, threadsOf, ui } from '../store.js';
import { mayEdit, nodeMenu } from './node-menu.js';
import * as N from './nodes.js';
import { placed, segmented } from './parts.js';

// ---------------------------------------------------------------- worked out once

const kept = new Map();
/** The last result for a key, worked out again only when what it depends on is another. */
function once(key, sign, make) {
  const found = kept.get(key);
  if (found?.sign === sign) return found.value;
  if (kept.size > 2000) kept.clear();
  const value = make();
  kept.set(key, { sign, value });
  return value;
}
const numbers = new WeakMap();
let count = 0;
/** A number for an object as it is now: the server sends a new one for every change. */
const serial = (o) => {
  if (!o) return 0;
  if (!numbers.has(o)) numbers.set(o, (count += 1));
  return numbers.get(o);
};

// ---------------------------------------------------------------- a mission as a graph

const START = 'start';
/** The checks before the hand-over, in one row. */
const GATE = 'gate';
const END = 'end';

/** When a task was first done, so what was asked for after that stands after it. */
const firstDone = (task) => runsOfTask(task.id).find((r) => r.status === 'done')?.endedAt || (['done', 'skipped'].includes(task.status) ? '' : '9');

/**
 * What waits for what: the tasks, and the requests that came later with the tasks they became.
 * @returns { tasks, asks, edges, ends }  `ends` are those nothing comes after
 */
export function graphOf(mission) {
  const tasks = tasksOf(mission.id);
  const ids = new Set(tasks.map((t) => t.id));
  const asks = (mission.requests || []).filter((r) => r.status !== 'applied' || tasks.some((t) => t.askedBy === r.id));
  const edges = [];
  const followed = new Set();
  const tie = (from, to) => {
    edges.push([from, to]);
    followed.add(from);
  };
  const askId = new Map(asks.map((r) => [r.id, `ask-${r.id}`]));
  for (const task of tasks) {
    const deps = (task.deps || []).filter((id) => ids.has(id));
    const ask = askId.get(task.askedBy);
    for (const dep of deps) tie(dep, task.id);
    if (ask && !deps.some((id) => state.tasks.get(id)?.askedBy === task.askedBy)) tie(ask, task.id);
    else if (!ask && !deps.length) tie(START, task.id);
  }
  asks.forEach((r, i) => {
    const later = new Set(asks.slice(i).map((x) => x.id));
    const before = tasks.filter((t) => !later.has(t.askedBy) && firstDone(t) < r.at);
    const among = new Set(before.map((t) => t.id));
    const last = before.filter((t) => !tasks.some((o) => among.has(o.id) && o.deps?.includes(t.id)));
    if (last.length) for (const t of last) tie(t.id, askId.get(r.id));
    else tie(START, askId.get(r.id));
  });
  const ends = [...tasks.map((t) => t.id), ...askId.values()].filter((id) => !followed.has(id));
  return { tasks, asks, edges, ends };
}

/** The same without the requests as nodes: what came before one leads straight to what came of it. */
function throughAsks({ tasks, asks, edges, ends }) {
  if (!asks.length) return { edges, ends };
  const names = new Set(asks.map((r) => `ask-${r.id}`));
  const before = (id) => edges.filter(([, to]) => to === id).flatMap(([from]) => (names.has(from) ? before(from) : [from]));
  const out = edges.flatMap(([from, to]) => (names.has(to) ? [] : names.has(from) ? before(from).map((b) => [b, to]) : [[from, to]]));
  return { edges: out, ends: tasks.map((t) => t.id).filter((id) => !out.some(([from]) => from === id)) };
}

/**
 * What the arrows of a mission say: { kind, v } for each, from the state of the node at either end.
 * @param gate  its stages before the hand-over, where they are drawn as one node
 */
export function arrowsOf(mission, gate = []) {
  const lead = N.leadOf(mission);
  const node = (id, stage) => {
    if (id === START) return { kind: lead.kind, v: lead.run?.provider || lead.provider };
    if (id === GATE) return { kind: stage.kind, v: stage.run?.provider };
    if (id === END) return { kind: N.endState(mission).kind, v: '' };
    if (id.startsWith('ask-')) return { kind: { pending: 'held', triage: 'run', failed: 'bad' }[mission.requests.find((r) => `ask-${r.id}` === id)?.status] || 'ok', v: '' };
    const task = state.tasks.get(id);
    return task ? { kind: N.lookOf(task).kind, v: N.doer(task)?.provider } : { kind: 'todo', v: '' };
  };
  return (from, to) => {
    // A row of stages is left by the last of them and entered by the first.
    const [a, b] = [node(from, gate.at(-1)), node(to, gate[0])];
    const passed = ['ok', 'skip'].includes(a.kind);
    if (b.kind === 'run') return { kind: 'live', v: b.v || a.v };
    if (['wait', 'bad'].includes(b.kind)) return { kind: b.kind, v: '' };
    if (['ok', 'skip'].includes(b.kind)) return { kind: 'ok', v: a.v };
    return { kind: passed ? 'ready' : 'todo', v: passed ? a.v : '' };
  };
}

// ---------------------------------------------------------------- arrows as marks

/** The head of an arrow that comes from above, or from the left. */
const tip = (x, y, side = false) => (side ? `M${x - 7},${y - 4.5}L${x - 1},${y}L${x - 7},${y + 4.5}` : `M${x - 4.5},${y - 7}L${x},${y - 1}L${x + 4.5},${y - 7}`);
const colours = (v) => (v ? raw(` style="--c:var(--${v});--glow:var(--${v}-glow)"`) : '');

/** The ✕ on an arrow. Where several arrows arrive as one, their ✕ is one too, and asks which of them is meant. */
const cutter = ({ from, to, x, y, shared }) => html`<g class="lk-cut"${
  shared ? html` data-action="toggle-menu" data-menu="cut:${to}"` : html` data-action="cut-link" data-from="${from}" data-to="${to}"`
} transform="translate(${x} ${y})"><title>${shared ? t('Choose link to remove', 'Chọn mũi tên muốn bỏ') : t(`Unlink: stop waiting for "${state.tasks.get(from)?.title || ''}"`, `Bỏ nối: không chờ «${state.tasks.get(from)?.title || ''}» nữa`)}</title><circle r="11" /><path d="m-3.5-3.5 7 7m0-7-7 7" /></g>`;

/** Where arrows share a way, the one that says the most lies on top. */
const LOUD = ['ok', 'todo', 'ready', 'live', 'wait', 'bad'];
/** @param links  [{ key, d, kind, v, tip, cut: { from, to, x, y, shared } }] */
const lines = (links, w, h) => html`<svg class="wf-links" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">
  ${[...links].sort((a, b) => LOUD.indexOf(a.kind) - LOUD.indexOf(b.kind)).map(
    (l) => html`<g class="lk k-${l.kind}" data-key="lk-${l.key}" data-link="${l.key}"${colours(l.v)}>${l.cut ? raw(`<path class="lk-hit" d="${l.d}"/>`) : ''}<path class="lk-line" d="${l.d}" />${l.tip ? raw(`<path class="lk-tip" d="${l.tip}"/>`) : ''}${l.cut ? cutter(l.cut) : ''}</g>`,
  )}
</svg>`;

/** Work on its way: dots that run along the arrows of what is running. */
function dots(links) {
  if (!moves()) return '';
  const live = links.filter((l) => l.kind === 'live');
  const most = live.length > 16 ? 1 : live.length > 6 ? 2 : 3;
  return live.flatMap((l) => {
    const long = once(`long:${l.d}`, 0, () => lengthOf(l.d));
    const n = Math.max(1, Math.min(most, Math.round(long / 110)));
    // canvas.js sends them on their way.
    return Array.from({ length: n }, (_, i) => html`<i class="wf-dot" data-key="dot-${l.key}-${i}" data-d="${l.d}" data-part="${(i / n).toFixed(2)}"${l.v ? raw(` style="--glow:var(--${l.v}-glow)"`) : ''}></i>`);
  });
}

const place = (b) => raw(` style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px"`);
/** A node inside another one, which is drawn with it. */
const spot = (id, b, content) => html`<div class="wf-n" data-key="n-${id}" data-node="${id}"${place(b)}>${content}</div>`;
/** A node of the picture. It is drawn again only when it says something else. */
const put = (id, b, content, klass = '') => same(`n-${id}`, html`<div class="${cls('wf-n', klass)}" data-node="${id}"${place(b)}>${content}</div>`);

/** The arrows of a layout, with what they say. */
function drawn(layout, say, { cut = false } = {}) {
  const links = layout.links.map(({ from, to, d, mid }) => {
    const b = layout.at.get(to);
    const task = cut && from !== START ? state.tasks.get(to) : null;
    return {
      key: `${from}>${to}`,
      d,
      ...say(from, to),
      tip: tip(b.x + b.w / 2, b.y),
      cut: task?.status === 'todo' && task.deps?.includes(from) ? { from, to, x: mid[0], y: mid[1] } : null,
    };
  });
  const cuts = links.map((l) => l.cut).filter(Boolean);
  for (const c of cuts) c.shared = cuts.some((o) => o !== c && o.to === c.to && Math.hypot(o.x - c.x, o.y - c.y) < 22);
  return links;
}

// ---------------------------------------------------------------- one mission in full

const GHOSTS = ['ghost-1', 'ghost-2', 'ghost-3'];
const zoomOf = (view, s) => Math.min(1, view.w / s.w, view.h / s.h);
/** Below this a card has no room for all of its lines. Strips say about as much then, and are half as high. */
const CARDS = 0.72;

function missionPicture(mission) {
  const graph = graphOf(mission);
  const { tasks, asks } = graph;
  const planning = !tasks.length && (mission.status === 'planning' || mission.redoing);
  const gate = N.gateOf(mission);
  const view = room();

  const stand = (kind, sizeOf) => {
    const nodes = [{ id: START, ...N.START }, ...asks.map((r) => ({ id: `ask-${r.id}`, ...N.ASK })), ...tasks.map((t) => ({ id: t.id, ...sizeOf(t, mission) }))];
    const edges = [...graph.edges];
    let ends = tasks.length || asks.length ? graph.ends : [START];
    if (planning) {
      nodes.push(...GHOSTS.map((id) => ({ id, w: 264, h: 114 })));
      edges.push([START, GHOSTS[0]], [START, GHOSTS[1]], [GHOSTS[0], GHOSTS[2]], [GHOSTS[1], GHOSTS[2]]);
      ends = [GHOSTS[2]];
    }
    for (const [id, size] of [...(gate.length ? [[GATE, N.gateSize(gate)]] : []), [END, N.END]]) {
      nodes.push({ id, ...size });
      edges.push(...ends.map((from) => [from, id]));
      ends = [id];
    }
    const sign = `${Math.round(view.w / 40)}x${Math.round(view.h / 40)}|${nodes.map((n) => `${n.id}:${n.w}:${n.h}`)}|${edges.join(';')}`;
    return { kind, edges, layout: once(`m:${kind}:${mission.id}`, sign, () => fitted(nodes, edges, { gapX: 20, gapY: 36 }, view)) };
  };
  let shape = stand('card', N.cardSize);
  if (tasks.length > 1 && zoomOf(view, shape.layout) < CARDS) {
    const strips = stand('strip', N.stripSize);
    if (zoomOf(view, strips.layout) > zoomOf(view, shape.layout) * 1.1) shape = strips;
  }

  const { layout, edges } = shape;
  const { at } = layout;
  const link = mayEdit(mission);
  const links = drawn(layout, arrowsOf(mission, gate), { cut: link });
  const marks = [
    put(START, at.get(START), N.startCard(mission)),
    ...asks.map((r) => put(`ask-${r.id}`, at.get(`ask-${r.id}`), N.askCard(r))),
    ...tasks.map((t) => put(t.id, at.get(t.id), shape.kind === 'card' ? N.taskCard(t, mission, { link }) : N.taskStrip(t, mission, { home: true, link }))),
    ...(planning ? GHOSTS.map((id) => put(id, at.get(id), N.ghost('card'))) : []),
    gate.length ? put(GATE, at.get(GATE), N.gateRow(gate)) : '',
    put(END, at.get(END), N.endCard(mission)),
  ];
  const live = [
    ...tasks.filter((t) => t.status === 'running').map((t) => t.id),
    ...(N.leadOf(mission).kind === 'run' ? [START] : []),
    ...(gate.some((s) => s.kind === 'run') ? [GATE] : []),
    ...(mission.status === 'wrapping' ? [END] : []),
  ];
  return { w: layout.w, h: layout.h, at, links, marks, edges, live, folds: false };
}

// ---------------------------------------------------------------- a mission among others

const FULL = { side: 16, foot: 16, gapX: 12, gapY: 28 };
const SMALL = { w: 232, side: 12, head: 32, foot: 12 };

/** Every task as a strip below the words of its mission: a size for each number of strips that may stand beside each other. */
function fullSizes(mission) {
  const graph = graphOf(mission);
  const { tasks } = graph;
  const planning = !tasks.length && (mission.status === 'planning' || mission.redoing);
  // The mission's own words are where its arrows begin.
  const nodes = [{ id: START, w: 40, h: 0 }, ...tasks.map((t) => ({ id: t.id, ...N.stripSize(t, mission) }))];
  const edges = [...throughAsks(graph).edges];
  if (planning) {
    nodes.push(...GHOSTS.slice(0, 2).map((id) => ({ id, ...N.STRIP })));
    edges.push([START, GHOSTS[0]], [GHOSTS[0], GHOSTS[1]]);
  }
  const head = N.headWide(mission);
  return once(`f:${mission.id}`, `${head}|${nodes.map((n) => `${n.id}:${n.h}`)}|${edges.join(';')}`, () => {
    if (nodes.length < 2) return [{ w: head, h: N.HEAD.h, inner: { w: 0, h: 0, at: new Map(), links: [] }, dx: 0, folded: false }];
    const sizes = [];
    for (const n of [1, 2, 3, 4, 6, Infinity]) {
      const inner = layered(nodes, edges, { gapX: FULL.gapX, gapY: FULL.gapY, wide: n * (N.STRIP.w + FULL.gapX) - FULL.gapX });
      if (sizes.at(-1)?.inner.w === inner.w) continue;
      const w = Math.max(head, inner.w + FULL.side * 2);
      sizes.push({ w, h: N.HEAD.h + inner.h + FULL.foot, inner, dx: (w - inner.w) / 2, folded: true });
    }
    sizes.at(-1).folded = false;
    return sizes;
  });
}

function fullMark(mission, f) {
  const { at } = f.inner;
  const { tasks, planning } = { tasks: tasksOf(mission.id), planning: at.has(GHOSTS[0]) };
  const links = drawn(f.inner, arrowsOf(mission)).map((l) => ({ ...l, key: `${mission.id}:${l.key}` }));
  return html`<div class="${cls('mf', `is-${mission.status}`, { redoing: mission.redoing })}">${N.missionHead(mission)}
    ${f.inner.h ? html`<div class="mf-in" style="left:${f.dx}px;top:${N.HEAD.h}px;width:${f.inner.w}px;height:${f.inner.h}px">
      ${lines(links, f.inner.w, f.inner.h)}${dots(links)}
      ${tasks.map((t) => spot(t.id, at.get(t.id), N.taskStrip(t, mission)))}
      ${planning ? GHOSTS.slice(0, 2).map((id) => spot(`${mission.id}:${id}`, at.get(id), N.ghost('strip'))) : ''}
    </div>` : ''}</div>`;
}

/** The tasks that could run at the same time, step after step. */
function wavesOf(tasks, edges) {
  const before = new Map(tasks.map((t) => [t.id, []]));
  for (const [from, to] of edges) if (before.has(from)) before.get(to)?.push(from);
  const at = new Map();
  const depth = (id) => {
    if (!at.has(id)) {
      at.set(id, 0);
      at.set(id, before.get(id).reduce((d, b) => Math.max(d, depth(b) + 1), 0));
    }
    return at.get(id);
  };
  const steps = [];
  for (const t of tasks) (steps[depth(t.id)] ??= []).push(t);
  return steps.filter(Boolean);
}

const BEAD = { gap: 4, pad: 4, link: 16, row: 12, most: 6, wide: SMALL.w - SMALL.side * 2 };
/** A square per task on one line: those of a step in one box, a short arrow to the next step. */
function beads(steps) {
  const { w, h } = N.DOT;
  const boxes = steps.map(({ length: n }) => {
    const per = Math.min(n, BEAD.most);
    const down = Math.ceil(n / per);
    const pad = n > 1 ? BEAD.pad : 0;
    return { per, pad, w: per * (w + BEAD.gap) - BEAD.gap + pad * 2, h: down * (h + BEAD.gap) - BEAD.gap + pad * 2 };
  });
  const p = packed(boxes, BEAD.wide, BEAD.link, BEAD.row);
  const at = new Map();
  const groups = [];
  const links = [];
  steps.forEach((step, i) => {
    const [b, here] = [boxes[i], p.at[i]];
    const line = here.y + p.rows[here.row].h / 2;
    const y = line - b.h / 2;
    if (step.length > 1) groups.push({ x: here.x, y, w: b.w, h: b.h });
    step.forEach((t, n) => at.set(t.id, { x: here.x + b.pad + (n % b.per) * (w + BEAD.gap), y: y + b.pad + Math.floor(n / b.per) * (h + BEAD.gap), w, h }));
    if (!i) return;
    const was = p.at[i - 1];
    const from = was.x + boxes[i - 1].w;
    const above = was.y + p.rows[was.row].h / 2;
    const gap = here.y - BEAD.row / 2;
    links.push({ key: `step-${i}`, kind: 'ok', d: was.row === here.row ? `M${from},${line}L${here.x},${line}` : road([[from, above], [from + 7, above], [from + 7, gap], [-7, gap], [-7, line], [here.x, line]], 5) });
  });
  return { w: p.w, h: p.h, at, groups, links };
}

/** A finished one: its name, and a square per task. */
function smallFrame(mission) {
  const graph = graphOf(mission);
  const { tasks } = graph;
  return once(`s:${mission.id}`, tasks.map((t) => `${t.id}<${t.deps}`).join(), () => {
    const inner = beads(wavesOf(tasks, throughAsks(graph).edges));
    return { inner, w: SMALL.w, h: tasks.length ? SMALL.head + inner.h + SMALL.foot : SMALL.head + 8, dx: SMALL.side, dy: SMALL.head, tasks };
  });
}

function smallMark(mission, f) {
  // Finished work hardly changes: as long as it does not, the page skips it.
  const sign = `${isVi() ? 'v' : 'e'}.${serial(mission)}.${f.tasks.map(serial).join('.')}.${ui.taskId && f.tasks.some((t) => t.id === ui.taskId) ? ui.taskId : ''}`;
  return once(`sm:${mission.id}`, sign, () => {
    const { at, groups, links, w, h } = f.inner;
    return html`<div class="mp" data-static="${sign}">${N.pastHead(mission)}
      ${f.tasks.length
        ? html`<div class="mf-in" style="left:${f.dx}px;top:${f.dy}px;width:${w}px;height:${h}px">${groups.map((g) => html`<i class="mp-step" style="left:${g.x}px;top:${g.y}px;width:${g.w}px;height:${g.h}px"></i>`)}${lines(links, w, h)}${f.tasks.map((t) => spot(t.id, at.get(t.id), N.taskDot(t, mission)))}</div>`
        : ''}</div>`;
  });
}

/** What the way to a mission says: whether something runs there, or waits for the user. */
export function missionKind(mission) {
  if (isDone(mission)) return 'ok';
  const live = runsOfMission(mission.id).filter(isLive);
  if (live.some((r) => !r.pendingPermission) || mission.redoing) return 'live';
  if (live.length || ['attention', 'review', 'draft'].includes(mission.status)) return 'wait';
  return 'todo';
}

// ---------------------------------------------------------------- lines of work with their missions

/** The room between: the project and its lines, a line and its missions, two missions, two lines, two tiers of lines. */
const GAP = { lead: 52, root: 32, fork: 44, part: 32, beside: 24, line: 40, tier: 68, drop: 28, rail: 28 };
const PAST = { pad: 8, head: 36, gap: 8 };
/** Below this the strips are hard to read, and finished missions are folded to make room. */
const GOOD = 0.62;

/** A sheet to draw on: where things stand, the arrows between them, and what they look like. */
function sheet() {
  const out = { at: new Map(), links: [], marks: [] };
  out.put = (id, box, mark, klass) => {
    out.at.set(id, box);
    out.marks.push(put(id, box, mark, klass));
  };
  out.link = (key, points, kind) => {
    const [before, end] = points.slice(-2);
    out.links.push({ key, d: road(points), kind, v: '', tip: tip(...end, Math.abs(before[1] - end[1]) < 0.5) });
  };
  /** A line that holds things together and leads nowhere. */
  out.rail = (key, points, kind) => out.links.push({ key, d: road(points), kind, v: '' });
  return out;
}
/** Down to a height between the two, across, and down into the other. */
const fall = (x0, y0, x1, y1, bus) => (Math.abs(x0 - x1) < 1 ? [[x0, y0], [x0, y1]] : [[x0, y0], [x0, bus], [x1, bus], [x1, y1]]);

/** Tasks in a mission can be found where they stand in the whole picture. */
const within = (out, tasks, at, x, y) => {
  for (const [id, b] of at) if (tasks.has(id)) out.at.set(id, { x: x + b.x, y: y + b.y, w: b.w, h: b.h });
};

/** A narrow flow in a wide column leaves that width to the words above it, up to this. */
const ROOMY = 480;
const fullPart = (mission) => ({
  id: mission.id,
  kind: missionKind(mission),
  sizes: fullSizes(mission),
  draw(out, box, size, column) {
    const more = Math.max(0, Math.min(ROOMY, column) - size.w);
    const own = more ? { ...size, dx: size.dx + more / 2 } : size;
    const b = { ...box, x: box.x - more / 2, w: box.w + more };
    out.put(mission.id, b, fullMark(mission, own), 'holds');
    within(out, state.tasks, own.inner.at, b.x + own.dx, b.y + N.HEAD.h);
  },
});
function drawSmall(out, { mission, f }, x, y) {
  out.put(mission.id, { x, y, w: f.w, h: f.h }, smallMark(mission, f), 'holds');
  within(out, state.tasks, f.inner.at, x + f.dx, y + f.dy);
}
const plainPart = (id, size, mark, kind = 'ok') => ({ id, kind, sizes: [size], draw: (out, box) => out.put(id, box, mark) });

/** The finished missions of a line: a group with as many beside each other as there is room for. */
function pastPart(thread, cards, words) {
  const sizes = Array.from({ length: Math.min(8, cards.length) }, (_, i) => {
    const p = packed(cards.map((c) => c.f), (i + 1) * (SMALL.w + PAST.gap) - PAST.gap, PAST.gap, PAST.gap);
    return { w: p.w + PAST.pad * 2, h: PAST.head + p.h + PAST.pad, places: p.at };
  });
  return {
    id: `fold-${thread.id}`,
    kind: 'ok',
    sizes,
    draw(out, box, { places }) {
      out.put(`fold-${thread.id}`, { ...box, holds: true }, N.pastGroup(thread, words));
      cards.forEach((card, i) => drawSmall(out, card, box.x + PAST.pad + places[i].x, box.y + PAST.head + places[i].y));
    },
  };
}

/** What is shown of a line, in the order it was asked for. @param how { full: finished ones with every strip, keep: how many of them } */
function partsOf(thread, missions, how) {
  if (!missions.length) return { parts: [plainPart(`first-${thread.id}`, N.FIRST, N.firstBox(thread), 'todo')], hidden: 0 };
  if (how.full) return { parts: missions.map(fullPart), hidden: 0 };
  const past = missions.filter(isDone);
  const asked = ui.open.has(`past:${thread.id}`);
  // One alone takes as much room as the box it would be folded into.
  const keep = asked || ui.flowAll || past.length - how.keep < 2 ? past.length : how.keep;
  const hidden = past.length - keep;
  const cards = past.slice(hidden).map((mission) => ({ mission, f: smallFrame(mission) }));
  const parts = missions.filter((m) => !isDone(m)).map(fullPart);
  const fold = asked && !ui.flowAll && past.length > how.keep;
  if (past.length && !keep) parts.unshift(plainPart(`fold-${thread.id}`, N.FOLD, N.foldBox(thread, hidden, false)));
  else if (cards.length === 1 && !hidden && !fold) parts.unshift({ id: past[0].id, kind: 'ok', sizes: [cards[0].f], draw: (out, box) => drawSmall(out, cards[0], box.x, box.y) });
  else if (cards.length) parts.unshift(pastPart(thread, cards, { n: past.length, more: hidden, open: fold }));
  return { parts, hidden };
}

/**
 * The ways a line can stand below its name: its missions one after the other, or in a few columns beside each
 * other, each as wide as its column allows. `cost` says what a way gives up against the plain one.
 */
function shapesOf(root, parts) {
  if (!parts.length) return [{ w: root.w, h: root.h, inner: 0, columns: [], cost: 0 }];
  const out = [];
  for (const wide of new Set(parts.flatMap((p) => p.sizes.map((s) => s.w)))) {
    const sizes = parts.map((p) => {
      const fits = p.sizes.filter((s) => s.w <= wide);
      return fits.length ? fits.reduce((a, b) => (b.h < a.h ? b : a)) : p.sizes.reduce((a, b) => (b.w < a.w ? b : a));
    });
    const folded = sizes.some((s) => s.folded) ? 0.04 : 0;
    for (let n = 1; n <= Math.min(6, parts.length); n += 1) {
      const columns = split(sizes.map((s) => s.h), GAP.part, n).map(([first, last]) => {
        const own = sizes.slice(first, last + 1);
        return { first, sizes: own, w: Math.max(...own.map((s) => s.w)), h: own.reduce((sum, s) => sum + s.h + GAP.part, -GAP.part) };
      });
      if (columns.length < n) break;
      const inner = columns.reduce((sum, c) => sum + c.w + GAP.beside, -GAP.beside);
      out.push({ w: Math.max(root.w, inner), h: root.h + (n > 1 ? GAP.fork : GAP.root) + Math.max(...columns.map((c) => c.h)), inner, columns, cost: folded + (n - 1) * 0.05 });
    }
  }
  return out;
}

/** A line of work with its missions below it, as one branch of the picture. */
function lineBranch(thread, missions, how, root) {
  const { parts, hidden } = partsOf(thread, missions, how);
  const id = `line-${thread.id}`;
  const kinds = missions.map(missionKind);
  return {
    hidden,
    sign: `${root.w}x${root.h}:${parts.map((p) => p.sizes.map((s) => `${s.w}x${s.h}`)).join(';')}`,
    shapes: () => shapesOf(root, parts),
    draw(out, shape, x, y) {
      const axis = x + shape.w / 2;
      const foot = y + root.h;
      const top = foot + (shape.columns.length > 1 ? GAP.fork : GAP.root);
      out.put(id, { x: axis - root.w / 2, y, w: root.w, h: root.h }, root.mark);
      let left = axis - shape.inner / 2;
      for (const column of shape.columns) {
        const mid = left + column.w / 2;
        let at = top;
        column.sizes.forEach((size, i) => {
          const part = parts[column.first + i];
          const above = i ? parts[column.first + i - 1].id : id;
          out.link(`${above}>${part.id}`, i ? [[mid, at - GAP.part], [mid, at]] : fall(axis, foot, mid, at, foot + GAP.fork / 2), part.kind);
          part.draw(out, { x: mid - size.w / 2, y: at, w: size.w, h: size.h }, size, column.w);
          at += size.h + GAP.part;
        });
        left += column.w + GAP.beside;
      }
      return [{ id, kind: kinds.includes('live') ? 'live' : kinds.includes('wait') ? 'wait' : 'ok', way: [[axis, y]] }];
    },
  };
}

// ---------------------------------------------------------------- very many missions as four lanes

/** The room in and between lanes, how many columns they may have together, and how wide those are. */
const LANE = { fork: 48, head: 44, first: 22, gap: 12, beside: 16, side: 36, more: 36, most: 10, slim: 228, wide: 304 };
/** How many missions a lane shows: on the page of its line, and on its project's. Of the finished ones as many as the other lanes leave room for. */
const ON_LINE = { need: 48, run: 50, held: 24 };
const ON_PROJECT = { need: 6, run: 8, held: 3, ok: 3 };
/** What was looked for and found is all on show, unless that is half of the line. */
const FOUND = 60;
const capsOf = (found, wanted, usual) => (ui.flowAll || (wanted && found.length <= FOUND) ? ALL : wanted ? ON_LINE : usual);
const ALL = {};
/** What the way down a lane looks like. */
const RAIL = { need: 'wait', run: 'ready', held: 'todo', ok: 'ok' };

/** Cards one after the other, each into the column that is the shortest so far. */
function stacked(heights, n) {
  const high = Array(n).fill(0);
  const at = heights.map((h) => {
    const c = high.indexOf(Math.min(...high));
    const y = high[c];
    high[c] += h + LANE.gap;
    return { c, y };
  });
  return { at, n, h: Math.max(LANE.gap, ...high) - LANE.gap };
}

/**
 * A line with very many missions: a branch for each lane, in columns below its name.
 * @param caps  how many missions a lane shows; without a number for the finished ones they fill what the others leave
 * @param view  the window, when they have all of it: then the columns are as wide as it lets them be, and nothing has to shrink
 */
function laneBranch(thread, missions, caps, root, view = null) {
  const lanes = lanesOf(missions).map((lane) => {
    const n = caps[lane.id] ?? (lane.id === 'ok' && caps !== ALL ? 0 : Infinity);
    // One more than there is room for takes no more room than the box that would say so.
    const cards = lane.missions.slice(0, n && lane.missions.length <= n + 1 ? undefined : n || 160);
    return { ...lane, cards, heights: cards.map((m) => N.cardHigh(m, lane.id)), fill: n === 0, total: lane.missions.length };
  });
  const id = `line-${thread.id}`;
  // Finished ones alone fill the window in both directions.
  const alone = lanes.length === 1 && lanes[0].fill;
  const rest = (lane, shown) => (lane.total > shown ? LANE.gap + LANE.more : 0);

  /** @param card  how wide a column is, where there is no window to go by */
  function shape(columns, card) {
    const stacks = lanes.map((lane, i) => (lane.fill ? null : stacked(lane.heights, columns[i])));
    const long = Math.max(...lanes.map((lane, i) => (stacks[i] ? stacks[i].h + rest(lane, lane.cards.length) : 0)));
    lanes.forEach((lane, i) => {
      if (stacks[i]) return;
      const space = Math.max(long, (view?.h || 0) - root.h - LANE.fork - LANE.head - LANE.first, 5 * (N.LOW.h + LANE.gap));
      const rows = (h) => Math.max(1, Math.floor((h + LANE.gap) / (N.LOW.h + LANE.gap)));
      const all = lane.total <= rows(space) * columns[i];
      stacks[i] = stacked(lane.heights.slice(0, (all ? rows(space) : rows(space - LANE.gap - LANE.more)) * columns[i]), columns[i]);
    });
    const n = columns.reduce((a, b) => a + b, 0);
    const between = (lanes.length - 1) * LANE.side + (n - lanes.length) * LANE.beside;
    const w = card || Math.max(LANE.slim, Math.min(LANE.wide, Math.floor((view.w - between) / n)));
    const own = stacks.map((s) => s.n * (w + LANE.beside) - LANE.beside);
    const inner = n * w + between;
    const tall = Math.max(...stacks.map((s, i) => s.h + rest(lanes[i], s.at.length)));
    return { w: Math.max(root.w, inner), h: root.h + LANE.fork + LANE.head + LANE.first + tall, inner, own, stacks, card: w, cost: (alone ? (LANE.most - n) * 0.02 : 0) + (card ? (N.CARD.w - card) / 1200 : 0) };
  }

  return {
    hidden: 0,
    sign: `lanes${root.w}x${root.h}:${Boolean(view)}:${lanes.map((l) => `${l.id}${l.total}${l.fill ? 'f' : ''}[${l.heights}]`).join(';')}`,
    shapes() {
      const columns = lanes.map(() => 1);
      const all = () => (view ? [shape(columns)] : [N.CARD.w, 244, LANE.slim].map((w) => shape(columns, w)));
      const out = all();
      for (let sum = lanes.length; sum < LANE.most; sum += 1) {
        // The next column goes to the longest lane that has something to put into it.
        const { stacks } = out.at(-1);
        const able = lanes.map((_, i) => i).filter((i) => (alone || !lanes[i].fill) && stacks[i].at.length > columns[i]);
        if (!able.length) break;
        columns[able.reduce((a, b) => (stacks[b].h > stacks[a].h ? b : a))] += 1;
        out.push(...all());
      }
      return out;
    },
    draw(out, s, x, y) {
      const axis = x + s.w / 2;
      const foot = y + root.h;
      const top = foot + LANE.fork;
      const first = top + LANE.head + LANE.first;
      out.put(id, { x: axis - root.w / 2, y, w: root.w, h: root.h }, root.mark);
      let left = axis - s.inner / 2;
      lanes.forEach((lane, i) => {
        const { at, n, h } = s.stacks[i];
        const w = s.own[i];
        const name = `lane-${lane.id}-${thread.id}`;
        out.link(`${id}>${name}`, fall(axis, foot, left + w / 2, top, foot + LANE.fork / 2), lane.kind);
        out.put(name, { x: left, y: top, w, h: LANE.head }, N.laneHead(thread, lane, lane.total));
        const middle = (c) => left + c * (s.card + LANE.beside) + s.card / 2;
        const last = Array(n).fill(-1);
        at.forEach(({ c, y: down }) => (last[c] = down));
        last.forEach((down, c) => down >= 0 && out.rail(`${name}/${c}`, [[middle(c), top + LANE.head], [middle(c), first + down]], RAIL[lane.id]));
        at.forEach(({ c, y: down }, k) => out.put(lane.cards[k].id, { x: middle(c) - s.card / 2, y: first + down, w: s.card, h: lane.heights[k], lane: lane.id }, N.missionCard(lane.cards[k], lane.id), 'leaf'));
        this.hidden += lane.total - at.length;
        if (lane.total > at.length) out.put(`more-${lane.id}-${thread.id}`, { x: left, y: first + h + LANE.gap, w, h: LANE.more }, N.laneMore(thread, lane, lane.total - at.length));
        left += w + LANE.side;
      });
      return [{ id, kind: lanes.some((l) => l.id === 'run') ? 'live' : lanes.some((l) => l.id === 'need') ? 'wait' : 'ok', way: [[axis, y]] }];
    },
  };
}

const HANG = { rail: 22, side: 24, gap: 16 };
/** Boxes that stand still, under each other on a rail, in one column or a few. @param boxes [{ id, w, h, mark }] */
function hangBranch(boxes) {
  const [{ w, h }] = boxes;
  return {
    hidden: 0,
    sign: `hang${boxes.length}x${w}`,
    shapes: () => Array.from({ length: Math.min(6, boxes.length) }, (_, i) => {
      const rows = Math.ceil(boxes.length / (i + 1));
      const own = rows === 1 ? 0 : HANG.rail;
      return { w: (i + 1) * (own + w + HANG.side) - HANG.side, h: rows * (h + HANG.gap) - HANG.gap, rows, rail: own, cost: 0 };
    }),
    draw: (out, { rows, rail }, x, y) => boxes.map((box, i) => {
      const left = x + Math.floor(i / rows) * (rail + w + HANG.side);
      const top = y + (i % rows) * (h + HANG.gap);
      out.put(box.id, { x: left + rail, y: top, w, h }, box.mark);
      return { id: box.id, kind: box.kind || 'ok', way: rail ? [[left + 6, top + h / 2], [left + rail, top + h / 2]] : [[left + w / 2, top]] };
    }),
  };
}

/** How well a picture reads that is as wide as the window and is rolled down: small words count against it, and so does every further window of height. */
const ease = (zoom, windows) => (zoom * Math.min(1, zoom / READ)) ** 2 / (1 + 0.25 * Math.max(0, windows - 1));

/**
 * The branches beside each other below what they belong to, in one tier or, when there are many, in a few:
 * every branch as narrow as it can be without being taller than the tier, at the height that shows all of it largest.
 */
function compose(lead, branches, view, tall = false) {
  const shapes = branches.map((b) => b.shapes());
  const heights = [...new Set(shapes.flat().map((s) => s.h))].sort((a, b) => a - b);
  const tries = heights.length > 28 ? Array.from({ length: 28 }, (_, i) => heights[Math.round((i * (heights.length - 1)) / 27)]) : heights;
  const least = (list, by) => list.reduce((a, b) => (by(b) < by(a) ? b : a));
  let best = null;
  // Among the shapes that are low enough: the narrowest, or the one that costs the reader the least.
  const wishes = [(s) => s.w * (1 + s.cost), (s) => s.cost * 1e4 + s.w];
  for (const [high, wish] of tries.flatMap((h) => wishes.map((by) => [h, by]))) {
    const picked = shapes.map((list) => {
      const fits = list.filter((s) => s.h <= high);
      return fits.length ? least(fits, wish) : least(list, (s) => s.h * 1e4 + s.w);
    });
    const cost = picked.reduce((sum, s) => sum + s.cost, 0) / picked.length;
    for (let n = 1; n <= Math.min(6, picked.length); n += 1) {
      const tiers = split(picked.map((s) => s.w), GAP.line, n).map(([from, to]) => {
        const own = picked.slice(from, to + 1);
        return { from, to, w: own.reduce((sum, s) => sum + s.w + GAP.line, -GAP.line), h: Math.max(...own.map((s) => s.h)) };
      });
      if (tiers.length < n) break;
      const rail = n > 1 ? GAP.rail : 0;
      const wide = Math.max(...tiers.map((t) => t.w));
      const w = Math.max(lead?.w || 0, rail + wide);
      const h = (lead ? lead.h + GAP.lead : 0) + tiers.reduce((sum, t) => sum + t.h + GAP.tier, -GAP.tier);
      const zoom = tall ? Math.min(1, view.w / w) : zoomOf(view, { w, h });
      const worth = (tall ? ease(zoom, (h * zoom) / view.h) : zoom) * 0.95 ** (n - 1) * (1 - cost);
      if (!best || worth > best.worth + 1e-9) best = { picked, tiers, rail, wide, w, h, zoom, worth };
    }
  }
  return best;
}

/** What was composed, as places, arrows and marks. */
function treePicture(lead, branches, s) {
  const out = sheet();
  const left = s.rail || (s.w - s.wide) / 2;
  const middle = left + s.wide / 2;
  let y = 0;
  let first = 0;
  if (lead) {
    out.put(lead.id, { x: middle - lead.w / 2, y: 0, w: lead.w, h: lead.h }, lead.mark);
    y = lead.h + GAP.lead;
    first = lead.h + GAP.lead / 2;
  }
  s.tiers.forEach((tier, n) => {
    let x = left;
    const bus = n ? y - GAP.drop : first;
    for (let i = tier.from; i <= tier.to; i += 1) {
      const ends = branches[i].draw(out, s.picked[i], x, y);
      x += s.picked[i].w + GAP.line;
      if (!lead) continue;
      for (const { id, kind, way } of ends) {
        const drop = way[0][0];
        const trunk = n ? [[middle, first], [s.rail / 2, first], [s.rail / 2, bus]] : [[middle, bus]];
        out.link(`${lead.id}>${id}`, [[middle, lead.h], ...trunk, [drop, bus], ...way], kind);
      }
    }
    y += tier.h + GAP.tier;
  });
  return { w: s.w, h: s.h, at: out.at, links: out.links, marks: out.marks };
}

/**
 * The richest way of folding at which all of it is still easy to read. When none is, the richest of those
 * that are about as large as can be: a tall mission sets the size then, and folding more would not help.
 * @param ways  from the richest to the poorest: { branches, how }
 * @param tall  whether the picture may be higher than the window
 */
function choose(id, ways, lead, tall = false) {
  const view = room();
  const tried = [];
  for (const way of ways) {
    const { branches, how } = way;
    const sign = `${view.w}x${view.h}|${branches.map((b) => b.sign).join('/')}`;
    const s = { ...once(`tree:${id}:${how}`, sign, () => compose(lead, branches, view, tall)), ...way };
    if (s.zoom >= GOOD) return s;
    tried.push(s);
  }
  const most = Math.max(...tried.map((s) => s.zoom));
  return tried.find((s) => s.zoom >= most * 0.95);
}

const oldest = (missions) => [...missions].reverse();
const LOOSE = { id: 'loose', get title() { return t('No thread', 'Chưa thuộc luồng nào'); } };
const live = (missions) => missions.flatMap((m) => tasksOf(m.id).filter((t) => t.status === 'running').map((t) => t.id));

/** More empty lines than this say nothing new, and go behind one box. */
export const EMPTY = 3;

function projectPicture(project) {
  const every = threadsOf(project.id).filter((t) => !t.archived);
  const blank = every.filter((t) => !missionsOfThread(t.id).length);
  const threads = [...every.filter((t) => !blank.includes(t)), ...blank];
  const all = missionsOf(project.id);
  const loose = all.filter((m) => !state.threads.has(m.threadId));
  const lead = { id: 'project', ...N.PROJECT, mark: N.projectBox(project) };
  if (!threads.length && !loose.length) return emptyPicture(project, lead);

  const wanted = findOf(project.id);
  const found = [...threads.map((thread) => ({ thread, all: missionsOfThread(thread.id) })), ...(loose.length ? [{ thread: LOOSE, all: loose, loose: true }] : [])].map((l) => ({ ...l, many: crowded(l.all), missions: oldest(matching(l.all, wanted)) }));
  // While something is looked for, only the lines that have it are there.
  const lanes = wanted ? found.filter((l) => l.missions.length) : found;
  if (!lanes.length) return nonePicture(wanted, lead);
  const busy = (l) => wanted || l.missions.some((m) => !isDone(m)) || ui.open.has(`past:${l.thread.id}`) || l.loose;
  const root = (l) => ({ ...N.LINE, mark: l.loose ? N.looseBox(l.all) : N.lineBox(l.thread) });
  const branch = (l, how) => (l.many ? laneBranch(l.thread, l.missions, capsOf(l.missions, wanted, ON_PROJECT), root(l)) : lineBranch(l.thread, l.missions, how, root(l)));
  const quiet = (thread) => ({ id: `line-${thread.id}`, ...N.LINE, mark: N.lineBox(thread, { more: missionsOfThread(thread.id).length }) });
  const many = blank.length > EMPTY && !wanted;
  const open = many && ui.open.has(`empty:${project.id}`);
  const none = { id: 'line-empty', ...N.LINE, mark: N.emptyBox({ project: project.id, n: blank.length, open }) };
  const aside = !many ? [] : ui.flowAll ? blank.map(quiet) : [...(open ? blank.map(quiet) : []), none];
  const drawn = many ? lanes.filter((l) => !blank.includes(l.thread)) : lanes;
  const way = (how, whole) => {
    const still = [...(whole ? [] : drawn.filter((l) => !busy(l)).map((l) => quiet(l.thread))), ...aside];
    return {
      branches: [...drawn.filter((l) => whole || busy(l)).map((l) => branch(l, how)), ...(still.length ? [hangBranch(still)] : [])],
      how: `${how.full ? 'f' : ''}${how.keep}${whole ? 'a' : ''}`,
      folds: still.length > 0,
    };
  };
  // Worked out one after the other, and only as far as needed: the richest picture that is still easy to read.
  const tall = drawn.some((l) => l.many && busy(l));
  function* ways() {
    if (ui.flowAll) return yield way({ keep: Infinity }, true);
    if (tall) return yield way({ keep: 3 }, false);
    yield way({ full: true, keep: Infinity }, true);
    for (const keep of [Infinity, 6, 3, 1]) yield way({ keep }, true);
    for (const keep of [3, 2, 1, 0]) yield way({ keep }, false);
    return undefined;
  }
  const s = choose(`p:${project.id}${wanted}`, ways(), lead, tall);
  return { ...treePicture(lead, s.branches, s), edges: [], live: live(all.filter((m) => !isDone(m))), folds: s.folds || s.branches.some((b) => b.hidden), tall };
}

/** What is left when nothing has the words that are looked for. */
function nonePicture(words, lead) {
  const branches = [hangBranch([{ id: 'none', ...N.NONE, kind: 'todo', mark: N.noneBox(words) }])];
  return { ...treePicture(lead, branches, compose(lead, branches, room())), edges: [], live: [], folds: false };
}

function linePicture(thread) {
  const all = missionsOfThread(thread.id);
  const missions = oldest(all);
  if (crowded(all)) {
    const words = findOf(thread.id);
    const found = matching(all, words);
    const root = { id: `line-${thread.id}`, ...N.ROOT, mark: N.lineRoot(thread, lanesOf(all)) };
    if (!found.length) return nonePicture(words, root);
    const branch = laneBranch(thread, found, capsOf(found, words, ON_LINE), root, room());
    const s = choose(`l:${thread.id}${words}`, [{ branches: [branch], how: 'lanes' }], null, true);
    return { ...treePicture(null, [branch], s), edges: [], live: live(found.filter((m) => !isDone(m))), folds: branch.hidden > 0, tall: true };
  }
  const root = { ...N.ROOT, mark: N.lineRoot(thread) };
  function* ways() {
    const way = (how) => ({ branches: [lineBranch(thread, missions, how, root)], how: `${how.full ? 'f' : ''}${how.keep}` });
    if (ui.flowAll) return yield way({ keep: Infinity });
    yield way({ full: true, keep: Infinity });
    for (const keep of [Infinity, 12, 6, 3, 1, 0]) yield way({ keep });
    return undefined;
  }
  const s = choose(`l:${thread.id}`, ways(), null);
  return { ...treePicture(null, s.branches, s), edges: [], live: live(missions.filter((m) => !isDone(m))), folds: s.branches[0].hidden > 0 };
}

export const EXAMPLES = bi(
  ['Read the project and list 5 things to fix first, without editing anything', 'Write tests for untested parts', 'Update the README to match the current code'],
  ['Đọc dự án và liệt kê 5 chỗ nên sửa trước, chưa sửa gì', 'Viết test cho phần chưa có test', 'Cập nhật README theo mã hiện tại'],
);
/** A project nothing was asked in yet: what a first request may look like. */
function emptyPicture(project, lead) {
  const branches = [hangBranch(EXAMPLES.map((text, i) => ({ id: `try-${i}`, ...N.TRY, kind: 'todo', mark: N.tryBox(project, text) })))];
  return { ...treePicture(lead, branches, compose(lead, branches, room())), edges: [], live: [], folds: false };
}

// ---------------------------------------------------------------- what lies over the picture

const CHIPS = [
  ['need', 'needs you', 'cần bạn', 'bang', 'tone-warn'],
  ['run', 'running', 'đang chạy', 'spinner', ''],
  ['held', 'waiting', 'chờ', 'clock', ''],
  ['ok', 'done', 'xong', 'check', 'tone-ok'],
];

/** How many tasks are in which state, or, where missions stand in lanes, how many missions. A click goes from one of them to the next. */
export function groupsOf(missions, { whole = false } = {}) {
  if (whole) return { need: [], run: [], held: [], ok: [], ...Object.fromEntries(lanesOf(missions).map((l) => [l.id, l.missions.map((m) => m.id)])) };
  const ids = new Set(missions.map((m) => m.id));
  const groups = { need: attention().filter((a) => ids.has(a.mission.id)).map((a) => a.task?.id || a.mission.id), run: [], held: [], ok: [] };
  for (const m of missions) {
    for (const task of tasksOf(m.id)) {
      const { kind } = N.lookOf(task);
      const group = { run: 'run', held: 'held', todo: 'held', ok: 'ok' }[kind];
      if (group && !(isDone(m) && group === 'held')) groups[group].push(task.id);
    }
  }
  return groups;
}

export const chips = (groups) => html`<div class="wf-chips" role="group" aria-label="${t('Filter tasks by status', 'Tìm việc theo trạng thái')}">${CHIPS.filter(([id]) => groups[id].length).map(
  ([id, en, vi, sign, tone]) => {
    const label = t(en, vi);
    return html`<button type="button" class="wf-chip" data-key="chip-${id}" data-action="flow-next" data-kind="${id}" title="${t(`${groups[id].length} ${label}. Click to jump to each`, `${groups[id].length} ${label}. Bấm để tới từng cái`)}">${icon(sign, `s ${tone}`)}<b>${groups[id].length}</b><span>${label}</span></button>`;
  },
)}</div>`;

/** The box to look for a mission in, where there are many. @param at  the project or the line of work */
export const finder = (at) => html`<label class="${cls('wf-find', { on: findOf(at) })}">${icon('search')}<input type="text" data-input="find" data-keydown="find-key" data-at="${at}" value="${findOf(at)}" placeholder="${t('Search missions', 'Tìm nhiệm vụ')}" aria-label="${t('Search missions', 'Tìm nhiệm vụ')}" spellcheck="false" autocomplete="off" />${findOf(at) ? html`<button type="button" data-action="find-clear" title="${t('Clear search (Esc)', 'Bỏ tìm (Esc)')}" aria-label="${t('Clear search', 'Bỏ tìm')}">${icon('x', 's')}</button>` : ''}</label>`;

const tool = (action, sign, title, { on = null, data = {}, label = '' } = {}) => html`<button type="button" class="${cls('wf-tool', { on })}" data-action="${action}"${raw(Object.entries(data).map(([k, v]) => ` data-${k}="${v}"`).join(''))} title="${title}" aria-label="${title}"${on === null ? '' : raw(` aria-pressed="${on ? 'true' : 'false'}"`)}>${icon(sign)}${label ? html`<span>${label}</span>` : ''}</button>`;

function tools(p, mission) {
  return html`<div class="wf-tools">
    ${p.folds || (ui.flowAll && !mission) ? segmented([['0', t('Compact', 'Gọn'), t('Collapse finished missions so the rest is easier to read', 'Gập nhiệm vụ đã xong để phần còn lại dễ đọc')], ['1', t('All', 'Tất cả'), t('Show all missions and tasks', 'Hiện mọi nhiệm vụ và mọi việc')]], ui.flowAll ? '1' : '0', 'flow-all', {}, { small: true }) : ''}
    ${p.live.length || ui.follow ? tool('flow-follow', 'target', ui.follow ? t('Stop following', 'Thôi bám theo') : t('Keep running work in view', 'Giữ việc đang chạy trong tầm nhìn'), { on: ui.follow, label: t('Follow', 'Bám theo') }) : ''}
    ${tool('flow-full', ui.full ? 'shrink' : 'expand', ui.full ? t('Exit fullscreen (Esc)', 'Thu lại (Esc)') : t('Fullscreen', 'Toàn màn hình'))}
  </div>`;
}

const MINI = { w: 176, h: 112 };
const ON_MAP = { need: 'wait', run: 'run', held: 'node', ok: 'ok' };
/** All of the picture in small. It is there only while some of it is out of sight; canvas.js puts the window on it. */
function smallMap(at) {
  const s = Math.min(MINI.w / scene.w, MINI.h / scene.h);
  const rects = [...at].map(([id, b]) => {
    const task = state.tasks.get(id);
    const mission = state.missions.get(id);
    const kind = b.lane ? ON_MAP[b.lane] : task ? N.lookOf(task).kind : mission ? (isDone(mission) ? 'box' : `box m-${missionKind(mission)}`) : b.holds ? 'box' : 'node';
    return `<rect class="m-${kind}" x="${Math.round(b.x)}" y="${Math.round(b.y)}" width="${Math.round(b.w)}" height="${Math.round(b.h)}" rx="${Math.min(10, b.h / 4)}"/>`;
  });
  return same('mini', html`<div class="wf-mini" id="wf-mini" title="${t('Drag to pan', 'Kéo để di chuyển')}" data-off><svg viewBox="0 0 ${scene.w} ${scene.h}" width="${Math.max(24, Math.round(scene.w * s))}" height="${Math.max(16, Math.round(scene.h * s))}" preserveAspectRatio="none">${raw(rects.join(''))}<rect id="wf-eye" /></svg></div>`);
}

const zoom = (view) => html`<div class="wf-zoom" role="group" aria-label="${t('Zoom', 'Thu phóng')}">${tool('flow-zoom', 'minus', t('Zoom out (−)', 'Thu nhỏ (phím −)'), { data: { by: -1 } })}<button type="button" class="wf-percent" id="wf-percent" data-action="flow-zoom" data-by="0" title="${t('Reset to 100% (0)', 'Về đúng cỡ 100% (phím 0)')}">${Math.round(view.k * 100)}%</button>${tool('flow-zoom', 'plus', t('Zoom in (+)', 'Phóng to (phím +)'), { data: { by: 1 } })}${tool('flow-fit', 'fit', t('Fit to view (F)', 'Vừa khung (phím F)'))}</div>`;

/** It hangs beside its node or its arrow, outside the picture, so it has its own size at any zoom. */
function hanging(view, { at, links }) {
  const content = nodeMenu();
  if (!content) return '';
  const [kind, id] = ui.menu.split(':');
  const cut = kind === 'cut' ? links.find((l) => l.cut?.shared && l.cut.to === id)?.cut : null;
  const b = cut ? { x: cut.x, y: cut.y - 12, w: 14 } : kind === 'cut' ? null : at.get(id);
  if (!b) return '';
  const [right, top] = [view.x + (b.x + b.w) * view.k, view.y + b.y * view.k];
  const up = top > frame.h * 0.5;
  const x = Math.round(Math.min(frame.w - 16, Math.max(320, right)));
  const y = Math.round(up ? Math.min(frame.h - 16, top + 12) : Math.max(16, top + 40 * Math.min(1, view.k)));
  // Where its node begins and ends, seen from here: place() may have to stand it beside that.
  return html`<div class="pop-wrap wf-pop wf-float" data-key="wf-pop" data-from="${Math.round(right - b.w * view.k - x)}" data-to="${Math.round(right - x)}" style="left:${x}px;top:${y}px"><div class="${cls('pop acts-pop', { up })}" data-key="pop-node" data-leave="100"${placed().style}>${content}</div></div>`;
}

// ---------------------------------------------------------------- the window

/** With the whole window for the picture the bar on top is gone: where this is, and the way up. */
function here(mission) {
  const thread = mission ? state.threads.get(mission.threadId) : state.threads.get(ui.route.threadId);
  const project = state.workspaces.get(ui.route.workspaceId);
  const up = mission && thread ? threadHash(thread) : mission || thread ? `#/w/${project.id}` : '#/';
  return html`<div class="wf-here"><a class="wf-tool" href="${up}" title="${t('Up one level', 'Lên một cấp')}" aria-label="${t('Up one level', 'Lên một cấp')}">${icon('back')}</a><b class="clip">${mission?.title || thread?.title || project.name}</b></div>`;
}

/**
 * @param box   what stands in the middle at the bottom: where work is given, or said to the team
 * @param find  the project or the line of work whose missions can be looked for by name
 */
function windowMark(id, label, picture, { missions, mission = null, box = '', find = '' }) {
  // What runs is followed by its task, or by its mission where that is one card.
  const running = [...new Set(picture.live.map((x) => (picture.at.has(x) ? x : state.tasks.get(x)?.missionId)))];
  Object.assign(scene, { id, shown: true, tall: Boolean(picture.tall), w: Math.ceil(picture.w), h: Math.ceil(picture.h), at: picture.at, edges: picture.edges, live: running, mission: mission?.id || null, groups: groupsOf(missions, { whole: picture.tall }) });
  const view = viewOf(id);
  const { lod, style } = windowLook(view);
  return html`<section class="${cls('wf', { still: !moves(), moving: view.going })}" id="wf" data-key="wf-${id}" data-lod="${lod}" style="${style}" tabindex="0" aria-label="${label}">
    <div class="wf-view"><div class="${cls('wf-grid', { panning: panning() })}" id="wf-grid" style="${gridLook(view)}"></div><div class="wf-stage" id="wf-stage" style="${stageLook(view)}">
      ${same('links', lines(picture.links, scene.w, scene.h))}${dots(picture.links)}
      ${picture.marks}
      <svg class="wf-links wf-over" width="${scene.w}" height="${scene.h}" aria-hidden="true"><path id="wf-draft" /></svg>
    </div></div>
    <div class="wf-top wf-float"><div class="wf-left">${ui.full ? here(mission) : ''}${chips(scene.groups)}${find ? finder(find) : ''}</div>${tools(picture, mission)}</div>
    ${picture.tall ? html`<div class="wf-bar wf-float" id="wf-bar" title="${t('Drag to scroll', 'Kéo để cuộn')}"><i style="${thumbLook(view)}"></i></div>` : ''}
    <div class="wf-foot wf-float" id="wf-foot"><div class="wf-corner">${smallMap(picture.at)}</div><div class="wf-box">${box}</div><div class="wf-corner end">${zoom(view)}</div></div>
    ${hanging(view, picture)}
  </section>`;
}

/** Below this the picture would be a stamp: the same tree then runs down the page. */
export const narrow = () => page.w < 720;

export const projectFlow = (project, box) => windowMark(`p:${project.id}`, t(`Workflow for project ${project.name}`, `Workflow của dự án ${project.name}`), projectPicture(project), { missions: matching(missionsOf(project.id), findOf(project.id)), box, find: crowded(missionsOf(project.id)) && project.id });
export const lineFlow = (thread, box) => windowMark(`t:${thread.id}`, t(`Workflow for thread ${thread.title}`, `Workflow của luồng ${thread.title}`), linePicture(thread), { missions: matching(missionsOfThread(thread.id), findOf(thread.id)), box, find: crowded(missionsOfThread(thread.id)) && thread.id });
export const missionFlow = (mission, box) => windowMark(`m:${mission.id}`, t(`Workflow for mission ${mission.title}`, `Workflow của nhiệm vụ ${mission.title}`), missionPicture(mission), { missions: [mission], mission, box });
