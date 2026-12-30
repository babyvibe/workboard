// The words given to the leader and the workers. Instructions are in English;
// what they write back for the board is Vietnamese.
//
// Two things are deliberate here:
// - WORKER_SYSTEM is one fixed text for every worker, whatever its role. It sits in
//   the cached part of the prompt, so keeping it identical lets one worker's cache
//   serve the next. Everything that differs per task goes in the task message.
// - The prompts push for few steps: every step an agent takes re-sends its whole
//   context, so needless reads and re-checks are what a run's tokens are spent on.
import { clipCheckOutput } from './quality.mjs';
import { clip } from './util.mjs';

export const ROLES = {
  scout: { label: 'Khảo sát', readOnly: true, tier: 'light', hint: 'find and read code, summarise what exists; changes nothing' },
  design: { label: 'Thiết kế', readOnly: true, tier: 'heavy', hint: 'decide an approach or diagnose an unclear bug; returns a plan, changes nothing' },
  build: { label: 'Thực hiện', readOnly: false, tier: 'medium', hint: 'implement a change with a clear spec' },
  test: { label: 'Kiểm thử', readOnly: false, tier: 'medium', hint: 'write or fix tests and run them' },
  review: { label: 'Rà soát', readOnly: true, tier: 'heavy', hint: 'read the changes, run the checks, report problems; changes nothing' },
  docs: { label: 'Tài liệu', readOnly: false, tier: 'light', hint: 'write or update documentation' },
};
export const ROLE_IDS = Object.keys(ROLES);
export const TIER_IDS = ['heavy', 'medium', 'light'];

const TASK_ITEM = {
  type: 'object',
  properties: {
    key: { type: 'string', description: 'Short unique id, lowercase with dashes' },
    title: { type: 'string', description: 'Short task title, under 60 characters' },
    role: { type: 'string', enum: ROLE_IDS },
    tier: { type: 'string', enum: TIER_IDS },
    brief: { type: 'string', description: 'Self-contained instructions for the agent doing the task' },
    files: { type: 'array', items: { type: 'string' }, description: 'Every path this task creates or edits (files or folders). Required for tasks that edit.' },
    dependsOn: { type: 'array', items: { type: 'string' }, description: 'Keys of tasks that must finish first' },
    acceptance: { type: 'string', description: 'How to check the task is done' },
    tools: {
      type: 'string',
      enum: ['lean', 'full'],
      description: "full: this task also gets the user's MCP servers, plugins and skills listed under TOOLS, at about three times the tokens per step. Leave it out unless the task needs one of them.",
    },
  },
  required: ['key', 'title', 'role', 'tier', 'brief', 'dependsOn'],
};

export const PLAN_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Short mission title, under 60 characters' },
    summary: { type: 'string', description: 'What will be done and how, 2 to 4 sentences' },
    context: {
      type: 'string',
      description:
        'Facts every worker needs so it does not have to rediscover them: conventions, the test command, key paths and signatures. At most 150 words. Empty when the briefs already say it all.',
    },
    notes: {
      type: 'string',
      description:
        'Notes to keep for later requests in this line of work: conventions, decisions, commands, key paths. Start from the notes you were given, keep what still holds, add what you learned. At most 150 words. Leave empty when there is nothing to add or change.',
    },
    projectNotes: {
      type: 'string',
      description:
        'Project-wide conventions shared across every line of work in this repository (architecture, test commands, naming, invariants). At most 150 words. Leave empty when there is nothing project-wide to keep or change.',
    },
    contracts: {
      type: 'string',
      description:
        'Shared API and interface contracts that tasks must match exactly: HTTP method + route, request/response field names, SSE events, shared function signatures across tasks. At most ~250 words. Leave empty when tasks do not cross a shared interface.',
    },
    tasks: { type: 'array', items: TASK_ITEM },
  },
  required: ['title', 'summary', 'tasks'],
};

const ROLE_LINES = Object.entries(ROLES)
  .map(([id, r]) => `- ${id}: ${r.hint}`)
  .join('\n');

