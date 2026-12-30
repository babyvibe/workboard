// The panel beside the page: one task, or one run of the leader. What it is doing right now, what it was
// asked, what it changed, what came out of it; and what can be said to it or done about it.
import { scene } from '../canvas.js';
import { attr, cls, html } from '../dom.js';
import { EFFORT, TASK_STATUS, TIER, TIERS, commandOf, fmtTokens, fmtWhen, modelLabel, plainText, short, splitAssign } from '../format.js';
import { glyph, icon } from '../icons.js';
import { isVi, t } from '../i18n.js';
import { rich } from '../rich.js';
import { isClosed, isLive, missionHash, runsOfMission, runsOfTask, state, tasksOf, ui, waitsFor } from '../store.js';
import { reviewList } from './board.js';
import { notesForm, patchView } from './diff.js';
import { given, purpose, runBar, runLog, why } from './log.js';
import { taskDoings } from './node-menu.js';
import { corner, doer, face, wears } from './nodes.js';
import { IN_LINE, assignPair, attachBar, attachButton, attachedFiles, busy, button, currentRun, empty, menu, notice, option, select, submit, tabs, taskMark } from './parts.js';

/** Which run's log the panel shows: the one picked, else the task's latest. */
export function shownRun(task) {
  const runs = runsOfTask(task.id);
  return runs.find((r) => r.id === ui.logRunId) || runs.at(-1) || null;
}

/** What one most likely wants to see of a task: what it is asked while it waits, what it does, what came out of it. */
export function firstTab(task) {
  if (task.status === 'todo' && !task.runIds?.length) return 'brief';
  if (task.status === 'review') return task.changedFiles?.length ? 'diff' : 'result';
  return task.status === 'done' && task.result ? 'result' : 'log';
}

// ---------------------------------------------------------------- the frame of the panel

const block = (key, content) => (String(content) ? html`<div class="dw-${key}" data-key="${key}">${content}</div>` : '');

function panel({ label, head, notes = '', bar = '', key, body, klass = '', foot = '' }) {
  return html`<aside class="${cls('drawer', scene.shown ? 'over' : 'beside', { wide: ui.wide })}" id="drawer" data-leave="350" aria-label="${label}">
    <header class="dw-head">${head}</header>
    ${block('notes', notes)}${block('bar', bar)}
    <div class="${cls('dw-body', klass)}" id="drawer-body" data-key="body-${key}" tabindex="-1">${body}</div>
    ${block('foot', foot)}
  </aside>`;
}

const windowButtons = () => html`<div class="dw-window">
  ${button('', 'toggle-wide', { kind: 'ghost icon-only small dw-wide', iconName: ui.wide ? 'shrink' : 'expand', title: ui.wide ? t('Shrink panel', 'Thu khung lại') : t('Expand panel', 'Mở rộng khung') })}
  ${button('', 'close-drawer', { kind: 'ghost icon-only small', iconName: 'x', title: t('Close panel (Esc)', 'Đóng khung (Esc)') })}
</div>`;

/** The way to the mission, where the page is not the mission's own. */
const missionLink = (mission) => (mission && ui.route.missionId !== mission.id ? html`<a class="dw-from small clip" href="${missionHash(mission)}" title="${t('Open mission', 'Mở nhiệm vụ')}">${mission.title}</a>` : '');

const TERMINAL = { google: 'Antigravity CLI', chatgpt: 'Codex CLI' };
const terminalOf = (run) => {
  const cli = TERMINAL[run.provider] || 'Claude Code';
  return t(`Continue yourself in ${cli}`, `Tự làm tiếp bằng ${cli}`);
};
const modelWords = (r) => `${modelLabel(state.settings, r.provider, r.model)}${r.effort ? ` · ${EFFORT[r.effort] || r.effort}` : ''}`;
const stopButton = (run) => button(t('Stop', 'Dừng'), 'stop-run', { kind: 'small secondary', iconName: 'stop', data: { run: run.id }, busyKey: `stop:${run.id}`, key: 'stop' });

// ---------------------------------------------------------------- where a task stands

