// The window a workflow is looked at through. It is dragged, zoomed, made to fit, told to follow what runs,
// and arrows are drawn in it. One workflow is on screen at a time, in #wf; what stands in it comes from
// views/workflow.js, which leaves its places here (`scene`).
import { closesLoop, follows, kin } from './layout.js';
import { act, api, invalidate, leaderAsks, state, tasksOf, toast, ui } from './store.js';

const MIN = 0.08;
const MAX = 1.6;

/** What is drawn: its size, where every node stands, and the tasks among them in the order of the chips. */
export const scene = { id: '', shown: false, w: 1, h: 1, at: new Map(), edges: [], live: [], mission: null, groups: {} };

/** The window's size. Measured after every drawing; before the first one, about what it will be. */
export const frame = { w: Math.max(320, innerWidth - (innerWidth < 1024 ? 0 : 256)), h: Math.max(320, innerHeight - 210) };

/** How wide the page is: on a narrow one the workflow is a tree that runs down instead. */
export const page = { w: innerWidth - (innerWidth < 1024 ? 0 : 256) };

/** What lies over the edges of the picture: the chips and the tools on top, the box at the foot, the panel of a task on the right. */
const EDGE = { crown: 20, side: 24, foot: 24 };
const covered = { top: 64, left: 0, right: innerWidth < 1280 ? 0 : Infinity, foot: 72, side: 0 };
/** Whether the head of a picture has room between the chips and the tools: a flow that runs down needs the height. */
const crowned = () => covered.right - covered.left >= 340;

export function viewOf(id) {
  let view = ui.map.get(id);
  if (!view) ui.map.set(id, (view = { x: 0, y: 0, k: 1, own: false, fresh: true, to: '' }));
  return view;
}

/** The part of the window a picture is fitted into. */
export const room = (top = crowned() ? EDGE.crown : covered.top) => ({ w: Math.max(200, frame.w - EDGE.side * 2), h: Math.max(160, frame.h - top - covered.foot - 32) });

const still = matchMedia('(prefers-reduced-motion: reduce)');
export const moves = () => ui.motion && !still.matches;

// ---------------------------------------------------------------- how it looks from there

/** near: every word; soft: every word there is room for; mid: names and states; far: names. Words grow against the zoom to stay readable. */
const levelAt = (k) => (k >= 0.86 ? 'near' : k >= 0.55 ? 'soft' : k >= 0.4 ? 'mid' : 'far');
const grow = (k) => Math.round(Math.min(3.2, Math.max(1, 0.86 / k)) * 10) / 10;
const n1 = (n) => Math.round(n * 10) / 10;

/** The attributes of the window and of the picture in it. A redraw writes the same, so nothing jumps. */
export function windowLook(view) {
  let step = 24 * view.k;
  while (step < 16) step *= 2;
  return { lod: levelAt(view.k), style: `--up:${grow(view.k)};background-position:${n1(view.x)}px ${n1(view.y)}px;background-size:${n1(step)}px ${n1(step)}px` };
}
export const stageLook = (view) => `width:${scene.w}px;height:${scene.h}px;transform:translate(${n1(view.x)}px,${n1(view.y)}px) scale(${Math.round(view.k * 1e4) / 1e4})`;

/** Whether some of the picture is out of sight: only then the small map is worth its place. */
export const partly = (view) => view.x < -2 || view.y < -2 || view.x + scene.w * view.k > frame.w + 2 || view.y + scene.h * view.k > frame.h + 2;
/** The window on the small map, in the picture's own measures. */
export const eye = (view) => ({ x: n1(-view.x / view.k), y: n1(-view.y / view.k), width: n1(frame.w / view.k), height: n1(frame.h / view.k) });

