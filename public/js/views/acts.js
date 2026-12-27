// What can be done with a mission in the state it is in. Its own page and its row in a list show the
// likeliest as buttons and keep the rest behind three dots: one list for all of them.
import { html } from '../dom.js';
import { REVIEW } from '../format.js';
import { icon } from '../icons.js';
import { isClosed, isLive, leaderAsks, redoChoices, runsOfMission, state, tasksOf } from '../store.js';
import { button, menu, missionLine, option } from './parts.js';

/** Files the mission put into the project folder that are not committed yet. */
const inFolder = (mission) => {
  const wt = mission.worktree;
  const d = wt?.parked && !wt.removed ? wt.delivered : null;
  if (!d || d.commit || d.undone) return [];
  return d.all?.length ? d.all : d.files || [];
};
const branchNow = (mission) => state.workspaces.get(mission.workspaceId)?.repo?.branch || 'nhánh đang mở';

/** Whether there is anything to show as changes. */
export const hasDiff = (mission) =>
  !['draft', 'planning', 'planned', 'discarded'].includes(mission.status) && (Boolean(mission.worktree) || tasksOf(mission.id).some((t) => t.changedFiles?.length));

const LINE = null;

/**
 * @returns { first, more }: the one thing to do next, or null; and the rest in the order of a menu, with
 *   null where a line belongs. Each one: { label, action, iconName, kind, title, hint, danger, busyKey, data }
 */
export function missionActs(mission) {
  const id = mission.id;
  const tasks = tasksOf(id);
  const live = runsOfMission(id).some(isLive);
  const wt = mission.worktree;
  const act = (label, action, iconName, rest = {}) => ({ label, action, iconName, busyKey: `mission:${id}`, ...rest });
  const more = [];
  let first = null;
  if (mission.redoing) return { first, more };

  const halt = () => {
    if (live) more.push(act('Dừng hết ngay', 'stop-mission', 'stop', { hint: 'Dừng cả những lượt đang chạy dở' }));
  };
  switch (mission.status) {
    case 'draft':
      // One that waits for a provider is planned by itself: a click could not make it sooner.
      if (!mission.planWait) first = act('Lập kế hoạch', 'plan-mission', 'layers', { kind: 'primary' });
      if (tasks.length) more.push(act('Bắt đầu với các việc đang có', 'start-mission', 'play'));
      break;
    case 'planning':
      first = act('Dừng lập kế hoạch', 'stop-mission', 'stop');
      break;
    case 'planned':
      if (!mission.starting) first = act('Bắt đầu', 'start-mission', 'play', { kind: 'primary' });
      break;
    case 'running':
    case 'attention':
      first = act('Tạm dừng', 'pause-mission', 'pause', { title: 'Việc đang chạy sẽ chạy nốt, việc mới chưa bắt đầu' });
      halt();
      break;
    case 'paused':
      if (!mission.starting) first = act('Tiếp tục', 'start-mission', 'play', { kind: 'primary' });
      halt();
      break;
    case 'checking':
      first = act('Dừng soát', 'stop-mission', 'stop', { title: 'Dừng lượt soát của trưởng nhóm và giao kết quả như đang có' });
      break;
    case 'review':
      if (!wt) break;
      if (wt.direct) {
        // Held back from the project folder (a check failed, the leader is not satisfied, the folder moved): the user decides.
        first = act('Đưa vào thư mục dự án', 'deliver-mission', 'merge', { kind: 'primary', title: 'Ghi các thay đổi vào thư mục dự án, không commit. Tệp nào không còn đúng như lúc đội gộp thì không ghi gì cả.' });
        break;
      }
      if (wt.line) first = act('Nhận vào luồng', 'ask-merge-mission', 'merge', { kind: 'primary', title: `Đưa kết quả vào nhánh của luồng (${wt.baseBranch}). Nhánh của bạn chưa đổi.` });
      else {
        first = act(`Gộp vào ${wt.baseBranch || 'nhánh gốc'}`, 'ask-merge-mission', 'merge', { kind: 'primary' });
        // A mission of a line with a branch of its own is published with the line, not by itself.
        more.push(act(mission.pr ? 'Đẩy lại lên origin' : 'Tạo pull request', 'ask-pr-mission', 'pr', { busyKey: `pr:${id}`, hint: `Đẩy nhánh ${wt.branch} lên origin. Nhiệm vụ vẫn mở để sửa tiếp.` }));
      }
      more.push(act('Giữ nhánh, đóng nhiệm vụ', 'keep-mission', 'branch', { hint: `Bạn tự gộp nhánh ${wt.branch}` }));
      break;
    case 'done': {
      const files = inFolder(mission);
      if (!files.length) break;
      // A folder without git has nothing to commit into.
      if (!wt.repo) first = act(`Commit lên ${branchNow(mission)}`, 'ask-commit-mission', 'check', { title: `Commit đúng ${files.length} tệp đội đã đổi, bằng tên git của bạn. Không đẩy lên đâu cả.` });
      more.push(act('Gỡ khỏi thư mục dự án', 'ask-undo-mission', 'back', { hint: 'Chỉ làm được khi bạn chưa sửa tiếp các tệp đó' }));
      break;
    }
    default:
  }

  // The project's own check commands, and the leader, can look at a result at any time.
  if (['review', 'done'].includes(mission.status) && !wt?.removed) {
    if (state.workspaces.get(mission.workspaceId)?.settings?.checks?.length) more.push(act('Chạy lệnh kiểm tra', 'verify-mission', 'check', { busyKey: `verify:${id}`, hint: 'Lệnh của dự án, không tốn token' }));
    if (mission.verdict?.verdict !== 'pass' && tasks.some((t) => t.status === 'done' && !state.roles[t.role]?.readOnly)) more.push(act('Nhờ trưởng nhóm soát', 'review-mission', 'shield', { hint: REVIEW.mission.hint.split('. ')[0] }));
  }
  if (wt && !wt.removed) more.push(act('Mở thư mục có kết quả', 'open-mission-folder', 'folder', { busyKey: 'open-folder' }));
  if (isClosed(mission)) more.push(act('Giao lại yêu cầu này', 'give-again', 'retry', { hint: 'Mở ô giao việc với đúng nội dung cũ' }));

  const last = [];
  if (!['discarded', 'done'].includes(mission.status) && (wt || tasks.length)) last.push(act('Bỏ nhiệm vụ', 'ask-discard-mission', 'x', { danger: true }));
  if (!live) last.push(act('Xoá khỏi bảng', 'ask-delete-mission', 'trash', { danger: true }));
  if (last.length) more.push(...(more.length ? [LINE] : []), ...last);

  // Whatever else could be done, the leader stands still until this is answered.
  const asks = leaderAsks(mission);
  if (asks) {
    const request = asks.pendingPermission.requestId;
    const answer = (label, iconName, data, rest) => act(label, 'permission', iconName, { data: { run: asks.id, request, ...data }, ...rest, busyKey: `perm:${request}` });
    more.unshift(answer('Từ chối', 'x', { allow: 0 }), answer('Luôn cho phép', 'shield', { allow: 1, remember: 1 }, { hint: 'Lưu lệnh dạng này thành quy tắc của dự án' }), LINE, ...(first ? [first] : []));
    first = answer('Cho phép', 'check', { allow: 1 }, { kind: 'primary', title: missionLine(mission).text });
  }
  return { first, more };
}