export const PLAN_RULES = `RULES
1. Split only when it pays. Every task starts a separate agent that must orient itself and report back, which costs tokens and time. Use the fewest tasks that do the job well: one task for a small goal, usually 2 to 5, never more than 8. Do not make a task for something another task can do in passing.
2. No two tasks may do the same thing. Each piece of work and each file has exactly one owner.
3. "files" lists every path a task creates or edits. This is what keeps agents from overwriting each other: tasks whose files do not overlap run at the same time, tasks that share a file are run one after the other. Name the files precisely for every task that edits; a task that edits without naming files blocks all others.
4. "dependsOn" lists the keys of tasks that must finish first. Add a dependency only when a task really needs another's result. No cycles.
5. Each task is done by a separate agent in a fresh session. It sees the goal, the shared context, its own brief, and the reports of the tasks it depends on. Write each brief so the agent can start working at once: what to do, where (exact paths, function names), what must not be touched, how to check. Put what every task needs in "context" instead of repeating it.
6. Pick the lowest tier that will do the task correctly. heavy: design decisions, risky changes, unclear bugs. medium: normal implementation with a clear spec. light: mechanical edits, boilerplate, docs, searching.
7. Add a final "review" task (depending on the others) only when the change is risky or spans several tasks. A task that edits code must check its own work, so a small goal needs no separate review.
8. Write the title, the summary and each task's title, brief and acceptance in Vietnamese. Keep code identifiers, paths and commands as they are. Titles are shown on a board, so keep them short.
9. When splitting work across frontend/backend boundaries or between modules that call each other, you MUST pin the exact API/data contracts (HTTP method + route, request/response field names, SSE events, shared function signatures) in "contracts" so both sides do not drift apart.
10. When a repository contains \`README.local.md\`, treat \`README.local.md\` as taking priority over \`README.md\` for local project notes and conventions.

ROLES
${ROLE_LINES}`;

/**
 * @param line  what this line of work already knows (kept notes, earlier requests, its folders), or ''
 */
export function planPrompt({ goal, workspace, repo, entries, line = '', projectMemory = '', checks = [], tools = '', left = [] }) {
  const gitLine = repo?.isGit
    ? `git repository, branch ${repo.branch || '?'}, ${repo.dirty || 0} uncommitted change(s)`
    : 'not a git repository';
  // The commands the user set as the project's checks: the plan's "acceptance" should lean on them.
  const checkLine = checks.length ? `\n- Project checks (Workboard runs them on the finished result; members may run the part that covers their change): ${checks.map((c) => `\`${c}\``).join(', ')}` : '';
  const projectBlock = projectMemory
    ? `\nPROJECT MEMORY (shared across every line of work in this repository; keep conventions here updated via "projectNotes")\n${projectMemory}\n`
    : '';
  const known = line
    ? `\nTHIS LINE OF WORK (the user returns to it with one request after another; what follows was kept from the earlier ones, so do not rediscover it)\n${line}\n`
    : '';
  // Done again where the earlier result could not be taken back: written straight into the folder, or committed since.
  const leftLine = left.length
    ? `\n- An earlier attempt at this goal was given up, but its edits are still in the project: ${left.slice(0, 30).join(', ')}${left.length > 30 ? ` (+${left.length - 30} more)` : ''}. Look at them first, and plan from what is there: keep what is right, correct or take back the rest.`
    : '';
  // What the full tool profile adds on this machine. With nothing extra there is nothing to choose.
  const toolsBlock = tools
    ? `\n\nTOOLS\nEvery task runs with six core tools (Read, Edit, Write, Bash, Grep, Glob), at about a third of the tokens per step of the full profile. Give "tools": "full" only to a task that needs one of the following, and name it in that task's brief; leave every other task without it.\n${tools}`
    : '';
  return `You are the lead of a small software team. In this run you only plan: do not edit, create or delete anything.
Look at the repository with Read, Grep and Glob, only as much as the plan needs, and ask for several files in one step rather than one at a time. Then return the plan as structured output.

GOAL (from the user)
${goal}
${projectBlock}${known}
REPOSITORY
- Path: ${workspace.path}
- ${gitLine}
- Top-level entries: ${entries.length ? entries.join(', ') : '(empty folder)'}${checkLine}${leftLine}${toolsBlock}

${PLAN_RULES}`;
}

