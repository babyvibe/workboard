#!/usr/bin/env node
// Workboard's tools for a Claude Code session (MCP over stdio).
// With these, the session you are chatting with works with the team in a loop: it
// hands a request over (or writes the plan itself), Workboard runs each task on the
// right model and shows it on the board, the session tests the result with the tools
// only it has (a browser, its skills, other MCP servers) and sends what failed back.
// This file only translates tool calls into calls to the local Workboard server.
import '../src/env.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { standing } from '../src/running.mjs';
import { clipCheckOutput } from '../src/quality.mjs';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The board's address, looked up again before every tool call: the user may have closed it, or changed its port. */
let address = '';
const base = () => address;

async function call(method, route, body) {
  const res = await fetch(`${base()}${route}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Workboard answered HTTP ${res.status}`);
  return data;
}

/** Start the Workboard server when it is not running, so the user never has to. */
async function ensureServer() {
  const up = async () => {
    const now = await standing();
    if (now.stranger) throw new Error(`port ${now.port} belongs to another copy of Workboard, with a data folder of its own. Ask the user to give this copy another port: WORKBOARD_PORT in "${path.join(APP_ROOT, '.env')}".`);
    address = now.url;
    return Boolean(now.up);
  };
  if (await up()) return;
  // The session's own ANTHROPIC_* / CLAUDE_* variables must not leak into the server.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC_|CLAUDE_|CLAUDECODE)/i.test(key) || key === 'CLAUDE_CONFIG_DIR'));
  let startError = null;
  const child = spawn(process.execPath, [path.join(APP_ROOT, 'server.mjs')], { cwd: APP_ROOT, env, detached: true, stdio: 'ignore', windowsHide: true });
  // Reported with the error below, instead of an unhandled 'error' event that would end this MCP server.
  child.on('error', (error) => {
    startError = error;
  });
  child.unref();
  for (let i = 0; i < 40 && !startError; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (await up()) return;
  }
  throw new Error(`Could not start the Workboard server at ${base()}${startError ? ` (${startError.message})` : ''}. Start it by hand: node "${path.join(APP_ROOT, 'server.mjs')}"`);
}

/** Send files of this machine (screenshots, logs) to Workboard, so the team can open them. */
async function upload(files) {
  const ids = [];
  for (const file of Array.isArray(files) ? files.slice(0, 8) : []) {
    const abs = path.resolve(String(file));
    let data;
    try {
      data = fs.readFileSync(abs);
    } catch {
      throw new Error(`Cannot read the file to attach: ${abs}`);
    }
    if (data.length > 20 * 1024 * 1024) throw new Error(`${abs} is larger than 20 MB and cannot be attached.`);
    const res = await fetch(`${base()}/api/attachments?name=${encodeURIComponent(path.basename(abs))}`, { method: 'POST', body: data });
    const saved = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(saved.error || `Workboard did not take ${abs}`);
    ids.push(saved.id);
  }
  return ids;
}

// ---------------------------------------------------------------------- shaping results

const boardUrl = (mission) => `${base()}/#/w/${mission.workspaceId}/m/${mission.id}`;
const seenRev = new Map();
const reported = new Map();

const clip = (text, max) => {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max)}…` : value;
};

/** A moment on this machine's own clock, offset included: what the session tells the user is then the time they see. */
function localTime(ms) {
  if (!ms) return null;
  const at = new Date(ms);
  const two = (n) => String(Math.floor(n)).padStart(2, '0');
  const offset = -at.getTimezoneOffset();
  const zone = `${offset < 0 ? '-' : '+'}${two(Math.abs(offset) / 60)}:${two(Math.abs(offset) % 60)}`;
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}${zone}`;
}

const PROVIDER = { claude: 'Claude', google: 'Google', chatgpt: 'ChatGPT', deepseek: 'DeepSeek' };
/** The two quotas of a Google plan, as the tools name them. */
const QUOTA = { gemini: 'gemini_models', '3p': 'claude_and_gpt_models' };

/**
 * What a mission stands still for: nothing runs, and what is left waits for a provider that takes
 * no work now (its limit is used up, or it is signed out). It goes on by itself once that provider
 * opens; on Google and ChatGPT also as soon as the user chooses another account.
 */
function standOf({ mission, tasks, runs = [] }) {
  if (runs.some((r) => ['starting', 'running'].includes(r.status)) || tasks.some((t) => t.status === 'running')) return null;
  if (mission.status === 'draft') return mission.planWait ? { on: mission.planWait, what: 'the plan' } : null;
  if (mission.status !== 'running') return null;
  if (mission.finalWait) return { on: mission.finalWait, what: "the team leader's check of the whole result" };
  const held = tasks.filter((t) => t.status === 'todo' && t.waitOn);
  if (!held.length) return null;
  const names = held.map((t) => t.key).join(', ');
  return { on: held[0].waitOn, what: held.every((t) => t.pendingCheck) ? `the team leader's check of ${names}` : `work on ${names}` };
}

/** Over in a moment: nothing to bother the user with. */
const overSoon = ({ on }) => Boolean(on.until) && on.until - Date.now() < 2 * 60_000;

/** The stands the session has been told of: mission id -> stand. */
const told = new Map();
/** Whether a stand is news to it. Two readings of the same limit may differ by a minute or two. */
function isNews(mission, stand) {
  const before = told.get(mission.id);
  if (!before || before.what !== stand.what) return true;
  const [a, b] = [before.on, stand.on];
  return a.provider !== b.provider || a.group !== b.group || Math.abs((a.until || 0) - (b.until || 0)) > 10 * 60_000;
}

/** An account as the board calls it ("Tài khoản 2"), with its address. */
const accountName = (a) => (a.email && a.email !== a.name ? `${a.name} (${a.email})` : a.name);

/** Providers that can have several accounts signed in. The user chooses the one in use. */
const ACCOUNT_PROVIDERS = ['google', 'chatgpt'];
const groupOf = (on) => (on.provider === 'chatgpt' ? 'chatgpt' : on.group || 'gemini');

/** The user's other accounts of that provider that could take the work now. */
const withRoom = (data, group) =>
  (data?.accounts || [])
    .filter((a) => !a.active && a.signedIn && a.trial?.ok !== false && !a.limited?.[group])
    .map((a) => ({ id: a.id, account: accountName(a), used_percent: a.used?.[group] ?? null }));

/** The stand as the session reads it. */
function standView({ on }, providers) {
  const data = ACCOUNT_PROVIDERS.includes(on.provider) ? providers?.[on.provider] : null;
  const active = data?.accounts.find((a) => a.active);
  return {
    provider: on.provider,
    ...(on.provider === 'google' ? { quota: QUOTA[on.group] || on.group } : {}),
    reason: on.reason,
    opens_at: localTime(on.until),
    ...(data ? { account_in_use: active && accountName(active), signed_in: active?.signedIn, accounts_with_room: withRoom(data, groupOf(on)) } : {}),
  };
}

