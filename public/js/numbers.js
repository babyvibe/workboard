// Every number on the home page, worked out from the runs and tasks the board keeps. Nothing is stored for
// it, and one list of runs gives all of them, so a number is the same wherever it stands.
import { PROVIDERS, usageTotal } from './format.js';
import { bi, isVi, t } from './i18n.js';
import { isLive, missionWait, state } from './store.js';

export const MIN = 60_000;
export const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** How many days the charts go back. */
const DAYS = 14;

const LEAD = bi(
  { plan: 'Planning', report: 'Report', check: 'Review', final: 'Review', followup: 'Follow-up' },
  { plan: 'Chia việc', report: 'Viết báo cáo', check: 'Soát', final: 'Soát', followup: 'Xem yêu cầu thêm' },
);
/** Reasons a run stops that say nothing about the model that ran it. */
const NOT_THE_MODEL = ['limit', 'auth', 'balance', 'overload'];

/** One run as the charts read it: times as numbers, and one word for its state. */
function reading(run) {
  const task = run.taskId ? state.tasks.get(run.taskId) : null;
  const mission = state.missions.get(run.missionId);
  const live = isLive(run);
  const work = run.kind === 'task';
  return {
    id: run.id,
    run,
    task,
    mission,
    p: run.workspaceId,
    v: run.provider,
    model: run.model,
    work,
    title: work ? task?.title || t('Deleted task', 'Việc đã xoá') : `${LEAD[run.kind] || t('Leader', 'Trưởng nhóm')}: ${(run.kind === 'check' ? task?.title : mission?.title) || t('deleted mission', 'nhiệm vụ đã xoá')}`,
    s: Date.parse(run.startedAt),
    e: live ? null : Date.parse(run.endedAt || run.startedAt),
    st: live ? (run.pendingPermission ? 'wait' : 'run') : run.status === 'done' ? 'done' : run.status === 'stopped' ? 'stop' : 'fail',
  };
}

/** When a task was finished. */
const doneAt = (task) => Date.parse(task.mergedAt || state.runs.get(task.lastRunId)?.endedAt || task.updatedAt);

function lastDays(at) {
  const today = new Date(at);
  return Array.from({ length: DAYS }, (_, i) => ({
    at: new Date(today.getFullYear(), today.getMonth(), today.getDate() - (DAYS - 1 - i)).getTime(),
    done: 0, add: 0, del: 0, files: 0, runs: 0, total: 0, agent: 0, clock: 0, spans: [],
    tok: Object.fromEntries(PROVIDERS.map((v) => [v, 0])),
    cost: Object.fromEntries(PROVIDERS.map((v) => [v, 0])),
  }));
}

/** Fourteen days, today last: tasks finished, lines changed, tokens, and how long the agents worked. */
function countDays(runs, finished, at) {
  const list = lastDays(at);
  const dayOf = (t) => list.findLast((d) => d.at <= t);
  for (const r of runs) {
    const day = dayOf(r.s);
    if (day) {
      const tokens = usageTotal(r.run.usage);
      day.tok[r.v] += tokens;
      day.total += tokens;
      day.cost[r.v] += r.run.costUsd || 0;
      day.runs += 1;
    }
    // A run across midnight counts for each day it worked in.
    list.forEach((d, i) => {
      const from = Math.max(r.s, d.at);
      const to = Math.min(r.e ?? at, list[i + 1]?.at ?? Infinity);
      if (to > from) d.spans.push([from, to]);
    });
  }
  for (const { task, t } of finished) {
    const day = dayOf(t);
    if (!day) continue;
    day.done += 1;
    day.add += task.diffStat?.added || 0;
    day.del += task.diffStat?.removed || 0;
    day.files += task.diffStat?.files || 0;
  }
  for (const day of list) {
    let end = 0;
    for (const [a, b] of day.spans.sort((x, y) => x[0] - y[0])) {
      day.agent += b - a;
      if (b > end) day.clock += b - Math.max(a, end);
      end = Math.max(end, b);
    }
  }
  return list;
}