/** Its state in words, more exactly than the colour of its node: [words, tone]. */
function standing(task) {
  const run = currentRun(task);
  if (task.status === 'running') {
    if (isLive(run) && run.pendingPermission) return [t('Waiting for your approval', 'Chờ bạn cho phép'), 'warn'];
    return [{ checking: t('Leader reviewing', 'Trưởng nhóm đang soát'), fixing: t('Fixing from feedback', 'Đang sửa theo góp ý') }[task.phase] || t('Running', 'Đang chạy'), ''];
  }
  if (task.status === 'todo') return [task.pendingCheck ? t('Waiting for leader review', 'Chờ trưởng nhóm soát') : IN_LINE.test(task.wait || '') ? t('Queued', 'Chờ lượt') : task.waitOn ? (task.waitOn.until ? t('Waiting for quota', 'Chờ hạn mức') : t(`Waiting on ${waitsFor(task.waitOn)}`, `Chờ ${waitsFor(task.waitOn)}`)) : t('Not started', 'Chưa chạy'), 'muted'];
  if (task.needs?.type === 'stopped') return [t('Stopped', 'Đã dừng'), 'warn'];
  const { label, tone } = TASK_STATUS[task.status];
  return [label, { ok: 'ok', warn: 'warn', bad: 'bad' }[tone] || 'muted'];
}

/** What an agent asks to be allowed, in full, with the three answers. */
function askNotice(run) {
  const p = run.pendingPermission;
  const command = commandOf(p.label);
  const who = ['check', 'final'].includes(run.kind) ? t('Leader', 'Trưởng nhóm') : 'Agent';
  const allow = (label, yes, kind, rest = {}, title = '') => button(label, 'permission', { kind, data: { run: run.id, request: p.requestId, allow: yes, ...rest }, busyKey: `perm:${p.requestId}`, title });
  return notice({
    tone: 'warn',
    flat: true,
    key: 'state',
    iconName: 'shield',
    title: command === p.label ? t(`${who} requests permission: ${short(p.label, 90)}`, `${who} xin phép: ${short(p.label, 90)}`) : t(`${who} requests permission to run a command`, `${who} xin phép chạy lệnh`),
    text: html`<pre class="out">${command === p.label ? given(p) || p.label : p.detail || command}</pre>`,
    actions: html`${allow(t('Allow', 'Cho phép'), 1, 'primary')}${allow(t('Deny', 'Từ chối'), 0, 'secondary')}${allow(t('Always allow', 'Luôn cho phép'), 1, 'ghost', { remember: 1 }, t('Save this command pattern as a project rule so it does not ask again', 'Lưu lệnh dạng này thành quy tắc của dự án, lần sau không hỏi nữa'))}`,
  });
}

