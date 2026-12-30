// "Làm lại": how much of a mission is done again, what the team should know this time, and what happens
// to what the earlier go left behind. The server does the rest (redoMission in src/dispatcher.mjs).
import { attr, html, raw } from '../dom.js';
import { assignOptions, effortOptions } from '../format.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';
import { askedFor, isLive, isUnfinished, redoChoices, runsOfMission, state, tasksOf } from '../store.js';
import { attachBar, attachButton, attachedFiles, busy, button, checkbox, select, submit } from './parts.js';

const live = (mission) => runsOfMission(mission.id).filter(isLive).length;
const names = (tasks) => tasks.slice(0, 3).map((item) => `"${item.title}"`).join(', ') + (tasks.length > 3 ? t(` and ${tasks.length - 3} more`, ` và ${tasks.length - 3} việc khác`) : '');

/** The work of each choice: { title, text, label } */
function choice(scope, mission) {
  const tasks = tasksOf(mission.id).filter((item) => item.status !== 'skipped');
  if (scope === 'open') {
    const open = tasks.filter((item) => !['done', 'review'].includes(item.status) && !item.pendingCheck);
    const again = open.filter(isUnfinished);
    const next = open.length - again.length;
    const kept = tasks.length - open.length;
    return {
      title: t('Redo unfinished tasks', 'Làm lại phần chưa xong'),
      text: t(
        `${again.length} ${again.length === 1 ? 'task restarts' : 'tasks restart'} from scratch in a fresh session: ${names(again)}.${next ? ` ${next} queued ${next === 1 ? 'task keeps' : 'tasks keep'} waiting.` : ''}${kept ? ` ${kept} finished ${kept === 1 ? 'task stays' : 'tasks stay'} intact.` : ''}`,
        `${again.length} việc chạy lại từ đầu, trong phiên mới: ${names(again)}.${next ? ` ${next} việc chưa chạy vẫn chờ tới lượt.` : ''}${kept ? ` ${kept} việc đã xong giữ nguyên.` : ''}`,
      ),
      label: t('Redo unfinished', 'Làm lại phần chưa xong'),
    };
  }
  if (scope === 'all') {
    const one = tasks.length === 1;
    return {
      title: one ? t('Redo this task', 'Làm lại việc này') : t('Keep plan, redo all tasks', 'Giữ kế hoạch, làm lại mọi việc'),
      text: one
        ? t('Run again from scratch with the current instructions, starting from the project’s current state.', 'Chạy lại từ đầu với đúng yêu cầu đang có, từ trạng thái hiện tại của dự án.')
        : t(`All ${tasks.length} tasks run again from scratch under the current plan, starting from the project’s current state.`, `Cả ${tasks.length} việc chạy lại từ đầu theo kế hoạch đang có, từ trạng thái hiện tại của dự án.`),
      label: one ? t('Redo', 'Làm lại') : t(`Redo all ${tasks.length} tasks`, `Làm lại cả ${tasks.length} việc`),
    };
  }
  return {
    title: t('Start over with a new plan', 'Làm lại từ đầu, lập kế hoạch mới'),
    text: t('Discard the old plan. The leader rereads the project and splits work from the request below—you can edit it.', 'Bỏ kế hoạch cũ. Trưởng nhóm đọc lại dự án và chia việc theo yêu cầu bên dưới, bạn sửa lời được.'),
    label: t('Create new plan', 'Lập kế hoạch mới'),
  };
}

/** What becomes of what the earlier go left behind, one sentence each. */
function fate(scope, mission) {
  const wt = mission.worktree;
  const out = [];
  const running = live(mission);
  if (running) out.push(t(`${running} active ${running === 1 ? 'run' : 'runs'} will stop and discard in-progress work.`, `${running} lượt đang chạy sẽ dừng, phần làm dở bị bỏ.`));
  if (scope === 'open') return out;
  const d = wt?.delivered;
  const files = d && !d.undone ? (d.all?.length ? d.all : d.files || []) : [];
  if (d?.commit) out.push(t('Committed changes stay intact: the team starts from that code.', 'Phần đã commit giữ nguyên: đội bắt đầu từ mã đó.'));
  else if (files.length) out.push(t(
    `${files.length} ${files.length === 1 ? 'file' : 'files'} previously delivered to the project will be reverted first${wt.repo ? '' : '; any files you committed stay intact'}. If you edited any of them since, Workboard will stop without changing anything.`,
    `${files.length} tệp lần trước đã vào thư mục dự án được gỡ ra trước${wt.repo ? '' : ', tệp nào bạn đã commit thì giữ nguyên'}. Nếu bạn đã sửa tiếp các tệp đó thì Workboard dừng lại và không đổi gì.`,
  ));
  else if (wt) out.push(t('Changes remaining in the team workspace will be discarded.', 'Thay đổi còn trong thư mục làm việc của đội bị bỏ.'));
  else if (tasksOf(mission.id).some((item) => item.changedFiles?.length)) out.push(t('The team edited directly in the project folder, so modified files stay as-is. Agents are notified to review them first.', 'Đội sửa thẳng trong thư mục dự án nên các tệp đã sửa giữ nguyên. Agent được báo để xem lại trước khi làm.'));
  return out;
}

