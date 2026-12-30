// Missions as rows. One that is not finished says what is being done right now and can be paused or done
// again from here; a finished one is a single line with what came out of it.
import { cls, html, same } from '../dom.js';
import { fmtAgo, fmtSpan } from '../format.js';
import { glyph, icon } from '../icons.js';
import { t } from '../i18n.js';
import { LANES, MOVING, findOf, isDone, lanesOf, matching, needOf } from '../lanes.js';
import { isLive, missionHash, missionWait, redoChoices, runsOfMission, tasksOf, ui } from '../store.js';
import { DIFF, REDO, actButton, actsMenu, hasDiff, missionActs, redoButton } from './acts.js';
import { WAITS } from './asks.js';
import { covers, stepOf } from './nodes.js';
import { button, currentRun, elapsed, empty, missionLine, missionMark, segmented, strip, taskLine } from './parts.js';
import { finder } from './workflow.js';

/** At work first, then what needs the user, what has to be looked at, what waits, what stands still. */
function rank(mission) {
  if (mission.redoing || mission.starting || MOVING.includes(mission.status) || runsOfMission(mission.id).some(isLive)) return 0;
  if (missionWait(mission)) return 3;
  return { attention: 1, draft: 1, review: 2, paused: 4, planned: 5 }[mission.status] ?? 0;
}
export { isDone };
/** The unfinished ones of a list, in the order they matter. */
export const unfinished = (missions) => missions.filter((m) => !isDone(m)).sort((a, b) => rank(a) - rank(b));

const TASKS = 4;

/** What an agent is at, in one line that opens its log. */
function nowRow(task, mission) {
  const run = currentRun(task);
  const { text, tone, side } = taskLine(task, mission);
  return html`<li data-key="now-${task.id}"><button type="button" class="at-work" data-action="open-attention" data-mission="${mission.id}" data-task="${task.id}">
    ${run ? glyph(run.provider) : icon('spinner')}<span class="clip"><b>${task.title}</b></span><span class="${cls('clip', tone ? `tone-${tone}` : 'muted')}" title="${text}">${text}</span><time class="muted">${side}</time></button></li>`;
}

function jobRow(mission) {
  const tasks = tasksOf(mission.id).filter((t) => t.status !== 'skipped');
  const running = tasks.filter((t) => t.status === 'running');
  const done = tasks.filter((t) => t.status === 'done').length;
  const { first } = missionActs(mission);
  const { text, tone } = missionLine(mission);
  const from = Date.parse(mission.startedAt || 0);
  const clock = from ? fmtSpan((mission.endedAt ? Date.parse(mission.endedAt) : Date.now()) - from) : '';
  const looked = mission.status === 'review' && hasDiff(mission);
  return html`<li class="job" data-key="job-${mission.id}">
    ${missionMark(mission, { big: true })}
    <div class="job-main">
      <p class="job-title"><a href="${missionHash(mission)}" title="${mission.title}">${mission.title}</a></p>
      <p class="${cls('job-line', tone ? `tone-${tone}` : 'muted')}">${text}</p>
      ${tasks.length ? html`<p class="job-count small muted">${strip(tasks)}<span>${t(`${done}/${tasks.length} done`, `${done}/${tasks.length} việc xong`)}</span>${clock ? html`<span>${clock}</span>` : ''}</p>` : ''}
      ${running.length && !mission.redoing
        ? html`<ul class="job-now">${running.slice(0, TASKS).map((item) => nowRow(item, mission))}${running.length > TASKS ? html`<li class="small muted" data-key="more">${t(`and ${running.length - TASKS} more running`, `và ${running.length - TASKS} việc nữa đang chạy`)}</li>` : ''}</ul>`
        : ''}
    </div>
    <div class="job-acts">
      ${first ? actButton(mission, first, 'small secondary') : ''}${looked ? actButton(mission, DIFF, 'small ghost') : ''}${redoButton(mission, 'small ghost')}
      ${actsMenu(mission, `job-${mission.id}`, { extra: [!looked && hasDiff(mission) && DIFF], klass: 'job-pop' })}
    </div>
  </li>`;
}

/** A finished one: its outcome and when; the rest is on its page or behind the dots. */
export function pastRow(mission) {
  const { text } = missionLine(mission);
  return html`<li class="past" data-key="past-${mission.id}">
    <a class="item" href="${missionHash(mission)}">${missionMark(mission)}<span class="body"><span class="title" title="${mission.title}">${mission.title}</span><span class="sub" title="${text}">${text}</span></span><span class="meta">${fmtAgo(mission.endedAt || mission.updatedAt)}</span></a>
    ${actsMenu(mission, `past-${mission.id}`, { extra: [hasDiff(mission) && !mission.worktree?.removed && DIFF, redoChoices(mission).length && REDO] })}
  </li>`;
}

