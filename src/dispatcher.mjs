// The dispatcher: missions, their tasks, and who runs what when.
//
// A mission is a goal broken into tasks with dependencies. The dispatcher starts
// every task whose dependencies are done, asks the router which model takes it,
// and reacts to how each run ends (done, needs a person, failed, hit a limit).
//
// How agents are kept from overwriting each other (git workspaces):
// - The mission has an integration branch in its own folder. Nobody edits there.
// - Every task that edits works on its own branch in its own folder, started from
//   the integration branch as it was at that moment.
// - A task names the files it owns. Tasks whose files overlap never run at the same
//   time, and an edit to a file another unfinished task owns is refused on the spot.
// - Finished work is merged into the integration branch by a real git merge, one
//   merge at a time. A collision is never settled by overwriting: the task's own
//   agent merges both sides in its folder, and the result is checked for lost lines.
//
// How the leader keeps the result true to what was asked (when the mission's review
// setting says so):
// - A task whose worker reports it done is read by the leader against its brief
//   before it is merged. Work that falls short goes back to the worker's own session
//   with what must change, and is read again, up to a set number of rounds.
// - When every task is done, the leader reads the whole change against the user's
//   goal, and sends back or adds what is still missing.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as attachments from './attachments.mjs';
import { FULL_CONTEXT, historyDiff } from './editHistory.mjs';
import { inventoryText, namesFullTool, toolInventory } from './toolInventory.mjs';
import { claimsOf, claimsOverlap, normClaim, pathInClaims } from './claims.mjs';
import { sessionInfo } from './claudeSessions.mjs';
import { cleanEnv, killTree } from './cli.mjs';
import * as chatgpt from './chatgpt.mjs';
import { AgyRun } from './agyEngine.mjs';
import * as claude from './claudeAccounts.mjs';
import { CodexRun } from './codexEngine.mjs';
import { EDIT_TOOLS, RunProcess } from './engine.mjs';
import * as git from './git.mjs';
import * as google from './google.mjs';
import { paths } from './paths.mjs';
import {
  CHECK_SCHEMA,
  FINAL_SCHEMA,
  FOLLOWUP_SCHEMA,
  PLAN_SCHEMA,
  ROLES,
  ROLE_IDS,
  TIER_IDS,
  WORKER_SYSTEM,
  carryOnMessage,
  checkPrompt,
  conflictPrompt,
  finalPrompt,
  finalRecheckPrompt,
  fixMessage,
  followupFromText,
  followupPrompt,
  handoverNote,
  planFromText,
  planPrompt,
  recheckPrompt,
  reportPrompt,
  steerMessage,
  taskPrompt,
  userFixMessage,
  verdictFromText,
} from './prompts.mjs';
import * as providers from './providers.mjs';
import {
  clipCheckOutput,
  compareBaselineCheck,
  createLogBuffer,
  effectiveMissionReview,
  effectiveTaskReview,
  formatStampedMemory,
  isRepeatedFailure,
  missionTokensUsed,
  prioritizeTasks,
} from './quality.mjs';
import { STRICT_MODES, decideRoute, googleGroup, nextTier, parseAssign, routingOrder } from './router.mjs';
import { HANDOVERS, PRESET_IDS, REVIEW_SCOPES, ROUTING_MODES, applyPreset, canSee, getSettings, modelName } from './settings.mjs';
import * as store from './store.mjs';
import { parseStatus, stripStatus } from './stream.mjs';
import { clip, clipMiddle, debounce, fail, now, relPath, sleep, slugify, uid } from './util.mjs';

const { bus } = store;
const LABEL = providers.PROVIDER_LABEL;
const whoIs = (r) => `${LABEL[r.provider]} ${modelName(r.provider, r.model)}`;
const ACTIVE_RUN = ['starting', 'running'];
const SETTLED_TASK = ['done', 'skipped'];
/** What the leader carries when it checks: it reads and runs the checks, it never edits. */
const CHECK_TOOLS = 'Read,Grep,Glob,Bash';

/** runId -> { proc, seq, tail, stream } for runs whose process is alive. */
const live = new Map();
/** missionId -> the go (see redoing) whose closing is under way. */
const finishing = new Map();

// Missions that are being put back to be done again (see redoMission); `redoing` on the record tells the
// board since when. `redone` on a mission counts how often that happened. What an earlier go was still waiting for may come back late: it checks both,
// and ends without touching the new go.
const redoing = new Set();
const goOf = (missionId) => store.get('missions', missionId)?.redone || 0;
const overtaken = (missionId, go) => redoing.has(missionId) || goOf(missionId) !== go;
/** Nobody else changes a mission in the seconds it takes to put it back. */
function notRedoing(missionId) {
  if (redoing.has(missionId)) fail(409, 'Nhiệm vụ đang được dọn để làm lại. Thử lại sau vài giây.');
}

// Tasks that Workboard itself is busy with while no run of theirs is alive: a folder being set up, the
// end of a run being recorded, a merge. They rightly read "running" (see settleStuck).
const handling = new Map();
async function hold(id, work) {
  handling.set(id, (handling.get(id) || 0) + 1);
  try {
    return await work;
  } finally {
    const left = handling.get(id) - 1;
    if (left) handling.set(id, left);
    else handling.delete(id);
  }
}

// Workers of one model share the opening of their prompt, and Claude caches it: a
// session that starts after another has written that cache reads it for a tenth of
// the price. Two workers started in the same instant would each write it in full,
// so the second waits the second or two the first needs to get its first answer.
const warmAt = new Map();
const WARM_FOR = 50 * 60_000;
const warmKey = (route, toolset = 'lean') =>
  `${route.provider}:${route.model}:${toolset}${route.provider === 'claude' ? `:${route.account || claude.activeAccount().id}` : ''}`;
function coldStartInProgress(route, toolset = 'lean') {
  if (route.provider !== 'claude') return false;
  const key = warmKey(route, toolset);
  if (Date.now() - (warmAt.get(key) || 0) < WARM_FOR) return false;
  return [...live.values()].some((entry) => entry.warmKey === key && !entry.warmed && Date.now() - entry.startedAt < 20_000);
}

// ====================================================================== helpers

const tasksOf = (missionId) =>
  store
    .list('tasks')
    .filter((t) => t.missionId === missionId)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

const needMission = (id) => store.get('missions', id) || fail(404, 'Không tìm thấy nhiệm vụ.');
const needTask = (id) => store.get('tasks', id) || fail(404, 'Không tìm thấy việc.');
const needWorkspace = (id) => store.get('workspaces', id) || fail(404, 'Không tìm thấy dự án.');
const needRun = (id) => store.get('runs', id) || fail(404, 'Không tìm thấy lượt chạy.');

const roleOf = (task) => ROLES[task.role] || ROLES.build;
const isWriter = (task) => !roleOf(task).readOnly;
/** A mission whose agents work on branches of their own rather than in the user's folder. */
const isolated = (mission) => Boolean(mission.worktree && !mission.worktree.removed);
const liveRunsOf = (missionId) => store.list('runs').filter((r) => r.missionId === missionId && ACTIVE_RUN.includes(r.status));
/** Deleted or given up, perhaps while something was awaited: nothing may start for it any more. */
const gone = (missionId) => ['discarded', undefined].includes(store.get('missions', missionId)?.status);
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** How finished work is handed over in this workspace: into the project folder, or left on a branch. */
const handoverOf = (workspace) => (HANDOVERS.includes(workspace?.settings?.handover) ? workspace.settings.handover : getSettings().run.handover);
/** Handed over and put away: the result is in the project folder, and the mission's own folder is gone until it gets work again. */
const parked = (mission) => Boolean(mission.worktree?.parked && !mission.worktree.removed);
/** Workboard's own git repository for a folder without git: outside the folder, which gets no .git. */
const shadowOf = (workspace) => path.join(paths.shadow, `${workspace.id}.git`);
/** Where a mission's branches live: the folder's own repository, or Workboard's private one for a folder without git. */
const repoOf = (mission, workspace) => mission.worktree?.repo || workspace.path;
/** For a private repository: the folder its snapshots are read from and its results go back into. */
const treeOf = (mission, workspace) => (mission.worktree?.repo ? workspace.path : null);

function cwdFor(task, mission, workspace) {
  if (!isolated(mission) || parked(mission)) return workspace.path;
  if (task && isWriter(task) && task.work && !task.work.removed) return task.work.path;
  return mission.worktree.path;
}

function feed(missionId, type, text, extra = {}) {
  const mission = store.get('missions', missionId);
  if (!mission) return;
  const entries = [...(mission.feed || []), { t: Date.now(), type, text, ...extra }].slice(-250);
  store.update('missions', missionId, { feed: entries }, { quiet: true });
}

function notify(kind, title, body, ref = {}) {
  bus.emit('notify', { kind, title, body, ...ref });
}

/**
 * Lines a worker marked for the team ("TEAM: ..."): what it found out that others
 * need. They stay with the mission and are given to every task that starts later,
 * so two agents do not pay to discover the same thing.
 */
