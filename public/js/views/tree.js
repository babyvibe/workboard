// The workflow where a picture would be a stamp, as on a phone: the same nodes, joined by lines, running
// down the page. Every level has one, and a tap leads to the same places.
import { cls, html } from '../dom.js';
import { scene } from '../canvas.js';
import { layered } from '../layout.js';
import { missionsOf, missionsOfThread, state, tasksOf, threadsOf, ui } from '../store.js';
import { isDone, unfinished } from './jobs.js';
import { dots, mayEdit } from './node-menu.js';
import * as N from './nodes.js';
import { EMPTY, EXAMPLES, arrowsOf, chips, graphOf, groupsOf, missionKind } from './workflow.js';

const START = 'start';
const END = 'end';
/** Of several arrows that meet in one line, the one that says the most. */
const ORDER = ['bad', 'wait', 'live', 'ready', 'ok', 'todo'];
const strongest = (kinds) => ORDER.find((k) => kinds.includes(k)) || 'todo';
/** The numbers on top; a tap goes to the next one of them. */
const numbers = (missions) => chips((scene.groups = groupsOf(missions)));

// ---------------------------------------------------------------- a mission

export function missionTree(mission) {
  const { tasks, asks, edges, ends } = graphOf(mission);
  const say = arrowsOf(mission);
  const nodes = [{ id: START, w: 1, h: 1 }, ...asks.map((r) => ({ id: `ask-${r.id}`, w: 1, h: 1 })), ...tasks.map((t) => ({ id: t.id, w: 1, h: 1 }))];
  const at = layered(nodes, edges).at;
  const steps = [];
  for (const { id } of nodes.slice(1)) (steps[at.get(id).step] ||= []).push(id);
  const into = (id) => strongest(edges.filter(([, to]) => to === id).map(([from]) => say(from, id).kind));
  const link = mayEdit(mission);
  const card = (id) => {
    const task = state.tasks.get(id);
    return task ? N.taskCard(task, mission, { more: dots(id, 'việc', 'tc-more') }) : N.askCard(asks.find((r) => `ask-${r.id}` === id));
  };
  const step = (ids, i) =>
    ids.length === 1
      ? html`<li class="tree-one k-${into(ids[0])}" data-key="step-${ids[0]}">${card(ids[0])}</li>`
      : html`<li class="tree-many k-${strongest(ids.map(into))}" data-key="step-${i}"><p class="small muted">${ids.length} việc song song</p><ul>${ids.map((id) => html`<li class="k-${into(id)}" data-key="tr-${id}">${card(id)}</li>`)}</ul></li>`;
  const last = tasks.length || asks.length ? strongest(ends.map((id) => say(id, END).kind)) : 'todo';
  return html`<div class="tree-wrap" data-key="tree">
    ${numbers([mission])}
    <ol class="${cls('tree', { editable: link })}">
      <li class="tree-one first" data-key="step-start">${N.startCard(mission)}</li>
      ${tasks.length || asks.length ? steps.filter(Boolean).map(step) : mission.status === 'planning' || mission.redoing ? [1, 2].map((i) => html`<li class="tree-one k-todo" data-key="ghost-${i}">${N.ghost('card')}</li>`) : ''}
      ${N.gateOf(mission).map((s, i) => html`<li class="tree-one k-${s.kind === 'run' ? 'live' : s.kind}" data-key="gate-${i}">${N.gateRow([s])}</li>`)}
      <li class="tree-one k-${last}" data-key="step-end">${N.endCard(mission)}</li>
    </ol>
  </div>`;
}

// ---------------------------------------------------------------- the levels above

const squares = (tasks, mission) => html`<div class="tree-dots">${tasks.map((t) => N.taskDot(t, mission))}</div>`;

/** One that is not finished: every task as a square, and those that run or need the user in words. */
function missionBranch(mission) {
  const tasks = tasksOf(mission.id);
  const told = tasks.filter((t) => ['run', 'wait', 'bad'].includes(N.lookOf(t).kind));
  return html`<li class="k-${missionKind(mission)} big" data-key="tm-${mission.id}"><div class="mf is-${mission.status}">${N.missionHead(mission, { more: dots(mission.id, 'nhiệm vụ', 'mf-more') })}
    ${tasks.length ? squares(tasks, mission) : ''}${told.length ? html`<ul class="tree-told">${told.map((t) => html`<li data-key="tt-${t.id}">${N.taskStrip(t, mission)}</li>`)}</ul>` : ''}</div></li>`;
}

function pastBranch(mission) {
  const tasks = tasksOf(mission.id);
  return html`<li class="k-ok" data-key="tm-${mission.id}"><div class="mp">${N.pastHead(mission)}${tasks.length ? squares(tasks, mission) : ''}</div></li>`;
}

/** What a line of work holds: what is unfinished first, then the finished ones behind one box. */
function lineBranch(thread, missions, { all = false } = {}) {
  const now = unfinished(missions);
  const past = missions.filter(isDone);
  const open = all || ui.open.has(`past:${thread.id}`);
  if (!missions.length) return html`<ul class="tree-sub"><li class="k-todo">${N.firstBox(thread)}</li></ul>`;
  return html`<ul class="tree-sub">
    ${now.map(missionBranch)}
    ${past.length && !all ? html`<li class="k-ok" data-key="fold">${N.foldBox(thread, past.length, open)}</li>` : ''}
    ${open ? past.map(pastBranch) : ''}
  </ul>`;
}

export function projectTree(project) {
  const every = threadsOf(project.id).filter((t) => !t.archived);
  const blank = every.filter((t) => !missionsOfThread(t.id).length);
  const many = blank.length > EMPTY;
  const open = ui.open.has(`empty:${project.id}`);
  const threads = [...every.filter((t) => !blank.includes(t)), ...(many ? [] : blank)];
  const all = missionsOf(project.id);
  const loose = all.filter((m) => !state.threads.has(m.threadId));
  return html`<div class="tree-wrap" data-key="tree">
    ${numbers(all)}
    ${every.length || loose.length
      ? html`<ul class="tree-lines">
          ${threads.map((t) => html`<li data-key="tl-${t.id}">${N.lineBox(t)}${lineBranch(t, missionsOfThread(t.id))}</li>`)}
          ${loose.length ? html`<li data-key="tl-loose">${N.looseBox(loose)}${lineBranch({ id: 'loose' }, loose)}</li>` : ''}
          ${many ? html`<li data-key="tl-empty">${N.emptyBox({ project: project.id, n: blank.length, open })}</li>` : ''}
          ${many && open ? blank.map((t) => html`<li data-key="tl-${t.id}">${N.lineBox(t)}</li>`) : ''}
        </ul>`
      : html`<ul class="tree-lines"><li data-key="tl-none">${N.projectBox(project)}<ul class="tree-sub">${EXAMPLES.map((text) => html`<li class="k-todo">${N.tryBox(project, text)}</li>`)}</ul></li></ul>`}
  </div>`;
}

export function lineTree(thread) {
  const missions = missionsOfThread(thread.id);
  return html`<div class="tree-wrap" data-key="tree">
    ${numbers(missions)}
    <ul class="tree-lines"><li data-key="tl-${thread.id}">${N.lineRoot(thread)}${lineBranch(thread, missions, { all: missions.length <= 12 })}</li></ul>
  </div>`;
}

