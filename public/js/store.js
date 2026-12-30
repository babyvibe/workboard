// Everything the page knows, kept in sync with the server over one event stream.
import { PROVIDER, plainText } from './format.js';
import { lang, t } from './i18n.js';

/** A map that knows when it changed, so what is read from it many times a second is sorted out once. */
class Kept extends Map {
  rev = 0;
  // What it is made with is put in before it has a count of its own.
  set(key, value) {
    this.rev = (this.rev || 0) + 1;
    return super.set(key, value);
  }
  delete(key) {
    this.rev += 1;
    return super.delete(key);
  }
  clear() {
    this.rev += 1;
    super.clear();
  }
}

export const state = {
  ready: false,
  connected: false,
  /** When the connection was lost: until it is back, the page shows that moment. */
  lostAt: null,
  workspaces: new Kept(),
  threads: new Kept(),
  missions: new Kept(),
  tasks: new Kept(),
  runs: new Kept(),
  providers: null,
  settings: null,
  roles: {},
  server: null,
  /** runId -> { list, last, loaded } for runs whose log is open. */
  events: new Map(),
  toasts: [],
};

/** A choice about this window, kept in this browser. */
const kept = (name, fallback) => {
  try {
    return localStorage.getItem(`workboard.${name}`) ?? fallback;
  } catch {
    return fallback;
  }
};
export const keep = (name, value) => {
  try {
    localStorage.setItem(`workboard.${name}`, value);
  } catch {}
};

export const ui = {
  route: { name: 'home' },
  taskId: null,
  planRunId: null,
  tab: 'log',
  logRunId: null,
  /** The panel of a task takes most of the window. */
  wide: false,
  /** Every level of a project as a workflow ('flow') or as lists ('list'): the last choice holds everywhere. */
  look: kept('look', 'flow') === 'list' ? 'list' : 'flow',
  /** Which part of a mission's page is shown. */
  view: 'flow',
  /** Where each workflow is looked at from: scene -> { x, y, k, own }. */
  map: new Map(),
  /** Every finished mission is drawn, however small that makes the picture. */
  flowAll: false,
  /** What is looked for among the missions of a page: { at: its project or line, text }. */
  find: { at: '', text: '' },
  /** Which lane a long list of missions is cut down to: '' for all of them, else 'need', 'run', 'held' or 'ok'. */
  lane: '',
  /** How many more than at first a long list shows: its name -> number. */
  shown: new Map(),
  /** The picture keeps what is running in sight. */
  follow: false,
  /** The workflow has the whole window. */
  full: false,
  dialog: null,
  /** The one menu that is open, by name ('mode', 'inbox', 'google', 'mission'), or null. */
  menu: null,
  /** Where that menu stands when its usual place has no room: { name, turn: 'up' | 'down' | '', x, y, max: its height }. */
  menuAt: null,
  diff: new Map(),
  /** Diffs show whole files (every line, the changes marked) instead of the changed parts only. */
  diffFull: false,
  /** Long texts shown in full: 'goal:<missionId>', 'verdict:<missionId>'. */
  open: new Set(),
  /** Which part of a project page, and of a line-of-work page, is shown. */
  wsTab: 'flow',
  threadTab: 'flow',
  // '' for leader and review means "whatever the line of work or the settings say".
  // toolset '' follows the settings; stack opens a new line of work with a branch of its own.
  composer: { mode: 'plan', autoStart: true, each: false, leader: '', leaderEffort: '', review: '', effort: '', toolset: '', stack: false, tier: 'medium', role: 'build', assign: 'auto', threadId: null },
  /** The options of the request box are shown. */
  composerOpen: false,
  /** The home page's box is open for writing; closed it is one line. */
  giveOpen: false,
  /** What is typed and not sent yet, per box: it is still there after a look at another screen. */
  drafts: new Map(),
  /** Files waiting to go out with a message, per input box: box key -> [{ id, name, size, image, loading }]. */
  attach: new Map(),
  /** Lines of a diff the user picked to comment on, per diff: 'mission:<id>' | 'task:<id>' -> [{ file, line, side, code }]. */
  comments: new Map(),
  editing: false,
  busy: new Set(),
  settingsTab: 'connect',
  /** The threshold while its slider is being moved, and whose models the settings show. */
  shift: null,
  modelsOf: null,
  /** What the next render should bring into view: { at: selector, ...how }. */
  show: null,
  /** How many hours the home page's timeline looks back. */
  hours: 3,
  /** Whether the home page moves. People who ask their computer for less motion get none. */
  motion: kept('motion', 'on') !== 'off',
  /** What Claude Code already has on this machine, loaded when a screen shows it. */
  claude: { projects: null, sessions: new Map() },
  /** The sidebar as a narrow rail of signs (wide windows; remembered), or slid in over the page (narrow ones). */
  rail: kept('rail', '0') === '1',
  sideOpen: false,
  /** 'provider:model' of model checks in flight. */
  checking: new Set(),
  /** What this machine has, read when the number of agents is shown; and the number being typed there. */
  machine: null,
  agents: null,
};