/** What the task waits for the user to decide, or what it waits for by itself. One at a time. */
function taskNotice(task, mission) {
  if (mission.redoing) return notice({ flat: true, iconName: 'clock', text: t('Cleaning the workspace to redo; starting in a few seconds.', 'Đang dọn thư mục làm việc để làm lại, vài giây nữa là chạy.') });
  if (isClosed(mission)) return '';
  const act = (label, action, kind = 'secondary', rest = {}) => button(label, action, { kind, data: { task: task.id, ...rest }, busyKey: action === 'open-task' ? '' : `task:${task.id}` });
  const ask = (title, text, actions, rest = {}) => notice({ tone: 'warn', flat: true, key: 'state', title, text, actions, ...rest });
  const tell = (iconName, text, rest = {}) => notice({ flat: true, key: 'state', iconName, text, ...rest });
  const unmerged = Boolean(task.work && !task.merged);
  const again = act(t('Start over', 'Chạy lại từ đầu'), 'retry-task', 'ghost');
  const skip = act(t('Skip', 'Bỏ qua'), 'skip-task', 'ghost');

  const run = currentRun(task);
  if (task.status === 'running' && isLive(run) && run.pendingPermission) return askNotice(run);
  if (task.status === 'running' && isLive(run) && run.stalledAt) {
    return ask(
      t('Agent has been silent for a while', 'Agent im lặng lâu chưa có bước mới'),
      html`<p>${t(`This run has sent no new activity since ${fmtWhen(run.stalledAt)}. You can inspect the log or stop it to retry.`, `Lượt chạy này chưa gửi thêm hoạt động từ ${fmtWhen(run.stalledAt)}. Bạn có thể xem diễn biến hoặc dừng để chạy lại.`)}</p>`,
      stopButton(run),
      { iconName: 'clock' },
    );
  }
  if (task.status === 'blocked') {
    const { type, text = '' } = task.needs || {};
    if (type === 'conflict')
      return ask(
        t('Changes in this task conflict with another task', 'Thay đổi của việc này đụng với việc khác'),
        html`<p>${text}</p><p class="small">${t('Nothing has been overwritten. This task’s agent can merge both sides, then Workboard checks that no lines were lost.', 'Chưa có gì bị ghi đè. Agent của chính việc này gộp được hai bên, rồi Workboard kiểm tra có dòng nào bị mất không.')}</p>`,
        html`${act(t('Have agent merge both sides', 'Nhờ agent gộp hai bên'), 'resolve-task', 'primary')}${act(t('Discard this task’s changes', 'Bỏ thay đổi của việc này'), 'skip-task', 'ghost')}`,
        { iconName: 'merge' },
      );
    if (type === 'rejected')
      return ask(
        t('Leader did not approve this task', 'Trưởng nhóm chưa duyệt việc này'),
        html`<p>${text}</p><p class="small">${t('Out of review rounds, so it is up to you. Send a message below for the agent to keep fixing in its session.', 'Đã hết số lần trả lại, giờ do bạn quyết định. Nhắn ở ô bên dưới thì agent sửa tiếp trong phiên của nó.')}</p>`,
        html`${act(unmerged ? t('Accept and merge anyway', 'Vẫn nhận và gộp') : t('Accept result anyway', 'Vẫn nhận kết quả này'), 'approve-task')}${again}${skip}`,
        { iconName: 'shield' },
      );
    if (type === 'record') return ask(t('Finished, but could not record the result', 'Đã làm xong, chưa ghi nhận được kết quả'), text, html`${act(t('Record again', 'Ghi nhận lại'), 'approve-task', 'primary')}${again}`);
    if (type === 'question') return ask(t('Agent has a question', 'Agent hỏi bạn'), text, html`${act(t('Reply', 'Trả lời'), 'open-task', 'primary', { say: 1, tab: ui.tab })}${act(t('Mark as done', 'Coi như xong'), 'approve-task', 'ghost')}`, { iconName: 'question' });
    if (type === 'stopped') return ask(t('You stopped this task', 'Bạn đã dừng việc này'), text.replace(/^Bạn đã dừng việc này\.\s*/, ''), html`${act(t('Start over', 'Chạy lại từ đầu'), 'retry-task')}${task.checkRunId ? act(t('Accept this result', 'Nhận kết quả này'), 'approve-task', 'ghost') : ''}${skip}`, { tone: '', iconName: 'stop' });
    return ask(t('Agent reported a blocker', 'Agent báo bị vướng'), html`<p>${text}</p><p class="small">${t('Send a message below so the agent can continue in the same session.', 'Nhắn ở ô bên dưới để agent làm tiếp trong cùng phiên.')}</p>`, html`${act(t('Mark as done', 'Coi như xong'), 'approve-task')}${again}${skip}`);
  }
  if (task.status === 'failed')
    return ask(
      t(`Task failed after ${task.attempts} ${task.attempts === 1 ? 'attempt' : 'attempts'}`, `Việc này lỗi sau ${task.attempts} lần chạy`),
      html`<p>${short(task.error || '', 700)}</p><p class="small">${t('To switch models, pick another one in the selector above and retry.', 'Muốn đổi người làm thì chọn model khác ở nút phía trên rồi chạy lại.')}</p>`,
      html`${act(t('Retry', 'Chạy lại'), 'retry-task', 'primary')}${skip}`,
      { tone: 'bad' },
    );
  if (task.status === 'review') {
    if (task.needs?.type === 'scope') {
      const files = task.needs.files || task.outOfScope || [];
      return ask(
        t('Task edited files outside the line’s folder', 'Việc này sửa tệp ngoài thư mục của luồng'),
        html`<p>${task.needs.text || t('Some modified files are outside the scope set for this line.', 'Một số tệp được sửa nằm ngoài phạm vi đã đặt cho luồng.')}</p>${files.length ? paths(files) : ''}`,
        html`${act(t('Approve and merge anyway', 'Vẫn duyệt và gộp'), 'approve-task', 'primary')}${ui.tab === 'diff' ? '' : button(t('View changes', 'Xem thay đổi'), 'set-tab', { kind: 'ghost', data: { tab: 'diff' } })}`,
        { iconName: 'alert' },
      );
    }
    const checked = task.needs?.type === 'merge-check';
    const then = unmerged
      ? t('Approving merges this work and lets downstream tasks run. Send a message below if it needs changes.', 'Duyệt thì phần này mới được gộp và việc sau mới chạy. Cần sửa thì nhắn ở ô bên dưới.')
      : t('Approving lets downstream tasks run. Send a message below if it needs changes.', 'Duyệt thì việc sau mới chạy. Cần sửa thì nhắn ở ô bên dưới.');
    return ask(
      checked ? t('Merge result needs your review', 'Kết quả gộp cần bạn xem') : t('Waiting for your approval', 'Chờ bạn duyệt'),
      checked ? html`<p>${task.needs.text}</p><p class="small">${then}</p>` : then,
      html`${act(unmerged ? t('Approve and merge', 'Duyệt và gộp') : t('Approve', 'Duyệt'), 'approve-task', 'primary')}${ui.tab === 'diff' ? '' : button(t('View changes', 'Xem thay đổi'), 'set-tab', { kind: 'ghost', data: { tab: 'diff' } })}`,
      { iconName: checked ? 'alert' : 'flag' },
    );
  }
  if (task.status === 'todo' && task.pendingCheck)
    return ask(t('Finished, waiting for leader review', 'Đã làm xong, chờ trưởng nhóm soát'), task.wait || t('The review run was interrupted and will restart.', 'Lượt soát bị ngắt và sẽ chạy lại.'), act(unmerged ? t('Accept and merge now', 'Nhận luôn và gộp') : t('Accept without review', 'Nhận luôn, không chờ soát'), 'approve-task'), { tone: '', iconName: 'shield' });
  if (task.status === 'todo') return task.wait || task.note ? tell('clock', task.wait || task.note) : '';
  if (task.status !== 'running') return '';
  if (task.phase === 'checking')
    return tell('shield', html`${t('Leader is checking the result against the brief. If it falls short, the agent keeps fixing in its session.', 'Trưởng nhóm đang đối chiếu kết quả với yêu cầu. Chưa đạt thì agent sửa tiếp trong phiên của nó.')}${task.queuedFix ? html`<p class="small">${t('Queued message: ', 'Lời nhắn đang chờ giao: ')}${short(task.queuedFix, 200)}</p>` : ''}`);
  if (task.phase === 'fixing' && task.verdict?.verdict === 'fix') return tell('retry', short(task.verdict.fix || task.verdict.summary || '', 300), { title: t(`Fixing from leader feedback, round ${task.reviewRounds || 1}`, `Đang sửa theo trưởng nhóm, lần ${task.reviewRounds || 1}`) });
  return '';
}

