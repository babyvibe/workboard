// What is said to the team about a mission, at the foot of its page: something to change, something to
// add, something it should know. While work goes on it is a word to the team; afterwards a request.
import { cls, html } from '../dom.js';
import { plainText, short } from '../format.js';
import { icon } from '../icons.js';
import { bi, t } from '../i18n.js';
import { isClosed, isOpenMission, leaderAsks, state, tasksOf, threadHash } from '../store.js';
import { foldBox } from './composer.js';
import { attachButton, select, submit } from './parts.js';

const BUSY = bi(
  {
    planning: 'The leader is planning. Once the plan is ready, you can send messages here.',
    checking: 'The leader is reviewing the result. Once done, you can send messages here.',
    verifying: 'Running project checks. Once finished, you can send messages here.',
    wrapping: 'The leader is writing the summary. You can send messages here in a few seconds.',
  },
  {
    planning: 'Trưởng nhóm đang lập kế hoạch. Có kế hoạch rồi thì nhắn thêm được ở đây.',
    checking: 'Trưởng nhóm đang soát kết quả. Soát xong thì nhắn được ở đây.',
    verifying: 'Đang chạy lệnh kiểm tra của dự án. Chạy xong thì nhắn được ở đây.',
    wrapping: 'Trưởng nhóm đang viết tổng kết. Vài giây nữa là nhắn được ở đây.',
  },
);
const note = (sign, text, action = '') => html`<div class="say-note" data-key="say-note">${icon(sign)}<p>${text}</p>${action}</div>`;

/** What became of the last thing that was said; the picture shows it as a node, the lists need it in words. */
export function lastSaid(mission) {
  const last = (mission.requests || []).at(-1);
  if (!last) return '';
  const text = `${last.from === 'claude' ? t('Latest reply from Claude Code session', 'Phản hồi gần nhất của phiên Claude Code') : t('Your latest message', 'Bạn nhắn gần nhất')}: «${plainText(last.text)}»${last.files?.length ? t(` (${last.files.length} ${last.files.length === 1 ? 'file' : 'files'} attached)`, ` (kèm ${last.files.length} tệp)`) : ''}${last.status === 'triage' ? t('. The leader is deciding which task should handle it.', '. Trưởng nhóm đang xem giao cho việc nào.') : last.summary ? `. ${last.summary}` : ''}`;
  return html`<p class="${cls('say-last small', last.status === 'failed' ? 'tone-warn' : 'muted')}" title="${short(text, 1500)}">${icon(['triage', 'pending'].includes(last.status) ? 'spinner' : last.status === 'failed' ? 'alert' : 'check', 's')}<span class="clip">${text}</span></p>`;
}

export function sayBar(mission) {
  if (isClosed(mission)) {
    const thread = state.threads.get(mission.threadId);
    if (mission.status === 'discarded' || !thread) return '';
    return note('check', t('This mission is closed. To continue, assign a new mission in the line—the team keeps the line’s memory.', 'Nhiệm vụ này đã đóng. Muốn làm tiếp thì giao việc mới trong luồng, đội vẫn nhận ghi nhớ của luồng.'), html`<a class="btn small secondary" href="${threadHash(thread)}">${t('Open line', 'Mở luồng')}</a>`);
  }
  if (mission.redoing) return note('spinner', t('Resetting to redo—the team will start in a few seconds.', 'Đang dọn để làm lại, vài giây nữa là đội chạy.'));
  if (leaderAsks(mission)) return note('shield', t('The leader is waiting for you to approve a command. Once reviewed, you can send messages here.', 'Trưởng nhóm đang chờ bạn duyệt một lệnh. Soát xong thì nhắn được ở đây.'));
  const tasks = tasksOf(mission.id);
  if (!isOpenMission(mission) || !tasks.length) return BUSY[mission.status] ? note('spinner', BUSY[mission.status]) : '';

  const alive = tasks.filter((item) => item.status !== 'skipped');
  const writers = alive.filter((item) => !state.roles[item.role]?.readOnly);
  const moving = alive.some((item) => ['todo', 'running'].includes(item.status));
  const one = alive.length === 1 ? alive[0] : !moving && writers.length === 1 ? writers[0] : null;
  const verb = (item) => (item.status === 'running' ? t('Message running task', 'Nhắn việc đang chạy') : item.status === 'todo' ? t('Add to queued task', 'Thêm vào việc chưa chạy') : t('Reassign', 'Giao lại'));
  const targets = [
    { value: 'auto', label: one ? t(`Message «${short(one.title, 30)}» directly`, `Nhắn thẳng «${short(one.title, 30)}»`) : moving ? t('Leader re-coordinates the team', 'Trưởng nhóm điều phối lại cả đội') : t('Leader picks task to reassign', 'Trưởng nhóm chọn việc để giao lại') },
    ...(alive.length > 1 ? alive.map((item) => ({ value: item.id, label: `${verb(item)}: ${short(item.title, 32)}` })) : []),
    { value: 'new', label: t('As a new task', 'Thành một việc mới') },
    { value: 'note', label: t('Save as note only, notify no one', 'Chỉ ghi nhớ, không gọi ai') },
  ];
  const box = `followup:${mission.id}`;
  return foldBox({
    box,
    up: true,
    submitTo: 'send-followup',
    data: { mission: mission.id },
    name: 'text',
    label: moving ? t('Message the team', 'Nhắn cho đội') : t('Request changes or additions', 'Yêu cầu sửa hoặc làm thêm'),
    placeholder: moving ? t('Add context or redirect while the team is working', 'Bổ sung thông tin hoặc đổi hướng khi đội đang làm') : t('What would you like to change or add on top of this result?', 'Muốn sửa hay thêm gì trên kết quả này?'),
    left: (open) => (open ? attachButton(box) : ''),
    right: select('target', targets, 'auto', { klass: 'small say-to', label: t('Send to', 'Nhắn cho ai') }),
    send: submit(moving ? t('Message team', 'Nhắn đội') : t('Request follow-up', 'Yêu cầu thêm'), { kind: 'primary give-send', iconName: 'send', busyKey: box, key: 'send' }),
    below: html`<p class="composer-hint small">${icon('info')}<span>${moving
      ? t('The leader messages running agents, updates queued tasks, adds or drops tasks, and records it in memory.', 'Trưởng nhóm nhắn lại agent đang chạy, sửa yêu cầu của việc chưa chạy, thêm hoặc bớt việc, rồi ghi vào ghi nhớ.')
      : mission.worktree?.direct
        ? t('The same agent that worked on that part continues in its prior session, then delivers changes back to the project folder.', 'Đúng agent đã làm phần đó sửa tiếp trong phiên cũ của nó, rồi thay đổi lại được đưa vào thư mục dự án.')
        : t('The team continues on the mission’s branch, with the same agent resuming its prior session.', 'Đội làm tiếp ngay trên nhánh của nhiệm vụ, đúng agent đã làm phần đó sửa trong phiên cũ của nó.')}</span></p>`,
  });
}