// ---------------------------------------------------------------- render scheduling

let renderer = () => {};
let scheduled = false;
/** When the page was drawn last, and how long that took. */
export const drawing = { at: 0, took: 0 };
export function onRender(fn) {
  renderer = fn;
}
/** What waits for a part of the page that a coming drawing puts there. */
let awaited = [];
/** Calls `then` with what `find` gives, as soon as a drawing has made it; gives up after two seconds. */
export function whenDrawn(find, then) {
  awaited.push({ find, then, until: Date.now() + 2000 });
  invalidate();
}
function meet() {
  const now = awaited;
  awaited = [];
  for (const one of now) {
    const found = one.find();
    if (found) one.then(found);
    else if (Date.now() < one.until) awaited.push(one);
  }
}
export function invalidate() {
  if (scheduled) return;
  scheduled = true;
  // A background tab gets no animation frames, but the tab title must still show
  // how many things wait for the user: a timer draws when no frame comes.
  let done = false;
  const draw = () => {
    if (done) return;
    done = true;
    scheduled = false;
    clearTimeout(coming);
    coming = 0;
    const from = performance.now();
    renderer();
    if (awaited.length) meet();
    drawing.at = performance.now();
    drawing.took = drawing.at - from;
  };
  requestAnimationFrame(draw);
  setTimeout(draw, 250);
}

let coming = 0;
/**
 * What the user does is drawn at once. What the server says can wait a moment: with many agents at work it
 * says something all the time, and drawing may take only a small part of it, on a slow machine too.
 */
export function drawSoon() {
  if (scheduled || coming) return;
  const rest = Math.min(3000, Math.max(400, drawing.took * 10));
  coming = setTimeout(invalidate, Math.max(0, drawing.at + rest - performance.now()));
}

// ---------------------------------------------------------------- server calls

export async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) throw new Error(data.error || t(`Server returned ${res.status}`, `Máy chủ trả mã ${res.status}`));
  return data;
}

/** Run a server action; while it is in flight its key is busy, and a failure becomes a toast. */
export async function act(key, fn) {
  if (ui.busy.has(key)) return undefined;
  ui.busy.add(key);
  invalidate();
  try {
    return await fn();
  } catch (error) {
    toast(error.message, 'bad');
    return undefined;
  } finally {
    ui.busy.delete(key);
    invalidate();
  }
}

/** A short word at the bottom of the page. A failure stays until it is closed; the rest goes once there was time to read it. */
export function toast(text, tone = 'info', { stay = tone === 'bad' } = {}) {
  const item = { id: Math.random().toString(36).slice(2), text, tone, stay };
  state.toasts = [...state.toasts, item].slice(-3);
  invalidate();
  if (!stay) setTimeout(() => closeToast(item.id), Math.max(4000, String(text).length * 70));
}
export function closeToast(id) {
  state.toasts = state.toasts.filter((t) => t.id !== id);
  invalidate();
}

// ---------------------------------------------------------------- live sync

const KINDS = ['workspaces', 'threads', 'missions', 'tasks', 'runs'];

/** What the server says while a snapshot is on its way. The snapshot may be older than that, so it is said again after it. */
let since = [];
let loads = 0;
async function loadSnapshot() {
  loads += 1;
  try {
    take(await api('GET', '/api/snapshot'));
  } finally {
    loads -= 1;
    if (!loads) since = [];
  }
}