let rest = 0;
/** @param going  on the move: the picture is then moved as one piece and drawn sharp again once it rests */
function paint(going = false) {
  const el = document.getElementById('wf');
  const stage = document.getElementById('wf-stage');
  if (!el || !stage) return;
  if (going) {
    clearTimeout(rest);
    el.classList.add('moving');
    rest = setTimeout(() => document.getElementById('wf')?.classList.remove('moving'), 180);
  }
  const view = viewOf(scene.id);
  const { lod, style } = windowLook(view);
  if (el.dataset.lod !== lod) el.dataset.lod = lod;
  if (el.getAttribute('style') !== style) el.setAttribute('style', style);
  const look = stageLook(view);
  if (stage.getAttribute('style') !== look) stage.setAttribute('style', look);
  const percent = document.getElementById('wf-percent');
  if (percent) percent.textContent = `${Math.round(view.k * 100)}%`;
  const mini = document.getElementById('wf-mini');
  if (mini) {
    mini.toggleAttribute('data-off', !partly(view));
    const rect = document.getElementById('wf-eye');
    for (const [name, value] of Object.entries(eye(view))) rect?.setAttribute(name, value);
  }
}

// ---------------------------------------------------------------- where to look

/** The view that shows a box of the picture as large as it can be, but not larger than `most`. */
function fit({ x, y, w, h }, { most = 1, least = MIN, top = covered.top } = {}) {
  const { w: rw, h: rh } = room(top);
  const k = Math.max(least, Math.min(most, rw / w, rh / h));
  return { k, x: EDGE.side + (rw - w * k) / 2 - x * k, y: top + Math.max(0, (rh - h * k) / 2) - y * k };
}
/** All of it. What stands on top is level with the chips and the tools as long as it is clear of both. */
function whole() {
  const all = { x: 0, y: 0, w: scene.w, h: scene.h };
  if (!crowned()) return fit(all);
  const to = fit(all, { top: EDGE.crown });
  const clear = (b) => to.y + b.y * to.k >= covered.top - 4 || (to.x + b.x * to.k >= covered.left + 12 && to.x + (b.x + b.w) * to.k <= covered.right - 12);
  return [...scene.at.values()].every(clear) ? to : fit(all);
}
const around = (ids) => {
  const all = ids.map((id) => scene.at.get(id)).filter(Boolean);
  if (!all.length) return null;
  const [x, y] = [Math.min(...all.map((b) => b.x)), Math.min(...all.map((b) => b.y))];
  return { x, y, w: Math.max(...all.map((b) => b.x + b.w)) - x, h: Math.max(...all.map((b) => b.y + b.h)) - y };
};

/** Where the picture belongs as long as the user has not moved it: all of it, or what is running. */
function wanted() {
  if (ui.follow) {
    const box = around(scene.live);
    if (box) return fit({ x: box.x - 60, y: box.y - 40, w: box.w + 120, h: box.h + 80 }, { least: 0.55 });
  }
  return whole();
}

let glide = 0;
/** Where the picture is going, while it is still on its way. */
let goal = null;
const halt = () => {
  cancelAnimationFrame(glide);
  glide = 0;
  goal = null;
};

/** Move the window there: at once, or in one smooth move that keeps its speed even while it zooms. */
function moveTo(to, { ms = 420, now = false } = {}) {
  halt();
  const view = viewOf(scene.id);
  if (now || !moves()) {
    Object.assign(view, { x: to.x, y: to.y, k: to.k });
    paint();
    return;
  }
  goal = { x: to.x, y: to.y, k: to.k };
  const from = { x: view.x, y: view.y, k: view.k };
  const middle = (v) => [(frame.w / 2 - v.x) / v.k, (frame.h / 2 - v.y) / v.k];
  const [a, b] = [middle(from), middle(to)];
  const start = performance.now();
  const step = (t) => {
    const p = Math.min(1, (t - start) / ms);
    const e = 1 - (1 - p) ** 3;
    view.k = from.k * (to.k / from.k) ** e;
    view.x = frame.w / 2 - (a[0] + (b[0] - a[0]) * e) * view.k;
    view.y = frame.h / 2 - (a[1] + (b[1] - a[1]) * e) * view.k;
    if (p >= 1) {
      Object.assign(view, { x: to.x, y: to.y, k: to.k });
      goal = null;
    }
    paint(true);
    glide = p < 1 ? requestAnimationFrame(step) : 0;
  };
  glide = requestAnimationFrame(step);
}