/** The model for this go: as it was, by the routing, or a named one. */
const pair = () => html`<span class="assign-pair">
  ${select('assignModel', [{ value: '', label: t('Same as before', 'Như lần trước') }, { value: 'auto', label: t('Auto', 'Tự động') }, ...assignOptions(state.settings, { first: null })], '', { label: 'Model' })}
  ${select('assignEffort', effortOptions(), '', { label: t('Reasoning effort', 'Mức suy nghĩ') })}
</span>`;

export function redoDialog({ missionId, scope, goal, sent }) {
  const mission = state.missions.get(missionId);
  // Once it is sent the mission changes under the dialog: what is written there stays as it was.
  const sending = busy(`redo:${missionId}`);
  const choices = sending ? sent : redoChoices(mission);
  if (!mission || !choices?.length) {
    return html`<div class="dialog confirm" role="dialog" aria-modal="true" aria-label="${t('Redo', 'Làm lại')}"><div class="inner"><h2>${t('Cannot redo anymore', 'Không làm lại được nữa')}</h2><p>${t('This mission was just closed, deleted, or is already being reset to redo.', 'Nhiệm vụ này vừa đóng, vừa bị xoá hoặc đang được dọn để làm lại.')}</p></div><footer>${button(t('Close', 'Đóng'), 'close-dialog')}</footer></div>`;
  }
  const at = choices.includes(scope) ? scope : choices[0];
  const box = `redo:${mission.id}`;
  const fresh = at === 'plan';
  const facts = fate(at, mission);
  return html`<form class="dialog" role="dialog" aria-modal="true" aria-labelledby="redo-title" data-key="redo-${mission.id}" data-submit="submit-redo" data-mission="${mission.id}"${fresh ? raw(` data-attach="${box}"`) : ''}>
    <header><div><h2 id="redo-title">${t('Redo mission', 'Làm lại nhiệm vụ')}</h2><p class="clip" title="${mission.title}">${mission.title}</p></div>${button('', 'close-dialog', { kind: 'ghost small', iconName: 'x', title: t('Close', 'Đóng') })}</header>
    <div class="inner"${sending ? raw(' data-static="sent" inert') : ''}>
      <div class="choices" role="radiogroup" aria-label="${t('Where to redo from', 'Làm lại từ đâu')}">
        ${choices.map((id) => {
          const c = choice(id, mission);
          return html`<label class="check" data-key="scope-${id}"><input type="radio" name="scope" value="${id}" data-change="redo-scope"${attr('checked', id === at)} /><span><b>${c.title}</b><small>${c.text}</small></span></label>`;
        })}
      </div>
      ${fresh
        ? html`<div class="field" data-key="goal"><span id="redo-goal">${t('Request', 'Yêu cầu')}</span><textarea class="textarea" name="goal" rows="5" data-draft aria-labelledby="redo-goal">${goal ?? askedFor(mission)}</textarea>
            <div class="wrap">${attachButton(box)}${attachBar(box)}${attachedFiles(mission.attachments)}</div></div>`
        : ''}
      <label class="field" data-key="note"><span>${t('Extra note for the team', 'Dặn thêm cho đội')}</span><textarea class="textarea" name="note" rows="2" data-draft placeholder="${t('Optional. What went wrong last time, or what to avoid this time?', 'Không bắt buộc. Lần trước chưa ổn ở đâu, lần này cần tránh gì?')}"></textarea></label>
      <div class="field" data-key="who-${fresh ? 'plan' : 'do'}"><span>${fresh ? t('Leader', 'Trưởng nhóm') : t('Assignee', 'Người làm')}</span>${pair()}</div>
      ${fresh ? html`<div data-key="auto">${checkbox('autoStart', t('Start as soon as planned', 'Chạy ngay khi có kế hoạch'), t('Uncheck to review the new plan before running.', 'Bỏ chọn thì kế hoạch mới chờ bạn xem rồi mới chạy.'), mission.autoStart !== false)}</div>` : ''}
      ${facts.length ? html`<ul class="fate small" data-key="fate">${facts.map((text) => html`<li>${icon('info')}<span>${text}</span></li>`)}</ul>` : ''}
    </div>
    <footer>${button(t('Cancel', 'Huỷ'), 'close-dialog', { kind: 'ghost' })}${submit(sending ? t('Resetting to redo…', 'Đang dọn để làm lại') : choice(at, mission).label, { iconName: 'retry', busyKey: `redo:${mission.id}` })}</footer>
  </form>`;
}

