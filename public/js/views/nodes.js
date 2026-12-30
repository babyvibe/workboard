// What stands in a workflow. A task comes in three sizes: a card on its mission's page, a strip among the
// missions of a project, a small square in a mission that is finished. Then the two ends of a mission, the
// checks before it is handed over, and the levels above: a line of work and the project.
import { cls, html, raw } from '../dom.js';
import { PROVIDER, TASK_STATUS, TIER, commandOf, fmtAgo, fmtWhen, modelLabel, plainText, short, splitAssign } from '../format.js';
import { t } from '../i18n.js';
import { glyph, icon } from '../icons.js';
import { OPEN_MISSION, isClosed, isLive, leaderAsks, liveRuns, missionHash, missionsOf, missionsOfThread, outcome, runsOfMission, state, tasksOf, threadActivity, threadHash, threadsOf, ui, waitsFor } from '../store.js';
import { crowded, laneOf, needOf } from '../lanes.js';
import { actButton, missionActs } from './acts.js';
import { WAITS } from './asks.js';
import { IN_LINE, badge, button, currentRun, elapsed, mark, missionLine, missionMark, missionState, since, taskLine } from './parts.js';

// ---------------------------------------------------------------- how a task looks

const ROLE_SIGN = { build: 'code', test: 'flask', docs: 'doc', review: 'eye', scout: 'search', design: 'ruler' };
const PIN = /^(claude|google|chatgpt|deepseek):(.+)$/;

/** Who does a task: { provider, model, effort } of the run it had, of its route, or of the model it is pinned to. */
export function doer(task) {
  const run = task.lastRunId ? state.runs.get(task.lastRunId) : null;
  if (run && task.status !== 'todo') return run;
  const { base, effort } = splitAssign(task.assign);
  const pin = PIN.exec(base);
  if (pin) return { provider: pin[1], model: pin[2], effort };
  return task.status === 'todo' ? null : task.route || null;
}

/** What a task waits for the user to say, while its agent waits: the request, or null. */
export const pendingOf = (task) => {
  const run = currentRun(task);
  return isLive(run) ? run.pendingPermission || null : null;
};

/**
 * The state its colour says: run, wait (for the user), bad, ok, held (for a limit or a turn), todo or skip;
 * and the sign on its corner.
 */
export function lookOf(task) {
  switch (task.status) {
    case 'running':
      return pendingOf(task) ? { kind: 'wait', sign: 'shield' } : { kind: 'run', sign: 'spinner' };
    case 'blocked':
      return { kind: 'wait', sign: task.needs?.type === 'question' ? 'question' : task.needs?.type === 'conflict' ? 'merge' : 'bang' };
    case 'review':
      return { kind: 'wait', sign: 'flag' };
    case 'failed':
      return { kind: 'bad', sign: 'x' };
    case 'done':
      return { kind: 'ok', sign: 'check' };
    case 'skipped':
      return { kind: 'skip', sign: 'minus' };
    default:
      return task.waitOn || IN_LINE.test(task.wait || '') ? { kind: 'held', sign: 'clock' } : { kind: 'todo', sign: '' };
  }
}

/** The colour a task wears: its provider's. */
export const wears = (provider) => (provider ? raw(` style="--c:var(--${provider});--glow:var(--${provider}-glow)"`) : '');

/** The small sign on the corner of a face. */
export const corner = (kind, sign) => (sign ? html`<i class="corner c-${kind}">${icon(sign)}</i>` : '');

/** The face of whoever does it: the provider's sign, and on its corner where the task stands. */
export function face(task, { big = false } = {}) {
  const { kind, sign } = lookOf(task);
  const who = doer(task);
  return html`<span class="${cls('face', { big })}">${who ? glyph(who.provider) : icon(ROLE_SIGN[task.role] || 'agent')}${corner(kind, sign)}</span>`;
}

/** How hard it is, as one to three bars. */
const bars = (tier) => html`<span class="bars b-${tier}" title="${t('Difficulty', 'Độ khó')}: ${TIER[tier]}"><i></i><i></i><i></i></span>`;

const whoWords = (who) => `${modelLabel(state.settings, who.provider, who.model)}${who.effort ? ` · ${who.effort[0].toUpperCase()}${who.effort.slice(1)}` : ''}`;
const told = (task, line) => `${task.title}\n${TASK_STATUS[task.status]?.label}${line ? `: ${line}` : ''}`;

/** How far the agent says it is with its own list: a share between 0 and 1, or null when it keeps none. */
function part(task) {
  const list = task.status === 'running' && task.phase !== 'checking' ? currentRun(task)?.todos || [] : [];
  return list.length ? list.filter((t) => t.status === 'done').length / list.length : null;
}

// ---------------------------------------------------------------- what can be done with it right there

/**
 * Yes and no to what an agent asks to be allowed. A picture too small to read the command in shows the way
 * to it in their place: nobody should have to allow what they cannot see.
 */
function answers(run, data = {}) {
  const { requestId, label } = run.pendingPermission;
  const say = (words, allow, kind) => button(words, 'permission', { kind: `small ${kind}`, data: { run: run.id, request: requestId, allow, ...data }, title: `${words}: ${commandOf(label)}`, busyKey: `perm:${requestId}` });
  const [action, to] = run.taskId ? ['open-task', { task: run.taskId, tab: 'log' }] : ['open-plan', { run: run.id }];
  return [say(t('Allow', 'Cho phép'), 1, 'secondary'), say(t('Deny', 'Từ chối'), 0, 'ghost'), button(t('View command', 'Xem lệnh'), action, { kind: 'small secondary see-ask', data: to, title: label })];
}

