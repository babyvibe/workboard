// Line icons on a 16px grid, drawn with the current text colour, and the mark of each provider, drawn in its own
// colours: those four are symbols in index.html, so a board with hundreds of tasks holds each drawing once.
import { raw } from './dom.js';

const PATHS = {
  home: '<path d="M2.5 7.5 8 3l5.5 4.5V13a.5.5 0 0 1-.5.5H9.5v-4h-3v4H3a.5.5 0 0 1-.5-.5z"/>',
  folder: '<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  play: '<path d="M5 3.5v9l7-4.5z"/>',
  pause: '<path d="M5.5 3.5v9M10.5 3.5v9"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1"/>',
  retry: '<path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M13 3v3h-3"/>',
  check: '<path d="m3.5 8.5 3 3 6-7"/>',
  x: '<path d="m4 4 8 8M12 4l-8 8"/>',
  minus: '<path d="M4 8h8"/>',
  chevron: '<path d="m6 4 4 4-4 4"/>',
  back: '<path d="m10 4-4 4 4 4"/>',
  down: '<path d="m4 6 4 4 4-4"/>',
  up: '<path d="m4 10 4-4 4 4"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="3.5" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="12.5" cy="8" r="1.2"/></g>',
  menu: '<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/>',
  panel: '<rect x="2" y="3" width="12" height="10" rx="2"/><path d="M6 3v10"/>',
  settings: '<path d="M2.5 5h6M12 5h1.5M2.5 11H4M7.5 11h6"/><circle cx="10.2" cy="5" r="1.7"/><circle cx="5.8" cy="11" r="1.7"/>',
  bell: '<path d="M4 11V7.5a4 4 0 0 1 8 0V11l1.2 1.5H2.8z"/><path d="M6.7 14h2.6"/>',
  sun: '<circle cx="8" cy="8" r="2.8"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1"/>',
  moon: '<path d="M13 9.5A5.5 5.5 0 0 1 6.5 3 5.5 5.5 0 1 0 13 9.5z"/>',
  send: '<path d="M8 13V3.5M4 7.5l4-4 4 4"/>',
  route: '<circle cx="3.5" cy="8" r="1.5"/><path d="M5 8h2c2 0 1.5-4 4-4h2M7 8c2 0 1.5 4 4 4h2"/><path d="m11.5 2.5 1.7 1.5-1.7 1.5M11.5 10.5l1.7 1.5-1.7 1.5"/>',
  branch: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5.5" r="1.5"/><path d="M4.5 5v6M11.5 7c0 2.5-3 2.5-5 3.5"/>',
  file: '<path d="M4 2h5l3 3v8.5a.5.5 0 0 1-.5.5h-7a.5.5 0 0 1-.5-.5v-11A.5.5 0 0 1 4 2z"/><path d="M9 2v3h3"/>',
  terminal: '<rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="m4.5 6.5 2 1.5-2 1.5M8 10h3"/>',
  search: '<circle cx="7" cy="7" r="4"/><path d="m10 10 3.5 3.5"/>',
  edit: '<path d="m3 13 .6-2.8L11 2.8l2.2 2.2-7.4 7.4z"/>',
  read: '<path d="M2.5 3.5h4A1.5 1.5 0 0 1 8 5v8a1.5 1.5 0 0 0-1.5-1.5h-4zM13.5 3.5h-4A1.5 1.5 0 0 0 8 5v8a1.5 1.5 0 0 1 1.5-1.5h4z"/>',
  agent: '<rect x="3.5" y="5.5" width="9" height="7" rx="1.5"/><path d="M8 3v2.5M6 8.5v1M10 8.5v1M1.8 8.5v2M14.2 8.5v2"/>',
  web: '<circle cx="8" cy="8" r="5.5"/><path d="M2.5 8h11M8 2.5c2 2 2 9 0 11M8 2.5c-2 2-2 9 0 11"/>',
  list: '<path d="M6 4h7M6 8h7M6 12h7M3 4h.01M3 8h.01M3 12h.01"/>',
  chart: '<path d="M2.5 13.5h11M4.8 10.5V8M8 10.5V3.5M11.2 10.5V6"/>',
  alert: '<path d="M8 2.5 14 13H2z"/><path d="M8 6.5v3M8 11.3v.2"/>',
  info: '<circle cx="8" cy="8" r="5.5"/><path d="M8 7.3v3.2M8 5.3v.2"/>',
  question: '<path d="M6 6.2A2 2 0 0 1 8 4.5a1.9 1.9 0 0 1 2 1.9c0 1.4-2 1.6-2 3.1M8 11.6v.2"/>',
  bang: '<path d="M8 4v5M8 11.8v.2"/>',
  clock: '<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3l2 1.5"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5"/>',
  archive: '<rect x="2.5" y="3" width="11" height="3" rx=".8"/><path d="M3.5 6v6.5a.5.5 0 0 0 .5.5h8a.5.5 0 0 0 .5-.5V6M6.5 8.5h3"/>',
  merge: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="8" r="1.5"/><path d="M4.5 5v6M4.5 5c0 3 3 3 5.5 3"/>',
  skip: '<path d="M3 3.5v9l6-4.5zM12.5 3.5v9"/>',
  map: '<rect x="1.5" y="6" width="4" height="4" rx="1"/><rect x="10.5" y="2" width="4" height="4" rx="1"/><rect x="10.5" y="10" width="4" height="4" rx="1"/><path d="M5.5 8h2.5V4h2.5M8 8v4h2.5"/>',
  board: '<rect x="2" y="2.5" width="3.5" height="11" rx="1"/><rect x="6.5" y="2.5" width="3.5" height="7" rx="1"/><rect x="11" y="2.5" width="3" height="9" rx="1"/>',
  feed: '<path d="M2.5 4h11M2.5 8h11M2.5 12h7"/>',
  doc: '<path d="M4 2h8v12H4z"/><path d="M6 5.5h4M6 8h4M6 10.5h2.5"/>',
  external: '<path d="M9 3h4v4M13 3 7.5 8.5M11 9.5V13H3V5h3.5"/>',
  shield: '<path d="M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4z"/>',
  key: '<circle cx="5.5" cy="10.5" r="2.5"/><path d="m7.3 8.7 5.2-5.2M10.5 5.5l1.7 1.7"/>',
  gauge: '<path d="M2.8 12a6 6 0 1 1 10.4 0"/><path d="m8 9.5 2.5-3"/>',
  pin: '<path d="M9.5 2 14 6.5l-2 .5-2.5 2.5-.5 3L5.5 9 2.5 13.5 7 10.5 3.5 7l3-.5L9 4z"/>',
  dot: '<circle cx="8" cy="8" r="3" fill="currentColor" stroke="none"/>',
  user: '<circle cx="8" cy="5.5" r="2.5"/><path d="M3 13.5c.6-2.4 2.6-3.5 5-3.5s4.4 1.1 5 3.5"/>',
  spinner: '<path d="M8 2a6 6 0 1 0 6 6"/>',
  layers: '<path d="m8 2 6 3-6 3-6-3zM2 8l6 3 6-3M2 11l6 3 6-3"/>',
  zoomin: '<circle cx="7" cy="7" r="4.5"/><path d="M7 5v4M5 7h4M10.5 10.5 14 14"/>',
  zoomout: '<circle cx="7" cy="7" r="4.5"/><path d="M5 7h4M10.5 10.5 14 14"/>',
  fit: '<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>',
  flag: '<path d="M3.5 14V2.5M3.5 3h8l-1.5 3 1.5 3h-8"/>',
  clip: '<path d="M12.5 7.5 7.4 12.6a2.6 2.6 0 0 1-3.7-3.7L9 3.6a1.8 1.8 0 0 1 2.5 2.5l-5 5a.9.9 0 0 1-1.3-1.3L9.5 5.5"/>',
  comment: '<path d="M2.5 3.5h11v7.5H8l-3 2.5V11H2.5z"/>',
  pr: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="12.5" r="1.5"/><path d="M4.5 5v6M11.5 11V7a2 2 0 0 0-2-2H8M9.5 3.5 8 5l1.5 1.5"/>',
  code: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"/>',
  flask: '<path d="M6.2 2.5h3.6M7 2.5v3.8l-3.3 5.6a1.1 1.1 0 0 0 1 1.6h6.6a1.1 1.1 0 0 0 1-1.6L9 6.3V2.5M5.4 9.5h5.2"/>',
  eye: '<path d="M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8z"/><circle cx="8" cy="8" r="1.8"/>',
  ruler: '<path d="m2.5 10.5 8-8 3 3-8 8zM5 8l1.4 1.4M7 6l1.4 1.4M9 4l1.4 1.4"/>',
  expand: '<path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"/>',
  shrink: '<path d="M13.5 6.5h-4v-4M9.5 6.5 14 2M2.5 9.5h4v4M6.5 9.5 2 14"/>',
  target: '<circle cx="8" cy="8" r="4.5"/><circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/>',
  link: '<path d="M6.5 9.5a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.7.7M9.5 6.5a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.7-.7"/>',
};

export function icon(name, extra = '') {
  const body = PATHS[name] || PATHS.dot;
  return raw(
    `<svg class="icon ${name === 'spinner' ? 'spin ' : ''}${extra}" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`,
  );
}

const BRANDS = ['claude', 'google', 'chatgpt', 'deepseek'];

/** The mark of a provider. */
export function glyph(provider, extra = '') {
  if (!BRANDS.includes(provider)) return icon('dot', `glyph ${extra}`);
  return raw(`<svg class="icon glyph ${extra}" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><use href="#brand-${provider}"/></svg>`);
}