const own = () => {
  const view = viewOf(scene.id);
  view.own = true;
  if (ui.follow) {
    ui.follow = false;
    invalidate();
  }
  return view;
};

/** Zoom around a point of the window. */
function zoomAt(px, py, factor, smooth = false) {
  const view = own();
  const k = Math.min(MAX, Math.max(MIN, view.k * factor));
  const to = { k, x: px - (px - view.x) * (k / view.k), y: py - (py - view.y) * (k / view.k) };
  moveTo(to, { ms: 180, now: !smooth });
}
export const zoomBy = (factor) => zoomAt(frame.w / 2, frame.h / 2, factor, true);
export const zoomTo = (k) => zoomAt(frame.w / 2, frame.h / 2, k / viewOf(scene.id).k, true);

/** All of it in the window again, and kept there. */
export function fitAll() {
  const view = viewOf(scene.id);
  view.own = false;
  view.to = '';
  ui.follow = false;
}

/** Bring a node to the middle, large enough to read; the picture then stays where it is. */
function lookAt(id) {
  const box = scene.at.get(id);
  if (!box) return;
  own();
  const k = Math.max(viewOf(scene.id).k, 0.85);
  const { w, h } = room(covered.top);
  moveTo({ k, x: EDGE.side + (w - covered.side) / 2 - (box.x + box.w / 2) * k, y: covered.top + h / 2 - (box.y + box.h / 2) * k });
  // Looked at once more, it lights up once more.
  clearTimeout(fading);
  const mark = document.querySelector('#wf-stage .flash');
  mark?.classList.remove('flash');
  void mark?.offsetWidth;
  flash = id;
  fading = setTimeout(() => {
    flash = null;
    lightUp();
  }, 1600);
  lightUp();
}

/** The node of its mission a run of the leader belongs to. */
function nodeOf(run) {
  const ask = (state.missions.get(run.missionId)?.requests || []).find((r) => r.runId === run.id);
  return ask ? `ask-${ask.id}` : { final: 'gate', report: 'end' }[run.kind] || 'start';
}

/** What stands for a task or a mission in the picture: itself, else the box it is in or behind. */
function standsFor(id) {
  if (scene.at.has(id)) return id;
  const task = state.tasks.get(id);
  const mission = state.missions.get(task ? task.missionId : id);
  if (!mission) return '';
  const asks = leaderAsks(mission);
  if (scene.mission === mission.id) return asks ? nodeOf(asks) : mission.status === 'review' ? 'end' : 'start';
  return [mission.id, `fold-${mission.threadId}`, `line-${mission.threadId}`, 'fold-loose', 'line-loose'].find((x) => scene.at.has(x)) || '';
}

/** The same where the workflow is a tree down the page: the page goes there. */
function goToNext(ids) {
  const mark = (id) => document.querySelector(`.tree-wrap :is([data-task="${CSS.escape(id)}"], [data-mission="${CSS.escape(id)}"])`);
  const there = ids.filter(mark);
  if (!there.length) return;
  last = there[(there.indexOf(last) + 1) % there.length];
  const el = mark(last).closest('.tc, .tn, .te, .gate, .mf, .mp') || mark(last);
  el.scrollIntoView({ block: 'center', behavior: moves() ? 'smooth' : 'auto' });
  el.animate([{ outline: '3px solid var(--focus)', outlineOffset: '2px' }, { outline: '3px solid transparent', outlineOffset: '2px' }], { duration: 1600, easing: 'ease-in' });
}

/** The next of some nodes after the one looked at last, round and round. */
let last = '';
export function lookAtNext(ids) {
  if (!scene.shown) return goToNext(ids);
  const there = [...new Set(ids.map(standsFor).filter(Boolean))];
  if (!there.length) return;
  last = there[(there.indexOf(last) + 1) % there.length];
  lookAt(last);
}