/** The one or two things a task that waits for the user is waiting for. Empty when there is nothing to say. */
function nodeActs(task, mission) {
  if (isClosed(mission) || mission.redoing) return [];
  const busyKey = `task:${task.id}`;
  const data = { task: task.id };
  const say = (label, action, kind = 'secondary', more = {}) => button(label, action, { kind: `small ${kind}`, data: { ...data, ...more }, busyKey: action.startsWith('open') ? '' : busyKey });
  if (pendingOf(task)) return answers(currentRun(task));
  if (task.status === 'review') return [say(t('View diff', 'Xem thay đổi'), 'open-task', 'secondary', { tab: 'diff' }), say(t('Approve', 'Duyệt'), 'approve-task', 'ghost')];
  if (task.status === 'failed') return [say(t('Retry', 'Chạy lại'), 'retry-task'), say(t('Skip', 'Bỏ qua'), 'skip-task', 'ghost')];
  if (task.status !== 'blocked') return [];
  const type = task.needs?.type;
  if (type === 'question') return [say(t('Reply', 'Trả lời'), 'open-task', 'secondary', { say: 1 })];
  if (type === 'conflict') return [say(t('Ask agent to resolve', 'Nhờ agent gỡ'), 'resolve-task'), say(t('Skip', 'Bỏ qua'), 'skip-task', 'ghost')];
  if (type === 'rejected') return [say(t('Approve anyway', 'Vẫn duyệt'), 'approve-task'), say(t('Retry', 'Chạy lại'), 'retry-task', 'ghost')];
  if (type === 'record') return [say(t('Record again', 'Ghi nhận lại'), 'approve-task')];
  return [say(t('View', 'Xem'), 'open-task'), say(t('Retry', 'Chạy lại'), 'retry-task', 'ghost')];
}

// ---------------------------------------------------------------- a task: strip, square, card

const ACTS = 40;
export const DOT = { w: 28, h: 28 };
export const STRIP = { w: 232, h: 60 };
export const stripSize = (task, mission) => ({ w: STRIP.w, h: STRIP.h + (nodeActs(task, mission).length ? ACTS : 0) });
export const cardSize = (task, mission) => ({ w: 264, h: 114 + (['wait', 'bad'].includes(lookOf(task).kind) ? 16 : 0) + (nodeActs(task, mission).length ? ACTS : 0) });

/** What it says about itself, without repeating what its buttons already ask. */
function lineOf(task, mission) {
  const line = taskLine(task, mission);
  const request = pendingOf(task);
  return request ? { ...line, text: request.label } : line;
}

/** Words on one line that leave out whole parts at the end where there is no room, instead of half a word. */
function fit(text) {
  const [first, ...rest] = String(text ?? '').split(/(, | · |\. )/);
  return html`<span class="fit"><span>${first}</span>${rest.flatMap((by, i) => (i % 2 || !rest[i + 1] ? [] : [html`<span data-by="${by}">${rest[i + 1]}</span>`]))}</span>`;
}

/** The light that goes round what is running (canvas.css). */
const ring = (task) => (lookOf(task).kind === 'run' ? raw('<i class="ring"></i>') : '');
const nodeClass = (task, base) => cls(base, `s-${lookOf(task).kind}`, { on: ui.taskId === task.id });
/** Whether this run of the leader is the one in the panel. */
const isOpen = (id) => Boolean(id) && !ui.taskId && ui.planRunId === id;

/** The three dots of a node in a picture: its menu hangs over the picture, so it keeps its size at any zoom. */
const dots = (id, what, klass) => html`<button type="button" class="${klass}" data-action="toggle-menu" data-menu="node:${id}" title="${t(`Actions for this ${what}`, `Thao tác với ${what} này`)}" aria-label="${t(`Actions for this ${what}`, `Thao tác với ${what} này`)}" aria-haspopup="true">${icon('more')}</button>`;
/** Where an arrow to another task begins. */
const port = (task) => html`<button type="button" class="port" data-action="add-after" data-task="${task.id}" title="${t('Click to add a follow-up task. Drag to a pending task to make it wait for this one.', 'Bấm để thêm việc nối sau. Kéo sang một việc chưa chạy để việc đó chờ việc này.')}" aria-label="${t('Add follow-up task', 'Thêm việc nối sau')}">${icon('plus')}</button>`;

/** @param o.home  on its mission's own page, where it has all that a card has: its menu, and with `link` its port */
export function taskStrip(task, mission, { home = false, link = false } = {}) {
  const { text, side } = lineOf(task, mission);
  const acts = nodeActs(task, mission);
  const who = doer(task);
  return html`<div class="${cls(nodeClass(task, 'tn'), { asks: pendingOf(task) })}"${wears(who?.provider)}>
    <button type="button" class="tn-open" data-action="open-task" data-task="${task.id}" title="${told(task, text)}">
      ${face(task)}<span class="tn-text"><span class="tn-title">${task.title}</span><span class="tn-sub">${fit(text)}${side && !pendingOf(task) ? html`<span>${side}</span>` : ''}</span></span>
    </button>
    ${acts.length ? html`<div class="tn-acts">${acts}</div>` : ''}${home ? dots(task.id, t('task', 'việc'), 'tc-more') : ''}${link ? port(task) : ''}${ring(task)}
  </div>`;
}

export function taskDot(task, mission) {
  const { text } = lineOf(task, mission);
  const who = doer(task);
  return html`<button type="button" class="${nodeClass(task, 'td')}"${wears(who?.provider)} data-action="open-task" data-task="${task.id}" title="${told(task, text)}" aria-label="${told(task, text)}">${who ? glyph(who.provider) : icon(ROLE_SIGN[task.role] || 'agent')}</button>`;
}

/**
 * @param o.link  whether other tasks can be made to wait for this one from here
 * @param o.more  its three dots, where it stands in the page and not in a picture
 */