/** Put what the server has in place of what was here. */
export function take(snap) {
  for (const kind of KINDS) state[kind] = new Kept((snap[kind] || []).map((item) => [item.id, item]));
  state.providers = snap.providers;
  state.settings = snap.settings;
  state.roles = snap.roles;
  state.server = snap.server;
  state.ready = true;
  state.lostAt = null;
  for (const message of since) if (message.type !== 'notify') apply(message);
  for (const [runId, entry] of state.events) if (entry.loaded) loadEvents(runId);
  invalidate();
}

function apply(message) {
  switch (message.type) {
    case 'upsert':
      state[message.kind]?.set(message.item.id, message.item);
      break;
    case 'remove':
      state[message.kind]?.delete(message.id);
      break;
    case 'run-event': {
      const entry = state.events.get(message.runId);
      if (!entry) break;
      if (message.event.i === entry.last + 1) {
        entry.list.push(message.event);
        entry.last = message.event.i;
      } else if (message.event.i > entry.last + 1) {
        loadEvents(message.runId);
      }
      break;
    }
    case 'providers':
      state.providers = message.value;
      break;
    case 'settings':
      state.settings = message.value;
      break;
    case 'notify':
      announce(message.value);
      break;
    default:
  }
}

let source = null;
const load = () => loadSnapshot().catch((error) => toast(error.message, 'bad'));

function follow() {
  if (source) return;
  source = new EventSource('/api/stream');
  source.onopen = () => {
    state.connected = true;
    load();
  };
  source.onmessage = (event) => {
    let messages = [];
    try {
      messages = JSON.parse(event.data);
    } catch {}
    if (loads) since.push(...messages);
    messages.forEach(apply);
    drawSoon();
  };
  source.onerror = () => {
    if (state.connected) {
      state.connected = false;
      state.lostAt = Date.now();
      invalidate();
    }
  };
}

/** How long a tab out of sight goes on following. */
const REST = 15_000;

/**
 * Follow the server for as long as this tab is looked at. A browser allows six connections to one address and
 * a stream takes one of them for good: with every open tab holding its own, the sixth board would no longer
 * load. So a tab out of sight lets go, and reads everything again when it is back. One tab keeps following
 * wherever it is, so that notifications go on.
 */
export function connect() {
  let keeps = false;
  let timer = null;
  const look = () => {
    clearTimeout(timer);
    if (!document.hidden) return follow();
    timer = setTimeout(() => {
      if (keeps || !document.hidden || !source) return;
      source.close();
      source = null;
    }, REST);
  };
  document.addEventListener('visibilitychange', look);
  // The first tab gets the lock, and the next one when that tab is closed.
  if (navigator.locks) {
    navigator.locks.request('workboard-follows', () => {
      keeps = true;
      follow();
      return new Promise(() => {});
    });
  } else keeps = true;
  if (document.hidden && !keeps) {
    state.connected = true;
    load();
  } else follow();
}

/** Start following a run's log: load what exists, then live events append to it. */
export function watchRun(runId) {
  if (!runId || state.events.has(runId)) return;
  state.events.set(runId, { list: [], last: 0, loaded: false });
  loadEvents(runId);
}

const loading = new Set();
async function loadEvents(runId) {
  if (loading.has(runId)) return;
  loading.add(runId);
  try {
    const entry = state.events.get(runId);
    const { events } = await api('GET', `/api/runs/${runId}/events?after=${entry.last}`);
    for (const event of events) {
      if (event.i > entry.last) {
        entry.list.push(event);
        entry.last = event.i;
      }
    }
    entry.loaded = true;
    invalidate();
  } catch {
    state.events.delete(runId);
  } finally {
    loading.delete(runId);
  }
}

function announce(note) {
  const tone = { failed: 'bad', done: 'ok', account: 'info' }[note.kind] || 'warn';
  // The home page lists what waits for the user as soon as it does: saying it twice would only cover the page.
  setTimeout(() => {
    const listed = ui.route.name === 'home' && note.kind !== 'done' && attention().some((a) => a.mission.id === note.missionId);
    if (!listed) toast(`${note.title}: ${note.body}`, tone, { stay: false });
  }, 300);
  if (!state.settings?.ui?.notify || typeof Notification === 'undefined') return;
  if (Notification.permission !== 'granted' || !document.hidden) return;
  try {
    new Notification(note.title, { body: note.body, tag: note.taskId || note.missionId || 'workboard' });
  } catch {}
}