/** Move just far enough that a node is in sight, clear of what lies over the picture. */
function reveal(id, { now = false } = {}) {
  const box = scene.at.get(id);
  if (!box) return;
  const view = goal || viewOf(scene.id);
  const [x1, y1] = [view.x + box.x * view.k, view.y + box.y * view.k];
  const [x2, y2] = [x1 + box.w * view.k, y1 + box.h * view.k];
  const need = (a, b, from, to) => (b - a > to - from ? from - a : a < from ? from - a : b > to ? to - b : 0);
  const dx = need(x1, x2, EDGE.side, frame.w - EDGE.side - covered.side);
  const dy = need(y1, y2, covered.top, frame.h - covered.foot - 12);
  if (dx || dy) moveTo({ k: view.k, x: view.x + dx, y: view.y + dy }, { ms: 260, now });
}

// ---------------------------------------------------------------- after every drawing

const seen = new ResizeObserver(() => settle());
let watched = null;
let shown = '';
let opened = null;

/** The node whose panel is open: a task, or the place in the flow where that run of the leader belongs. */
function openNode() {
  if (ui.taskId) return standsFor(ui.taskId);
  const run = state.runs.get(ui.planRunId);
  return run && run.missionId === scene.mission ? nodeOf(run) : '';
}

/** Measure the window, put the picture where it belongs, and mark again what is pointed at. */
export function settle() {
  const wide = document.getElementById('content')?.clientWidth || page.w;
  if (wide !== page.w) {
    page.w = wide;
    invalidate();
  }
  const el = document.getElementById('wf');
  if (watched !== el) {
    if (watched) seen.unobserve(watched);
    if (el) seen.observe(el);
    watched = el;
  }
  if (!el || !document.getElementById('wf-stage')) {
    shown = '';
    return;
  }
  const [w, h] = [el.clientWidth, el.clientHeight];
  covered.foot = document.getElementById('wf-foot')?.offsetHeight || EDGE.foot;
  covered.side = document.querySelector('#drawer.over:not([data-leaving])')?.offsetWidth || 0;
  const had = crowned();
  const bar = el.querySelector('.wf-top');
  const [chips, tools] = bar.children;
  Object.assign(covered, { top: bar.offsetTop * 2 + bar.offsetHeight, left: bar.offsetLeft + chips.offsetLeft + chips.offsetWidth, right: bar.offsetLeft + tools.offsetLeft });
  const resized = w !== frame.w || h !== frame.h || had !== crowned();
  if (resized) {
    Object.assign(frame, { w, h });
    // The picture may be folded otherwise in a window of another size.
    invalidate();
  }
  const view = viewOf(scene.id);
  const arrived = shown !== scene.id;
  shown = scene.id;
  let placed = false;
  if (!view.own) {
    const to = wanted();
    const key = [to.x, to.y, to.k].map((n) => n.toFixed(3)).join();
    if (key !== view.to) {
      moveTo(to, { now: arrived || view.fresh || resized });
      view.to = key;
      placed = true;
    }
  }
  view.fresh = false;
  // What has its panel open stays in sight, also when the picture has just been put somewhere else.
  const now = ui.taskId || ui.planRunId;
  if (opened !== now || placed) {
    opened = now;
    if (opened) reveal(openNode(), { now: arrived });
  }
  paint();
  lightUp();
  if (link?.going) showLink();
}

// ---------------------------------------------------------------- what belongs together with what is pointed at

