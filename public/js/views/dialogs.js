// What opens over the page: add a project, add a task, carry on a session, do a mission again, see changes,
// save a request as a template, and "are you sure".
import { attr, cls, html } from '../dom.js';
import { TIER, TIERS, fmtAgo, fmtBytes, fmtTokens, short } from '../format.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';
import { isOpenMission, state, tasksOf, ui } from '../store.js';
import { missionActs } from './acts.js';
import { notesForm, patchView } from './diff.js';
import { assignPair, button, notice, select, submit } from './parts.js';
import { HEAVY } from './project.js';
import { redoDialog } from './redo.js';

const head = (title, sub = '') => html`<header><div><h2 id="dialog-title">${title}</h2>${sub ? html`<p>${sub}</p>` : ''}</div>${button('', 'close-dialog', { kind: 'ghost small', iconName: 'x', title: t('Close', 'Đóng') })}</header>`;
const cancel = (label = t('Cancel', 'Huỷ')) => button(label, 'close-dialog', { kind: 'ghost', key: 'cancel' });

function confirm({ title, text, confirm: label, tone }) {
  const danger = tone === 'danger';
  return html`<div class="dialog confirm" role="alertdialog" aria-modal="true" aria-labelledby="dialog-title" aria-describedby="dialog-text">
    <div class="inner"><div class="confirm-head"><span class="${cls('confirm-sign', { danger })}">${icon(danger ? 'alert' : 'question')}</span><h2 id="dialog-title">${title}</h2></div><p id="dialog-text">${text}</p></div>
    <footer>${cancel()}${button(label || t('Confirm', 'Đồng ý'), 'confirm-dialog', { kind: danger ? 'danger' : 'primary', busyKey: 'confirm', key: 'yes' })}</footer>
  </div>`;
}

// ---------------------------------------------------------------- projects

/** Folders Claude Code already works in: one click fills in the path. */
function knownFolders() {
  const entry = ui.claude.projects;
  const list = (entry?.list || []).filter((p) => !p.workspaceId).slice(0, 8);
  if (!list.length) return entry?.loading ? html`<p class="small muted">${t('Finding projects previously opened in Claude Code…', 'Đang tìm các dự án bạn từng mở bằng Claude Code…')}</p>` : '';
  return html`<div class="field"><span>${t('Or pick a folder previously opened in Claude Code', 'Hoặc chọn thư mục bạn từng mở bằng Claude Code')}</span>
    <div class="known">${list.map((p) => html`<button type="button" class="item" data-key="kp-${p.path}" data-action="pick-known-project" data-path="${p.path}">${icon('folder', 'lead')}<span class="body"><span class="title">${p.name}</span><span class="sub path" title="${p.path}">${p.path}</span></span><span class="meta wide-only">${t(`${p.sessions} ${p.sessions === 1 ? 'session' : 'sessions'}`, `${p.sessions} phiên`)}, ${fmtAgo(p.lastUsed)}</span></button>`)}</div></div>`;
}

const addProject = (d) => html`<form class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-submit="save-workspace">
  ${head(t('Add project', 'Thêm dự án'), t('A project is a source code folder on this machine.', 'Dự án là một thư mục mã nguồn trên máy này.'))}
  <div class="inner">
    <div class="field"><label class="label" for="ws-path">${t('Folder', 'Thư mục')}</label><div class="with-button"><input class="input mono" name="path" id="ws-path" data-draft autofocus autocomplete="off" spellcheck="false" placeholder="${t('D:\\Code\\my-app', 'D:\\Code\\cua-hang')}" value="${d.path || ''}" />${button(t('Browse', 'Chọn'), 'pick-folder', { kind: 'secondary', iconName: 'folder', busyKey: 'pick-folder' })}</div></div>
    ${knownFolders()}
    <label class="field"><span>${t('Display name', 'Tên hiển thị')}</span><input class="input" name="name" data-draft autocomplete="off" placeholder="${t('Leave blank to use folder name', 'Để trống thì lấy tên thư mục')}" /></label>
    <p class="small muted">${t('The team works in an isolated copy so your open files stay untouched. When done, changes land in the project folder uncommitted for you to review and commit. Configurable in project settings.', 'Đội làm trong một bản sao riêng nên không đụng tệp bạn đang mở. Xong thì thay đổi vào thư mục dự án ở dạng chưa commit, bạn xem rồi tự commit. Đổi được trong phần cài đặt của dự án.')}</p>
  </div>
  <footer>${cancel()}${submit(t('Add project', 'Thêm dự án'), { iconName: 'plus', busyKey: 'save-workspace' })}</footer>
</form>`;

