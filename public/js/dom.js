// A very small view layer: tagged templates that escape by default, and a DOM
// morph so a re-render keeps focus, scroll position and running animations.

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

class Markup {
  constructor(text) {
    this.text = text;
  }
  toString() {
    return this.text;
  }
}

/** Mark a string as markup that is already safe. Everything else is escaped. */
export const raw = (text) => new Markup(String(text ?? ''));

function emit(value) {
  if (value === null || value === undefined || value === false || value === true) return '';
  if (value instanceof Markup) return value.text;
  if (Array.isArray(value)) return value.map(emit).join('');
  return esc(value);
}

/** html`<p>${text}</p>`: interpolations are escaped unless they are markup themselves. */
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i += 1) out += emit(values[i]) + strings[i + 1];
  return new Markup(out);
}

/** Class list from strings and { name: condition } objects. */
export function cls(...parts) {
  const out = [];
  for (const part of parts) {
    if (!part) continue;
    if (typeof part === 'string') out.push(part);
    else for (const [name, on] of Object.entries(part)) if (on) out.push(name);
  }
  return out.join(' ');
}

/** A boolean attribute: attr('disabled', isBusy). */
export const attr = (name, on) => (on ? raw(` ${name}`) : '');

// ---------------------------------------------------------------- morph

const keyOf = (node) => (node.nodeType === 1 ? node.getAttribute('data-key') || node.id || null : null);
/** A node on its way out plays its closing animation; for the view it is gone already. */
const isLeaving = (node) => node.nodeType === 1 && node.hasAttribute('data-leaving');
const live = (node) => {
  while (node && isLeaving(node)) node = node.nextSibling;
  return node;
};
export const still = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');

/** Take a node out: at once, or after its closing animation when it names one (data-leave="ms"). */
function drop(node) {
  const ms = node.nodeType === 1 && !still?.matches ? Number(node.getAttribute('data-leave')) : 0;
  if (!ms) {
    node.remove();
    return;
  }
  node.setAttribute('data-leaving', '');
  node.inert = true;
  setTimeout(() => node.remove(), ms);
}
const sameKind = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName;

/** Make `root`'s children match `markup`, changing as little of the live DOM as possible. */
export function morph(root, markup) {
  const template = document.createElement('template');
  template.innerHTML = String(markup);
  morphChildren(root, template.content);
}

function morphChildren(parent, next) {
  const keyed = new Map();
  for (let child = live(parent.firstChild); child; child = live(child.nextSibling)) {
    const key = keyOf(child);
    if (key) keyed.set(key, child);
  }
  let cursor = live(parent.firstChild);
  let incoming = next.firstChild;
  while (incoming) {
    const following = incoming.nextSibling;
    const key = keyOf(incoming);
    let match = null;
    if (key) {
      const candidate = keyed.get(key);
      if (candidate && sameKind(candidate, incoming)) match = candidate;
    } else {
      let probe = cursor;
      while (probe && keyOf(probe)) probe = live(probe.nextSibling);
      if (probe && sameKind(probe, incoming)) match = probe;
    }
    if (match) {
      if (match === cursor) cursor = live(cursor.nextSibling);
      else parent.insertBefore(match, cursor);
      if (key) keyed.delete(key);
      morphNode(match, incoming);
    } else {
      parent.insertBefore(incoming, cursor);
    }
    incoming = following;
  }
  while (cursor) {
    const stale = cursor;
    cursor = live(cursor.nextSibling);
    drop(stale);
  }
}

function morphNode(old, next) {
  if (old.nodeType !== 1) {
    if (old.nodeValue !== next.nodeValue) old.nodeValue = next.nodeValue;
    return;
  }
  // A block marked data-static with the same token is known to be unchanged.
  const token = next.getAttribute('data-static');
  if (token !== null && token === old.getAttribute('data-static')) return;

  syncAttributes(old, next);
  const tag = old.nodeName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    syncField(old, next);
    return;
  }
  morphChildren(old, next);
  // A select marked data-draft is a form field the user is filling in: their choice stays.
  if (tag === 'SELECT' && document.activeElement !== old && !old.hasAttribute('data-draft')) {
    const selected = next.querySelector('option[selected]');
    const value = selected ? selected.value : next.value;
    if (old.value !== value) old.value = value;
  }
}

function syncAttributes(old, next) {
  // A field's value is what the user typed, so it is left alone. An option's value is what the
  // option means: left behind, a list that changed would show one choice and send another.
  const kept = old.nodeName === 'OPTION' ? ['selected'] : ['value', 'checked', 'selected'];
  for (const { name, value } of [...next.attributes]) {
    if (kept.includes(name)) continue;
    if (old.getAttribute(name) !== value) old.setAttribute(name, value);
  }
  for (const { name } of [...old.attributes]) {
    if (next.hasAttribute(name)) continue;
    // A <details> the user opened stays open; fields keep what was typed.
    if (name === 'open' && old.nodeName === 'DETAILS') continue;
    if (kept.includes(name)) continue;
    old.removeAttribute(name);
  }
}

function syncField(old, next) {
  // data-draft marks what the user is filling in: the view never overwrites it.
  if (old.hasAttribute('data-draft')) return;
  if (old.type === 'checkbox' || old.type === 'radio') {
    const checked = next.hasAttribute('checked');
    if (old.checked !== checked) old.checked = checked;
    return;
  }
  if (document.activeElement === old) return;
  const value = old.nodeName === 'TEXTAREA' ? next.textContent : next.getAttribute('value') ?? '';
  if (old.value !== value) old.value = value;
}
