// What opens over the page: add a project, add a task, carry on a session, do a mission again, see changes,
// save a request as a template, and "are you sure".
import { attr, cls, html } from '../dom.js';
import { TIER, TIERS, fmtAgo, fmtBytes, fmtTokens, short } from '../format.js';
import { icon } from '../icons.js';
import { isOpenMission, state, tasksOf, ui } from '../store.js';
import { missionActs } from './acts.js';
import { notesForm, patchView } from './diff.js';
import { assignPair, button, notice, select, submit } from './parts.js';
import { HEAVY } from './project.js';
import { redoDialog } from './redo.js';

const head = (title, sub = '') => html`<header><div><h2 id="dialog-title">${title}</h2>${sub ? html`<p>${sub}</p>` : ''}</div>${button('', 'close-dialog', { kind: 'ghost small', iconName: 'x', title: 'Đóng' })}</header>`;
const cancel = (label = 'Huỷ') => button(label, 'close-dialog', { kind: 'ghost', key: 'cancel' });

function confirm({ title, text, confirm: label, tone }) {
  const danger = tone === 'danger';
  return html`<div class="dialog confirm" role="alertdialog" aria-modal="true" aria-labelledby="dialog-title" aria-describedby="dialog-text">
    <div class="inner"><div class="confirm-head"><span class="${cls('confirm-sign', { danger })}">${icon(danger ? 'alert' : 'question')}</span><h2 id="dialog-title">${title}</h2></div><p id="dialog-text">${text}</p></div>
    <footer>${cancel()}${button(label || 'Đồng ý', 'confirm-dialog', { kind: danger ? 'danger' : 'primary', busyKey: 'confirm', key: 'yes' })}</footer>
  </div>`;
}

// ---------------------------------------------------------------- projects

/** Folders Claude Code already works in: one click fills in the path. */
function knownFolders() {
  const entry = ui.claude.projects;
  const list = (entry?.list || []).filter((p) => !p.workspaceId).slice(0, 8);
  if (!list.length) return entry?.loading ? html`<p class="small muted">Đang tìm các dự án bạn từng mở bằng Claude Code…</p>` : '';
  return html`<div class="field"><span>Hoặc chọn thư mục bạn từng mở bằng Claude Code</span>
    <div class="known">${list.map((p) => html`<button type="button" class="item" data-key="kp-${p.path}" data-action="pick-known-project" data-path="${p.path}">${icon('folder', 'lead')}<span class="body"><span class="title">${p.name}</span><span class="sub path" title="${p.path}">${p.path}</span></span><span class="meta wide-only">${p.sessions} phiên, ${fmtAgo(p.lastUsed)}</span></button>`)}</div></div>`;
}

const addProject = (d) => html`<form class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-submit="save-workspace">
  ${head('Thêm dự án', 'Dự án là một thư mục mã nguồn trên máy này.')}
  <div class="inner">
    <div class="field"><label class="label" for="ws-path">Thư mục</label><div class="with-button"><input class="input mono" name="path" id="ws-path" data-draft autofocus autocomplete="off" spellcheck="false" placeholder="D:\\Code\\cua-hang" value="${d.path || ''}" />${button('Chọn', 'pick-folder', { kind: 'secondary', iconName: 'folder', busyKey: 'pick-folder' })}</div></div>
    ${knownFolders()}
    <label class="field"><span>Tên hiển thị</span><input class="input" name="name" data-draft autocomplete="off" placeholder="Để trống thì lấy tên thư mục" /></label>
    <p class="small muted">Đội làm trong một bản sao riêng nên không đụng tệp bạn đang mở. Xong thì thay đổi vào thư mục dự án ở dạng chưa commit, bạn xem rồi tự commit. Đổi được trong phần cài đặt của dự án.</p>
  </div>
  <footer>${cancel()}${submit('Thêm dự án', { iconName: 'plus', busyKey: 'save-workspace' })}</footer>
</form>`;