// ---------------------------------------------------------------- the head of a task

const afterNote = (status) =>
  status === 'running'
    ? t('Applies on the next run. The active run keeps its current model.', 'Áp dụng từ lượt sau. Lượt đang chạy giữ nguyên model của nó.')
    : status === 'todo'
      ? t('Applies when this task starts.', 'Áp dụng khi việc này bắt đầu.')
      : t('Applies when you click Retry.', 'Áp dụng khi bạn bấm Chạy lại.');

/** Who does it: what is chosen, why, and another choice. */
function whoMenu(task, open) {
  const { base } = splitAssign(task.assign);
  const pinned = Boolean(base) && base !== 'auto';
  const does = doer(task);
  const shown = html`${does ? glyph(does.provider) : icon('route')}<span class="clip">${does ? modelWords(does) : t('Auto', 'Tự động')}</span>${pinned ? icon('pin', 's') : ''}`;
  if (!open) return html`<span class="dw-who still" data-key="who">${shown}</span>`;
  const reasons = task.status === 'todo' ? [] : task.route?.reasons || [];
  return menu(
    'panel-who',
    html`${shown}${icon('down', 's')}`,
    () => html`<p class="pop-title">${t('Who does this task', 'Ai làm việc này')}</p><div class="pop-pad">
      ${assignPair(task.assign || 'auto', { change: 'assign-task', data: { task: task.id }, first: t('Auto', 'Tự động'), effortFirst: t('Default', 'Mặc định') })}
      <p class="small muted">${afterNote(task.status)} ${t('Auto picks based on difficulty and the selected routing mode.', 'Tự động là theo độ khó và cách điều phối đang chọn.')}</p>
      ${reasons.length ? html`<div class="stack tight"><b class="small">${t('Why this model', 'Vì sao là model này')}</b><ul class="points small muted">${reasons.map((r) => html`<li>${r}</li>`)}</ul></div>` : ''}
    </div>`,
    { kind: 'dw-who', klass: 'left dw-who-pop', title: t('Choose model for this task', 'Chọn model cho việc này') },
  );
}