function standStep(stand, providers) {
  const { on, what } = stand;
  const name = PROVIDER[on.provider];
  const data = providers?.[on.provider];
  const tool = `${on.provider}_accounts`;
  if (!on.provider) return `Nothing runs now: ${what} waits, because no provider is connected to the board. Tell the user to connect at least one of Claude, Google, ChatGPT and DeepSeek at ${base()}/#/settings/connect. It goes on by itself then. End your turn, and do not keep calling wait until they have.`;
  if (overSoon(stand)) return `Nothing runs now: ${what} waits for ${name}, which opens again within two minutes. Call wait again.`;
  const later = on.until ? `goes on by itself at ${localTime(on.until)}` : `goes on by itself once ${name} takes work again`;
  const leave = 'If they would rather wait, end your turn and do not keep calling wait until then: the board carries on without you.';
  if (!ACCOUNT_PROVIDERS.includes(on.provider)) {
    const signIn = data?.connected === false ? ' Claude Code is signed out: they sign in with `claude auth login` in a terminal, then press "Đọc lại" at Claude on the board.' : '';
    return `Nothing runs now: ${what} waits for ${name}. It ${later}. Tell the user.${signIn} ${leave} They can also change the routing on the board.`;
  }
  const signedOut = data?.accounts.find((a) => a.active)?.signedIn === false;
  const others = withRoom(data, groupOf(on)).length;
  const ways = [
    others ? `switch to one of waiting_for_provider.accounts_with_room (${tool} use), and the work goes on at once` : null,
    signedOut ? `sign the account in use in again (${tool} add, with that account)` : null,
    others ? null : `add another ${name} account (${tool} add)`,
    'let other providers take the work (the routing on the board)',
  ].filter(Boolean);
  return `Nothing runs now: ${what} waits for ${name}. It ${later}. Tell the user and ask what they want: to wait, or to ${ways.join('; or to ')}. Do only what they choose; never switch accounts on your own. ${leave}`;
}

function taskLine(task, tasks, runs, full) {
  const run = runs.find((r) => r.taskId === task.id);
  const line = { key: task.key, id: task.id, title: task.title, status: task.status };
  if (task.route) line.model = `${task.route.provider}:${task.route.model}`;
  if (task.status === 'todo') {
    const waiting = (task.deps || []).map((id) => tasks.find((t) => t.id === id)).filter((t) => t && !['done', 'skipped'].includes(t.status));
    if (waiting.length) line.waiting_for = waiting.map((t) => t.key);
    else if (task.wait) line.waiting = task.wait;
    if (task.pendingCheck) line.work = "finished; only the team leader's check of it is still owed";
  }
  if (task.status === 'running' && run?.activity) line.doing = clip(run.activity, 140);
  if (run?.pendingPermission) line.needs_approval = run.pendingPermission.label;
  if (task.needs) line.needs = task.needs;
  if (task.phase === 'checking' && task.status === 'running') line.doing = 'the team leader is checking this work';
  if (task.phase === 'fixing') line.fixing = 'sent back with changes to make';
  if (task.verdict) line.leader_verdict = { verdict: task.verdict.verdict, summary: clip(task.verdict.summary, 300) };
  if (task.error) line.error = clip(task.error, 500);
  if (task.diffStat?.files) line.changed_files = task.changedFiles;
  if (full && task.result) line.report = clip(task.result, 1500);
  return line;
}

/** The view of a mission, with what the mission itself does not say: the provider's accounts, when its work waits for one. */
async function viewOf(state) {
  const on = standOf(state)?.on.provider;
  const providers = ACCOUNT_PROVIDERS.includes(on) ? await call('GET', '/api/providers') : null;
  return missionView(state, { providers });
}

function missionView(state, { onlyNew = true, providers = null } = {}) {
  const { mission, tasks, runs = [] } = state;
  const sorted = [...tasks].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const known = reported.get(mission.id) || new Map();
  const lines = sorted.map((task) => {
    const stamp = stampOf(task);
    const isNew = known.get(task.id) !== stamp && ['done', 'review', 'blocked', 'failed'].includes(task.status);
    if (isNew) known.set(task.id, stamp);
    return taskLine(task, sorted, runs, !onlyNew || isNew);
  });
  reported.set(mission.id, known);
  const done = sorted.filter((t) => ['done', 'skipped'].includes(t.status)).length;
  const view = {
    mission: { id: mission.id, title: mission.title, status: mission.status, done: `${done}/${sorted.length}`, board: boardUrl(mission) },
    tasks: lines,
  };
  const handedOver = Boolean(mission.worktree?.parked && !mission.worktree.removed);
  const own = Boolean(mission.worktree && !mission.worktree.removed && !handedOver);
  if (own) view.mission.branch = mission.worktree.branch;
  // Where the result is right now: the place to run it from when testing.
  if (state.folder) {
    view.mission.folder = state.folder;
    view.mission.where = own
      ? mission.worktree.direct
        ? "the team's own folder for now; when everything is finished the changes are put into the user's project folder as uncommitted edits"
        : "its own branch and folder; the user's checkout is untouched until merge"
      : handedOver
        ? "handed over: the changes are in the user's project folder as uncommitted edits (the user reviews, commits and pushes them)"
        : mission.worktree?.merged
          ? "merged into the user's checkout"
          : "the user's project folder itself";
  } else {
    view.mission.where = 'decided when the mission starts; wait will report the folder';
  }
  if (mission.note) view.mission.note = mission.note;
  if (mission.verdict) view.leader_verdict = { verdict: mission.verdict.verdict, summary: clip(mission.verdict.summary, 400) };
  if (mission.checks?.results?.length) view.checks = checksView(mission.checks);
  else if (state.checks?.length) view.check_commands = state.checks;
  const last = (mission.requests || []).at(-1);
  if (last) view.last_feedback = { status: last.status, handled: clip(last.summary || 'the leader is reading it', 300) };
  const stand = standOf(state);
  if (stand) view.waiting_for_provider = standView(stand, providers);
  if (stand && !overSoon(stand)) told.set(mission.id, stand);
  else told.delete(mission.id);
  view.next = nextStep(mission, sorted, runs, stand && standStep(stand, providers));
  return view;
}

/** The project's own check commands and how they ended. Output only where one failed: that is what gets fixed. */
function checksView(checks) {
  return {
    ok: checks.ok,
    running: checks.running || undefined,
    commands: checks.results.map((r) => ({
      command: r.command,
      ok: r.ok,
      ...(r.ok ? {} : { exit_code: r.code, timed_out: r.timedOut || undefined, output_tail: clipCheckOutput(r.output || '', 1800) }),
    })),
  };
}

const handedOverNote = (mission) => (mission.worktree?.parked ? ' as uncommitted edits (nothing was committed or pushed: the user does that, or asks you to)' : '');

const TEST_NOW =
  "Test it now with the tools only you have: run or open the app from mission.folder, use the browser, your skills and other tools; call verify for the project's check commands. If anything is wrong, call feedback with what you saw (steps, expected, actual, error text, screenshots): the team's leader passes the fix to the agent that wrote that code. Then wait and test again. When it passes, report to the user.";

const WORKING = ['planning', 'running', 'checking', 'verifying', 'wrapping'];
/** One state of one attempt. Told apart by the run, since a mission that is done again counts its attempts from one. */
const stampOf = (task) => `${task.status}:${task.lastRunId || ''}`;
const leaderReading = (mission) => (mission.requests || []).some((q) => ['pending', 'triage'].includes(q.status));