export function taskCard(task, mission, { link = false, more = '' } = {}) {
  const { text, side } = lineOf(task, mission);
  const { kind } = lookOf(task);
  const acts = nodeActs(task, mission);
  const who = doer(task);
  const share = part(task);
  const runs = (task.runIds || []).length;
  return html`<div class="${nodeClass(task, 'tc')}"${wears(who?.provider)}>
    <button type="button" class="tc-open" data-action="open-task" data-task="${task.id}" title="${told(task, text)}">
      <span class="tc-head">${face(task, { big: true })}<span class="tc-title">${task.title}</span></span>
      <span class="${cls('tc-line', { tall: kind === 'wait' || kind === 'bad' })}">${pendingOf(task) ? html`<code>${text}</code>` : text}</span>
      <i class="${cls('tc-bar', { any: kind === 'run' && share === null })}">${share === null ? '' : raw(`<b style="width:${Math.round(share * 100)}%"></b>`)}</i>
      <span class="tc-foot">${fit(who ? whoWords(who) : t('Auto', 'Tự động'))}${task.asks?.length ? html`<span title="${t(`You sent ${task.asks.length} follow-up message${task.asks.length === 1 ? '' : 's'}`, `Bạn đã nhắn thêm ${task.asks.length} lần`)}">${icon('comment', 's')}</span>` : ''}${runs > 1 ? html`<span title="${t(`Ran ${runs} times`, `Đã chạy ${runs} lượt`)}">${icon('retry', 's')}${runs}</span>` : ''}<span title="${state.roles[task.role]?.label || ''}">${icon(ROLE_SIGN[task.role] || 'agent', 's')}</span>${bars(task.tier)}${side ? html`<span class="tc-side">${side}</span>` : ''}</span>
    </button>
    ${acts.length ? html`<div class="tc-acts">${acts}</div>` : ''}
    ${more || dots(task.id, t('task', 'việc'), 'tc-more')}
    ${link ? port(task) : ''}${ring(task)}
  </div>`;
}

/** A place where a task will be, while the leader is still writing the plan. */
export const ghost = (size) => html`<div class="soon g-${size}" aria-hidden="true"><i></i><span><b></b><b></b></span></div>`;

// ---------------------------------------------------------------- the leader

const until = (on) => t(`Waiting for ${waitsFor(on)}${on.until ? ` until ${fmtWhen(on.until)}` : ''}`, `Chờ ${waitsFor(on)}${on.until ? ` tới ${fmtWhen(on.until)}` : ''}`);

/** What the leader is at, or has done, for a mission: { kind, sign, text, side, run }; `late`: its plan is still to come. */
export function leadOf(mission) {
  const tasks = tasksOf(mission.id);
  const plan = state.runs.get(mission.planRunId) || runsOfMission(mission.id).find((r) => r.kind === 'plan') || null;
  const planned = t(`${tasks.length} task${tasks.length === 1 ? '' : 's'}`, `${tasks.length} việc`);
  if (mission.redoing) return { kind: 'run', sign: 'spinner', text: t('Cleaning up to redo', 'Đang dọn để làm lại'), side: '', run: plan };
  if (mission.status === 'planning') return { kind: 'run', sign: 'spinner', text: plan?.activity || t('Reading project and planning tasks', 'Đang đọc dự án và chia việc'), side: elapsed(plan), run: plan };
  if (mission.planWait) return { kind: 'held', sign: 'clock', text: until(mission.planWait), side: '', run: plan, provider: mission.planWait.provider, late: true };
  if (mission.status === 'draft') return { kind: 'bad', sign: 'bang', text: mission.note || t('No plan yet', 'Chưa có kế hoạch'), side: '', run: plan, late: true };
  if (mission.mode === 'manual' && mission.origin === 'claude') return { kind: 'ok', sign: 'check', text: t(`Claude Code session split ${planned}`, `Phiên Claude Code chia ${planned}`), side: '', run: null, provider: 'claude' };
  if (plan) return { kind: 'ok', sign: 'check', text: t(`Split into ${planned}`, `Chia ${planned}`), side: elapsed(plan), run: plan };
  return { kind: 'ok', sign: 'check', text: tasks.length > 1 ? t(`You split ${planned}`, `Bạn chia ${planned}`) : t('Assigned directly, no planning', 'Giao thẳng, không lập kế hoạch'), side: '', run: null };
}

const leadFace = (lead, extra = '') => html`<span class="face ${extra}">${lead.run || lead.provider ? glyph(lead.run?.provider || lead.provider) : icon(lead.late ? 'layers' : 'user')}${corner(lead.kind, lead.sign)}</span>`;

/** What was asked for, and beside it who made tasks of it. */
export const START = { w: 480, h: 88 };
export function startCard(mission) {
  const lead = leadOf(mission);
  const who = lead.run ? whoWords(lead.run) : lead.provider ? PROVIDER[lead.provider] : lead.late ? t('Leader', 'Trưởng nhóm') : t('You', 'Bạn');
  const files = (mission.attachments || []).length;
  return html`<div class="${cls(`te te-start s-${lead.kind}`, { on: isOpen(lead.run?.id) })}"${wears(lead.run?.provider || lead.provider)}>
    <button type="button" class="te-open" data-action="open-plan" data-run="${lead.run?.id || ''}" title="${plainText(mission.goal)}">
      <span class="te-said"><span class="te-head">${icon('comment')}<b>${t('Request', 'Yêu cầu')}</b><span class="muted">${mission.origin === 'claude' ? t('from Claude Code', 'từ Claude Code') : fmtAgo(mission.createdAt)}</span></span><span class="te-text">${plainText(mission.goal)}</span></span>
      <span class="te-foot">${leadFace(lead)}<span class="te-who"><b>${fit(who)}</b><span class="clip" title="${lead.text}">${lead.text}</span></span>${lead.side ? html`<span class="te-side">${lead.side}</span>` : files ? html`<span class="te-side" title="${t(`${files} attachment${files === 1 ? '' : 's'}`, `${files} tệp đính kèm`)}">${icon('clip', 's')}${files}</span>` : ''}</span>
    </button>
  </div>`;
}