function taskHead(task, mission, run) {
  const [words, tone] = standing(task);
  const open = !isClosed(mission) && !mission.redoing;
  const now = currentRun(task);
  const doings = [
    ...taskDoings(task, mission),
    run?.sessionId ? option(t('Open this session in terminal', 'Mở phiên này trong terminal'), 'open-run-terminal', { iconName: 'terminal', data: { run: run.id }, hint: terminalOf(run) }) : '',
  ].filter((o) => String(o));
  return html`<div class="dw-top"${wears(doer(task)?.provider)}>
      ${face(task, { big: true })}
      <div class="dw-name">${missionLink(mission)}<h2 title="${task.title}">${task.title}</h2><p class="small muted"><b class="${tone ? `tone-${tone}` : 'now'}">${words}</b> · ${state.roles[task.role]?.label || task.role} · ${TIER[task.tier]}${task.attempts > 1 ? t(` · ${task.attempts} runs`, ` · chạy ${task.attempts} lần`) : ''}</p></div>
      ${windowButtons()}
    </div>
    <div class="dw-acts">${whoMenu(task, open)}<span class="grow"></span>
      ${task.status === 'running' && isLive(now) ? stopButton(now) : ''}
      ${open && task.status === 'done' ? button(t('Retry', 'Chạy lại'), 'retry-task', { kind: 'small secondary', iconName: 'retry', data: { task: task.id }, busyKey: `task:${task.id}`, title: t('Run this task again from scratch in a new session', 'Chạy lại việc này từ đầu, trong một phiên mới'), key: 'again' }) : ''}
      ${doings.length ? menu('panel-more', icon('more'), () => doings, { kind: 'btn ghost icon-only small', klass: 'acts-pop', title: t('More actions for this task', 'Thao tác khác với việc này') }) : ''}
    </div>`;
}

// ---------------------------------------------------------------- what it was asked

const part = (title, content, hint = '') => html`<section class="dw-part"><h3>${title}</h3>${hint ? html`<p class="small muted">${hint}</p>` : ''}${content}</section>`;
const paths = (list) => html`<ul class="dw-paths">${list.map((f) => html`<li>${icon('file', 's')}<span class="path clip" title="${f}">${f}</span></li>`)}</ul>`;