/** Whether the mission has come to a point where the session has something to do. */
function needsSession(state) {
  const { mission, tasks, runs = [] } = state;
  if (runs.some((r) => r.pendingPermission)) return true;
  const known = reported.get(mission.id);
  if (tasks.some((t) => ['review', 'blocked', 'failed'].includes(t.status) && known?.get(t.id) !== stampOf(t))) return true;
  // The leader is still reading a message, or a run is still going: the state on show is about to change.
  if (leaderReading(mission) || runs.some((r) => ['starting', 'running'].includes(r.status))) return false;
  // Everything left waits for a provider: said once, since only the user can choose what to do about it.
  const stand = standOf(state);
  if (stand) return !overSoon(stand) && isNews(mission, stand);
  if (WORKING.includes(mission.status)) return false;
  if (mission.starting) return false;
  return true;
}

function nextStep(mission, tasks, runs, standing = null) {
  if (runs.some((r) => r.pendingPermission)) return 'A worker waits for the user to approve a command on the board. Tell the user, then call wait again.';
  if (leaderReading(mission)) return "The team's leader is reading your message and deciding who does what. Call wait again.";
  if (standing) return standing;
  switch (mission.status) {
    case 'planning':
      return "The team's leader is reading the repository and writing the plan. Call wait again.";
    case 'draft':
      return `The plan could not be written${mission.note ? ` (${mission.note})` : ''}. Tell the user, or write the plan yourself with start_mission.`;
    case 'running':
    case 'wrapping':
      return 'Work is in progress. Call wait again.';
    case 'checking':
      return 'The team leader is checking the whole result against the goal. Call wait again.';
    case 'verifying':
      return "The project's own check commands are running on the result. Call wait again.";
    case 'attention':
      return 'Nothing can move: a task is blocked, failed or awaits review. Decide per task with task_action (message, retry, skip, approve) or ask the user.';
    case 'review':
      if (mission.worktree?.direct) return `All tasks are finished, but the result was not put into the user's project folder${mission.note ? ` (${mission.note})` : ''}. It is in mission.folder. ${TEST_NOW} mission_action merge puts it into the project folder as uncommitted edits: only if the user asks.`;
      return `All tasks are finished on the mission branch. ${TEST_NOW} Merge only if the user asks.`;
    case 'done':
      if (mission.worktree?.removed) return 'The mission is closed. For more work on it, delegate a new request in the same line_of_work.';
      return `All tasks are finished; the changes are in the user's project folder${handedOverNote(mission)}. ${TEST_NOW}`;
    case 'paused':
      return 'The mission is paused (by the user or after a restart). Use mission_action resume when the user wants to continue.';
    case 'planned':
      // A plan that starts by itself shows as planned for a moment while its branch and folder are set up.
      if (mission.starting) return 'The plan is ready and the team is starting on it. Call wait again.';
      return 'The plan is on the board but not started. Use mission_action resume to start it.';
    default:
      return `Mission status: ${mission.status}.`;
  }
}

// ---------------------------------------------------------------------- tools

const TASK_SCHEMA = {
  type: 'object',
  properties: {
    key: { type: 'string', description: 'Short unique id, lowercase with dashes. Other tasks refer to it in depends_on.' },
    title: { type: 'string', description: 'Short title shown on the board (write it in the user\'s language).' },
    role: { type: 'string', enum: ['scout', 'design', 'build', 'test', 'review', 'docs'], description: 'scout/design/review are read-only; build/test/docs may edit files.' },
    tier: { type: 'string', enum: ['heavy', 'medium', 'light'], description: 'How hard the task is. The user\'s routing policy maps the tier to a model.' },
    brief: { type: 'string', description: 'Self-contained instructions. The worker sees only the goal, this brief, and the reports of tasks it depends on.' },
    files: { type: 'array', items: { type: 'string' }, description: 'Every path the task creates or edits (files or folders). Tasks whose files do not overlap run at the same time; tasks that share a file are run one after the other; a task that edits without naming files blocks all others.' },
    depends_on: { type: 'array', items: { type: 'string' }, description: 'Keys of tasks that must finish first.' },
    acceptance: { type: 'string', description: 'How the worker checks the task is done.' },
    tools: { type: 'string', enum: ['lean', 'full'], description: "full: this worker also gets the user's MCP servers, skills and plugins (about three times the tokens per step). Only for a task that needs one of them; leave it out otherwise." },
  },
  required: ['key', 'title', 'role', 'tier', 'brief'],
};

