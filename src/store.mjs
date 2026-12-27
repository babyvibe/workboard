// In-memory state with a JSON file behind it. Every change is announced on the
// bus so the HTTP layer can push it to open pages.
import { EventEmitter } from 'node:events';
import { paths } from './paths.mjs';
import { debounce, keptJson, now, readJson } from './util.mjs';

export const KINDS = ['workspaces', 'threads', 'missions', 'tasks', 'runs'];
const MAX_RUNS = 800;

export const bus = new EventEmitter();
bus.setMaxListeners(100);

const maps = Object.fromEntries(KINDS.map((kind) => [kind, new Map()]));

// Saved a moment after the last change. When Windows will not let the file be replaced
// (another program holds it), the board carries on from memory and the save is tried again.
const stateFile = keptJson(paths.state, () => {
  const data = { version: 2, savedAt: now() };
  for (const kind of KINDS) data[kind] = [...maps[kind].values()];
  return data;
});
const saveSoon = debounce(() => stateFile.save(), 300);
const persist = () => {
  stateFile.changed();
  saveSoon();
};

export function loadStore() {
  const raw = readJson(paths.state, null);
  for (const kind of KINDS) {
    maps[kind].clear();
    for (const item of raw?.[kind] || []) if (item?.id) maps[kind].set(item.id, item);
  }
  recoverAfterRestart();
}

/** Nothing survives a restart mid-run: mark what was in flight so the board tells the truth. */
function recoverAfterRestart() {
  const stamp = now();
  const cut = new Set();
  for (const run of maps.runs.values()) {
    if (['queued', 'starting', 'running'].includes(run.status)) {
      cut.add(run.id);
      run.status = 'failed';
      run.endedAt = stamp;
      run.error = 'Workboard khởi động lại khi lượt này đang chạy.';
      run.failKind = 'restart';
      run.pendingPermission = null;
    }
  }
  for (const task of maps.tasks.values()) {
    // Its run had ended before the restart, and only what follows a run was never done (recording the
    // work, merging it): it stays as it is, and the dispatcher settles it by that run, so that
    // finished work is not done a second time (see settleStuck).
    const ended = task.status === 'running' && task.phase !== 'checking' && maps.runs.has(task.lastRunId) && !cut.has(task.lastRunId);
    if (task.status === 'running' && !ended) {
      task.status = 'todo';
      task.note = 'Bị gián đoạn do Workboard khởi động lại.';
      // The worker had finished and only the leader's check was cut short: redo the check, not the work.
      if (task.phase === 'checking') task.pendingCheck = true;
      // A fix that was under way is still owed.
      else if (task.phase === 'fixing' && task.lastFix) task.fix = task.lastFix;
      else task.phase = null;
    }
    if (task.phase === undefined) task.phase = null;
    if (task.reviewRounds === undefined) task.reviewRounds = 0;
    task.wait = null;
    task.waitOn = null;
    // Records from before tasks had branches of their own.
    if (task.merged === undefined) task.merged = task.status === 'done';
    if (!Array.isArray(task.touched)) task.touched = [];
    if (task.work === undefined) task.work = null;
  }
  for (const mission of maps.missions.values()) {
    if (mission.status === 'planning') {
      mission.status = 'draft';
      mission.note = 'Việc lập kế hoạch bị gián đoạn. Bấm "Lập kế hoạch" để chạy lại.';
    } else if (['running', 'checking', 'verifying', 'wrapping'].includes(mission.status)) {
      mission.status = 'paused';
      mission.note = 'Tạm dừng do Workboard khởi động lại. Bấm "Tiếp tục" để chạy tiếp.';
    }
    // Nothing starts by itself after a restart, a plan that waited for a limit included.
    if (mission.planWait) mission.note = 'Kế hoạch đang chờ thì Workboard khởi động lại. Bấm "Lập kế hoạch" để chạy lại.';
    if (mission.redoing) {
      mission.redoing = null;
      mission.note = 'Workboard khởi động lại khi đang dọn để làm lại nhiệm vụ này. Bấm "Làm lại" để dọn tiếp rồi chạy.';
    }
    mission.planWait = null;
    mission.finalWait = null;
    mission.starting = null;
    if (mission.checks?.running) mission.checks.running = false;
    // Records from before missions chose their own leader and review.
    if (mission.leaderAssign === undefined) mission.leaderAssign = 'auto';
    if (mission.review === undefined) mission.review = 'off';
  }
  persist();
}

export const list = (kind) => [...maps[kind].values()];
export const get = (kind, id) => maps[kind].get(id) || null;

export function insert(kind, item) {
  const stamp = now();
  const record = { createdAt: stamp, updatedAt: stamp, ...item };
  maps[kind].set(record.id, record);
  if (kind === 'runs') trimRuns();
  bus.emit('change', { op: 'upsert', kind, item: record });
  persist();
  return record;
}

/** Shallow-merge a patch into a record. `quiet` skips the timestamp for high-frequency progress updates. */
export function update(kind, id, patch, { quiet = false } = {}) {
  const record = maps[kind].get(id);
  if (!record) return null;
  Object.assign(record, typeof patch === 'function' ? patch(record) : patch);
  if (!quiet) record.updatedAt = now();
  bus.emit('change', { op: 'upsert', kind, item: record });
  persist();
  return record;
}

export function remove(kind, id) {
  if (!maps[kind].delete(id)) return false;
  bus.emit('change', { op: 'remove', kind, id });
  persist();
  return true;
}

function trimRuns() {
  if (maps.runs.size <= MAX_RUNS) return;
  const finished = [...maps.runs.values()]
    .filter((r) => !['queued', 'starting', 'running'].includes(r.status))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  for (const run of finished.slice(0, maps.runs.size - MAX_RUNS)) maps.runs.delete(run.id);
}

export function snapshot() {
  return Object.fromEntries(KINDS.map((kind) => [kind, list(kind)]));
}

/** Write what is not saved yet, now, even while a failed save waits for its retry. */
export function flushStore() {
  saveSoon.cancel();
  return stateFile.save({ force: true });
}

/** How the state file is doing: failed saves in a row, and whether changes wait to be written. */
export const storeHealth = () => ({ failures: stateFile.failures, pending: stateFile.pending });