function editForm(task, others) {
  const roles = Object.entries(state.roles).map(([value, r]) => ({ value, label: r.label }));
  const field = (label, control, hint = '') => html`<label class="field"><span>${label}</span>${control}${hint ? html`<small>${hint}</small>` : ''}</label>`;
  return html`<form class="dw-form" data-key="edit-${task.id}" data-submit="save-task" data-task="${task.id}">
    ${field(t('Task title', 'Tên việc'), html`<input class="input" name="title" value="${task.title}" data-draft />`)}
    ${field(t('Detailed brief', 'Yêu cầu chi tiết'), html`<textarea class="textarea" name="brief" rows="9" data-draft>${task.brief}</textarea>`, t('The agent only reads this brief, the overall goal, and reports from prior tasks.', 'Agent chỉ đọc phần này, mục tiêu chung và báo cáo của các việc trước.'))}
    <div class="pair">${field(t('Role', 'Vai trò'), select('role', roles, task.role, { klass: 'wide' }))}${field(t('Difficulty', 'Độ khó'), select('tier', TIERS.map((value) => ({ value, label: TIER[value] })), task.tier, { klass: 'wide' }))}</div>
    ${field(t('Files this task may edit', 'Tệp việc này được sửa'), html`<textarea class="textarea mono" name="files" rows="3" data-draft>${(task.files || []).join('\n')}</textarea>`, t('One path per line. Two tasks editing the same file run sequentially.', 'Mỗi dòng một đường dẫn. Hai việc cùng sửa một tệp thì chạy lần lượt.'))}
    ${field(t('Done when', 'Xong khi'), html`<textarea class="textarea" name="acceptance" rows="3" data-draft>${task.acceptance || ''}</textarea>`)}
    ${others.length
      ? html`<div class="field"><span>${t('Wait for these tasks first', 'Chờ các việc này xong trước')}</span><div class="ticks">${others.map((o) => html`<label class="check"><input type="checkbox" name="dep" value="${o.id}" data-draft${attr('checked', (task.deps || []).includes(o.id))} /><span>${o.title}</span></label>`)}</div></div>`
      : ''}
    <div class="dw-form-foot">${button(t('Cancel', 'Huỷ'), 'cancel-edit', { kind: 'ghost' })}${submit(t('Save', 'Lưu'), { busyKey: 'save-task' })}</div>
  </form>`;
}

function briefTab(task, mission) {
  const others = tasksOf(mission.id).filter((o) => o.id !== task.id);
  const mayEdit = task.status !== 'running' && !isClosed(mission) && !mission.redoing;
  if (ui.editing && mayEdit) return editForm(task, others);
  const waits = (task.deps || []).map((id) => others.find((o) => o.id === id)).filter(Boolean);
  const seed = task.sessionSeed;
  return html`<div class="dw-text">
    ${task.brief ? rich(task.brief) : empty(t('No detailed brief yet.', 'Chưa có yêu cầu chi tiết.'))}
    ${task.acceptance ? part(t('Done when', 'Xong khi'), rich(task.acceptance)) : ''}
    ${task.asks?.length ? part(t('Added after planning', 'Nhắn thêm sau kế hoạch'), html`<ul class="dw-asks">${task.asks.map((a) => html`<li><p>${plainText(a.text)}</p><time class="small muted">${fmtWhen(a.at)}</time></li>`)}</ul>`) : ''}
    ${waits.length ? part(t('Waits for these tasks first', 'Chờ các việc này xong trước'), html`<ul class="dw-deps">${waits.map((d) => html`<li>${taskMark(d)}<button type="button" class="clip" data-action="open-task" data-task="${d.id}" title="${d.title}">${d.title}</button></li>`)}</ul>`) : ''}
    ${state.roles[task.role]?.readOnly
      ? part(t('Files', 'Tệp'), '', t('This role is read-only: this task does not edit any files.', 'Vai trò này chỉ đọc: việc này không sửa tệp nào.'))
      : task.files?.length
        ? part(t('Files reserved by this task', 'Tệp việc này giữ'), paths(task.files), t('Other tasks cannot edit these files until this task is merged.', 'Việc khác không sửa được các tệp này khi việc này chưa gộp xong.'))
        : part(t('Files', 'Tệp'), '', t('No files declared, so this task runs alone rather than in parallel with other editing tasks.', 'Chưa khai báo tệp nào, nên việc này chạy riêng, không song song với việc sửa mã nào khác.'))}
    ${task.touched?.length ? part(t('Extra files edited outside declaration', 'Tệp sửa thêm ngoài khai báo'), paths(task.touched)) : ''}
    ${seed ? part(t('Continued from an existing Claude session', 'Làm tiếp từ một phiên Claude có sẵn'), html`<p>«${seed.title || seed.id}»${seed.context ? t(`, ~${fmtTokens(seed.context)} context tokens`, `, khoảng ${fmtTokens(seed.context)} token ngữ cảnh`) : ''}</p>`, t('Workboard works on a copy; the original session stays untouched.', 'Workboard làm trên một bản sao, phiên gốc giữ nguyên.')) : ''}
    ${mayEdit ? html`<p>${button(t('Edit brief', 'Sửa yêu cầu'), 'edit-task', { kind: 'small secondary', iconName: 'edit' })}</p>` : ''}
  </div>`;
}

