// Where an open menu stands, in numbers only: app.js measures, the views draw it there.

const EDGE = 4;
const GAP = 16;
/** Between a button and its menu, as in base.css. */
const OFF = 8;
/** Lower than this a menu is of no use. */
const LEAST = 120;

/** How far to move `from` so that `size` lies between the two edges. Nothing while it does. */
function shift(from, size, low, high) {
  if (from >= low + EDGE && from + size <= high - EDGE) return 0;
  const gap = Math.max(0, Math.min(GAP, (high - low - size) / 2));
  return Math.round(Math.max(low + gap, Math.min(from, high - gap - size)) - from);
}

/**
 * A menu keeps its usual place while all of it can be seen there. Else it turns over to the other side of
 * its button, and moves in from an edge beside it. Where neither side has room the page moves first; what
 * still does not fit after that is reached by scrolling within the menu.
 * @param box   what it hangs from: { top, bottom }
 * @param pop   its usual place: { left, top, width, height }
 * @param area  the part of the window it can be seen in: { left, top, right, bottom }
 * @param own   it hangs from its own button; from a wider box, turning over would take it far from there
 * @param free  it may stand at any height and gets no higher than the area: the menus of the canvas
 * @param side  the edges of the node such a menu belongs to: { left, right }
 * @param last  the page has moved as far as it goes
 * @returns {{ turn: 'up' | 'down' | '', x: number, y: number, max: number, hidden: boolean }}  `max`: how high it may be, 0 for as high as it is; `hidden`: neither side has room, the page has to move
 */
export function standing(box, pop, area, { own = true, free = false, side = null, last = false } = {}) {
  const down = pop.top >= box.top;
  const x = shift(pop.left, pop.width, area.left, area.right);
  if (free) {
    const room = Math.max(LEAST, Math.round(area.bottom - area.top - GAP));
    const max = pop.height > room ? room : 0;
    const height = max || pop.height;
    const y = shift(down ? pop.top : box.top - OFF - height, height, area.top, area.bottom);
    if (!y || !side) return { turn: '', x, y, max, hidden: false };
    // Moved up or down it would lie on its own node: it stands beside that where there is room.
    const [right, left] = [side.right + OFF, side.left - OFF - pop.width];
    const beside = right >= area.left + EDGE && right + pop.width <= area.right - EDGE ? right : left >= area.left + EDGE && left + pop.width <= area.right - EDGE ? left : null;
    return { turn: '', x: beside === null ? x : Math.round(beside - pop.left), y, max, hidden: false };
  }
  // A page that ends with the menu scrolls up to its very edge: that is as good as it gets there.
  const air = last ? 0 : EDGE;
  const fits = (top) => top >= area.top + air && top + pop.height <= area.bottom - air;
  if (fits(pop.top)) return { turn: '', x, y: 0, max: 0, hidden: false };
  const other = down ? 'up' : 'down';
  if (own && fits(down ? box.top - OFF - pop.height : box.bottom + OFF)) return { turn: other, x, y: 0, max: 0, hidden: false };
  if (!last) return { turn: '', x, y: 0, max: 0, hidden: true };
  const here = down ? area.bottom - EDGE - pop.top : pop.top + pop.height - EDGE - area.top;
  const there = down ? box.top - OFF - EDGE - area.top : area.bottom - EDGE - box.bottom - OFF;
  const over = own && there > here;
  return { turn: over ? other : '', x, y: 0, max: Math.max(LEAST, Math.floor(over ? there : here)), hidden: false };
}