// ---------------------------------------------------------------- selectors

const byCreated = (a, b) => (a.createdAt < b.createdAt ? -1 : 1);
const newest = (a, b) => (a.createdAt < b.createdAt ? 1 : -1);

const NONE = Object.freeze([]);
const groups = new WeakMap();
/** The items of a map that have `field` in common, in order. The lists are shared: read them, do not change them. */
function group(map, field, id, order) {
  let all = groups.get(map);
  if (!all) groups.set(map, (all = new Map()));
  let found = all.get(field);
  if (!found || found.rev !== map.rev) {
    found = { rev: map.rev, lists: new Map() };
    for (const item of map.values()) {
      const list = found.lists.get(item[field]);
      if (list) list.push(item);
      else found.lists.set(item[field], [item]);
    }
    for (const list of found.lists.values()) list.sort(order);
    all.set(field, found);
  }
  return found.lists.get(id) || NONE;
}

export const workspaces = () => [...state.workspaces.values()].sort(byCreated);
export const missionsOf = (workspaceId) => group(state.missions, 'workspaceId', workspaceId, newest);
/** A line of work's requests, newest first. */
export const missionsOfThread = (threadId) => group(state.missions, 'threadId', threadId, newest);
/** When a line of work last moved: its newest request, or the line itself. */
export const threadActivity = (thread) =>
  missionsOfThread(thread.id).reduce((latest, m) => (m.updatedAt > latest ? m.updatedAt : latest), thread.createdAt || '');
/** The leader's look at the whole while it waits for the user to allow what it wants to run, or null. */
export const leaderAsks = (mission) => (mission.redoing ? null : runsOfMission(mission.id).find((r) => !r.taskId && r.pendingPermission && isLive(r)) || null);
/** Where a line stands in its project: work under way, all of it finished, nothing asked in it yet, put away. */
function standing(thread) {
  if (thread.archived) return 3;
  const missions = missionsOfThread(thread.id);
  if (!missions.length) return 2;
  return missions.every((m) => m.status === 'done' || isClosed(m)) ? 1 : 0;
}
/** A workspace's lines of work: those with work under way first, and among equals the one that moved last. */
export const threadsOf = (workspaceId) =>
  [...state.threads.values()]
    .filter((t) => t.workspaceId === workspaceId)
    .map((thread) => ({ thread, at: threadActivity(thread), rank: standing(thread) }))
    .sort((a, b) => a.rank - b.rank || (a.at < b.at ? 1 : -1))
    .map((entry) => entry.thread);
/** A mission that can still take more work on its own branch. */
export const isOpenMission = (mission) =>
  Boolean(mission) && !mission.redoing && !mission.worktree?.removed && !['discarded', 'planning', 'checking', 'verifying', 'wrapping', 'draft'].includes(mission.status);
export const tasksOf = (missionId) => group(state.tasks, 'missionId', missionId, (a, b) => (a.order ?? 0) - (b.order ?? 0));
export const runsOfTask = (taskId) => group(state.runs, 'taskId', taskId, byCreated);
export const runsOfMission = (missionId) => group(state.runs, 'missionId', missionId, byCreated);
export const isLive = (run) => run && (run.status === 'running' || run.status === 'starting');

/** What is read many times in one drawing is worked out once for the records as they are. */
function once(make) {
  let from = [];
  let value;
  return () => {
    // `starting` ends by itself after a while, so nothing is kept for long.
    const now = [state.runs, state.runs.rev, state.tasks, state.tasks.rev, state.missions, state.missions.rev, state.providers, lang(), Math.floor(Date.now() / 10_000)];
    if (now.some((x, i) => x !== from[i])) {
      value = make();
      from = now;
    }
    return value;
  };
}
/** The runs at work, the oldest first. The list is shared: read it, do not change it. */
export const liveRuns = once(() => [...state.runs.values()].filter(isLive).sort(byCreated));

/**
 * What a mission waits for when its provider takes no work: a limit, or a lost sign-in.
 * @returns { on: { provider, group, reason, until }, what: 'plan' | 'tasks' | 'check' | 'final', count } or null
 */