const TOOLS = [
  {
    name: 'team',
    description:
      'Show the Workboard team: which model does each tier on Claude, Google and DeepSeek, the routing mode and order the user chose, how full the Claude limit and the Google quota are, which Google account is in use, and the missions already on the board for a workspace.',
    inputSchema: { type: 'object', properties: { workspace_path: { type: 'string', description: 'Absolute path of the repo (optional).' } } },
  },
  {
    name: 'delegate',
    description:
      "Hand a request to the team and let the team's own leader plan it. The cheapest way for you to get work done: you pass what the user wants plus what you already know, the leader model reads the repository, splits the work, routes every task to the right model (Claude, Google Gemini or DeepSeek, by the user's settings), checks the result and sends work back until it is right. You only wait, then test. Returns the mission id and the board address. Afterwards call wait in a loop until the status is review (or done), test the result yourself, and call feedback with anything that is wrong.",
    inputSchema: {
      type: 'object',
      properties: {
        workspace_path: { type: 'string', description: 'Absolute path of the repository to work in, normally your current working directory.' },
        request: { type: 'string', description: 'What the user wants, in full, in their words, plus what you already found out (paths, causes, constraints, how to test it). The leader and every worker read it.' },
        title: { type: 'string', description: 'Short title for the board (optional).' },
        mode: { type: 'string', enum: ['team', 'one'], description: 'team (default): the leader plans and splits the work. one: a single agent does it, no planning run; right for a small, clear change.' },
        tier: { type: 'string', enum: ['heavy', 'medium', 'light'], description: 'For mode one: how hard the work is. Default medium.' },
        line_of_work: { type: 'string', description: 'Title (or id) of the line of work this request continues, from team. Omit to open a new one.' },
        leader: { type: 'string', description: 'Pin who leads, as "provider:model" with an optional "@effort", for example "claude:claude-sonnet-5-6", "google:gemini-4-neon@high" or "deepseek:deepseek-v4-pro@high". Omit to use the leader seat of the settings. Only when the user asks.' },
        leader_review: { type: 'string', enum: ['off', 'task', 'mission', 'both'], description: "What the team's leader checks before handing the result to you. Omit to follow the user's settings." },
        where: { type: 'string', enum: ['branch', 'here'], description: "branch (default): the team works on the mission's own git branch in its own folder, in parallel; test from mission.folder; the user's checkout changes only on merge. here: the team edits the user's project folder directly (tasks that name different files still run side by side), nothing to merge; use it when the change must show up in an app that is already running from that folder (a dev server with hot reload)." },
        tools: { type: 'string', enum: ['lean', 'full'], description: "Leave it out: the user's setting decides, normally per task (the team's leader gives the user's MCP servers, skills and plugins only to the tasks that need them). lean: six core tools for every task of this request, the fewest tokens. full: everything for every task, about three times the tokens per step." },
        attach: { type: 'array', items: { type: 'string' }, description: 'Absolute paths of files on this machine the team should see: screenshots, mock-ups, logs, documents.' },
        start: { type: 'boolean', description: 'false leaves the plan on the board for the user to read and start. Default true.' },
      },
      required: ['workspace_path', 'request'],
    },
  },
  {
    name: 'feedback',
    description:
      "After you tested a mission's result: tell the team what is wrong or what to change. By default it goes to the team's leader, who decides in one short run which agent fixes what (in the session that wrote that code, so it costs little), adds or drops tasks, and keeps what everyone should know. Also works while the mission is still running, to correct its course. Then call wait until the mission is finished again, and test again.",
    inputSchema: {
      type: 'object',
      properties: {
        mission_id: { type: 'string' },
        text: { type: 'string', description: 'What you saw, precisely: the steps, what you expected, what happened, the exact error text or log lines, the file or screen it is about. One message may list several problems.' },
        to: { type: 'string', description: "leader (default): the leader decides who fixes what. A task key or id: straight to that task's agent, no leader run. new_task: a new task for it. note: knowledge only, nothing is run; later tasks and later requests are told it." },
        attach: { type: 'array', items: { type: 'string' }, description: 'Absolute paths of files that show the problem: screenshots, logs.' },
      },
      required: ['mission_id', 'text'],
    },
  },
  {
    name: 'verify',
    description:
      "Run the project's own check commands (the ones the user set for the workspace, such as the tests or a type check) on a mission's result, in the mission's folder. Costs no tokens. Returns each command's outcome, with the end of the output where one failed: pass that to feedback.",
    inputSchema: { type: 'object', properties: { mission_id: { type: 'string' } }, required: ['mission_id'] },
  },
  {
    name: 'start_mission',
    description:
      'Hand a plan to the team and start it. You are the lead: you write the plan, Workboard runs every task whose dependencies are done on the model its tier maps to (a Claude model, a Google Gemini model or DeepSeek, by the user\'s routing policy), in the mission\'s own git branch, and shows progress on the board. Returns the mission id and the board address. Afterwards call wait in a loop.',
    inputSchema: {
      type: 'object',
      properties: {
        workspace_path: { type: 'string', description: 'Absolute path of the repository to work in, normally your current working directory.' },
        title: { type: 'string', description: 'Short mission title for the board.' },
        goal: { type: 'string', description: 'What the user wants, in full. Every worker reads it.' },
        tasks: { type: 'array', items: TASK_SCHEMA, description: 'The plan: the fewest tasks that do the job, usually 2 to 5. Each task costs a fresh agent that must orient itself, so do not split what one task can do.' },
        shared_context: { type: 'string', description: 'What you already learned that every worker needs (conventions, the test command, key paths and signatures), at most 150 words. It saves each worker from rediscovering it.' },
        approval: { type: 'string', enum: ['auto', 'each'], description: 'auto (default): tasks finish on their own. each: the user approves every editing task on the board.' },
        start: { type: 'boolean', description: 'false leaves the plan on the board for the user to start. Default true.' },
        line_of_work: { type: 'string', description: 'Title (or id) of the line of work this request continues, from team. The board groups requests by line of work. Omit to open a new one named after the title.' },
        leader_review: { type: 'string', enum: ['off', 'task', 'mission', 'both'], description: 'Have the team\'s own leader model check the work and send it back until it is right: every editing task against its brief (task), the whole result against the goal (mission), or both. Default off: you review the results yourself.' },
        where: { type: 'string', enum: ['branch', 'here'], description: "branch (default): the mission's own git branch and folder. here: edit the user's project folder directly (see delegate)." },
        attach: { type: 'array', items: { type: 'string' }, description: 'Absolute paths of files the workers should see: screenshots, logs, documents.' },
      },
      required: ['workspace_path', 'title', 'goal', 'tasks'],
    },
  },
  {
    name: 'wait',
    description:
      'Wait until a mission needs you (it is finished; a task failed, is blocked, asks a question or awaits approval; or everything left waits for a provider whose limit is used up) or timeout_sec passes. Steps the team takes in between do not interrupt the wait. Returns every task\'s state, with the report of tasks that finished since your last call, and what to do next. Call it repeatedly while the mission runs.',
    inputSchema: {
      type: 'object',
      properties: { mission_id: { type: 'string' }, timeout_sec: { type: 'number', description: 'How long to wait, 5 to 50 seconds. Default 40.' } },
      required: ['mission_id'],
    },
  },
  {
    name: 'task_result',
    description: 'The full report of one task, the files it changed, and optionally the diff.',
    inputSchema: {
      type: 'object',
      properties: { task_id: { type: 'string' }, include_diff: { type: 'boolean', description: 'Include the patch (truncated when large).' } },
      required: ['task_id'],
    },
  },
  {
    name: 'mission_diff',
    description: 'Everything a mission changed so far against the branch it started from: files with line counts, and optionally the patch.',
    inputSchema: {
      type: 'object',
      properties: { mission_id: { type: 'string' }, include_patch: { type: 'boolean' } },
      required: ['mission_id'],
    },
  },
  {
    name: 'add_tasks',
    description: 'Add tasks to a mission that is planned or running, for example a fix after a review. depends_on may name keys of existing tasks.',
    inputSchema: {
      type: 'object',
      properties: { mission_id: { type: 'string' }, tasks: { type: 'array', items: TASK_SCHEMA } },
      required: ['mission_id', 'tasks'],
    },
  },
  {
    name: 'task_action',
    description:
      'Act on one task. message: send the worker text (it steers a running task, or answers and resumes a blocked or finished one in the same session, which is cheaper than a new task because the worker keeps its context). retry: run it again from scratch, optionally pinned to a model such as "claude:claude-opus-5-6", "google:gemini-helium" or "deepseek:deepseek-flash" (add "@high" to pin the effort level too). skip: give up on it so dependents can go on. approve: accept a task awaiting review (its work is then merged), or one whose check by the leader waits for a provider, without that check. resolve: after a conflict, have the agent of that task merge its changes with those of the team. stop: stop a running task.',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string' },
        action: { type: 'string', enum: ['message', 'retry', 'skip', 'approve', 'resolve', 'stop'] },
        text: { type: 'string', description: 'For message.' },
        model: { type: 'string', description: 'For retry: "auto" or "provider:model".' },
      },
      required: ['task_id', 'action'],
    },
  },
  {
    name: 'mission_action',
    description:
      'Act on a mission. resume: start or continue it. pause: let running tasks finish, start no new ones. stop: stop all running tasks now. redo: stop everything and do the mission again (scope says from where), when the result went the wrong way and a correction through feedback is not enough. merge: merge the mission branch into the branch it started from. resolve_merge: after a final merge conflict, have an agent resolve conflicts in the mission worktree and leave it in review. keep_branch: close the mission and keep its branch for a pull request. discard: delete the branch and every change. redo, merge, keep_branch and discard drop work or change the user\'s repository: do them only when the user asked for it.',
    inputSchema: {
      type: 'object',
      properties: {
        mission_id: { type: 'string' },
        action: { type: 'string', enum: ['resume', 'pause', 'stop', 'redo', 'merge', 'resolve_merge', 'keep_branch', 'discard'] },
        scope: { type: 'string', enum: ['open', 'all', 'plan'], description: 'redo only. open: just the tasks that have begun and are not finished; what is done stays. all: every task of the same plan, from the project as it is now; what was handed over and not committed is taken out of the project folder first. plan: drop the plan too, and let the leader write a new one.' },
        note: { type: 'string', description: 'redo only: what went wrong last time and what to mind now; the whole team is told.' },
        request: { type: 'string', description: 'redo with scope plan: the goal in new words. Left out, the goal stays.' },
      },
      required: ['mission_id', 'action'],
    },
  },
];