// ---------------------------------------------------------------- the other parts

function resultTab(task) {
  const files = task.changedFiles || [];
  return html`<div class="dw-text">
    ${task.result ? rich(task.result) : empty(task.status === 'running' ? t('No report yet. It will appear here when the task finishes.', 'Agent chưa báo cáo. Xong việc thì báo cáo hiện ở đây.') : task.status === 'todo' ? t('This task has not run yet, so there is no report.', 'Việc này chưa chạy nên chưa có báo cáo.') : t('This task produced no report.', 'Việc này không có báo cáo.'))}
    ${files.length ? part(t(`${files.length} ${files.length === 1 ? 'file' : 'files'} changed`, `Đã đổi ${files.length} tệp`), paths(files)) : ''}
    ${task.reviews?.length ? part(t('Leader review', 'Trưởng nhóm soát'), reviewList(task.reviews)) : ''}
  </div>`;
}

function diffTab(task, mission) {
  const key = `task:${task.id}`;
  const diff = ui.diff.get(key);
  // Remarks go to the task's own agent, so they need a mission that still takes messages.
  const open = !isClosed(mission) && !mission.redoing && task.status !== 'skipped';
  return html`${patchView(diff, { notes: open ? key : null, key })}${open && diff?.patch ? notesForm(key, { to: t('this task’s agent', 'agent của việc này') }) : ''}`;
}

function sayWords(task) {
  if (task.status === 'running') return task.phase === 'checking' ? t('Message agent (delivered right after review)', 'Nhắn cho agent, giao ngay sau lượt soát') : t('Message the running agent', 'Nhắn cho agent đang chạy');
  if (task.status === 'todo' && !task.pendingCheck) return t('Add a note before this task starts', 'Dặn thêm trước khi việc này chạy');
  return task.needs?.type === 'question' ? t('Answer the agent’s question', 'Trả lời câu hỏi của agent') : t('Ask the agent to continue in this session', 'Yêu cầu agent làm tiếp trong cùng phiên');
}

/** What is said to the agent: at once while it runs, as part of the request before that, as more work afterwards. */
function sayForm(task, mission) {
  if (isClosed(mission)) return html`<p class="small muted">${t('This mission is closed and read-only.', 'Nhiệm vụ này đã đóng, chỉ xem lại được.')}</p>`;
  if (mission.redoing || task.status === 'skipped') return '';
  const box = `task:${task.id}`;
  const words = sayWords(task);
  const sending = busy(`msg:${task.id}`);
  return html`<form class="dw-say" data-key="say-${task.id}" data-submit="send-message" data-task="${task.id}" data-attach="${box}">
    ${attachBar(box)}
    <div class="dw-say-row">${attachButton(box)}<textarea name="text" rows="1" data-draft data-input="keep-draft" data-keydown="message-key" aria-label="${words}" placeholder="${words}">${ui.drafts.get(box) || ''}</textarea><button type="submit" class="btn primary icon-only small" title="${t('Send (Ctrl + Enter)', 'Gửi (Ctrl + Enter)')}" aria-label="${t('Send', 'Gửi')}"${attr('disabled', sending)}>${icon(sending ? 'spinner' : 'send')}</button></div>
  </form>`;
}

const TABS = {
  log: (task, _, run) => (run ? html`${why(run.reasons)}${runLog(run)}` : empty(t('This task has not run yet. Once it starts, each step appears here.', 'Việc này chưa chạy lần nào. Khi nó chạy, từng bước của agent hiện ở đây.'))),
  brief: briefTab,
  diff: diffTab,
  result: resultTab,
};