/** Carry on a session Claude Code already has: what to do next, on which model, and what rereading it costs. */
function continueSession({ workspaceId, session: s }) {
  const heavy = (s.context || 0) > HEAVY;
  const tools = { full: t('full', 'đầy đủ'), lean: t('lean', 'gọn') }[state.settings.run.toolset] || t('auto', 'tự động');
  return html`<form class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-submit="submit-continue-session" data-workspace="${workspaceId}" data-session="${s.id}">
    ${head(t('Continue Claude Code session', 'Làm tiếp một phiên Claude Code'), html`${short(s.title, 110)}<br /><span class="small">${[s.model, fmtAgo(s.updatedAt), fmtBytes(s.bytes)].filter(Boolean).join(', ')}</span>`)}
    <div class="inner">
      ${notice({
        tone: heavy ? 'warn' : '',
        flat: true,
        text: t(
          `This session holds about ${fmtTokens(s.context || 0)} context tokens, reread on every agent step.${heavy ? ' That is quite large: if the new work does not need prior context, starting fresh is much cheaper.' : ''}`,
          `Phiên này giữ khoảng ${fmtTokens(s.context || 0)} token ngữ cảnh, và mỗi bước của agent đều đọc lại chừng đó.${heavy ? ' Con số này lớn: nếu việc mới không cần những gì phiên đã biết thì giao việc mới sẽ rẻ hơn nhiều lần.' : ''}`,
        ),
      })}
      <label class="field"><span>${t('What to do next', 'Việc cần làm tiếp')}</span><textarea class="textarea" name="text" rows="4" data-draft autofocus placeholder="${t('Write as if replying directly in that session.', 'Viết như bạn nhắn tiếp trong phiên đó.')}"></textarea></label>
      <div class="field"><span>Model</span>${assignPair(s.provider ? `${s.provider}:${s.model}` : 'auto', { first: null, only: s.provider, effortFirst: t('Default effort', 'Suy nghĩ mặc định') })}<small>${t('Same provider as the original session.', 'Cùng nhà cung cấp với phiên gốc.')}</small></div>
      <div class="field"><span>${t('Tools', 'Công cụ')}</span>${select('toolset', [{ value: '', label: t(`Use defaults (${tools})`, `Theo cài đặt (${tools})`) }, { value: 'lean', label: t('Lean: six core tools', 'Gọn: sáu công cụ lõi') }, { value: 'full', label: t('Full: MCP, skills, plugins as in original', 'Đầy đủ: MCP, skill, plugin như phiên gốc') }], '', { klass: 'wide', label: t('Tools', 'Công cụ') })}</div>
      <p class="small muted">${t(
        `Workboard forks a copy of the session so the original stays intact and usable. Work runs directly in the project folder without branching, matching where the session ran.${s.active ? ' This session appears to be open elsewhere.' : ''}`,
        `Workboard làm trên một bản sao của phiên, nên phiên gốc giữ nguyên và bạn vẫn mở nó như cũ. Việc chạy ngay trong thư mục dự án, không tách nhánh, vì phiên đó làm ở đó.${s.active ? ' Phiên này có vẻ đang mở ở nơi khác.' : ''}`,
      )}</p>
    </div>
    <footer>${cancel()}${submit(t('Continue', 'Làm tiếp'), { iconName: 'play', busyKey: 'continue-session' })}</footer>
  </form>`;
}

// ---------------------------------------------------------------- tasks