export function missionWait(mission) {
  if (mission?.status === 'draft') return mission.planWait ? { on: mission.planWait, what: 'plan', count: 0 } : null;
  if (mission?.status !== 'running') return null;
  if (mission.finalWait) return { on: mission.finalWait, what: 'final', count: 0 };
  const held = tasksOf(mission.id).filter((t) => t.status === 'todo' && t.waitOn);
  if (!held.length) return null;
  return { on: held[0].waitOn, what: held.every((t) => t.pendingCheck) ? 'check' : 'tasks', count: held.length };
}

/** Who that is, in words. With none connected yet it is whichever comes first. */
export const waitsFor = (on) => PROVIDER[on.provider] || t('provider', 'nhà cung cấp');

/** The accounts of a provider, other than the one in use, that could take the work that waits. */
export function otherAccounts(on) {
  if (!['claude', 'google', 'chatgpt'].includes(on?.provider)) return [];
  const group = on.provider === 'google' ? on.group || 'gemini' : on.provider;
  return (state.providers?.[on.provider]?.accounts || []).filter((a) => !a.active && a.signedIn && a.trial?.ok !== false && !a.limited?.[group]);
}

/** Still something to do or to decide in it. One that is over waits for nobody, whatever became of its tasks. */
export const OPEN_MISSION = (m) => !['discarded', 'done'].includes(m.status) && !m.redoing;

/** Closed for good: merged, kept on its branch, or given up. What it was asked can only be given again as a new mission. */
export const isClosed = (mission) => Boolean(mission.worktree?.removed) || mission.status === 'discarded';

/** Work that has begun and is not finished; the server reads it the same way (redoMission). */
export const isUnfinished = (task) =>
  ['blocked', 'failed'].includes(task.status) || (task.status === 'running' && task.phase !== 'checking') || (task.status === 'todo' && !task.pendingCheck && Boolean(task.attempts || task.fix));

/**
 * How a mission can be done again, from the least to the most: 'open' only what is not finished,
 * 'all' every task of the plan, 'plan' from a new plan. Empty when it cannot.
 */
export function redoChoices(mission) {
  if (!mission || mission.redoing || isClosed(mission)) return [];
  const tasks = tasksOf(mission.id);
  return [
    // With one task there is no difference between what is not finished and everything.
    tasks.length > 1 && tasks.some(isUnfinished) && 'open',
    tasks.some((t) => t.attempts || t.runIds?.length) && 'all',
    // One that goes on in a Claude session of the user's has no plan of its own.
    !tasks.some((t) => t.sessionSeed) && 'plan',
  ].filter(Boolean);
}

/** What a mission was asked for, in the words it was asked in: the goal, then what was added to it later. */
export const askedFor = (mission) => [mission.goal, ...(mission.requests || []).map((r) => r.text)].map((text) => plainText(text).trim()).filter(Boolean).join('\n\n');

/** What came out of a finished request: "2 tasks done, 5 files, +212 −40. Leader reviewed, passed." */
export function outcome(mission) {
  const done = tasksOf(mission.id).filter((t) => t.status === 'done');
  const files = new Set(done.flatMap((t) => t.changedFiles || [])).size;
  const sum = (key) => done.reduce((n, t) => n + (t.diffStat?.[key] || 0), 0);
  const [added, removed] = [sum('added'), sum('removed')];
  const facts = [
    t(`${done.length} ${done.length === 1 ? 'task' : 'tasks'} done`, `${done.length} việc xong`),
    files ? t(`${files} ${files === 1 ? 'file' : 'files'}`, `${files} tệp`) : added || removed ? '' : t('no files changed', 'không đổi tệp nào'),
    added || removed ? `+${added} −${removed}` : '',
  ].filter(Boolean).join(', ');
  return `${facts}.${mission.verdict?.verdict === 'pass' ? t(' Leader reviewed, passed.', ' Trưởng nhóm đã soát, đạt.') : ''}`;
}

/** How long a command had run when it was stopped, in minutes. */
export const minutesOf = (result) => Math.max(1, Math.round((result?.ms || 0) / 60_000));

