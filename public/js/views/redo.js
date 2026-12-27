// "Làm lại": how much of a mission is done again, what the team should know this time, and what happens
// to what the earlier go left behind. The server does the rest (redoMission in src/dispatcher.mjs).
import { attr, html, raw } from '../dom.js';
import { assignOptions, effortOptions } from '../format.js';
import { icon } from '../icons.js';
import { askedFor, isLive, isUnfinished, redoChoices, runsOfMission, state, tasksOf } from '../store.js';
import { attachBar, attachButton, attachedFiles, busy, button, checkbox, select, submit } from './parts.js';

const live = (mission) => runsOfMission(mission.id).filter(isLive).length;
const names = (tasks) => tasks.slice(0, 3).map((t) => `"${t.title}"`).join(', ') + (tasks.length > 3 ? ` và ${tasks.length - 3} việc khác` : '');

/** The work of each choice: { title, text, label } */
function choice(scope, mission) {
  const tasks = tasksOf(mission.id).filter((t) => t.status !== 'skipped');
  if (scope === 'open') {
    const open = tasks.filter((t) => !['done', 'review'].includes(t.status) && !t.pendingCheck);
    const again = open.filter(isUnfinished);
    const next = open.length - again.length;
    const kept = tasks.length - open.length;
    return {
      title: 'Làm lại phần chưa xong',
      text: `${again.length} việc chạy lại từ đầu, trong phiên mới: ${names(again)}.${next ? ` ${next} việc chưa chạy vẫn chờ tới lượt.` : ''}${kept ? ` ${kept} việc đã xong giữ nguyên.` : ''}`,
      label: 'Làm lại phần chưa xong',
    };
  }
  if (scope === 'all') {
    const one = tasks.length === 1;
    return {
      title: one ? 'Làm lại việc này' : 'Giữ kế hoạch, làm lại mọi việc',
      text: one ? 'Chạy lại từ đầu với đúng yêu cầu đang có, từ trạng thái hiện tại của dự án.' : `Cả ${tasks.length} việc chạy lại từ đầu theo kế hoạch đang có, từ trạng thái hiện tại của dự án.`,
      label: one ? 'Làm lại' : `Làm lại cả ${tasks.length} việc`,
    };
  }
  return { title: 'Làm lại từ đầu, lập kế hoạch mới', text: 'Bỏ kế hoạch cũ. Trưởng nhóm đọc lại dự án và chia việc theo yêu cầu bên dưới, bạn sửa lời được.', label: 'Lập kế hoạch mới' };
}

/** What becomes of what the earlier go left behind, one sentence each. */
function fate(scope, mission) {
  const wt = mission.worktree;
  const out = [];
  const running = live(mission);
  if (running) out.push(`${running} lượt đang chạy sẽ dừng, phần làm dở bị bỏ.`);
  if (scope === 'open') return out;
  const d = wt?.delivered;
  const files = d && !d.undone ? (d.all?.length ? d.all : d.files || []) : [];
  if (d?.commit) out.push('Phần đã commit giữ nguyên: đội bắt đầu từ mã đó.');
  else if (files.length) out.push(`${files.length} tệp lần trước đã vào thư mục dự án được gỡ ra trước. Nếu bạn đã sửa tiếp các tệp đó thì Workboard dừng lại và không đổi gì.`);
  else if (wt) out.push('Thay đổi còn trong thư mục làm việc của đội bị bỏ.');
  else if (tasksOf(mission.id).some((t) => t.changedFiles?.length)) out.push('Đội sửa thẳng trong thư mục dự án nên các tệp đã sửa giữ nguyên. Agent được báo để xem lại trước khi làm.');
  return out;
}

/** The model for this go: as it was, by the routing, or a named one. */
const pair = () => html`<span class="assign-pair">
  ${select('assignModel', [{ value: '', label: 'Như lần trước' }, { value: 'auto', label: 'Tự động' }, ...assignOptions(state.settings, { first: null })], '', { label: 'Model' })}
  ${select('assignEffort', effortOptions(), '', { label: 'Mức suy nghĩ' })}
</span>`;

export function redoDialog({ missionId, scope, goal, sent }) {
  const mission = state.missions.get(missionId);
  // Once it is sent the mission changes under the dialog: what is written there stays as it was.
  const sending = busy(`redo:${missionId}`);
  const choices = sending ? sent : redoChoices(mission);
  if (!mission || !choices?.length) {
    return html`<div class="dialog confirm" role="dialog" aria-modal="true" aria-label="Làm lại"><div class="inner"><h2>Không làm lại được nữa</h2><p>Nhiệm vụ này vừa đóng, vừa bị xoá hoặc đang được dọn để làm lại.</p></div><footer>${button('Đóng', 'close-dialog')}</footer></div>`;
  }
  const at = choices.includes(scope) ? scope : choices[0];
  const box = `redo:${mission.id}`;
  const fresh = at === 'plan';
  const facts = fate(at, mission);
  return html`<form class="dialog" role="dialog" aria-modal="true" aria-labelledby="redo-title" data-key="redo-${mission.id}" data-submit="submit-redo" data-mission="${mission.id}"${fresh ? raw(` data-attach="${box}"`) : ''}>
    <header><div><h2 id="redo-title">Làm lại nhiệm vụ</h2><p class="clip" title="${mission.title}">${mission.title}</p></div>${button('', 'close-dialog', { kind: 'ghost small', iconName: 'x', title: 'Đóng' })}</header>
    <div class="inner"${sending ? raw(' data-static="sent" inert') : ''}>
      <div class="choices" role="radiogroup" aria-label="Làm lại từ đâu">
        ${choices.map((id) => {
          const c = choice(id, mission);
          return html`<label class="check" data-key="scope-${id}"><input type="radio" name="scope" value="${id}" data-change="redo-scope"${attr('checked', id === at)} /><span><b>${c.title}</b><small>${c.text}</small></span></label>`;
        })}
      </div>
      ${fresh
        ? html`<div class="field" data-key="goal"><span id="redo-goal">Yêu cầu</span><textarea class="textarea" name="goal" rows="5" data-draft aria-labelledby="redo-goal">${goal ?? askedFor(mission)}</textarea>
            <div class="wrap">${attachButton(box)}${attachBar(box)}${attachedFiles(mission.attachments)}</div></div>`
        : ''}
      <label class="field" data-key="note"><span>Dặn thêm cho đội</span><textarea class="textarea" name="note" rows="2" data-draft placeholder="Không bắt buộc. Lần trước chưa ổn ở đâu, lần này cần tránh gì?"></textarea></label>
      <div class="field" data-key="who-${fresh ? 'plan' : 'do'}"><span>${fresh ? 'Trưởng nhóm' : 'Người làm'}</span>${pair()}</div>
      ${fresh ? html`<div data-key="auto">${checkbox('autoStart', 'Chạy ngay khi có kế hoạch', 'Bỏ chọn thì kế hoạch mới chờ bạn xem rồi mới chạy.', mission.autoStart !== false)}</div>` : ''}
      ${facts.length ? html`<ul class="fate small" data-key="fate">${facts.map((text) => html`<li>${icon('info')}<span>${text}</span></li>`)}</ul>` : ''}
    </div>
    <footer>${button('Huỷ', 'close-dialog', { kind: 'ghost' })}${submit(sending ? 'Đang dọn để làm lại' : choice(at, mission).label, { iconName: 'retry', busyKey: `redo:${mission.id}` })}</footer>
  </form>`;
}