/** Carry on a session Claude Code already has: what to do next, on which model, and what rereading it costs. */
function continueSession({ workspaceId, session: s }) {
  const heavy = (s.context || 0) > HEAVY;
  const tools = { full: 'đầy đủ', lean: 'gọn' }[state.settings.run.toolset] || 'tự động';
  return html`<form class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-submit="submit-continue-session" data-workspace="${workspaceId}" data-session="${s.id}">
    ${head('Làm tiếp một phiên Claude Code', html`${short(s.title, 110)}<br /><span class="small">${[s.model, fmtAgo(s.updatedAt), fmtBytes(s.bytes)].filter(Boolean).join(', ')}</span>`)}
    <div class="inner">
      ${notice({
        tone: heavy ? 'warn' : '',
        flat: true,
        text: `Phiên này giữ khoảng ${fmtTokens(s.context || 0)} token ngữ cảnh, và mỗi bước của agent đều đọc lại chừng đó.${heavy ? ' Con số này lớn: nếu việc mới không cần những gì phiên đã biết thì giao việc mới sẽ rẻ hơn nhiều lần.' : ''}`,
      })}
      <label class="field"><span>Việc cần làm tiếp</span><textarea class="textarea" name="text" rows="4" data-draft autofocus placeholder="Viết như bạn nhắn tiếp trong phiên đó."></textarea></label>
      <div class="field"><span>Model</span>${assignPair(s.provider ? `${s.provider}:${s.model}` : 'auto', { first: null, only: s.provider, effortFirst: 'Suy nghĩ mặc định' })}<small>Cùng nhà cung cấp với phiên gốc.</small></div>
      <div class="field"><span>Công cụ</span>${select('toolset', [{ value: '', label: `Theo cài đặt (${tools})` }, { value: 'lean', label: 'Gọn: sáu công cụ lõi' }, { value: 'full', label: 'Đầy đủ: MCP, skill, plugin như phiên gốc' }], '', { klass: 'wide', label: 'Công cụ' })}</div>
      <p class="small muted">Workboard làm trên một bản sao của phiên, nên phiên gốc giữ nguyên và bạn vẫn mở nó như cũ. Việc chạy ngay trong thư mục dự án, không tách nhánh, vì phiên đó làm ở đó.${s.active ? ' Phiên này có vẻ đang mở ở nơi khác.' : ''}</p>
    </div>
    <footer>${cancel()}${submit('Làm tiếp', { iconName: 'play', busyKey: 'continue-session' })}</footer>
  </form>`;
}

// ---------------------------------------------------------------- tasks