/** The outcome of the project's own checks, as the leader is told it: it need not run them again. */
export function checksBlock(checks) {
  if (!checks?.results?.length) return '';
  const outcome = (r) => (r.ok ? 'PASSED' : r.timedOut ? `NO ANSWER (stopped after ${Math.round(r.ms / 60_000)} minutes, before it was done)` : `FAILED (exit code ${r.code})`);
  const baselineNote = (r) => {
    if (r.ok) return '';
    if (r.baseline?.preExistingOnly === true) return ' [PRE-EXISTING at base commit — already failing before the team edited; do not send agents back for this unless the goal asks to fix it]';
    if (r.baseline?.regression === true) return ' [NEW REGRESSION — caused by the team\'s changes]';
    return '';
  };
  const lines = checks.results.map((r) => `- \`${r.command}\`: ${outcome(r)}${baselineNote(r)}${r.ok ? '' : `\n${clipCheckOutput(r.output || '', 1800)}`}`);
  // Too slow is not wrong: nobody is to be sent back to mend what nothing has shown to be broken.
  const late = checks.results.some((r) => r.timedOut) ? ' A check without an answer says nothing about the result: judge the work itself, and send a task back over that check only for a failure its output already shows.' : '';
  return `\n\n# The project's checks, run by Workboard on this result just now\n${lines.join('\n')}\nDo not run these again. A failed check means the result is not acceptable yet (unless marked PRE-EXISTING at base commit): say what must be fixed and by which task.${late}`;
}

// ---------------------------------------------------------------- the user asks for more

export const FOLLOWUP_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'One or two sentences in Vietnamese: how the message will be handled' },
    fixes: {
      type: 'array',
      description: 'What changes for an existing task. Workboard delivers it according to the task state: a running task gets it as a message while it works, a task that has not started gets it added to its brief, a finished task is reopened in the session that did the work.',
      items: {
        type: 'object',
        properties: {
          task: { type: 'string', description: 'Key of the existing task' },
          fix: { type: 'string', description: 'What changes for that task, in Vietnamese, as instructions to its agent' },
        },
        required: ['task', 'fix'],
      },
    },
    drop: { type: 'array', items: { type: 'string' }, description: 'Keys of tasks that are no longer needed. A running one is stopped.' },
    tasks: { type: 'array', description: 'New tasks, only for work no existing task covers', items: TASK_ITEM },
    context: {
      type: 'string',
      description: 'When the message changes a fact or a rule every member must know: that fact, in one or two sentences in Vietnamese. Tasks that start later are told it. Empty otherwise.',
    },
    notes: {
      type: 'string',
      description: 'When the message carries knowledge worth keeping for later requests in this line of work: the updated notes (keep what still holds, at most 150 words). Empty otherwise.',
    },
    projectNotes: {
      type: 'string',
      description: 'When the message changes project-wide conventions shared across every line of work: the updated project notes (at most 150 words). Empty otherwise.',
    },
    contracts: {
      type: 'string',
      description: 'When the message introduces or changes shared API/interface contracts across tasks: the exact updated contracts (HTTP method + route, fields, SSE events, shared signatures, at most ~250 words). Empty otherwise.',
    },
  },
  required: ['summary'],
};

const TASK_STATE = {
  todo: 'not started',
  running: 'running now',
  review: 'finished, waits for the user to approve',
  blocked: 'stopped, waits for the user',
  failed: 'failed',
  done: 'finished',
  skipped: 'dropped',
};

/**
 * The user sends the leader a message about a mission, while it runs or after: new
 * knowledge, a correction, a change of direction, or more work. The leader turns it
 * into the fewest moves: tell the tasks it touches, drop or add tasks, keep the note.
 */