/** What the user asked for later, before the tasks it became. */
export const ASK = { w: 220, h: 84 };
const ASK_STATE = {
  pending: ['held', 'Waiting for leader', 'Chờ trưởng nhóm xem'],
  triage: ['run', 'Leader reviewing', 'Trưởng nhóm đang xem'],
  applied: ['ok', '', ''],
  failed: ['bad', 'Could not handle', 'Chưa xử lý được'],
};
export function askCard(request) {
  const [kind, en, vi] = ASK_STATE[request.status] || ['ok', '', ''];
  const words = t(en, vi);
  return html`<div class="${cls(`te te-ask s-${kind}`, { on: isOpen(request.runId) })}"><button type="button" class="te-open" data-action="open-plan" data-run="${request.runId || ''}" title="${plainText(request.text)}">
    <span class="te-head">${kind === 'run' ? icon('spinner') : icon('comment')}<b>${request.from === 'claude' ? t('Claude Code reply', 'Claude Code phản hồi') : t('Follow-up request', 'Bạn yêu cầu thêm')}</b></span>
    <span class="te-text">${plainText(request.text)}</span>
    ${words ? html`<span class="te-note">${words}</span>` : ''}
  </button></div>`;
}

// ---------------------------------------------------------------- before it is handed over

/** A stage as { kind, sign, title, text, action, data }: what it is, how it went, and what a click on it opens. */
const leaderLook = (kind, sign, text, run, side = '') => ({ side, kind, sign, title: t('Leader review', 'Trưởng nhóm soát'), text, action: run ? 'open-plan' : 'open-report', data: { run: run?.id || '', part: 'verdict' }, run });

/** The leader's look at the whole, when this mission has one. */
function checkStage(mission) {
  const v = mission.verdict;
  const live = runsOfMission(mission.id).find((r) => r.kind === 'final' && isLive(r));
  const wanted = ['mission', 'both'].includes(mission.review);
  if (!wanted && !v && !live && mission.status !== 'checking') return null;
  const run = live || state.runs.get(mission.finalRunId) || null;
  const asks = leaderAsks(mission);
  if (asks) return { ...leaderLook('wait', 'shield', asks.pendingPermission.label, asks), asks };
  if (live || mission.status === 'checking') return leaderLook('run', 'spinner', t('Reviewing', 'Đang soát'), run, run?.startedAt && live ? html`, ${since(run.startedAt)}` : '');
  if (mission.finalWait) return leaderLook('held', 'clock', until(mission.finalWait), run);
  if (v && ['review', 'done', 'verifying', 'wrapping'].includes(mission.status)) {
    const [kind, sign, text] = { pass: ['ok', 'check', t('Passed', 'Đạt')], fix: ['wait', 'bang', t('Needs changes', 'Chưa đạt')] }[v.verdict] || ['skip', 'minus', t('Unchecked', 'Chưa soát')];
    return leaderLook(kind, sign, text, run);
  }
  return leaderLook('todo', 'shield', v?.verdict === 'fix' ? t(`Returned (round ${v.round || 1})`, `Đã trả lại lần ${v.round || 1}`) : t('When all tasks finish', 'Khi mọi việc xong'), run);
}

/** The project's own check commands, when it has some. */
function verifyStage(mission) {
  const commands = state.workspaces.get(mission.workspaceId)?.settings?.checks || [];
  const c = mission.checks;
  if (!commands.length && !c) return null;
  const first = commands[0] || c?.results?.[0]?.command || t('Check command', 'Lệnh kiểm tra');
  const title = commands.length > 1 ? t(`${commands.length} check commands`, `${commands.length} lệnh kiểm tra`) : short(first, 28);
  const say = (kind, sign, text) => ({ kind, sign, title, text, action: 'open-report', data: { part: 'checks' }, run: null });
  if (mission.status === 'verifying' || c?.running) return say('run', 'spinner', t('Running', 'Đang chạy'));
  if (c && ['review', 'done', 'wrapping', 'checking'].includes(mission.status)) return c.ok ? say('ok', 'check', t('Passed', 'Qua')) : say('bad', 'x', t('Failed', 'Báo lỗi'));
  return say('todo', 'terminal', t('When all tasks finish', 'Khi mọi việc xong'));
}

/** The stages a mission goes through before it is handed over, in one row: the project's own commands, then the leader. */
export const gateOf = (mission) => [verifyStage(mission), checkStage(mission)].filter(Boolean);
export const gateSize = (stages) => ({ w: stages.length > 1 ? 480 : 240, h: 56 + (stages.some((s) => s.asks) ? ACTS : 0) });
const gateActs = (run) => (run ? html`<div class="gate-acts">${answers(run, { mission: run.missionId })}</div>` : '');
export const gateRow = (stages) => html`<div class="gate">${stages.map((s) => html`<button type="button" class="${cls(`gate-one s-${s.kind}`, { on: isOpen(s.run?.id) })}" data-action="${s.action}"${raw(Object.entries(s.data).map(([k, v]) => ` data-${k}="${v}"`).join(''))} title="${s.title}: ${s.text}"><span class="gate-sign">${icon(s.sign)}</span><span class="gate-words"><b>${s.title}</b><small>${s.text}${s.side}</small></span></button>`)}${gateActs(stages.find((s) => s.asks)?.asks)}</div>`;

