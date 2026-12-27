// One tooltip for every chart. A chart says what it shows through `tip(target)` on its own box; this puts
// those words next to the pointer, or next to the mark the keyboard is on.
import { morph } from './dom.js';

const box = document.getElementById('tip');
let on = null;

const words = (target) => {
  for (let el = target; el; el = el.parentElement) if (el.tip) return el.tip(target);
  return '';
};

function show(target, x, y) {
  const text = target?.closest ? words(target) : '';
  on = text ? { target, x, y } : null;
  box.hidden = !on;
  if (!on) return;
  morph(box, text);
  const { offsetWidth: w, offsetHeight: h } = box;
  box.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x + 14))}px`;
  box.style.top = `${y + h + 24 > innerHeight ? Math.max(8, y - h - 12) : y + 18}px`;
}

/** After a redraw: the mark may be gone, or say something else by now. */
export function refreshTip() {
  if (on) show(on.target.isConnected ? on.target : null, on.x, on.y);
}

document.addEventListener('pointermove', (event) => {
  // A finger has no pointer to follow: a tap opens what it lands on.
  if (event.pointerType !== 'touch') show(event.target, event.clientX, event.clientY);
});
document.addEventListener('pointerdown', () => show(null));
document.documentElement.addEventListener('pointerleave', () => show(null));
document.addEventListener('focusin', (event) => {
  if (!event.target.matches(':focus-visible')) return;
  const r = event.target.getBoundingClientRect();
  show(event.target, r.left + r.width / 2, r.top + r.height / 2);
});
document.addEventListener('focusout', () => show(null));