TOOLS.push({
  name: 'google_accounts',
  description:
    "The user's Google accounts (Google AI Pro or Ultra, run through Antigravity CLI) the team works on. Several can be signed in side by side on this machine; one is in use at a time, and the user chooses which. list: every account by the name the board shows (Tài khoản 1, Tài khoản 2) and its email, whether it is signed in, which is in use, how full each quota is (Gemini models, and Claude/GPT models, each with a 5-hour and a weekly window), and whether a short trial run worked on it. use: put another account in use when the user asks for it; work that waits for Google goes on with it at once. Never switch on your own: when a quota is used up, say which account has room and ask. refresh: read sign-ins and quotas again. try: a one-word run on an account, to see that work runs there. add: start signing one more account in (with account: sign a signed-out one in again); the others stay signed in. It returns an address for the user to open; they paste the code Google then shows into the board, never into the chat. remove: sign an added account out and forget it, only when the user asks.",
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'use', 'refresh', 'try', 'add', 'remove'], description: 'Default list.' },
      account: { type: 'string', description: 'Which account: its number on the board (2), name, email or id. For use, try and remove; for add only to sign that account in again.' },
    },
  },
});

TOOLS.push({
  name: 'chatgpt_accounts',
  description:
    "The user's ChatGPT accounts (Plus, Team and other ChatGPT plans, run through the Codex CLI) the team works on. Several can be signed in side by side on this machine; one is in use at a time, and the user chooses which. list: every account by the name the board shows (Tài khoản 1, Tài khoản 2), its email and plan, whether it is signed in, which is in use, how full its 5-hour and weekly Codex limits are, and whether a short trial run worked on it. use: put another account in use when the user asks for it; work that waits for ChatGPT goes on with it at once. Never switch on your own: when a limit is used up, say which account has room and ask. refresh: read sign-ins and limits again. try: a one-word Codex run on an account, to see that work runs there. add: start signing one more account in (with account: sign a signed-out one in again); the others stay signed in. It returns a verification address and a code for the user to enter on ChatGPT's page, never in this chat; Workboard finishes the sign-in by itself. remove: sign an added account out and forget it, only when the user asks.",
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'use', 'refresh', 'try', 'add', 'remove'], description: 'Default list.' },
      account: { type: 'string', description: 'Which account: its number on the board (2), name, email or id. For use, try and remove; for add only to sign that account in again.' },
    },
  },
});

/**
 * What a session knows about the team before it calls a tool. Claude Code shows it only the
 * first 4096 characters (measured; older versions fewer), so what matters most comes first.
 */
const INSTRUCTIONS = `Workboard runs coding tasks on a team of agents (Claude, Google Gemini through the user's Google AI Pro subscription, ChatGPT through a ChatGPT plan, and DeepSeek) and shows their progress on a live board the user can watch and control.

Use these tools when the user asks to split or delegate work, to use Google (Gemini, AI Pro, Antigravity) or DeepSeek alongside Claude, or mentions Workboard, "đội", "giao việc" or "chia việc". For such requests use them instead of your own subagents, so the work appears on the board.

Accounts: Claude is the account Claude Code is signed in to on this machine. Google and ChatGPT can each have several accounts signed in; one of each is in use, and only the user chooses which (google_accounts, chatgpt_accounts: use, add). When the one in use is full, work goes to another provider if the routing allows, else wait returns waiting_for_provider: tell the user and ask. A Google worker cannot ask for approval mid-run; a command that would need it stops the task with a blocked report. chatgpt_accounts add gives the user a link and a code for ChatGPT's own page, never for this chat.

Two ways to give the team work:
- delegate: pass the request and what you know; the team's own leader plans and checks. It costs you the fewest tokens: prefer it unless you already know the code well enough to write the plan.
- start_mission: you write the plan (see "Leading").

Which model takes a task is the user's routing setting (team shows it). Plan by tier; pin a model (task_action retry) only when the user asks.

The test loop. The team's agents have files and a shell, but no browser, none of your skills and none of your other tools. So whenever the result can be tried out:
1. delegate (or start_mission), tell the user the board address, then call wait until the status is review (or done, for work put into the user's folder).
2. Test it yourself: run or open it from mission.folder, click through it in the browser, use your skills, and call verify for the project's check commands.
3. Anything wrong: call feedback with exactly what you saw (steps, expected, actual, error text, screenshots). The leader hands each fix to the agent that wrote that code. Wait, then test again.
4. After three rounds on the same problem without progress, stop and tell the user what is stuck. At the end report what was done and what you tested.
wait says where the result is (mission.where, mission.folder). By default it arrives in the user's project folder as uncommitted edits (status done); with the other setting it stays on its own branch (status review). Feedback reopens the mission either way. Commit, push or merge only when the user asks.

The board groups requests into lines of work. When a request continues one, call team first and pass that line's title as line_of_work: its notes tell the team what earlier requests did. To change what a task already did, use task_action message (its agent goes on in its own session); use add_tasks for work no task covers.

Leading:
1. Read the repository, then plan the fewest tasks that do the job, each with a self-contained brief, a role, a tier (how hard it is), the exact files it owns and what it depends on. Tasks whose files do not overlap run at the same time; tasks that share a file run one after the other; an edit to a file another running task owns is refused. Never give two tasks the same piece of work. Put what you learned in shared_context.
2. start_mission, tell the user the board address, and call wait in a loop. When a task is blocked or failed: answer or correct it (task_action message), retry, skip, or ask the user. Changes that collide are merged by the task's own agent; what still needs "resolve" is reported to you.
3. When all is done, read the results (task_result, mission_diff), test as above, and report.`;

/** The Google side of the team as the session reads it. */
function googleView(google, { brief = false } = {}) {
  if (!google) return { available: false, reason: 'This Workboard has no Google support.' };
  const quota = (account) =>
    Object.fromEntries(
      (account.quota || []).map((group) => [
        QUOTA[group.key] || group.key,
        Object.fromEntries(group.windows.map((w) => [w.kind === 'five_hour' ? '5h' : w.kind === 'seven_day' ? 'weekly' : w.kind, { used_percent: w.percent, resets_at: localTime(w.resetsAt) }])),
      ]),
    );
  const trialOf = (a) => (a.trying ? 'running now' : !a.trial ? null : a.trial.ok ? 'work runs on it' : `failed: ${a.trial.note}`);
  const accounts = google.accounts.map((a) => ({
    id: a.id,
    name: a.name,
    email: a.email,
    kind: a.kind === 'machine' ? "this machine's own sign-in (shared with the Antigravity app)" : 'added in Workboard',
    in_use: a.active,
    signed_in: a.signedIn,
    quota: quota(a),
    limited_until: Object.fromEntries(Object.entries(a.limited || {}).map(([group, until]) => [QUOTA[group] || group, localTime(until)])),
    trial_run: trialOf(a),
    error: a.lastError || null,
    ...(a.signingIn ? { sign_in_address: `${base()}${a.signingIn.open}` } : {}),
  }));
  const active = accounts.find((a) => a.in_use);
  return {
    enabled: google.enabled,
    available: google.available.ok,
    reason: google.available.reason || null,
    agy: google.agy.missing ? 'not installed (winget install Google.AntigravityCLI)' : `${google.agy.path}${google.agy.version ? ` (${google.agy.version})` : ''}`,
    account_in_use: active ? accountName(active) : null,
    ...(brief
      ? { quota_in_use: active?.quota || {}, other_accounts: accounts.filter((a) => !a.in_use).map(accountName) }
      : { accounts, pending_sign_ins: google.pending.map((p) => ({ sign_in_address: `${base()}${p.open}`, started_at: localTime(p.startedAt) })) }),
  };
}