const SHOWN = 6;
/** "In progress": every unfinished mission with what can be done about it. */
export function jobsBlock(missions, { part, open, title = t('In progress', 'Đang làm') }) {
  if (!missions.length) return '';
  const shown = open ? missions : missions.slice(0, SHOWN);
  return html`<section class="block jobs" data-key="jobs">
    <header><h2>${title} <span class="count">${missions.length}</span></h2></header>
    <ul>${shown.map(jobRow)}</ul>
    ${missions.length > SHOWN ? button(open ? t('Collapse', 'Thu gọn') : t(`Show all ${missions.length} missions`, `Xem cả ${missions.length} nhiệm vụ`), 'open-part', { kind: 'ghost small', data: { part } }) : ''}
  </section>`;
}

/** The project or line whose name stands above a list of missions. */

// ---------------------------------------------------------------- very many of them

const STEP = 50;
/** One line for a mission wherever it stands: what is asked, what it is at, why it waits, what came of it. */
function laneRow(mission, lane) {
  const tasks = tasksOf(mission.id).filter((t) => t.status !== 'skipped');
  const need = lane === 'need' ? needOf(mission) : null;
  const running = tasks.filter((t) => t.status === 'running');
  const task = need?.task || running[0] || (tasks.length === 1 ? tasks[0] : null);
  const other = tasks.length === 1 && !covers(mission.title, tasks[0].title) ? tasks[0].title : '';
  const { text, tone, side } = need
    ? { text: `${WAITS[need.kind][0]}: ${need.text}`, tone: WAITS[need.kind][1] }
    : task && ['running', 'todo'].includes(task.status) && mission.status === 'running' ? taskLine(task, mission) : missionLine(mission);
  const run = lane === 'run' ? runsOfMission(mission.id).find(isLive) : null;
  const when = side || (run ? elapsed(run) : fmtAgo((need && need.at) || mission.endedAt || mission.updatedAt));
  const step = lane === 'ok' ? null : lane === 'run' ? missionActs(mission).first : stepOf(mission, need);
  const diff = hasDiff(mission) && !mission.worktree?.removed;
  return html`<li class="${cls('past', { asks: step })}" data-key="lane-${mission.id}">${same(`row-${mission.id}`, html`<a class="item" href="${missionHash(mission)}">${missionMark(mission)}<span class="body"><span class="title" title="${mission.title}">${mission.title}${other ? html`<span class="muted"> · ${other}</span>` : ''}</span><span class="${cls('sub', tone && tone !== 'muted' && `tone-${tone}`)}" title="${text}">${text}</span></span><span class="meta">${tasks.length > 1 ? html`<span class="wide-only">${tasks.filter((item) => item.status === 'done').length}/${tasks.length} ${t('tasks', 'việc')}</span>` : ''}<span class="when">${when}</span></span></a>`)}
    ${step ? button(step.label, step.action, { kind: 'small secondary', data: { mission: mission.id, ...step.data }, title: step.title, busyKey: step.busyKey, key: `do-${step.action}` }) : ''}
    ${actsMenu(mission, `lane-${mission.id}`, { extra: [diff && DIFF, redoChoices(mission).length && REDO] })}
  </li>`;
}

/**
 * All missions of a line that has very many: cut down to one lane or to some letters of the name.
 * @param at  the line of work, by which its search is remembered
 */
export function laneList(missions, at) {
  const lanes = lanesOf(matching(missions, findOf(at)));
  const all = lanes.reduce((n, l) => n + l.missions.length, 0);
  const shown = ui.lane ? lanes.filter((l) => l.id === ui.lane) : lanes;
  const choice = (id, label, n) => [id, html`${label} <span class="count">${n}</span>`];
  const choices = [choice('', t('All', 'Tất cả'), all), ...LANES.map((l) => [l, lanes.find((x) => x.id === l.id)?.missions.length || 0]).filter(([l, n]) => n || l.id === ui.lane).map(([l, n]) => choice(l.id, l.label, n))];
  return html`<section class="card list lanes-list" data-key="lanes">
    <header class="lanes-bar"><div class="lanes-pick">${segmented(choices, ui.lane, 'pick-lane', {}, { small: true })}</div>${finder(at)}</header>
    ${shown.map((lane) => {
      const part = `lane:${lane.id}:${at}`;
      // Each press shows as many more; the finished ones of a year need not all be drawn.
      const most = (ui.lane || lane.id !== 'ok' ? STEP : 20) + (ui.shown.get(part) || 0);
      return html`<div data-key="group-${lane.id}">${shown.length > 1 ? html`<h3 class="lanes-name l-${lane.id}"><i></i>${lane.label} <span class="count">${lane.missions.length}</span></h3>` : ''}
        <ul>${lane.missions.slice(0, most).map((m) => laneRow(m, lane.id))}</ul>
        ${lane.missions.length > most ? html`<footer>${button(t(`Show ${Math.min(STEP, lane.missions.length - most)} more of ${lane.missions.length - most} remaining`, `Xem thêm ${Math.min(STEP, lane.missions.length - most)} trong ${lane.missions.length - most} nhiệm vụ còn lại`), 'show-more', { kind: 'ghost small', data: { part, by: STEP } })}</footer>` : ''}</div>`;
    })}
    ${shown.length ? '' : empty(findOf(at) ? t(`No missions match «${findOf(at)}».`, `Không có nhiệm vụ nào khớp với «${findOf(at)}».`) : t('No missions here.', 'Không có nhiệm vụ nào ở mục này.'))}
  </section>`;
}