/** Tasks per project and provider in the last seven days: the width of every ribbon. */
function countLinks(runs, at) {
  const seen = new Map();
  const add = (r, key) => {
    const link = seen.get(key) || { p: r.p, v: r.v, tasks: new Set() };
    if (r.work && r.s >= at - 7 * DAY) link.tasks.add(r.run.taskId);
    seen.set(key, link);
  };
  for (const r of runs) if (r.e === null || (r.work && r.s >= at - 7 * DAY)) add(r, `${r.p}:${r.v}`);
  return [...seen.values()].map(({ p, v, tasks }) => ({ p, v, n: tasks.size }));
}

/**
 * How often a model's work passes the first check. Counted per task and model: the first run that had its
 * say, of tasks the leader has looked at. A run cut off by a limit or a lost sign-in says nothing.
 */
function passRates(runs, at) {
  const from = at - DAYS * DAY;
  const byTask = new Map();
  for (const r of runs) {
    if (!r.work || !r.task || r.e === null || r.e < from || r.run.fixing || r.run.resolving || r.st === 'stop') continue;
    if (r.st === 'fail' && NOT_THE_MODEL.includes(r.run.failKind)) continue;
    if (!byTask.has(r.task)) byTask.set(r.task, new Map());
    const firsts = byTask.get(r.task);
    if (!firsts.has(r.model) || firsts.get(r.model).s > r.s) firsts.set(r.model, r);
  }
  const rows = new Map();
  for (const [task, firsts] of byTask) {
    const checked = task.reviews?.length || (task.status === 'done' && state.missions.get(task.missionId)?.verdict);
    const sentBack = task.reviews?.some((v) => v.verdict === 'fix') || ['task', 'final'].includes(task.lastFix?.from);
    for (const r of firsts.values()) {
      if (r.st === 'done' && !checked) continue;
      const row = rows.get(r.model) || { model: r.model, v: r.v, n: 0, ok: 0, approvedTasks: 0, firstPassTasks: 0, tokens: 0, costUsd: 0 };
      row.n += 1;
      if (r.st === 'done' && !sentBack) row.ok += 1;
      if (task.status === 'done') {
        row.approvedTasks += 1;
        if (!sentBack) row.firstPassTasks += 1;
        row.tokens += usageTotal(r.run.usage);
        row.costUsd += r.run.costUsd || 0;
      }
      rows.set(r.model, row);
    }
  }
  return [...rows.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, 8)
    .map((r) => ({
      ...r,
      rate: r.ok / r.n,
      tokensPerApproved: r.approvedTasks ? Math.round(r.tokens / r.approvedTasks) : 0,
      costPerApproved: r.approvedTasks ? r.costUsd / r.approvedTasks : 0,
    }))
    .sort((a, b) => b.rate - a.rate || b.n - a.n);
}

/** Prefer server-computed approved ledger (D1) when available, falling back to passRates(). */
export function approvedRates(runs, at) {
  const ledger = state.providers?.approved?.models;
  if (Array.isArray(ledger) && ledger.length) {
    return ledger.slice(0, 8).map((m) => ({
      model: m.model,
      v: m.provider,
      n: m.approvedTasks || 0,
      ok: m.firstPassTasks || 0,
      rate: typeof m.firstPassRate === 'number' ? m.firstPassRate : m.approvedTasks ? (m.firstPassTasks || 0) / m.approvedTasks : 0,
      approvedTasks: m.approvedTasks || 0,
      firstPassTasks: m.firstPassTasks || 0,
      tokens: m.tokens || 0,
      tokensPerApproved: m.tokensPerApproved || 0,
      costUsd: m.costUsd || 0,
      costPerApproved: m.costPerApproved || 0,
    }));
  }
  return passRates(runs, at);
}