/** The five hours and the week of a Claude or ChatGPT plan, as the session reads them. */
const limitWindows = (data) =>
  Object.fromEntries(
    (data.windows || []).map((w) => [
      w.kind === 'five_hour' ? '5h' : w.kind === 'seven_day' ? 'weekly' : w.kind,
      { used_percent: w.percent, resets_at: w.resetsAt ? localTime(w.resetsAt) : null },
    ]),
  );

/** The Claude side of the team as the session reads it: the one account Claude Code is signed in to. */
const claudeView = (data) => ({
  enabled: data.enabled,
  available: data.available.ok,
  reason: data.available.reason || null,
  account_in_use: data.email,
  plan: data.plan,
  signed_in: data.connected,
  limits_in_use: limitWindows(data),
  limit_used_percent: data.usedPercent,
  limited_until: localTime(data.limitedUntil),
});

/** The ChatGPT side of the team as the session reads it. */
function chatgptView(data, { brief = false } = {}) {
  if (!data) return { available: false, reason: 'This Workboard has no ChatGPT support.' };
  const trialOf = (a) => (a.trying ? 'running now' : !a.trial ? null : a.trial.ok ? 'work runs on it' : `failed: ${a.trial.note}`);
  const accounts = (data.accounts || []).map((a) => ({
    id: a.id,
    name: a.name,
    email: a.email,
    kind: a.kind === 'machine' ? "this machine's own sign-in (shared with the Codex app)" : 'added in Workboard',
    in_use: a.active,
    signed_in: a.signedIn,
    plan: a.plan || null,
    workspace: a.workspace || null,
    windows: limitWindows(a),
    used_percent: a.usedPercent ?? null,
    limited_until: localTime(a.limitedUntil),
    trial_run: trialOf(a),
    error: a.lastError || null,
    ...(a.signingIn
      ? { sign_in_address: `${base()}${a.signingIn.open}`, sign_in_url: a.signingIn.url || null, user_code: a.signingIn.userCode || null }
      : {}),
  }));
  const active = accounts.find((a) => a.in_use);
  return {
    enabled: data.enabled,
    available: data.available?.ok,
    reason: data.available?.reason || null,
    account_in_use: active ? accountName(active) : null,
    codex: data.cli ? { path: data.cli.path, version: data.cli.version, source: data.cli.source } : null,
    ...(brief
      ? { limits_in_use: active?.windows || {}, other_accounts: accounts.filter((a) => !a.in_use).map(accountName) }
      : {
          accounts,
          pending_sign_ins: (data.pending || []).map((p) => ({
            sign_in_address: `${base()}${p.open}`,
            sign_in_url: p.url || null,
            user_code: p.userCode || null,
            started_at: localTime(p.startedAt),
          })),
        }),
  };
}

async function workspaceFor(dir) {
  if (!dir) throw new Error('workspace_path is required: the absolute path of the repository.');
  return call('POST', '/api/workspaces', { path: dir });
}

