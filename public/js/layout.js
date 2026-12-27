// Where everything in a workflow stands. Pure geometry: it knows boxes and arrows, nothing of the page.
// Every picture runs from top to bottom.
//
//   layered()  one mission: a row per step, each box as early as what it waits for allows
//   fitted()   the same, folded so that all of it can be read in a window of a given size
//   packed()   boxes in rows, like words in lines
//   split()    a list in a few parts of about the same length
//   road()     a way along points, with round corners

const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const median = (list) => {
  const s = [...list].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const r1 = (n) => Math.round(n * 10) / 10;

// ---------------------------------------------------------------- the graph

/** Edges between known boxes, each once, without the ones that would close a loop. */
function sound(ids, edges) {
  const out = new Map(ids.map((id) => [id, []]));
  const seen = new Set();
  for (const [from, to] of edges) {
    const key = `${from}>${to}`;
    if (from === to || !out.has(from) || !out.has(to) || seen.has(key)) continue;
    seen.add(key);
    out.get(from).push(to);
  }
  const state = new Map();
  const visit = (id) => {
    state.set(id, 1);
    out.set(
      id,
      out.get(id).filter((to) => {
        if (state.get(to) === 1) return false;
        if (!state.has(to)) visit(to);
        return true;
      }),
    );
    state.set(id, 2);
  };
  for (const id of ids) if (!state.has(id)) visit(id);
  return out;
}

/** Every box that comes after a box, directly or not. */
function reach(ids, out) {
  const after = new Map();
  const visit = (id) => {
    if (after.has(id)) return after.get(id);
    const all = new Set();
    after.set(id, all);
    for (const to of out.get(id)) {
      all.add(to);
      for (const far of visit(to)) all.add(far);
    }
    return all;
  };
  for (const id of ids) visit(id);
  return after;
}

/** Whether an arrow from → to would close a loop: something then waits for itself. */
export function closesLoop(ids, edges, from, to) {
  if (from === to) return true;
  return reach(ids, sound(ids, edges)).get(to)?.has(from) || false;
}

/** Whether `to` already comes after `from`, straight or by way of others: an arrow between them would say nothing new. */
export const follows = (ids, edges, from, to) => reach(ids, sound(ids, edges)).get(from)?.has(to) || false;

/** What belongs to a box: everything it waits for and everything that waits for it. */
export function kin(ids, edges, id) {
  const out = sound(ids, edges);
  const after = reach(ids, out);
  return new Set([id, ...(after.get(id) || []), ...ids.filter((other) => after.get(other).has(id))]);
}

// ---------------------------------------------------------------- one mission

/** Between two arrows that run side by side past the boxes of a step. */
const THIN = 10;

/**
 * Place the centres of a row as near to where they want to be as their sizes and order allow
 * (least squares: pool the neighbours that would overlap and move them together).
 */
function settle(row, wish, gap) {
  const off = [0];
  for (let i = 1; i < row.length; i += 1) {
    const [a, b] = [row[i - 1], row[i]];
    off.push(off[i - 1] + (a.w + b.w) / 2 + (a.thin && b.thin ? THIN : gap));
  }
  const pools = [];
  row.forEach((box, i) => {
    const weight = box.thin ? 3 : 1;
    pools.push({ sum: (wish[i] - off[i]) * weight, weight, n: 1 });
    while (pools.length > 1 && pools.at(-2).sum / pools.at(-2).weight > pools.at(-1).sum / pools.at(-1).weight) {
      const last = pools.pop();
      const into = pools.at(-1);
      into.sum += last.sum;
      into.weight += last.weight;
      into.n += last.n;
    }
  });
  let i = 0;
  for (const pool of pools) for (let k = 0; k < pool.n; k += 1, i += 1) row[i].c = pool.sum / pool.weight + off[i];
}

function crossings(rows) {
  let n = 0;
  for (let r = 0; r + 1 < rows.length; r += 1) {
    const ends = rows[r].flatMap((box, i) => box.next.map((to) => [i, to.at]));
    for (let i = 0; i < ends.length; i += 1) for (let j = i + 1; j < ends.length; j += 1) if ((ends[i][0] - ends[j][0]) * (ends[i][1] - ends[j][1]) < 0) n += 1;
  }
  return n;
}

/** Order every row so that as few arrows cross as a handful of sweeps can manage. */
function untangle(rows) {
  const number = () => rows.forEach((row) => row.forEach((box, i) => (box.at = i)));
  number();
  let best = { n: crossings(rows), order: rows.map((r) => [...r]) };
  for (let sweep = 0; sweep < 10 && best.n; sweep += 1) {
    const forth = sweep % 2 === 0;
    for (const row of forth ? rows.slice(1) : rows.slice(0, -1).reverse()) {
      const weigh = new Map(row.map((box) => {
        const near = forth ? box.prev : box.next;
        return [box, near.length ? (sweep < 6 ? median : mean)(near.map((o) => o.at)) : box.at];
      }));
      row.sort((a, b) => weigh.get(a) - weigh.get(b) || a.at - b.at);
      row.forEach((box, i) => (box.at = i));
    }
    const n = crossings(rows);
    if (n < best.n) best = { n, order: rows.map((r) => [...r]) };
  }
  best.order.forEach((order, r) => rows[r].splice(0, order.length, ...order));
  number();
}

/** Points as an SVG path: smooth from one step to the next, square with round corners on longer ways. */
function pen() {
  const at = (x, y) => `${r1(x)},${r1(y)}`;
  let d = '';
  let here = null;
  return {
    from(p) {
      d += `M${at(...p)}`;
      here = p;
    },
    line(p) {
      d += `L${at(...p)}`;
      here = p;
    },
    /** It leaves downward and arrives downward. */
    glide(p) {
      const m = (here[1] + p[1]) / 2;
      d += Math.abs(here[0] - p[0]) < 0.5 ? `L${at(here[0], p[1])}` : `C${at(here[0], m)} ${at(p[0], m)} ${at(...p)}`;
      here = p;
    },
    square(points, r) {
      const all = [here, ...points];
      for (let i = 1; i < all.length - 1; i += 1) {
        const [p, c, n] = [all[i - 1], all[i], all[i + 1]];
        const long = (q) => Math.hypot(q[0] - c[0], q[1] - c[1]);
        const cut = Math.min(r, long(p) / 2, long(n) / 2);
        const near = (q) => (long(q) ? [c[0] + ((q[0] - c[0]) * cut) / long(q), c[1] + ((q[1] - c[1]) * cut) / long(q)] : c);
        d += `L${at(...near(p))}Q${at(...c)} ${at(...near(n))}`;
      }
      d += `L${at(...all.at(-1))}`;
      here = all.at(-1);
    },
    end: () => d,
  };
}

/**
 * Who stands in which step: as early as what it waits for allows, and no row wider than `wide`: what does
 * not fit moves on to the next one, those that much depends on first.
 */
function stepsOf(ids, kept, widthOf, wide, gap) {
  const before = new Map(ids.map((id) => [id, []]));
  const next = new Map(ids.map((id) => [id, []]));
  for (const [from, to] of kept) {
    before.get(to).push(from);
    next.get(from).push(to);
  }
  const rest = new Map();
  const ahead = (id) => {
    if (!rest.has(id)) rest.set(id, next.get(id).length ? Math.max(...next.get(id).map(ahead)) + 1 : 0);
    return rest.get(id);
  };
  const order = new Map(ids.map((id, i) => [id, i]));
  const step = new Map();
  let left = [...ids];
  for (let s = 0; left.length; s += 1) {
    const ready = left.filter((id) => before.get(id).every((b) => step.has(b) && step.get(b) < s));
    ready.sort((a, b) => ahead(b) - ahead(a) || order.get(a) - order.get(b));
    let load = 0;
    for (const id of ready) {
      if (load && load + gap + widthOf(id) > wide) continue;
      load += (load ? gap : 0) + widthOf(id);
      step.set(id, s);
    }
    left = left.filter((id) => !step.has(id));
  }
  return step;
}

/** Boxes in rows with their centres, before it is decided whether the steps are in one run or in several. */
function arrange(nodes, edges, { gapX, gapY, wide = Infinity, beside = 28, between = 56 }) {
  const ids = nodes.map((n) => n.id);
  const out = sound(ids, edges);
  const after = reach(ids, out);
  // A box: its size, and c, its centre from left to right.
  const box = new Map(nodes.map((n) => [n.id, { id: n.id, w: n.w, h: n.h, c: 0, at: 0, step: 0, next: [], prev: [], thin: false }]));

  // An arrow that says what others already say ("after A" next to "after B, which is after A") is left out.
  const kept = [];
  for (const id of ids) for (const to of out.get(id)) if (!out.get(id).some((mid) => mid !== to && after.get(mid).has(to))) kept.push([id, to]);

  const step = stepsOf(ids, kept, (id) => box.get(id).w, wide, gapX);
  const rows = [];
  for (const id of ids) {
    const b = box.get(id);
    b.step = step.get(id);
    (rows[b.step] ||= []).push(b);
  }

  // An arrow over several steps gets a lane of its own in the rows between, so it never runs behind a box.
  // Those that leave one box, or arrive at one, share a lane: many arrows, one way.
  const long = kept.filter(([from, to]) => step.get(to) - step.get(from) > 1);
  const count = (at) => long.reduce((m, e) => m.set(e[at], (m.get(e[at]) || 0) + 1), new Map());
  const [leaving, arriving] = [count(0), count(1)];
  const lanes = new Map();
  const tie = (a, b) => {
    if (a.next.includes(b)) return;
    a.next.push(b);
    b.prev.push(a);
  };
  const routes = kept.map(([from, to]) => {
    const [a, b] = [box.get(from), box.get(to)];
    const [n, m] = [leaving.get(from) || 0, arriving.get(to) || 0];
    const way = n > 1 && n >= m ? `${from}>` : m > 1 ? `>${to}` : `${from}>${to}`;
    const lane = [];
    let last = a;
    for (let s = a.step + 1; s < b.step; s += 1) {
      const key = `${way}|${s}`;
      let thin = lanes.get(key);
      if (!thin) {
        thin = { id: null, w: 2, h: 0, c: 0, at: 0, step: s, next: [], prev: [], thin: true };
        lanes.set(key, thin);
        rows[s].push(thin);
      }
      tie(last, thin);
      lane.push(thin);
      last = thin;
    }
    tie(last, b);
    return { from, to, a, b, lane };
  });

  untangle(rows);

  // Centres: packed first, then drawn towards their neighbours from both sides.
  for (const row of rows) {
    settle(row, row.map(() => 0), gapX);
    const middle = (row[0].c + row.at(-1).c) / 2;
    for (const b of row) b.home = b.c -= middle;
  }
  // A lane that serves many boxes is a rail along them: it draws none of them, or the rows would lean like stairs.
  const rail = (o) => o.thin && (o.next.length > 2 || o.prev.length > 2);
  const pull = (row, sides) => settle(row, row.map((b) => {
    const near = sides.flatMap((side) => b[side]).filter((o) => rail(o) === rail(b));
    return near.length ? mean(near.map((o) => o.c)) : b.home;
  }), gapX);
  for (let sweep = 0; sweep < 6; sweep += 1) {
    for (const row of rows.slice(1)) pull(row, ['prev']);
    for (const row of rows.slice(0, -1).reverse()) pull(row, ['next']);
  }
  for (const row of rows) pull(row, ['prev', 'next']);
  return { box, rows, routes, high: rows.map((row) => Math.max(...row.map((b) => b.h))), gapY, beside, between };
}

/**
 * A list in at most `n` parts, in its order, so that the longest is as short as can be: [[first, last], …]
 * @param sizes  how long each is; `gap` lies between two of one part
 */
export function split(sizes, gap, n) {
  const fill = (most) => {
    const parts = [];
    let long = 0;
    sizes.forEach((a, i) => {
      if (parts.length && long + gap + a <= most) {
        long += gap + a;
        parts.at(-1)[1] = i;
      } else {
        long = a;
        parts.push([i, i]);
      }
    });
    return parts;
  };
  if (n < 2) return fill(Infinity);
  if (n >= sizes.length) return sizes.map((_, i) => [i, i]);
  const least = Math.max(...sizes);
  const sums = new Set();
  sizes.forEach((_, i) => {
    let sum = -gap;
    for (let k = i; k < sizes.length; k += 1) {
      sum += sizes[k] + gap;
      if (sum >= least) sums.add(sum);
    }
  });
  const tries = [...sums].sort((a, b) => a - b);
  let [low, high] = [0, tries.length - 1];
  while (low < high) {
    const mid = (low + high) >> 1;
    if (fill(tries[mid]).length <= n) high = mid;
    else low = mid + 1;
  }
  return fill(tries[low]);
}

/**
 * Where the runs of steps come to stand, side by side. The way back from the foot of one to the head of the
 * next needs room between them, and above and below.
 */
function stand({ rows, high, gapY, beside, between }, runs) {
  const edge = runs.length > 1 ? beside : 0;
  let x = 0;
  let h = 0;
  const top = [];
  const bands = runs.map(([first, last]) => {
    const all = rows.slice(first, last + 1).flat();
    const left = Math.min(...all.map((b) => b.c - b.w / 2));
    const wide = Math.max(...all.map((b) => b.c + b.w / 2)) - left;
    let y = edge;
    for (let s = first; s <= last; s += 1) {
      top[s] = y;
      y += high[s] + gapY;
    }
    const band = { shift: x - left, left: x, right: x + wide, foot: y - gapY };
    x += wide + between;
    h = Math.max(h, band.foot + edge);
    return band;
  });
  return { bands, top, w: x - between, h };
}

/** Places and arrows of a picture whose runs are decided. */
function finish(plan, runs) {
  const { box, rows, routes, high } = plan;
  const turn = plan.beside / 2;
  const { bands, top, w, h } = stand(plan, runs);
  const runAt = rows.map((_, s) => runs.findIndex(([first, last]) => s >= first && s <= last));
  const c = (b) => b.c + bands[runAt[b.step]].shift;

  const at = new Map();
  for (const [id, b] of box) at.set(id, { x: r1(c(b) - b.w / 2), y: r1(top[b.step]), w: b.w, h: b.h, step: b.step, run: runAt[b.step] });
  const links = routes.map(({ from, to, a, b, lane }) => {
    const draw = pen();
    let last = [c(a), top[a.step] + a.h];
    let run = runAt[a.step];
    let mid = last;
    draw.from(last);
    for (const next of [...lane, b]) {
      const into = [c(next), top[next.step]];
      const over = runAt[next.step] !== run;
      if (over) {
        const [here, there] = [bands[run], bands[runAt[next.step]]];
        const gap = (here.right + there.left) / 2;
        const above = top[runs[runAt[next.step]][0]] - turn;
        draw.square([[last[0], here.foot + turn], [gap, here.foot + turn], [gap, above], [into[0], above], into], Math.min(14, turn));
        run = runAt[next.step];
      } else {
        // Boxes of one step begin at the same height; past a taller neighbour the way goes straight down.
        const foot = top[a.step] + high[a.step];
        if (last[1] < foot - 0.5 && next.step === a.step + 1) {
          last = [last[0], foot];
          draw.line(last);
        }
        draw.glide(into);
      }
      // The middle of the last bend: where the arrow can be taken hold of.
      mid = over ? [into[0], into[1] - turn] : [(last[0] + into[0]) / 2, (last[1] + into[1]) / 2];
      last = into;
      if (next.thin) {
        last = [c(next), top[next.step] + high[next.step]];
        draw.glide(last);
      }
    }
    return { from, to, d: draw.end(), mid: mid.map(r1), long: lane.length > 0 };
  });
  return { w: r1(w), h: r1(h), at, links, steps: rows.length, runs: runs.length };
}

const NOTHING = { w: 1, h: 1, at: new Map(), links: [], steps: 0, runs: 0 };

/**
 * @param nodes  [{ id, w, h }] in the order they should appear when nothing else decides
 * @param edges  [from, to] pairs
 * @param o.gapX,gapY  between two boxes of a step, and between two steps
 * @param o.wide  no row is wider than this: what does not fit starts another one
 * @returns { w, h, at: Map(id -> { x, y, w, h, step, run }), links: [{ from, to, d, mid: [x, y], long }], steps, runs }
 */
export function layered(nodes, edges, { gapX = 20, gapY = 36, wide } = {}) {
  if (!nodes.length) return NOTHING;
  const plan = arrange(nodes, edges, { gapX, gapY, wide });
  return finish(plan, [[0, plan.rows.length - 1]]);
}

/** Below this a picture shows names at best. Only then is a long way down cut into runs side by side. */
const TINY = 0.45;

/**
 * The same, folded so that it can be shown as large as possible in a window: a step with many boxes in several
 * rows, and a way down that is far too long in several runs. A fold has to earn its place: the plain picture reads best.
 */
export function fitted(nodes, edges, { gapX = 20, gapY = 36, beside, between } = {}, view) {
  if (!nodes.length) return NOTHING;
  let best = null;
  const weigh = (plan, runs, folds) => {
    const s = stand(plan, runs);
    const zoom = Math.min(1, view.w / s.w, view.h / s.h);
    const worth = zoom * 0.92 ** folds * 0.88 ** (runs.length - 1);
    if (!best || worth > best.worth) best = { plan, runs, worth, zoom };
  };
  const whole = (plan) => [[0, plan.rows.length - 1]];
  const plain = arrange(nodes, edges, { gapX, gapY, beside, between });
  weigh(plain, whole(plain), 0);
  if (best.zoom >= 0.95) return finish(best.plan, best.runs);
  const plans = [plain];
  const wide = Math.max(...plain.rows.map((row) => row.reduce((sum, b) => sum + (b.thin ? THIN : b.w + gapX), -gapX)));
  const least = Math.max(...nodes.map((n) => n.w));
  for (const part of [0.55, 0.38, 0.28, 0.2, 0.14]) {
    if (wide * part < least * 1.5) break;
    const plan = arrange(nodes, edges, { gapX, gapY, beside, between, wide: wide * part });
    plans.push(plan);
    weigh(plan, whole(plan), plans.length - 1);
  }
  if (best.zoom < TINY) plans.forEach((plan, folds) => {
    for (let n = 2; n <= Math.min(5, plan.rows.length); n += 1) weigh(plan, split(plan.high, gapY, n), folds);
  });
  return finish(best.plan, best.runs);
}

// ---------------------------------------------------------------- many boxes

/**
 * Boxes in rows no wider than `width`, in their order; one that is wider has a row to itself.
 * @param boxes [{ w, h }]
 * @returns { w, h, at: [{ x, y, row }], rows: [{ y, h, from, to }] }
 */
export function packed(boxes, width, gapX, gapY) {
  const at = [];
  const rows = [];
  let [x, y, high] = [0, 0, 0];
  let from = 0;
  let w = 0;
  const end = (to) => rows.push({ y, h: high, from, to });
  boxes.forEach((b, i) => {
    if (x && x + b.w > width) {
      end(i);
      y += high + gapY;
      [x, high, from] = [0, 0, i];
    }
    at.push({ x, y, row: rows.length });
    x += b.w + gapX;
    w = Math.max(w, x - gapX);
    high = Math.max(high, b.h);
  });
  if (boxes.length) end(boxes.length);
  return { w, h: boxes.length ? y + high : 0, at, rows };
}

/** About how long a path is, from its own points. */
export function lengthOf(d) {
  let long = 0;
  let here = null;
  for (const [, kind, rest] of d.matchAll(/([MLCQ])([^MLCQ]*)/g)) {
    const n = rest.trim().split(/[ ,]+/).map(Number);
    const points = [];
    for (let i = 0; i + 1 < n.length; i += 2) points.push([n[i], n[i + 1]]);
    if (kind !== 'M') {
      // A curve is about as long as the middle between its chord and the way over its handles.
      const by = [here, ...points].slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - [here, ...points][i][0], p[1] - [here, ...points][i][1]), 0);
      const end = points.at(-1);
      long += (by + Math.hypot(end[0] - here[0], end[1] - here[1])) / 2;
    }
    here = points.at(-1);
  }
  return long;
}

/** A way along points: straight, with round corners. Points that change nothing are left out. */
export function road(points, r = 12) {
  const way = [];
  for (const p of points) {
    const [a, b] = [way.at(-2), way.at(-1)];
    if (b && Math.abs(b[0] - p[0]) < 0.5 && Math.abs(b[1] - p[1]) < 0.5) continue;
    if (a && ((Math.abs(a[0] - b[0]) < 0.5 && Math.abs(b[0] - p[0]) < 0.5) || (Math.abs(a[1] - b[1]) < 0.5 && Math.abs(b[1] - p[1]) < 0.5))) way.pop();
    way.push(p);
  }
  const draw = pen();
  draw.from(way[0]);
  if (way.length > 1) draw.square(way.slice(1), r);
  return draw.end();
}