/** Whether the project's own commands were only too slow: that says nothing about the work. */
export const overtime = (mission) => {
  const bad = (mission.checks?.results || []).filter((r) => !r.ok);
  return bad.length > 0 && bad.every((r) => r.timedOut);
};

/** The project's commands run for one mission at a time. This one is ready for them while they run for another. */
export const awaitsCheck = (mission) => {
  const { checks, autoCheck } = state.workspaces.get(mission.workspaceId)?.settings || {};
  return Boolean(checks?.length) && autoCheck !== false && [...state.missions.values()].some((m) => m.id !== mission.id && m.checks?.running);
};

/** How pressing the reasons are for which something waits for the user: the lower, the sooner. */
export const URGENT = { permission: 0, question: 1, stall: 1, conflict: 2, rejected: 2, blocked: 2, limit: 3, failed: 3, review: 4, slow: 5, merge: 5, plan: 6, start: 7 };

/** Everything that is waiting on the person at the board. The list is shared: read it, do not change it. */
export const attention = once(() => {
  const items = [];
  for (const run of state.runs.values()) {
    if (!isLive(run)) continue;
    const mission = state.missions.get(run.missionId);
    const task = run.taskId ? state.tasks.get(run.taskId) : null;
    if (!mission || mission.redoing) continue;
    if (run.pendingPermission) {
      items.push({ kind: 'permission', key: `p:${run.id}`, at: run.pendingPermission.at, run, task, mission, text: run.pendingPermission.label });
    } else if (run.stalledAt) {
      items.push({ kind: 'stall', key: `s:${run.id}`, at: run.stalledAt, run, task, mission, text: t('Agent has been silent for a while — inspect or stop to retry', 'Agent im lặng lâu chưa có bước mới — kiểm tra hoặc dừng để chạy lại') });
    }
  }
  for (const task of state.tasks.values()) {
    const mission = state.missions.get(task.missionId);
    if (!mission || !OPEN_MISSION(mission)) continue;
    if (task.status === 'blocked') {
      const type = task.needs?.type;
      const kind = type === 'question' ? 'question' : type === 'conflict' ? 'conflict' : type === 'rejected' ? 'rejected' : 'blocked';
      items.push({ kind, key: `t:${task.id}`, at: task.updatedAt, task, mission, text: task.needs?.text || t('Task is blocked', 'Việc bị vướng') });
    } else if (task.status === 'review') items.push({ kind: 'review', key: `t:${task.id}`, at: task.updatedAt, task, mission, text: task.needs?.text || t('Waiting for your review', 'Chờ bạn duyệt kết quả') });
    else if (task.status === 'failed') items.push({ kind: 'failed', key: `t:${task.id}`, at: task.updatedAt, task, mission, text: task.error || t('Task failed', 'Việc thất bại') });
  }
  for (const mission of state.missions.values()) {
    // While its folder is cleared to do it again, nothing of the last round is asked any more.
    if (mission.redoing) continue;
    if (mission.mergeConflict && OPEN_MISSION(mission)) {
      const files = mission.mergeConflict.files || [];
      items.push({
        kind: 'conflict',
        key: `mc:${mission.id}`,
        at: mission.mergeConflict.at || mission.updatedAt,
        mission,
        text: files.length
          ? t(`Final merge conflict (${files.slice(0, 3).join(', ')}${files.length > 3 ? ` +${files.length - 3}` : ''}) — let an agent resolve`, `Xung đột gộp cuối (${files.slice(0, 3).join(', ')}${files.length > 3 ? ` +${files.length - 3}` : ''}) — giao cho agent gộp`)
          : t('Final merge conflict — let an agent resolve', 'Xung đột khi gộp cuối nhiệm vụ — giao cho agent gộp'),
      });
    } else if (mission.status === 'review') {
      const unsure = mission.verdict?.verdict === 'fix';
      const blocking =
        mission.checks && mission.checks.ok === false && !mission.checks.running
          ? (mission.checks.results || []).filter((r) => !r.ok && !r.preExistingOnly && !r.baseline?.preExistingOnly)
          : [];
      const failed = blocking.length > 0;
      const bad = blocking[0];
      const text = failed
        ? `${overtime(mission) ? t(`Check timed out after ${minutesOf(bad)}m and stopped`, `Lệnh kiểm tra chạy quá ${minutesOf(bad)} phút nên đã dừng`) : t('Project check failed', 'Lệnh kiểm tra của dự án lỗi')}: ${bad?.command || ''}`
        : unsure
          ? `${t('Leader requested fixes', 'Trưởng nhóm chưa duyệt')}: ${mission.verdict.summary || ''}`
          : mission.worktree?.direct
            ? mission.note || `${outcome(mission)} ${t('Not applied to project folder yet.', 'Chưa đưa vào thư mục dự án.')}`
            : outcome(mission);
      items.push({ kind: !failed ? 'merge' : overtime(mission) ? 'slow' : 'failed', key: `m:${mission.id}`, at: mission.updatedAt, mission, text });
    }
    else if (missionWait(mission)) {
      // Up to the user only when there is something to choose; otherwise it goes on by itself.
      const { on } = missionWait(mission);
      const others = otherAccounts(on).length;
      if (others || !on.until) {
        const way = others
          ? t(`Switch to another ${PROVIDER[on.provider]} account to resume now`, `Chọn tài khoản ${PROVIDER[on.provider]} khác thì chạy tiếp ngay`)
          : !on.provider
            ? t('Connect at least one provider to start running', 'Nối ít nhất một bên thì việc tự chạy')
            : on.provider === 'claude' && !state.providers.claude.accounts
              ? t('Sign in to Claude Code again and click Refresh', 'Đăng nhập lại trong Claude Code rồi bấm Đọc lại')
              : t('Sign in again or add another account', 'Đăng nhập lại hoặc thêm tài khoản khác');
        items.push({ kind: 'limit', key: `w:${mission.id}`, at: mission.updatedAt, mission, on, text: `${on.reason}. ${way}` });
      }
    }
    else if (mission.status === 'draft') items.push({ kind: 'plan', key: `m:${mission.id}`, at: mission.updatedAt, mission, text: mission.note || t('No plan yet', 'Chưa có kế hoạch') });
    else if (mission.status === 'planned' && !mission.starting) items.push({ kind: 'start', key: `m:${mission.id}`, at: mission.updatedAt, mission, text: t('Plan is ready — click Start to run the team', 'Kế hoạch đã sẵn sàng, bấm Bắt đầu thì đội chạy') });
  }
  return items.sort((a, b) => URGENT[a.kind] - URGENT[b.kind]);
});