/** @param after  the task the new one comes after, when it was added from that one */
function addTask({ missionId, after }) {
  const others = tasksOf(missionId);
  const roles = Object.entries(state.roles).map(([value, r]) => ({ value, label: r.label }));
  return html`<form class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-submit="save-new-task" data-mission="${missionId}">
    ${head(after ? t('Add follow-up task', 'Thêm việc nối sau') : t('Add task', 'Thêm việc'), after ? html`${t('Runs after', 'Chạy khi')} «${short(state.tasks.get(after)?.title || '', 80)}»${t(' finishes', ' xong')}` : state.missions.get(missionId)?.title)}
    <div class="inner">
      <label class="field"><span>${t('Task title', 'Tên việc')}</span><input class="input" name="title" data-draft autofocus autocomplete="off" /></label>
      <label class="field"><span>${t('Instructions', 'Yêu cầu chi tiết')}</span><textarea class="textarea" name="brief" rows="6" data-draft placeholder="${t('What to do, which files, what not to touch, how to verify.', 'Làm gì, ở tệp nào, không được đụng gì, kiểm tra thế nào.')}"></textarea></label>
      <div class="pair">
        <div class="field"><span>${t('Task type', 'Loại việc')}</span>${select('role', roles, 'build', { klass: 'wide', label: t('Task type', 'Loại việc') })}</div>
        <div class="field"><span>${t('Difficulty', 'Độ khó')}</span>${select('tier', TIERS.map((value) => ({ value, label: TIER[value] })), 'medium', { klass: 'wide', label: t('Difficulty', 'Độ khó') })}</div>
      </div>
      <div class="field"><span>${t('Assignee', 'Người làm')}</span>${assignPair('auto', { first: t('Auto', 'Tự động'), effortFirst: t('Default effort', 'Suy nghĩ mặc định') })}</div>
      ${others.length ? html`<div class="field"><span>${t('Run only after these tasks finish', 'Chỉ chạy khi các việc này đã xong')}</span><div class="ticks">${others.map((item) => html`<label class="check"><input type="checkbox" name="dep" value="${item.id}" data-draft${attr('checked', item.id === after)} /><span>${item.title}</span></label>`)}</div></div>` : ''}
    </div>
    <footer>${cancel()}${submit(t('Add task', 'Thêm việc'), { iconName: 'plus', busyKey: 'save-task' })}</footer>
  </form>`;
}

// ---------------------------------------------------------------- changes

function missionDiff({ missionId }) {
  const mission = state.missions.get(missionId);
  if (!mission) return '';
  const wt = mission.worktree;
  const key = `mission:${mission.id}`;
  const diff = ui.diff.get(key);
  // Remarks become a message to the team, so the mission must still take messages.
  const notes = isOpenMission(mission) && tasksOf(mission.id).length > 0 && ['running', 'attention', 'paused', 'review', 'done'].includes(mission.status);
  const { first } = missionActs(mission);
  const accept = mission.status === 'review' ? first : null;
  const against = !wt
    ? ''
    : wt.direct
      ? t(
          `Compared to the project folder when the team started, including your uncommitted changes at the time. ${wt.parked ? 'These changes are already in the project folder.' : 'Nothing has been written to the project folder yet.'}`,
          `So với thư mục dự án lúc đội bắt đầu, gồm cả những gì bạn chưa commit khi đó. ${wt.parked ? 'Các thay đổi này đã nằm trong thư mục dự án.' : 'Chưa có gì được ghi vào thư mục dự án.'}`,
        )
      : t(
          `Compared to ${wt.line ? 'line branch' : 'branch'} ${wt.baseBranch} ${wt.merged ? 'right before accepting this result' : 'when the mission started'}.`,
          `So với ${wt.line ? 'nhánh của luồng' : 'nhánh'} ${wt.baseBranch} ${wt.merged ? 'ngay trước khi nhận kết quả này' : 'lúc nhiệm vụ bắt đầu'}.`,
        );
  return html`<div class="dialog wide" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-key="diff-${key}">
    ${head(t('Changes', 'Thay đổi'), html`<span class="clip">${mission.title}</span>${against ? html`<span class="small">${against}</span>` : ''}`)}
    <div class="inner">
      ${diff?.pending ? notice({ tone: 'warn', flat: true, text: t(`${diff.pending} ${diff.pending === 1 ? 'task has' : 'tasks have'} unmerged changes (awaiting approval, blocked, or failed) and ${diff.pending === 1 ? 'is' : 'are'} not shown here.`, `Còn ${diff.pending} việc có thay đổi chưa gộp (đang chờ duyệt, bị vướng hoặc lỗi), nên chưa có ở đây.`) }) : ''}
      ${patchView(diff, { notes: notes ? key : null, key })}
      ${notes && diff?.patch ? notesForm(key, { to: t('the leader', 'trưởng nhóm') }) : ''}
    </div>
    <footer>${button(t('Reload', 'Tải lại'), 'reload-diff', { kind: 'ghost', iconName: 'retry', data: { key } })}<span class="grow"></span>${cancel(t('Close', 'Đóng'))}${accept ? button(accept.label, accept.action, { kind: 'primary', iconName: accept.iconName, data: { mission: mission.id }, busyKey: accept.busyKey, title: accept.title }) : ''}</footer>
  </div>`;
}

