// What waits for the user, as rows with what one is most likely to do about it right there. The same
// rows stand on the home page and on a project's own page; the bell in the top bar has the short form.
import { cls, html } from '../dom.js';
import { commandOf, fmtAgo } from '../format.js';
import { t } from '../i18n.js';
import { state, ui } from '../store.js';
import { connectLink } from './accounts.js';
import { button, mark } from './parts.js';

const l = (en, vi) => ({ toString: () => t(en, vi) });

/** Why something waits for the user: [in words, tone, sign]. */
export const WAITS = {
  permission: [l('Approve command', 'Duyệt lệnh'), 'warn', 'shield'],
  question: [l('Agent asks', 'Agent hỏi'), 'warn', 'question'],
  stall: [l('Agent stalled', 'Agent im lặng lâu'), 'warn', 'clock'],
  conflict: [l('Merge conflict', 'Đụng nhau khi gộp'), 'warn', 'merge'],
  rejected: [l('Leader rejected', 'Trưởng nhóm chưa duyệt'), 'warn', 'bang'],
  blocked: [l('Blocked', 'Bị vướng'), 'warn', 'bang'],
  limit: [l('Waiting on provider', 'Chờ nhà cung cấp'), 'warn', 'clock'],
  failed: [l('Failed', 'Lỗi'), 'bad', 'x'],
  review: [l('Needs review', 'Chờ duyệt'), 'warn', 'flag'],
  slow: [l('Check timed out', 'Kiểm quá giờ'), 'warn', 'clock'],
  merge: [l('Review result', 'Xem kết quả'), 'warn', 'flag'],
  plan: [l('No plan yet', 'Chưa có kế hoạch'), 'warn', 'bang'],
  start: [l('Ready to start', 'Chờ bạn cho chạy'), 'idle', 'play'],
};

/** The two things one is most likely to do about it, right here; the title opens the rest. */
function acts(a) {
  const at = { mission: a.mission.id, task: a.task?.id || '', run: a.run?.id || '' };
  const open = (label, kind = 'secondary', data = {}) => button(label, 'open-attention', { kind: `small ${kind}`, data: { ...at, ...data } });
  const { worktree } = a.mission;
  if (a.kind === 'permission') {
    const request = a.run.pendingPermission.requestId;
    const say = (label, allow, kind) => button(label, 'permission', { kind: `small ${kind}`, data: { run: a.run.id, request, allow }, busyKey: `perm:${request}` });
    return [say(t('Allow', 'Cho phép'), 1, 'secondary'), say(t('Deny', 'Từ chối'), 0, 'ghost')];
  }
  if (a.kind === 'stall') return [open(t('View log', 'Xem diễn biến'), 'secondary', { tab: 'log' }), button(t('Stop run', 'Dừng lượt chạy'), 'stop-run', { kind: 'small ghost', data: { run: a.run.id }, busyKey: `stop:${a.run.id}` })];
  if (a.kind === 'conflict' && !a.task && a.mission.mergeConflict) return [open(t('View conflict', 'Xem xung đột'), 'secondary'), button(t('Have agent merge', 'Giao agent gộp'), 'resolve-mission-merge', { kind: 'small ghost', data: at, busyKey: `merge-resolve:${a.mission.id}` })];
  if (a.kind === 'review') return [open(t('View changes', 'Xem thay đổi'), 'secondary', { tab: 'diff' }), button(t('Approve', 'Duyệt'), 'approve-task', { kind: 'small ghost', data: { task: a.task.id }, busyKey: `task:${a.task.id}` })];
  if (a.kind === 'merge' && worktree && !worktree.direct) return [button(t('View changes', 'Xem thay đổi'), 'open-mission-diff', { kind: 'small secondary', data: at }), button(worktree.line ? t('Accept into line', 'Nhận vào luồng') : t('Merge', 'Gộp'), 'ask-merge-mission', { kind: 'small ghost', data: at })];
  if (a.kind === 'failed' && a.task) return [open(t('View error', 'Xem lỗi')), button(t('Retry', 'Chạy lại'), 'retry-task', { kind: 'small ghost', data: { task: a.task.id }, busyKey: `task:${a.task.id}` })];
  if (a.kind === 'slow') return [open(t('View', 'Xem')), button(t('Re-run check', 'Chạy lại lệnh'), 'verify-mission', { kind: 'small ghost', data: at, busyKey: `verify:${a.mission.id}` })];
  if (a.kind === 'start') return [button(t('Start', 'Bắt đầu'), 'start-mission', { kind: 'small secondary', data: at, busyKey: `mission:${a.mission.id}` }), open(t('View plan', 'Xem kế hoạch'), 'ghost')];
  if (a.on && !a.on.provider) return [connectLink(t('Connect', 'Kết nối'), 'btn small secondary'), open(t('View', 'Xem'), 'ghost')];
  return [open(a.kind === 'question' ? t('Reply', 'Trả lời') : t('View', 'Xem'))];
}

/** @param where  what the row says about its place: the project on the home page, the mission on a project's page */
function askRow(a, where) {
  const [word, tone, sign] = WAITS[a.kind];
  return html`<li class="ask" data-key="ask-${a.key}">${mark(tone, sign, { big: true })}
    <div class="ask-text"><p class="ask-what"><span class="muted">${word}:</span> <button type="button" class="ask-title clip" data-action="open-attention" data-mission="${a.mission.id}" data-task="${a.task?.id || ''}" data-run="${a.run?.id || ''}">${a.task?.title || a.mission.title}</button></p>
      <p class="ask-why clip small muted" title="${a.text}">${a.kind === 'permission' ? html`<code>${commandOf(a.text)}</code>` : a.text}</p></div>
    <p class="ask-where small muted"><span class="clip" title="${where(a)}">${where(a)}</span><span>${fmtAgo(a.at)}</span></p>
    <div class="ask-acts">${acts(a)}</div></li>`;
}

const SHOWN = 4;
const projectOf = (a) => state.workspaces.get(a.mission.workspaceId)?.name || '';
export const missionTitle = (a) => (a.task ? a.mission.title : '');

/** @param part  the name under which "show them all" is remembered */
export function asksBlock(items, part, where = projectOf) {
  if (!items.length) return '';
  const all = ui.open.has(part);
  return html`<ul class="${cls('block asks')}" data-key="asks">
    ${items.slice(0, all ? 60 : SHOWN).map((a) => askRow(a, where))}
    ${items.length > SHOWN ? html`<li class="ask-more" data-key="ask-more">${button(all ? t('Collapse', 'Thu gọn') : t(`Show all ${items.length} items needing you`, `Xem cả ${items.length} việc cần bạn`), 'open-part', { kind: 'ghost small', data: { part } })}</li>` : ''}
  </ul>`;
}