let over = null;
let flash = null;
let fading = 0;
let wait = 0;
function lightUp() {
  const stage = document.getElementById('wf-stage');
  if (!stage) return;
  const id = over && scene.at.has(over) ? over : null;
  const near = id && scene.mission && scene.edges.length > 3 ? kin([...scene.at.keys()], scene.edges, id) : null;
  stage.classList.toggle('lit', Boolean(near));
  if (near || stage.dataset.lit) {
    for (const el of stage.querySelectorAll('[data-node]')) el.classList.toggle('kin', Boolean(near?.has(el.dataset.node)));
    for (const el of stage.querySelectorAll('[data-link]')) {
      const [from, to] = el.dataset.link.split('>');
      el.classList.toggle('kin', Boolean(near?.has(from) && near.has(to)));
    }
    if (near) stage.dataset.lit = '1';
    else delete stage.dataset.lit;
  }
  for (const el of stage.querySelectorAll('.flash')) if (el.dataset.node !== flash) el.classList.remove('flash');
  if (flash) stage.querySelector(`[data-node="${CSS.escape(flash)}"]`)?.classList.add('flash');
}

function pointTo(target) {
  if (drag || link) return;
  const id = target?.closest?.('#wf-stage [data-node]')?.dataset.node || null;
  if (id === over) return;
  clearTimeout(wait);
  // Passing over a card on the way somewhere else should not dim the rest.
  wait = setTimeout(() => {
    over = id;
    lightUp();
  }, id ? 260 : 80);
}

// ---------------------------------------------------------------- making a task wait for another one

let link = null;
const draftOf = () => document.getElementById('wf-draft');

/** Where a point of the page is in the picture. */
function inScene(event) {
  const view = viewOf(scene.id);
  const box = document.getElementById('wf').getBoundingClientRect();
  return [(event.clientX - box.left - view.x) / view.k, (event.clientY - box.top - view.y) / view.k];
}

/** Whether a task can be made to wait for `from`: it has not begun, does not wait for it yet, and nothing would wait for itself. */
function mayWait(id, from) {
  const task = state.tasks.get(id);
  if (!task || id === from || task.status !== 'todo' || task.missionId !== state.tasks.get(from)?.missionId) return false;
  const all = tasksOf(task.missionId);
  const [ids, edges] = [all.map((t) => t.id), all.flatMap((t) => (t.deps || []).map((d) => [d, t.id]))];
  return !follows(ids, edges, from, id) && !closesLoop(ids, edges, from, id);
}

function pull({ clientX, clientY }) {
  if (!link.going && Math.hypot(clientX - link.x, clientY - link.y) < 5) return;
  link.going = true;
  link.at = { clientX, clientY };
  showLink();
}

/** The arrow being drawn, and where it may end. A redraw of the page takes all of this away, so it is put there again. */
function showLink() {
  const event = link.at;
  const stage = document.getElementById('wf-stage');
  const draft = draftOf();
  const box = scene.at.get(link.from);
  if (!stage || !draft || !box) return;
  if (!stage.classList.contains('linking')) {
    stage.classList.add('linking');
    for (const el of stage.querySelectorAll('[data-node]')) el.classList.toggle('can', mayWait(el.dataset.node, link.from));
  }
  const [x, y] = inScene(event);
  const [a, b] = [box.x + box.w / 2, box.y + box.h];
  const m = (b + y) / 2;
  draft.setAttribute('d', `M${a},${b}C${a},${m} ${x},${m} ${x},${y}`);
  const under = document.elementFromPoint(event.clientX, event.clientY)?.closest('#wf-stage [data-node].can');
  link.to = under?.dataset.node || null;
  for (const el of stage.querySelectorAll('.aim')) if (el !== under) el.classList.remove('aim');
  under?.classList.add('aim');
}

function letGo() {
  const { from, to, going, at: end } = link;
  link = null;
  const stage = document.getElementById('wf-stage');
  draftOf()?.removeAttribute('d');
  stage?.classList.remove('linking');
  for (const el of stage?.querySelectorAll('.can, .aim') || []) el.classList.remove('can', 'aim');
  if (!going) return;
  swallow = true;
  setTimeout(() => (swallow = false), 60);
  if (to) setDeps(to, [...(state.tasks.get(to).deps || []), from], from);
  else if (document.elementFromPoint(end.clientX, end.clientY)?.closest('#wf-stage [data-node]')) toast('Chỉ nối được sang việc chưa chạy và chưa chờ việc này, và không tạo vòng lặp.', 'info');
  // Let go over nothing: a new task belongs there.
  else setTimeout(() => stage?.querySelector(`[data-node="${CSS.escape(from)}"] .port`)?.click(), 80);
}

