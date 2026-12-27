// Missions as rows. One that is not finished says what is being done right now and can be paused or done
// again from here; a finished one is a single line with what came out of it.
import { cls, html } from '../dom.js';
import { fmtAgo, fmtSpan } from '../format.js';
import { glyph, icon } from '../icons.js';
import { isClosed, isLive, missionHash, missionWait, redoChoices, runsOfMission, tasksOf } from '../store.js';
import { DIFF, REDO, actButton, actsMenu, hasDiff, missionActs, redoButton } from './acts.js';
import { button, currentRun, missionLine, missionMark, strip, taskLine } from './parts.js';

const MOVING = ['planning', 'checking', 'verifying', 'wrapping'];
/** At work first, then what needs the user, what has to be looked at, what waits, what stands still. */
function rank(mission) {
  if (mission.redoing || mission.starting || MOVING.includes(mission.status) || runsOfMission(mission.id).some(isLive)) return 0;
  if (missionWait(mission)) return 3;
  return { attention: 1, draft: 1, review: 2, paused: 4, planned: 5 }[mission.status] ?? 0;
}
export const isDone = (mission) => ['done', 'discarded'].includes(mission.status) || isClosed(mission);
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
      ${tasks.length ? html`<p class="job-count small muted">${strip(tasks)}<span>${done}/${tasks.length} việc xong</span>${clock ? html`<span>${clock}</span>` : ''}</p>` : ''}
      ${running.length && !mission.redoing
        ? html`<ul class="job-now">${running.slice(0, TASKS).map((t) => nowRow(t, mission))}${running.length > TASKS ? html`<li class="small muted" data-key="more">và ${running.length - TASKS} việc nữa đang chạy</li>` : ''}</ul>`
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
/** "Đang làm": every unfinished mission with what can be done about it. */
export function jobsBlock(missions, { part, open, title = 'Đang làm' }) {
  if (!missions.length) return '';
  const shown = open ? missions : missions.slice(0, SHOWN);
  return html`<section class="block jobs" data-key="jobs">
    <header><h2>${title} <span class="count">${missions.length}</span></h2></header>
    <ul>${shown.map(jobRow)}</ul>
    ${missions.length > SHOWN ? button(open ? 'Thu gọn' : `Xem cả ${missions.length} nhiệm vụ`, 'open-part', { kind: 'ghost small', data: { part } }) : ''}
  </section>`;
}

/** The project or line whose name stands above a list of missions. */
