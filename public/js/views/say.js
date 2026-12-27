// What is said to the team about a mission, at the foot of its page: something to change, something to
// add, something it should know. While work goes on it is a word to the team; afterwards a request.
import { cls, html } from '../dom.js';
import { plainText, short } from '../format.js';
import { icon } from '../icons.js';
import { isClosed, isOpenMission, leaderAsks, state, tasksOf, threadHash } from '../store.js';
import { foldBox } from './composer.js';
import { attachButton, select, submit } from './parts.js';

const BUSY = {
  planning: 'Trưởng nhóm đang lập kế hoạch. Có kế hoạch rồi thì nhắn thêm được ở đây.',
  checking: 'Trưởng nhóm đang soát kết quả. Soát xong thì nhắn được ở đây.',
  verifying: 'Đang chạy lệnh kiểm tra của dự án. Chạy xong thì nhắn được ở đây.',
  wrapping: 'Trưởng nhóm đang viết tổng kết. Vài giây nữa là nhắn được ở đây.',
};
const note = (sign, text, action = '') => html`<div class="say-note" data-key="say-note">${icon(sign)}<p>${text}</p>${action}</div>`;

/** What became of the last thing that was said; the picture shows it as a node, the lists need it in words. */
export function lastSaid(mission) {
  const last = (mission.requests || []).at(-1);
  if (!last) return '';
  const text = `${last.from === 'claude' ? 'Phản hồi gần nhất của phiên Claude Code' : 'Bạn nhắn gần nhất'}: «${plainText(last.text)}»${last.files?.length ? ` (kèm ${last.files.length} tệp)` : ''}${last.status === 'triage' ? '. Trưởng nhóm đang xem giao cho việc nào.' : last.summary ? `. ${last.summary}` : ''}`;
  return html`<p class="${cls('say-last small', last.status === 'failed' ? 'tone-warn' : 'muted')}" title="${short(text, 1500)}">${icon(['triage', 'pending'].includes(last.status) ? 'spinner' : last.status === 'failed' ? 'alert' : 'check', 's')}<span class="clip">${text}</span></p>`;
}

export function sayBar(mission) {
  if (isClosed(mission)) {
    const thread = state.threads.get(mission.threadId);
    if (mission.status === 'discarded' || !thread) return '';
    return note('check', 'Nhiệm vụ này đã đóng. Muốn làm tiếp thì giao việc mới trong luồng, đội vẫn nhận ghi nhớ của luồng.', html`<a class="btn small secondary" href="${threadHash(thread)}">Mở luồng</a>`);
  }
  if (mission.redoing) return note('spinner', 'Đang dọn để làm lại, vài giây nữa là đội chạy.');
  if (leaderAsks(mission)) return note('shield', 'Trưởng nhóm đang chờ bạn duyệt một lệnh. Soát xong thì nhắn được ở đây.');
  const tasks = tasksOf(mission.id);
  if (!isOpenMission(mission) || !tasks.length) return BUSY[mission.status] ? note('spinner', BUSY[mission.status]) : '';

  const alive = tasks.filter((t) => t.status !== 'skipped');
  const writers = alive.filter((t) => !state.roles[t.role]?.readOnly);
  const moving = alive.some((t) => ['todo', 'running'].includes(t.status));
  const one = alive.length === 1 ? alive[0] : !moving && writers.length === 1 ? writers[0] : null;
  const verb = (t) => (t.status === 'running' ? 'Nhắn việc đang chạy' : t.status === 'todo' ? 'Thêm vào việc chưa chạy' : 'Giao lại');
  const targets = [
    { value: 'auto', label: one ? `Nhắn thẳng «${short(one.title, 30)}»` : moving ? 'Trưởng nhóm điều phối lại cả đội' : 'Trưởng nhóm chọn việc để giao lại' },
    ...(alive.length > 1 ? alive.map((t) => ({ value: t.id, label: `${verb(t)}: ${short(t.title, 32)}` })) : []),
    { value: 'new', label: 'Thành một việc mới' },
    { value: 'note', label: 'Chỉ ghi nhớ, không gọi ai' },
  ];
  const box = `followup:${mission.id}`;
  return foldBox({
    box,
    up: true,
    submitTo: 'send-followup',
    data: { mission: mission.id },
    name: 'text',
    label: moving ? 'Nhắn cho đội' : 'Yêu cầu sửa hoặc làm thêm',
    placeholder: moving ? 'Bổ sung thông tin hoặc đổi hướng khi đội đang làm' : 'Muốn sửa hay thêm gì trên kết quả này?',
    left: (open) => (open ? attachButton(box) : ''),
    right: select('target', targets, 'auto', { klass: 'small say-to', label: 'Nhắn cho ai' }),
    send: submit(moving ? 'Nhắn đội' : 'Yêu cầu thêm', { kind: 'primary give-send', iconName: 'send', busyKey: box, key: 'send' }),
    below: html`<p class="composer-hint small">${icon('info')}<span>${moving
      ? 'Trưởng nhóm nhắn lại agent đang chạy, sửa yêu cầu của việc chưa chạy, thêm hoặc bớt việc, rồi ghi vào ghi nhớ.'
      : mission.worktree?.direct
        ? 'Đúng agent đã làm phần đó sửa tiếp trong phiên cũ của nó, rồi thay đổi lại được đưa vào thư mục dự án.'
        : 'Đội làm tiếp ngay trên nhánh của nhiệm vụ, đúng agent đã làm phần đó sửa trong phiên cũ của nó.'}</span></p>`,
  });
}
