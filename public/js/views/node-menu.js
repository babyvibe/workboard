// What can be done with a task or a mission from the three dots on it, wherever it is drawn: in a
// workflow, on the board, in the tree of a narrow window.
import { html } from '../dom.js';
import { icon } from '../icons.js';
import { isClosed, isLive, missionHash, redoChoices, state, ui } from '../store.js';
import { DIFF, REDO, hasDiff, missionActs } from './acts.js';
import { currentRun, menu, option } from './parts.js';

/** Whether what waits for what can still be changed, and work added. */
export const mayEdit = (mission) => !isClosed(mission) && !mission.redoing && !['planning', 'checking', 'wrapping'].includes(mission.status);

const line = html`<hr />`;

/** What can be done with a task itself, for its menu and for its panel. */
export function taskDoings(task, mission) {
  if (!mayEdit(mission)) return [];
  const data = { task: task.id };
  const running = task.status === 'running';
  const busyKey = `task:${task.id}`;
  return [
    option('Thêm việc nối sau', 'add-after', { iconName: 'plus', data }),
    running ? '' : option('Sửa yêu cầu', 'edit-task', { iconName: 'edit', data }),
    !running && task.runIds?.length ? option('Chạy lại từ đầu', 'retry-task', { iconName: 'retry', data, busyKey, hint: 'Trong một phiên mới, agent đọc lại từ đầu' }) : '',
    !running && !['done', 'skipped'].includes(task.status) ? option('Bỏ qua', 'skip-task', { iconName: 'skip', data, busyKey, hint: 'Việc nối sau không chờ việc này nữa' }) : '',
    running ? '' : option('Xoá việc', 'ask-remove-task', { iconName: 'trash', data, danger: true }),
  ];
}

function taskMenu(task, mission) {
  const data = { task: task.id };
  const run = task.status === 'running' ? currentRun(task) : null;
  const doings = taskDoings(task, mission);
  return [
    option('Xem diễn biến', 'open-task', { iconName: 'feed', data: { ...data, tab: 'log' } }),
    option('Xem yêu cầu', 'open-task', { iconName: 'doc', data: { ...data, tab: 'brief' } }),
    task.changedFiles?.length ? option('Xem thay đổi', 'open-task', { iconName: 'file', data: { ...data, tab: 'diff' } }) : '',
    ...(doings.length
      ? [
          line,
          option('Nhắn cho agent', 'open-task', { iconName: 'comment', data: { ...data, tab: 'log', say: 1 }, hint: run ? 'Agent nhận ngay khi xong bước đang làm' : 'Agent làm tiếp theo lời nhắn' }),
          isLive(run) ? option('Dừng lượt này', 'stop-run', { iconName: 'stop', data: { run: run.id }, busyKey: `stop:${run.id}` }) : '',
          ...doings,
        ]
      : []),
  ];
}

function missionMenu(mission) {
  const { first, more } = missionActs(mission);
  const row = (a) => (a ? option(a.label, a.action, { iconName: a.iconName, data: { mission: mission.id, ...a.data }, hint: a.hint || a.title || '', danger: a.danger, busyKey: a.busyKey }) : line);
  return [
    html`<a class="opt" href="${missionHash(mission)}">${icon('map')}<span class="text"><span>Mở nhiệm vụ</span></span></a>`,
    hasDiff(mission) ? row(DIFF) : '',
    first ? row(first) : '',
    redoChoices(mission).length ? row({ ...REDO, hint: '' }) : '',
    ...(more.length ? [line, ...more.map(row)] : []),
  ];
}

/** Which of the arrows that arrive at a task together is to go. */
const cutMenu = (task) => [
  html`<p class="pop-title">Bỏ mũi tên từ việc nào?</p>`,
  ...task.deps.map((id) => option(state.tasks.get(id)?.title || id, 'cut-link', { iconName: 'x', data: { from: id, to: task.id } })),
];

/** What the open menu of a node or of an arrow holds; '' when none is open or its node is gone. */
export function nodeMenu() {
  const [kind, id] = (ui.menu || '').split(':');
  if (!['node', 'cut'].includes(kind)) return '';
  const task = state.tasks.get(id);
  if (kind === 'cut') return task?.status === 'todo' && task.deps?.length ? cutMenu(task) : '';
  const mission = state.missions.get(task ? task.missionId : id);
  if (!mission) return '';
  return task ? taskMenu(task, mission) : missionMenu(mission);
}

/** The three dots with their menu right there, for nodes that stand in the page itself. */
export const dots = (id, what, klass) => menu(`node:${id}`, icon('more'), nodeMenu, { kind: klass, klass: 'acts-pop', title: `Thao tác với ${what} này` });