function keepTeamNotes(missionId, task, text) {
  const found = [...String(text || '').matchAll(/^[ \t>*_-]*TEAM\s*:\s*(.+)$/gim)]
    .map((m) => clip(m[1].replace(/[*_`]+$/, '').trim(), 300))
    .filter(Boolean)
    .slice(0, 3);
  if (!found.length) return;
  const mission = store.get('missions', missionId);
  if (!mission) return;
  const have = new Set((mission.teamNotes || []).map((n) => n.text));
  const fresh = found.filter((line) => !have.has(line)).map((line) => ({ text: line, taskId: task.id, by: task.title, at: Date.now() }));
  if (!fresh.length) return;
  store.update('missions', missionId, { teamNotes: [...(mission.teamNotes || []), ...fresh].slice(-20) }, { quiet: true });
  feed(missionId, 'note', `«${clip(task.title, 40)}» báo cho cả đội: ${fresh.map((n) => clip(n.text, 160)).join(' | ')}`, { taskId: task.id });
}

/** Wake anything waiting on this mission (the Claude leader's `wait` tool). */
function bump(missionId) {
  const mission = store.get('missions', missionId);
  if (!mission) return;
  store.update('missions', missionId, { rev: (mission.rev || 0) + 1 }, { quiet: true });
  bus.emit('mission-rev', missionId);
}

function setTask(id, patch) {
  const before = store.get('tasks', id);
  const statusChanged = patch.status && before && patch.status !== before.status;
  const task = store.update('tasks', id, patch);
  if (statusChanged && task) bump(task.missionId);
  return task;
}

function setMission(id, patch) {
  const before = store.get('missions', id);
  const statusChanged = patch.status && before && patch.status !== before.status;
  const mission = store.update('missions', id, patch);
  if (statusChanged) bump(id);
  return mission;
}

const fmtDuration = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} giây` : `${Math.floor(s / 60)} phút ${s % 60} giây`;
};
const fmtTokens = (usage) => {
  const n = (usage?.in || 0) + (usage?.out || 0) + (usage?.cacheRead || 0) + (usage?.cacheWrite || 0);
  return n >= 1000 ? `${Math.round(n / 1000)}K token` : `${n} token`;
};

/** One thing at a time per mission for anything that moves its integration branch. */
const chains = new Map();
function enqueue(key, job) {
  const next = (chains.get(key) || Promise.resolve()).then(job, job);
  chains.set(
    key,
    next.catch(() => {}),
  );
  return next;
}

// ====================================================================== workspaces

/** The team works in folders of its own, which git makes: without it agents would edit the user's files with no way back. */
async function needGit() {
  if (!git.lack()) return;
  await git.findGit();
  const lack = git.lack();
  if (lack) fail(409, `${lack}. Đội cần Git từ bản 2.26 để làm ở thư mục riêng và để bạn gỡ được thay đổi ra. Cài ở https://git-scm.com rồi thử lại.`);
  // Installed since the pages were told that it is missing.
  bus.emit('providers', providers.publicProviders());
}

export async function addWorkspace({ path: dir, name }) {
  const target = String(dir || '').trim().replace(/^"|"$/g, '');
  if (!target) fail(400, 'Cần đường dẫn thư mục.');
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) fail(400, `Không có thư mục: ${target}`);
  const resolved = path.resolve(target);
  const existing = store.list('workspaces').find((w) => samePath(w.path, resolved));
  if (existing) return existing;
  await needGit();
  const repo = await git.repoInfo(resolved);
  return store.insert('workspaces', {
    id: uid('ws'),
    name: String(name || '').trim() || path.basename(resolved),
    path: resolved,
    repo,
    memory: '',
    memoryLock: false,
    memoryBy: null,
    memoryAt: null,
    memorySha: repo.sha || null,
    settings: {
      // A folder without git works on branches of a private repository; a repository with no commit yet, in place.
      isolation: !repo.isGit || repo.hasCommits ? 'worktree' : 'inplace',
      routingMode: null,
      permission: null,
      allow: [],
      // null: the usual dependency folders. A list names them. An empty list shares nothing.
      shared: null,
      envMode: 'copy',
      // Commands that say whether the project is in order ("npm test"). Workboard runs them itself.
      checks: [],
      autoCheck: true,
      quickChecks: [],
      autoQuickCheck: true,
      riskPaths: [],
      lowRiskPaths: [],
    },
  });
}

/** Dependency folders worth sharing when the user has not said which. */
// artifacts, release: packaged builds land in the project folder, not in a team folder that is removed afterwards.
const AUTO_SHARED = ['node_modules', '.venv', 'venv', 'vendor', '.env', 'artifacts', 'release'];
const sharedOf = (workspace) => (Array.isArray(workspace.settings?.shared) ? workspace.settings.shared : AUTO_SHARED);
const envModeOf = (workspace) => (['copy', 'example', 'none'].includes(workspace?.settings?.envMode) ? workspace.settings.envMode : 'copy');
const checksOf = (workspace) => (workspace.settings?.checks || []).filter(Boolean);
const quickChecksOf = (workspace) => (workspace?.settings?.quickChecks || []).filter(Boolean);
const cleanList = (value, max) =>
  [...new Set((Array.isArray(value) ? value : String(value || '').split(/\r?\n/)).map((s) => String(s).trim()).filter(Boolean))].slice(0, max);

export async function refreshWorkspace(id) {
  const workspace = needWorkspace(id);
  const repo = await git.repoInfo(workspace.path);
  return store.update('workspaces', id, { repo });
}

export function updateWorkspace(id, patch = {}) {
  const workspace = needWorkspace(id);
  const next = {};
  if (typeof patch.name === 'string' && patch.name.trim()) next.name = patch.name.trim();
  if (typeof patch.memory === 'string') {
    next.memory = clip(patch.memory.trim(), 3000);
    next.memoryBy = 'user';
    next.memoryAt = now();
    next.memorySha = workspace.repo?.sha || null;
  }
  if (typeof patch.memoryLock === 'boolean') next.memoryLock = patch.memoryLock;
  if (patch.settings) {
    const s = { ...workspace.settings };
    const p = patch.settings;
    if (['worktree', 'inplace'].includes(p.isolation)) {
      if (p.isolation === 'worktree' && workspace.repo?.isGit && !workspace.repo?.hasCommits) {
        fail(400, 'Repo này chưa có commit nào nên chưa tách nhánh được. Hãy commit một lần, hoặc để sửa trực tiếp.');
      }
      s.isolation = p.isolation;
    }
    if (p.routingMode === null || ROUTING_MODES.includes(p.routingMode)) s.routingMode = p.routingMode;
    if (p.permission === null || ['ask', 'allow', 'deny'].includes(p.permission)) s.permission = p.permission;
    if (Array.isArray(p.allow)) {
      s.allow = p.allow
        .filter((r) => r && typeof r.tool === 'string')
        .map((r) => ({ tool: r.tool, prefix: typeof r.prefix === 'string' ? r.prefix : '' }))
        .slice(0, 200);
    }
    if (p.shared === null) s.shared = null;
    else if (p.shared !== undefined) s.shared = cleanList(typeof p.shared === 'string' ? p.shared.split(/[\n,;]/) : p.shared, 12).filter((name) => !name.split(/[\\/]/).includes('..'));
    if (['copy', 'example', 'none'].includes(p.envMode)) s.envMode = p.envMode;
    if (p.checks !== undefined) s.checks = cleanList(p.checks, 6).map((command) => clip(command, 300));
    if (typeof p.autoCheck === 'boolean') s.autoCheck = p.autoCheck;
    if (p.quickChecks !== undefined) s.quickChecks = cleanList(p.quickChecks, 6).map((command) => clip(command, 300));
    if (typeof p.autoQuickCheck === 'boolean') s.autoQuickCheck = p.autoQuickCheck;
    if (p.riskPaths !== undefined) s.riskPaths = cleanList(typeof p.riskPaths === 'string' ? p.riskPaths.split(/[\n,;]/) : p.riskPaths, 20);
    if (p.lowRiskPaths !== undefined) s.lowRiskPaths = cleanList(typeof p.lowRiskPaths === 'string' ? p.lowRiskPaths.split(/[\n,;]/) : p.lowRiskPaths, 20);
    // On by default: agents may use the shared dependency folders, never change them.
    if (typeof p.depsLocked === 'boolean') s.depsLocked = p.depsLocked;
    // null follows the general setting.
    if (p.handover === null || HANDOVERS.includes(p.handover)) s.handover = p.handover;
    if (p.autoCommit === null || typeof p.autoCommit === 'boolean') s.autoCommit = p.autoCommit;
    next.settings = s;
  }
  return store.update('workspaces', id, next);
}

export async function removeWorkspace(id) {
  needWorkspace(id);
  const missions = store.list('missions').filter((m) => m.workspaceId === id);
  if (missions.some((m) => liveRunsOf(m.id).length)) fail(409, 'Dự án còn lượt đang chạy. Hãy dừng trước khi xoá.');
  for (const mission of missions) await deleteMission(mission.id);
  for (const thread of store.list('threads').filter((t) => t.workspaceId === id)) store.remove('threads', thread.id);
  store.remove('workspaces', id);
}

// ====================================================================== lines of work
//
// A line of work ("luồng việc") is to a workspace what a session is in the Claude
// apps: the user comes back to it with one request after another. What it carries
// from one request to the next is a short note and a line per earlier request, not
// a transcript. A transcript is read again in full at every step an agent takes;
// the note costs a few hundred tokens.

const needThread = (id) => store.get('threads', id) || fail(404, 'Không tìm thấy luồng việc.');
const missionsOf = (threadId) =>
  store
    .list('missions')
    .filter((m) => m.threadId === threadId)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));

function cleanScope(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[\n,;]/);
  return [...new Set(list.map((s) => String(s).trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')).filter(Boolean))].slice(0, 20);
}

export function createThread(input = {}) {
  const workspace = needWorkspace(input.workspaceId);
  const title = String(input.title || '').trim();
  return store.insert('threads', {
    id: uid('th'),
    workspaceId: workspace.id,
    title: clip(title || 'Luồng việc mới', 90),
    // A title taken from the first request is replaced by the leader's shorter one.
    autoTitle: input.autoTitle === true,
    // Folders this line of work is about. Empty means the whole workspace.
    scope: cleanScope(input.scope),
    memory: clip(String(input.memory || '').trim(), 3000),
    memoryLock: input.memoryLock === true,
    memorySha: workspace.repo?.sha || null,
    leaderAssign: parseAssign(input.leaderAssign) ? input.leaderAssign : 'auto',
    review: REVIEW_SCOPES.includes(input.review) ? input.review : null,
    // A line with a branch of its own: its requests start from that branch and are accepted
    // into it, so one request builds on the last without anything reaching the user's branch
    // until the whole line is merged or sent as a pull request.
    stack: input.stack === true,
    branch: null,
    base: null,
    archived: false,
  });
}

export function updateThread(id, patch = {}) {
  const thread = needThread(id);
  const next = {};
  if (typeof patch.title === 'string' && patch.title.trim()) {
    next.title = clip(patch.title.trim(), 90);
    next.autoTitle = false;
  }
  if (patch.scope !== undefined) next.scope = cleanScope(patch.scope);
  if (typeof patch.memory === 'string') {
    next.memory = clip(patch.memory.trim(), 3000);
    next.memoryBy = 'user';
    next.memoryAt = now();
    next.memorySha = store.get('workspaces', thread.workspaceId)?.repo?.sha || null;
  }
  if (typeof patch.memoryLock === 'boolean') next.memoryLock = patch.memoryLock;
  if (patch.leaderAssign === 'auto' || parseAssign(patch.leaderAssign)) next.leaderAssign = patch.leaderAssign;
  if (patch.review === null || REVIEW_SCOPES.includes(patch.review)) next.review = patch.review;
  if (typeof patch.archived === 'boolean') next.archived = patch.archived;
  if (typeof patch.stack === 'boolean') next.stack = patch.stack;
  return store.update('threads', id, next);
}

// ---------------------------------------------------------------------- a line's own branch

/**
 * The long-lived branch of a line of work, created the first time it is needed. It
 * is checked out nowhere: requests are cut from it and accepted into it by moving
 * the branch forward, so the user's checkout is never touched.
 */
async function ensureLine(thread, workspace, at) {
  const name = thread.branch || `wbl/${slugify(thread.title, 28)}-${thread.id.slice(-4)}`;
  if (!(await git.branchExists(workspace.path, name))) {
    const made = await git.createBranch(workspace.path, name, at.sha);
    if (!made.ok) return null;
    store.update('threads', thread.id, { branch: name, base: { branch: at.branch, sha: at.sha } });
    return { branch: name, sha: at.sha };
  }
  let sha = await git.tip(workspace.path, `refs/heads/${name}`);
  // The whole line is already in the branch it was cut from (it was merged): carry on from where that branch is now.
  const home = !thread.base?.branch || thread.base.branch === at.branch;
  if (home && sha !== at.sha && (await git.isAncestor(workspace.path, sha, at.sha))) {
    const moved = await git.fastForward(workspace.path, name, at.sha);
    if (moved.ok) sha = at.sha;
  }
  if (!thread.branch || !thread.base) store.update('threads', thread.id, { branch: name, base: thread.base || { branch: at.branch, sha: at.sha } });
  return { branch: name, sha };
}

/** A finished request joins its line: the line's branch moves forward to include it. */
async function acceptIntoLine(mission, workspace) {
  const wt = mission.worktree;
  const lineTip = await git.tip(workspace.path, `refs/heads/${wt.baseBranch}`);
  if (!lineTip) fail(409, `Nhánh của luồng (${wt.baseBranch}) không còn. Hãy bấm "Giữ nhánh" để giữ ${wt.branch}.`);
  // Another request of the line was accepted meanwhile: bring it into this mission's folder first.
  if (lineTip !== wt.baseSha && (await git.aheadCount(wt.path, 'HEAD', lineTip)) > 0) {
    const synced = await git.mergeInto(wt.path, lineTip, `wb: cập nhật từ ${wt.baseBranch}`);
    if (!synced.ok) {
      setMission(mission.id, { mergeConflict: { files: synced.conflicts, targetBranch: wt.baseBranch || null, direct: false, at: now() } });
      fail(
        409,
        `Một yêu cầu khác của luồng đã được nhận và đụng với nhiệm vụ này${synced.conflicts.length ? ` ở: ${synced.conflicts.slice(0, 6).join(', ')}` : ''}. Chưa nhận gì cả. Hãy bấm "Giữ nhánh" để tự gộp ${wt.branch}, hoặc thêm một việc để agent xử lý.`,
      );
    }
    feed(mission.id, 'note', 'Đã đưa các yêu cầu đã nhận của luồng vào nhánh tích hợp trước khi nhận');
  }
  const headSha = await git.tip(wt.path);
  const moved = await git.fastForward(workspace.path, wt.baseBranch, headSha);
  if (!moved.ok) fail(409, `Không đưa được vào nhánh của luồng: ${moved.error}`);
  if (await git.stashStrays(wt.path, `workboard: tệp ngoài luồng của ${wt.branch}`)) {
    feed(mission.id, 'note', 'Trong thư mục tích hợp có thay đổi ngoài luồng: đã cất vào git stash thay vì xoá');
  }
  const kept = await removeTaskWork(mission, workspace);
  await git.removeWorktree(workspace.path, wt.path, wt.branch, wt.links);
  setMission(mission.id, {
    status: 'done',
    mergedAt: now(),
    endedAt: mission.endedAt || now(),
    mergeConflict: null,
    worktree: { ...wt, headSha, preMergeSha: lineTip, removed: true, merged: true },
  });
  leaveOut(mission.id);
  const thread = store.get('threads', mission.threadId);
  feed(mission.id, 'merge', `Đã nhận vào nhánh của luồng ${wt.baseBranch}. Nhánh ${thread?.base?.branch || 'của bạn'} chưa đổi: gộp cả luồng khi bạn sẵn sàng`);
  if (kept.length) feed(mission.id, 'note', `Còn ${kept.length} nhánh việc chưa được gộp, vẫn giữ lại: ${kept.join(', ')}`);
  if (thread) store.update('threads', thread.id, {});
  return store.get('missions', mission.id);
}

const lineExists = async (thread, workspace) => Boolean(thread.branch && (await git.branchExists(workspace.path, thread.branch)));

/** Everything the line holds that the user's branch does not have yet. */
export async function threadDiff(threadId, { full = false } = {}) {
  const thread = needThread(threadId);
  const workspace = needWorkspace(thread.workspaceId);
  if (!(await lineExists(thread, workspace))) return { files: [], added: 0, removed: 0, patch: '', base: thread.base?.branch || null, branch: null };
  const target = thread.base?.branch || 'HEAD';
  const from = (await git.mergeBase(workspace.path, target, thread.branch)) || thread.base?.sha;
  const pending = missionsOf(threadId).filter((m) => m.worktree?.line && !m.worktree.removed).length;
  return { ...(await git.diffRange(workspace.path, from, thread.branch, [], { context: full ? FULL_CONTEXT : undefined })), base: target, branch: thread.branch, pending };
}

/** Merge the whole line into the branch it was cut from, in the user's checkout. */
export function mergeThread(threadId) {
  return enqueue(`thread:${threadId}`, async () => {
    const thread = needThread(threadId);
    const workspace = needWorkspace(thread.workspaceId);
    if (!(await lineExists(thread, workspace))) fail(409, 'Luồng này chưa có nhánh riêng để gộp.');
    const target = thread.base?.branch;
    const current = await git.head(workspace.path);
    if (current?.branch !== target) fail(409, `Repo đang ở nhánh "${current?.branch}". Hãy chuyển về "${target}" rồi gộp lại.`);
    if (await git.isAncestor(workspace.path, thread.branch, 'HEAD')) fail(409, `Mọi thứ của luồng đã nằm trong ${target} rồi.`);
    const from = await git.mergeBase(workspace.path, 'HEAD', thread.branch);
    const incoming = await git.changedBetween(workspace.path, from, thread.branch);
    const clash = (await git.dirtyFiles(workspace.path)).filter((file) => incoming.includes(file));
    if (clash.length) fail(409, `Thư mục dự án có thay đổi chưa commit ở tệp mà luồng cũng sửa: ${clash.slice(0, 6).join(', ')}. Hãy commit hoặc cất chúng đi rồi gộp lại.`);
    const before = await git.tip(workspace.path);
    const merged = await git.mergeClean(workspace.path, thread.branch, `Workboard: ${thread.title}`);
    if (!merged.ok) {
      fail(409, `Git không gộp được, repo của bạn giữ nguyên${merged.conflicts?.length ? ` (đụng ở: ${merged.conflicts.slice(0, 6).join(', ')})` : ''}: ${merged.error}`);
    }
    await refreshWorkspace(workspace.id);
    return store.update('threads', threadId, { mergedAt: now(), mergedSha: merged.sha, preMergeSha: before });
  });
}

// ---------------------------------------------------------------------- pull requests

function gh(args, cwd) {
  return new Promise((resolve) => {
    // WORKBOARD_GH_BIN names another GitHub CLI binary (the tests point it at nothing).
    execFile(process.env.WORKBOARD_GH_BIN || 'gh', args, { cwd, windowsHide: true, timeout: 60_000, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

/**
 * Publish a branch and open a pull request for it. This reaches outside the machine,
 * so it only ever runs from a button the user pressed. `gh` opens the pull request
 * when it is installed and signed in; otherwise the page to open one is returned.
 */
async function publish(workspace, branch, base, title, body) {
  const remote = await git.remoteUrl(workspace.path);
  if (!remote) fail(409, 'Repo này chưa có remote "origin" nên chưa đẩy nhánh lên được. Thêm remote rồi thử lại.');
  const pushed = await git.push(workspace.path, branch);
  if (!pushed.ok) fail(502, `Không đẩy được nhánh ${branch}: ${clip(pushed.error, 300)}`);
  const made = await gh(['pr', 'create', '--head', branch, '--base', base, '--title', title, '--body', body], workspace.path);
  const found = /https?:\/\/\S+\/pull\/\d+/.exec(`${made.stdout}\n${made.stderr}`);
  return { branch, base, url: found ? found[0] : git.compareUrl(remote, base, branch), created: Boolean(found && made.ok), pushedAt: now(), sha: await git.tip(workspace.path, `refs/heads/${branch}`) };
}

const taskLines = (missionId) =>
  tasksOf(missionId)
    .filter((t) => t.status === 'done')
    .map((t) => `- ${t.title}`)
    .join('\n');

/** Push a mission's branch and open a pull request into the branch it started from. */
export function pullRequestForMission(missionId) {
  return enqueue(missionId, async () => {
    const mission = needMission(missionId);
    const workspace = needWorkspace(mission.workspaceId);
    const wt = mission.worktree;
    if (!wt || wt.removed) fail(409, 'Nhiệm vụ này không còn nhánh riêng để đẩy lên.');
    if (wt.direct) fail(409, 'Nhiệm vụ này giao kết quả thẳng vào thư mục dự án, không có nhánh để đẩy. Bạn commit rồi đẩy khi sẵn sàng.');
    if (wt.line) fail(409, 'Yêu cầu này thuộc một luồng có nhánh riêng. Hãy nhận nó vào luồng rồi tạo pull request cho cả luồng.');
    if (liveRunsOf(missionId).length) fail(409, 'Còn lượt đang chạy. Hãy đợi hoặc dừng trước.');
    const body = [clip(mission.report || mission.summary || mission.goal.split(attachments.ATTACH_MARK)[0], 3000), taskLines(missionId), 'Làm bằng Workboard.'].filter(Boolean).join('\n\n');
    const pr = await publish(workspace, wt.branch, wt.baseBranch, mission.title, body);
    feed(missionId, 'merge', `Đã đẩy nhánh ${wt.branch} lên origin${pr.created ? ` và mở pull request: ${pr.url}` : pr.url ? `. Mở pull request tại: ${pr.url}` : ''}`);
    return store.update('missions', missionId, { pr });
  });
}

/** Push a line's branch and open a pull request for everything the line holds. */
export function pullRequestForThread(threadId) {
  return enqueue(`thread:${threadId}`, async () => {
    const thread = needThread(threadId);
    const workspace = needWorkspace(thread.workspaceId);
    if (!(await lineExists(thread, workspace))) fail(409, 'Luồng này chưa có nhánh riêng để đẩy lên.');
    const done = missionsOf(threadId).filter((m) => m.worktree?.line && m.worktree.merged);
    const body = [done.map((m) => `- ${m.title}`).join('\n'), 'Làm bằng Workboard.'].filter(Boolean).join('\n\n');
    const pr = await publish(workspace, thread.branch, thread.base?.branch || 'main', thread.title, body);
    return store.update('threads', threadId, { pr });
  });
}

export async function removeThread(id) {
  needThread(id);
  const missions = missionsOf(id);
  if (missions.some((m) => liveRunsOf(m.id).length)) fail(409, 'Luồng còn lượt đang chạy. Hãy dừng trước khi xoá.');
  const thread = store.get('threads', id);
  const workspace = store.get('workspaces', thread.workspaceId);
  for (const mission of missions) await deleteMission(mission.id, { keepThread: true });
  // The line's own branch goes only when nothing on it would be lost: everything it holds is
  // already in the branch it was cut from. Otherwise it stays in the repo for the user.
  let keptBranch = null;
  if (workspace && thread.branch && (await git.branchExists(workspace.path, thread.branch))) {
    const target = thread.base?.branch && (await git.branchExists(workspace.path, thread.base.branch)) ? thread.base.branch : 'HEAD';
    if (await git.isAncestor(workspace.path, thread.branch, target)) await git.deleteBranch(workspace.path, thread.branch);
    else keptBranch = thread.branch;
  }
  store.remove('threads', id);
  return { keptBranch };
}

/** The line of work a new mission joins: the one named, or a new one called after the request. */
function threadFor(workspace, input, fallbackTitle) {
  if (input.threadId) {
    const thread = needThread(input.threadId);
    if (thread.workspaceId !== workspace.id) fail(400, 'Luồng việc này thuộc dự án khác.');
    return { thread, created: false };
  }
  // By name, for a caller that knows the line of work but not its id (a Claude session leading through the tools).
  const name = String(input.thread || '').trim();
  if (name) {
    const hit = store.list('threads').find((t) => t.workspaceId === workspace.id && (t.id === name || t.title.toLowerCase() === name.toLowerCase()));
    if (hit) return { thread: hit, created: false };
  }
  const thread = createThread({
    workspaceId: workspace.id,
    title: name || String(input.title || '').trim() || fallbackTitle,
    autoTitle: !name && !String(input.title || '').trim(),
    scope: input.scope,
    leaderAssign: input.leaderAssign,
    review: input.review,
    stack: input.stack === true,
  });
  return { thread, created: true };
}

const closedState = (mission) =>
  mission.worktree?.merged
    ? 'merged'
    : mission.worktree?.kept
      ? 'finished, kept on its own branch: not in this checkout'
      : mission.status === 'review'
        ? 'finished but NOT merged: its changes are not in this checkout'
        : mission.status;

/** What a new request is told about the line of work it belongs to. Kept short on purpose. */
function lineBrief(thread, exceptId, stampedThreadMemory = null) {
  if (!thread) return '';
  const parts = [];
  if (thread.scope?.length) {
    parts.push(`This line of work is about these folders: ${thread.scope.join(', ')}. Keep to them; change something outside only when the goal cannot be met otherwise.`);
  }
  const mem = stampedThreadMemory !== null ? stampedThreadMemory : thread.memory ? `Notes kept from earlier requests:\n${clip(thread.memory, 2000)}` : '';
  if (mem) parts.push(clip(mem, 2400));
  const earlier = missionsOf(thread.id).filter((m) => m.id !== exceptId && m.status !== 'discarded' && m.startedAt);
  if (earlier.length) {
    const lines = earlier.slice(-6).map((m) => {
      const files = [...new Set(tasksOf(m.id).flatMap((t) => t.changedFiles || []))];
      const what = clip((m.report || m.summary || m.goal || '').replace(/\s+/g, ' '), 260);
      const list = files.length ? ` Files: ${files.slice(0, 8).join(', ')}${files.length > 8 ? ` (+${files.length - 8} more)` : ''}` : '';
      return `- ${m.title} [${closedState(m)}]: ${what}${list}`;
    });
    parts.push(`Earlier requests, oldest first:\n${lines.join('\n')}`);
    const learnt = earlier.flatMap((m) => m.teamNotes || []).slice(-8);
    if (learnt.length) parts.push(`Found out by members while working on them:\n${learnt.map((n) => `- ${clip(n.text, 200)}`).join('\n')}`);
  }
  return parts.join('\n\n');
}

/** E1 & E2: Stamp project-level and line-of-work memory with Git freshness warnings. */
async function contextNotesFor(thread, workspace, exceptId = null) {
  const headInfo = workspace ? await git.head(workspace.path) : null;
  const headSha = headInfo?.sha || workspace?.repo?.sha || '';
  const stamp = async (label, memory, memorySha) => {
    const body = String(memory || '').trim();
    if (!body) return '';
    let ahead = 0;
    let changedFiles = [];
    if (workspace && memorySha && headSha && memorySha !== headSha) {
      ahead = await git.aheadCount(workspace.path, memorySha, headSha);
      changedFiles = await git.changedBetween(workspace.path, memorySha, headSha);
    }
    return formatStampedMemory({ label, memory: body, memorySha: memorySha || '', headSha, ahead, changedFiles }).text;
  };
  const projectMemory = await stamp('Project memory', workspace?.memory, workspace?.memorySha);
  const threadMemory = await stamp('Notes kept from earlier requests', thread?.memory, thread?.memorySha);
  const line = lineBrief(thread, exceptId, threadMemory);
  return { projectMemory, threadMemory, line };
}

function parseMaxTokens(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const missionCapFor = (mission) => {
  if (!mission) return 0;
  return mission.maxTokens ?? getSettings().run.maxTokensPerMission ?? 0;
};

const missionTokensFor = (missionId) => missionTokensUsed(store.list('runs').filter((r) => r.missionId === missionId));

function pauseForBudget(mission, cap, used) {
  const note = `Nhiệm vụ đã chạm trần token (${fmtTokens({ in: used })} / ${fmtTokens({ in: cap })}). Tăng trần token hoặc đặt 0 rồi bấm Tiếp tục.`;
  setMission(mission.id, { status: 'paused', budgetPaused: true, note });
  feed(mission.id, 'pause', note);
  notify('limit', 'Nhiệm vụ chạm trần token', `${mission.title}: ${fmtTokens({ in: used })} / ${fmtTokens({ in: cap })}`, { missionId: mission.id });
}

// ====================================================================== plans

/**
 * @param input.mode  'plan'   the leader reads the repo and writes the plan
 *                    'single' one task, no planning
 *                    'manual' the caller brings the tasks (a Claude session leading through the MCP tools)
 */
export async function createMission(input) {
  const workspace = needWorkspace(input.workspaceId);
  const settings = getSettings();
  const goal = String(input.goal || '').trim();
  const mode = ['plan', 'single', 'manual'].includes(input.mode) ? input.mode : 'plan';
  if (!goal && mode !== 'manual') fail(400, 'Hãy mô tả việc cần làm.');
  await needGit();
  const firstLine = clip(goal.split(/\r?\n/)[0] || 'Nhiệm vụ mới', 70);
  const { thread, created: newThread } = threadFor(workspace, input, firstLine);
  // What the worker of a one-task mission is told about the line of work; a planned mission's leader gets it instead.
  let known = '';
  if (mode === 'single' && !input.session) {
    const notes = await contextNotesFor(thread, workspace, null);
    known = [notes.projectMemory, notes.line].filter(Boolean).join('\n\n');
  }
  const preset = PRESET_IDS.includes(input.preset) ? input.preset : null;
  const presetRun = preset ? applyPreset(preset).run || {} : null;
  const parsedMax = parseMaxTokens(input.maxTokens);
  const maxTokens = parsedMax !== undefined ? parsedMax : (presetRun?.maxTokensPerMission ?? null);
  // Files the user attached: they move into the mission's own folder, and the goal names them.
  const missionId = uid('m');
  const files = attachments.claim(input.attachments, missionId);
  const mission = store.insert('missions', {
    id: missionId,
    workspaceId: workspace.id,
    threadId: thread.id,
    title: clip(String(input.title || '').trim() || firstLine, 90),
    goal: `${goal}${attachments.describe(files)}`,
    attachments: files,
    summary: String(input.summary || ''),
    context: clip(String(input.context || '').trim() || known, 4000),
    contracts: clip(String(input.contracts || '').trim(), 4000),
    report: '',
    status: mode === 'plan' ? 'planning' : 'planned',
    mode,
    preset,
    maxTokens,
    budgetPaused: false,
    mergeConflict: null,
    finalMergeCheck: null,
    origin: input.origin === 'claude' ? 'claude' : 'board',
    approval: ['auto', 'each'].includes(input.approval) ? input.approval : settings.run.approval,
    autoStart: input.autoStart !== false,
    // Who leads this mission: plans it and checks the work. 'auto' is the leader seat in the settings.
    leaderAssign: parseAssign(input.leaderAssign) ? input.leaderAssign : input.leaderAssign === 'auto' ? 'auto' : thread.leaderAssign || 'auto',
    // What the leader checks. A Claude session that leads through the tools reviews the work itself.
    // (When the session only hands the request over and the team's leader plans, the leader checks as usual.)
    review: REVIEW_SCOPES.includes(input.review) ? input.review : (input.origin === 'claude' && mode === 'manual') || input.session ? 'off' : presetRun?.review || thread.review || settings.run.review,
    finalRounds: 0,
    // What the user asked for after the first goal, handled inside this mission.
    requests: [],
    verdict: null,
    // A mission that continues an existing Claude session must run where that session lives.
    inplace: input.inplace === true || input.where === 'here' || Boolean(input.session),
    // 'full' gives this mission's agents the user's MCP servers, skills and plugins; null follows the settings.
    toolset: ['lean', 'full'].includes(input.toolset) ? input.toolset : ['lean', 'full'].includes(presetRun?.toolset) ? presetRun.toolset : null,
    note: null,
    worktree: null,
    // How often the user had it done again.
    redone: 0,
    feed: [],
    rev: 0,
  });

  try {
    if (mode === 'single') {
      applyPlan(mission, {
        tasks: [
          {
            key: 'viec',
            title: firstLine,
            role: ROLE_IDS.includes(input.role) ? input.role : 'build',
            tier: TIER_IDS.includes(input.tier) ? input.tier : 'medium',
            brief: goal,
            dependsOn: [],
            assign: input.assign,
            sessionSeed: input.session
              ? {
                  id: String(input.session.id),
                  title: clip(String(input.session.title || ''), 120),
                  context: Number(input.session.context) || null,
                  ...(input.session.account ? { account: String(input.session.account) } : {}),
                }
              : null,
          },
        ],
      });
      if (input.session) feed(mission.id, 'note', `Tiếp tục phiên Claude có sẵn «${clip(String(input.session.title || input.session.id), 80)}», chạy ngay trong thư mục của phiên đó`);
    } else if (mode === 'manual') {
      applyPlan(mission, { tasks: input.tasks });
      feed(mission.id, 'plan', `Kế hoạch do ${mission.origin === 'claude' ? 'Claude (phiên chat)' : 'bạn'} đưa vào: ${tasksOf(mission.id).length} việc`);
    }
  } catch (error) {
    store.remove('missions', mission.id);
    attachments.dropMission(mission.id);
    if (newThread) store.remove('threads', thread.id);
    throw error;
  }
  store.update('threads', thread.id, { archived: false });
  // A new mission starts from the user's branch as it is now, so work that is finished
  // but not merged is not under it. Say so rather than let the agents trip over it.
  const unmerged = missionsOf(thread.id).filter((m) => m.id !== mission.id && isolated(m) && ['review', 'attention', 'paused', 'running'].includes(m.status));
  if (unmerged.length && !input.session) {
    const last = clip(unmerged[unmerged.length - 1].title, 50);
    feed(
      mission.id,
      'note',
      thread.stack
        ? `Lưu ý: «${last}» chưa được nhận vào nhánh của luồng, nên nhiệm vụ mới bắt đầu từ mã chưa có thay đổi đó. Bấm "Nhận vào luồng" ở nhiệm vụ ấy trước, hoặc dùng "Yêu cầu thêm" ngay trong nó`
        : `Lưu ý: «${last}» trong luồng này chưa gộp, nên nhiệm vụ mới bắt đầu từ mã chưa có thay đổi đó. Muốn làm tiếp trên kết quả ấy, hãy dùng "Yêu cầu thêm" ngay trong nhiệm vụ đó, hoặc bật "Nhánh riêng cho luồng" để các yêu cầu nối nhau`,
    );
  }

  if (mode === 'plan') planMission(mission.id).catch((error) => planFailed(mission.id, error.message));
  else if (mission.autoStart) await startMission(mission.id);
  return store.get('missions', mission.id);
}

/** Turn a plan (from the leader, from a Claude session, or one task) into task records. */
/**
 * @param o.decided  the plan is a leader's: a task it did not mark for the full tool profile is lean.
 * @param o.asked    the later request of the user these tasks come from
 */
function applyPlan(mission, plan, { append = false, decided = false, asked = null } = {}) {
  const raw = Array.isArray(plan?.tasks) ? plan.tasks.slice(0, 24) : [];
  if (!raw.length) fail(422, 'Kế hoạch không có việc nào.');
  const existing = tasksOf(mission.id);
  if (!append) for (const task of existing) store.remove('tasks', task.id);
  const kept = append ? existing : [];
  const byKey = new Map(kept.map((t) => [t.key, t.id]));
  const base = kept.length ? Math.max(...kept.map((t) => t.order ?? 0)) + 1 : 0;
  const records = raw.map((item, index) => {
    let key = slugify(item.key || item.title || `viec-${index + 1}`, 40);
    while (byKey.has(key)) key = `${key}-${index + 1}`;
    const id = uid('t');
    byKey.set(key, id);
    if (item.key) byKey.set(String(item.key), id);
    const role = ROLE_IDS.includes(item.role) ? item.role : 'build';
    return {
      id,
      missionId: mission.id,
      workspaceId: mission.workspaceId,
      key,
      title: clip(String(item.title || item.key || `Việc ${index + 1}`).trim(), 90),
      brief: String(item.brief || item.description || '').trim(),
      role,
      tier: TIER_IDS.includes(item.tier) ? item.tier : ROLES[role].tier,
      files: Array.isArray(item.files) ? item.files.map((f) => String(f).trim()).filter(Boolean).slice(0, 60) : [],
      deps: [],
      acceptance: String(item.acceptance || '').trim(),
      status: 'todo',
      assign: parseAssign(item.assign) ? item.assign : 'auto',
      // 'full' gives this task's agent the user's MCP servers, skills and plugins. Null: decided when it starts (toolsetFor).
      toolset: ['lean', 'full'].includes(item.tools) ? item.tools : decided ? 'lean' : null,
      route: null,
      runIds: [],
      lastRunId: null,
      attempts: 0,
      failovers: 0,
      escalations: 0,
      avoid: null,
      result: '',
      error: null,
      needs: null,
      note: null,
      wait: null,
      changedFiles: [],
      touched: [],
      diffStat: null,
      work: null,
      merged: false,
      // The leader's check: where the task is in it, how often it was sent back, the last verdict.
      phase: null,
      reviewRounds: 0,
      verdict: null,
      sessionSeed: item.sessionSeed || null,
      ...(asked && { askedBy: asked }),
      order: base + index,
    };
  });
  raw.forEach((item, index) => {
    const wanted = item.dependsOn || item.depends_on || item.deps || [];
    const ids = (Array.isArray(wanted) ? wanted : [])
      .map((k) => byKey.get(String(k)) || byKey.get(slugify(String(k), 40)))
      .filter((id) => id && id !== records[index].id);
    records[index].deps = [...new Set(ids)];
  });
  const all = [...kept, ...records];
  const before = new Map(kept.map((t) => [t.id, (t.deps || []).join(',')]));
  breakCycles(all);
  const serialized = serializeOverlaps(all);
  for (const record of records) store.insert('tasks', record);
  for (const task of kept) {
    if ((task.deps || []).join(',') !== before.get(task.id)) store.update('tasks', task.id, { deps: task.deps }, { quiet: true });
  }
  for (const note of serialized) feed(mission.id, 'note', note);
  return records;
}

/** Drop the dependencies that close a loop, so a bad plan can still run. */
function breakCycles(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map();
  const visit = (task) => {
    state.set(task.id, 1);
    task.deps = (task.deps || []).filter((depId) => {
      const dep = byId.get(depId);
      if (!dep) return false;
      if (state.get(depId) === 1) return false;
      if (!state.has(depId)) visit(dep);
      return true;
    });
    state.set(task.id, 2);
  };
  for (const task of tasks) if (!state.has(task.id)) visit(task);
}

/**
 * Two editing tasks that name the same file, with no order between them, would
 * collide. Give them an order: the later one waits for the earlier one, and then
 * starts from a tree that already has the earlier one's changes.
 */
function serializeOverlaps(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const reaches = (from, to, seen = new Set()) => {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (byId.get(from)?.deps || []).some((dep) => reaches(dep, to, seen));
  };
  const notes = [];
  const writers = tasks.filter((t) => isWriter(t) && !SETTLED_TASK.includes(t.status));
  for (let i = 0; i < writers.length; i += 1) {
    for (let j = i + 1; j < writers.length; j += 1) {
      const first = writers[i];
      const second = writers[j];
      const hit = claimsOverlap(claimsOf(first), claimsOf(second));
      if (!hit || reaches(second.id, first.id) || reaches(first.id, second.id)) continue;
      second.deps = [...(second.deps || []), first.id];
      const what = hit.includes('**') ? 'một việc chưa khai báo tệp sẽ sửa' : `cùng sửa ${hit[0]}`;
      notes.push(`«${clip(first.title, 40)}» và «${clip(second.title, 40)}» ${what}: xếp chạy lần lượt để không đè lên nhau`);
    }
  }
  return notes;
}

function routeArgs(workspace) {
  const settings = getSettings();
  return {
    mode: workspace.settings?.routingMode || settings.routing.mode,
    settings,
    claudeUsed: providers.claudeUsedPercent(),
    chatgptUsed: providers.chatgptUsedPercent(),
    googleUsed: providers.googleUsed(),
  };
}

/** The providers a retry keeps away from: the ones that just failed (one name, or a list). */
const avoidedOf = (avoid) => [avoid || []].flat().filter(Boolean);

/**
 * The provider that takes over from one that failed: the next in the routing order that can run
 * now, leaving out those already tried. null when there is none, none left to try, or when the
 * workspace works with one provider only.
 */
function takeover(failed, avoid, workspace) {
  if (STRICT_MODES.includes(workspace?.settings?.routingMode || getSettings().routing.mode)) return null;
  const tried = new Set([failed, ...avoidedOf(avoid)]);
  const order = routingOrder(getSettings());
  const at = order.indexOf(failed);
  const takes = (id) => {
    const now = providers.availability(id);
    return now.ok || now.spare;
  };
  return [...order.slice(at + 1), ...order.slice(0, at)].find((id) => !tried.has(id) && takes(id)) || null;
}

/** The providers whose seats can move work to another account of their own. */
const ACCOUNT_PROVIDERS = ['google', 'claude', 'chatgpt'];

/**
 * Whether a provider itself goes on with work one of its accounts has dropped: another account
 * is in use by now, or Workboard may move to one (see makeWay). Then nobody has to take over.
 */
function staysOnProvider(run, failKind) {
  if (!ACCOUNT_PROVIDERS.includes(run.provider) || !['limit', 'auth'].includes(failKind)) return false;
  const now = providers.availability(run.provider, run.provider === 'google' ? { model: run.model } : {});
  return Boolean(now.spare || (now.ok && now.account !== run.account));
}

/** Move work to another account of the provider, when that is all it takes. */
function moveAccountWay(route) {
  const move = route.provider === 'claude' ? claude.makeWay() : Promise.resolve(null);
  return move.catch((error) => console.error(`[workboard] change of ${LABEL[route.provider]} account:`, error));
}
const changing = (provider) => `Đang chuyển sang tài khoản ${LABEL[provider]} khác`;

/**
 * A route, once Claude has moved to another account when that is all it takes. Work that has a
 * place in the queue does not wait here: the scheduler has Claude move, and comes back to it.
 */
async function settled(decide) {
  let route = decide();
  for (let i = 0; route.wait?.spare && i < 5; i += 1) {
    await moveAccountWay(route);
    route = decide();
  }
  return route;
}

/** Whether the run that did a piece of work can be continued in its own session now. */
function reachable(run) {
  if (!run?.sessionId) return false;
  // A conversation with Google or ChatGPT lives in the account that held it.
  if (run.provider === 'google') return providers.availability(run.provider, { account: run.account || google.MACHINE, model: run.model }).ok;
  if (run.provider === 'claude') return providers.availability(run.provider, { account: run.account || claude.MACHINE }).ok;
  if (run.provider === 'chatgpt') return providers.availability(run.provider, { account: run.account || chatgpt.MACHINE }).ok;
  return providers.availability(run.provider).ok;
}

// Work cut off by a limit. Another provider takes over when it may (takeover), unless the user has
// put another account of the same one in use meanwhile: then that account carries on (staysOnProvider).
// When none may (a mode that uses one provider only, a pinned model, the others closed too), the
// work waits: its task goes back to the queue with `halted`, and starts again once a limit opens
// or, on Google and ChatGPT, once the user chooses another account.

/** Stops in a row without a single step of work after which a task is reported as failed. */
const MAX_STALLS = 5;
/** Ways a run ends that say nothing about the work itself, as the next agent is told them. */
const CUT_OFF = { limit: 'a usage limit', auth: 'a lost sign-in', balance: 'an account without credit', overload: 'an overloaded provider', restart: 'a restart of Workboard' };

/**
 * Whether work whose run failed only has to wait: for a limit to open, or for the user to sign in
 * again or choose another account. DeepSeek runs on a key and has no plan that opens again by itself.
 */
const mustWait = (provider, failKind) => provider !== 'deepseek' && ['limit', 'auth'].includes(failKind);

/** The same question for a route nobody can take now. */
const opensLater = (route) =>
  Boolean(route.wait) && (route.wait.nobody || (route.provider !== 'deepseek' && (Boolean(route.wait.until) || !providers.availability(route.provider).off)));

/** What a run that was cut short had done, from its own log, for the fresh session that takes over. */
function digestOf(run, task) {
  let events = [];
  try {
    events = runEvents(run.id).filter((e) => !e.parent);
  } catch {}
  return handoverNote({
    cause: CUT_OFF[run.failKind],
    files: [...new Set([...(run.files || []), ...(task.changedFiles || [])])],
    steps: events.filter((e) => e.k === 'tool').slice(-15).map((e) => clip(e.label, 160)),
    said: events.filter((e) => e.k === 'say' && e.text?.trim()).slice(-3).map((e) => clip(e.text.trim(), 900)),
  });
}

/** Work a limit cut off, continued in its own session: when the routing settles on that provider (and a pinned model) again. */
function carryOn(task, route) {
  const last = task.halted && task.lastRunId ? store.get('runs', task.lastRunId) : null;
  if (!last || route.wait || last.provider !== route.provider) return null;
  const pinned = parseAssign(task.assign);
  if (pinned && pinned.model !== last.model) return null;
  return sessionRoute(task, 'Làm tiếp phiên bị ngắt vì hạn mức');
}

const hasImages = (mission) => (mission?.attachments || []).some((a) => a.image);

/**
 * A request with an attached image needs a model that can look at it. When the model
 * the policy picked cannot, the first one of the same provider that can takes the run.
 * A model the user pinned is left alone: that was their choice.
 */
function seeing(route, mission, { pinned = false } = {}) {
  if (!hasImages(mission) || route.wait || pinned || canSee(route.provider, route.model)) return route;
  const other = (getSettings().models?.[route.provider] || []).find((m) => canSee(route.provider, m.id));
  if (!other) return route;
  return { ...route, model: other.id, reasons: [...(route.reasons || []), `Có ảnh đính kèm mà ${modelName(route.provider, route.model)} không xem được ảnh: dùng ${other.label || other.id}`] };
}

/** Who leads a mission now: who writes its plan. */
function leaderRoute(mission, workspace, avoid = null) {
  const route = decideRoute({ ...routeArgs(workspace), assign: mission.leaderAssign, availability: availabilityNow(avoid), isLeader: true });
  return seeing(route, mission, { pinned: Boolean(parseAssign(mission.leaderAssign)) });
}

/**
 * The provider (on Google, the quota group) a route waits for: for the board, and for a session that watches the
 * mission. No provider at all when none is connected: the first one that is will do.
 */
const waitOn = (route) => ({
  provider: route.wait.nobody ? null : route.provider,
  ...(route.provider === 'google' ? { group: googleGroup(route.model) } : {}),
  reason: route.wait.reason,
  // To the minute, as the reason says it: two readings of one limit differ by seconds.
  until: route.wait.until ? Math.floor(route.wait.until / 60_000) * 60_000 : null,
});

function availabilityNow(avoid) {
  const avoided = avoidedOf(avoid);
  const out = {};
  for (const id of providers.PROVIDERS) {
    out[id] = avoided.includes(id) ? { ok: false, reason: `${LABEL[id]} vừa lỗi ở lần chạy trước` } : providers.availability(id);
  }
  return out;
}

/** Missions whose plan waits the moment Claude takes to move to another account. */
const arranging = new Set();

/** @param o.stalls  how often in a row a limit has already cut this planning off */
export async function planMission(missionId, { avoid = null, stalls = 0 } = {}) {
  notRedoing(missionId);
  const mission = needMission(missionId);
  const go = mission.redone || 0;
  const workspace = needWorkspace(mission.workspaceId);
  if (arranging.has(missionId) || liveRunsOf(missionId).some((r) => r.kind === 'plan')) fail(409, 'Trưởng nhóm đang lập kế hoạch cho nhiệm vụ này.');
  if (tasksOf(missionId).some((t) => t.attempts > 0)) fail(409, 'Nhiệm vụ đã có việc chạy rồi. Hãy tạo nhiệm vụ mới để lập kế hoạch lại.');
  let route = leaderRoute(mission, workspace, avoid);
  if (route.wait?.spare) {
    arranging.add(missionId);
    setMission(missionId, { status: 'planning', note: changing(route.provider), planWait: null });
    route = await settled(() => leaderRoute(mission, workspace, avoid)).finally(() => arranging.delete(missionId));
    // Deleted or given up meanwhile.
    if (store.get('missions', missionId)?.status !== 'planning' || overtaken(missionId, go)) return;
  }
  if (route.wait) {
    // Written once the leader can take work (see schedule). Anything else needs the user.
    const planWait = opensLater(route) ? { ...waitOn(route), stalls } : null;
    setMission(missionId, { status: 'draft', planWait, note: planWait ? `Chờ để lập kế hoạch: ${route.wait.reason}. ${planWait.provider ? `Trưởng nhóm tự lập khi ${LABEL[planWait.provider]} nhận việc lại` : 'Nối ít nhất một bên thì trưởng nhóm tự lập'}.` : `Chưa lập được kế hoạch: ${route.wait.reason}.` });
    if (planWait) {
      if (!stalls) notifyWait(planWait, `Kế hoạch của «${clip(mission.title, 60)}» đang chờ.`, missionId);
      // The scheduler keeps the time, also when nothing else is going on.
      tick();
    }
    return;
  }
  setMission(missionId, { status: 'planning', note: null, planWait: null });
  const repo = await git.repoInfo(workspace.path);
  if (overtaken(missionId, go)) return;
  const ctxNotes = await contextNotesFor(store.get('threads', mission.threadId), workspace, missionId);
  if (overtaken(missionId, go)) return;
  let entries = [];
  try {
    entries = fs
      .readdirSync(workspace.path, { withFileTypes: true })
      .filter((e) => !['.git', 'node_modules'].includes(e.name))
      .slice(0, 70)
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
  } catch {}
  const run = store.insert('runs', {
    id: uid('r'),
    kind: 'plan',
    taskId: null,
    missionId,
    workspaceId: workspace.id,
    provider: route.provider,
    model: route.model,
    effort: route.effort || null,
    status: 'starting',
    startedAt: now(),
    cwd: workspace.path,
    writes: false,
    reasons: route.reasons,
  });
  setMission(missionId, { planRunId: run.id });
  feed(missionId, 'plan', `Trưởng nhóm ${whoIs(route)} bắt đầu lập kế hoạch`, { runId: run.id, reasons: route.reasons });
  launch(
    run,
    {
      provider: route.provider,
      model: route.model,
      effort: route.effort,
      cwd: workspace.path,
      prompt: planPrompt({
        goal: mission.goal,
        workspace,
        repo,
        entries,
        left: mission.leftFiles || [],
        line: ctxNotes.line,
        projectMemory: ctxNotes.projectMemory,
        checks: checksOf(workspace),
        // On "auto" the leader marks the tasks that need the full tool profile; otherwise there is nothing to choose.
        tools: getSettings().run.toolset === 'auto' && !mission.toolset ? inventoryText(toolInventory(workspace.path)) : '',
      }),
      schema: PLAN_SCHEMA,
      // The leader only reads, so it carries three tools and nothing else.
      tools: 'Read,Grep,Glob',
      decide: () => 'deny',
    },
    async (out, proc) => {
      const fresh = store.get('missions', missionId);
      // The user asked for a new plan meanwhile: this one is of no use any more.
      if (!fresh || overtaken(missionId, go)) return;
      if (out.status === 'stopped') {
        setMission(missionId, { status: 'draft', note: 'Đã dừng việc lập kế hoạch.' });
        return;
      }
      if (out.status === 'done') {
        const plan = proc.stats.structured || planFromText(proc.stats.resultText);
        if (!plan) return planFailed(missionId, 'Trưởng nhóm không trả về kế hoạch đúng định dạng.');
        try {
          const records = applyPlan(fresh, plan, { decided: true });
          const contracts = clip(String(plan.contracts || '').trim(), 4000);
          setMission(missionId, {
            title: clip(String(plan.title || fresh.title), 90),
            summary: String(plan.summary || ''),
            context: clip(String(plan.context || '').trim(), 4000),
            ...(contracts ? { contracts } : {}),
            status: 'planned',
            note: null,
          });
          feed(missionId, 'plan', `Kế hoạch có ${records.length} việc`);
          await keepNotes(fresh, plan);
          if (fresh.autoStart) await startMission(missionId);
          else notify('plan', 'Kế hoạch đã sẵn sàng', fresh.title, { missionId });
        } catch (error) {
          planFailed(missionId, error.message);
        }
        return;
      }
      const stays = staysOnProvider(run, out.failKind);
      const alt = stays ? null : takeover(route.provider, avoid, workspace);
      const canSwitch = ['limit', 'auth', 'balance', 'overload'].includes(out.failKind) && getSettings().routing.failover && avoidedOf(avoid).length < 2 && alt;
      if (canSwitch) {
        feed(missionId, 'reroute', `Trưởng nhóm ${LABEL[route.provider]} lỗi (${out.error || out.failKind}), thử ${LABEL[alt]}`);
        planMission(missionId, { avoid: [...avoidedOf(avoid), route.provider] }).catch((error) => planFailed(missionId, error.message));
        return;
      }
      const stalled = stalls + (stays ? 0 : 1);
      if (mustWait(route.provider, out.failKind) && stalled < MAX_STALLS) {
        planMission(missionId, { stalls: stalled }).catch((error) => planFailed(missionId, error.message));
        return;
      }
      planFailed(missionId, out.error || 'Lập kế hoạch thất bại.');
    },
  );
}

/** What the leader learnt while planning stays with the line of work (and project), for the next request. */
async function keepNotes(mission, plan) {
  const workspace = store.get('workspaces', mission.workspaceId);
  const sha = workspace ? workspace.repo?.sha || (await git.head(workspace.path))?.sha || null : null;
  const thread = mission.threadId ? store.get('threads', mission.threadId) : null;
  if (thread) {
    const patch = {};
    if (thread.autoTitle && plan.title) {
      patch.title = clip(String(plan.title), 90);
      patch.autoTitle = false;
    }
    if (!thread.memoryLock) {
      // The first plan's shared context is a fair first note; later plans say what to change.
      const notes = clip(String(plan.notes || '').trim() || (thread.memory ? '' : String(plan.context || '').trim()), 3000);
      if (notes && notes !== thread.memory) Object.assign(patch, { memory: notes, memoryBy: 'leader', memoryAt: now(), memorySha: sha });
    }
    if (Object.keys(patch).length) store.update('threads', thread.id, patch);
  }
  if (workspace && !workspace.memoryLock) {
    const projectNotes = clip(String(plan.projectNotes || '').trim(), 3000);
    if (projectNotes && projectNotes !== workspace.memory) {
      store.update('workspaces', workspace.id, { memory: projectNotes, memoryBy: 'leader', memoryAt: now(), memorySha: sha });
    }
  }
}

function planFailed(missionId, message) {
  if (!store.get('missions', missionId)) return;
  setMission(missionId, { status: 'draft', note: `Lập kế hoạch thất bại: ${clip(message, 400)}` });
  feed(missionId, 'error', `Lập kế hoạch thất bại: ${clip(message, 200)}`);
  notify('failed', 'Lập kế hoạch thất bại', clip(message, 160), { missionId });
}

// ====================================================================== missions

/** What a mission that is done again adds to its names: the go it is on. */
const nth = (mission) => (mission.redone ? `-${mission.redone + 1}` : '');

// What a task's folder adds to the path of its mission's, beside which it stands (see prepareWork), and
// room for files the team makes that are longer than any the project has.
const PATH_SPARE = 35;

/** The branch and the folder of a mission. The folder's name says what it is, or is short where the project's own paths leave no room for that. */
async function placeFor(mission, workspace, repo, sha) {
  const name = `${slugify(mission.title, 28)}-${mission.id.slice(-6)}${nth(mission)}`;
  const full = path.join(paths.worktrees, `${slugify(workspace.name, 20)}-${workspace.id.slice(-4)}`, name);
  const fits = full.length + PATH_SPARE <= (await git.roomFor(repo, sha));
  return { branch: `wb/${name}`, target: fits ? full : path.join(paths.worktrees, `${mission.id.slice(2)}${nth(mission)}`) };
}

/**
 * A mission in a folder without git: Workboard's private repository for the folder, a snapshot
 * of the folder as it is, and the mission's branch from there. Everything after that (task
 * branches, merges, the hand-over into the folder) is the same as for a real repository.
 */
async function shadowWorktree(mission, workspace) {
  const gitDir = await git.ensureShadow(shadowOf(workspace));
  const snap = gitDir ? await git.snapshot(gitDir, null, { tree: workspace.path }) : null;
  if (!snap) {
    feed(mission.id, 'note', 'Không chụp được thư mục dự án vào kho git riêng của Workboard: agent sửa thẳng trong thư mục');
    return;
  }
  const { branch, target } = await placeFor(mission, workspace, gitDir, snap.sha);
  const made = await git.createWorktreeAt(gitDir, target, branch, snap.sha, sharedOf(workspace));
  if (!made.ok) {
    feed(mission.id, 'note', `Không tạo được thư mục làm việc riêng (${clip(made.error, 160)}): agent sửa thẳng trong thư mục`);
    return;
  }
  await git.carryClaudeDir(workspace.path, target);
  const links = await git.linkShared(workspace.path, target, sharedOf(workspace), { gitDir, envMode: envModeOf(workspace) });
  // There is no branch of the user's to merge into: the result is always handed over into the folder.
  setMission(mission.id, { worktree: { path: target, branch, baseBranch: null, baseSha: snap.sha, startSha: snap.sha, links, line: false, direct: true, repo: gitDir } });
  feed(mission.id, 'note', 'Thư mục không dùng git: Workboard giữ một kho git riêng cho nó, ngoài thư mục dự án, nên đội vẫn chia nhánh, làm song song rồi gộp. Xong thì thay đổi được đưa thẳng vào thư mục dự án');
  if (snap.skipped) feed(mission.id, 'note', `${snap.skipped} tệp lớn hơn 5 MB không có trong thư mục làm việc của đội`);
  if (links.length) feed(mission.id, 'note', `Các thư mục làm việc dùng chung ${links.join(', ')} với thư mục dự án`);
}

async function ensureWorktree(mission, workspace) {
  if (mission.worktree || mission.inplace || workspace.settings?.isolation !== 'worktree') return;
  const repo = await git.repoInfo(workspace.path);
  store.update('workspaces', workspace.id, { repo });
  // A folder without git: a repository of Workboard's own for it. A mission that already worked
  // in the folder itself (it began before this existed) carries on there.
  if (!repo.isGit && !mission.startedAt) return shadowWorktree(mission, workspace);
  if (!repo.isGit || !repo.hasCommits) {
    if (!mission.startedAt) feed(mission.id, 'note', 'Repo chưa có commit nào: agent sửa thẳng trong thư mục. Các việc khai báo tệp khác nhau vẫn chạy song song');
    return;
  }
  const head = await git.head(workspace.path);
  // A line of work with a branch of its own: the request starts from that branch, on top of
  // what the line's earlier requests left there, and is accepted back into it.
  const thread = mission.threadId ? store.get('threads', mission.threadId) : null;
  let at = head;
  let line = false;
  if (thread?.stack) {
    const own = await ensureLine(thread, workspace, head);
    if (own) {
      at = own;
      line = true;
    } else {
      feed(mission.id, 'note', `Không tạo được nhánh riêng cho luồng: nhiệm vụ này bắt đầu từ ${head.branch} như thường`);
    }
  }
  // Handing over into the project folder: the team starts from the folder as it really is,
  // uncommitted edits included, so what it hands back fits onto that folder.
  const direct = !line && handoverOf(workspace) === 'direct';
  let snap = null;
  if (direct) {
    snap = await git.snapshot(workspace.path);
    if (snap) at = { branch: head.branch, sha: snap.sha };
    else feed(mission.id, 'note', 'Không đọc được trạng thái hiện tại của thư mục dự án (git đang bận hoặc đang gộp dở): đội bắt đầu từ commit gần nhất, chưa thấy các thay đổi chưa commit của bạn');
  }
  const { branch, target } = await placeFor(mission, workspace, workspace.path, at.sha);
  const made = await git.createWorktreeAt(workspace.path, target, branch, at.sha, sharedOf(workspace));
  if (!made.ok) {
    feed(mission.id, 'note', `Không tạo được nhánh riêng (${clip(made.error, 160)}): agent sửa thẳng trong thư mục dự án`);
    return;
  }
  await git.carryClaudeDir(workspace.path, target);
  const links = await git.linkShared(workspace.path, target, sharedOf(workspace), { envMode: envModeOf(workspace) });
  setMission(mission.id, { worktree: { path: target, branch, baseBranch: at.branch, baseSha: at.sha, startSha: at.sha, links, line, direct } });
  feed(
    mission.id,
    'note',
    line
      ? `Nhánh tích hợp ${branch}, bắt đầu từ nhánh của luồng ${at.branch}@${at.sha.slice(0, 7)} (đã có kết quả các yêu cầu trước của luồng). Mỗi việc sửa mã làm trên nhánh riêng rồi gộp vào đây`
      : direct
        ? `Đội làm ở thư mục riêng, bắt đầu từ đúng trạng thái hiện tại của thư mục dự án${snap?.changed ? ' (gồm cả thay đổi chưa commit của bạn)' : ''}. Mỗi việc sửa mã làm trên nhánh riêng. Xong thì thay đổi được đưa thẳng vào thư mục dự án, không commit, và không để lại nhánh nào`
        : `Nhánh tích hợp ${branch} (từ ${at.branch}@${at.sha.slice(0, 7)}). Mỗi việc sửa mã làm trên nhánh riêng rồi gộp vào đây`,
  );
  if (snap?.skipped) feed(mission.id, 'note', `${snap.skipped} tệp chưa được git theo dõi và lớn hơn 5 MB không có trong thư mục làm việc của đội`);
  if (links.length) feed(mission.id, 'note', `Các nhánh làm việc dùng chung ${links.join(', ')} với thư mục dự án, nên chạy được test mà không cài lại`);
}

/** Other unmerged missions of the workspace that touch the same files: their merges will meet. */
function overlapWith(mission) {
  const mine = tasksOf(mission.id)
    .filter(isWriter)
    .flatMap((t) => (t.files || []).map(normClaim))
    .filter(Boolean);
  if (!mine.length) return [];
  const out = [];
  for (const other of store.list('missions')) {
    if (other.id === mission.id || other.workspaceId !== mission.workspaceId) continue;
    if (!isolated(other) || !['running', 'attention', 'paused', 'review', 'checking'].includes(other.status)) continue;
    const theirs = tasksOf(other.id)
      .filter(isWriter)
      .flatMap((t) => [...(t.files || []), ...(t.changedFiles || [])].map(normClaim))
      .filter(Boolean);
    const hit = claimsOverlap(mine, theirs);
    if (hit) out.push({ missionId: other.id, title: other.title, file: hit[0] });
  }
  return out;
}

// A start that is still setting up the mission's branch and folder. A second start that
// arrives meanwhile (the plan starting itself, and a session told to resume it) joins it
// rather than setting the same folder up twice.
const starting = new Map();

export function startMission(missionId) {
  const inFlight = starting.get(missionId);
  if (inFlight) return inFlight;
  const job = beginMission(missionId).finally(() => {
    starting.delete(missionId);
    // It never got as far as running: from here on it waits for the user again.
    if (store.get('missions', missionId)?.starting) setMission(missionId, { starting: null });
  });
  starting.set(missionId, job);
  return job;
}

async function beginMission(missionId) {
  notRedoing(missionId);
  const mission = needMission(missionId);
  const workspace = needWorkspace(mission.workspaceId);
  if (!tasksOf(missionId).length) fail(409, 'Nhiệm vụ chưa có việc nào. Hãy lập kế hoạch hoặc thêm việc.');
  if (['done', 'discarded', 'planning', 'wrapping', 'checking', 'verifying'].includes(mission.status)) fail(409, 'Nhiệm vụ này không ở trạng thái có thể chạy.');
  const cap = missionCapFor(mission);
  if (cap > 0) {
    const used = missionTokensFor(missionId);
    if (used >= cap) fail(409, `Nhiệm vụ đã chạm trần token (${fmtTokens({ in: used })} / ${fmtTokens({ in: cap })}). Hãy tăng trần token hoặc đặt 0 trước khi chạy tiếp.`);
  }
  // Setting up the folder of a large project takes a while; the board says so instead of asking for a start.
  setMission(missionId, { starting: now() });
  await ensureWorktree(mission, workspace);
  // Records are updated in place, so "is this the first start" has to be read before the update.
  const firstStart = !mission.startedAt;
  setMission(missionId, { status: 'running', note: null, finalWait: null, budgetPaused: false, starting: null, startedAt: mission.startedAt || now() });
  if (firstStart) {
    feed(missionId, 'start', 'Bắt đầu chạy');
    // Two missions that are both unmerged and edit the same file will collide when they are merged.
    const overlaps = overlapWith(mission);
    if (overlaps.length) {
      store.update('missions', missionId, { overlaps });
      feed(missionId, 'note', `Nhiệm vụ này sửa trùng tệp với ${overlaps.map((o) => `«${clip(o.title, 40)}» (${o.file})`).join(', ')} đang chưa gộp. Gộp nhiệm vụ đó trước sẽ tránh phải xử lý xung đột lúc gộp`);
    }
  }
  tick();
  return store.get('missions', missionId);
}

export function pauseMission(missionId) {
  notRedoing(missionId);
  const mission = needMission(missionId);
  if (!['running', 'attention'].includes(mission.status)) fail(409, 'Nhiệm vụ không đang chạy.');
  feed(missionId, 'pause', 'Tạm dừng: việc đang chạy sẽ chạy nốt, việc mới chưa bắt đầu');
  return setMission(missionId, { status: 'paused' });
}

export function stopMission(missionId) {
  notRedoing(missionId);
  const mission = needMission(missionId);
  for (const run of liveRunsOf(missionId)) live.get(run.id)?.proc.stop();
  if (['running', 'attention'].includes(mission.status)) setMission(missionId, { status: 'paused' });
  feed(missionId, 'pause', 'Dừng tất cả lượt đang chạy');
  return store.get('missions', missionId);
}

/** All tasks are settled: let the leader check the whole result when asked to, then hand over. */
async function finishMission(mission) {
  const { id } = mission;
  const go = mission.redone || 0;
  if (finishing.get(id) === go) return;
  finishing.set(id, go);
  // Deleted, or being done again: this closing belongs to a go that no longer counts, and hands nothing over.
  const dropped = () => overtaken(id, go) || !store.get('missions', id);
  try {
    const workspace = needWorkspace(mission.workspaceId);
    let tasks = tasksOf(mission.id);
    // The project's own checks come first: they cost no tokens, and the leader then reads their outcome instead of running them.
    if (wantsVerify(mission, workspace, tasks)) {
      const ran = await verifyMission(mission.id, { auto: true }).catch((error) => feed(mission.id, 'note', `Không chạy được lệnh kiểm tra: ${clip(error.message, 200)}`));
      if (dropped()) return;
      // Cut short by a "do it again" that was then refused: the mission closes from the beginning.
      if (ran === null) return tick();
      mission = store.get('missions', mission.id);
    }
    if (wantsFinal(mission, tasks, workspace)) {
      const outcome = await finalReview(mission.id);
      // Work was sent back or added, or the leader has to wait: the mission is running and will come back here.
      if (['reopened', 'waiting', 'gone'].includes(outcome) || dropped()) return;
      mission = store.get('missions', mission.id);
      tasks = tasksOf(mission.id);
    } else if (mission.finalWait) {
      // The user switched the check off while it waited.
      setMission(mission.id, { finalWait: null, note: null });
    }
    const wantReport = getSettings().run.autoReport && mission.origin !== 'claude' && tasks.length > 1 && !mission.report;
    if (wantReport) {
      const route = await settled(() => decideRoute({ ...routeArgs(workspace), tier: 'light', availability: availabilityNow() }));
      if (gone(mission.id) || dropped()) return;
      if (!route.wait) {
        setMission(mission.id, { status: 'wrapping' });
        const run = store.insert('runs', {
          id: uid('r'),
          kind: 'report',
          taskId: null,
          missionId: mission.id,
          workspaceId: workspace.id,
          provider: route.provider,
          model: route.model,
          effort: route.effort || null,
          status: 'starting',
          startedAt: now(),
          cwd: cwdFor(null, mission, workspace),
          writes: false,
          reasons: route.reasons,
        });
        setMission(mission.id, { reportRunId: run.id });
        await new Promise((resolve) => {
          launch(
            run,
            // Writing a summary needs no tool at all.
            { provider: route.provider, model: route.model, effort: route.effort, cwd: run.cwd, prompt: reportPrompt({ mission, tasks }), tools: '', decide: () => 'deny' },
            (out, proc) => {
              if (out.status === 'done' && proc.stats.resultText) setMission(mission.id, { report: clip(stripStatus(proc.stats.resultText), 6000) });
              resolve();
            },
          );
        });
      }
    }
    if (dropped()) return;
    const fresh = store.get('missions', mission.id);
    if (isolated(fresh) && fresh.worktree.direct) {
      // The result goes into the project folder by itself, unless something says it is not ready.
      let hold = holdReason(fresh);
      if (!hold) {
        try {
          await deliverMission(mission.id, { auto: true });
          return;
        } catch (error) {
          if (dropped()) return;
          hold = `${error.message.charAt(0).toLowerCase()}${error.message.slice(1)}`;
        }
      }
      setMission(mission.id, { status: 'review', endedAt: now(), note: `Chưa đưa vào thư mục dự án: ${clip(hold, 500)}` });
      feed(mission.id, 'done', 'Mọi việc đã xong, nhưng kết quả chưa được đưa vào thư mục dự án. Chờ bạn xem');
      notify('attention', 'Nhiệm vụ xong, chờ bạn xem', fresh.title, { missionId: mission.id });
      return;
    }
    const next = isolated(fresh) ? 'review' : 'done';
    setMission(mission.id, { status: next, endedAt: now() });
    feed(mission.id, 'done', next === 'review' ? 'Mọi việc đã xong và đã gộp vào nhánh tích hợp. Chờ bạn xem thay đổi và gộp' : 'Mọi việc đã xong');
    notify('done', 'Nhiệm vụ hoàn tất', fresh.title, { missionId: mission.id });
  } finally {
    if (finishing.get(id) === go) finishing.delete(id);
  }
}

// ====================================================================== handing over into the project folder
//
// For a user who keeps one branch and reviews in their own editor. The team still works on
// branches of its own (that is what keeps agents from overwriting each other), but a
// finished mission does not wait to be merged: its changes are put into the project
// folder as uncommitted edits, and its branches and folders are cleared away.
//
// What keeps this from ever writing over the user's code:
// - the team starts from the folder as it is, uncommitted edits included (ensureWorktree);
// - just before the hand-over the folder is read again, and whatever changed in it meanwhile
//   is merged into the team's folder, never the other way round. Both sides changing the
//   same lines stops the hand-over with nothing written;
// - the hand-over is one patch that git applies in full or not at all, and only onto files
//   that are exactly what the team merged against;
// - the result stays reachable under refs/workboard/<mission> until the mission is deleted.

/** A4: Files changed by a task that fall outside its thread's declared scope (unless approved). */
function outsideScopeFiles(task, mission) {
  if (!task || !mission || task.scopeApproved) return [];
  const thread = mission.threadId ? store.get('threads', mission.threadId) : null;
  if (!thread?.scope?.length) return [];
  const scopeClaims = thread.scope.map(normClaim).filter(Boolean);
  if (!scopeClaims.length) return [];
  return (task.changedFiles || []).filter((file) => !pathInClaims(file, scopeClaims));
}

/** Why a finished mission is not handed over by itself, or null. */
function holdReason(mission) {
  if (mission.verdict?.verdict === 'fix') return 'trưởng nhóm chưa duyệt kết quả';
  const scopeTask = tasksOf(mission.id).find((t) => isWriter(t) && t.status !== 'skipped' && outsideScopeFiles(t, mission).length > 0);
  if (scopeTask) return 'còn việc sửa tệp ngoài thư mục của luồng chưa được duyệt';
  const bads = mission.checks?.ok === false ? (mission.checks.results || []).filter((r) => !r.ok) : [];
  const blocking = bads.filter((r) => r.baseline?.preExistingOnly !== true);
  if (blocking.length) {
    const bad = blocking[0];
    return bad.timedOut ? 'lệnh kiểm tra của dự án chạy quá lâu nên đã dừng, chưa biết kết quả có ổn không' : 'lệnh kiểm tra của dự án đang lỗi';
  }
  return null;
}

const delivering = new Set();
const keptRef = (missionId) => `refs/workboard/${missionId}`;
/** Files of hand-overs that Workboard has committed since: they are the project's now, and are not taken out again. */
const committedFiles = (d) => [...new Set([...(d?.committed || []), ...(d?.commit ? d.all || d.files || [] : [])])];

/**
 * The hand-overs of a mission that are still open in the project folder, oldest first. Files the user has
 * committed with git, past Workboard, are not open any more, nor are those they put back as they were.
 * @returns goes: { from, to, files, open }, where `open` names the paths left of it (absent: all of them);
 *   settled: the files that are not open any more; stays: those of them that the project has kept
 */
async function openHandOvers(mission, workspace) {
  const d = mission.worktree?.delivered;
  const goes = !d || d.undone || d.commit ? [] : [...(d.past || []), { from: d.from, to: d.to, files: d.files || [] }].filter((go) => go.files.length);
  const none = { goes, settled: new Set(), stays: [] };
  // A folder without git has no commits.
  if (!goes.length || mission.worktree.repo) return none;
  const paths = await Promise.all(goes.map((go) => go.open || git.changedBetween(workspace.path, go.from, go.to)));
  let done = await git.asCommitted(workspace.path, [...new Set(paths.flat())]);
  if (!done) fail(409, 'Không đọc được trạng thái hiện tại của thư mục dự án (git đang bận, hoặc đang gộp dở). Thử lại sau.');
  if (done.length && d.head && d.head === (await git.tip(workspace.path))) {
    // Nobody has committed since. A file that is as it was handed over is then one the team itself brought back
    // to the last commit, over an edit of the user's: that one is still to be taken out.
    const other = new Set(await git.changedBetween(workspace.path, d.to, 'HEAD'));
    done = done.filter((file) => other.has(file));
  }
  if (!done.length) return none;
  const settled = new Set(done);
  const left = (list) => list.filter((file) => !settled.has(file));
  const since = new Set(await git.changedBetween(workspace.path, goes[0].from, 'HEAD'));
  return {
    goes: goes.map((go, i) => ({ ...go, files: left(go.files), open: left(paths[i]) })).filter((go) => go.open.length),
    settled,
    stays: done.filter((file) => since.has(file)),
  };
}

export async function deliverMission(missionId, { auto = false } = {}) {
  await recorded(missionId);
  return enqueue(missionId, async () => {
    notRedoing(missionId);
    const mission = needMission(missionId);
    const workspace = needWorkspace(mission.workspaceId);
    const wt = mission.worktree;
    if (!wt || !wt.direct) fail(400, 'Nhiệm vụ này không giao kết quả thẳng vào thư mục dự án.');
    if (wt.removed) fail(409, 'Nhiệm vụ này đã đóng rồi.');
    if (wt.parked) fail(409, 'Kết quả đã nằm trong thư mục dự án rồi.');
    if (liveRunsOf(missionId).length) fail(409, 'Còn lượt đang chạy. Hãy đợi hoặc dừng trước.');
    delivering.add(missionId);
    try {
      if (await git.stashStrays(wt.path, `workboard: tệp ngoài luồng của ${wt.branch}`)) {
        feed(missionId, 'note', 'Trong thư mục tích hợp có thay đổi ngoài luồng: đã cất vào git stash thay vì xoá');
      }
      // The project folder as it is right now. What changed in it while the team worked is
      // merged into the team's folder, so the user's own files are never the place of a merge.
      const current = await git.snapshot(repoOf(mission, workspace), wt.baseSha, { tree: treeOf(mission, workspace) });
      if (!current) fail(409, 'Không đọc được trạng thái hiện tại của thư mục dự án (git đang bận, hoặc đang gộp dở). Thử lại sau');
      let base = wt.baseSha;
      if (current.changed) {
        const synced = await git.mergeInto(wt.path, current.sha, 'wb: cập nhật từ thư mục dự án');
        if (!synced.ok) {
          setMission(missionId, { mergeConflict: { files: synced.conflicts, targetBranch: wt.baseBranch || null, direct: true, at: now() } });
          fail(
            409,
            `Trong lúc đội làm, bạn đã sửa đúng chỗ đội cũng sửa${synced.conflicts.length ? ` ở: ${synced.conflicts.slice(0, 6).join(', ')}` : ''}. Chưa ghi gì vào thư mục dự án. Hãy xem thay đổi của nhiệm vụ rồi nhắn đội sửa theo bản của bạn, hoặc hoàn lại phần bạn sửa ở các tệp đó rồi bấm lại`,
          );
        }
        base = current.sha;
        store.update('missions', missionId, { worktree: { ...store.get('missions', missionId).worktree, baseSha: base } }, { quiet: true });
        feed(missionId, 'note', 'Thư mục dự án đã đổi trong lúc đội làm: đã ghép các thay đổi đó với kết quả của đội');
      }
      const tip = await git.tip(wt.path);
      const files = await git.changedBetween(repoOf(mission, workspace), base, tip);
      // What the user has committed of the earlier hand-overs, read while the folder still shows it.
      const earlier = await openHandOvers(mission, workspace);
      if (files.length) {
        const applied = await git.applyDiff(repoOf(mission, workspace), base, tip, { tree: treeOf(mission, workspace) });
        if (!applied.ok) fail(409, `Thư mục dự án không còn đúng như lúc đội gộp, nên không ghi gì cả: ${clip(applied.error, 300)}`);
      }
      // The result stays reachable (under a name that is not a branch) after its branches go.
      await git.keepRef(repoOf(mission, workspace), keptRef(missionId), tip);
      const kept = await removeTaskWork(mission, workspace);
      await git.removeWorktree(repoOf(mission, workspace), wt.path, wt.branch, wt.links);
      const count = (wt.delivered?.count || 0) + 1;
      // Everything this mission has put into the folder that is not committed yet: what a commit takes.
      const open = wt.delivered && !wt.delivered.commit && !wt.delivered.undone ? wt.delivered : null;
      const all = [...new Set([...(open?.all || open?.files || []).filter((file) => !earlier.settled.has(file)), ...files])];
      // ... and hand-over by hand-over, oldest first: what taking them out again needs.
      const past = earlier.goes;
      const committed = [...new Set([...committedFiles(wt.delivered), ...earlier.stays])];
      setMission(missionId, {
        status: 'done',
        endedAt: mission.endedAt || now(),
        note: null,
        mergeConflict: null,
        worktree: { ...store.get('missions', missionId).worktree, parked: true, headSha: tip, delivered: { at: now(), from: base, to: tip, head: wt.repo ? null : await git.tip(workspace.path), files, all, past, committed, count, auto, commit: null } },
      });
      feed(
        missionId,
        'merge',
        files.length
          ? `Đã đưa ${files.length} tệp thay đổi vào thư mục dự án${wt.repo ? '. Bạn xem bằng trình soạn thảo' : ', chưa commit. Bạn xem bằng trình soạn thảo rồi tự commit và đẩy'}`
          : 'Nhiệm vụ không thay đổi tệp nào so với thư mục dự án',
      );
      if (kept.length) feed(missionId, 'note', `Còn ${kept.length} nhánh việc chưa được gộp, vẫn giữ lại: ${kept.join(', ')}`);
      await refreshWorkspace(workspace.id);
      notify('done', files.length ? 'Thay đổi đã ở trong thư mục dự án' : 'Nhiệm vụ hoàn tất', mission.title, { missionId });
      const wantsCommit = workspace.settings?.autoCommit ?? getSettings().run.autoCommit;
      if (wantsCommit && all.length && !wt.repo) await commitDelivered(missionId).catch((error) => feed(missionId, 'note', `Chưa commit được: ${clip(error.message, 300)}. Thay đổi vẫn ở trong thư mục dự án`));
      return store.get('missions', missionId);
    } finally {
      delivering.delete(missionId);
    }
  });
}

/** Commit the files of the last hand-over on the branch that is checked out, as the user. */
async function commitDelivered(missionId) {
  const mission = needMission(missionId);
  const workspace = needWorkspace(mission.workspaceId);
  const d = mission.worktree?.delivered;
  if (mission.worktree?.repo) fail(409, 'Thư mục này không dùng git nên không có gì để commit.');
  if (!parked(mission) || !d) fail(409, 'Nhiệm vụ này chưa có kết quả nào trong thư mục dự án.');
  if (d.commit) fail(409, 'Lần giao này đã được commit rồi.');
  const files = d.all?.length ? d.all : d.files || [];
  if (!files.length) fail(409, 'Nhiệm vụ này không thay đổi tệp nào.');
  const res = await git.commitPaths(workspace.path, files, clip(mission.title, 90));
  if (!res.ok) fail(409, `Git không commit được, thay đổi vẫn ở trong thư mục dự án: ${clip(res.error, 300)}`);
  const at = await git.head(workspace.path);
  setMission(missionId, { worktree: { ...mission.worktree, delivered: { ...d, commit: { sha: res.sha, branch: at?.branch || null, at: now() } } } });
  feed(missionId, 'merge', `Đã commit ${files.length} tệp lên ${at?.branch || 'nhánh đang mở'} (${String(res.sha).slice(0, 8)}). Chưa đẩy lên đâu cả`);
  await refreshWorkspace(workspace.id);
  return store.get('missions', missionId);
}

export const commitMission = (missionId) =>
  enqueue(missionId, () => {
    notRedoing(missionId);
    return commitDelivered(missionId);
  });

// A mission that was handed over gets work again (a follow-up, a retry): its folder is set up
// anew, at the same place (the agents' sessions belong to that place), from the project folder
// as it is now. Two tasks starting at once share one set-up.
const waking = new Map();

function wake(mission, workspace) {
  if (!parked(mission)) return Promise.resolve();
  const inFlight = waking.get(mission.id);
  if (inFlight) return inFlight;
  const job = (async () => {
    const wt = mission.worktree;
    const snap = await git.snapshot(repoOf(mission, workspace), wt.headSha, { tree: treeOf(mission, workspace) });
    if (!snap) throw new Error('Không đọc được trạng thái hiện tại của thư mục dự án (git đang bận, hoặc đang gộp dở).');
    const made = await git.createWorktreeAt(repoOf(mission, workspace), wt.path, wt.branch, snap.sha, sharedOf(workspace));
    if (!made.ok) throw new Error(`Không mở lại được thư mục làm việc: ${clip(made.error, 200)}`);
    await git.carryClaudeDir(workspace.path, wt.path);
    const links = await git.linkShared(workspace.path, wt.path, sharedOf(workspace), { gitDir: wt.repo || null, envMode: envModeOf(workspace) });
    store.update('missions', mission.id, { worktree: { ...store.get('missions', mission.id).worktree, parked: false, baseSha: snap.sha, links } });
    feed(mission.id, 'note', `Mở lại thư mục làm việc của nhiệm vụ, từ trạng thái hiện tại của thư mục dự án${snap.changed ? ' (gồm cả những gì bạn sửa sau lần giao trước)' : ''}`);
  })().finally(() => waking.delete(mission.id));
  waking.set(mission.id, job);
  return job;
}

/**
 * Take what the mission put into the project folder out again: every hand-over that is not committed,
 * the newest first. Refused when those files were edited since; then all of it stays as it is.
 * @returns files: what was taken out; stays: what the user has committed with git and is the project's now
 */
async function undoDelivery(mission, workspace) {
  const d = mission.worktree?.delivered;
  if (!d || d.undone || !(d.files?.length || d.past?.length)) return { files: [], stays: [] };
  if (d.commit) fail(409, `Lần giao này đã được commit (${String(d.commit.sha).slice(0, 8)}). Hãy hoàn lại bằng git nếu cần.`);
  const repo = repoOf(mission, workspace);
  const tree = treeOf(mission, workspace);
  const { goes, stays } = await openHandOvers(mission, workspace);
  const taken = [];
  for (const go of [...goes].reverse()) {
    const undone = await git.applyDiff(repo, go.from, go.to, { reverse: true, tree, only: go.open });
    if (!undone.ok) {
      // Taken out in part is worse than not at all.
      for (const back of taken.reverse()) await git.applyDiff(repo, back.from, back.to, { tree, only: back.open });
      fail(409, `Các tệp đội đã đổi đã được sửa tiếp nên không tự gỡ ra được, thư mục dự án giữ nguyên: ${clip(undone.error, 240)}. Hãy hoàn lại bằng trình soạn thảo.`);
    }
    taken.push(go);
  }
  return { files: [...new Set(goes.flatMap((go) => go.files))], stays };
}

// ====================================================================== the project's own checks
//
// The commands the user named as the project's checks ("npm test", a type check) are
// run by Workboard itself, in the mission's folder, on the merged result. They cost
// no tokens, they give a plain yes or no, and the leader's review reads their
// outcome instead of spending steps on running them.

// Long enough for the whole test suite of a grown project, on a machine that the team keeps busy meanwhile.
export const CHECK_MINUTES = 15;
const CHECK_TIMEOUT = CHECK_MINUTES * 60_000;
const QUICK_CHECK_TIMEOUT = 2 * 60_000;

/** missionId -> the check command that is running for it now, and whether its answer still matters. */
const verifying = new Map();
/** C1: `${workspaceId}:${startSha}:${command}` -> baseline check result at startSha. */
const baselineCache = new Map();

function runCommand(command, cwd, timeoutMs, onStart) {
  return new Promise((resolve) => {
    const started = Date.now();
    const buf = createLogBuffer(8000);
    let timedOut = false;
    let child;
    try {
      // The output is read by people on the board and by the leader: plain text, no colour codes.
      child = spawn(command, { cwd, shell: true, windowsHide: true, env: cleanEnv({ NO_COLOR: '1', FORCE_COLOR: '0' }), stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: -1, output: error.message, ms: 0, timedOut: false });
      return;
    }
    onStart?.(child);
    const keep = (chunk) => {
      buf.push(chunk.toString('utf8'));
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, output: `${buf.toString()}\n${error.message}`.trim(), ms: Date.now() - started, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, output: buf.toString().trim(), ms: Date.now() - started, timedOut });
    });
  });
}

/** C1: Run a failing check command once at the mission's startSha in a temporary worktree to separate pre-existing errors. */
async function runBaselineCheck(mission, workspace, startSha, command) {
  const key = `${workspace.id}:${startSha}:${command}`;
  if (baselineCache.has(key)) return baselineCache.get(key);
  const repo = repoOf(mission, workspace);
  const tmpId = uid('b');
  const tmpDir = path.join(paths.worktrees, `_base-${tmpId}`);
  const tmpBranch = `wb-base/${tmpId}`;
  const made = await git.createWorktreeAt(repo, tmpDir, tmpBranch, startSha, sharedOf(workspace));
  if (!made.ok) return null;
  let links = [];
  try {
    links = await git.linkShared(workspace.path, tmpDir, sharedOf(workspace), { gitDir: mission.worktree?.repo || null, envMode: envModeOf(workspace) });
    const r = await runCommand(command, tmpDir, CHECK_TIMEOUT);
    const res = { ok: r.code === 0 && !r.timedOut, code: r.code, timedOut: r.timedOut, output: r.output };
    baselineCache.set(key, res);
    return res;
  } finally {
    await git.removeWorktree(repo, tmpDir, tmpBranch, links);
  }
}

function wantsVerify(mission, workspace, tasks) {
  if (!checksOf(workspace).length || workspace.settings?.autoCheck === false) return false;
  if (!tasks.some((t) => t.status === 'done' && isWriter(t))) return false;
  return mission.checks?.sig !== missionSig(tasks);
}

/**
 * Run the workspace's check commands on a mission's result. One at a time on the whole machine: they are the heavy part.
 * @returns the mission, or null when it is gone or was done again meanwhile, and the answer no longer counts
 */
export function verifyMission(missionId, { auto = false } = {}) {
  notRedoing(missionId);
  const first = needMission(missionId);
  const go = first.redone || 0;
  const commands = checksOf(needWorkspace(first.workspaceId));
  if (!commands.length) fail(400, 'Dự án này chưa đặt lệnh kiểm tra. Thêm ở tab Cài đặt dự án.');
  if (first.worktree?.removed) fail(409, 'Nhiệm vụ đã đóng.');
  return enqueue('checks', async () => {
    const mission = store.get('missions', missionId);
    const workspace = mission && store.get('workspaces', mission.workspaceId);
    if (!mission || !workspace || mission.worktree?.removed) return mission;
    if (overtaken(missionId, go)) return null;
    const cwd = cwdFor(null, mission, workspace);
    const sig = missionSig(tasksOf(missionId));
    const back = mission.status;
    // While they run automatically at the end, the mission shows it; a run the user asked for leaves the status alone.
    if (auto) setMission(missionId, { status: 'verifying' });
    store.update('missions', missionId, { checks: { ...(mission.checks || {}), running: true } });
    const results = [];
    const current = { child: null, dropped: false };
    verifying.set(missionId, current);
    for (const command of commands) {
      const r = await runCommand(command, cwd, CHECK_TIMEOUT, (child) => (current.child = child));
      if (current.dropped) break;
      const entry = { command, ok: r.code === 0 && !r.timedOut, code: r.code, ms: r.ms, timedOut: r.timedOut, output: r.output };
      if (!entry.ok && !entry.timedOut && isolated(mission)) {
        const startSha = mission.worktree?.startSha || mission.worktree?.baseSha;
        if (startSha) {
          const baseRes = await runBaselineCheck(mission, workspace, startSha, command);
          if (baseRes) entry.baseline = compareBaselineCheck(baseRes, entry);
        }
      }
      results.push(entry);
      // After a failure the later commands would only repeat the news.
      if (!entry.ok) break;
    }
    verifying.delete(missionId);
    const ok = results.every((r) => r.ok);
    const bad = results.find((r) => !r.ok);
    const preExistingOnly = !ok && results.filter((r) => !r.ok).every((r) => r.baseline?.preExistingOnly === true);
    const at = store.get('missions', missionId);
    if (!at) return null;
    if (current.dropped || overtaken(missionId, go)) {
      if (at.checks?.running) store.update('missions', missionId, { checks: { ...at.checks, running: false } });
      return null;
    }
    store.update('missions', missionId, { checks: { running: false, at: Date.now(), ok, auto, sig, results } });
    if (auto && store.get('missions', missionId).status === 'verifying') setMission(missionId, { status: back === 'verifying' ? 'running' : back });
    feed(
      missionId,
      ok ? 'verify-ok' : 'verify-bad',
      ok
        ? `Lệnh kiểm tra của dự án chạy qua (${results.map((r) => r.command).join(', ')})`
        : preExistingOnly
          ? `Lệnh kiểm tra lỗi (${bad.command}), nhưng chỉ gồm lỗi đã có sẵn ở mã gốc nên không chặn bàn giao`
          : `Lệnh kiểm tra lỗi: ${bad.command}${bad.timedOut ? ` (quá ${CHECK_MINUTES} phút, đã dừng)` : ` (mã ${bad.code})`}`,
    );
    if (!ok && !preExistingOnly) notify('failed', bad.timedOut ? `Lệnh kiểm tra chạy quá ${CHECK_MINUTES} phút nên đã dừng` : 'Lệnh kiểm tra của dự án lỗi', `${mission.title}: ${bad.command}`, { missionId });
    bump(missionId);
    return store.get('missions', missionId);
  });
}

// ====================================================================== the leader checks the work

const reviewScope = (mission) => (REVIEW_SCOPES.includes(mission.review) ? mission.review : 'off');
const checksTasks = (mission) => ['task', 'both'].includes(reviewScope(mission));
const checksMission = (mission) => ['mission', 'both'].includes(reviewScope(mission));

/** Identifies one state of a mission's work, so the same result is never checked twice. */
const missionSig = (tasks) => tasks.map((t) => `${t.id}:${t.status}:${t.lastRunId || ''}:${t.merged ? 1 : 0}`).join('|');

/** A verdict as the dispatcher uses it, whatever shape the model gave it. */
function readVerdict(proc) {
  const raw = proc.stats.structured || verdictFromText(proc.stats.resultText);
  if (!raw || typeof raw !== 'object') return null;
  const word = String(raw.verdict || '').trim().toLowerCase();
  if (word !== 'pass' && word !== 'fix') return null;
  const summary = clip(String(raw.summary || '').trim(), 1200);
  const fix = clip(String(raw.fix || '').trim(), 3000);
  const fixes = Array.isArray(raw.fixes) ? raw.fixes.filter((f) => f && typeof f === 'object') : [];
  if (word === 'fix' && !fix && !summary && !fixes.length) return null;
  return { verdict: word, summary, fix, fixes };
}

const leaderFault = (out) => ['limit', 'auth', 'balance', 'overload'].includes(out.failKind);

/** The leader's route for a check: the session that checked before when it can be reached, else the leader seat. */
function checkRoute(mission, workspace, prior, cwd, avoid) {
  const again = !avoidedOf(avoid).length && prior?.status === 'done' && samePath(prior.cwd, cwd) && reachable(prior);
  if (again) {
    return { provider: prior.provider, model: prior.model, effort: prior.effort || undefined, reasons: ['Trưởng nhóm soát lại trong phiên đã soát lần trước'], resume: prior.sessionId, account: prior.account };
  }
  return seeing(decideRoute({ ...routeArgs(workspace), assign: mission.leaderAssign, availability: availabilityNow(avoid), isLeader: true }), mission, { pinned: Boolean(parseAssign(mission.leaderAssign)) });
}

/** A worker reports its task done. Run quickChecks first (C2), then let the leader read it when policy/risk asks (C5). */
async function afterWork(taskId, { quiet = false } = {}) {
  let task = store.get('tasks', taskId);
  const mission = task && store.get('missions', task.missionId);
  const workspace = task && store.get('workspaces', task.workspaceId);
  if (!task || !mission || !workspace) return;

  // C2: Fast local checks right after a writer finishes, before spending a leader review run.
  const qCmds = quickChecksOf(workspace);
  if (isWriter(task) && qCmds.length && workspace.settings?.autoQuickCheck !== false && !quiet && !redoing.has(mission.id)) {
    const cwd = cwdFor(task, mission, workspace);
    const results = [];
    for (const command of qCmds) {
      const r = await runCommand(command, cwd, QUICK_CHECK_TIMEOUT);
      results.push({ command, ok: r.code === 0 && !r.timedOut, code: r.code, ms: r.ms, timedOut: r.timedOut, output: r.output });
      if (!results.at(-1).ok) break;
    }
    task = store.get('tasks', taskId);
    if (!task || overtaken(mission.id, mission.redone || 0)) return;
    const ok = results.every((r) => r.ok);
    const curSha = isolated(mission) && task.work && !task.work.removed ? await git.tip(task.work.path) : null;
    const prevQuick = task.quickChecks;
    store.update('tasks', taskId, { quickChecks: { at: Date.now(), ok, sha: curSha, results } });
    if (!ok) {
      const bad = results.find((r) => !r.ok);
      const prevBad = prevQuick && !prevQuick.ok ? prevQuick.results?.find((r) => !r.ok) : null;
      const sameSha = Boolean(curSha && prevQuick?.sha && curSha === prevQuick.sha);
      const repeated = Boolean(prevBad && isRepeatedFailure(prevBad.output || '', bad.output || '', { sameSha }));
      const sentBack = task.reviewRounds || 0;
      const max = getSettings().run.reviewRounds;
      if (repeated || sentBack >= max) {
        const reason = repeated ? 'Kiểm tra nhanh lặp lại cùng lỗi' : `Kiểm tra nhanh vẫn lỗi sau ${max} lần trả lại`;
        setTask(taskId, {
          status: 'blocked',
          phase: null,
          needs: { type: 'rejected', text: `${reason} (${bad.command}, mã ${bad.code}):\n${clipCheckOutput(bad.output || '', 1200)}` },
        });
        feed(mission.id, 'check-fix', `«${task.title}»: ${reason} (${bad.command}), dừng vòng lặp chờ bạn quyết định`, { taskId });
        notify('blocked', 'Kiểm tra nhanh không qua', `${task.title}: ${bad.command}`, { missionId: mission.id, taskId });
        return;
      }
      const round = sentBack + 1;
      const clipped = clipCheckOutput(bad.output || '', 2400);
      const message = `Quick check failed after your changes (round ${round} of ${max}).\n\nCommand: ${bad.command}\nExit code: ${bad.code}${bad.timedOut ? ' (timed out)' : ''}\n\nOutput:\n${clipped}\n\nFix this failure, verify it passes, and report as before, ending with the STATUS line.`;
      sendBack(taskId, {
        message,
        from: 'task',
        round,
        max,
        note: `Kiểm tra nhanh lỗi (${bad.command}), trả lại sửa lần ${round}/${max}`,
        feedType: 'check-fix',
        feedText: `Kiểm tra nhanh «${task.title}» lỗi (${bad.command}), trả thẳng cho agent sửa (lần ${round}/${max})`,
      });
      return;
    }
    feed(mission.id, 'verify-ok', `Kiểm tra nhanh «${task.title}» qua (${results.map((r) => r.command).join(', ')})`, { taskId });
  }

  task = store.get('tasks', taskId);
  if (!task) return;
  const reviewDecision = isWriter(task) ? effectiveTaskReview(mission, task, workspace) : { check: false, escalated: false, matchedPaths: [] };
  if (!reviewDecision.check) await acceptTask(taskId, { quiet });
  // Finished in the very moment the mission is put back: the check is owed, and nothing may start now.
  else if (redoing.has(mission.id)) setTask(taskId, { status: 'todo', phase: 'checking', pendingCheck: true });
  else if (quiet) holdCheck(taskId, 'Workboard vừa khởi động lại, lượt soát bắt đầu khi nhiệm vụ chạy tiếp');
  else {
    if (reviewDecision.escalated) {
      feed(mission.id, 'note', `«${task.title}» chạm đường dẫn rủi ro cao (${reviewDecision.matchedPaths.slice(0, 4).join(', ')}): tự động nâng mức soát lên từng việc`, { taskId });
    }
    await startCheck(taskId);
  }
}

/** The work stands: hand it to the user when they approve each task (or touched outside thread.scope), else merge it. */
async function acceptTask(taskId, { quiet = false } = {}) {
  const task = store.get('tasks', taskId);
  const mission = task && store.get('missions', task.missionId);
  if (!task || !mission) return;
  // Something the user or the lead said while this work was being checked: it goes back
  // for that now, before the work is merged, in the session that did it.
  if (task.queuedFix) {
    const text = task.queuedFix;
    store.update('tasks', taskId, { queuedFix: null });
    askTask(store.get('tasks', taskId), text);
    return;
  }
  const outside = isWriter(task) ? outsideScopeFiles(task, mission) : [];
  if (outside.length) {
    const thread = store.get('threads', mission.threadId);
    setTask(taskId, {
      status: 'review',
      phase: null,
      lastFix: null,
      needs: {
        type: 'scope',
        files: outside,
        text: `Việc này sửa ${outside.length} tệp ngoài thư mục của luồng (${(thread?.scope || []).join(', ')}): ${outside.slice(0, 6).join(', ')}. Chưa tự gộp: hãy xem thay đổi rồi bấm Duyệt nếu muốn gộp.`,
      },
    });
    feed(mission.id, 'note', `«${task.title}» sửa tệp ngoài thư mục của luồng (${outside.slice(0, 6).join(', ')}): tạm dừng gộp, chờ bạn duyệt`, { taskId });
    notify('review', 'Việc sửa tệp ngoài thư mục của luồng', `${task.title}: ${outside.slice(0, 4).join(', ')}`, { missionId: mission.id, taskId });
    return;
  }
  if (mission.approval === 'each' && isWriter(task)) {
    setTask(taskId, { status: 'review', phase: null, lastFix: null });
    notify('review', 'Việc chờ bạn duyệt', task.title, { missionId: mission.id, taskId });
    return;
  }
  const ownBranch = isolated(mission) && isWriter(task) && task.work && !task.work.removed && fs.existsSync(task.work.path);
  if (ownBranch) {
    // Stays "running" for the moment it takes to merge, so nothing depending on it starts early.
    store.update('tasks', taskId, { phase: null, lastFix: null });
    await integrate(taskId, { quiet });
  } else {
    setTask(taskId, { status: 'done', phase: null, lastFix: null });
  }
}

/** The leader could not check: the work is taken as it is, and the board says so. */
async function unchecked(taskId, why, runId = null) {
  const task = store.get('tasks', taskId);
  if (!task) return;
  const entry = { verdict: 'unchecked', summary: why, round: (task.reviewRounds || 0) + 1, at: Date.now(), runId };
  store.update('tasks', taskId, { verdict: entry, reviews: [...(task.reviews || []), entry].slice(-8) });
  feed(task.missionId, 'note', `«${task.title}»: ${why}. Nhận kết quả mà chưa qua trưởng nhóm soát`, { taskId });
  await acceptTask(taskId);
}

/**
 * The leader cannot look at finished work now, but will be able to: the task goes back to the
 * queue with only its check owed (see schedule), rather than being merged unread.
 */
function holdCheck(taskId, why, stalls = 0) {
  const task = store.get('tasks', taskId);
  if (!task) return;
  if (task.queuedFix) {
    // The user has asked for more meanwhile: that comes first, and is what gets checked.
    const text = task.queuedFix;
    store.update('tasks', taskId, { queuedFix: null });
    askTask(store.get('tasks', taskId), text);
    return;
  }
  setTask(taskId, { status: 'todo', phase: 'checking', pendingCheck: true, checkStalls: stalls });
  feed(task.missionId, 'task-wait', `«${task.title}» xong, chờ trưởng nhóm soát: ${clip(why, 200)}`, { taskId });
  tick();
}

async function startCheck(taskId, { avoid = null } = {}) {
  const task = store.get('tasks', taskId);
  const mission = task && store.get('missions', task.missionId);
  const workspace = task && store.get('workspaces', task.workspaceId);
  if (!task || !mission || !workspace) return;
  const cap = missionCapFor(mission);
  if (cap > 0) {
    const used = missionTokensFor(mission.id);
    if (used >= cap) {
      setTask(taskId, { status: 'todo', phase: 'checking', pendingCheck: true });
      pauseForBudget(mission, cap, used);
      return;
    }
  }
  const cwd = cwdFor(task, mission, workspace);
  const prior = task.checkRunId ? store.get('runs', task.checkRunId) : null;
  const go = mission.redone || 0;
  const route = await settled(() => checkRoute(mission, workspace, prior, cwd, avoid));
  if (gone(mission.id) || !store.get('tasks', taskId) || overtaken(mission.id, go)) return;
  if (opensLater(route)) return holdCheck(taskId, route.wait.reason, task.checkStalls);
  if (route.wait) {
    await unchecked(taskId, `Trưởng nhóm chưa soát được (${route.wait.reason})`);
    return;
  }
  let diff = null;
  try {
    diff = await taskDiff(taskId);
  } catch {}
  const round = (task.reviewRounds || 0) + 1;
  const run = store.insert('runs', {
    id: uid('r'),
    kind: 'check',
    taskId,
    missionId: mission.id,
    workspaceId: workspace.id,
    provider: route.provider,
    model: route.model,
    effort: route.effort || null,
    status: 'starting',
    startedAt: now(),
    cwd,
    writes: false,
    reasons: route.reasons,
    round,
    resumed: Boolean(route.resume),
  });
  setTask(taskId, { status: 'running', phase: 'checking', checkRunId: run.id, runIds: [...(task.runIds || []), run.id], wait: null, waitOn: null, pendingCheck: null });
  feed(mission.id, 'check', `Trưởng nhóm ${whoIs(route)} soát «${task.title}»${round > 1 ? ` lần ${round}` : ''}`, { taskId, runId: run.id });
  const current = store.get('tasks', taskId);
  launch(
    run,
    {
      provider: route.provider,
      model: route.model,
      effort: route.effort,
      cwd,
      prompt: route.resume ? recheckPrompt({ task: current, diff, round }) : checkPrompt({ mission, task: current, diff, round }),
      schema: CHECK_SCHEMA,
      tools: CHECK_TOOLS,
      resume: route.resume,
      account: route.account,
      readOnly: true,
      decide: (item) => decideTool({ taskId, workspaceId: workspace.id, cwd, readOnly: true }, item),
    },
    (out, proc) => onCheckExit(taskId, run.id, out, proc, { avoid }),
  );
}

async function onCheckExit(taskId, runId, out, proc, { avoid }) {
  const task = store.get('tasks', taskId);
  const run = store.get('runs', runId);
  const mission = task && store.get('missions', task.missionId);
  if (!task || !run || !mission) return;
  // The user may have skipped or restarted the task while the leader was reading.
  if (task.status !== 'running' || task.phase !== 'checking' || task.checkRunId !== runId) return;
  const settings = getSettings();

  if (out.status === 'stopped') {
    if (task.dropped) {
      setTask(taskId, { status: 'skipped', phase: null, needs: null, queuedFix: null, note: task.dropped, dropped: null });
      feed(mission.id, 'skip', `Bỏ «${task.title}»: không còn cần`, { taskId });
      return;
    }
    if (redoing.has(mission.id)) {
      setTask(taskId, { status: 'todo', phase: 'checking', pendingCheck: true });
      return;
    }
    setTask(taskId, {
      status: 'blocked',
      phase: null,
      needs: { type: 'stopped', text: 'Bạn đã dừng lượt soát của trưởng nhóm. Bấm Duyệt để nhận kết quả này, hoặc nhắn agent để sửa tiếp.' },
    });
    return;
  }
  if (out.status !== 'done') {
    if (staysOnProvider(run, out.failKind)) return startCheck(taskId);
    const alt = takeover(run.provider, avoid, store.get('workspaces', task.workspaceId));
    if (leaderFault(out) && settings.routing.failover && avoidedOf(avoid).length < 2 && !parseAssign(mission.leaderAssign) && alt) {
      feed(mission.id, 'reroute', `Trưởng nhóm ${LABEL[run.provider]} lỗi khi soát «${task.title}», thử ${LABEL[alt]}`, { taskId, runId });
      await startCheck(taskId, { avoid: [...avoidedOf(avoid), run.provider] });
      return;
    }
    const stalls = (task.checkStalls || 0) + 1;
    if (mustWait(run.provider, out.failKind) && stalls < MAX_STALLS) return holdCheck(taskId, out.error || `${LABEL[run.provider]} hết hạn mức`, stalls);
    await unchecked(taskId, `Trưởng nhóm không soát được (${clip(out.error || out.failKind || 'lỗi không rõ', 200)})`, runId);
    return;
  }
  const verdict = readVerdict(proc);
  if (!verdict) {
    await unchecked(taskId, 'Trưởng nhóm không trả về kết luận đúng định dạng', runId);
    return;
  }

  const sentBack = task.reviewRounds || 0;
  const max = settings.run.reviewRounds;
  const entry = { verdict: verdict.verdict, summary: verdict.summary, fix: verdict.fix, round: sentBack + 1, by: `${whoIs(run)}`, at: Date.now(), runId };
  const reviews = [...(task.reviews || []), entry].slice(-8);
  if (task.checkStalls) store.update('tasks', taskId, { checkStalls: 0 }, { quiet: true });
  if (verdict.verdict === 'pass') {
    store.update('tasks', taskId, { verdict: entry, reviews });
    feed(mission.id, 'check-pass', `Trưởng nhóm duyệt «${task.title}»${verdict.summary ? `: ${clip(verdict.summary, 200)}` : ''}`, { taskId, runId });
    await acceptTask(taskId);
    return;
  }
  const what = verdict.fix || verdict.summary;
  const curSha = isolated(mission) && task.work && !task.work.removed ? await git.tip(task.work.path) : null;
  const prevFix = (task.reviews || []).filter((r) => r.verdict === 'fix').at(-1);
  const prevText = prevFix ? `${prevFix.summary || ''}\n${prevFix.fix || ''}` : '';
  const curText = `${verdict.summary || ''}\n${verdict.fix || ''}`;
  const sameSha = Boolean(curSha && task.lastCheckSha && curSha === task.lastCheckSha);
  const repeated = sentBack >= 2 && isRepeatedFailure(prevText, curText, { sameSha });
  if (sentBack >= max || repeated) {
    const whyStop =
      sentBack >= max
        ? `Trưởng nhóm vẫn chưa duyệt sau ${max} lần trả lại`
        : sameSha
          ? 'Mã không thay đổi so với vòng soát trước'
          : 'Trưởng nhóm lặp lại cùng lỗi như vòng soát trước';
    setTask(taskId, {
      status: 'blocked',
      phase: null,
      verdict: entry,
      reviews,
      lastCheckSha: curSha,
      needs: { type: 'rejected', text: `${whyStop}: ${what}` },
    });
    feed(mission.id, 'check-fix', `Trưởng nhóm chưa duyệt «${task.title}» (${whyStop}), chờ bạn quyết định`, { taskId, runId });
    notify('blocked', 'Trưởng nhóm chưa duyệt một việc', `${task.title}: ${clip(what, 140)}`, { missionId: mission.id, taskId });
    return;
  }
  store.update('tasks', taskId, { verdict: entry, reviews, lastCheckSha: curSha });
  sendBackVerdict(taskId, { summary: verdict.summary, fix: what }, { from: 'task', round: sentBack + 1, max });
}

/**
 * Return work to the task's own agent with what must change. The scheduler starts
 * it like any other work, in the session that did the task when that can be reached,
 * so the agent fixes what it wrote instead of reading everything again.
 */
function sendBack(taskId, { message, from, round = null, max = null, note, feedType = 'check-fix', feedText }) {
  const task = store.get('tasks', taskId);
  if (!task) return;
  const fix = { message, round, max, from };
  setTask(taskId, {
    status: 'todo',
    phase: 'fixing',
    // A request from the user starts the count again: it is new work, not the leader insisting.
    reviewRounds: from === 'task' ? round : from === 'user' ? 0 : task.reviewRounds || 0,
    fix,
    lastFix: fix,
    needs: null,
    error: null,
    wait: null,
    waitOn: null,
    pendingCheck: null,
    resolving: null,
    note,
  });
  feed(task.missionId, feedType, feedText, { taskId });
  tick();
}

/** The leader's verdict, as work sent back to a task. */
function sendBackVerdict(taskId, verdict, { from, round, max }) {
  const task = store.get('tasks', taskId);
  if (!task) return;
  sendBack(taskId, {
    message: fixMessage({ verdict, round, max }),
    from,
    round,
    max,
    note: `Trưởng nhóm trả lại để sửa (lần ${round}/${max})`,
    feedText: `Trưởng nhóm trả lại «${task.title}» (lần ${round}/${max}): ${clip(verdict.fix || verdict.summary, 220)}`,
  });
}

function wantsFinal(mission, tasks, workspace = null) {
  const ws = workspace || store.get('workspaces', mission.workspaceId);
  if (!effectiveMissionReview(mission, tasks, ws)) return false;
  const done = tasks.filter((t) => t.status === 'done');
  // A mission that changed nothing leaves reports to read, not a result to check against the goal.
  if (!done.some(isWriter)) return false;
  if (mission.finalSig && mission.finalSig === missionSig(tasks)) return false;
  // With both checks on, one task the leader already passed needs no second look.
  if (reviewScope(mission) === 'both' && done.length === 1 && done[0].verdict?.verdict === 'pass') return false;
  return true;
}

/** Which task each requested fix belongs to; a fix nobody's task covers becomes a new task. */
function sortFixes(verdict, tasks, takes = (task) => task.status === 'done') {
  const byKey = new Map();
  for (const t of tasks) {
    byKey.set(t.key, t);
    byKey.set(t.id, t);
  }
  const grouped = new Map();
  const loose = [];
  for (const item of verdict.fixes || []) {
    const text = clip(String(item?.fix || '').trim(), 3000);
    if (!text) continue;
    const name = String(item.task || '').trim();
    const target = name ? byKey.get(name) || byKey.get(slugify(name, 40)) : null;
    if (target && isWriter(target) && takes(target)) grouped.set(target.id, [...(grouped.get(target.id) || []), text]);
    else loose.push(text);
  }
  if (!grouped.size && !loose.length && verdict.fix) loose.push(verdict.fix);
  return [
    ...[...grouped].map(([taskId, texts]) => ({ taskId, text: texts.length > 1 ? texts.map((t) => `- ${t}`).join('\n') : texts[0] })),
    ...loose.slice(0, 4).map((text) => ({ taskId: null, text })),
  ];
}

/**
 * The leader reads the whole change against the goal the user gave.
 * @param o.stalls  how often in a row a limit has already cut this check off
 * @returns 'pass' | 'unresolved' | 'skipped' (hand the mission over), 'reopened' (work went back),
 *   'waiting' (the leader can look once a limit opens: the scheduler comes back here), 'gone'
 */
async function finalReview(missionId, { avoid = null, stalls = store.get('missions', missionId)?.finalWait?.stalls || 0 } = {}) {
  const mission = store.get('missions', missionId);
  const workspace = mission && store.get('workspaces', mission.workspaceId);
  if (!mission || !workspace) return 'gone';
  const cap = missionCapFor(mission);
  if (cap > 0) {
    const used = missionTokensFor(missionId);
    if (used >= cap) {
      pauseForBudget(mission, cap, used);
      return 'waiting';
    }
  }
  const settings = getSettings();
  const max = settings.run.reviewRounds;
  const go = mission.redone || 0;
  const tasks = tasksOf(missionId);
  await wake(mission, workspace);
  if (overtaken(missionId, go)) return 'gone';
  const cwd = cwdFor(null, mission, workspace);
  const prior = mission.finalRunId ? store.get('runs', mission.finalRunId) : null;
  const sig = missionSig(tasks);
  const skip = (why) => {
    setMission(missionId, { verdict: { verdict: 'unchecked', summary: why, at: Date.now() }, finalSig: sig, finalWait: null });
    feed(missionId, 'note', `${why}. Giao kết quả mà chưa qua trưởng nhóm soát`);
    return 'skipped';
  };
  const hold = (on, why, stalls = 0) => {
    const before = mission.finalWait;
    if (before && before.provider === on.provider && before.until === on.until && before.stalls === stalls) return 'waiting';
    if (!before) feed(missionId, 'task-wait', `Các việc đã xong, chờ trưởng nhóm soát cả nhiệm vụ: ${clip(why, 200)}`);
    setMission(missionId, { status: 'running', finalWait: { ...on, stalls }, note: `Chờ trưởng nhóm soát cả nhiệm vụ: ${why}.` });
    bump(missionId);
    tick();
    return 'waiting';
  };
  const before = mission.status;
  const route = await settled(() => checkRoute(mission, workspace, prior, cwd, avoid));
  if (overtaken(missionId, go)) return 'gone';
  // Paused or closed by the user while Claude moved to another account.
  if (store.get('missions', missionId)?.status !== before) return 'waiting';
  if (missionSig(tasksOf(missionId)) !== sig) {
    // Given more work meanwhile: that comes first, and is checked with the rest.
    setMission(missionId, { status: 'running' });
    tick();
    return 'waiting';
  }
  if (opensLater(route)) return hold(waitOn(route), route.wait.reason, stalls);
  if (route.wait) return skip(`Trưởng nhóm chưa soát được cả nhiệm vụ (${route.wait.reason})`);

  const round = (mission.finalRounds || 0) + 1;
  let diff = null;
  try {
    // A second look needs only what changed since the first: the session still holds the rest.
    diff = route.resume && mission.finalSha && isolated(mission) ? await git.diffRange(mission.worktree.path, mission.finalSha, 'HEAD') : await missionDiff(missionId);
  } catch {}
  if (overtaken(missionId, go)) return 'gone';
  const run = store.insert('runs', {
    id: uid('r'),
    kind: 'final',
    taskId: null,
    missionId,
    workspaceId: workspace.id,
    provider: route.provider,
    model: route.model,
    effort: route.effort || null,
    status: 'starting',
    startedAt: now(),
    cwd,
    writes: false,
    reasons: route.reasons,
    round,
    resumed: Boolean(route.resume),
  });
  setMission(missionId, { status: 'checking', finalRunId: run.id, note: null, finalWait: null });
  // Only checks that were run on exactly this result are worth telling the leader about.
  const told = { ...mission, checks: mission.checks?.sig === sig && !mission.checks.running ? mission.checks : null };
  feed(missionId, 'check', `Trưởng nhóm ${whoIs(route)} soát cả nhiệm vụ so với mục tiêu${round > 1 ? ` lần ${round}` : ''}`, { runId: run.id });
  const { out, proc } = await new Promise((resolve) => {
    launch(
      run,
      {
        provider: route.provider,
        model: route.model,
        effort: route.effort,
        cwd,
        prompt: route.resume ? finalRecheckPrompt({ mission: told, tasks, diff, round }) : finalPrompt({ mission: told, tasks, diff, round }),
        schema: FINAL_SCHEMA,
        tools: CHECK_TOOLS,
        resume: route.resume,
        account: route.account,
        readOnly: true,
        decide: (item) => decideTool({ taskId: null, workspaceId: workspace.id, cwd, readOnly: true }, item),
      },
      (result, process) => resolve({ out: result, proc: process }),
    );
  });

  const fresh = store.get('missions', missionId);
  if (!fresh || overtaken(missionId, go)) return 'gone';
  if (out.status === 'stopped') return skip('Bạn đã dừng lượt soát cuối của trưởng nhóm');
  if (out.status !== 'done') {
    if (staysOnProvider(run, out.failKind)) return finalReview(missionId, { stalls });
    const alt = takeover(route.provider, avoid, workspace);
    if (leaderFault(out) && settings.routing.failover && avoidedOf(avoid).length < 2 && !parseAssign(fresh.leaderAssign) && alt) {
      feed(missionId, 'reroute', `Trưởng nhóm ${LABEL[route.provider]} lỗi khi soát cả nhiệm vụ, thử ${LABEL[alt]}`, { runId: run.id });
      return finalReview(missionId, { avoid: [...avoidedOf(avoid), route.provider] });
    }
    if (mustWait(route.provider, out.failKind) && stalls + 1 < MAX_STALLS) {
      const why = clip(out.error || `${LABEL[route.provider]} hết hạn mức`, 200).replace(/\.$/, '');
      return hold(waitOn({ ...route, wait: { reason: why } }), why, stalls + 1);
    }
    return skip(`Trưởng nhóm không soát được cả nhiệm vụ (${clip(out.error || out.failKind || 'lỗi không rõ', 200)})`);
  }
  const verdict = readVerdict(proc);
  if (!verdict) return skip('Trưởng nhóm không trả về kết luận đúng định dạng');

  const sha = isolated(fresh) ? await git.tip(fresh.worktree.path) : null;
  if (overtaken(missionId, go)) return 'gone';
  const fixes = verdict.verdict === 'fix' ? sortFixes(verdict, tasks) : [];
  const entry = {
    verdict: verdict.verdict,
    summary: verdict.summary,
    fixes: fixes.map((f) => ({ taskId: f.taskId, text: f.text })),
    round,
    by: `${whoIs(route)}`,
    at: Date.now(),
    runId: run.id,
  };
  if (verdict.verdict === 'pass') {
    setMission(missionId, { verdict: entry, finalSig: sig, finalSha: sha, report: fresh.report || verdict.summary });
    feed(missionId, 'check-pass', `Trưởng nhóm duyệt cả nhiệm vụ${verdict.summary ? `: ${clip(verdict.summary, 240)}` : ''}`, { runId: run.id });
    return 'pass';
  }
  const sentBack = fresh.finalRounds || 0;
  const sameSha = Boolean(sha && fresh.finalSha && sha === fresh.finalSha);
  const prevText = fresh.verdict?.verdict === 'fix' ? `${fresh.verdict.summary || ''}\n${(fresh.verdict.fixes || []).map((f) => f.text).join('\n')}` : '';
  const curText = `${verdict.summary || ''}\n${fixes.map((f) => f.text).join('\n')}`;
  const repeated = sentBack >= 2 && isRepeatedFailure(prevText, curText, { sameSha });
  if (sentBack >= max || !fixes.length || repeated) {
    const whyStop =
      sentBack >= max
        ? `sau ${max} lần trả lại`
        : repeated
          ? sameSha
            ? 'mã không đổi so với vòng soát trước'
            : 'lặp lại cùng lỗi như vòng soát trước'
          : '';
    setMission(missionId, { verdict: entry, finalSig: sig, finalSha: sha });
    feed(missionId, 'check-fix', `Trưởng nhóm chưa duyệt cả nhiệm vụ${whyStop ? ` ${whyStop}` : ''}: ${clip(verdict.summary, 240)}`, { runId: run.id });
    notify('attention', 'Trưởng nhóm chưa duyệt kết quả', `${fresh.title}: ${clip(verdict.summary, 140)}`, { missionId });
    return 'unresolved';
  }
  setMission(missionId, { verdict: entry, finalRounds: sentBack + 1, finalSha: sha, status: 'running' });
  feed(missionId, 'check-fix', `Trưởng nhóm trả lại ${fixes.length} điểm cần sửa (lần ${sentBack + 1}/${max})${verdict.summary ? `: ${clip(verdict.summary, 200)}` : ''}`, { runId: run.id });
  for (const fix of fixes) {
    if (fix.taskId) sendBackVerdict(fix.taskId, { summary: verdict.summary, fix: fix.text }, { from: 'final', round: sentBack + 1, max });
    else addTask(missionId, { title: clip(fix.text.split(/\r?\n/)[0].replace(/^[-\s]+/, ''), 70), brief: fix.text, role: 'build', tier: 'medium' });
  }
  tick();
  return 'reopened';
}

/** Change who leads a mission or what the leader checks, from the board. */
export function setMissionOptions(missionId, patch = {}) {
  const mission = needMission(missionId);
  const next = {};
  if (typeof patch.title === 'string' && patch.title.trim()) next.title = clip(patch.title.trim(), 90);
  if (['auto', 'each'].includes(patch.approval)) next.approval = patch.approval;
  if (patch.leaderAssign === 'auto' || parseAssign(patch.leaderAssign)) next.leaderAssign = patch.leaderAssign;
  if (REVIEW_SCOPES.includes(patch.review)) {
    next.review = patch.review;
    // Asking for a check on a result that was handed over unchecked lets it be checked now.
    if (patch.review !== mission.review) next.finalSig = null;
  }
  if (patch.threadId && patch.threadId !== mission.threadId) {
    const thread = needThread(patch.threadId);
    if (thread.workspaceId !== mission.workspaceId) fail(400, 'Luồng việc này thuộc dự án khác.');
    next.threadId = thread.id;
  }
  if (patch.maxTokens !== undefined) {
    next.maxTokens = parseMaxTokens(patch.maxTokens);
  }
  if (typeof patch.contracts === 'string') {
    next.contracts = clip(patch.contracts.trim(), 4000);
  }
  const saved = store.update('missions', mission.id, next);
  // Work that waits for its leader may go on with another one, or without the check.
  tick();
  return saved;
}

// ====================================================================== the user talks to the leader
//
// A message to the leader can come at any time: while the team works (new knowledge,
// a correction, a change of direction) or after it has finished (a change to the
// result, more work). Either way it ends as the fewest moves that put the team
// right: tell the tasks it touches, drop or add tasks, keep the knowledge.

function recordAsk(taskId, text) {
  const task = store.get('tasks', taskId);
  if (!task) return;
  const said = clip(text, 600);
  // An update that was held back and is delivered later is still one update.
  if ((task.asks || []).at(-1)?.text === said) return;
  store.update('tasks', taskId, { asks: [...(task.asks || []), { text: said, at: Date.now() }].slice(-6) }, { quiet: true });
}

function setRequest(missionId, requestId, patch) {
  const mission = store.get('missions', missionId);
  if (!mission) return;
  store.update('missions', missionId, { requests: (mission.requests || []).map((r) => (r.id === requestId ? { ...r, ...patch } : r)) });
}

const TAKES_FIX = ['done', 'review', 'blocked', 'failed'];

/** Give a finished task the user's request, in the session that did its work. */
function askTask(task, text) {
  recordAsk(task.id, text);
  sendBack(task.id, {
    message: userFixMessage(text),
    from: 'user',
    note: 'Sửa theo yêu cầu của bạn',
    feedType: 'ask',
    feedText: `Giao lại «${task.title}» để sửa theo yêu cầu của bạn`,
  });
}

/**
 * Tell one task what changed for it. How depends on where the task is:
 * running: a message while it works. Not started: part of what it is asked to do.
 * Being checked or merged: held until that is over. Finished: reopened in its own session.
 * @returns 'steered' | 'amended' | 'queued' | 'reopened' | null
 */
async function tellTask(taskId, text) {
  const task = store.get('tasks', taskId);
  if (!task || task.status === 'skipped') return null;
  if (task.status === 'running') {
    recordAsk(taskId, text);
    const entry = task.lastRunId ? live.get(task.lastRunId) : null;
    if (task.phase !== 'checking' && entry && entry.proc.send(steerMessage(text))) {
      feed(task.missionId, 'ask', `Nhắn cho «${task.title}» đang chạy: ${clip(text, 200)}`, { taskId });
      return 'steered';
    }
    // The worker's turn is over (the leader is reading it, or it is being merged): the update waits for that.
    store.update('tasks', taskId, { queuedFix: [task.queuedFix, text].filter(Boolean).join('\n\n') });
    feed(task.missionId, 'ask', `«${task.title}» sẽ nhận cập nhật ngay sau lượt soát: ${clip(text, 200)}`, { taskId });
    return 'queued';
  }
  // Done and only waiting to be checked: it goes back to its agent like any finished work.
  if (task.status === 'todo' && !task.pendingCheck) {
    recordAsk(taskId, text);
    // A correction already on its way carries the update with it. Otherwise the task's own prompt does.
    if (task.fix) {
      const fix = { ...task.fix, message: `${task.fix.message}\n\nAlso, from the user:\n${text}` };
      store.update('tasks', taskId, { fix, lastFix: fix });
    } else if (task.halted) {
      // It goes on in its own session, which has not heard this yet.
      store.update('tasks', taskId, { halted: { ...task.halted, said: [task.halted.said, text].filter(Boolean).join('\n\n') } });
    }
    feed(task.missionId, 'ask', `Cập nhật yêu cầu của «${task.title}» (chưa chạy): ${clip(text, 200)}`, { taskId });
    return 'amended';
  }
  askTask(task, text);
  return 'reopened';
}

/** A task is no longer needed. One that runs is stopped first; finished work stays as it is. */
function dropTask(taskId, why = 'Trưởng nhóm bỏ việc này sau tin nhắn của bạn') {
  const task = store.get('tasks', taskId);
  if (!task || SETTLED_TASK.includes(task.status)) return false;
  if (task.status === 'running') {
    store.update('tasks', taskId, { dropped: why });
    for (const run of store.list('runs').filter((r) => r.taskId === taskId && ACTIVE_RUN.includes(r.status))) live.get(run.id)?.proc.stop();
    return true;
  }
  setTask(taskId, { status: 'skipped', needs: null, wait: null, waitOn: null, halted: null, resolving: null, phase: null, fix: null, pendingCheck: null, queuedFix: null, note: why });
  feed(task.missionId, 'skip', `Bỏ «${task.title}»: không còn cần`, { taskId });
  return true;
}

/** Add to what every member of the mission is told from now on. The newest lines are the ones kept. */
function addContext(missionId, text) {
  const mission = store.get('missions', missionId);
  if (!mission || !text) return;
  const stamp = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  const full = `${mission.context ? `${mission.context}\n\n` : ''}Cập nhật lúc ${stamp}: ${text}`;
  store.update('missions', missionId, { context: full.length > 4000 ? full.slice(full.length - 4000) : full });
}

function reopenForMore(missionId) {
  const mission = store.get('missions', missionId);
  if (!mission) return;
  // What the user asks for now is new ground: the leader gets its full number of rounds for it.
  store.update('missions', missionId, { finalRounds: 0 }, { quiet: true });
  if (['review', 'done', 'attention', 'paused'].includes(mission.status)) setMission(missionId, { status: 'running', note: null });
  tick();
}

const TOLD = {
  steered: (title) => `Đã nhắn cho «${title}» đang chạy`,
  amended: (title) => `Đã thêm vào yêu cầu của «${title}»`,
  queued: (title) => `«${title}» sẽ nhận cập nhật sau lượt soát`,
  reopened: (title) => `Giao lại cho «${title}»`,
};

/**
 * The user sends a message about a mission, while it runs or after it has finished.
 * While the mission is open (not merged, kept or discarded) it is handled inside
 * it, on the same branch. With one task to take it, it goes straight there. With
 * more, the leader decides in one short run: which tasks are told what, which are
 * dropped, what is added, what is kept as knowledge.
 * @param opts.target  'auto' | a task id | 'new' (a new task, no leader run) | 'note' (knowledge only, no run at all)
 */
export async function followUp(missionId, text, { target = 'auto', attachments: uploads = [], from = 'user' } = {}) {
  notRedoing(missionId);
  const mission = needMission(missionId);
  needWorkspace(mission.workspaceId);
  const said = String(text || '').trim();
  if (!said) fail(400, 'Hãy nhập nội dung.');
  if (mission.worktree?.removed || mission.status === 'discarded') {
    fail(409, 'Nhiệm vụ này đã đóng (đã gộp, giữ nhánh hoặc bỏ). Hãy giao việc mới trong cùng luồng: đội vẫn nhận ghi nhớ của luồng.');
  }
  if (['planning', 'checking', 'verifying', 'wrapping', 'draft'].includes(mission.status)) fail(409, 'Nhiệm vụ đang ở bước chưa nhận tin nhắn. Hãy đợi bước này xong.');
  if (liveRunsOf(missionId).some((r) => r.kind === 'followup')) fail(409, 'Trưởng nhóm đang xem tin nhắn trước của bạn. Hãy đợi một chút.');
  // A hand-over that is just finishing: the message waits the moment it takes, rather than being refused.
  if (delivering.has(missionId)) await (chains.get(missionId) || Promise.resolve());

  const tasks = tasksOf(missionId);
  // Files that came with the message join the mission's folder; the message names them for whoever receives it.
  const files = attachments.claim(uploads, missionId);
  const message = `${said}${attachments.describe(files)}`;
  // from 'claude': sent by the chat session that tested the result, on the user's behalf.
  const request = { id: uid('q'), text: clip(message, 6000), at: Date.now(), status: 'pending', summary: '', runId: null, from: from === 'claude' ? 'claude' : 'user', files: files.map((f) => ({ id: f.id, name: f.name, image: f.image })) };
  store.update('missions', missionId, {
    requests: [...(mission.requests || []), request].slice(-20),
    attachments: [...(mission.attachments || []), ...files],
  });
  feed(missionId, 'ask', `${from === 'claude' ? 'Phiên Claude phản hồi sau khi kiểm thử' : 'Bạn nhắn'}${files.length ? ` (kèm ${files.length} tệp)` : ''}: ${clip(said, 240)}`);

  if (target === 'note') {
    // Knowledge only: tasks that start later and later requests are told it, and no run is spent.
    addContext(missionId, message);
    const workspace = store.get('workspaces', mission.workspaceId);
    const thread = mission.threadId ? store.get('threads', mission.threadId) : null;
    if (thread && !thread.memoryLock) {
      // The line's notes outlive the mission, and its attached files do not: only the words are kept there.
      const memory = [thread.memory, `- ${said}`].filter(Boolean).join('\n');
      const sha = workspace ? (await git.head(workspace.path))?.sha || workspace.repo?.sha || null : null;
      store.update('threads', thread.id, { memory: memory.length > 3000 ? memory.slice(memory.length - 3000) : memory, memoryBy: 'user', memoryAt: now(), memorySha: sha });
    }
    setRequest(missionId, request.id, { status: 'applied', summary: 'Đã ghi vào ngữ cảnh chung và ghi nhớ của luồng. Việc bắt đầu sau và yêu cầu sau sẽ được biết.' });
    bump(missionId);
    return store.get('missions', missionId);
  }

  const alive = tasks.filter((t) => t.status !== 'skipped');
  const writers = alive.filter(isWriter);
  const moving = alive.some((t) => ['todo', 'running'].includes(t.status));
  let chosen = null;
  if (target === 'new') chosen = 'new';
  else if (target !== 'auto') chosen = tasks.find((t) => t.id === target) || fail(404, 'Không tìm thấy việc để nhắn.');
  // One task that could take it: there is nobody to choose between, so no leader run is spent on choosing.
  else if (alive.length === 1) chosen = alive[0];
  else if (!moving && writers.length === 1 && TAKES_FIX.includes(writers[0].status)) chosen = writers[0];
  else if (!alive.length || (!moving && !writers.length)) chosen = 'new';

  if (chosen === 'new') {
    const task = addTask(missionId, { title: clip(message.split(/\r?\n/)[0], 70), brief: message, role: 'build', tier: 'medium' }, { asked: request.id });
    setRequest(missionId, request.id, { status: 'applied', summary: `Thêm việc «${task.title}»` });
    reopenForMore(missionId);
    return store.get('missions', missionId);
  }
  if (chosen) {
    let how;
    try {
      how = await tellTask(chosen.id, message);
    } catch (error) {
      setRequest(missionId, request.id, { status: 'failed', summary: error.message });
      throw error;
    }
    setRequest(missionId, request.id, { status: 'applied', summary: (TOLD[how] || TOLD.reopened)(chosen.title) });
    reopenForMore(missionId);
    return store.get('missions', missionId);
  }
  await triage(missionId, request.id);
  return store.get('missions', missionId);
}

/** The leader reads the message and says what it means for each task. One short run, nothing is edited. */
async function triage(missionId, requestId, { avoid = null } = {}) {
  const mission = needMission(missionId);
  const workspace = needWorkspace(mission.workspaceId);
  const request = (mission.requests || []).find((r) => r.id === requestId);
  if (!request) return;
  const failed = (why) => {
    setRequest(missionId, requestId, { status: 'failed', summary: why });
    feed(missionId, 'error', `Tin nhắn chưa được xử lý: ${clip(why, 200)}`);
    notify('failed', 'Tin nhắn cho trưởng nhóm chưa được xử lý', clip(why, 160), { missionId });
  };
  const go = mission.redone || 0;
  const late = 'Nhiệm vụ đã được làm lại trước khi tin nhắn này được xử lý';
  const route = await settled(() => leaderRoute(mission, workspace, avoid));
  if (gone(missionId)) return;
  if (overtaken(missionId, go)) return failed(late);
  if (route.wait) {
    failed(`Trưởng nhóm chưa nhận được (${route.wait.reason}). Hãy chọn thẳng việc cần nhắn, hoặc thử lại sau`);
    return;
  }
  try {
    await wake(mission, workspace);
  } catch (error) {
    failed(error.message);
    return;
  }
  if (overtaken(missionId, go)) return failed(late);
  const cwd = cwdFor(null, mission, workspace);
  const ctxNotes = await contextNotesFor(store.get('threads', mission.threadId), workspace, missionId);
  if (overtaken(missionId, go)) return failed(late);
  const run = store.insert('runs', {
    id: uid('r'),
    kind: 'followup',
    taskId: null,
    missionId,
    workspaceId: workspace.id,
    provider: route.provider,
    model: route.model,
    effort: route.effort || null,
    status: 'starting',
    startedAt: now(),
    cwd,
    writes: false,
    reasons: route.reasons,
    requestId,
  });
  setRequest(missionId, requestId, { status: 'triage', runId: run.id });
  feed(missionId, 'plan', `Trưởng nhóm ${whoIs(route)} xem tin nhắn của bạn`, { runId: run.id });
  launch(
    run,
    {
      provider: route.provider,
      model: route.model,
      effort: route.effort,
      cwd,
      prompt: followupPrompt({
        mission,
        tasks: tasksOf(missionId),
        text: request.text,
        notes: ctxNotes.threadMemory,
        projectMemory: ctxNotes.projectMemory,
        tools: getSettings().run.toolset === 'auto' && !mission.toolset ? inventoryText(toolInventory(workspace.path)) : '',
      }),
      schema: FOLLOWUP_SCHEMA,
      tools: 'Read,Grep,Glob',
      decide: () => 'deny',
    },
    async (out, proc) => {
      const fresh = store.get('missions', missionId);
      if (!fresh) return;
      if (overtaken(missionId, go)) return failed(late);
      if (out.status === 'stopped') return failed('Bạn đã dừng lượt này');
      if (out.status !== 'done') {
        if (staysOnProvider(run, out.failKind)) return triage(missionId, requestId);
        const alt = takeover(route.provider, avoid, workspace);
        if (leaderFault(out) && getSettings().routing.failover && avoidedOf(avoid).length < 2 && !parseAssign(fresh.leaderAssign) && alt) {
          feed(missionId, 'reroute', `Trưởng nhóm ${LABEL[route.provider]} lỗi, thử ${LABEL[alt]}`, { runId: run.id });
          await triage(missionId, requestId, { avoid: [...avoidedOf(avoid), route.provider] });
          return;
        }
        return failed(out.error || 'Trưởng nhóm không xử lý được tin nhắn');
      }
      const answer = proc.stats.structured || followupFromText(proc.stats.resultText);
      if (!answer) return failed('Trưởng nhóm không trả về cách xử lý đúng định dạng');

      const all = tasksOf(missionId);
      const byKey = new Map();
      for (const t of all) {
        byKey.set(t.key, t);
        byKey.set(t.id, t);
      }
      const find = (name) => byKey.get(String(name || '').trim()) || byKey.get(slugify(String(name || ''), 40)) || null;
      const told = new Map();
      const loose = [];
      for (const item of Array.isArray(answer.fixes) ? answer.fixes : []) {
        const fix = clip(String(item?.fix || '').trim(), 3000);
        if (!fix) continue;
        const task = find(item.task);
        if (task && task.status !== 'skipped') told.set(task.id, [...(told.get(task.id) || []), fix]);
        else loose.push(fix);
      }
      const drops = (Array.isArray(answer.drop) ? answer.drop : []).map(find).filter((t) => t && !told.has(t.id));
      const planned = Array.isArray(answer.tasks) ? answer.tasks.filter((t) => t && typeof t === 'object') : [];
      const extra = loose.slice(0, 4).map((fix) => ({ key: slugify(fix, 30), title: clip(fix.split(/\r?\n/)[0], 70), brief: fix, role: 'build', tier: 'medium', dependsOn: [] }));
      const context = clip(String(answer.context || '').trim(), 800);
      const notes = clip(String(answer.notes || '').trim(), 3000);
      const projectNotes = clip(String(answer.projectNotes || '').trim(), 3000);
      const contracts = clip(String(answer.contracts || '').trim(), 4000);
      if (!told.size && !drops.length && !planned.length && !extra.length && !context && !notes && !projectNotes && !contracts) {
        return failed(`Trưởng nhóm không thấy việc cần làm${answer.summary ? `: ${clip(String(answer.summary), 200)}` : ''}`);
      }

      if (context) addContext(missionId, context);
      if (contracts) store.update('missions', missionId, { contracts });
      if (notes || projectNotes) await keepNotes(fresh, { notes, projectNotes });
      const count = { steered: 0, amended: 0, queued: 0, reopened: 0 };
      for (const [taskId, fixes] of told) {
        const how = await tellTask(taskId, fixes.length > 1 ? fixes.map((f) => `- ${f}`).join('\n') : fixes[0]);
        if (how) count[how] += 1;
      }
      let dropped = 0;
      for (const task of drops) if (dropTask(task.id)) dropped += 1;
      let added = [];
      if (planned.length || extra.length) {
        try {
          added = applyPlan(fresh, { tasks: [...planned, ...extra] }, { append: true, decided: true, asked: requestId });
        } catch (error) {
          if (!told.size && !dropped && !context && !notes && !projectNotes && !contracts) return failed(error.message);
        }
      }
      const parts = [];
      if (count.steered) parts.push(`nhắn ${count.steered} việc đang chạy`);
      if (count.amended) parts.push(`sửa yêu cầu ${count.amended} việc chưa chạy`);
      if (count.queued) parts.push(`${count.queued} việc nhận cập nhật sau lượt soát`);
      if (count.reopened) parts.push(`giao lại ${count.reopened} việc`);
      if (dropped) parts.push(`bỏ ${dropped} việc`);
      if (added.length) parts.push(`thêm ${added.length} việc mới`);
      if (context) parts.push('báo cho cả đội');
      if (contracts) parts.push('cập nhật hợp đồng giao tiếp');
      if (notes) parts.push('cập nhật ghi nhớ của luồng');
      if (projectNotes) parts.push('cập nhật ghi nhớ dự án');
      const did = parts.join(', ') || 'ghi nhận';
      setRequest(missionId, requestId, { status: 'applied', summary: clip(String(answer.summary || '').trim(), 600) || `Leader ${did}`, did });
      feed(missionId, 'plan', `Leader ${did}${answer.summary ? `: ${clip(String(answer.summary), 200)}` : ''}`, { runId: run.id });
      bump(missionId);
      reopenForMore(missionId);
    },
  );
}

/**
 * Whether a task's branch or folder holds work the mission does not have. Its record says so for work
 * whose run ended as it should; for one that did not, git is asked: work nobody recorded is still work.
 */
async function unmergedWork(task, mission, workspace) {
  if (task.merged && task.status === 'done') return false;
  if (!task.merged && (task.changedFiles || []).length) return true;
  if (await git.holdsOwnWork(repoOf(mission, workspace), mission.worktree.branch, task.work.branch)) return true;
  return (await git.dirtyFiles(task.work.path)).length > 0;
}

/** Remove the tasks' folders. Branches of work that was never integrated are kept unless told otherwise. */
async function removeTaskWork(mission, workspace, { dropUnmerged = false } = {}) {
  const kept = [];
  for (const task of tasksOf(mission.id)) {
    if (!task.work || task.work.removed) continue;
    const keepBranch = !dropUnmerged && (await unmergedWork(task, mission, workspace));
    if (keepBranch && fs.existsSync(task.work.path)) {
      if (task.resolving) await git.abortMerge(task.work.path);
      const saved = await git.commitAll(task.work.path, `wb (dở): ${clip(task.title, 200)}`);
      if (!saved.ok) {
        // Clearing the folder away would take with it what git could not save.
        feed(mission.id, 'note', `Chưa lưu được phần làm dở của «${task.title}» vào nhánh của nó (${clip(saved.error, 160)}): giữ nguyên thư mục ${task.work.path}`, { taskId: task.id });
        kept.push(task.work.branch);
        continue;
      }
    }
    await git.removeWorktree(repoOf(mission, workspace), task.work.path, keepBranch ? null : task.work.branch, task.work.links);
    if (keepBranch) kept.push(task.work.branch);
    store.update('tasks', task.id, { work: { ...task.work, removed: true } }, { quiet: true });
  }
  return kept;
}

/**
 * A mission that closes starts nothing any more. What had not run, or whose end was lost, is marked
 * as left out, so that it does not look as if it were still waiting for its turn.
 */
function leaveOut(missionId, { tell = true } = {}) {
  const left = tasksOf(missionId).filter((t) => ['todo', 'running'].includes(t.status));
  for (const task of left) {
    setTask(task.id, {
      status: 'skipped',
      phase: null,
      needs: null,
      wait: null,
      waitOn: null,
      halted: null,
      resolving: null,
      fix: null,
      pendingCheck: null,
      queuedFix: null,
      note: task.pendingCheck ? 'Nhiệm vụ đã đóng khi việc này làm xong nhưng chưa được soát' : task.attempts ? 'Nhiệm vụ đã đóng khi việc này chưa xong' : 'Nhiệm vụ đã đóng khi việc này chưa chạy',
    });
  }
  if (left.length && tell) feed(missionId, 'skip', `Đóng nhiệm vụ khi còn ${left.length} việc chưa xong, đánh dấu bỏ qua: ${left.slice(0, 6).map((t) => `«${clip(t.title, 40)}»`).join(', ')}${left.length > 6 ? '…' : ''}`);
  return left.length;
}

/** The end of a run that is being recorded right now comes before the mission closes. It may need the mission's queue, so this waits outside it. */
async function recorded(missionId, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs;
  while (tasksOf(missionId).some((t) => handling.has(t.id)) && Date.now() < until) await sleep(100);
}

export async function mergeMission(missionId) {
  // For a mission that hands over into the project folder, "merge" means exactly that.
  const first = needMission(missionId);
  if (first.worktree?.direct && !first.worktree.removed) return deliverMission(missionId);
  await recorded(missionId);
  return enqueue(missionId, async () => {
    notRedoing(missionId);
    const mission = needMission(missionId);
    const workspace = needWorkspace(mission.workspaceId);
    if (!mission.worktree) fail(400, 'Nhiệm vụ này sửa trực tiếp trong repo, không có nhánh để gộp.');
    if (mission.worktree.removed) fail(409, 'Nhiệm vụ này đã đóng rồi.');
    if (liveRunsOf(missionId).length) fail(409, 'Còn lượt đang chạy. Hãy đợi hoặc dừng trước khi gộp.');
    const wt = mission.worktree;
    // A request of a line with its own branch joins that branch; the user's checkout is not touched.
    if (wt.line) return acceptIntoLine(mission, workspace);

    // The user's branch may have moved since the mission began. Bring those changes
    // into the mission's own folder first: if they collide, it shows there, and the
    // user's checkout is never left half-merged.
    const baseTip = await git.tip(workspace.path, wt.baseBranch);
    if (baseTip && baseTip !== wt.baseSha && (await git.aheadCount(wt.path, 'HEAD', baseTip)) > 0) {
      const synced = await git.mergeInto(wt.path, baseTip, `wb: cập nhật từ ${wt.baseBranch}`);
      if (!synced.ok) {
        setMission(missionId, { mergeConflict: { files: synced.conflicts, targetBranch: wt.baseBranch || null, direct: false, at: now() } });
        fail(
          409,
          `Nhánh ${wt.baseBranch} đã có thay đổi mới đụng với nhiệm vụ này${synced.conflicts.length ? ` ở: ${synced.conflicts.slice(0, 6).join(', ')}` : ''}. Chưa gộp gì cả, repo của bạn giữ nguyên. Hãy bấm "Giao agent gộp xung đột", hoặc "Giữ nhánh" để tự gộp ${wt.branch}.`,
        );
      }
      feed(missionId, 'note', `Đã đưa thay đổi mới của ${wt.baseBranch} vào nhánh tích hợp trước khi gộp`);
    }

    const current = await git.head(workspace.path);
    if (current?.branch !== wt.baseBranch) fail(409, `Repo đang ở nhánh "${current?.branch}". Hãy chuyển về "${wt.baseBranch}" rồi gộp lại.`);
    const incoming = await git.changedBetween(workspace.path, wt.baseBranch, wt.branch);
    const dirty = await git.dirtyFiles(workspace.path);
    const clash = dirty.filter((file) => incoming.includes(file));
    if (clash.length) {
      fail(409, `Thư mục dự án có thay đổi chưa commit ở tệp mà nhiệm vụ cũng sửa: ${clash.slice(0, 6).join(', ')}. Hãy commit hoặc cất chúng đi rồi gộp lại.`);
    }

    const before = await git.tip(workspace.path);
    const headSha = await git.tip(wt.path);
    const merged = await git.mergeClean(workspace.path, wt.branch, `Workboard: ${mission.title}`);
    if (!merged.ok) fail(409, `Git không gộp được, repo của bạn giữ nguyên: ${merged.error}`);

    if (await git.stashStrays(wt.path, `workboard: tệp ngoài luồng của ${wt.branch}`)) {
      feed(missionId, 'note', 'Trong thư mục tích hợp có thay đổi ngoài luồng: đã cất vào git stash thay vì xoá');
    }
    const kept = await removeTaskWork(mission, workspace);
    await git.removeWorktree(workspace.path, wt.path, wt.branch, wt.links);
    setMission(missionId, {
      status: 'done',
      mergedAt: now(),
      endedAt: mission.endedAt || now(),
      mergeConflict: null,
      worktree: { ...wt, headSha, preMergeSha: before, removed: true, merged: true },
    });
    feed(missionId, 'merge', `Đã gộp vào ${wt.baseBranch}. Trước khi gộp, ${wt.baseBranch} ở ${String(before).slice(0, 8)}`);
    leaveOut(missionId);
    if (kept.length) feed(missionId, 'note', `Còn ${kept.length} nhánh việc chưa được gộp, vẫn giữ lại: ${kept.join(', ')}`);
    await refreshWorkspace(workspace.id);
    return store.get('missions', missionId);
  });
}

/** B2: Have an agent resolve final merge conflicts inside the mission's own worktree (never touching the user's folder). */
export async function resolveMissionConflict(missionId) {
  await recorded(missionId);
  return enqueue(missionId, async () => {
    notRedoing(missionId);
    const mission = needMission(missionId);
    const workspace = needWorkspace(mission.workspaceId);
    const wt = mission.worktree;
    if (!wt || wt.removed) fail(409, 'Nhiệm vụ này không còn thư mục làm việc riêng để gộp xung đột.');
    if (wt.parked) fail(409, 'Kết quả đã nằm trong thư mục dự án rồi.');
    if (liveRunsOf(missionId).length) fail(409, 'Còn lượt đang chạy. Hãy đợi hoặc dừng trước.');

    let targetSha;
    let targetLabel;
    if (wt.direct) {
      const current = await git.snapshot(repoOf(mission, workspace), wt.baseSha, { tree: treeOf(mission, workspace) });
      if (!current) fail(409, 'Không đọc được trạng thái hiện tại của thư mục dự án (git đang bận hoặc đang gộp dở). Thử lại sau.');
      targetSha = current.sha;
      targetLabel = 'thư mục dự án';
    } else if (wt.line) {
      targetSha = await git.tip(workspace.path, `refs/heads/${wt.baseBranch}`);
      if (!targetSha) fail(409, `Nhánh của luồng (${wt.baseBranch}) không còn.`);
      targetLabel = wt.baseBranch;
    } else {
      targetSha = await git.tip(workspace.path, wt.baseBranch);
      if (!targetSha) fail(409, `Không tìm thấy nhánh gốc ${wt.baseBranch}.`);
      targetLabel = wt.baseBranch;
    }

    if ((await git.aheadCount(wt.path, 'HEAD', targetSha)) === 0) {
      setMission(missionId, { mergeConflict: null, status: 'review', note: null, worktree: { ...wt, baseSha: targetSha } });
      return store.get('missions', missionId);
    }

    const snapshot = { base: await git.mergeBase(wt.path, 'HEAD', targetSha), ours: await git.tip(wt.path), theirs: targetSha };
    const open = await git.mergeOpen(wt.path, targetSha);
    if (open.clean) {
      const concluded = await git.concludeMerge(wt.path, `wb: cập nhật từ ${targetLabel}`);
      if (!concluded.ok) {
        await git.abortMerge(wt.path);
        fail(409, `Không hoàn tất được gộp: ${clip(concluded.error, 200)}`);
      }
      setMission(missionId, { mergeConflict: null, status: 'review', note: null, worktree: { ...wt, baseSha: targetSha } });
      feed(missionId, 'conflict', `Đã cập nhật sạch từ ${targetLabel} mà không còn xung đột. Chờ bạn xem và gộp`);
      return store.get('missions', missionId);
    }
    if (!open.conflicts.length) {
      await git.abortMerge(wt.path);
      fail(409, `Git không mở được gộp xung đột: ${clip(open.error, 200)}`);
    }

    const route = await settled(() => leaderRoute(mission, workspace));
    if (gone(missionId)) {
      await git.abortMerge(wt.path);
      return null;
    }
    if (route.wait) {
      await git.abortMerge(wt.path);
      fail(409, `Chưa có agent để gộp xung đột: ${route.wait.reason}.`);
    }

    const run = store.insert('runs', {
      id: uid('r'),
      kind: 'resolve',
      taskId: null,
      missionId,
      workspaceId: workspace.id,
      provider: route.provider,
      model: route.model,
      effort: route.effort || null,
      status: 'starting',
      startedAt: now(),
      cwd: wt.path,
      writes: true,
      reasons: route.reasons,
      resolving: true,
    });
    setMission(missionId, { status: 'running', note: null, finalMergeCheck: null });
    feed(missionId, 'conflict', `Giao ${whoIs(route)} gộp xung đột cuối với ${targetLabel} (${open.conflicts.slice(0, 6).join(', ')})`, { runId: run.id });

    launch(
      run,
      {
        provider: route.provider,
        model: route.model,
        effort: route.effort,
        cwd: wt.path,
        prompt: conflictPrompt({ files: open.conflicts, branch: targetLabel }),
        system: WORKER_SYSTEM,
        account: route.account,
        readOnly: false,
        decide: (item) => decideTool({ taskId: null, workspaceId: workspace.id, cwd: wt.path, readOnly: false }, item),
      },
      async (out, proc) => {
        const fresh = store.get('missions', missionId);
        if (!fresh || fresh.worktree?.removed) return;
        const giveUp = async (text) => {
          await git.abortMerge(wt.path);
          setMission(missionId, {
            status: 'review',
            note: text,
            mergeConflict: { files: open.conflicts, targetBranch: wt.baseBranch || null, direct: Boolean(wt.direct), at: now() },
          });
          feed(missionId, 'conflict', text, { runId: run.id });
          notify('blocked', 'Chưa gộp được xung đột cuối', `${fresh.title}: ${clip(text, 140)}`, { missionId });
        };
        const status = parseStatus(proc.stats.resultText);
        if (out.status !== 'done' || status.state === 'blocked' || status.state === 'needs_input') {
          return giveUp(`Agent chưa gộp được xung đột cuối${status.detail ? `: ${status.detail}` : out.error ? `: ${clip(out.error, 200)}` : ''}. Thư mục dự án của bạn vẫn giữ nguyên.`);
        }
        const left = git.markersIn(wt.path, open.conflicts);
        if (left.length) {
          return giveUp(`Agent chưa gỡ hết dấu xung đột ở: ${left.join(', ')}. Đã huỷ lần gộp này, thư mục dự án giữ nguyên.`);
        }
        const check = await git.lossCheck(wt.path, { ...snapshot, files: open.conflicts });
        const concluded = await git.concludeMerge(wt.path, `wb: gộp xung đột từ ${targetLabel}`);
        if (!concluded.ok) return giveUp(`Không ghi được kết quả gộp cuối: ${clip(concluded.error, 200)}`);
        const suspect = check.filter((f) => f.suspicious);
        const suspectNote = suspect.length
          ? `Gộp xung đột xong nhưng có dấu hiệu thiếu code ở ${suspect.map((f) => f.file).join(', ')}. Hãy xem kỹ tab Thay đổi trước khi gộp.`
          : null;
        setMission(missionId, {
          status: 'review',
          note: suspectNote,
          mergeConflict: null,
          finalMergeCheck: check,
          worktree: { ...fresh.worktree, baseSha: targetSha },
        });
        const kept = check.reduce((n, f) => n + (f.ours?.added || 0) + (f.theirs?.added || 0), 0);
        feed(
          missionId,
          'conflict',
          suspect.length
            ? `Đã gộp xung đột cuối với ${targetLabel} nhưng có dấu hiệu thiếu code, chờ bạn xem kỹ trước khi gộp`
            : `Đã gộp xung đột cuối với ${targetLabel}, giữ đủ thay đổi hai bên (kiểm ${kept} dòng ở ${check.length} tệp). Chờ bạn duyệt cuối rồi bấm Gộp`,
          { runId: run.id },
        );
        notify('review', 'Đã gộp xong xung đột cuối, chờ bạn duyệt', fresh.title, { missionId });
      },
    );
    return store.get('missions', missionId);
  });
}

/** Keep the mission's branch for a manual merge or a pull request, drop only the working folders. */
export async function keepMission(missionId) {
  await recorded(missionId);
  return enqueue(missionId, async () => {
    notRedoing(missionId);
    const mission = needMission(missionId);
    const workspace = needWorkspace(mission.workspaceId);
    if (!mission.worktree) fail(400, 'Nhiệm vụ này không có nhánh riêng.');
    if (mission.worktree.removed) fail(409, 'Nhiệm vụ này đã đóng rồi.');
    // Its branch starts from a snapshot of the user's uncommitted work: not something to keep around or publish.
    if (mission.worktree.direct) fail(409, 'Nhiệm vụ này giao kết quả thẳng vào thư mục dự án, nên không giữ nhánh. Muốn có nhánh và pull request, chọn "Giữ trên nhánh riêng, chờ gộp" ở tab Cài đặt dự án.');
    if (liveRunsOf(missionId).length) fail(409, 'Còn lượt đang chạy.');
    const wt = mission.worktree;
    await git.stashStrays(wt.path, `workboard: tệp ngoài luồng của ${wt.branch}`);
    const headSha = await git.tip(wt.path);
    const kept = await removeTaskWork(mission, workspace);
    await git.removeWorktree(workspace.path, wt.path, null, wt.links);
    setMission(missionId, { status: 'done', endedAt: mission.endedAt || now(), worktree: { ...wt, headSha, removed: true, kept: true } });
    feed(missionId, 'merge', `Giữ nhánh ${wt.branch} để bạn tự gộp${kept.length ? `. Còn ${kept.length} nhánh việc chưa gộp: ${kept.join(', ')}` : ''}`);
    leaveOut(missionId);
    return store.get('missions', missionId);
  });
}

/** Wait for a mission's stopped runs to actually exit, so their folders can be removed. */
async function runsGone(missionId, timeoutMs = 9000) {
  const until = Date.now() + timeoutMs;
  while (liveRunsOf(missionId).length && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 150));
}

export async function discardMission(missionId) {
  notRedoing(missionId);
  const mission = needMission(missionId);
  const workspace = needWorkspace(mission.workspaceId);
  for (const run of liveRunsOf(missionId)) live.get(run.id)?.proc.stop();
  await runsGone(missionId);
  await recorded(missionId);
  return enqueue(missionId, async () => {
    notRedoing(missionId);
    // Also when it was reopened since: what it had handed over by then is still in the project folder.
    // (Work that was committed before it was reopened stays: only the later round is given up.)
    const before = !parked(mission) && committedFiles(mission.worktree?.delivered).length > 0;
    const { files: undone, stays } = mission.worktree?.removed || (before && mission.worktree.delivered.commit) ? { files: [], stays: [] } : await undoDelivery(mission, workspace);
    const kept = before || stays.length > 0;
    if (mission.worktree && !mission.worktree.removed) {
      await removeTaskWork(mission, workspace, { dropUnmerged: true });
      const removed = await git.removeWorktree(repoOf(mission, workspace), mission.worktree.path, mission.worktree.branch, mission.worktree.links);
      if (!removed.ok) fail(409, `Chưa xoá được thư mục làm việc: ${removed.error || 'đang bị khoá'}. Thử lại sau vài giây.`);
    }
    setMission(missionId, {
      status: 'discarded',
      endedAt: now(),
      worktree: mission.worktree ? { ...mission.worktree, removed: true, discarded: true } : null,
    });
    leaveOut(missionId, { tell: false });
    feed(missionId, 'discard', `${undone.length ? 'Đã bỏ nhiệm vụ và gỡ các thay đổi của nó khỏi thư mục dự án' : 'Đã bỏ nhiệm vụ và mọi thay đổi chưa giao của nó'}${kept ? '. Phần đã commit từ trước vẫn giữ nguyên' : ''}`);
    return store.get('missions', missionId);
  });
}

export async function deleteMission(missionId, { keepThread = false } = {}) {
  notRedoing(missionId);
  const mission = needMission(missionId);
  if (liveRunsOf(missionId).length) fail(409, 'Còn lượt đang chạy. Hãy dừng trước khi xoá.');
  await recorded(missionId);
  const workspace = store.get('workspaces', mission.workspaceId);
  if (workspace && mission.worktree && !mission.worktree.removed) {
    await removeTaskWork(mission, workspace, { dropUnmerged: true });
    await git.removeWorktree(repoOf(mission, workspace), mission.worktree.path, mission.worktree.branch, mission.worktree.links);
  }
  for (const task of tasksOf(missionId)) store.remove('tasks', task.id);
  for (const run of store.list('runs').filter((r) => r.missionId === missionId)) {
    fs.rm(path.join(paths.runs, `${run.id}.jsonl`), { force: true }, () => {});
    store.remove('runs', run.id);
  }
  store.remove('missions', missionId);
  attachments.dropMission(missionId);
  if (workspace && mission.worktree?.direct) await git.dropRef(repoOf(mission, workspace), keptRef(missionId));
  // A line of work that held only this mission and nothing of its own goes with it.
  const thread = mission.threadId ? store.get('threads', mission.threadId) : null;
  if (thread && !keepThread && !missionsOf(thread.id).length && !thread.memory && !thread.scope?.length) store.remove('threads', thread.id);
}

export async function missionDiff(missionId, { full = false } = {}) {
  // A very large context shows whole files, every line, with the changes marked.
  const context = full ? FULL_CONTEXT : undefined;
  const mission = needMission(missionId);
  const workspace = needWorkspace(mission.workspaceId);
  if (mission.worktree) {
    const wt = mission.worktree;
    if (wt.removed) {
      if (wt.discarded) fail(410, 'Nhiệm vụ đã bị bỏ, không còn thay đổi để xem.');
      // Once merged, show what this mission brought: from where the target stood just before, not from where the mission began.
      const from = wt.merged && wt.preMergeSha && wt.headSha ? wt.preMergeSha : wt.baseSha;
      return { ...(await git.diffRange(repoOf(mission, workspace), from, wt.headSha || wt.branch, [], { context })), base: wt.baseBranch };
    }
    // A mission that hands over into the folder takes in the user's own edits on the way (before each
    // hand-over, and when it reopens): only the files the team changed are its change.
    const teamFiles = wt.direct ? [...new Set(tasksOf(missionId).flatMap((t) => t.changedFiles || []))] : [];
    if (wt.direct && !teamFiles.length) return { files: [], added: 0, removed: 0, patch: '', base: wt.baseBranch, delivered: wt.delivered };
    // Handed over: the result is in the project folder; what the mission brought is read from the kept commit.
    if (wt.parked) return { ...(await git.diffRange(repoOf(mission, workspace), wt.startSha || wt.delivered.from, wt.headSha, teamFiles, { context })), base: wt.baseBranch, delivered: wt.delivered };
    const pending = tasksOf(missionId).filter((t) => isWriter(t) && !t.merged && (t.changedFiles || []).length).length;
    return { ...(await git.diffWorking(wt.path, { base: wt.startSha || wt.baseSha, only: teamFiles, context })), base: wt.baseBranch, pending };
  }
  const files = [...new Set([...(mission.leftFiles || []), ...tasksOf(missionId).flatMap((t) => t.changedFiles || [])])];
  if (!files.length) return { files: [], added: 0, removed: 0, patch: '', inplace: true };
  if (!(await git.isRepo(workspace.path))) {
    // No git here: each file against what it held before the agents first edited it, from their Claude Code transcripts.
    const runs = store.list('runs').filter((r) => r.missionId === missionId && r.kind === 'task');
    return historyDiff(workspace.path, runs, files, { full });
  }
  return { ...(await git.diffWorking(workspace.path, { only: files, context })), inplace: true };
}

// ====================================================================== doing a mission again
//
// A mission that went the wrong way, or was asked for in the wrong words, is done again from where it
// makes sense. It stays the same mission: in its line of work, with its settings, its history and what
// it has cost. Its runs are stopped first and what they left is put away, so that nothing of the
// earlier go reaches the new one: not its branches, not its sessions, not a hand-over of its result.

const REDO_SCOPES = ['open', 'all', 'plan'];
/** Work that has begun and is not finished. A result that waits for a check or for the user is finished. */
const isUnfinished = (task) =>
  ['blocked', 'failed'].includes(task.status) || (task.status === 'running' && task.phase !== 'checking') || (task.status === 'todo' && !task.pendingCheck && Boolean(task.attempts || task.fix));

/**
 * @param o.scope  'open': the tasks that have begun and are not finished; what is done stays.
 *                 'all':  every task of the plan, from the project as it is now.
 *                 'plan': from the request itself: a new plan, and the goal may be worded anew (o.goal).
 * @param o.note   what the team should know this time, in the user's words
 * @param o.assign who does the tasks that are done again: 'auto' or a model; left out, as they were
 * @param o.leader who plans ('plan' only): 'auto' or a model; left out, as it was
 */
export async function redoMission(missionId, { scope, goal, note, assign, leader, autoStart, attachments: uploads = [] } = {}) {
  const mission = needMission(missionId);
  needWorkspace(mission.workspaceId);
  notRedoing(missionId);
  if (!REDO_SCOPES.includes(scope)) fail(400, 'Hãy chọn làm lại từ đâu: phần chưa xong, mọi việc, hay lập kế hoạch mới.');
  if (mission.worktree?.removed || mission.status === 'discarded') fail(409, 'Nhiệm vụ này đã đóng (đã gộp, giữ nhánh hoặc bỏ) nên không làm lại ngay trong nó được. Hãy giao lại yêu cầu thành nhiệm vụ mới.');
  const tasks = tasksOf(missionId);
  if (scope === 'open' && !tasks.some(isUnfinished)) fail(409, 'Không có việc nào đang dở. Muốn làm lại cả phần đã xong, hãy chọn làm lại mọi việc.');
  if (scope === 'all' && !tasks.some((t) => t.attempts || t.runIds?.length)) fail(409, 'Chưa có việc nào chạy để làm lại. Hãy bắt đầu nhiệm vụ, hoặc lập kế hoạch mới.');
  if (scope === 'plan' && tasks.some((t) => t.sessionSeed)) fail(409, 'Nhiệm vụ này làm tiếp một phiên Claude Code có sẵn nên không có kế hoạch để lập lại. Hãy chọn làm lại mọi việc.');
  const request = scope === 'plan' && typeof goal === 'string' ? goal.trim() : null;
  if (request === '') fail(400, 'Hãy mô tả việc cần làm.');
  const noteBefore = mission.note;

  redoing.add(missionId);
  setMission(missionId, { redoing: now(), note: 'Đang dừng các lượt đang chạy và dọn thư mục làm việc để làm lại.' });
  try {
    // What may be refused comes first, while nothing has been stopped yet.
    if (scope !== 'open') await enqueue(missionId, () => takeBack(missionId));
    if (!(await bringToRest(missionId))) fail(409, 'Chưa dừng hẳn được các lượt đang chạy của nhiệm vụ này nên chưa dọn gì. Thử lại sau ít giây.');
    await enqueue(missionId, () => putBack(missionId, { scope, request, told: clip(String(note || '').trim(), 2000), assign, leader, autoStart, uploads }));
  } catch (error) {
    redoing.delete(missionId);
    const left = store.get('missions', missionId);
    if (left) {
      // It stays what it was. Where nobody is at it any more, it is taken up from there again.
      const idle = !liveRunsOf(missionId).length && !finishing.has(missionId) && !verifying.has(missionId);
      const status = !idle ? left.status : left.status === 'planning' ? 'draft' : ['verifying', 'checking', 'wrapping'].includes(left.status) ? 'running' : left.status;
      setMission(missionId, { status, note: noteBefore, redoing: null });
      tick();
    }
    throw error;
  }
  redoing.delete(missionId);
  if (scope === 'plan') planMission(missionId).catch((error) => planFailed(missionId, error.message));
  else await startMission(missionId);
  return store.get('missions', missionId);
}

/** What the earlier go put into the project folder goes out of it again. What was committed is the project's now, and stays. */
async function takeBack(missionId) {
  const mission = needMission(missionId);
  const d = mission.worktree?.delivered;
  const { files, stays } = d?.commit ? { files: [], stays: [] } : await undoDelivery(mission, needWorkspace(mission.workspaceId));
  const kept = [...new Set([...committedFiles(d), ...stays])];
  if (files.length || stays.length) store.update('missions', missionId, { worktree: { ...mission.worktree, delivered: { ...d, undone: true, committed: kept } } }, { quiet: true });
  if (files.length) feed(missionId, 'note', `Đã gỡ kết quả lần trước (${files.length} tệp) khỏi thư mục dự án`);
  if (kept.length) feed(missionId, 'note', `${kept.length} tệp của lần trước đã được commit nên vẫn còn trong dự án: lần này đội bắt đầu từ mã đó`);
}

/**
 * Bring everything of a mission to rest: its runs are stopped, and what follows each of them (its work
 * recorded, a merge, a folder being set up) is over. Nothing new starts meanwhile (see redoing).
 */
async function bringToRest(missionId, timeoutMs = 45_000) {
  const until = Date.now() + timeoutMs;
  const told = new Set();
  const check = verifying.get(missionId);
  if (check) {
    check.dropped = true;
    if (check.child) killTree(check.child);
  }
  for (;;) {
    for (const run of liveRunsOf(missionId)) {
      const entry = live.get(run.id);
      if (entry) {
        if (!told.has(run.id)) entry.proc.stop();
        told.add(run.id);
      } else if (!handling.has(run.taskId || missionId)) {
        // On record only: its process is gone.
        store.update('runs', run.id, { status: 'failed', endedAt: now(), error: 'Tiến trình của lượt này không còn.', failKind: 'lost', pendingPermission: null });
      }
    }
    const busy = liveRunsOf(missionId).length || starting.has(missionId) || waking.has(missionId) || arranging.has(missionId) || handling.has(missionId) || tasksOf(missionId).some((t) => handling.has(t.id));
    if (!busy) return true;
    if (Date.now() > until) return false;
    await sleep(100);
  }
}

/** The mission's records as they were before the work that is done again, and its folders put away. */
async function putBack(missionId, { scope, request, told, assign, leader, autoStart, uploads }) {
  const mission = needMission(missionId);
  const workspace = needWorkspace(mission.workspaceId);
  const own = isolated(mission);
  const all = tasksOf(missionId);
  const again = all.filter((t) => t.status !== 'skipped' && (scope !== 'open' || !(t.status === 'done' || t.status === 'review' || t.pendingCheck)));

  // First what git does; the records follow in one go, so that a half-done step never shows.
  if (own) {
    const repo = repoOf(mission, workspace);
    const wt = mission.worktree;
    const folders = (scope === 'open' ? again : all).filter((t) => t.work && !t.work.removed).map((t) => t.work);
    if (scope !== 'open') folders.push(wt);
    const locked = [];
    for (const folder of folders) {
      const removed = await git.removeWorktree(repo, folder.path, folder.branch, folder.links);
      if (!removed.ok) locked.push(folder.path);
    }
    if (locked.length) feed(missionId, 'note', `Chưa xoá được ${locked.length} thư mục làm việc cũ vì có chương trình đang giữ: ${locked.join(', ')}. Lần này đội làm ở thư mục mới, bạn xoá các thư mục đó khi tiện`);
  }

  // What an earlier go wrote and that stays in the project: written straight into the folder, or committed since.
  const left = [...new Set([...(mission.leftFiles || []), ...(own ? (scope === 'open' ? [] : committedFiles(mission.worktree.delivered)) : all.flatMap((t) => t.changedFiles || []))])];
  const pinned = assign === 'auto' || parseAssign(assign) ? assign : null;
  for (const task of all) {
    if (scope === 'plan') store.remove('tasks', task.id);
    else if (again.includes(task)) setTask(task.id, asNew(task, { stays: !own || (scope === 'open' && Boolean(task.mergedAt)) || (task.changedFiles || []).some((file) => left.includes(file)), pinned, told }));
  }

  const patch = { redone: (mission.redone || 0) + 1, redoing: null, note: null, planWait: null, finalWait: null, finalRounds: 0, standsFor: null, leftFiles: left };
  if (scope === 'open') Object.assign(patch, { status: 'paused' });
  else {
    Object.assign(patch, {
      status: 'planned',
      worktree: null,
      startedAt: null,
      endedAt: null,
      verdict: null,
      finalSig: null,
      finalSha: null,
      finalRunId: null,
      checks: null,
      report: '',
      reportRunId: null,
      overlaps: null,
      pr: null,
      teamNotes: [],
      budgetPaused: false,
      mergeConflict: null,
      finalMergeCheck: null,
    });
  }
  if (scope === 'plan') {
    const files = [...(mission.attachments || []), ...attachments.claim(uploads, missionId)];
    const words = [request ?? mission.goal.split(attachments.ATTACH_MARK)[0].trim(), told].filter(Boolean).join('\n\n');
    Object.assign(patch, { goal: `${words}${attachments.describe(files)}`, attachments: files, mode: 'plan', summary: '', context: '', contracts: '', requests: [] });
    if (leader === 'auto' || parseAssign(leader)) patch.leaderAssign = leader;
    if (typeof autoStart === 'boolean') patch.autoStart = autoStart;
    if (mission.origin === 'claude' && mission.mode === 'manual') {
      // A chat session planned it and looked at the work itself. From now on the team's own leader does both.
      const thread = mission.threadId ? store.get('threads', mission.threadId) : null;
      Object.assign(patch, { origin: 'board', review: mission.review === 'off' ? thread?.review || getSettings().run.review : mission.review });
    }
  }
  setMission(missionId, patch);
  if (told && scope !== 'plan') addContext(missionId, `Nhiệm vụ này được làm lại. Người dùng dặn: ${told}`);

  const names = `${again.slice(0, 4).map((t) => `«${clip(t.title, 40)}»`).join(', ')}${again.length > 4 ? '…' : ''}`;
  const what =
    scope === 'open'
      ? `Làm lại phần chưa xong (${again.length} việc): ${names}`
      : scope === 'all'
        ? `Làm lại mọi việc theo kế hoạch cũ (${again.length} việc)${own ? ', từ trạng thái hiện tại của dự án' : ''}`
        : `Làm lại từ đầu với kế hoạch mới${request !== null && request !== mission.goal.split(attachments.ATTACH_MARK)[0].trim() ? ', theo yêu cầu bạn vừa sửa' : ''}`;
  feed(missionId, 'redo', `${what}${told ? `. Bạn dặn: ${clip(told, 300)}` : ''}`);
  if (left.length && !own) feed(missionId, 'note', `Đội làm thẳng trong thư mục dự án, nên ${left.length} tệp đã sửa ở lần trước vẫn giữ nguyên. Agent được báo để xem lại trước khi làm`);
}

/**
 * A task as it was before its first run. What it is asked to do stays, with everything added to it since.
 * @param o.stays  its earlier work cannot be taken back (written into the user's own folder, committed, or
 *                 merged into the team's result before the task was reopened): its next agent is told so
 */
function asNew(task, { stays, pinned, told }) {
  const owed = task.fix || task.lastFix;
  const notes = [
    // A session that is carried on hears only its task, not the mission's shared context.
    task.sessionSeed && told ? `This work is done again. The user says:\n${told}` : null,
    owed ? `${stays ? 'An earlier attempt at this task was sent back with the following.' : 'An earlier attempt at this task was dropped (do not look for it). It had been sent back with the following, so get it right this time.'}\n${owed.message}` : null,
  ].filter(Boolean);
  return {
    status: 'todo',
    phase: null,
    needs: null,
    error: null,
    note: null,
    wait: null,
    waitOn: null,
    halted: null,
    avoid: null,
    fix: null,
    lastFix: null,
    pendingCheck: null,
    checkStalls: 0,
    checkRunId: null,
    reviewRounds: 0,
    reviews: [],
    verdict: null,
    queuedFix: null,
    dropped: null,
    resolving: null,
    resolveTries: 0,
    mergeCheck: null,
    scopeApproved: false,
    quickChecks: null,
    lastCheckSha: null,
    failovers: 0,
    escalations: 0,
    route: null,
    lastRunId: null,
    result: '',
    work: null,
    merged: false,
    touched: [],
    pendingNote: notes.join('\n\n') || null,
    ...(stays ? {} : { attempts: 0, changedFiles: [], diffStat: null, mergedAt: null }),
    ...(pinned ? { assign: pinned } : {}),
  };
}

/** Resolves when something in the mission changes, or with `changed: false` after the timeout. */
export function waitMission(missionId, sinceRev, timeoutMs) {
  const mission = needMission(missionId);
  if ((mission.rev || 0) > sinceRev) return Promise.resolve({ changed: true });
  return new Promise((resolve) => {
    const done = (changed) => {
      clearTimeout(timer);
      bus.off('mission-rev', onRev);
      resolve({ changed });
    };
    const onRev = (id) => {
      if (id === missionId) done(true);
    };
    const timer = setTimeout(() => done(false), Math.min(Math.max(timeoutMs, 1000), 120_000));
    bus.on('mission-rev', onRev);
  });
}

// ====================================================================== tasks

const EDITABLE = ['title', 'brief', 'role', 'tier', 'files', 'deps', 'acceptance', 'assign', 'order'];

export function addTask(missionId, fields = {}, { asked = null } = {}) {
  notRedoing(missionId);
  const mission = needMission(missionId);
  if (['discarded', 'planning', 'wrapping', 'checking', 'verifying'].includes(mission.status) || mission.worktree?.removed) fail(409, 'Không thêm việc được ở trạng thái này.');
  const [record] = applyPlan(
    mission,
    { tasks: [{ ...fields, dependsOn: fields.dependsOn || fields.depends_on || [], key: fields.key || fields.title }] },
    { append: true, asked },
  );
  // Dependencies arrive as task ids from the board and as keys from a plan.
  const ids = (fields.deps || []).filter((id) => store.get('tasks', id)?.missionId === missionId);
  if (ids.length) store.update('tasks', record.id, { deps: [...new Set([...(record.deps || []), ...ids])] });
  if (['draft', 'review', 'done'].includes(mission.status)) {
    setMission(missionId, { status: mission.startedAt && mission.status !== 'draft' ? 'paused' : 'planned', note: null });
  }
  bump(missionId);
  tick();
  return store.get('tasks', record.id);
}

export function updateTask(taskId, patch = {}) {
  const task = needTask(taskId);
  notRedoing(task.missionId);
  const next = {};
  for (const key of EDITABLE) {
    if (patch[key] === undefined) continue;
    if (task.status === 'running' && !['title', 'assign'].includes(key)) continue;
    if (key === 'role' && !ROLE_IDS.includes(patch.role)) continue;
    if (key === 'tier' && !TIER_IDS.includes(patch.tier)) continue;
    if (key === 'assign' && patch.assign !== 'auto' && !parseAssign(patch.assign)) continue;
    if (key === 'files') next.files = (Array.isArray(patch.files) ? patch.files : []).map((f) => String(f).trim()).filter(Boolean).slice(0, 60);
    else if (key === 'deps') {
      next.deps = [...new Set(patch.deps || [])].filter((id) => id !== taskId && store.get('tasks', id)?.missionId === task.missionId);
    } else next[key] = typeof patch[key] === 'string' ? patch[key].trim() : patch[key];
  }
  store.update('tasks', taskId, next);
  if (next.deps || next.files || next.role) {
    const all = tasksOf(task.missionId);
    const before = all.map((t) => (t.deps || []).join(','));
    breakCycles(all);
    const notes = serializeOverlaps(all);
    all.forEach((t, i) => {
      if ((t.deps || []).join(',') !== before[i]) store.update('tasks', t.id, { deps: t.deps });
    });
    for (const note of notes) feed(task.missionId, 'note', note);
  }
  tick();
  return store.get('tasks', taskId);
}

export function removeTask(taskId) {
  const task = needTask(taskId);
  notRedoing(task.missionId);
  if (task.status === 'running') fail(409, 'Việc đang chạy. Hãy dừng trước khi xoá.');
  if ((task.changedFiles || []).length && !task.merged && task.work && !task.work.removed) {
    fail(409, 'Việc này có thay đổi chưa gộp. Hãy bấm "Bỏ qua" nếu không cần, nhánh của nó được giữ tới khi nhiệm vụ đóng.');
  }
  for (const other of tasksOf(task.missionId)) {
    if ((other.deps || []).includes(taskId)) store.update('tasks', other.id, { deps: other.deps.filter((d) => d !== taskId) });
  }
  store.remove('tasks', taskId);
  bump(task.missionId);
  tick();
}

function reopenMission(mission) {
  if (['attention', 'review', 'done'].includes(mission.status) && !mission.worktree?.removed) setMission(mission.id, { status: 'running' });
}

/** Run a task again from a fresh session, optionally on a model the user picked. */
export function retryTask(taskId, { assign } = {}) {
  const task = needTask(taskId);
  notRedoing(task.missionId);
  const mission = needMission(task.missionId);
  if (task.status === 'running') fail(409, 'Việc đang chạy.');
  if (mission.worktree?.removed) fail(409, 'Nhiệm vụ đã đóng (đã gộp hoặc bỏ). Hãy tạo nhiệm vụ mới.');
  if (delivering.has(mission.id)) fail(409, 'Kết quả đang được đưa vào thư mục dự án. Thử lại sau vài giây.');
  const patch = {
    status: 'todo',
    error: null,
    needs: null,
    note: 'Chạy lại theo yêu cầu',
    wait: null,
    waitOn: null,
    halted: null,
    avoid: null,
    resolving: null,
    // A fresh attempt is checked from the first round again.
    phase: null,
    fix: null,
    lastFix: null,
    pendingCheck: null,
    checkStalls: 0,
    reviewRounds: 0,
  };
  if (assign === 'auto' || parseAssign(assign)) patch.assign = assign;
  setTask(taskId, patch);
  if (mission.status === 'planned' || mission.status === 'paused') return store.get('tasks', taskId);
  reopenMission(mission);
  tick();
  return store.get('tasks', taskId);
}

/**
 * Send the worker a follow-up in the same session: an answer, a correction, a review
 * comment. The session already holds what the agent read and wrote, so nothing is
 * explored twice.
 */
export async function continueTask(taskId, text, { attachments: uploads = [] } = {}) {
  const task = needTask(taskId);
  notRedoing(task.missionId);
  const said = String(text || '').trim();
  if (!said) fail(400, 'Hãy nhập nội dung.');
  if (delivering.has(task.missionId)) await (chains.get(task.missionId) || Promise.resolve());
  const files = attachments.claim(uploads, task.missionId);
  if (files.length) {
    const owner = store.get('missions', task.missionId);
    if (owner) store.update('missions', owner.id, { attachments: [...(owner.attachments || []), ...files] }, { quiet: true });
  }
  const message = `${said}${attachments.describe(files)}`;
  if (task.status === 'running' && task.lastRunId && live.has(task.lastRunId)) {
    recordAsk(taskId, message);
    return messageRun(task.lastRunId, message);
  }
  const mission = needMission(task.missionId);
  const workspace = needWorkspace(task.workspaceId);
  if (mission.worktree?.removed) fail(409, 'Nhiệm vụ đã đóng (đã gộp hoặc bỏ). Hãy tạo nhiệm vụ mới.');
  // Being checked or merged, or not started yet: the message is held or made part of the task, never refused.
  if (task.status === 'running' || task.status === 'todo') {
    await tellTask(taskId, message);
    tick();
    return store.get('tasks', taskId);
  }
  // What the user asks for here is part of the task from now on, and the leader's check must know it.
  recordAsk(taskId, message);
  reopenMission(mission);
  const back = sessionRoute(task, 'Tiếp tục phiên trước theo tin nhắn của bạn');
  if (back) {
    await startTaskRun(task, mission, workspace, back, { resume: back.resume, prompt: message });
  } else {
    // No session to continue: a fresh one is told the message as part of the task.
    setTask(taskId, { status: 'todo', phase: null, fix: null, error: null, needs: null, note: `Tin nhắn của bạn: ${clip(message, 500)}` });
    tick();
  }
  return store.get('tasks', taskId);
}

/** The route that continues a task in the session that did its work, when that session can still be reached. */
function sessionRoute(task, why) {
  const last = task.lastRunId ? store.get('runs', task.lastRunId) : null;
  if (!reachable(last)) return null;
  // A session belongs to the folder it ran in. The folders of a mission that hands over into the
  // project folder are put away after each hand-over and come back at the same place before the
  // next run, so its sessions can still be reached.
  const wt = store.get('missions', task.missionId)?.worktree;
  const comesBack = Boolean(wt?.direct && !wt.removed && (samePath(last.cwd, wt.path) || (task.work && samePath(last.cwd, task.work.path))));
  if (!fs.existsSync(last.cwd) && !comesBack) return null;
  return { provider: last.provider, model: last.model, effort: last.effort || undefined, reasons: [why], resume: last.sessionId, account: last.account };
}

export function skipTask(taskId) {
  const task = needTask(taskId);
  notRedoing(task.missionId);
  if (task.status === 'running') fail(409, 'Việc đang chạy. Hãy dừng trước.');
  setTask(taskId, { status: 'skipped', needs: null, wait: null, waitOn: null, halted: null, resolving: null, phase: null, fix: null, pendingCheck: null, note: 'Bỏ qua theo yêu cầu' });
  feed(task.missionId, 'skip', `Bỏ qua «${task.title}»${(task.changedFiles || []).length && !task.merged ? ' (thay đổi của nó không được gộp)' : ''}`, { taskId });
  const mission = store.get('missions', task.missionId);
  if (mission?.status === 'attention') setMission(mission.id, { status: 'running' });
  tick();
  return store.get('tasks', taskId);
}

export async function approveTask(taskId) {
  const task = needTask(taskId);
  notRedoing(task.missionId);
  const unread = task.status === 'todo' && task.pendingCheck;
  if (!['review', 'blocked'].includes(task.status) && !unread) fail(409, 'Việc này không chờ duyệt.');
  const mission = needMission(task.missionId);
  if (mission.worktree?.removed) fail(409, 'Nhiệm vụ đã đóng (đã gộp hoặc bỏ).');
  const lost = task.needs?.type === 'record' ? store.get('runs', task.lastRunId) : null;
  if (lost?.endedAt) return recordAgain(task, mission, lost);
  feed(task.missionId, 'approve', unread ? `Bạn nhận «${task.title}» mà không chờ trưởng nhóm soát` : `Bạn duyệt «${task.title}»`, { taskId });
  if (mission.status === 'attention') setMission(mission.id, { status: 'running' });
  const patch = { needs: null, phase: null, fix: null, pendingCheck: null, wait: null, waitOn: null };
  if (task.needs?.type === 'scope') patch.scopeApproved = true;
  if (unread) patch.verdict = { verdict: 'unchecked', summary: 'Bạn nhận kết quả mà không chờ trưởng nhóm soát', round: (task.reviewRounds || 0) + 1, at: Date.now(), runId: null };
  if (isolated(mission) && isWriter(task) && task.work && !task.merged) {
    // Out of the queue while it is merged, so the scheduler does not start it again.
    setTask(taskId, { ...patch, ...(unread ? { status: 'running' } : {}) });
    await hold(taskId, integrate(taskId));
  } else {
    setTask(taskId, { ...patch, status: 'done' });
  }
  tick();
  return store.get('tasks', taskId);
}

/** The step after the task's last run failed (see endFailed): it is done now, as if that run had just ended. */
async function recordAgain(task, mission, run) {
  feed(mission.id, 'note', `Ghi nhận lại kết quả của «${task.title}»`, { taskId: task.id });
  if (mission.status === 'attention') setMission(mission.id, { status: 'running' });
  setTask(task.id, { status: 'running', phase: null, needs: null, error: null });
  await hold(task.id, replay(task.id, run));
  tick();
  const after = store.get('tasks', task.id);
  if (after?.needs?.type === 'record') fail(409, `Vẫn chưa ghi nhận được. ${after.needs.text}`);
  return after;
}

/** Ask the leader to read a finished mission against its goal, whatever the review setting was. */
export function reviewMission(missionId) {
  notRedoing(missionId);
  const mission = needMission(missionId);
  if (!['review', 'done'].includes(mission.status) || mission.worktree?.removed) fail(409, 'Chỉ soát được nhiệm vụ đã chạy xong và chưa đóng.');
  if (!tasksOf(missionId).some((t) => t.status === 'done' && isWriter(t))) fail(409, 'Nhiệm vụ này không có thay đổi nào để soát.');
  const review = checksMission(mission) ? mission.review : checksTasks(mission) ? 'both' : 'mission';
  setMission(missionId, { review, finalSig: null, finalRounds: 0, status: 'running', note: null });
  tick();
  return store.get('missions', missionId);
}

/**
 * Carry on a session Claude Code already has for this folder, as a one-task mission.
 * The session is forked, so the original stays as it was (it may be open elsewhere),
 * and the work runs in the folder itself, where that session's files are.
 */
export async function continueSession(workspaceId, sessionId, { text, assign, toolset } = {}) {
  const workspace = needWorkspace(workspaceId);
  const session = sessionInfo(workspace.path, sessionId) || fail(404, 'Không tìm thấy phiên này trong thư mục dự án.');
  const message = String(text || '').trim();
  if (!message) fail(400, 'Hãy nhập việc cần làm tiếp.');
  if (!session.provider) fail(409, 'Không xác định được phiên này chạy bằng Claude hay DeepSeek.');
  const pinned = parseAssign(assign);
  if (pinned && pinned.provider !== session.provider) {
    fail(400, `Phiên này chạy bằng ${LABEL[session.provider]}, nên chỉ tiếp tục được bằng model của ${LABEL[session.provider]}.`);
  }
  const ready = providers.availability(session.provider);
  if (!ready.ok) fail(409, `${ready.reason}. Phiên này chỉ tiếp tục được bằng ${LABEL[session.provider]}.`);
  return createMission({
    workspaceId,
    mode: 'single',
    goal: message,
    assign: pinned ? assign : `${session.provider}:${session.model}`,
    session: {
      id: session.id,
      title: session.title,
      context: session.context || null,
      ...(session.provider === 'claude' ? { account: claude.activeAccount().id } : {}),
    },
    // Coming back to the same Claude session lands in the same line of work.
    thread: session.title || undefined,
    toolset,
  });
}

export async function taskDiff(taskId, { full = false } = {}) {
  const context = full ? FULL_CONTEXT : undefined;
  const task = needTask(taskId);
  const mission = needMission(task.missionId);
  const workspace = needWorkspace(task.workspaceId);
  if (mission.worktree) {
    const work = task.work;
    if (!work) return { files: [], added: 0, removed: 0, patch: '' };
    if (mission.worktree.discarded) fail(410, 'Nhiệm vụ đã bị bỏ, thay đổi của việc này không còn.');
    const files = task.changedFiles || [];
    if (!work.removed && fs.existsSync(work.path) && !task.merged) {
      // Still on its own branch: show what it would add to the mission, including unsaved edits.
      const base = (await git.mergeBase(work.path, 'HEAD', mission.worktree.branch)) || work.baseSha;
      return git.diffWorking(work.path, { base, context });
    }
    if (!files.length || !work.tipSha) return { files: [], added: 0, removed: 0, patch: '' };
    return git.diffRange(repoOf(mission, workspace), work.baseSha, work.tipSha, files, { context });
  }
  const files = task.changedFiles || [];
  if (!files.length) return { files: [], added: 0, removed: 0, patch: '', inplace: true };
  if (!(await git.isRepo(workspace.path))) {
    const runs = store.list('runs').filter((r) => r.taskId === taskId && r.kind === 'task');
    return historyDiff(workspace.path, runs, files, { full });
  }
  return { ...(await git.diffWorking(workspace.path, { only: files, context })), inplace: true };
}

// ====================================================================== file ownership

/** Editing tasks whose changes are not integrated yet: they still hold their files. */
function holders(mission, except) {
  return tasksOf(mission.id).filter((t) => {
    if (t.id === except?.id || !isWriter(t)) return false;
    if (t.status === 'running') return true;
    return ['review', 'blocked', 'failed'].includes(t.status) && !t.merged && (t.changedFiles || []).length > 0;
  });
}

/** Editing tasks with a run under way in this folder, other than this one. A run of no known task counts as holding everything. */
function folderWriters(task, folder) {
  const ids = new Set(store.list('runs').filter((r) => ACTIVE_RUN.includes(r.status) && r.writes && r.taskId !== task.id && samePath(r.cwd, folder)).map((r) => r.taskId || null));
  return [...ids].map((id) => (id && store.get('tasks', id)) || { id: null, title: 'một lượt khác', files: [] });
}

/** Why an editing task cannot start right now, or null. */
function heldBack(task, mission, workspace) {
  if (!isWriter(task)) return null;
  if (!isolated(mission)) {
    // Everyone edits the one folder. Tasks that declared different files still run side by side:
    // an edit to a file another running task holds is refused on the spot, and Claude Code itself
    // refuses to write over a file that changed since the agent last read it. A task that
    // declared no files keeps the folder to itself.
    const mine = claimsOf(task);
    for (const other of folderWriters(task, workspace.path)) {
      const hit = claimsOverlap(mine, claimsOf(other));
      if (hit) return `Chờ «${clip(other.title, 36)}»: ${hit.includes('**') ? 'một trong hai việc chưa khai báo tệp' : `cùng sửa ${hit[0]}`} (đang sửa thẳng trong thư mục)`;
    }
    return null;
  }
  const mine = claimsOf(task);
  for (const other of holders(mission, task)) {
    const hit = claimsOverlap(mine, claimsOf(other));
    if (hit) return `Chờ «${clip(other.title, 36)}»: ${hit.includes('**') ? 'một trong hai việc chưa khai báo tệp' : `cùng sửa ${hit[0]}`}`;
  }
  return null;
}

/** A tool call that needs approval: file ownership first, then the workspace's policy, then a person. */
// Commands that change what is installed. In a working folder whose dependency folder is a
// link, they would change the user's own checkout, and two agents doing it at once would break it.
// Matched only where a command starts (the beginning, or after ; & | ( or a new line), so that
// a search for the words "npm install" or a commit message that mentions them still runs.
const PACKAGE_CHANGE = new RegExp(
  String.raw`(?:^|[;&|(\n])\s*(?:sudo\s+)?(?:` +
    String.raw`(?:npm|pnpm|yarn|bun)(?:\.cmd|\.exe)?\s+(?:i|install|ci|add|remove|rm|uninstall|un|update|up|upgrade|dedupe|prune|link|unlink|rebuild)\b` +
    String.raw`|(?:py(?:thon3?)?\s+-m\s+)?pip3?(?:\.exe)?\s+(?:install|uninstall)\b` +
    String.raw`|poetry\s+(?:install|add|remove|update)\b` +
    String.raw`|composer\s+(?:install|update|require|remove)\b` +
    String.raw`|bundle\s+(?:install|update)\b` +
    ')',
  'i',
);
const REMOVES = /\b(rm|rmdir|del|rd|erase|mv|move|ren|rename|rimraf|Remove-Item|Move-Item|Rename-Item)\b/i;

// The same commands as rules for the CLI itself. The check above only sees a command the CLI
// asks about; a project whose own settings allow "npm" would never ask. A deny rule on the
// command line is applied first and wins over every allow rule.
const PACKAGE_COMMANDS = [
  ...['npm', 'pnpm', 'yarn', 'bun'].flatMap((tool) => ['i', 'install', 'ci', 'add', 'remove', 'rm', 'uninstall', 'update', 'up', 'upgrade', 'dedupe', 'prune', 'link', 'rebuild'].map((verb) => `${tool} ${verb}`)),
  ...['pip', 'pip3'].flatMap((tool) => ['install', 'uninstall'].map((verb) => `${tool} ${verb}`)),
  ...['install', 'add', 'remove', 'update'].map((verb) => `poetry ${verb}`),
  ...['install', 'update', 'require', 'remove'].map((verb) => `composer ${verb}`),
  ...['install', 'update'].map((verb) => `bundle ${verb}`),
];

// Sending code off this machine is the user's move alone, made with the pull request button.
// Every run of every agent refuses the commands that publish, whatever the workspace lets
// agents run and whatever the user's own permission rules allow: nothing reaches a remote
// without the user knowing.
const PUBLISH_RULES = ['git push', 'gh pr create', 'gh pr merge', 'gh repo create', 'gh release create'].map((command) => `Bash(${command}:*)`);
const PUBLISHES = /(?:^|[;&|(\n])\s*(?:git\s+(?:-C\s+\S+\s+)?push\b|gh\s+(?:pr\s+(?:create|merge)|repo\s+create|release\s+create)\b)/i;

/** Why a command must not run because it publishes, or null. */
function publishGuard(item) {
  if (item.tool !== 'Bash' && item.tool !== 'PowerShell') return null;
  if (!PUBLISHES.test(String(item.input?.command || ''))) return null;
  return 'Lệnh này đưa mã ra ngoài máy (đẩy nhánh, mở hoặc gộp pull request). Việc đó chỉ người dùng làm, bằng nút trên bảng. Nếu cần, hãy ghi vào báo cáo.';
}

/** Deny rules for a run whose working folder shares dependency folders with the user's checkout. */
function depsDenyRules(cwd, workspace) {
  if (!workspace || workspace.settings?.depsLocked === false || !sharedLinksIn(cwd, workspace).length) return [];
  return PACKAGE_COMMANDS.map((command) => `Bash(${command}:*)`);
}

/** The dependency folders that are links in this working folder, i.e. shared with the user's checkout. */
function sharedLinksIn(cwd, workspace) {
  return sharedOf(workspace).filter((name) => {
    try {
      return fs.lstatSync(path.join(cwd, name)).isSymbolicLink();
    } catch {
      return false;
    }
  });
}

/** Why a tool call must not touch the shared dependency folders, or null. */
function depsGuard(ctx, item, workspace) {
  if (!workspace || workspace.settings?.depsLocked === false) return null;
  const links = sharedLinksIn(ctx.cwd, workspace);
  if (!links.length) return null;
  const shared = `${links.join(', ')} ở đây là thư mục dùng chung với thư mục dự án của người dùng`;
  if (EDIT_TOOLS.has(item.tool)) {
    const rel = relPath(ctx.cwd, String(item.input?.file_path || item.input?.notebook_path || '')).replace(/\\/g, '/');
    if (links.some((name) => rel === name || rel.startsWith(`${name}/`))) return `Không sửa tệp trong ${rel.split('/')[0]}: ${shared}. Nếu cần đổi một gói, hãy ghi vào báo cáo.`;
    return null;
  }
  if (item.tool !== 'Bash' && item.tool !== 'PowerShell') return null;
  const command = String(item.input?.command || '');
  if (PACKAGE_CHANGE.test(command)) return `Lệnh này cài, gỡ hoặc cập nhật gói, mà ${shared}. Đừng thay đổi nó: ghi vào báo cáo gói nào còn thiếu hoặc cần đổi.`;
  const plain = command.replace(/\\/g, '/');
  if (REMOVES.test(command) && links.some((name) => plain.includes(name))) return `Lệnh này xoá hoặc dời ${links.find((name) => plain.includes(name))}, mà ${shared}. Đừng đụng tới nó.`;
  return null;
}

function decideTool(ctx, item) {
  const blocked = publishGuard(item) || depsGuard(ctx, item, store.get('workspaces', ctx.workspaceId));
  if (blocked) return { verdict: 'deny', message: blocked };
  if (EDIT_TOOLS.has(item.tool)) {
    if (ctx.readOnly) {
      return { verdict: 'deny', message: 'Vai trò này chỉ đọc. Hãy ghi điều cần sửa vào báo cáo thay vì sửa tệp.' };
    }
    const target = String(item.input?.file_path || item.input?.notebook_path || '');
    const rel = relPath(ctx.cwd, target);
    const inside = target && rel !== target;
    if (inside) {
      const task = ctx.taskId ? store.get('tasks', ctx.taskId) : null;
      const mission = task ? store.get('missions', task.missionId) : null;
      if (task && mission) {
        const declared = (task.files || []).map(normClaim).filter(Boolean);
        const mineByPlan = !declared.length || pathInClaims(rel, declared);
        if (!mineByPlan) {
          // On branches: the team's work not merged yet. In the folder itself: whoever edits there right now.
          const others = isolated(mission) ? holders(mission, task) : folderWriters(task, ctx.cwd).filter((other) => other.id);
          const owner = others.find((other) => pathInClaims(rel, claimsOf(other)));
          if (owner) {
            return {
              verdict: 'deny',
              message: `Tệp ${rel} thuộc việc "${owner.title}" đang làm song song, nên không được sửa ở đây. Hãy ghi điều bạn cần ở tệp đó vào báo cáo.`,
            };
          }
          const key = normClaim(rel);
          if (!(task.touched || []).includes(key)) store.update('tasks', task.id, { touched: [...(task.touched || []), key] }, { quiet: true });
        }
      }
      return 'allow';
    }
  }
  const workspace = store.get('workspaces', ctx.workspaceId);
  const policy = workspace?.settings?.permission || getSettings().run.permission;
  if (policy === 'allow') return 'allow';
  if (policy === 'deny') return 'deny';
  const command = String(item.input?.command || '').trim();
  const hit = (workspace?.settings?.allow || []).some((rule) => rule.tool === item.tool && (!rule.prefix || command.startsWith(rule.prefix)));
  return hit ? 'allow' : 'ask';
}

// ====================================================================== integrating a task's work

/** Give an editing task its own branch and folder, or bring an existing one up to date. */
async function prepareWork(task, mission, workspace, { resolving = false } = {}) {
  await wake(mission, workspace);
  if (!isolated(mission) || !isWriter(task)) return;
  const wt = mission.worktree;
  if (!task.work || task.work.removed || !fs.existsSync(task.work.path)) {
    const from = await git.tip(wt.path);
    // The agent's session belongs to the folder it began in. A new folder goes by the task's id alone:
    // what its name is longer, every file in it is too (see roomFor).
    const { path: target, branch } = task.work || {
      path: `${wt.path}--${task.id.slice(2)}${nth(mission)}`,
      branch: `wbt/${mission.id.slice(-6)}/${slugify(task.key, 24)}-${task.id.slice(-6)}${nth(mission)}`,
    };
    const made = await git.createWorktreeAt(repoOf(mission, workspace), target, branch, from, sharedOf(workspace));
    if (!made.ok) throw new Error(`Không tạo được thư mục làm việc: ${clip(made.error, 200)}`);
    await git.carryClaudeDir(workspace.path, target);
    const links = await git.linkShared(workspace.path, target, sharedOf(workspace), { gitDir: wt.repo || null, envMode: envModeOf(workspace) });
    store.update('tasks', task.id, { work: { path: target, branch, baseSha: from, tipSha: from, createdAt: now(), links }, merged: false }, { quiet: true });
    return;
  }
  if (resolving) return;
  // Coming back to a task after others were integrated: start from the team's current state.
  if ((await git.aheadCount(task.work.path, 'HEAD', wt.branch)) > 0) {
    await git.mergeClean(task.work.path, wt.branch, 'wb: cập nhật từ nhánh tích hợp');
  }
}

/** Commit what a run left in the task's folder and work out which files are this task's own. */
async function recordWork(task, mission, { done }) {
  const work = task.work;
  const save = () => git.commitAll(work.path, `${done ? 'wb' : 'wb (dở)'}: ${clip(task.title, 200)}`);
  let commit = await save();
  if (!commit.ok) {
    // Most often a file another program holds for a moment.
    await sleep(1500);
    commit = await save();
    // Going on would call the task finished with nothing in it, and its folder would be cleared away later.
    if (!commit.ok) throw new Error(`git không commit được: ${clip(commit.error || 'không rõ lý do', 300)}`);
  }
  const tipSha = commit.sha || (await git.tip(work.path));
  const base = (await git.mergeBase(work.path, 'HEAD', mission.worktree.branch)) || work.baseSha;
  const own = await git.changedBetween(work.path, base, tipSha);
  const changedFiles = [...new Set([...(task.changedFiles || []), ...own])];
  let diffStat = { files: changedFiles.length, added: 0, removed: 0 };
  let trouble = null;
  if (changedFiles.length) {
    // Numbers for the board. The work itself is safe on its branch by now, so a count that fails holds nothing up.
    const count = await git.diffNumbers(work.path, work.baseSha, tipSha, changedFiles);
    if (count.ok) diffStat = { files: count.files, added: count.added, removed: count.removed };
    else {
      diffStat = { files: changedFiles.length, added: null, removed: null };
      trouble = `Không đếm được số dòng thay đổi: ${clip(count.error, 200)}`;
    }
  }
  return { work: { ...work, tipSha }, changedFiles, diffStat, merged: own.length ? false : task.merged, trouble };
}

/** Merge a finished task into the mission's integration branch. One merge at a time per mission. */
function integrate(taskId, { quiet = false } = {}) {
  const first = store.get('tasks', taskId);
  if (!first) return Promise.resolve();
  return enqueue(first.missionId, async () => {
    const task = store.get('tasks', taskId);
    const mission = task && store.get('missions', task.missionId);
    const workspace = task && store.get('workspaces', task.workspaceId);
    if (!task || !mission || !workspace || !isolated(mission) || !task.work || task.work.removed) return;
    const outside = isWriter(task) ? outsideScopeFiles(task, mission) : [];
    if (outside.length) {
      const thread = store.get('threads', mission.threadId);
      setTask(taskId, {
        status: 'review',
        phase: null,
        needs: {
          type: 'scope',
          files: outside,
          text: `Việc này sửa ${outside.length} tệp ngoài thư mục của luồng (${(thread?.scope || []).join(', ')}): ${outside.slice(0, 6).join(', ')}. Chưa tự gộp: hãy xem thay đổi rồi bấm Duyệt nếu muốn gộp.`,
        },
      });
      feed(mission.id, 'note', `«${task.title}» sửa tệp ngoài thư mục của luồng (${outside.slice(0, 6).join(', ')}): tạm dừng gộp, chờ bạn duyệt`, { taskId });
      notify('review', 'Việc sửa tệp ngoài thư mục của luồng', `${task.title}: ${outside.slice(0, 4).join(', ')}`, { missionId: mission.id, taskId });
      return;
    }
    const wt = mission.worktree;
    if ((await git.aheadCount(wt.path, 'HEAD', task.work.branch)) === 0) {
      setTask(taskId, { status: 'done', merged: true, mergedAt: now(), needs: null });
      return;
    }
    let merged;
    try {
      merged = await git.mergeInto(wt.path, task.work.branch, `wb: ${task.title}`);
    } catch (error) {
      setTask(taskId, { status: 'blocked', needs: { type: 'conflict', files: [], text: `Không gộp được: ${clip(error.message, 200)}. Thay đổi của việc này vẫn nguyên trên nhánh ${task.work.branch}.` } });
      return;
    }
    if (merged.ok) {
      if (merged.stashed) feed(mission.id, 'note', 'Thư mục tích hợp có tệp lạ cản việc gộp: đã cất vào git stash rồi gộp tiếp');
      setTask(taskId, { status: 'done', merged: true, mergedAt: now(), needs: null, avoid: null, resolving: null });
      feed(mission.id, 'task-merged', `Đã gộp «${task.title}» vào nhánh tích hợp (${(task.changedFiles || []).length} tệp)`, { taskId });
      return;
    }
    await onConflict(task, mission, workspace, merged.conflicts, merged.error, { quiet });
  });
}

/** @param o.quiet  no agent is started for it now: the user is asked instead */
async function onConflict(task, mission, workspace, conflicts, detail, { quiet = false } = {}) {
  const files = conflicts.length ? conflicts : [];
  const where = files.length ? files.slice(0, 6).join(', ') : clip(detail || 'không rõ tệp', 160);
  feed(mission.id, 'conflict', `«${task.title}» đụng với thay đổi đã gộp trước đó ở: ${where}. Không có gì bị ghi đè, thay đổi của việc này vẫn nằm trên nhánh riêng`, { taskId: task.id });
  const tries = task.resolveTries || 0;
  if (!files.length || !getSettings().run.autoResolve || tries >= 2 || quiet || redoing.has(mission.id)) {
    setTask(task.id, {
      status: 'blocked',
      needs: { type: 'conflict', files, text: `Thay đổi của việc này đụng với việc khác ở: ${where}. Chưa gộp, không mất gì: thay đổi vẫn nằm trên nhánh ${task.work.branch}.` },
    });
    notify('blocked', 'Xung đột khi gộp', `${task.title}: ${where}`, { missionId: mission.id, taskId: task.id });
    return;
  }
  await startResolution(task.id);
}

/**
 * Let the task's own agent combine its work with the team's. Workboard opens the
 * merge in the task's folder (so the conflict markers are in the files), the agent
 * edits them in the session that wrote the code, and Workboard checks and commits.
 */
async function startResolution(taskId) {
  const task = needTask(taskId);
  const mission = needMission(task.missionId);
  const workspace = needWorkspace(task.workspaceId);
  if (!isolated(mission) || !task.work || task.work.removed) fail(409, 'Việc này không có nhánh riêng để gộp.');
  const dir = task.work.path;
  const branch = mission.worktree.branch;
  const snapshot = { base: await git.mergeBase(dir, 'HEAD', branch), ours: await git.tip(dir), theirs: await git.tip(mission.worktree.path) };
  const open = await git.mergeOpen(dir, branch);
  if (open.clean) {
    await git.concludeMerge(dir, `wb: cập nhật «${task.title}» từ nhánh tích hợp`);
    store.update('tasks', taskId, { work: { ...task.work, tipSha: await git.tip(dir) } }, { quiet: true });
    // Not waited for: this may itself run inside the mission's queue, where the merge has to wait its turn.
    hold(taskId, integrate(taskId)).catch((error) => {
      console.error('[workboard] merge task:', error);
      return endFailed(task.lastRunId, error);
    });
    return;
  }
  if (!open.conflicts.length) {
    await git.abortMerge(dir);
    setTask(taskId, { status: 'blocked', needs: { type: 'conflict', files: [], text: `Git không gộp được: ${clip(open.error, 200)}` } });
    return;
  }
  const last = task.lastRunId ? store.get('runs', task.lastRunId) : null;
  const sameSession = reachable(last) && samePath(last.cwd, dir);
  const route = sameSession
    ? { provider: last.provider, model: last.model, effort: last.effort, reasons: ['Chính agent của việc này gộp hai bên, trong phiên nó đã viết code'], account: last.account }
    : await settled(() => decideRoute({ ...routeArgs(workspace), tier: nextTier(task.tier) || 'heavy', assign: task.assign, availability: availabilityNow() }));
  if (gone(mission.id)) return;
  if (route.wait) {
    await git.abortMerge(dir);
    setTask(taskId, { status: 'blocked', needs: { type: 'conflict', files: open.conflicts, text: `Chưa có agent để gộp: ${route.wait.reason}.` } });
    return;
  }
  setTask(taskId, { resolving: { ...snapshot, files: open.conflicts }, resolveTries: (task.resolveTries || 0) + 1, needs: null });
  feed(mission.id, 'conflict', `Giao ${whoIs(route)} gộp hai bên cho «${task.title}»`, { taskId });
  reopenMission(mission);
  await startTaskRun(store.get('tasks', taskId), mission, workspace, route, {
    resume: sameSession ? last.sessionId : undefined,
    prompt: conflictPrompt({ files: open.conflicts, branch }),
    resolving: true,
  });
}

export async function resolveTask(taskId) {
  const task = needTask(taskId);
  notRedoing(task.missionId);
  if (task.status === 'running') fail(409, 'Việc đang chạy.');
  if (task.needs?.type !== 'conflict') fail(409, 'Việc này không có xung đột cần gộp.');
  store.update('tasks', taskId, { resolveTries: 0 }, { quiet: true });
  await hold(taskId, startResolution(taskId));
  return store.get('tasks', taskId);
}

/** The agent says the conflict is resolved: verify before believing it. */
async function finishResolution(task, mission, out, proc, { quiet = false } = {}) {
  const state = task.resolving;
  const dir = task.work.path;
  const giveUp = async (text) => {
    await git.abortMerge(dir);
    setTask(task.id, { status: 'blocked', resolving: null, needs: { type: 'conflict', files: state.files, text } });
    notify('blocked', 'Chưa gộp được', `${task.title}: ${clip(text, 140)}`, { missionId: mission.id, taskId: task.id });
  };
  const status = parseStatus(proc.stats.resultText);
  if (out.status !== 'done' || status.state === 'blocked' || status.state === 'needs_input') {
    return giveUp(`Agent không gộp được hai bên${status.detail ? `: ${status.detail}` : out.error ? `: ${clip(out.error, 200)}` : ''}. Thay đổi của việc này vẫn nguyên trên nhánh ${task.work.branch}.`);
  }
  const left = git.markersIn(dir, state.files);
  if (left.length) return giveUp(`Agent chưa gỡ hết dấu xung đột ở: ${left.join(', ')}. Đã huỷ lần gộp này, không mất gì.`);

  const check = await git.lossCheck(dir, state);
  const concluded = await git.concludeMerge(dir, `wb: gộp thay đổi của đội vào «${task.title}»`);
  if (!concluded.ok) return giveUp(`Không ghi được kết quả gộp: ${clip(concluded.error, 200)}`);
  const patch = {
    resolving: null,
    result: clip(stripStatus(proc.stats.resultText), 8000),
    work: { ...task.work, tipSha: concluded.sha },
    mergeCheck: check,
  };
  const suspect = check.filter((f) => f.suspicious);
  if (suspect.length) {
    const lines = suspect.map((f) => (f.deleted ? `${f.file} bị xoá` : `${f.file}: thiếu ${f.theirs.missing}/${f.theirs.added} dòng của đội, ${f.ours.missing}/${f.ours.added} dòng của việc này`));
    setTask(task.id, {
      ...patch,
      status: 'review',
      needs: { type: 'merge-check', files: suspect.map((f) => f.file), text: `Sau khi gộp có thể thiếu code: ${lines.join('; ')}. Chưa đưa vào nhánh tích hợp. Hãy xem tab Thay đổi rồi duyệt, hoặc nhắn agent sửa.` },
    });
    feed(mission.id, 'conflict', `Gộp xong «${task.title}» nhưng có dấu hiệu thiếu code, chờ bạn xem`, { taskId: task.id });
    notify('review', 'Cần bạn xem kết quả gộp', task.title, { missionId: mission.id, taskId: task.id });
    return;
  }
  const kept = check.reduce((n, f) => n + (f.ours?.added || 0) + (f.theirs?.added || 0), 0);
  setTask(task.id, patch);
  feed(mission.id, 'conflict', `Đã gộp hai bên cho «${task.title}», giữ đủ thay đổi của cả hai (kiểm ${kept} dòng ở ${check.length} tệp)`, { taskId: task.id });
  await integrate(task.id, { quiet });
}

// ====================================================================== runs

/**
 * The tool profile of a task's run. What the user picked for the request wins, then the general
 * setting when it is not "auto". On "auto": the leader's choice for the task, or for a task no
 * leader planned, full only when its request names a skill, MCP server or plugin of this machine.
 */
function toolsetFor(mission, task, workspace) {
  if (mission?.toolset === 'full' || mission?.toolset === 'lean') return mission.toolset;
  const general = getSettings().run.toolset;
  if (general === 'full' || general === 'lean') return general;
  if (task?.toolset === 'full' || task?.toolset === 'lean') return task.toolset;
  return namesFullTool(`${task?.title || ''}\n${task?.brief || ''}`, toolInventory(workspace?.path)) ? 'full' : 'lean';
}

/**
 * Files other tasks hold, as absolute paths in this run's folder: a Google run is told up front
 * not to write them, since agy cannot ask about each edit the way Claude Code does. Only plain
 * paths are listed (agy rules take a file or a folder, not a pattern), and none this task owns.
 */
function heldElsewhere(run, cwd) {
  const task = run.taskId ? store.get('tasks', run.taskId) : null;
  const mission = task ? store.get('missions', task.missionId) : null;
  if (!task || !mission || !isWriter(task) || !cwd) return [];
  const mine = claimsOf(task).filter((claim) => claim !== '**');
  const others = isolated(mission) ? holders(mission, task) : folderWriters(task, cwd).filter((other) => other.id);
  const out = new Set();
  for (const other of others) {
    for (const claim of claimsOf(other)) {
      if (claim === '**' || /[*?[]/.test(claim) || (mine.length && pathInClaims(claim, mine))) continue;
      out.add(path.join(cwd, claim));
    }
  }
  return [...out].slice(0, 200);
}

/** B1: Stall detection threshold in ms (0 disables it). */
function stallThresholdMs() {
  const envMs = Number(process.env.WORKBOARD_STALL_MS);
  if (Number.isFinite(envMs) && envMs > 0) return envMs;
  const mins = Number(getSettings().run.stallMinutes || 0);
  return mins > 0 ? mins * 60_000 : 0;
}

let stallTimer = null;
let stallIntervalMs = 0;

function sweepStalled() {
  const threshold = stallThresholdMs();
  if (!threshold || !live.size) return;
  const nowMs = Date.now();
  for (const [runId, entry] of live) {
    const run = store.get('runs', runId);
    if (!run || !ACTIVE_RUN.includes(run.status)) continue;
    if (run.pendingPermission) continue;
    if (entry.stalledNotified) continue;
    const idle = nowMs - (entry.lastActivityAt || entry.startedAt || nowMs);
    if (idle >= threshold) {
      entry.stalledNotified = true;
      store.update('runs', runId, { stalledAt: now() });
      const task = run.taskId ? store.get('tasks', run.taskId) : null;
      const label = task ? `«${task.title}»` : run.kind;
      feed(run.missionId, 'note', `Agent đang chạy ${label} im lặng lâu bất thường (${fmtDuration(idle)} không có tiến triển)`, { taskId: run.taskId, runId });
      notify('stall', 'Agent im lặng lâu bất thường', `${task ? task.title : run.kind}: ${fmtDuration(idle)} chưa có tín hiệu`, { missionId: run.missionId, taskId: run.taskId, runId });
    }
  }
}

function ensureStallTimer() {
  const threshold = stallThresholdMs();
  if (!threshold || !live.size) {
    if (stallTimer) {
      clearInterval(stallTimer);
      stallTimer = null;
      stallIntervalMs = 0;
    }
    return;
  }
  const interval = Math.max(50, Math.min(15_000, Math.floor(threshold / 2)));
  if (stallTimer && stallIntervalMs === interval) return;
  clearInterval(stallTimer);
  stallIntervalMs = interval;
  stallTimer = setInterval(sweepStalled, interval);
  stallTimer.unref?.();
}

function launch(run, spec, onExit) {
  const settings = getSettings();
  const owner = store.get('missions', run.missionId);
  // A leader's run only reads, so it is always lean. A task's run: see toolsetFor.
  const task = run.taskId ? store.get('tasks', run.taskId) : null;
  const toolset = task ? toolsetFor(owner, task, store.get('workspaces', run.workspaceId)) : 'lean';
  store.update('runs', run.id, { toolset }, { quiet: true });
  // Decided on "auto" for a task no leader planned: kept, so the board shows it and its later runs agree.
  if (task && !task.toolset && !owner?.toolset && settings.run.toolset === 'auto') store.update('tasks', task.id, { toolset }, { quiet: true });
  // A mission with attached files lets its runs read the folder that holds them.
  const addDirs = owner?.attachments?.length ? [attachments.missionDir(owner.id)] : [];
  // The CLI itself refuses publishing commands in every run, and package commands where the
  // dependency folders are links into the user's checkout.
  // mcp__workboard: with the full profile an agent would see Workboard's own tools, and must not hand work to another team.
  const deny = [...PUBLISH_RULES, 'mcp__workboard', ...depsDenyRules(spec.cwd, store.get('workspaces', run.workspaceId))];
  const perRun = settings.run.maxTokensPerRun || 0;
  const cap = missionCapFor(owner);
  const remaining = cap > 0 ? Math.max(1, cap - missionTokensFor(run.missionId)) : 0;
  const effectiveMax = perRun > 0 && remaining > 0 ? Math.min(perRun, remaining) : perRun || remaining || 0;
  const base = { toolset, maxTokens: effectiveMax, addDirs, deny, ...spec };
  let proc;
  if (spec.provider === 'google') {
    // agy asks nobody: what the run may do is settled now, from the policy decideTool applies call by call.
    const workspace = store.get('workspaces', run.workspaceId);
    const account = google.runAs(spec.account);
    spec.account = account.id;
    base.account = account.id;
    store.update('runs', run.id, { account: account.id }, { quiet: true });
    proc = new AgyRun({
      ...base,
      account,
      readOnly: spec.readOnly ?? run.writes === false,
      policy: workspace?.settings?.permission || settings.run.permission,
      allow: (workspace?.settings?.allow || []).filter((r) => r.tool === 'Bash' || r.tool === 'PowerShell').map((r) => r.prefix).filter(Boolean),
      protect: heldElsewhere(run, spec.cwd),
    });
  } else if (spec.provider === 'claude') {
    // The run is Claude Code itself, signed in as this account (CLAUDE_CONFIG_DIR).
    const account = claude.runAs(spec.account);
    spec.account = account.id;
    base.account = account.id;
    base.env = claude.envFor(account);
    store.update('runs', run.id, { account: account.id }, { quiet: true });
    proc = new RunProcess(base);
  } else if (spec.provider === 'chatgpt') {
    // The run is Codex itself, signed in as this ChatGPT account (CODEX_HOME when added).
    const account = chatgpt.runAs(spec.account);
    spec.account = account.id;
    base.account = account.id;
    base.env = account.env;
    base.efforts = chatgpt.effortsOf(spec.model);
    store.update('runs', run.id, { account: account.id }, { quiet: true });
    proc = new CodexRun(base);
  } else {
    // Claude and DeepSeek are both Claude Code: as it is signed in on this machine, or with the DeepSeek key.
    proc = new RunProcess(base);
  }
  const entry = {
    proc,
    seq: 0,
    tail: [],
    stream: fs.createWriteStream(path.join(paths.runs, `${run.id}.jsonl`), { flags: 'a' }),
  };
  entry.stream.on('error', () => {});
  entry.startedAt = Date.now();
  entry.lastActivityAt = entry.startedAt;
  entry.stalledNotified = false;
  entry.warmKey = spec.system === WORKER_SYSTEM ? warmKey(spec, toolset) : null;
  live.set(run.id, entry);
  ensureStallTimer();

  const touch = () => {
    entry.lastActivityAt = Date.now();
    if (entry.stalledNotified) {
      entry.stalledNotified = false;
      store.update('runs', run.id, { stalledAt: null }, { quiet: true });
    }
  };

  const sync = debounce(() => {
    const st = proc.stats;
    store.update(
      'runs',
      run.id,
      {
        status: 'running',
        sessionId: st.sessionId,
        actualModel: st.actualModel,
        usage: st.usage,
        tools: st.tools,
        todos: st.todos,
        activity: st.activity,
        files: st.files,
        eventCount: entry.seq,
      },
      { quiet: true },
    );
  }, 350);

  proc.on('event', (event) => {
    touch();
    if (entry.warmKey && !entry.warmed && ['say', 'think', 'tool'].includes(event.k)) {
      entry.warmed = true;
      warmAt.set(entry.warmKey, Date.now());
      tick();
    }
    event.i = ++entry.seq;
    entry.tail.push(event);
    if (entry.tail.length > 800) entry.tail.shift();
    entry.stream.write(`${JSON.stringify(event)}\n`);
    bus.emit('run-event', { runId: run.id, event });
  });
  proc.on('update', () => {
    touch();
    sync();
  });
  proc.on('raw', touch);
  proc.on('ratelimit', (info) => {
    if (spec.provider === 'claude') providers.recordRateLimit(info, spec.account);
    if (spec.provider === 'chatgpt') providers.recordChatGPTRateLimit(info, spec.account);
  });
  proc.on('permission', (item) => {
    touch();
    store.update('runs', run.id, {
      pendingPermission: { requestId: item.requestId, tool: item.tool, label: item.label, detail: item.detail, reason: item.reason, at: item.at },
    });
    const task = run.taskId ? store.get('tasks', run.taskId) : null;
    notify('permission', 'Agent cần bạn duyệt một thao tác', `${task ? `${task.title}: ` : ''}${item.label}`, { missionId: run.missionId, taskId: run.taskId, runId: run.id });
  });
  proc.on('exit', async (out) => {
    sync.flush();
    entry.stream.end();
    live.delete(run.id);
    ensureStallTimer();
    finalizeRun(run.id, proc, out, spec, entry.seq);
    try {
      await hold(run.taskId || run.missionId, (async () => onExit(out, proc))());
    } catch (error) {
      console.error(`[workboard] run ${run.id} exit handler:`, error);
      await endFailed(run.id, error);
    }
    tick();
  });
  proc.start();
  store.update('runs', run.id, { status: 'running' });
}

function finalizeRun(runId, proc, out, spec, eventCount) {
  const st = proc.stats;
  // A Google or ChatGPT run is paid for by the subscription: no price per token.
  let costUsd = spec.provider === 'google' || spec.provider === 'chatgpt' ? null : st.costCli;
  if (spec.provider === 'deepseek') {
    const perModel = Object.entries(st.models || {});
    const priced = perModel.length
      ? perModel.map(([model, usage]) => providers.deepseekCost(model, usage))
      : [providers.deepseekCost(st.actualModel || spec.model, st.usage)];
    costUsd = priced.every((c) => c === null) ? null : priced.reduce((sum, c) => sum + (c || 0), 0);
  }
  store.update('runs', runId, {
    status: out.status,
    endedAt: now(),
    sessionId: st.sessionId,
    actualModel: st.actualModel,
    usage: st.usage,
    costUsd,
    turns: st.turns,
    tools: st.tools,
    files: st.files,
    todos: st.todos,
    denials: st.denials,
    activity: '',
    pendingPermission: null,
    stalledAt: null,
    error: out.error,
    failKind: out.failKind,
    // Its end stays too: the STATUS line is there, and the report may have to be read again (see settleStuck).
    resultText: clipMiddle(st.resultText || '', 12000),
    eventCount,
  });
  const account = store.get('runs', runId)?.account;
  if (out.status === 'done') providers.recordSuccess(spec.provider, { account, model: spec.model, startedAt: Date.parse(store.get('runs', runId)?.startedAt) });
  else if (out.status === 'failed' && ['limit', 'auth', 'balance'].includes(out.failKind)) {
    providers.recordFailure(spec.provider, out.failKind, { text: out.error, account, model: spec.model });
  }
}

/**
 * What follows a run broke down: git could not do its part, or there is a bug. The run itself is
 * over, so nothing may go on reading "running" for it. The task stops here and says what went
 * wrong; its changes stay in its own folder, and the user, or the session that leads, takes it on.
 */
async function endFailed(runId, error) {
  try {
    const run = store.get('runs', runId);
    if (!run) return;
    const why = clip(String(error?.message || error).replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim(), 300);
    if (run.kind === 'plan') {
      if (store.get('missions', run.missionId)?.status === 'planning') planFailed(run.missionId, why);
      return;
    }
    if (run.kind === 'followup') {
      setRequest(run.missionId, run.requestId, { status: 'failed', summary: why });
      return;
    }
    const task = run.taskId ? store.get('tasks', run.taskId) : null;
    if (!task || task.status !== 'running') return;
    const own = task.work && !task.work.removed ? task.work.path : null;
    const kept = own ? ` Thay đổi của việc này vẫn còn nguyên trong ${own}.` : '';
    const patch = { phase: null };
    if (run.kind === 'task' && run.status === 'done' && !run.resolving) patch.result = clip(stripStatus(run.resultText), 8000);
    if (task.resolving) {
      if (own) await git.abortMerge(own);
      Object.assign(patch, { status: 'blocked', resolving: null, needs: { type: 'conflict', files: task.resolving.files || [], text: `Lần gộp bị lỗi: ${why}.${kept}` } });
    } else if (run.status === 'failed') {
      Object.assign(patch, { status: 'failed', error: `${run.error || 'Lượt chạy thất bại.'} Workboard còn lỗi ở bước kết thúc lượt: ${why}` });
    } else if (run.status === 'stopped') {
      Object.assign(patch, { status: 'blocked', needs: { type: 'stopped', text: `Bạn đã dừng việc này. Workboard lỗi ở bước kết thúc lượt: ${why}.${kept}` } });
    } else {
      Object.assign(patch, {
        status: 'blocked',
        needs: { type: 'record', text: `${run.kind === 'check' ? 'Lượt soát' : 'Agent'} đã xong, nhưng Workboard lỗi ở bước ghi nhận kết quả: ${why}.${kept} Duyệt để ghi nhận lại, hoặc nhắn agent để làm tiếp.` },
      });
    }
    setTask(task.id, patch);
    feed(task.missionId, 'error', `«${task.title}»: lượt đã xong nhưng Workboard lỗi ở bước ghi nhận: ${clip(why, 200)}`, { taskId: task.id, runId });
    notify('blocked', 'Chưa ghi nhận được kết quả một việc', `${task.title}: ${clip(why, 140)}`, { missionId: task.missionId, taskId: task.id });
  } catch (again) {
    console.error(`[workboard] run ${runId} could not be ended:`, again);
  }
}

// ---------------------------------------------------------------------- tasks nobody is working on any more

// How long after its run ended a task may have nobody busy with it before it counts as lost.
const LOST_AFTER = 45_000;
let settling = false;
const takenUp = new Map();

/**
 * Tasks that read "running" although nothing runs for them any more and Workboard is not busy with
 * them either: the step after their run was lost (an error, a server that ended in the middle of
 * it). Each is settled by its last run, the way it would have been when that run ended, so finished
 * work is neither forgotten nor done twice. Looked for at the start and once a minute.
 * @param o.quiet  right after a start, when no agent may begin by itself: a check or a merge that
 *                 needs one waits until the user lets the mission go on
 */
export async function settleStuck({ quiet = false } = {}) {
  if (settling) return 0;
  settling = true;
  let count = 0;
  try {
    const lost = (at) => quiet || !at || Date.now() - Date.parse(at) > LOST_AFTER;
    // First the runs: one on record that has no process and is not being set up has ended.
    for (const run of store.list('runs').filter((r) => ACTIVE_RUN.includes(r.status))) {
      if (live.has(run.id) || handling.has(run.taskId || run.missionId) || redoing.has(run.missionId) || !lost(run.startedAt)) continue;
      store.update('runs', run.id, { status: 'failed', endedAt: now(), error: 'Tiến trình của lượt này không còn.', failKind: 'lost', pendingPermission: null });
    }
    const alive = new Set(store.list('runs').filter((r) => ACTIVE_RUN.includes(r.status)).map((r) => r.taskId));
    for (const { id } of store.list('tasks').filter((t) => t.status === 'running')) {
      const task = store.get('tasks', id);
      if (task?.status !== 'running' || alive.has(id) || handling.has(id) || redoing.has(task.missionId)) continue;
      const run = store.get('runs', task.phase === 'checking' ? task.checkRunId : task.lastRunId);
      if (!lost(run?.endedAt || task.updatedAt)) continue;
      count += 1;
      if (takenUp.get(id) === (run?.id || null)) {
        // Taken up before, by this same run, and still nobody is on it: it is the user's to decide.
        setTask(id, { status: 'blocked', phase: null, needs: { type: 'blocked', text: 'Lượt chạy cuối đã hết mà Workboard không chốt được việc này. Xem thay đổi của nó rồi duyệt, hoặc chạy lại.' } });
        continue;
      }
      takenUp.set(id, run?.id || null);
      await hold(id, takeUp(task, run, { quiet }));
    }
  } finally {
    settling = false;
  }
  if (count) tick();
  return count;
}

/** One task whose run is over and whose end was never handled. */
async function takeUp(task, run, { quiet }) {
  const mission = store.get('missions', task.missionId);
  if (!mission || mission.status === 'discarded' || mission.worktree?.removed) {
    setTask(task.id, { status: 'skipped', phase: null, needs: null, note: 'Nhiệm vụ đã đóng khi việc này chưa xong' });
    return;
  }
  // The worker's part is on record, only the leader's look at it is missing: that is owed again.
  if (task.phase === 'checking') {
    holdCheck(task.id, 'lượt soát trước bị lỡ');
    return;
  }
  if (!run?.endedAt) {
    setTask(task.id, { status: 'blocked', phase: null, needs: { type: 'blocked', text: 'Không còn thấy lượt chạy cuối của việc này. Xem thay đổi của nó rồi duyệt, hoặc chạy lại.' } });
    return;
  }
  feed(mission.id, 'note', `«${task.title}» còn ghi là đang chạy dù lượt đã hết: chốt theo kết quả lượt cuối`, { taskId: task.id, runId: run.id });
  await replay(task.id, run, { quiet });
}

/** The end of a run once more, from what its record kept: the same steps as when the run itself ended. */
async function replay(taskId, run, { quiet = false } = {}) {
  const left = { stats: { resultText: run.resultText || '', files: run.files || [], usage: run.usage, tools: run.tools || 0, structured: null } };
  try {
    await onTaskExit(taskId, run.id, { status: run.status, error: run.error, failKind: run.failKind }, left, { quiet });
  } catch (error) {
    console.error(`[workboard] settle run ${run.id}:`, error);
    await endFailed(run.id, error);
  }
}

const TWO_WORD = new Set(['npm', 'npx', 'pnpm', 'yarn', 'bun', 'git', 'node', 'python', 'python3', 'py', 'pip', 'cargo', 'go', 'dotnet', 'php', 'composer', 'make', 'docker', 'gh']);

/** The rule "always allow" saves: the tool, and for a shell command its first word or two. */
function ruleFor(item) {
  if (item.tool !== 'Bash' && item.tool !== 'PowerShell') return { tool: item.tool, prefix: '' };
  const words = String(item.input?.command || '').trim().split(/\s+/);
  const prefix = TWO_WORD.has(words[0]) && words[1] && !words[1].startsWith('-') ? `${words[0]} ${words[1]}` : words[0] || '';
  return { tool: item.tool, prefix };
}

export function answerPermission(runId, requestId, { allow, remember = false } = {}) {
  const run = needRun(runId);
  const entry = live.get(runId);
  if (!entry) fail(409, 'Lượt chạy đã kết thúc.');
  const item = entry.proc.pending.get(requestId);
  if (!item) fail(404, 'Yêu cầu duyệt này không còn.');
  if (allow && remember) {
    const workspace = store.get('workspaces', run.workspaceId);
    if (workspace) {
      const rule = ruleFor(item);
      const rules = workspace.settings?.allow || [];
      if (!rules.some((r) => r.tool === rule.tool && r.prefix === rule.prefix)) {
        store.update('workspaces', workspace.id, { settings: { ...workspace.settings, allow: [...rules, rule] } });
      }
    }
  }
  entry.lastActivityAt = Date.now();
  entry.proc.answer(requestId, allow === true);
  const next = [...entry.proc.pending.values()][0];
  store.update('runs', runId, {
    pendingPermission: next ? { requestId: next.requestId, tool: next.tool, label: next.label, detail: next.detail, reason: next.reason, at: next.at } : null,
  });
  return store.get('runs', runId);
}

export function stopRun(runId) {
  needRun(runId);
  const entry = live.get(runId);
  if (!entry) fail(409, 'Lượt chạy đã kết thúc.');
  entry.proc.stop();
  return store.get('runs', runId);
}

export function messageRun(runId, text) {
  const run = needRun(runId);
  const message = String(text || '').trim();
  if (!message) fail(400, 'Hãy nhập nội dung.');
  const entry = live.get(runId);
  if (entry && entry.proc.send(message)) return { delivered: 'live' };
  if (run.taskId) {
    return continueTask(run.taskId, message).then(() => ({ delivered: 'resumed' }));
  }
  fail(409, 'Lượt chạy đã kết thúc.');
}

export function runEvents(runId, after = 0) {
  needRun(runId);
  const entry = live.get(runId);
  if (entry && (entry.tail[0]?.i ?? 1) <= after + 1) return entry.tail.filter((e) => e.i > after);
  const file = path.join(paths.runs, `${runId}.jsonl`);
  if (!fs.existsSync(file)) return [];
  const events = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      const event = JSON.parse(line);
      if (event.i > after) events.push(event);
    } catch {}
  }
  return events;
}

// ====================================================================== scheduling

const depsSettled = (task, byId) => (task.deps || []).every((id) => !byId.has(id) || SETTLED_TASK.includes(byId.get(id).status));

/** Why a task that could start does not, in words, and the provider it waits for when that is the reason. */
function setWait(task, wait, on = null) {
  const moved = JSON.stringify(task.waitOn || null) !== JSON.stringify(on);
  if (!moved && (task.wait || null) === (wait || null)) return;
  store.update('tasks', task.id, { wait: wait || null, waitOn: on }, { quiet: true });
  // A session that watches the mission hears that its work now waits for a provider, or no longer does.
  if (moved) bump(task.missionId);
}

/** Whether two waits are one and the same: two readings of a limit may name times a minute or so apart. */
const sameWait = (a, b) => a?.provider === b.provider && a.group === b.group && Math.abs((a.until || 0) - (b.until || 0)) < 10 * 60_000;

const notifyWait = (on, what, missionId) =>
  notify('limit', on.provider ? `${LABEL[on.provider]} không nhận việc được` : on.reason, on.provider ? `${on.reason}. ${what}` : what, { missionId });

/** Tell the user, once, when a mission comes to a stand: nothing runs, and what is left waits for a provider. */
function noteStand(mission, tasks) {
  const held = tasks.filter((t) => t.status === 'todo' && t.waitOn);
  const on = tasks.some((t) => t.status === 'running') ? null : held[0]?.waitOn || mission.finalWait || null;
  if (on ? sameWait(mission.standsFor, on) : !mission.standsFor) return;
  store.update('missions', mission.id, { standsFor: on }, { quiet: true });
  const what = held.length ? `${held.length} việc của «${clip(mission.title, 60)}» đang chờ` : `Lượt soát cuối của «${clip(mission.title, 60)}» đang chờ`;
  if (on) notifyWait(on, `${what}.`, mission.id);
}

let recheck = null;

/** Work in the queue that another account of the provider can take: move it there, and look again. */
const moveAccount = (route) => moveAccountWay(route).then(tick);

function schedule() {
  const settings = getSettings();
  const max = settings.run.maxConcurrent;
  const activeRuns = () => store.list('runs').filter((r) => ACTIVE_RUN.includes(r.status));
  const missions = store
    .list('missions')
    .filter((m) => m.status === 'running' && !redoing.has(m.id))
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  let soonest = null;

  for (const mission of missions) {
    const workspace = store.get('workspaces', mission.workspaceId);
    if (!workspace) continue;
    const cap = missionCapFor(mission);
    if (cap > 0) {
      const used = missionTokensFor(mission.id);
      if (used >= cap) {
        pauseForBudget(mission, cap, used);
        continue;
      }
    }
    const tasks = tasksOf(mission.id);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const prioritized = prioritizeTasks(
      tasks.map((t) => ({ ...t, dependsOn: (t.deps || []).map((id) => byId.get(id)?.key || id) })),
    ).map((t) => byId.get(t.id));
    for (const task of prioritized) {
      if (task.status !== 'todo') continue;
      if (!depsSettled(task, byId)) {
        setWait(task, null);
        continue;
      }
      const running = activeRuns();
      if (running.length >= max) {
        setWait(task, `Chờ lượt: đang chạy ${running.length}/${max}`);
        continue;
      }
      if (task.pendingCheck) {
        // The work is done and recorded; only the leader's look at it is owed, unless the user has switched that off.
        const needsCheck = effectiveTaskReview(mission, task, workspace).check;
        const check = needsCheck ? checkRoute(mission, workspace, task.checkRunId ? store.get('runs', task.checkRunId) : null, cwdFor(task, mission, workspace)) : null;
        if (check?.wait?.spare) {
          setWait(task, changing(check.provider), task.waitOn || null);
          moveAccount(check);
          continue;
        }
        if (check && opensLater(check)) {
          setWait(task, `Chờ trưởng nhóm soát: ${check.wait.reason}`, waitOn(check));
          if (check.wait.until && (!soonest || check.wait.until < soonest)) soonest = check.wait.until;
          continue;
        }
        store.update('tasks', task.id, { status: 'running', phase: 'checking', pendingCheck: null, wait: null, waitOn: null });
        hold(task.id, check ? startCheck(task.id) : acceptTask(task.id))
          .catch((error) => {
            console.error('[workboard] start check:', error);
            return unchecked(task.id, `Không khởi động được lượt soát (${error.message})`).catch(() => {});
          })
          // Taken without a check, it may have been the last thing the mission waited for.
          .then(tick);
        continue;
      }
      const held = heldBack(task, mission, workspace);
      if (held) {
        setWait(task, held);
        continue;
      }
      // Work the leader sent back goes to the session that did it, whatever the routing says now.
      let back = task.fix ? sessionRoute(task, 'Sửa theo yêu cầu của trưởng nhóm, trong phiên đã làm việc này') : null;
      let route = back || seeing(decideRoute({ ...routeArgs(workspace), tier: task.tier, assign: task.assign, availability: availabilityNow(task.avoid) }), mission, { pinned: Boolean(parseAssign(task.assign)) });
      if (!back) {
        // Work a limit cut off goes on in its own session when that can still be reached.
        back = carryOn(task, route);
        route = back || route;
      }
      if (route.wait?.spare) {
        // What it waited for until now still holds, should the other account turn out not to work.
        setWait(task, changing(route.provider), task.waitOn || null);
        moveAccount(route);
        continue;
      }
      if (route.wait) {
        setWait(task, `Chờ: ${route.wait.reason}`, waitOn(route));
        if (route.wait.until && (!soonest || route.wait.until < soonest)) soonest = route.wait.until;
        continue;
      }
      if (!back && coldStartInProgress(route, toolsetFor(mission, task, workspace))) {
        setWait(task, 'Chờ agent đầu tiên ghi phần mở đầu vào cache, để việc này đọc lại thay vì tính mới');
        soonest = Math.min(soonest || Infinity, Date.now() + 800);
        continue;
      }
      const opts = { fixing: Boolean(task.fix) };
      if (back) Object.assign(opts, { resume: back.resume, prompt: task.halted ? carryOnMessage({ fix: task.fix?.message, said: task.halted.said }) : task.fix.message });
      startTaskRun(task, mission, workspace, route, opts).catch((error) => {
        console.error('[workboard] start task:', error);
        tick();
      });
    }
    noteStand(mission, tasks);
    settleMission(mission.id);
  }
  for (const mission of store.list('missions').filter((m) => m.status === 'attention')) settleMission(mission.id);

  // A plan that waited for a limit is written once its leader can take work.
  const unplanned = store.list('missions').filter((m) => m.status === 'draft' && m.planWait && !redoing.has(m.id));
  for (const mission of unplanned) {
    const workspace = store.get('workspaces', mission.workspaceId);
    if (!workspace) continue;
    const route = leaderRoute(mission, workspace);
    if (!route.wait) planMission(mission.id, { stalls: mission.planWait.stalls || 0 }).catch((error) => planFailed(mission.id, error.message));
    else if (route.wait.spare) moveAccount(route);
    else if (route.wait.until && (!soonest || route.wait.until < soonest)) soonest = route.wait.until;
  }

  clearTimeout(recheck);
  if (missions.length || unplanned.length) {
    const delay = soonest ? Math.min(Math.max(soonest - Date.now() + 1500, 2000), 60_000) : 30_000;
    recheck = setTimeout(tick, delay);
    recheck.unref?.();
  }
}

export const tick = debounce(schedule, 40);

/** The closing of a mission broke down after all its work was done: the user gets the result as it is, instead of a mission that stands at "checking" for good. */
function finishFailed(missionId, error) {
  console.error('[workboard] finish mission:', error);
  const mission = store.get('missions', missionId);
  if (!mission || !['running', 'verifying', 'checking', 'wrapping'].includes(mission.status)) return;
  const why = clip(String(error?.message || error).replace(/\s+/g, ' ').replace(/[. ]+$/, '').trim(), 300);
  setMission(missionId, { status: isolated(mission) ? 'review' : 'done', endedAt: now(), finalWait: null, note: `Mọi việc đã xong nhưng bước kết thúc bị lỗi: ${why}` });
  feed(missionId, 'error', `Bước kết thúc nhiệm vụ bị lỗi: ${clip(why, 200)}. Kết quả của các việc vẫn còn nguyên`);
  notify('attention', 'Nhiệm vụ xong, bước kết thúc bị lỗi', mission.title, { missionId });
}

/** Decide whether a mission is still moving, waits on a person, or is finished. */
function settleMission(missionId) {
  const mission = store.get('missions', missionId);
  if (!mission || redoing.has(missionId) || !['running', 'attention'].includes(mission.status)) return;
  const tasks = tasksOf(missionId);
  if (!tasks.length) return;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const active = tasks.some((t) => t.status === 'running') || liveRunsOf(missionId).length > 0;
  if (!active && tasks.every((t) => SETTLED_TASK.includes(t.status))) {
    const go = mission.redone || 0;
    finishMission(mission).catch((error) => {
      if (!overtaken(missionId, go)) finishFailed(missionId, error);
    });
    return;
  }
  // Work was added or reopened while the last check waited: that comes first.
  if (mission.finalWait) setMission(missionId, { finalWait: null, note: null });
  const runnable = tasks.some((t) => t.status === 'todo' && depsSettled(t, byId));
  const next = active || runnable ? 'running' : 'attention';
  if (next !== mission.status) {
    setMission(missionId, { status: next });
    if (next === 'attention') notify('attention', 'Nhiệm vụ cần bạn xử lý', mission.title, { missionId });
  }
}

async function startTaskRun(task, mission, workspace, route, opts = {}) {
  try {
    await beginTaskRun(task, mission, workspace, route, opts);
  } catch (error) {
    await neverStarted(task.id, error);
    throw error;
  }
}

/** Setting a run up failed (its folder, most often). No process will come for it: it is over, and its task does not go on reading "running". */
async function neverStarted(taskId, error) {
  const task = store.get('tasks', taskId);
  const run = task?.lastRunId ? store.get('runs', task.lastRunId) : null;
  const why = clip(String(error?.message || error), 400);
  if (run && ACTIVE_RUN.includes(run.status)) {
    live.delete(run.id);
    store.update('runs', run.id, { status: 'failed', endedAt: now(), error: why, failKind: 'setup' });
  }
  if (task?.status !== 'running') return;
  if (task.resolving) {
    if (task.work && !task.work.removed) await git.abortMerge(task.work.path);
    setTask(taskId, { status: 'blocked', phase: null, resolving: null, needs: { type: 'conflict', files: task.resolving.files || [], text: `Chưa bắt đầu gộp được: ${why}. Thay đổi của việc này vẫn nguyên trên nhánh riêng.` } });
  } else {
    setTask(taskId, { status: 'failed', phase: null, error: `Không khởi động được: ${why}` });
  }
}

async function beginTaskRun(task, mission, workspace, route, opts) {
  const role = roleOf(task);
  // The task record is updated in place below, so read the earlier attempt first.
  const priorAttempts = task.attempts || 0;
  const priorRun = task.lastRunId ? store.get('runs', task.lastRunId) : null;
  const pendingNote = task.pendingNote;
  const fix = task.fix || null;
  // A task that carries on a session Claude Code already has starts from a fork of
  // it: the original is left as it was, and may even be open somewhere else.
  const seed = !opts.resume && task.sessionSeed && route.provider !== 'google' ? task.sessionSeed : null;
  if (seed?.account && route.provider === 'claude') route.account = seed.account;
  const resume = opts.resume || seed?.id;
  const run = store.insert('runs', {
    id: uid('r'),
    kind: 'task',
    taskId: task.id,
    missionId: mission.id,
    workspaceId: workspace.id,
    provider: route.provider,
    model: route.model,
    effort: route.effort || null,
    status: 'starting',
    startedAt: now(),
    cwd: cwdFor(task, mission, workspace),
    writes: !role.readOnly,
    reasons: route.reasons,
    attempt: priorAttempts + 1,
    resumed: Boolean(resume),
    resolving: Boolean(opts.resolving),
    fixing: Boolean(opts.fixing),
    seeded: Boolean(seed),
  });
  setTask(task.id, {
    status: 'running',
    phase: opts.fixing ? 'fixing' : null,
    lastRunId: run.id,
    runIds: [...(task.runIds || []), run.id],
    attempts: priorAttempts + 1,
    route: { provider: route.provider, model: route.model, effort: route.effort || null, reasons: route.reasons },
    wait: null,
    waitOn: null,
    needs: null,
    error: null,
    pendingNote: null,
    fix: null,
    pendingCheck: null,
  });
  if (task.halted) {
    const why = opts.resume ? 'làm tiếp trong phiên cũ' : 'phiên mới, nhận bàn giao từ lượt trước';
    feed(mission.id, 'task-start', `«${task.title}» chạy tiếp từ chỗ dừng: ${whoIs(route)} (${why})`, { taskId: task.id, runId: run.id, reasons: route.reasons });
  } else if (opts.fixing) {
    feed(mission.id, 'task-start', `«${task.title}» sửa theo yêu cầu của trưởng nhóm: ${whoIs(route)}`, { taskId: task.id, runId: run.id, reasons: route.reasons });
  } else if (!opts.resolving) {
    feed(mission.id, 'task-start', `«${task.title}» giao cho ${whoIs(route)}`, { taskId: task.id, runId: run.id, reasons: route.reasons });
  }

  await hold(task.id, prepareWork(task, mission, workspace, { resolving: opts.resolving }));
  const cwd = cwdFor(store.get('tasks', task.id), mission, workspace);
  store.update('runs', run.id, { cwd }, { quiet: true });

  const siblings = tasksOf(mission.id);
  const byId = new Map(siblings.map((t) => [t.id, t]));
  const deps = (task.deps || []).map((id) => byId.get(id)).filter(Boolean);
  const others = siblings.filter((t) => t.id !== task.id && !(task.deps || []).includes(t.id) && !SETTLED_TASK.includes(t.status));
  let retryNote = null;
  if (!opts.resume && priorRun?.status === 'failed' && CUT_OFF[priorRun.failKind]) {
    retryNote = digestOf(priorRun, task);
    if (task.result) retryNote += `\nReport of an earlier attempt:\n${clip(task.result, 1200)}`;
  } else if (!opts.resume && priorAttempts > 0) {
    retryNote = `This task was attempted before${priorRun?.error ? ` and failed: ${clip(priorRun.error, 400)}` : ''}. Changes from that attempt may already be on disk: look before you redo anything.`;
    if (task.result) retryNote += `\nReport of the previous attempt:\n${clip(task.result, 1200)}`;
  }
  // What a fresh session must be told because it cannot be said in the session that did the work.
  const extra = [pendingNote, fix && !opts.resume ? fix.message : null].filter(Boolean).join('\n\n');
  if (extra) retryNote = `${retryNote ? `${retryNote}\n` : ''}${extra}`;

  let prompt = opts.prompt;
  if (!prompt && seed) prompt = [task.brief || task.title, extra].filter(Boolean).join('\n\n');
  if (!prompt) prompt = taskPrompt({ mission, task, deps, others, retryNote, shared: !isolated(mission) });

  launch(
    run,
    {
      provider: route.provider,
      model: route.model,
      effort: route.effort,
      cwd,
      prompt,
      system: WORKER_SYSTEM,
      resume,
      account: route.account,
      readOnly: role.readOnly,
      fork: Boolean(seed),
      echo: Boolean(resume && (opts.prompt || seed)),
      decide: (item) => decideTool({ taskId: task.id, workspaceId: workspace.id, cwd, readOnly: role.readOnly }, item),
    },
    (out, proc) => onTaskExit(task.id, run.id, out, proc),
  );
}

/** @param o.quiet  no agent may be started for what follows (see settleStuck) */
async function onTaskExit(taskId, runId, out, proc, { quiet = false } = {}) {
  const task = store.get('tasks', taskId);
  const run = store.get('runs', runId);
  if (!task || !run) return;
  const mission = store.get('missions', task.missionId);
  const workspace = store.get('workspaces', task.workspaceId);
  if (!mission || !workspace) return;
  const settings = getSettings();
  const st = proc.stats;
  const ownBranch = isolated(mission) && isWriter(task) && task.work && !task.work.removed && fs.existsSync(task.work.path);

  // A run that was merging two sides has its own ending.
  if (run.resolving && task.resolving && ownBranch) {
    if (out.status === 'stopped' && task.dropped) {
      await git.abortMerge(task.work.path);
      setTask(taskId, { status: 'skipped', resolving: null, needs: null, note: task.dropped, dropped: null });
      feed(mission.id, 'skip', `Bỏ «${task.title}»: không còn cần`, { taskId, runId });
      return;
    }
    if (out.status === 'stopped') {
      await git.abortMerge(task.work.path);
      setTask(taskId, { status: 'blocked', resolving: null, needs: { type: 'conflict', files: task.resolving.files, text: 'Bạn đã dừng việc gộp. Thay đổi của việc này vẫn nguyên trên nhánh riêng.' } });
      return;
    }
    if (out.status === 'failed' && !quiet && staysOnProvider(run, out.failKind)) {
      // Another account does the same merge from the start: a half-done one tells nobody which lines were settled.
      await git.abortMerge(task.work.path);
      store.update('tasks', taskId, { resolving: null, resolveTries: Math.max(0, (task.resolveTries || 0) - 1) }, { quiet: true });
      await startResolution(taskId);
      return;
    }
    await finishResolution(task, mission, out, proc, { quiet });
    return;
  }

  // Record what the run changed.
  const patch = { halted: null };
  const succeeded = out.status === 'done';
  if (ownBranch) {
    let trouble;
    try {
      const { trouble: said, ...record } = await recordWork(task, mission, { done: succeeded });
      Object.assign(patch, record);
      trouble = said;
    } catch (error) {
      // Work that is called finished has to be on its branch. A run that was cut off or stopped is not
      // finished: what it wrote stays in the folder, and the run that goes on there takes it along.
      if (succeeded) throw error;
      trouble = `Phần làm dở chưa lưu được vào nhánh riêng, vẫn còn trong thư mục làm việc: ${clip(error.message, 200)}`;
    }
    if (trouble) {
      patch.note = trouble;
      feed(mission.id, 'note', `«${task.title}»: ${trouble}`, { taskId, runId });
    }
  } else if (!isolated(mission)) {
    patch.changedFiles = [...new Set([...(task.changedFiles || []), ...st.files])];
    patch.diffStat = { files: patch.changedFiles.length, added: null, removed: null };
  }

  const took = fmtDuration((Date.parse(run.endedAt) || Date.now()) - Date.parse(run.startedAt));
  const who = `${whoIs(run)}`;
  let reported = false;

  if (out.status === 'stopped' && task.dropped) {
    // Stopped because the leader no longer needs it: what it wrote stays on its own branch, unmerged.
    patch.status = 'skipped';
    patch.needs = null;
    patch.note = task.dropped;
    patch.dropped = null;
    patch.queuedFix = null;
    feed(mission.id, 'skip', `Bỏ «${task.title}»: không còn cần`, { taskId, runId });
  } else if (out.status === 'stopped') {
    patch.status = 'blocked';
    patch.needs = { type: 'stopped', text: 'Bạn đã dừng việc này. Nhắn thêm chỉ dẫn để chạy tiếp, hoặc chạy lại từ đầu.' };
    feed(mission.id, 'task-stop', `«${task.title}» bị dừng`, { taskId, runId });
  } else if (succeeded) {
    const status = parseStatus(st.resultText);
    patch.result = clip(stripStatus(st.resultText), 8000);
    keepTeamNotes(mission.id, task, st.resultText);
    if (status.state === 'needs_input' || status.state === 'blocked') {
      patch.status = 'blocked';
      patch.needs = {
        type: status.state === 'needs_input' ? 'question' : 'blocked',
        text: status.detail || (status.state === 'needs_input' ? 'Agent cần bạn trả lời để làm tiếp.' : 'Agent báo bị vướng.'),
      };
      feed(mission.id, 'task-blocked', `«${task.title}» ${status.state === 'needs_input' ? 'hỏi lại' : 'bị vướng'}: ${clip(patch.needs.text, 160)}`, { taskId, runId });
      notify('blocked', status.state === 'needs_input' ? 'Agent hỏi bạn' : 'Việc bị vướng', `${task.title}: ${clip(patch.needs.text, 140)}`, { missionId: mission.id, taskId });
    } else {
      // The task stays "running" until the leader has looked at it (when asked to) and it
      // is merged, so nothing that depends on it starts from work that may still change.
      patch.avoid = null;
      reported = true;
      feed(mission.id, 'task-done', `«${task.title}» ${run.fixing ? 'sửa xong' : 'xong'}: ${who}, ${took}, ${fmtTokens(st.usage)}`, { taskId, runId });
    }
  } else {
    // Failed. Decide between the other provider, a stronger model, or giving up.
    const pinned = parseAssign(task.assign);
    const stays = staysOnProvider(run, out.failKind);
    const alt = stays ? null : takeover(run.provider, task.avoid, workspace);
    const providerFault = ['limit', 'auth', 'balance', 'overload'].includes(out.failKind);
    const retryable = out.failKind !== 'budget';
    // A run that got some work done before it was cut off starts the count again.
    const stalls = st.tools ? 0 : (task.halted?.stalls || 0) + (stays ? 0 : 1);
    if (providerFault && settings.routing.failover && !pinned && (task.failovers || 0) < 2 && alt) {
      patch.status = 'todo';
      patch.failovers = (task.failovers || 0) + 1;
      patch.avoid = [...new Set([...avoidedOf(task.avoid), run.provider])];
      patch.note = `${LABEL[run.provider]} lỗi (${clip(out.error || out.failKind, 160)}), chuyển sang ${LABEL[alt]}`;
      feed(mission.id, 'reroute', `«${task.title}»: ${patch.note}`, { taskId, runId });
    } else if (mustWait(run.provider, out.failKind) && stalls < MAX_STALLS) {
      patch.status = 'todo';
      patch.halted = { stalls, at: Date.now() };
      // Whichever provider opens first may take it from here.
      patch.failovers = 0;
      patch.avoid = null;
      patch.note = `${LABEL[run.provider]} ${out.failKind === 'auth' ? 'mất đăng nhập' : 'hết hạn mức'} khi việc đang làm dở`;
      const maySwitch = run.provider === 'claude' ? claude.switching() : false;
      const next = stays
        ? `chạy tiếp ngay trên tài khoản ${LABEL[run.provider]} khác`
        : `chạy tiếp khi ${LABEL[run.provider]} nhận việc lại${ACCOUNT_PROVIDERS.includes(run.provider) && !maySwitch ? ` hoặc khi bạn chọn tài khoản ${LABEL[run.provider]} khác` : ''}`;
      feed(mission.id, 'task-wait', `«${task.title}» dừng giữa chừng: ${clip(out.error || patch.note, 200).replace(/\.$/, '')}. Phần đã làm được giữ, việc ${next}`, { taskId, runId });
    } else if (retryable && !providerFault && settings.routing.escalate && !pinned && (task.escalations || 0) < 1 && nextTier(task.tier)) {
      patch.status = 'todo';
      patch.escalations = (task.escalations || 0) + 1;
      patch.tier = nextTier(task.tier);
      patch.note = 'Lần chạy trước lỗi, thử lại với model mạnh hơn';
      feed(mission.id, 'reroute', `«${task.title}» lỗi với ${who}, thử lại ở mức ${patch.tier}`, { taskId, runId });
    } else {
      patch.status = 'failed';
      patch.error = out.error || 'Lượt chạy thất bại.';
      feed(mission.id, 'task-failed', `«${task.title}» thất bại: ${clip(patch.error, 200)}`, { taskId, runId });
      notify('failed', 'Việc thất bại', `${task.title}: ${clip(patch.error, 140)}`, { missionId: mission.id, taskId });
    }
  }
  if (!reported) {
    // A fix that failed on its way (provider error, stronger model needed) is still owed.
    if (patch.status === 'todo' && run.fixing && task.lastFix) patch.fix = task.lastFix;
    patch.phase = patch.fix ? 'fixing' : null;
  }
  setTask(taskId, patch);
  if (reported) await afterWork(taskId, { quiet });
}

// ====================================================================== lifecycle

let watch = null;

export function initDispatcher() {
  // Missions from before lines of work existed each become a line of their own.
  for (const mission of store.list('missions')) {
    if (mission.threadId && store.get('threads', mission.threadId)) continue;
    if (!store.get('workspaces', mission.workspaceId)) continue;
    const thread = store.insert('threads', {
      id: uid('th'),
      workspaceId: mission.workspaceId,
      title: mission.title,
      autoTitle: false,
      scope: [],
      memory: '',
      memoryLock: false,
      leaderAssign: 'auto',
      review: null,
      archived: false,
      createdAt: mission.createdAt,
    });
    store.update('missions', mission.id, { threadId: thread.id }, { quiet: true });
  }
  // Folders without git used to be worked on in place only, one agent at a time. They now get a
  // private repository and run in parallel like any repository: the old automatic setting moves once.
  for (const w of store.list('workspaces')) {
    if (w.repo && !w.repo.isGit && w.settings?.isolation === 'inplace' && !w.settings.privateRepo) {
      store.update('workspaces', w.id, { settings: { ...w.settings, isolation: 'worktree', privateRepo: true } }, { quiet: true });
    }
  }
  // Missions that were closed before their unfinished tasks were marked as left out.
  for (const mission of store.list('missions')) if (mission.worktree?.removed || mission.status === 'discarded') leaveOut(mission.id, { tell: false });
  // Tasks whose run had ended, but not what follows it, when the server last stopped; and any that get lost from now on.
  const settle = (opts) => settleStuck(opts).catch((error) => console.error('[workboard] settle tasks:', error));
  settle({ quiet: true });
  clearInterval(watch);
  watch = setInterval(settle, 60_000);
  watch.unref?.();
  // Uploads that were never sent with a request.
  attachments.sweepInbox();
  // An account signed in, tried, read again or put in use: work that waits for Google may go on.
  bus.on('google-changed', tick);
  // Claude work moved to another account by itself: what is under way says so.
  bus.on('claude-switched', ({ text }) => {
    const underWay = (m) => ['planning', 'running', 'checking', 'wrapping'].includes(m.status) || (m.status === 'draft' && m.planWait);
    for (const mission of store.list('missions').filter(underWay)) feed(mission.id, 'reroute', text);
    notify('account', 'Đã chuyển tài khoản Claude', text);
  });
  // A Claude account signed in, tried, read again or put in use: work that waits for Claude may go on.
  bus.on('claude-changed', tick);
  // A ChatGPT account signed in, tried, read again or put in use: work that waits for ChatGPT may go on.
  bus.on('chatgpt-changed', tick);
  tick();
}

export function shutdown() {
  clearInterval(watch);
  clearInterval(stallTimer);
  stallTimer = null;
  stallIntervalMs = 0;
  for (const entry of live.values()) entry.proc.stop();
  google.stopGoogle();
  claude.stopClaude();
  chatgpt.stopChatGPT();
}

// A run counts from the moment it is recorded, not only once its process is up: setting up its folder comes in between.
export const liveRunCount = () => Math.max(live.size, store.list('runs').filter((r) => ACTIVE_RUN.includes(r.status)).length);