/** @param after  the task the new one comes after, when it was added from that one */
function addTask({ missionId, after }) {
  const others = tasksOf(missionId);
  const roles = Object.entries(state.roles).map(([value, r]) => ({ value, label: r.label }));
  return html`<form class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-submit="save-new-task" data-mission="${missionId}">
    ${head(after ? 'Thêm việc nối sau' : 'Thêm việc', after ? html`Chạy khi «${short(state.tasks.get(after)?.title || '', 80)}» xong` : state.missions.get(missionId)?.title)}
    <div class="inner">
      <label class="field"><span>Tên việc</span><input class="input" name="title" data-draft autofocus autocomplete="off" /></label>
      <label class="field"><span>Yêu cầu chi tiết</span><textarea class="textarea" name="brief" rows="6" data-draft placeholder="Làm gì, ở tệp nào, không được đụng gì, kiểm tra thế nào."></textarea></label>
      <div class="pair">
        <div class="field"><span>Loại việc</span>${select('role', roles, 'build', { klass: 'wide', label: 'Loại việc' })}</div>
        <div class="field"><span>Độ khó</span>${select('tier', TIERS.map((value) => ({ value, label: TIER[value] })), 'medium', { klass: 'wide', label: 'Độ khó' })}</div>
      </div>
      <div class="field"><span>Người làm</span>${assignPair('auto', { first: 'Tự động', effortFirst: 'Suy nghĩ mặc định' })}</div>
      ${others.length ? html`<div class="field"><span>Chỉ chạy khi các việc này đã xong</span><div class="ticks">${others.map((t) => html`<label class="check"><input type="checkbox" name="dep" value="${t.id}" data-draft${attr('checked', t.id === after)} /><span>${t.title}</span></label>`)}</div></div>` : ''}
    </div>
    <footer>${cancel()}${submit('Thêm việc', { iconName: 'plus', busyKey: 'save-task' })}</footer>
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
      ? `So với thư mục dự án lúc đội bắt đầu, gồm cả những gì bạn chưa commit khi đó. ${wt.parked ? 'Các thay đổi này đã nằm trong thư mục dự án.' : 'Chưa có gì được ghi vào thư mục dự án.'}`
      : `So với ${wt.line ? 'nhánh của luồng' : 'nhánh'} ${wt.baseBranch} ${wt.merged ? 'ngay trước khi nhận kết quả này' : 'lúc nhiệm vụ bắt đầu'}.`;
  return html`<div class="dialog wide" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-key="diff-${key}">
    ${head('Thay đổi', html`<span class="clip">${mission.title}</span>${against ? html`<span class="small">${against}</span>` : ''}`)}
    <div class="inner">
      ${diff?.pending ? notice({ tone: 'warn', flat: true, text: `Còn ${diff.pending} việc có thay đổi chưa gộp (đang chờ duyệt, bị vướng hoặc lỗi), nên chưa có ở đây.` }) : ''}
      ${patchView(diff, { notes: notes ? key : null, key })}
      ${notes && diff?.patch ? notesForm(key, { to: 'trưởng nhóm' }) : ''}
    </div>
    <footer>${button('Tải lại', 'reload-diff', { kind: 'ghost', iconName: 'retry', data: { key } })}<span class="grow"></span>${cancel('Đóng')}${accept ? button(accept.label, accept.action, { kind: 'primary', iconName: accept.iconName, data: { mission: mission.id }, busyKey: accept.busyKey, title: accept.title }) : ''}</footer>
  </div>`;
}

/** Everything a line of work holds on its own branch that the user's branch does not have yet. */
function lineDiff({ threadId }) {
  const thread = state.threads.get(threadId);
  if (!thread) return '';
  const key = `thread:${thread.id}`;
  const diff = ui.diff.get(key);
  const base = thread.base?.branch || 'nhánh của bạn';
  const has = Boolean(diff?.files?.length);
  const data = { thread: thread.id };
  return html`<div class="dialog wide" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-key="diff-${key}">
    ${head('Thay đổi của luồng', html`<span class="clip">${thread.title}</span><span class="small">Mọi thứ luồng đã nhận trên nhánh ${thread.branch} mà ${base} chưa có.</span>`)}
    <div class="inner">
      ${diff?.pending ? notice({ tone: 'warn', flat: true, text: `Còn ${diff.pending} nhiệm vụ của luồng chưa được nhận vào nhánh này, nên chưa có ở đây.` }) : ''}
      ${thread.mergedAt && diff && !has ? notice({ tone: 'ok', flat: true, text: `Mọi thứ của luồng đã nằm trong ${base}.` }) : ''}
      ${patchView(diff, { key })}
    </div>
    <footer>${button('Tải lại', 'reload-diff', { kind: 'ghost', iconName: 'retry', data: { key } })}<span class="grow"></span>${cancel('Đóng')}
      ${has ? button(thread.pr ? 'Đẩy lại lên origin' : 'Tạo pull request', 'ask-pr-thread', { iconName: 'pr', data, title: `Đẩy nhánh ${thread.branch} lên origin` }) : ''}
      ${has ? button(`Gộp vào ${base}`, 'ask-merge-thread', { kind: 'primary', iconName: 'merge', data }) : ''}</footer>
  </div>`;
}

// ---------------------------------------------------------------- templates

/** Requests that come back again and again, saved with the options they are given with. */
function templates({ text }) {
  const list = state.settings.templates || [];
  return html`<form class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" data-submit="save-template">
    ${head('Mẫu yêu cầu', 'Mẫu giữ cả các lựa chọn đang đặt ở ô giao việc.')}
    <div class="inner">
      <label class="field"><span>Tên mẫu</span><input class="input" name="name" data-draft autofocus autocomplete="off" placeholder="Ví dụ: Sửa lỗi kèm test" /></label>
      <label class="field"><span>Nội dung</span><textarea class="textarea" name="text" rows="5" data-draft placeholder="Phần lặp lại của yêu cầu. Khi dùng mẫu, bạn viết tiếp phần riêng của lần đó.">${text || ''}</textarea></label>
      ${list.length
        ? html`<div class="field"><span>Đã lưu</span><ul class="known">${list.map((t) => html`<li class="item" data-key="tpl-${t.id}"><span class="body"><span class="title">${t.name}</span><span class="sub">${short(t.text.replace(/\s+/g, ' '), 120)}</span></span>${button('', 'remove-template', { kind: 'ghost small', iconName: 'trash', data: { template: t.id }, title: 'Xoá mẫu này' })}</li>`)}</ul></div>`
        : ''}
    </div>
    <footer>${cancel('Đóng')}${submit('Lưu mẫu', { iconName: 'plus', busyKey: 'settings' })}</footer>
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