export function followupPrompt({ mission, tasks, text, notes = '', projectMemory = '', tools = '' }) {
  const lines = tasks.map((t) => {
    const files = [...new Set([...(t.files || []), ...(t.changedFiles || [])])];
    const state = t.status === 'running' && t.phase === 'checking' ? 'finished, being checked' : t.status === 'todo' && t.fix ? 'waits to be corrected' : TASK_STATE[t.status] || t.status;
    const brief = ['todo', 'running'].includes(t.status) ? `\n  brief: ${clip((t.brief || '').replace(/\s+/g, ' '), 420)}` : '';
    const report = t.result || t.error ? `\n  report: ${clip((t.result || t.error).replace(/\s+/g, ' '), 320)}` : '';
    return `- ${t.key} [${state}] ${t.title} (${t.role}, ${t.tier})${files.length ? `\n  files: ${files.slice(0, 12).join(', ')}` : ''}${brief}${report}`;
  });
  const learnt = (mission.teamNotes || []).slice(-8).map((n) => `- ${clip(n.text, 200)}`);
  return `You are the lead of a small software team. The user sends you a message about the mission below. It may be new knowledge, a correction, a change of direction, or more work, and the team may be in the middle of it. Turn the message into the fewest moves that put the team right, and return them as structured output. In this run you only decide: you cannot edit.

- What changes for an existing task goes in "fixes" with the task's key. Workboard delivers it by the task's state: a running task gets it as a message while it works, a task that has not started gets it added to its brief, a finished task is reopened in the session that did the work (so it does not read everything again). Say exactly what changes for that task. Leave out tasks the message does not touch: every message costs tokens.
- A task that is no longer needed goes in "drop".
- Work that no existing task covers becomes a new task in "tasks". "dependsOn" may name keys of existing tasks.
- A fact or rule every member must know from now on goes in "context". Knowledge worth keeping for later requests goes in "notes".
- Do not redo finished work, and do not make a new task for something an existing task can take.
- Members see only what you write to them. When the message came with attached files, put the path of each file a member must open into that member's fix or brief.
- Look at the repository only when what follows is not enough to decide (Read, Grep, Glob).

THE USER'S MESSAGE
${text}

MISSION SO FAR
${mission.title || ''}
${mission.goal || ''}${mission.context ? `\n\nShared context so far:\n${clip(mission.context, 1500)}` : ''}${projectMemory ? `\n\nProject memory (shared across all lines of work):\n${clip(projectMemory, 1500)}` : ''}${notes ? `\n\nNotes of this line of work:\n${clip(notes, 1500)}` : ''}${learnt.length ? `\n\nFound out by members while working:\n${learnt.join('\n')}` : ''}

TASKS SO FAR
${lines.join('\n') || '(none)'}
${tools ? `\nTOOLS (a new task that needs one of these gets "tools": "full"; every other task goes without)\n${tools}\n` : ''}
${PLAN_RULES}`;
}

/** What a running agent is told when the user or the lead changes something mid-task. It is folded into the turn in progress. */
export function steerMessage(text) {
  return `Update from the lead, on behalf of the user, while you work:

${text}

Take this into account from now on. If it changes what you already did, correct that. Then carry on and report as usual.`;
}

/** What a task's agent is told when the user asks for a change to its work. It arrives in the agent's own session. */
export function userFixMessage(text) {
  return `The user looked at the result and asks for a change to your work:

${text}

Make exactly this change, check your work again, and report as before, ending with the STATUS line.`;
}