/** Everything a line of work holds on its own branch that the user's branch does not have yet. */
function lineDiff({ threadId }) {
  const thread = state.threads.get(threadId);
  if (!thread) return '';
  const key = `thread:${thread.id}`;
  const diff = ui.diff.get(key);
  const base = thread.base?.branch || t('your branch', 'nhánh của bạn');
  const has = Boolean(diff?.files?.length);
  const data = { thread: thread.id };
  return html`<div class="dialog wide" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-key="diff-${key}">
    ${head(t('Line changes', 'Thay đổi của luồng'), html`<span class="clip">${thread.title}</span><span class="small">${t(`Everything accepted on branch ${thread.branch} that ${base} does not have yet.`, `Mọi thứ luồng đã nhận trên nhánh ${thread.branch} mà ${base} chưa có.`)}</span>`)}
    <div class="inner">
      ${diff?.pending ? notice({ tone: 'warn', flat: true, text: t(`${diff.pending} ${diff.pending === 1 ? 'mission' : 'missions'} in this line ${diff.pending === 1 ? 'has' : 'have'} not been accepted into this branch yet and ${diff.pending === 1 ? 'is' : 'are'} not shown here.`, `Còn ${diff.pending} nhiệm vụ của luồng chưa được nhận vào nhánh này, nên chưa có ở đây.`) }) : ''}
      ${thread.mergedAt && diff && !has ? notice({ tone: 'ok', flat: true, text: t(`Everything in this line is already in ${base}.`, `Mọi thứ của luồng đã nằm trong ${base}.`) }) : ''}
      ${patchView(diff, { key })}
    </div>
    <footer>${button(t('Reload', 'Tải lại'), 'reload-diff', { kind: 'ghost', iconName: 'retry', data: { key } })}<span class="grow"></span>${cancel(t('Close', 'Đóng'))}
      ${has ? button(thread.pr ? t('Push again to origin', 'Đẩy lại lên origin') : t('Create pull request', 'Tạo pull request'), 'ask-pr-thread', { iconName: 'pr', data, title: t(`Push branch ${thread.branch} to origin`, `Đẩy nhánh ${thread.branch} lên origin`) }) : ''}
      ${has ? button(t(`Merge into ${base}`, `Gộp vào ${base}`), 'ask-merge-thread', { kind: 'primary', iconName: 'merge', data }) : ''}</footer>
  </div>`;
}

// ---------------------------------------------------------------- templates

/** Requests that come back again and again, saved with the options they are given with. */
function templates({ text }) {
  const list = state.settings.templates || [];
  return html`<form class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-submit="save-template">
    ${head(t('Request templates', 'Mẫu yêu cầu'), t('Templates also save the current composer options.', 'Mẫu giữ cả các lựa chọn đang đặt ở ô giao việc.'))}
    <div class="inner">
      <label class="field"><span>${t('Template name', 'Tên mẫu')}</span><input class="input" name="name" data-draft autofocus autocomplete="off" placeholder="${t('E.g., Bug fix with tests', 'Ví dụ: Sửa lỗi kèm test')}" /></label>
      <label class="field"><span>${t('Content', 'Nội dung')}</span><textarea class="textarea" name="text" rows="5" data-draft placeholder="${t('The recurring part of your request. Add request-specific details when using the template.', 'Phần lặp lại của yêu cầu. Khi dùng mẫu, bạn viết tiếp phần riêng của lần đó.')}">${text || ''}</textarea></label>
      ${list.length
        ? html`<div class="field"><span>${t('Saved', 'Đã lưu')}</span><ul class="known">${list.map((tpl) => html`<li class="item" data-key="tpl-${tpl.id}"><span class="body"><span class="title">${tpl.name}</span><span class="sub">${short(tpl.text.replace(/\s+/g, ' '), 120)}</span></span>${button('', 'remove-template', { kind: 'ghost small', iconName: 'trash', data: { template: tpl.id }, title: t('Delete this template', 'Xoá mẫu này') })}</li>`)}</ul></div>`
        : ''}
    </div>
    <footer>${cancel(t('Close', 'Đóng'))}${submit(t('Save template', 'Lưu mẫu'), { iconName: 'plus', busyKey: 'settings' })}</footer>
  </form>`;
}

const VIEWS = { confirm, 'add-workspace': addProject, 'add-task': addTask, 'continue-session': continueSession, diff: missionDiff, 'thread-diff': lineDiff, templates, redo: redoDialog };
/** Those a click beside them may close: nothing is typed there that could be lost. */
const LIGHT = ['confirm', 'diff', 'thread-diff'];

export function dialogs() {
  const d = ui.dialog;
  const view = d && VIEWS[d.type]?.(d);
  return view ? html`<div class="overlay" data-key="overlay" data-leave="200"${LIGHT.includes(d.type) ? html` data-action="overlay-click"` : ''}>${view}</div>` : '';
}