/** One of the above as a button. */
export const actButton = (mission, a, kind = a.kind || '') =>
  button(a.label, a.action, { kind, iconName: a.iconName, data: { mission: mission.id, ...a.data }, title: a.title || a.label, busyKey: a.busyKey, key: `act-${a.action}` });

export const DIFF = { label: 'Xem thay đổi', action: 'open-mission-diff', iconName: 'file' };
export const REDO = { label: 'Làm lại', action: 'open-redo', iconName: 'retry', title: 'Làm lại phần chưa xong, làm lại mọi việc, hoặc lập kế hoạch mới' };

/** "Làm lại", wherever a mission can be done again. */
export const redoButton = (mission, kind = '') => (redoChoices(mission).length ? actButton(mission, REDO, kind) : '');

/** The rest, behind three dots. @param extra  more lines on top of it */
export function actsMenu(mission, name, { extra = [], kind = 'btn ghost icon-only small', klass = '' } = {}) {
  const { more } = missionActs(mission);
  const lines = [...extra.filter(Boolean), ...more];
  if (!lines.length) return '';
  const row = (a) => (a ? option(a.label, a.action, { iconName: a.iconName, data: { mission: mission.id, ...a.data }, hint: a.hint || '', danger: a.danger, busyKey: a.busyKey }) : html`<hr />`);
  return menu(name, icon('more'), () => lines.map(row), { kind, klass: `acts-pop ${klass}`, title: 'Thao tác khác' });
}