/** Where the result goes, or already is. */
function resultLine(mission, tasks) {
  const wt = mission.worktree;
  const waits = tasks.length ? t('Arrives here when all tasks finish. ', 'Tới đây khi mọi việc xong. ') : '';
  if (['review', 'done', 'discarded'].includes(mission.status)) return missionLine(mission).text;
  if (mission.status === 'wrapping') return t('Leader is writing summary', 'Trưởng nhóm đang viết tổng kết');
  const project = state.workspaces.get(mission.workspaceId);
  if (wt?.direct) return t(`${waits}Changes go straight into the project folder.`, `${waits}Kết quả vào thẳng thư mục dự án.`);
  if (wt?.line) return t(`${waits}Result waits for you to accept into the thread.`, `${waits}Kết quả chờ bạn nhận vào luồng.`);
  if (wt) return t(`${waits}Result waits for you to merge into ${wt.baseBranch}.`, `${waits}Kết quả chờ bạn gộp vào ${wt.baseBranch}.`);
  return project?.settings?.isolation === 'worktree' ? t(`${waits}Runs in an isolated folder.`, `${waits}Làm trong thư mục riêng.`) : t(`${waits}Team edits directly in the project folder.`, `${waits}Đội sửa thẳng trong thư mục dự án.`);
}

export const endState = (mission) => {
  if (['review'].includes(mission.status)) return { kind: 'wait', sign: 'flag' };
  if (mission.status === 'done') return { kind: 'ok', sign: 'check' };
  if (mission.status === 'discarded') return { kind: 'skip', sign: 'x' };
  if (mission.status === 'wrapping') return { kind: 'run', sign: 'spinner' };
  return { kind: 'todo', sign: 'flag' };
};
const reached = (mission) => ['review', 'done'].includes(mission.status);
export const END = { w: 480, h: 84 };

export function endCard(mission) {
  const tasks = tasksOf(mission.id);
  const { kind, sign } = endState(mission);
  const { label, tone } = missionState(mission);
  const text = resultLine(mission, tasks);
  const { first } = reached(mission) ? missionActs(mission) : {};
  return html`<div class="te te-end s-${kind}">
    <button type="button" class="te-open" data-action="open-finish" data-mission="${mission.id}" title="${text}">
      <span class="te-head">${mark(kind === 'wait' ? 'warn' : kind === 'ok' ? 'ok' : kind === 'run' ? 'run' : 'idle', sign)}<b>${t('Result', 'Kết quả')}</b>${reached(mission) ? badge(label, tone) : ''}</span>
      <span class="te-text">${text}</span>
    </button>
    ${reached(mission) ? html`<div class="te-acts">${first ? actButton(mission, first, 'small secondary') : ''}${button(t('View diff', 'Xem thay đổi'), 'open-mission-diff', { kind: 'small ghost', data: { mission: mission.id } })}</div>` : ''}
  </div>`;
}

// ---------------------------------------------------------------- a mission among very many

/** A mission as one card in its lane, and as a low one when it is finished. */
export const CARD = { w: 264, h: 84, tasks: 36 };
export const LOW = { h: 52 };
const TASKS = 7;
const working = (mission) => tasksOf(mission.id).filter((t) => t.status !== 'skipped');
export const cardHigh = (mission, lane) => (lane === 'ok' ? LOW.h : CARD.h + (working(mission).length > 1 ? CARD.tasks : 0));