/** The account a session means by its number on the board, its name, email or id. */
async function pickAccount(provider, account) {
  const list = `${provider}_accounts list`;
  const wanted = String(account || '').normalize('NFC').trim().toLowerCase();
  if (!wanted) throw new Error(`account is required: a name, number, email or id from ${list}.`);
  const { accounts } = (await call('GET', '/api/providers'))[provider];
  const named = (...values) => accounts.filter((a) => values.some((key) => (a[key] || '').toLowerCase() === wanted));
  const place = Number(/^(?:tài khoản|tk|account|#)?\s*(\d+)$/.exec(wanted)?.[1]);
  const found = [named('id', 'email'), named('name'), accounts.slice(place - 1, place)].find((some) => some.length) || [];
  if (found.length > 1) throw new Error(`More than one ${PROVIDER[provider]} account is called ${account}. Use the id from ${list}.`);
  if (!found.length) throw new Error(`No ${PROVIDER[provider]} account ${account}. Call ${list}.`);
  return found[0];
}

/** How the one-word run on an account went. */
function trialResult(provider, data, target) {
  const trial = data.accounts.find((a) => a.id === target.id)?.trial;
  return { ok: Boolean(trial?.ok), model: trial?.model, note: trial?.note || (trial ? null : `No trial ran: the light seat has no ${PROVIDER[provider]} model, or one is under way.`) };
}

const NOT_IN_USE_YET = 'The other accounts stay signed in, and the new one is not in use until the user chooses it. ';

const planTask = (t) => ({ ...t, dependsOn: t.depends_on || t.dependsOn || [] });

const handlers = {
  async team({ workspace_path }) {
    const snap = await call('GET', '/api/snapshot');
    const { settings, providers } = snap;
    const seat = (s) => ({
      claude: s.claude,
      claude_effort: s.claudeEffort || null,
      google: s.google || null,
      google_effort: s.googleEffort || null,
      chatgpt: s.chatgpt || null,
      chatgpt_effort: s.chatgptEffort || null,
      deepseek: s.deepseek,
      deepseek_effort: s.deepseekEffort || null,
    });
    const order = (settings.routing.order || ['claude', 'google', 'chatgpt', 'deepseek']).join(' → ');
    const out = {
      routing_mode: settings.routing.mode,
      routing_order: order,
      routing_note: {
        auto: `Down the order ${order}: Claude, Google and ChatGPT each keep work until their limit fills (light tasks leave at ${settings.routing.shiftFrom}%, medium +10, heavy +20) or they are unavailable; DeepSeek takes what reaches it`,
        save: `Claude only for heavy tasks and the leader; medium and light go down the order without Claude (${order})`,
        claude: 'Claude only: when its limit is used up the work waits until it opens',
        google: 'Google only, on the account in use: when its quota is used up the work waits, until it opens or the user chooses another account',
        chatgpt: 'ChatGPT only, on the account in use: when its limit is used up the work waits, until it opens or the user chooses another account',
        deepseek: 'DeepSeek only',
      }[settings.routing.mode],
      tiers: Object.fromEntries(Object.entries(settings.team.tiers).map(([tier, s]) => [tier, seat(s)])),
      leader: seat(settings.team.leader),
      claude: claudeView(providers.claude),
      google: googleView(providers.google, { brief: true }),
      chatgpt: { ...chatgptView(providers.chatgpt, { brief: true }), limit_used_percent: providers.chatgpt.usedPercent },
      deepseek: { available: providers.deepseek.available.ok, reason: providers.deepseek.available.reason },
      max_parallel_runs: settings.run.maxConcurrent,
      board: base(),
    };
    if (workspace_path) {
      const workspace = await workspaceFor(workspace_path);
      out.workspace = { id: workspace.id, name: workspace.name, isolation: workspace.settings.isolation, routing_override: workspace.settings.routingMode };
      const missions = snap.missions.filter((m) => m.workspaceId === workspace.id && !['discarded'].includes(m.status));
      out.missions = missions.slice(-15).map((m) => ({ id: m.id, title: m.title, status: m.status, line_of_work: m.threadId }));
      // What each line of work already knows: pass its title as line_of_work to continue it.
      out.lines_of_work = (snap.threads || [])
        .filter((t) => t.workspaceId === workspace.id && !t.archived)
        .slice(-20)
        .map((t) => ({
          id: t.id,
          title: t.title,
          folders: t.scope,
          notes: t.memory || null,
          requests: missions.filter((m) => m.threadId === t.id).length,
        }));
    }
    return out;
  },

  async delegate({ workspace_path, request, title, mode, tier, line_of_work, leader, leader_review, where, tools, attach, start }) {
    if (!String(request || '').trim()) throw new Error('request is required: what the user wants, in full.');
    const workspace = await workspaceFor(workspace_path);
    const mission = await call('POST', '/api/missions', {
      workspaceId: workspace.id,
      mode: mode === 'one' ? 'single' : 'plan',
      // Asked for by a chat session, led by the team's own leader.
      origin: 'claude',
      title,
      goal: request,
      tier,
      thread: line_of_work,
      leaderAssign: leader,
      review: leader_review,
      where: where === 'here' ? 'here' : undefined,
      toolset: tools,
      attachments: await upload(attach),
      autoStart: start !== false,
    });
    const state = await call('GET', `/api/missions/${mission.id}`);
    seenRev.set(mission.id, state.mission.rev || 0);
    const view = await viewOf(state);
    view.note = `Tell the user they can watch and control this run at ${view.mission.board}`;
    return view;
  },

  async feedback({ mission_id, text, to, attach }) {
    if (!String(text || '').trim()) throw new Error('text is required: what you saw when you tested.');
    const before = await call('GET', `/api/missions/${mission_id}`);
    let target = 'auto';
    const who = String(to || 'leader').trim();
    if (who === 'note') target = 'note';
    else if (who === 'new_task' || who === 'new') target = 'new';
    else if (who !== 'leader' && who !== 'auto') {
      const task = before.tasks.find((t) => t.key === who || t.id === who);
      if (!task) throw new Error(`No task ${who} in this mission. Use a key from wait, or leave "to" out so the leader decides.`);
      target = task.id;
    }
    await call('POST', `/api/missions/${mission_id}/followup`, { text, target, attachments: await upload(attach), from: 'claude' });
    const state = await call('GET', `/api/missions/${mission_id}`);
    seenRev.set(mission_id, state.mission.rev || 0);
    const view = await viewOf(state);
    const last = (state.mission.requests || []).at(-1);
    return {
      ok: true,
      handled: last?.summary || 'The leader is reading it.',
      mission: view.mission,
      tasks: view.tasks,
      waiting_for_provider: view.waiting_for_provider,
      next:
        target === 'note'
          ? 'Kept as knowledge for the team; nothing was run.'
          : view.waiting_for_provider
            ? view.next
            : 'The team is working on it. Call wait until the mission is finished again, then test again.',
    };
  },

  async verify({ mission_id }) {
    const mission = await call('POST', `/api/missions/${mission_id}/verify`);
    if (!mission?.checks?.results?.length) return { ok: null, note: 'No check ran.' };
    const checks = checksView(mission.checks);
    return {
      ...checks,
      folder: (await call('GET', `/api/missions/${mission_id}`)).folder,
      next: checks.ok
        ? "The project's checks pass. Go on with what they do not cover (the app in the browser, your skills)."
        : mission.checks.results.some((r) => r.timedOut)
          ? 'A check was stopped because it took too long: that says nothing about the result. Run the part of it that covers this change yourself in the folder, and tell the user the command needs a shorter form.'
          : 'A check failed. Call feedback with the failing command and its output_tail.',
    };
  },

  async start_mission({ workspace_path, title, goal, tasks, approval, start, shared_context, line_of_work, leader_review, where, attach }) {
    if (!Array.isArray(tasks) || !tasks.length) throw new Error('tasks must be a non-empty array.');
    const workspace = await workspaceFor(workspace_path);
    const mission = await call('POST', '/api/missions', {
      workspaceId: workspace.id,
      mode: 'manual',
      origin: 'claude',
      title,
      goal,
      context: shared_context,
      approval,
      autoStart: start !== false,
      thread: line_of_work,
      review: leader_review,
      where: where === 'here' ? 'here' : undefined,
      attachments: await upload(attach),
      tasks: tasks.map(planTask),
    });
    const state = await call('GET', `/api/missions/${mission.id}`);
    seenRev.set(mission.id, state.mission.rev || 0);
    const view = await viewOf(state);
    view.note = `Tell the user they can watch and control this run at ${view.mission.board}`;
    return view;
  },

  async wait({ mission_id, timeout_sec }) {
    const timeout = Math.min(50, Math.max(5, Number(timeout_sec) || 40));
    const until = Date.now() + timeout * 1000;
    let state;
    let changed = false;
    // Every call is a turn of the session, and every turn rereads its whole context. So a call
    // comes back when there is something for the session to do, not on every step the team takes.
    for (;;) {
      const left = Math.max(1, Math.ceil((until - Date.now()) / 1000));
      state = await call('GET', `/api/missions/${mission_id}/wait?rev=${seenRev.get(mission_id) ?? 0}&timeout=${left}`);
      seenRev.set(mission_id, state.mission.rev || 0);
      changed = changed || state.changed;
      if (needsSession(state) || Date.now() >= until - 400) break;
    }
    const view = await viewOf(state);
    view.changed = changed;
    return view;
  },

  async task_result({ task_id, include_diff }) {
    const snap = await call('GET', '/api/snapshot');
    const task = snap.tasks.find((t) => t.id === task_id || t.key === task_id);
    if (!task) throw new Error(`No task ${task_id}.`);
    const out = {
      key: task.key,
      title: task.title,
      status: task.status,
      model: task.route ? `${task.route.provider}:${task.route.model}` : null,
      why_this_model: task.route?.reasons,
      attempts: task.attempts,
      report: task.result || null,
      error: task.error,
      needs: task.needs,
      changed_files: task.changedFiles,
    };
    if (include_diff) {
      const diff = await call('GET', `/api/tasks/${task.id}/diff`);
      out.diff = { files: diff.files, patch: clip(diff.patch, 30_000) };
    }
    return out;
  },

  async mission_diff({ mission_id, include_patch }) {
    const diff = await call('GET', `/api/missions/${mission_id}/diff`);
    const out = { base: diff.base, files: diff.files, added: diff.added, removed: diff.removed };
    if (include_patch) out.patch = clip(diff.patch, 40_000);
    return out;
  },

  async add_tasks({ mission_id, tasks }) {
    if (!Array.isArray(tasks) || !tasks.length) throw new Error('tasks must be a non-empty array.');
    const added = [];
    for (const task of tasks) {
      const state = await call('GET', `/api/missions/${mission_id}`);
      const deps = (task.depends_on || []).map((key) => state.tasks.find((t) => t.key === key || t.id === key)?.id).filter(Boolean);
      const record = await call('POST', `/api/missions/${mission_id}/tasks`, { ...task, deps });
      added.push({ key: record.key, id: record.id });
    }
    return { added, next: 'Call wait to follow them. If the mission was finished or paused, use mission_action resume.' };
  },

  async task_action({ task_id, action, text, model }) {
    const snap = await call('GET', '/api/snapshot');
    const task = snap.tasks.find((t) => t.id === task_id || t.key === task_id);
    if (!task) throw new Error(`No task ${task_id}.`);
    if (action === 'message') {
      if (!text) throw new Error('text is required for message.');
      await call('POST', `/api/tasks/${task.id}/message`, { text });
    } else if (action === 'retry') await call('POST', `/api/tasks/${task.id}/retry`, model ? { assign: model } : {});
    else if (action === 'skip') await call('POST', `/api/tasks/${task.id}/skip`);
    else if (action === 'approve') await call('POST', `/api/tasks/${task.id}/approve`);
    else if (action === 'resolve') await call('POST', `/api/tasks/${task.id}/resolve`);
    else if (action === 'stop') {
      if (!task.lastRunId) throw new Error('This task has no run to stop.');
      await call('POST', `/api/runs/${task.lastRunId}/stop`);
    } else throw new Error(`Unknown action ${action}.`);
    return { ok: true, task: task.key, action, next: 'Call wait to see the effect.' };
  },

  async google_accounts({ action = 'list', account }) {
    if (action === 'refresh') return googleView((await call('POST', '/api/providers/google/check')).google);
    if (action === 'use') {
      const target = await pickAccount('google', account);
      const google = await call('POST', `/api/google/accounts/${target.id}/use`);
      const shut = Object.entries(google.accounts.find((a) => a.active)?.limited || {});
      return {
        ok: true,
        in_use: accountName(target),
        next: shut.length
          ? `Tell the user that this account has used up a quota too: ${shut.map(([group, until]) => `${QUOTA[group] || group} until ${localTime(until)}`).join(', ')}. Work for those models waits until then.`
          : 'Work that waited for Google goes on with this account now; a run under way finishes on the account it began with. Call wait to follow a mission.',
        google: googleView(google),
      };
    }
    if (action === 'try') {
      const target = await pickAccount('google', account);
      const google = await call('POST', `/api/google/accounts/${target.id}/try`);
      return { account: accountName(target), ...trialResult('google', google, target), google: googleView(google) };
    }
    if (action === 'add') {
      const again = String(account || '').trim() ? await pickAccount('google', account) : null;
      const started = await call('POST', '/api/google/accounts', !again ? {} : again.kind === 'machine' ? { machine: true } : { account: again.id });
      return {
        sign_in_address: `${base()}/api/google/logins/${started.id}/open`,
        board: `${base()}/#/settings/connect`,
        next: `Give the user sign_in_address. It leads to Google's sign-in page and works for 12 hours; each opening gives a page of its own, whose code is good for 5 minutes. They open it in the browser where ${again ? 'that account' : 'the account to add'} is at hand, sign in, and paste the code Google shows into the box on the board (${base()}/#/settings/connect, Tài khoản Google AI), not into this chat. ${again ? '' : NOT_IN_USE_YET}Afterwards call google_accounts list: trial_run says whether work runs on it.`,
      };
    }
    if (action === 'remove') {
      const target = await pickAccount('google', account);
      return { ok: true, removed: accountName(target), google: googleView(await call('DELETE', `/api/google/accounts/${target.id}`)) };
    }
    return googleView((await call('GET', '/api/providers')).google);
  },

  async chatgpt_accounts({ action = 'list', account }) {
    if (action === 'refresh') return chatgptView((await call('POST', '/api/providers/chatgpt/check')).chatgpt);
    if (action === 'use') {
      const target = await pickAccount('chatgpt', account);
      const data = await call('POST', `/api/chatgpt/accounts/${target.id}/use`);
      const shut = data.accounts.find((a) => a.active)?.limitedUntil;
      return {
        ok: true,
        in_use: accountName(target),
        next: shut
          ? `Tell the user that this account has used up its ChatGPT limit too: until ${localTime(shut)}. Work waits until then.`
          : 'Work that waited for ChatGPT goes on with this account now; a run under way finishes on the account it began with. Call wait to follow a mission.',
        chatgpt: chatgptView(data),
      };
    }
    if (action === 'try') {
      const target = await pickAccount('chatgpt', account);
      const data = await call('POST', `/api/chatgpt/accounts/${target.id}/try`);
      return { account: accountName(target), ...trialResult('chatgpt', data, target), chatgpt: chatgptView(data) };
    }
    if (action === 'add') {
      const again = String(account || '').trim() ? await pickAccount('chatgpt', account) : null;
      const started = await call('POST', '/api/chatgpt/accounts', !again ? {} : again.kind === 'machine' ? { machine: true } : { account: again.id });
      return {
        sign_in_address: `${base()}/api/chatgpt/logins/${started.id}/open`,
        sign_in_url: started.url || null,
        user_code: started.userCode || null,
        board: `${base()}/#/settings/connect`,
        next: `Give the user sign_in_url and user_code: they open ChatGPT's verification page, enter the code there, and Workboard finishes the sign-in by itself. Do not ask them to paste the code in this chat. ${again ? '' : NOT_IN_USE_YET}Afterwards call chatgpt_accounts list: trial_run says whether work runs on it.`,
      };
    }
    if (action === 'remove') {
      const target = await pickAccount('chatgpt', account);
      return { ok: true, removed: accountName(target), chatgpt: chatgptView(await call('DELETE', `/api/chatgpt/accounts/${target.id}`)) };
    }
    return chatgptView((await call('GET', '/api/providers')).chatgpt);
  },

  async mission_action({ mission_id, action, scope, note, request }) {
    const routes = { resume: 'start', pause: 'pause', stop: 'stop', redo: 'redo', merge: 'merge', resolve_merge: 'resolve-merge', keep_branch: 'keep', discard: 'discard' };
    if (!routes[action]) throw new Error(`Unknown action ${action}.`);
    if (action === 'redo' && !scope) throw new Error('scope is required for redo: open, all or plan.');
    const mission = await call('POST', `/api/missions/${mission_id}/${routes[action]}`, action === 'redo' ? { scope, note, goal: request } : undefined);
    return { ok: true, mission: { id: mission.id, title: mission.title, status: mission.status } };
  },
};

// ---------------------------------------------------------------------- JSON-RPC over stdio

const out = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);

async function onMessage(message) {
  const { id, method, params } = message;
  if (method === 'initialize') {
    return out({
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'workboard', version: '2.0.0' },
        instructions: INSTRUCTIONS,
      },
    });
  }
  if (method === 'ping') return out({ id, result: {} });
  if (method === 'tools/list') return out({ id, result: { tools: TOOLS } });
  if (method === 'tools/call') {
    const handler = handlers[params?.name];
    if (!handler) return out({ id, result: { content: [{ type: 'text', text: `Unknown tool ${params?.name}` }], isError: true } });
    try {
      await ensureServer();
      const result = await handler(params.arguments || {});
      return out({ id, result: { content: [{ type: 'text', text: JSON.stringify(result, null, 1) }] } });
    } catch (error) {
      return out({ id, result: { content: [{ type: 'text', text: `Workboard: ${error.message}` }], isError: true } });
    }
  }
  if (id !== undefined && id !== null) out({ id, error: { code: -32601, message: `Method not found: ${method}` } });
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  if (message.method) onMessage(message).catch((error) => process.stderr.write(`workboard mcp: ${error.message}\n`));
});