function taskPanel(task, mission) {
  const run = shownRun(task);
  const tab = TABS[ui.tab] ? ui.tab : 'log';
  const count = task.diffStat?.files || task.changedFiles?.length || 0;
  return panel({
    label: task.title,
    head: taskHead(task, mission, run),
    notes: taskNotice(task, mission),
    bar: html`${tabs([['log', t('Log', 'Diễn biến')], ['brief', t('Brief', 'Yêu cầu')], ['diff', t('Changes', 'Thay đổi'), count], ['result', t('Report', 'Báo cáo')]], tab, 'set-tab')}${tab === 'log' && run ? runBar(runsOfTask(task.id), run, 'pick-run', doer(task)) : ''}`,
    key: `${task.id}-${tab}`,
    klass: tab === 'diff' ? 'changes' : '',
    body: TABS[tab](task, mission, run),
    foot: sayForm(task, mission),
  });
}

// ---------------------------------------------------------------- a run of the leader

const LEADS = ['plan', 'followup', 'final', 'report'];
const endedOf = (status) => ({
  done: [t('Done', 'Xong'), 'ok', 'check'],
  failed: [t('Failed', 'Lỗi'), 'bad', 'x', 'tone-bad'],
  stopped: [t('Stopped', 'Đã dừng'), 'skip', 'stop'],
}[status]);

function leadPanel(run) {
  const mission = state.missions.get(run.missionId);
  const runs = mission ? runsOfMission(mission.id).filter((r) => LEADS.includes(r.kind)) : [run];
  const live = isLive(run);
  const asks = live && run.pendingPermission && !mission?.redoing;
  const [words, kind, sign, tone = ''] = asks ? [t('Waiting for your approval', 'Chờ bạn cho phép'), 'wait', 'shield', 'tone-warn'] : endedOf(run.status) || [t('Running', 'Đang chạy'), 'run', 'spinner', 'now'];
  const request = run.kind === 'followup' ? (mission?.requests || []).find((q) => q.id === run.requestId) : null;
  const verdict = run.kind === 'final' && mission?.verdict?.runId === run.id ? mission.verdict : null;
  const told = [
    run.kind === 'plan' && mission?.summary && part(t('Plan', 'Kế hoạch'), rich(mission.summary)),
    request && part(t('Your request', 'Bạn yêu cầu'), html`${rich(plainText(request.text))}${attachedFiles(request.files)}`),
    request?.summary && part(t('Leader response', 'Trưởng nhóm xử lý'), rich(request.summary)),
    verdict?.summary && part(t('Verdict', 'Kết luận'), rich(verdict.summary)),
    run.kind === 'report' && mission?.report && part(t('Summary', 'Tổng kết'), rich(mission.report)),
  ].filter(Boolean);
  return panel({
    label: purpose(run),
    head: html`<div class="dw-top"${wears(run.provider)}>
        <span class="face big">${glyph(run.provider)}${corner(kind, sign)}</span>
        <div class="dw-name">${missionLink(mission)}<h2>${purpose(run)}</h2><p class="small muted"><b class="${tone}">${words}</b> · ${fmtWhen(run.startedAt || run.createdAt)}</p></div>
        ${windowButtons()}
      </div>
      <div class="dw-acts"><span class="dw-who still" data-key="who">${glyph(run.provider)}<span class="clip">${modelWords(run)}</span></span><span class="grow"></span>
        ${live ? stopButton(run) : run.sessionId ? button(t('Open in terminal', 'Mở trong terminal'), 'open-run-terminal', { kind: 'ghost small', iconName: 'terminal', data: { run: run.id }, title: terminalOf(run) }) : ''}</div>`,
    notes: asks ? askNotice(run) : run.status === 'failed' && run.error ? notice({ tone: 'bad', flat: true, title: t('This run failed', 'Lượt này lỗi'), text: short(run.error, 600) }) : '',
    bar: runBar(runs, run, 'pick-plan', run),
    key: run.id,
    body: html`${told.length ? html`<div class="dw-text">${told}</div>` : ''}${why(run.reasons)}${runLog(run)}`,
  });
}

/** Empty when nothing is open, or when what was open is gone. */
export function drawer() {
  const task = ui.taskId ? state.tasks.get(ui.taskId) : null;
  const mission = task ? state.missions.get(task.missionId) : null;
  if (mission) return taskPanel(task, mission);
  const run = !ui.taskId && ui.planRunId ? state.runs.get(ui.planRunId) : null;
  return run ? leadPanel(run) : '';
}