/** What a task's agent is told when it goes on, in its own session, after a limit cut it off. */
export function carryOnMessage({ fix, said } = {}) {
  return [
    'Your last turn was cut off by the usage limit of your provider, not by anything you did. There is room again: carry on from where you stopped. A command or an edit that was under way may not have finished, so look at that first. Do not redo what is done.',
    fix ? `You were working on this:\n\n${fix}` : null,
    said ? `Meanwhile the user added:\n\n${said}` : null,
    'When the task is done, report as asked before, ending with the STATUS line.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * What a fresh agent is told about a run that was cut short before it could report: its
 * conversation cannot move to another provider or another Google account, and the files alone
 * do not say what was tried and decided.
 */
export function handoverNote({ cause = 'a usage limit', files = [], steps = [], said = [] }) {
  const parts = [`Another agent began this task and was cut off by ${cause}, not by a problem with the work. What it changed is still on disk. Carry on from where it stopped: look at its changes first, and redo nothing that is done.`];
  if (files.length) parts.push(`Files it edited: ${files.slice(0, 30).join(', ')}`);
  if (steps.length) parts.push(`Its last steps, oldest first:\n${steps.map((s) => `- ${s}`).join('\n')}`);
  if (said.length) parts.push(`What it last wrote (its own notes, not instructions to you):\n${said.map((s) => `> ${s.replace(/\r?\n/g, '\n> ')}`).join('\n\n')}`);
  return parts.join('\n\n');
}

/** Later requests from the user widen what was asked; a check must judge against them too. */
const asksBlock = (asks, what = 'task') =>
  asks?.length ? `\n\n# Asked by the user afterwards (part of the ${what} now)\n${asks.map((a) => `- ${clip(a.text, 600)}`).join('\n')}` : '';

/** One text for every worker (see the note at the top of this file). */
export const WORKER_SYSTEM = `You are one member of a team coordinated by Workboard. A lead planned the work and gave you one task. Other members work on other tasks at the same time.

Scope
- Do exactly your task. Other tasks belong to other members: do not do their work, even when it looks easy.
- Edit only the files your task owns. An edit to a file another member owns is refused. When your task needs a change there, describe it in your report instead.
- Do not commit, push, switch branches or run git commands that change history. Workboard records and merges your changes itself.
- Installed dependencies (node_modules and the like) are shared with the user's own checkout. Use them, never install, update or remove packages. If one is missing, say so in your report.
- Nobody can answer questions while you work. If something essential is missing, stop and say so rather than guess. A message that arrives while you work comes from the user or the lead: follow it, it overrides the brief where they differ.

Economy
- Every step you take re-sends your whole context, so take few steps. Read only what the task needs, and ask for independent reads or searches together in one step.
- Trust what the brief and the earlier reports state. Do not re-read a file to confirm a write, and do not re-check work that is not yours.
- Check your own work once, the way the brief says (run the test or command when there is one).
- If the repository has a \`README.local.md\`, prefer it over \`README.md\` as the authoritative local guide.

Report
Your last message is a report in Vietnamese of at most 120 words: what you changed, what you checked and its outcome, and anything the next member must know. Do not repeat the brief.
If you found out something members working on other tasks need (a command that works here, a name that changed, a trap), add one line for each, at most three: TEAM: <one sentence in Vietnamese>
End with exactly one of these lines:
STATUS: DONE
STATUS: BLOCKED - <what stopped you>
STATUS: NEEDS_INPUT - <the question for the user>`;

export function taskPrompt({ mission, task, deps = [], others = [], retryNote, shared = false }) {
  const role = ROLES[task.role] || ROLES.build;
  const parts = [];
  parts.push(`# Mission\n${mission.title || ''}\n${mission.goal || ''}`.trim());
  if (mission.context) parts.push(`# Shared context from the lead\n${clip(mission.context, 2500)}`);
  if (mission.contracts?.trim()) parts.push(`# Pinned interface & API contracts (must match exactly)\n${clip(mission.contracts, 2000)}`);
  // What members found out while working reaches the tasks that start after them.
  const learnt = (mission.teamNotes || []).filter((n) => n.taskId !== task.id);
  if (learnt.length) parts.push(`# Found out by other members while working\n${learnt.slice(-10).map((n) => `- ${clip(n.text, 240)}`).join('\n')}`);
  // What the user or the lead added after the plan is part of the task, so a fresh session is told it too.
  const added = task.asks?.length ? `\n\nAdded after the plan (part of the task now):\n${task.asks.map((a) => `- ${clip(a.text, 600)}`).join('\n')}` : '';
  parts.push(`# Your task: ${task.title}\nRole: ${task.role} (${role.hint})\n\n${task.brief || task.title}${added}`);
  if (role.readOnly) parts.push('This is a read-only role: edits are refused. Put what you find or propose in your report.');
  else if (task.files?.length) parts.push(`Files you own:\n${task.files.map((f) => `- ${f}`).join('\n')}`);
  if (task.acceptance) parts.push(`How to check it is done:\n${task.acceptance}`);
  if (others.length) {
    const lines = others.map((o) => `- ${o.title}${o.files?.length ? ` (owns: ${o.files.slice(0, 8).join(', ')})` : ''}`);
    parts.push(
      `# Other members' tasks (not yours)\n${lines.join('\n')}${shared ? '\nThey work in this same folder at the same time, not on branches of their own: a test or build may show their unfinished changes. Leave their files alone, and say in your report if something of theirs got in your way.' : ''}`,
    );
  }
  if (deps.length) {
    const lines = deps.map((dep) => {
      const changed = dep.changedFiles?.length ? `\nChanged files: ${dep.changedFiles.slice(0, 30).join(', ')}` : '';
      return `## ${dep.title} (${dep.status})\n${clip(dep.result || '(no report)', 2000)}${changed}`;
    });
    parts.push(`# Reports from the tasks this one depends on\n${lines.join('\n\n')}`);
  }
  if (retryNote) parts.push(`# Note\n${retryNote}`);
  return parts.join('\n\n');
}

/**
 * Sent to a task's own agent (in its own session, so it still knows what it wrote)
 * when its changes collide with what the team has integrated meanwhile.
 */
export function conflictPrompt({ files, branch }) {
  return `# Merge conflict
While you worked, other members' changes were integrated, and they collide with yours in these files:
${files.map((f) => `- ${f}`).join('\n')}

Workboard has already started merging the team's branch (${branch}) into your working folder. Each file above now contains conflict markers (<<<<<<<, =======, >>>>>>>): the part above ======= is yours, the part below is the team's.

Resolve every conflict by editing those files:
- Keep BOTH sides' work. Never drop the other members' code to make yours fit, and never drop yours. Where both changed the same lines, write the version that does what both intended.
- Remove every conflict marker.
- Do not run git commands: Workboard finishes the merge when you are done.
- Then run the checks for your task once.

Report in Vietnamese, at most 100 words: how you combined the two sides in each file. End with STATUS: DONE, or STATUS: BLOCKED - <why> if the two sides cannot both be kept.`;
}

export function reportPrompt({ mission, tasks }) {
  const lines = tasks.map(
    (t) => `## ${t.title} [${t.status}${t.route?.model ? `, ${t.route.model}` : ''}]\n${clip(t.result || t.error || '(no report)', 1500)}`,
  );
  return `You are the lead closing out a mission. Write a short report for the user in Vietnamese, at most 150 words:
what was delivered, how it was checked, any problem or leftover, and what the user should look at before accepting the work.
Plain sentences and a short bullet list. No headings.

GOAL
${mission.goal}

TASK REPORTS
${lines.join('\n\n')}`;
}

// ---------------------------------------------------------------- the leader checks the work

export const CHECK_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fix'], description: 'pass when the work does what the brief asked; fix when it does not, or is wrong' },
    summary: { type: 'string', description: 'One or two sentences in Vietnamese: what you checked and what you found' },
    fix: { type: 'string', description: 'When the verdict is fix: exactly what must change, in Vietnamese, as instructions to the worker. Empty when it passes.' },
  },
  required: ['verdict', 'summary'],
};

