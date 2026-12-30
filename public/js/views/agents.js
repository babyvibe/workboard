// How many agents work at the same time: a few usual numbers and any other one, next to what this
// machine has. The number holds for the whole board, and the control is the same wherever it stands.
import { attr, cls, html } from '../dom.js';
import { num, one } from '../format.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';
import { liveRuns, state, ui } from '../store.js';
import { IN_LINE, menu, submit } from './parts.js';

const USUAL = [1, 2, 4, 6, 8, 12, 16];
/** The server says how many it allows (GET /api/machine); until then, this. */
const MOST = 50;
/** Memory one agent takes at the least, in GB: it is a program of its own. */
const EACH = 0.5;

export const agentsNow = () => state.settings.run.maxConcurrent;
export const mostAgents = () => ui.machine?.most || MOST;
/** Tasks that wait only because as many agents as allowed are at work. */
const inLine = () => [...state.tasks.values()].filter((t) => t.status === 'todo' && IN_LINE.test(t.wait || '')).length;

/** What this machine has, and whether that many agents fit on it. */
function fits(n) {
  const m = ui.machine;
  if (!m?.memory) return html`<p class="small muted">${t(`Each agent is its own process and needs at least ${one(EACH)} GB RAM.`, `Mỗi agent là một chương trình riêng, cần từ ${one(EACH)} GB RAM trở lên.`)}</p>`;
  const [all, free] = [m.memory / 2 ** 30, m.free / 2 ** 30];
  const heavy = n * EACH > all * 0.6 || n > m.cores * 1.5;
  return html`<p class="${cls('small', heavy ? 'tone-warn' : 'muted')}">${t(
    `This machine has ${m.cores} cores, ${num(all)} GB RAM (${one(free)} GB free). ${n} ${n === 1 ? 'agent needs' : 'agents need'} at least ${one(n * EACH)} GB.${heavy ? ' Above comfortable capacity: agents may slow down or run out of RAM.' : ''}`,
    `Máy này có ${m.cores} nhân, ${num(all)} GB RAM, đang trống ${one(free)} GB. ${n} agent cần từ ${one(n * EACH)} GB trở lên.${heavy ? ' Quá mức máy chạy thoải mái: các agent chậm đi và có thể hết RAM.' : ''}`,
  )}</p>`;
}

/** The control itself. A usual number acts at once; one that is typed waits for "Set". */
export function agentsForm(place) {
  const now = agentsNow();
  const typed = ui.agents ?? now;
  const most = mostAgents();
  const waiting = inLine();
  const step = (by, sign, label) => html`<button type="button" data-action="step-agents" data-by="${by}" aria-label="${label}"${attr('disabled', by < 0 ? typed <= 1 : typed >= most)}>${icon(sign)}</button>`;
  return html`<form class="agents" data-key="agents-${place}" data-submit="save-agents" novalidate>
    <div class="seg" role="group" aria-label="${t('Concurrent agents', 'Số agent chạy cùng lúc')}">${USUAL.map((n) => html`<button type="button" class="${cls({ on: n === now })}" aria-pressed="${n === now ? 'true' : 'false'}" data-action="set-agents" data-value="${n}">${n}</button>`)}</div>
    <div class="agents-own">
      <label for="agents-${place}">${t('Custom', 'Tự chọn')}</label>
      <span class="stepper">${step(-1, 'minus', t('One fewer agent', 'Bớt một agent'))}<input id="agents-${place}" name="agents" type="number" inputmode="numeric" min="1" max="${most}" value="${now}" autocomplete="off" data-draft data-input="type-agents" />${step(1, 'plus', t('One more agent', 'Thêm một agent'))}</span>
      ${submit(t('Set', 'Đặt'), { kind: 'secondary', disabled: typed === now, busyKey: 'agents', key: 'set' })}
      <span class="small muted">${t(`1 to ${most}`, `từ 1 đến ${most}`)}</span>
    </div>
    ${fits(typed)}
    ${waiting ? html`<p class="small tone-warn">${t(`${liveRuns().length} running, ${waiting} ${waiting === 1 ? 'task' : 'tasks'} waiting in line.`, `Đang chạy ${liveRuns().length}, còn ${waiting} việc chờ lượt.`)}</p>` : ''}
  </form>`;
}

/** The same behind a button, for the head of a page. */
export function agentsMenu(name) {
  const waiting = inLine();
  const now = agentsNow();
  return menu(
    name,
    html`${icon('agent')}<span>${now} ${t(now === 1 ? 'agent' : 'agents', 'agent')}<span class="wide-only"> ${t('concurrent', 'cùng lúc')}</span></span>${waiting ? html`<span class="count tone-warn">${t(`${waiting} waiting`, `${waiting} chờ`)}</span>` : ''}${icon('down')}`,
    () => html`<div class="pop-title">${t('Concurrent agents', 'Số agent chạy cùng lúc')}</div>
      <div class="pop-pad">${agentsForm(name)}<p class="small muted">${t('Applies board-wide. Two tasks editing the same file still run sequentially.', 'Tính chung cho cả bảng. Hai việc sửa cùng một tệp vẫn chạy lần lượt.')}</p></div>`,
    { kind: 'btn head-btn', klass: 'agents-pop', title: waiting ? t(`${waiting} ${waiting === 1 ? 'task' : 'tasks'} waiting. Click to increase agents`, `${waiting} việc đang chờ lượt. Bấm để tăng số agent`) : t('Set concurrent agent limit', 'Chọn số agent chạy cùng lúc') },
  );
}