const wordsOf = (text) => String(text).toLowerCase().split(/[\s:,.()«»"]+/).filter(Boolean);
/** Whether one name has all the words of the other: then saying both says nothing more. */
export const covers = (name, other) => {
  const all = new Set(wordsOf(name));
  return wordsOf(other).every((w) => all.has(w));
};

/** The task that says the most about where its mission stands. */
function speaker(tasks, lane, need) {
  if (need?.task) return need.task;
  const first = tasks.find((t) => (lane === 'run' ? t.status === 'running' : lane === 'held' && t.status === 'todo'));
  return first || tasks.at(-1) || null;
}

/** How a report begins, without the tables in it. */
const firstWords = (text) => plainWords(String(text || '').split('\n').filter((line) => !/^\s*(\||-{3,}|$)/.test(line)).join('\n'));

/** How long ago, in as few words as a card has room for. */
const lately = (at) => fmtAgo(at).replace(/ (?:ago|trước)$/, '');

/** What a card says below the name of its mission: { what, text, side, tone }. */
function standing(mission, lane, need, task) {
  // One task often has a better name than the mission it was given as: both are said unless they say the same.
  const what = task && !covers(mission.title, task.title) ? task.title : '';
  if (need) {
    const [word, tone] = WAITS[need.kind];
    // The result is there, whether the project's own commands like it or not: which mission it is says more than that they do not.
    if (!need.task && ['merge', 'slow', 'failed'].includes(need.kind)) return { what, text: { merge: missionState(mission).label, slow: word, failed: t('Checks failed', 'Kiểm tra lỗi') }[need.kind], side: lately(need.at), tone };
    return { what: need.kind === 'permission' ? commandOf(need.text) : need.text, text: word, side: lately(need.at), tone };
  }
  if (lane === 'ok') return { what: '', text: what || firstWords(task?.result) || outcome(mission), side: mission.status === 'discarded' ? t('discarded', 'đã bỏ') : lately(mission.endedAt || mission.updatedAt), tone: '' };
  if (task && (task.status === 'running' || (lane === 'held' && mission.status === 'running'))) return { what, ...taskLine(task, mission) };
  const run = lane === 'run' ? runsOfMission(mission.id).find(isLive) : null;
  return { what, text: missionLine(mission).text, side: run ? elapsed(run) : '', tone: '' };
}

/** Names of the likeliest step that fit beside other words. */
const BRIEF = { 'ask-merge-mission': (m) => (m.worktree?.line ? t('Accept', 'Nhận') : t('Merge', 'Gộp')), 'deliver-mission': () => t('Apply to project', 'Đưa vào dự án') };
/** The one thing to do about a mission that waits for the user, or stands still. */
export function stepOf(mission, need) {
  const task = need?.task;
  const step = (label, action, data, busyKey = '') => ({ label, action, data, busyKey, title: `${label}: ${need.text}` });
  if (need?.kind === 'permission') return need.run.taskId ? step(t('View command', 'Xem lệnh'), 'open-task', { task: need.run.taskId, tab: 'log' }) : step(t('View command', 'Xem lệnh'), 'open-plan', { run: need.run.id });
  if (need?.kind === 'question') return step(t('Reply', 'Trả lời'), 'open-task', { task: task.id, say: 1 });
  if (need?.kind === 'conflict') return step(t('Ask agent to resolve', 'Nhờ agent gỡ'), 'resolve-task', { task: task.id }, `task:${task.id}`);
  if (need?.kind === 'failed' && task) return step(t('Retry', 'Chạy lại'), 'retry-task', { task: task.id }, `task:${task.id}`);
  if (task) return step(t('View', 'Xem'), 'open-task', { task: task.id, ...(need.kind === 'review' ? { tab: 'diff' } : {}) });
  const first = need?.kind === 'limit' ? null : asked(mission);
  return first && { ...first, title: first.title || first.label, label: BRIEF[first.action]?.(mission) || first.label, data: { mission: mission.id, ...first.data } };
}

/** Its tasks as squares; of very many those that are not finished come first. */
function squares(tasks, mission) {
  const late = (t) => Number(['done'].includes(t.status)) + Number(t.status === 'todo') / 2;
  const shown = tasks.length > TASKS ? [...tasks].sort((a, b) => late(a) - late(b)).slice(0, TASKS - 1) : tasks;
  return html`<div class="mc-tasks">${shown.map((t) => taskDot(t, mission))}${tasks.length > shown.length ? html`<a class="td" href="${missionHash(mission)}" title="${t(`Open mission to see all ${tasks.length} tasks`, `Mở nhiệm vụ để xem cả ${tasks.length} việc`)}">+${tasks.length - shown.length}</a>` : ''}</div>`;
}

const LANE_LOOK = { need: 'wait', run: 'run', held: 'held', ok: 'ok' };
/** @param lane  the one it stands in: 'need', 'run', 'held' or 'ok' */
export function missionCard(mission, lane) {
  const tasks = working(mission);
  const need = lane === 'need' ? needOf(mission) : null;
  const task = speaker(tasks, lane, need);
  const { what, text, side, tone } = standing(mission, lane, need, task);
  const step = lane === 'need' || lane === 'held' ? stepOf(mission, need) : null;
  const who = task ? doer(task) : null;
  const done = tasks.filter((t) => t.status === 'done').length;
  const kind = need?.task && ['failed', 'blocked'].includes(need.kind) ? 'bad' : LANE_LOOK[lane];
  const sign = need ? WAITS[need.task ? need.kind : 'merge'][2] : { run: 'spinner', held: mission.status === 'paused' ? 'pause' : 'clock', ok: mission.status === 'discarded' ? 'x' : 'check' }[lane];
  const seen = html`<span class="face">${who ? glyph(who.provider) : icon('agent')}${corner(kind, sign)}</span>
    <span class="${cls('mc-words', { both: what })}"><b class="mc-title">${mission.title}</b>${what ? html`<span class="mc-what">${what}</span>` : ''}<span class="${cls('mc-state', { acts: step })}"${step ? raw(` style="--act:${Math.round(step.label.length * 6.6 + 30)}px"`) : ''}><span class="${cls('clip', tone && tone !== 'muted' && `tone-${tone}`)}">${text}</span>${tasks.length > 1 && lane !== 'ok' ? html`<span class="mc-side">${done}/${tasks.length}</span>` : ''}${side ? html`<span class="mc-side">${side}</span>` : ''}</span></span>`;
  const title = [mission.title, what, need?.text || text].filter(Boolean).join('\n');
  // One task is all there is to see: its panel opens right here. With more of them the mission has a page worth going to.
  const open = tasks.length === 1 && lane !== 'ok'
    ? html`<button type="button" class="mc-open" data-action="open-task" data-task="${tasks[0].id}" title="${title}">${seen}</button>`
    : html`<a class="mc-open" href="${missionHash(mission)}" title="${title}">${seen}</a>`;
  return html`<div class="${cls('mc', `s-${kind}`, { low: lane === 'ok', on: ui.taskId && state.tasks.get(ui.taskId)?.missionId === mission.id })}"${wears(who?.provider)}>
    ${open}${step ? button(step.label, step.action, { kind: 'small secondary mc-act', data: step.data, title: step.title, busyKey: step.busyKey }) : ''}
    ${tasks.length > 1 && lane !== 'ok' ? squares(tasks, mission) : ''}${dots(mission.id, t('mission', 'nhiệm vụ'), 'mc-more')}
  </div>`;
}

/** What stands over a lane: its name and how many missions it holds. A click shows them as a list. */
export const laneHead = (thread, lane, n) => html`<button type="button" class="lane l-${lane.id}" data-action="open-lane" data-thread="${thread.id}" data-lane="${lane.id}" title="${t(`View these ${n} mission${n === 1 ? '' : 's'} as a list`, `Xem ${n} nhiệm vụ này ở dạng danh sách`)}"><span class="lane-sign">${icon(lane.sign)}</span><b>${lane.label}</b><span class="lane-n">${n}</span></button>`;
/** The rest of a lane that has more than there is room for. */
export const laneMore = (thread, lane, n) => html`<button type="button" class="lane-more" data-action="open-lane" data-thread="${thread.id}" data-lane="${lane.id}">${lane.id === 'ok' ? t(`${n} older mission${n === 1 ? '' : 's'}`, `${n} nhiệm vụ cũ hơn`) : t(`${n} more mission${n === 1 ? '' : 's'}`, `Còn ${n} nhiệm vụ`)}${icon('chevron', 's')}</button>`;
/** Nothing has the words that are looked for. */
export const NONE = { w: 320, h: 64 };
export const noneBox = (text) => html`<div class="lv-first none">${icon('search')}<span>${t(`No missions match "${short(text, 40)}"`, `Không có nhiệm vụ nào khớp với «${short(text, 40)}»`)}</span></div>`;

// ---------------------------------------------------------------- the levels above

/** What waits for a word from the user has that word on it; a running one is left alone, its rest is behind the dots. */
const ASKS = ['draft', 'planned', 'paused', 'review'];
function asked(mission) {
  const asks = leaderAsks(mission);
  if (asks) return { label: t('View command', 'Xem lệnh'), action: 'open-plan', data: { run: asks.id }, title: missionLine(mission).text };
  return ASKS.includes(mission.status) && !mission.redoing ? missionActs(mission).first : null;
}

/** The words on top of a mission among others: its state, its name, where it stands, what can be done with it. */
export const HEAD = { w: 312, h: 60 };
export const headWide = (mission) => HEAD.w + (asked(mission) ? 96 : 0);
export function missionHead(mission, { more = '' } = {}) {
  const tasks = tasksOf(mission.id).filter((t) => t.status !== 'skipped');
  const done = tasks.filter((t) => t.status === 'done').length;
  const { text, tone } = missionLine(mission);
  const first = asked(mission);
  return html`<header class="mf-head"><a class="mf-name" href="${missionHash(mission)}" title="${mission.title}\n${text}">${missionMark(mission, { big: true })}<span class="mf-words"><b class="mf-title">${mission.title}</b><small class="${cls('mf-sub', tone && `tone-${tone}`)}">${fit(text)}</small></span></a>
    ${tasks.length ? html`<span class="mf-count" title="${t(`${done} of ${tasks.length} tasks done`, `${done} trên ${tasks.length} việc đã xong`)}">${done}/${tasks.length}</span>` : ''}${first ? actButton(mission, first, 'small secondary mf-act') : ''}
    ${more || dots(mission.id, t('mission', 'nhiệm vụ'), 'mf-more')}</header>`;
}
/** What a finished mission shows of itself among others: its name. */
export const pastHead = (mission) => html`<a class="mp-head" href="${missionHash(mission)}" title="${mission.title}\n${missionState(mission).label}. ${outcome(mission)}">${missionMark(mission)}<span class="mf-title">${mission.title}</span></a>`;

/**
 * The finished missions of a line as one group: how many there are, and what is shown of them stands in it.
 * @param more  how many are not on show; `open` when the user opened them all and may fold them again
 */
export const pastGroup = (thread, { n, more, open }) => html`<div class="wf-past">${mark('ok')}<b>${t(`${n} done`, `${n} đã xong`)}</b>${more || open
  ? html`<button type="button" data-action="open-part" data-part="past:${thread.id}" title="${more ? t(`Show ${more} older mission${more === 1 ? '' : 's'}`, `Mở thêm ${more} nhiệm vụ cũ hơn`) : t('Keep only the most recent missions', 'Chỉ để lại những nhiệm vụ gần nhất')}">${more ? t(`${more} older`, `${more} cũ hơn`) : t('Collapse', 'Gập lại')}${icon(more ? 'down' : 'up', 's')}</button>`
  : ''}</div>`;

/** The same as one small box, where there is no room for any of them. */
export const FOLD = { w: 152, h: 48 };
export const foldBox = (thread, n, open) => html`<button type="button" class="${cls('fold-box', { open })}" data-action="open-part" data-part="past:${thread.id}" title="${open ? t('Collapse', 'Gập lại') : t(`Show ${n} finished mission${n === 1 ? '' : 's'} in this thread`, `Mở ${n} nhiệm vụ đã xong của luồng này`)}">${mark('ok')}<span><b>${n}<i>${t(' done', ' đã xong')}</i></b><small>${open ? t('Collapse', 'Gập lại') : t('Click to expand', 'Bấm để mở')}</small></span></button>`;

/** The lines of a project nothing was asked in yet. */
export const emptyBox = ({ project, n, open }) => html`<button type="button" class="${cls('fold-box empties', { open })}" data-action="open-part" data-part="empty:${project}" title="${open ? t('Collapse', 'Gập lại') : t(`Show ${n} empty thread${n === 1 ? '' : 's'}`, `Mở ${n} luồng chưa có nhiệm vụ nào`)}">${icon('layers')}<span><b>${t(`${n} empty thread${n === 1 ? '' : 's'}`, `${n} luồng trống`)}</b><small>${open ? t('Collapse', 'Gập lại') : t('Click to expand', 'Bấm để mở')}</small></span></button>`;

/** What is going on below a level, in small signs: agents at work, things that wait for the user. Over lanes they count as the lanes do. */
function going(missions) {
  const sign = (n, title, name, tone = '') => (n ? html`<span class="${cls('lv-sign', tone)}" title="${n} ${title}">${icon(name, 's')}${n}</span>` : '');
  if (crowded(missions)) {
    const lanes = missions.map(laneOf);
    const count = (lane) => lanes.filter((l) => l === lane).length;
    return html`${sign(count('need'), t('missions need you', 'nhiệm vụ cần bạn'), 'bang', 'tone-warn')}${sign(count('run'), t('missions running', 'nhiệm vụ đang chạy'), 'spinner')}`;
  }
  const ids = new Set(missions.map((m) => m.id));
  const runs = liveRuns().filter((r) => ids.has(r.missionId));
  const asks = runs.filter((r) => r.pendingPermission).length + missions.filter(OPEN_MISSION).reduce((n, m) => n + tasksOf(m.id).filter((t) => ['blocked', 'failed', 'review'].includes(t.status)).length + (m.status === 'review' || (m.status === 'draft' && !m.planWait) ? 1 : 0), 0);
  const busy = runs.filter((r) => !r.pendingPermission).length;
  return html`${sign(asks, t('items need you', 'việc cần bạn'), 'bang', 'tone-warn')}${sign(busy, t('agents running', 'agent đang chạy'), 'spinner')}`;
}

export const LINE = { w: 240, h: 64 };
const lineWords = (thread, missions) => fit(missions.length ? t(`${missions.length} mission${missions.length === 1 ? '' : 's'} · ${fmtAgo(threadActivity(thread))}`, `${missions.length} nhiệm vụ · ${fmtAgo(threadActivity(thread))}`) : t('No missions yet', 'Chưa có nhiệm vụ'));
/** @param more  how many finished missions can be opened right here; null when all of the line is on show */
export function lineBox(thread, { more = null } = {}) {
  const missions = missionsOfThread(thread.id);
  return html`<div class="${cls('lv lv-line', { idle: more !== null })}">
    <a class="lv-open" href="${threadHash(thread)}" title="${thread.title}\n${t('Open this thread', 'Mở luồng này')}">${icon('layers')}<span class="lv-text"><b class="lv-name">${thread.title}</b><small>${lineWords(thread, missions)}</small></span></a>
    <span class="lv-signs">${going(missions)}</span>
    ${more ? html`<button type="button" class="lv-add" data-action="open-part" data-part="past:${thread.id}" title="${t(`Expand ${more} mission${more === 1 ? '' : 's'} here`, `Mở ${more} nhiệm vụ của luồng ngay ở đây`)}" aria-label="${t(`Expand ${more} mission${more === 1 ? '' : 's'} here`, `Mở ${more} nhiệm vụ của luồng ngay ở đây`)}">${icon('chevron')}</button>` : ''}
    <button type="button" class="lv-add" data-action="give-line" data-thread="${thread.id}" title="${t('Assign next task in this thread', 'Giao việc tiếp trong luồng này')}" aria-label="${t('Assign next task in this thread', 'Giao việc tiếp trong luồng này')}">${icon('plus')}</button>
  </div>`;
}

/** Missions from before there were lines of work. */
export const looseBox = (missions) => html`<div class="lv lv-line"><span class="lv-open">${icon('layers')}<span class="lv-text"><b class="lv-name">${t('No thread', 'Chưa thuộc luồng nào')}</b><small>${t(`${missions.length} mission${missions.length === 1 ? '' : 's'}`, `${missions.length} nhiệm vụ`)}</small></span></span><span class="lv-signs">${going(missions)}</span></div>`;

/** The line on its own page: where its missions come out of, with what it remembers for them. */
export const ROOT = { w: 560, h: 100 };
/** @param lanes  what its missions come to, where they are very many: then a bar says how far all of it is */
export function lineRoot(thread, lanes = null) {
  const missions = missionsOfThread(thread.id);
  return html`<div class="lv lv-root"><div class="lv-open">${icon('layers')}<span class="lv-text"><b class="lv-name">${thread.title}</b><small>${lineWords(thread, missions)}</small>${lanes ? shareBar(lanes, missions.length) : ''}</span></div>
    <button type="button" class="lv-memory" data-action="set-thread-tab" data-tab="memory" title="${t('Open thread memory', 'Mở ghi nhớ của luồng')}"><span class="lv-memory-head">${icon('doc', 's')}<span class="clip">${t('Memory shared with future missions', 'Ghi nhớ đưa cho mọi nhiệm vụ sau')}</span></span><span class="lv-memory-text">${thread.memory ? plainWords(thread.memory) : t('Empty. The leader records conventions and decisions after the first plan.', 'Chưa có. Trưởng nhóm ghi lại quy ước và điều đã quyết sau lần lập kế hoạch đầu.')}</span></button></div>`;
}
const shareBar = (lanes, n) => html`<span class="lv-share" title="${lanes.map((l) => `${l.missions.length} ${l.label.toLowerCase()}`).join(', ')}">${['ok', 'run', 'need', 'held'].map((id) => lanes.find((l) => l.id === id)).filter(Boolean).map((l) => html`<i class="l-${l.id}" style="flex-grow:${l.missions.length / n}"></i>`)}</span>`;
/** Notes without their marks, for a place that shows a few lines of them. */
const plainWords = (text) => short(String(text).replace(/^[#>\s*-]+/gm, '').replace(/[`*_]+/g, '').replace(/\s*\n\s*/g, ' · '), 260);

/** Where a line's first mission will be. */
export const FIRST = { w: 240, h: 64 };
export const firstBox = (thread) => html`<button type="button" class="lv-first" data-action="give-line" data-thread="${thread.id}">${icon('plus')}<span>${t('Assign first mission', 'Giao nhiệm vụ đầu tiên')}</span></button>`;
/** A request to begin with, where a project has none. */
export const TRY = { w: 296, h: 64 };
export const tryBox = (project, text) => html`<button type="button" class="lv-first" data-action="use-example" data-box="composer:${project.id}:new" data-text="${text}">${icon('comment')}<span>${text}</span></button>`;

export const PROJECT = { w: 288, h: 72 };
export function projectBox(project) {
  const missions = missionsOf(project.id);
  const lines = threadsOf(project.id).filter((t) => !t.archived).length;
  return html`<div class="lv lv-project"><span class="lv-open">${icon('folder')}<span class="lv-text"><b class="lv-name">${project.name}</b><small>${fit(t(`${lines} thread${lines === 1 ? '' : 's'} · ${missions.length} mission${missions.length === 1 ? '' : 's'}`, `${lines} luồng · ${missions.length} nhiệm vụ`))}</small></span></span><span class="lv-signs">${going(missions)}</span></div>`;
}