/**
 * Change what a task waits for. Two tasks that write the same file keep an order whatever is asked,
 * so the server may put an arrow back: then the user is told why.
 */
export const setDeps = (id, deps, added = null) =>
  act(`deps:${id}`, async () => {
    const before = state.tasks.get(id);
    const after = await api('PATCH', `/api/tasks/${id}`, { deps });
    state.tasks.set(id, after);
    const name = (t) => `«${state.tasks.get(t)?.title || ''}»`;
    if (added) toast(`${name(id)} giờ chờ ${name(added)}.`, 'ok');
    else {
      const gone = (before.deps || []).find((d) => !deps.includes(d));
      if (after.deps?.includes(gone)) toast(`Hai việc này cùng sửa một tệp nên vẫn phải chạy lần lượt. Muốn chạy song song thì sửa danh sách tệp của một trong hai việc.`, 'warn');
      else toast(`${name(id)} không chờ ${name(gone)} nữa.`, 'ok');
    }
  });

// ---------------------------------------------------------------- hands on it

const fingers = new Map();
let drag = null;
let pinch = null;
let swallow = false;

const FREE = '.wf-float, input, textarea, select';
const inWindow = (event) => event.target.closest?.('#wf') && !event.target.closest(FREE);

function grab(event) {
  if (!event.target.closest?.('#wf')) return;
  if (event.target.closest('#wf-mini')) {
    drag = { mini: true };
    fromMini(event);
    event.preventDefault();
    return;
  }
  const port = event.target.closest('.port');
  if (port && event.button === 0) {
    link = { from: port.dataset.task, to: null, x: event.clientX, y: event.clientY, going: false };
    return;
  }
  if (event.target.closest(FREE) || (event.button !== 0 && event.button !== 1)) return;
  if (event.button === 1) event.preventDefault();
  halt();
  fingers.set(event.pointerId, [event.clientX, event.clientY]);
  const view = viewOf(scene.id);
  if (fingers.size === 2) {
    const [a, b] = [...fingers.values()];
    pinch = { far: Math.hypot(a[0] - b[0], a[1] - b[1]) };
    drag = null;
    return;
  }
  drag = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y, id: event.pointerId, going: false };
}

function moveHand(event) {
  if (link) return pull(event);
  if (drag?.mini) return fromMini(event);
  if (fingers.has(event.pointerId)) fingers.set(event.pointerId, [event.clientX, event.clientY]);
  if (pinch && fingers.size === 2) {
    const [a, b] = [...fingers.values()];
    const far = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const box = document.getElementById('wf').getBoundingClientRect();
    zoomAt((a[0] + b[0]) / 2 - box.left, (a[1] + b[1]) / 2 - box.top, far / pinch.far);
    pinch.far = far;
    return undefined;
  }
  if (!drag) return undefined;
  const [dx, dy] = [event.clientX - drag.x, event.clientY - drag.y];
  if (!drag.going) {
    if (Math.hypot(dx, dy) < 5) return undefined;
    drag.going = true;
    const el = document.getElementById('wf');
    el?.setPointerCapture(drag.id);
    el?.classList.add('panning');
    closePop();
  }
  const view = own();
  view.x = drag.vx + dx;
  view.y = drag.vy + dy;
  paint(true);
  return undefined;
}

function release(event) {
  if (link) letGo();
  fingers.delete(event.pointerId);
  if (fingers.size < 2) pinch = null;
  if (drag?.going) {
    document.getElementById('wf')?.classList.remove('panning');
    // The click that ends a drag means nothing.
    swallow = true;
    setTimeout(() => (swallow = false), 60);
  }
  drag = null;
}