/** Work held back because its provider takes none, and the first of them. */
function countHeld() {
  let n = 0;
  let on = null;
  for (const mission of state.missions.values()) {
    const wait = missionWait(mission);
    if (!wait) continue;
    n += wait.count || 1;
    on ||= wait.on;
  }
  return { n, on };
}

const BUSY = ['planning', 'running', 'wrapping', 'checking', 'verifying'];
/** Under way without an agent: its folder is being set up or cleared, or the project's own checks run. */
const between = (m) => Boolean(m.starting || m.redoing || m.status === 'verifying');

/** What each project has going on: tasks in seven days, agents at work now, whether a request is under way. */
function countProjects(runs, at) {
  const list = new Map([...state.workspaces.values()].map((w) => [w.id, { id: w.id, name: w.name, tasks: new Set(), live: 0, waits: 0, busy: false }]));
  for (const r of runs) {
    const p = list.get(r.p);
    if (!p) continue;
    if (r.work && r.s >= at - 7 * DAY) p.tasks.add(r.run.taskId);
    if (r.e === null) p.live += 1;
    if (r.st === 'wait') p.waits += 1;
  }
  for (const m of state.missions.values()) if ((BUSY.includes(m.status) || between(m)) && list.has(m.workspaceId)) list.get(m.workspaceId).busy = true;
  return [...list.values()]
    .map(({ tasks, ...p }) => ({ ...p, n: tasks.size, busy: p.busy || p.live > 0 }))
    .sort((a, b) => Number(b.busy) - Number(a.busy) || b.n - a.n || a.name.localeCompare(b.name, isVi() ? 'vi' : 'en'));
}

/** Everything the home page shows, at one moment. With the connection lost, the moment is when it was lost. */
export function readBoard() {
  const at = state.lostAt || Date.now();
  const runs = [...state.runs.values()].filter((r) => r.startedAt && PROVIDERS.includes(r.provider)).map(reading);
  const finished = [...state.tasks.values()]
    .filter((t) => t.status === 'done')
    .map((task) => ({ task, t: doneAt(task) }))
    .sort((a, b) => b.t - a.t);
  const days = countDays(runs, finished, at);
  const yesterday = days.at(-2).at;
  return {
    at,
    lost: Boolean(state.lostAt),
    runs,
    live: runs.filter((r) => r.e === null).sort((a, b) => a.s - b.s),
    finished,
    days,
    today: days.at(-1),
    /** What was finished yesterday by this time of day, so today is not held against a whole day. */
    yesterdayByNow: finished.filter(({ t }) => t >= yesterday && t <= at - DAY).length,
    links: countLinks(runs, at),
    projects: countProjects(runs, at),
    rates: approvedRates(runs, at),
    held: countHeld(),
    between: [...state.missions.values()].filter(between),
  };
}

/** One project's last fourteen days: day by day, summed up, and who did the work. */
export function readProject(id) {
  const at = state.lostAt || Date.now();
  const runs = [...state.runs.values()].filter((r) => r.workspaceId === id && r.startedAt && PROVIDERS.includes(r.provider)).map(reading);
  const finished = [...state.tasks.values()].filter((t) => t.workspaceId === id && t.status === 'done').map((task) => ({ task, t: doneAt(task) }));
  const days = countDays(runs, finished, at);
  const sum = (key) => days.reduce((n, d) => n + d[key], 0);
  const tasksOn = (v) => new Set(runs.filter((r) => r.v === v && r.work && r.s >= days[0].at).map((r) => r.run.taskId)).size;
  return {
    days,
    done: sum('done'),
    add: sum('add'),
    del: sum('del'),
    files: sum('files'),
    agent: sum('agent'),
    total: sum('total'),
    runs: sum('runs'),
    who: PROVIDERS.map((v) => ({ v, tasks: tasksOn(v), tokens: days.reduce((n, d) => n + d.tok[v], 0) })).filter((w) => w.tasks || w.tokens),
  };
}