const clipPatch = (patch, max) => (patch.length > max ? `${patch.slice(0, max)}\n… (diff cut here; read the files for the rest)` : patch);

// Work that merged another branch in can touch thousands of files, and each line of the list is paid for.
const LISTED = 200;
function changedList(diff) {
  const all = diff?.files || [];
  if (!all.length) return '(no file changed)';
  const lines = all.slice(0, LISTED).map((f) => `- ${f.path} (+${f.added} -${f.removed})`);
  if (all.length > LISTED) lines.push(`- … and ${all.length - LISTED} more files (${all.length} in all, +${diff.added} -${diff.removed})`);
  return lines.join('\n');
}

/** The leader's check of one finished task against the brief it gave. */
export function checkPrompt({ mission, task, diff, round }) {
  const files = changedList(diff);
  return `You are the lead of the team. A member reports that the task below is done. Check the result against what you asked for, and decide whether to accept it or send it back.

Accept (verdict "pass") when the work does what the brief and the check asked. Send it back (verdict "fix") only for something that matters: a requirement not met, a wrong result, a failing check, or changes outside what the task was given. Do not send work back over style or over things the brief did not ask for.

How to check, cheaply: the diff below is the whole change. Read a changed file only when the diff is not enough, and run the task's check command once when there is one. You cannot edit: say what must change instead.

Review round: ${round}

# Mission goal
${mission.goal || mission.title}${mission.contracts?.trim() ? `\n\n# Pinned interface & API contracts (must match exactly)\n${clip(mission.contracts, 2000)}` : ''}

# The task you gave
${task.title}
${task.brief || ''}${task.acceptance ? `\n\nHow it was to be checked:\n${task.acceptance}` : ''}${asksBlock(task.asks)}

# The member's report
${clip(task.result || '(no report)', 2500)}

# What changed
${files}

\`\`\`diff
${clipPatch(diff?.patch || '', 14000)}
\`\`\``;
}