/** The small map moves the window to where it is pressed. */
function fromMini(event) {
  const box = document.querySelector('#wf-mini svg').getBoundingClientRect();
  const view = own();
  halt();
  const x = ((event.clientX - box.left) / box.width) * scene.w;
  const y = ((event.clientY - box.top) / box.height) * scene.h;
  view.x = frame.w / 2 - x * view.k;
  view.y = frame.h / 2 - y * view.k;
  paint(true);
}

/** A menu of a node hangs beside the picture: once that moves, it would point at nothing. */
function closePop() {
  if (!/^(node|cut):/.test(ui.menu || '')) return;
  ui.menu = null;
  invalidate();
}

/** A wheel turns in steps of 120; two fingers on a pad move in any amount, and sideways too. */
let pad = 0;
function roll(event) {
  if (!inWindow(event)) return;
  event.preventDefault();
  halt();
  closePop();
  const box = document.getElementById('wf').getBoundingClientRect();
  const [px, py] = [event.clientX - box.left, event.clientY - box.top];
  if (event.ctrlKey || event.metaKey) {
    zoomAt(px, py, Math.exp(-event.deltaY * (Math.abs(event.deltaY) >= 50 ? 0.002 : 0.01)));
    return;
  }
  const turn = event.wheelDeltaY || 0;
  const wheel = event.deltaMode === 1 || (!event.deltaX && turn && turn % 120 === 0);
  const now = performance.now();
  if (!wheel || now - pad < 300) {
    pad = now;
    const view = own();
    view.x -= event.shiftKey ? event.deltaY : event.deltaX;
    view.y -= event.shiftKey ? 0 : event.deltaY;
    paint(true);
    return;
  }
  zoomAt(px, py, Math.exp(-Math.sign(event.deltaY) * Math.min(240, Math.abs(event.deltaY)) * 0.0016), true);
}

const PAN = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] };
function keys(event) {
  if (event.ctrlKey || event.metaKey || event.altKey || !event.target.closest?.('#wf') || event.target.closest(FREE)) return;
  const by = PAN[event.key];
  if (by) {
    const view = own();
    moveTo({ k: view.k, x: view.x + by[0], y: view.y + by[1] }, { ms: 120 });
  } else if (event.key === '+' || event.key === '=') zoomBy(1.25);
  else if (event.key === '-') zoomBy(1 / 1.25);
  else if (event.key === '0') zoomTo(1);
  else if (event.key === 'f') {
    fitAll();
    invalidate();
  } else return;
  event.preventDefault();
}

/** Wire it once: the workflow comes and goes inside `root`. */
export function wire(root) {
  addEventListener('resize', settle);
  root.addEventListener('pointerdown', grab);
  root.addEventListener('pointermove', moveHand);
  root.addEventListener('pointerup', release);
  root.addEventListener('pointercancel', release);
  root.addEventListener('wheel', roll, { passive: false });
  root.addEventListener('keydown', keys);
  root.addEventListener('dblclick', (event) => {
    if (!inWindow(event) || event.target.closest('[data-node]')) return;
    const box = document.getElementById('wf').getBoundingClientRect();
    zoomAt(event.clientX - box.left, event.clientY - box.top, 1.6, true);
  });
  root.addEventListener('click', (event) => {
    if (!swallow || !event.target.closest('#wf')) return;
    swallow = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);
  // Links and images of the picture are not things to drag out of it.
  root.addEventListener('dragstart', (event) => {
    if (event.target.closest?.('#wf-stage')) event.preventDefault();
  });
  document.addEventListener('pointerover', (event) => {
    if (event.pointerType !== 'touch') pointTo(event.target);
  });
  document.addEventListener('focusin', (event) => {
    if (!event.target.matches?.(':focus-visible')) return;
    const id = event.target.closest('#wf-stage [data-node]')?.dataset.node;
    if (id) reveal(id);
    pointTo(event.target);
  });
}
