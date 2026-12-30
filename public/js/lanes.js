// A line of work with very many missions is not read from its first to its last: what counts then is where
// each of them stands. Here they are sorted into four lanes, and found by a few letters of their names.
import { bi } from './i18n.js';
import { URGENT, attention, isClosed, isLive, runsOfMission, tasksOf, ui } from './store.js';

export const isDone = (mission) => ['done', 'discarded'].includes(mission.status) || isClosed(mission);
/** The leader or the project's own commands are at it, though no task is. */
export const MOVING = ['planning', 'checking', 'verifying', 'wrapping'];
/** The last of its tasks is done, and what came of them is being put together. */
const packing = (mission) => mission.status === 'running' && tasksOf(mission.id).every((t) => ['done', 'skipped'].includes(t.status));
export const atWork = (mission) => Boolean(mission.redoing || mission.starting || MOVING.includes(mission.status) || runsOfMission(mission.id).some(isLive) || packing(mission));

/** From this on a line is shown in lanes: so many missions in all, or so many that are not finished. */
const CROWD = { all: 12, open: 6 };
export const crowded = (missions) => missions.length > CROWD.all || missions.filter((m) => !isDone(m)).length > CROWD.open;

/** The lanes in the order they stand in, with the sign and the kind of arrow of each. */
export const LANES = [
  bi({ id: 'need', label: 'Needs you', sign: 'bang', kind: 'wait' }, { id: 'need', label: 'Cần bạn', sign: 'bang', kind: 'wait' }),
  bi({ id: 'run', label: 'Running', sign: 'spinner', kind: 'live' }, { id: 'run', label: 'Đang chạy', sign: 'spinner', kind: 'live' }),
  bi({ id: 'held', label: 'Waiting', sign: 'clock', kind: 'todo' }, { id: 'held', label: 'Đang chờ', sign: 'clock', kind: 'todo' }),
  bi({ id: 'ok', label: 'Done', sign: 'check', kind: 'ok' }, { id: 'ok', label: 'Đã xong', sign: 'check', kind: 'ok' }),
];

let needs = { list: null, of: null };
/** What a mission needs the user for: the most urgent of what `attention` says about it, or undefined. */
export function needOf(mission) {
  const list = attention();
  if (needs.list !== list) {
    needs = { list, of: new Map() };
    for (const item of list) if (!needs.of.has(item.mission.id)) needs.of.set(item.mission.id, item);
  }
  return needs.of.get(mission.id);
}

export const laneOf = (mission) => (isDone(mission) ? 'ok' : needOf(mission) ? 'need' : atWork(mission) ? 'run' : 'held');

const ended = (m) => m.endedAt || m.updatedAt || m.createdAt;
const begun = (m) => m.startedAt || m.createdAt;
const later = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
const ORDER = {
  need: (a, b) => URGENT[needOf(a).kind] - URGENT[needOf(b).kind] || later(needOf(a).at, needOf(b).at),
  // The one that began first stays on top, so nothing jumps when another one begins.
  run: (a, b) => later(begun(b), begun(a)),
  held: (a, b) => Number(a.status === 'paused') - Number(b.status === 'paused') || later(b.createdAt, a.createdAt),
  ok: (a, b) => later(ended(a), ended(b)),
};

/** The lanes that hold something: each with its missions, the one to look at first on top. */
export function lanesOf(missions) {
  const lists = { need: [], run: [], held: [], ok: [] };
  for (const mission of missions) lists[laneOf(mission)].push(mission);
  return LANES.filter((lane) => lists[lane.id].length).map((lane) => ({ ...lane, missions: lists[lane.id].sort(ORDER[lane.id]) }));
}

// ---------------------------------------------------------------- finding one

/** Without marks above and below the letters: "gio hang" finds "Giỏ hàng". */
const bare = (text) => String(text).normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase();

/** What is looked for on a page. @param at  the project or the line of work the page shows */
export const findOf = (at) => (ui.find.at === at ? ui.find.text : '');

/** The missions whose name, or the name of a task of theirs, has all the words that are looked for. */
export function matching(missions, text) {
  const words = bare(text).split(/\s+/).filter(Boolean);
  if (!words.length) return missions;
  return missions.filter((m) => {
    const names = bare([m.title, ...tasksOf(m.id).map((t) => t.title)].join(' '));
    return words.every((w) => names.includes(w));
  });
}