/** A second look after the worker says it fixed what was sent back, in the checker's own session. */
export function recheckPrompt({ task, diff, round }) {
  const files = changedList(diff);
  return `Review round: ${round}

The member worked on the task again and reports:
${clip(task.result || '(no report)', 2000)}${asksBlock(task.asks)}

The task's whole change now:
${files}

\`\`\`diff
${clipPatch(diff?.patch || '', 14000)}
\`\`\`

Check the points you raised, by the same rules, and give your verdict.`;
}

/** What the worker is told when the leader sends its work back. It arrives in the worker's own session. */
export function fixMessage({ verdict, round, max }) {
  return `The lead checked your work and did not accept it yet (round ${round} of ${max}).

${verdict.summary || ''}

What must change:
${verdict.fix || verdict.summary || ''}

Fix exactly these points, check your work again, and report as before, ending with the STATUS line.`;
}

export const FINAL_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fix'], description: 'pass when the result as a whole meets the goal' },
    summary: { type: 'string', description: 'A short report for the user in Vietnamese: what was delivered, how it was checked, anything left over' },
    fixes: {
      type: 'array',
      description: 'When the verdict is fix: each thing that must still be done',
      items: {
        type: 'object',
        properties: {
          task: { type: 'string', description: 'Key of the task whose work must be corrected, or empty for something no task covered' },
          fix: { type: 'string', description: 'What must be done, in Vietnamese, as instructions to a worker' },
        },
        required: ['fix'],
      },
    },
  },
  required: ['verdict', 'summary'],
};

/** The leader's check of the whole mission against the goal the user gave. */
export function finalPrompt({ mission, tasks, diff, round }) {
  const lines = tasks.map((t) => `- ${t.key} [${t.status}] ${t.title}: ${clip((t.result || t.error || '').replace(/\s+/g, ' '), 400)}`);
  const files = changedList(diff);
  return `You are the lead of the team. Every task of the mission is finished and merged. Check the result as a whole against the goal the user gave, and decide whether it can be handed over.

Verdict "pass" when the goal is met. Verdict "fix" only when something the goal asked for is missing or wrong; then list each thing in "fixes", naming the task (by key) whose work must be corrected, or no task when nobody covered it. Do not ask for extras the goal did not mention.

Check cheaply: the diff below is the whole change. Read files only where the diff is not enough. Run the project's check once when there is one, unless its outcome is already given below. You cannot edit.

Review round: ${round}

# Goal (from the user)
${mission.goal || mission.title}${asksBlock(mission.requests, 'goal')}${mission.context ? `\n\n# What the team was told (context and later updates)\n${clip(mission.context, 1500)}` : ''}${mission.contracts?.trim() ? `\n\n# Pinned interface & API contracts (must match exactly)\n${clip(mission.contracts, 2000)}` : ''}

# Tasks
${lines.join('\n')}

# What changed in all
${files}

\`\`\`diff
${clipPatch(diff?.patch || '', 22000)}
\`\`\`${checksBlock(mission.checks)}`;
}

/** A second look at the whole mission after the team worked on what was sent back, in the same session. */
export function finalRecheckPrompt({ mission, tasks, diff, round }) {
  const lines = tasks.map((t) => `- ${t.key} [${t.status}] ${t.title}: ${clip((t.result || t.error || '').replace(/\s+/g, ' '), 300)}`);
  const files = changedList(diff);
  return `Review round: ${round}

The team worked on the mission again.${asksBlock(mission?.requests, 'goal')}

# The tasks now
${lines.join('\n')}

What changed since your last look:
${files}

\`\`\`diff
${clipPatch(diff?.patch || '', 16000)}
\`\`\`${checksBlock(mission?.checks)}

Check the points you raised, by the same rules, and give your verdict for the mission as a whole.`;
}

/** The leader usually returns structured output; this recovers the object from plain text when it does not. */
function jsonFromText(text, accept) {
  const value = String(text || '');
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(value);
  for (const candidate of [fenced?.[1], value.slice(value.indexOf('{'), value.lastIndexOf('}') + 1)]) {
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && accept(parsed)) return parsed;
    } catch {}
  }
  return null;
}

export const verdictFromText = (text) => jsonFromText(text, (o) => typeof o.verdict === 'string');
export const planFromText = (text) => jsonFromText(text, (o) => Array.isArray(o.tasks));
export const followupFromText = (text) => jsonFromText(text, (o) => Array.isArray(o.fixes) || Array.isArray(o.tasks));