/** Tokens and cost of a mission, split by provider. */
export function missionSpend(missionId) {
  const blank = () => ({ tokens: 0, fresh: 0, cached: 0, cost: 0, runs: 0 });
  const out = { claude: blank(), google: blank(), chatgpt: blank(), deepseek: blank() };
  for (const run of runsOfMission(missionId)) {
    const bucket = out[run.provider];
    if (!bucket) continue;
    const u = run.usage || {};
    bucket.tokens += (u.in || 0) + (u.out || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
    // "Fresh" is what is billed in full; a cache read costs a tenth of that or less.
    bucket.fresh += (u.in || 0) + (u.out || 0) + (u.cacheWrite || 0);
    bucket.cached += u.cacheRead || 0;
    bucket.cost += run.costUsd || 0;
    bucket.runs += 1;
  }
  return out;
}

// ---------------------------------------------------------------- routing

/** The mission in the address. */
export const currentMission = () => (ui.route.name === 'workspace' && state.missions.get(ui.route.missionId)) || null;

export function parseHash() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  // #/settings/connect opens a tab, so a link (from the chat session, say) can lead straight to it.
  if (parts[0] === 'settings') return { name: 'settings', tab: ['connect', 'routing', 'team', 'safety', 'app'].includes(parts[1]) ? parts[1] : null };
  if (parts[0] === 'w' && parts[1]) {
    return {
      name: 'workspace',
      workspaceId: parts[1],
      missionId: parts[2] === 'm' ? parts[3] || null : null,
      threadId: parts[2] === 't' ? parts[3] || null : null,
    };
  }
  return { name: 'home' };
}

export function go(hash) {
  if (location.hash === hash) return;
  location.hash = hash;
}

export const missionHash = (mission) => `#/w/${mission.workspaceId}/m/${mission.id}`;
export const threadHash = (thread) => `#/w/${thread.workspaceId}/t/${thread.id}`;
