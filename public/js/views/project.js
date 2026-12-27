// A project's page. First its workflow: the lines of work with their missions and tasks as one picture.
// Beside it the same as lists, with how the last two weeks went; Claude Code's own sessions in this
// folder; and the project's settings.
import { cls, html } from '../dom.js';
import { colour } from '../flow.js';
import { ENTRY, MODE, PERMISSION, PROVIDER, compact, fmtAgo, fmtDay, fmtSpan, fmtTokens, num, short, shortPath } from '../format.js';
import { glyph, icon } from '../icons.js';
import { readProject } from '../numbers.js';
import { attention, missionsOf, missionsOfThread, state, threadActivity, threadHash, threadsOf, ui } from '../store.js';
import { agentsMenu, agentsNow } from './agents.js';
import { asksBlock, missionTitle } from './asks.js';
import { teamNotice } from './accounts.js';
import { composer, giveBox } from './composer.js';
import { jobsBlock, unfinished } from './jobs.js';
import { button, empty, menu, missionLine, missionMark, notice, option, tabs, who } from './parts.js';
import { projectSettings } from './project-settings.js';
import { projectTree } from './tree.js';
import { EXAMPLES, narrow, projectFlow } from './workflow.js';

// ---------------------------------------------------------------- the head

/** Where the project is: its folder, the branch that is open, what is not committed there. */
function whereabouts(project) {
  const repo = project.repo || {};
  return html`<p class="under small">
    <button type="button" class="path" data-action="open-workspace-folder" data-workspace="${project.id}" title="Mở thư mục ${project.path}">${icon('folder', 's')}<span class="clip">${shortPath(project.path)}</span></button>
    ${repo.isGit ? html`<span>${icon('branch', 's')}${repo.branch || 'chưa có nhánh'}</span>${repo.dirty ? html`<span>${num(repo.dirty)} thay đổi chưa commit</span>` : ''}` : html`<span>không dùng git</span>`}
  </p>`;
}

function head(project) {
  return html`<header class="page-head">
    <div><h1>${project.name}</h1>${whereabouts(project)}</div>
    <div class="acts">${agentsMenu('agents-project')}${menu(
      'project',
      icon('more'),
      () => [
        option('Mở thư mục', 'open-workspace-folder', { iconName: 'folder', data: { workspace: project.id } }),
        option('Cài đặt dự án', 'set-ws-tab', { iconName: 'settings', data: { tab: 'settings' } }),
        html`<hr />`,
        option('Xoá dự án khỏi bảng', 'ask-remove-workspace', { iconName: 'trash', danger: true, data: { workspace: project.id }, hint: 'Thư mục và mã nguồn giữ nguyên' }),
      ],
      { kind: 'btn icon-only head-btn', title: 'Thao tác khác' },
    )}</div>
  </header>`;
}

// ---------------------------------------------------------------- the lines of work

function lineRow(thread) {
  const missions = missionsOfThread(thread.id);
  const newest = missions[0];
  const line = newest ? missionLine(newest) : { text: 'Chưa có nhiệm vụ nào', tone: '' };
  const named = newest && newest.title !== thread.title ? `${short(newest.title, 60)}: ` : '';
  return html`<a class="item" data-key="ln-${thread.id}" href="${threadHash(thread)}">
    ${newest ? missionMark(newest) : icon('layers', 'lead')}
    <span class="body"><span class="title" title="${thread.title}">${thread.title}</span><span class="sub" title="${named}${line.text}">${named}<span class="${line.tone ? `tone-${line.tone}` : ''}">${line.text}</span></span></span>
    <span class="meta"><span class="wide-only">${missions.length} nhiệm vụ</span><span class="when">${fmtAgo(threadActivity(thread))}</span></span>
  </a>`;
}

const LINES = 20;
function linesBlock(project) {
  const all = threadsOf(project.id);
  const open = all.filter((t) => !t.archived);
  const put = all.filter((t) => t.archived);
  if (!all.length) return '';
  const part = `lines:${project.id}`;
  const every = ui.open.has(part);
  return html`<section class="card list" data-key="lines">
    <header><h2>Luồng việc <span class="count">${open.length}</span></h2><p class="small">Mỗi luồng giữ ghi nhớ riêng: giao tiếp trong luồng thì đội không phải tìm hiểu lại từ đầu.</p></header>
    ${open.slice(0, every ? undefined : LINES).map(lineRow)}
    ${open.length > LINES ? html`<footer>${button(every ? 'Thu gọn' : `Xem cả ${open.length} luồng`, 'open-part', { kind: 'ghost small', data: { part } })}</footer>` : ''}
    ${put.length ? html`<details class="fold" data-key="put"><summary>${icon('chevron')}${put.length} luồng đã lưu trữ</summary>${put.map(lineRow)}</details>` : ''}
  </section>`;
}

const nothingYet = (project) => html`<section class="card start" data-key="start">
  <h2>Chưa giao việc nào ở dự án này</h2>
  <p class="muted">Viết điều bạn muốn vào ô trên, càng cụ thể càng tốt. Trưởng nhóm đọc mã, chia thành từng việc rồi giao cho agent hợp với độ khó. Chưa biết bắt đầu từ đâu thì thử một câu:</p>
  <div class="wrap">${EXAMPLES.map((text) => button(text, 'use-example', { kind: 'small secondary', data: { box: `composer:${project.id}:new`, text } }))}</div>
</section>`;

// ---------------------------------------------------------------- the side: two weeks in numbers, how the team works here

/** Fourteen bars, one per day; what a bar says is there for the pointer and for a screen reader. */
function dayBars(days) {
  const top = Math.max(...days.map((d) => d.done), 1);
  const words = (d) => `${fmtDay(d.at)}: ${d.done ? `${num(d.done)} việc xong` : 'không có việc xong'}${d.total ? `, ${compact(d.total)} token` : ''}`;
  return html`<figure class="days"><ol aria-label="Việc xong mỗi ngày">${days.map((d, i) => html`<li title="${words(d)}" class="${cls({ on: i === days.length - 1 })}"><i style="height:${d.done ? Math.max(6, (d.done / top) * 100) : 0}%"></i><span class="sr">${words(d)}</span></li>`)}</ol>
    <figcaption class="small muted"><span>${fmtDay(days[0].at)}</span><span>hôm nay</span></figcaption></figure>`;
}

function fortnight(project) {
  const r = readProject(project.id);
  if (!r.runs) return '';
  const fact = (value, label, title = '') => html`<div${title ? html` title="${title}"` : ''}><dt>${label}</dt><dd>${value}</dd></div>`;
  const all = r.who.reduce((n, w) => n + w.tokens, 0) || 1;
  return html`<section class="block" data-key="fortnight">
    <header><h2>14 ngày qua</h2></header>
    <dl class="facts">
      ${fact(num(r.done), 'việc xong')}
      ${r.add + r.del || !r.files ? fact(html`+${compact(r.add)} <span class="muted">−${compact(r.del)}</span>`, 'dòng mã') : fact(num(r.files), 'tệp đã đổi')}
      ${fact(fmtSpan(r.agent), 'agent làm việc', 'Cộng giờ của mọi agent, kể cả lúc chạy song song')}
      ${fact(compact(r.total), 'token')}
    </dl>
    ${dayBars(r.days)}
    <div class="share" role="img" aria-label="Phần token của từng bên">${r.who.map((w) => html`<i style="flex-grow:${Math.max(0.02, w.tokens / all)};background:${colour(w.v)}"></i>`)}</div>
    <ul class="share-list small">${r.who.map((w) => html`<li>${glyph(w.v)}<span>${PROVIDER[w.v]}</span><span class="muted">${w.tasks} việc</span><span>${compact(w.tokens)} token</span></li>`)}</ul>
  </section>`;
}

/** The settings that shape how work goes here, in a word each. */
function ways(project) {
  const s = project.settings || {};
  const run = state.settings.run;
  const apart = s.isolation === 'worktree';
  const direct = (s.handover || run.handover) === 'direct';
  const commits = s.autoCommit ?? run.autoCommit;
  const mode = s.routingMode || state.settings.routing.mode;
  const row = (label, value, title = '') => html`<div${title ? html` title="${title}"` : ''}><dt class="muted">${label}</dt><dd>${value}</dd></div>`;
  return html`<section class="block" data-key="ways">
    <header><h2>Cách đội làm ở đây</h2><span class="grow"></span>${button('Đổi', 'set-ws-tab', { kind: 'ghost small', data: { tab: 'settings' } })}</header>
    <dl class="ways">
      ${row('Nơi làm', apart ? 'Thư mục riêng của đội' : 'Thẳng trong dự án')}
      ${row('Xong thì', !apart ? 'Đã nằm trong dự án' : !direct ? 'Giữ trên nhánh, chờ gộp' : commits && project.repo?.isGit ? 'Vào dự án và commit' : 'Vào dự án, chưa commit')}
      ${row('Giao cho', `${MODE[mode].label}${s.routingMode ? ' (riêng dự án)' : ''}`)}
      ${row('Lệnh cần duyệt', PERMISSION[s.permission || run.permission].label)}
      ${row('Kiểm tra', s.checks?.length ? html`<code>${short(s.checks[0], 28)}</code>${s.checks.length > 1 ? ` và ${s.checks.length - 1} lệnh` : ''}` : 'Chưa đặt lệnh nào')}
      ${row('Chạy cùng lúc', `${agentsNow()} agent, chung cả bảng`)}
    </dl>
  </section>`;
}

// ---------------------------------------------------------------- sessions Claude Code already has here

/** Above this a session reads so much with every step that a fresh request is usually the better deal. */
export const HEAVY = 150_000;

function sessionRow(project, session) {
  const heavy = (session.context || 0) > HEAVY;
  const last = session.lastPrompt && session.lastPrompt !== session.title ? `Câu gần nhất: ${session.lastPrompt}` : '';
  const data = { workspace: project.id, session: session.id };
  const where = ENTRY[session.entrypoint];
  return html`<li class="session" data-key="ses-${session.id}">
    <span class="body"><span class="title clip" title="${session.title}">${session.title}</span>${last ? html`<span class="sub clip" title="${last}">${last}</span>` : ''}
      <span class="session-meta small muted">${session.provider ? who(session.provider, session.model) : session.model ? html`<span>${session.model}</span>` : ''}${session.context ? html`<span class="${heavy ? 'tone-warn' : ''}" title="Mỗi bước làm tiếp trong phiên đều đọc lại chừng này token">${fmtTokens(session.context)} token ngữ cảnh</span>` : ''}<span>${session.active ? 'đang mở, ' : ''}${fmtAgo(session.updatedAt)}${where ? `, ${where}` : ''}</span></span></span>
    <span class="wrap">${button('Làm tiếp', 'open-continue-session', { kind: 'small secondary', data, title: 'Giao việc tiếp cho phiên này. Workboard làm trên một bản sao, phiên gốc giữ nguyên.' })}${button('', 'open-session-terminal', { kind: 'small ghost', iconName: 'terminal', data, title: 'Mở phiên này trong Claude Code ở cửa sổ terminal' })}</span>
  </li>`;
}

const SESSIONS = 8;
function sessionsTab(project) {
  const entry = ui.claude.sessions.get(project.id);
  const list = entry?.list || [];
  const body = () => {
    if (entry?.error) return notice({ tone: 'bad', flat: true, text: entry.error, actions: button('Đọc lại', 'reload-sessions', { data: { workspace: project.id } }) });
    if (!list.length) return empty(!entry || entry.loading ? 'Đang đọc các phiên Claude Code của thư mục này…' : 'Claude Code chưa có phiên nào trong thư mục này. Các phiên do Workboard tự chạy không tính.');
    return html`<ul>${list.slice(0, entry.more ? 60 : SESSIONS).map((s) => sessionRow(project, s))}</ul>
      ${list.length > SESSIONS && !entry.more ? button(`Xem cả ${list.length} phiên`, 'more-sessions', { kind: 'ghost small', data: { workspace: project.id } }) : ''}`;
  };
  return html`<section class="block sessions" data-key="sessions">
    <header><h2>Phiên Claude Code trong thư mục này</h2><span class="grow"></span>${button('', 'reload-sessions', { kind: 'ghost small', iconName: 'retry', data: { workspace: project.id }, title: 'Đọc lại' })}</header>
    <p class="muted">Các phiên bạn đã chat trong app Claude hoặc terminal. Làm tiếp một phiên thì agent biết sẵn những gì phiên đó đã biết, nhưng mỗi bước phải đọc lại toàn bộ ngữ cảnh. Việc không liên quan thì giao mới sẽ rẻ hơn nhiều.</p>
    ${body()}
  </section>`;
}

// ---------------------------------------------------------------- the page

function overview(project) {
  const missions = missionsOf(project.id);
  const now = unfinished(missions);
  const waiting = attention().filter((a) => a.mission.workspaceId === project.id);
  const part = `jobs:${project.id}`;
  return html`<div class="split" data-key="overview">
    <div class="split-main">
      ${composer(project, null)}
      ${asksBlock(waiting, `asks:${project.id}`, missionTitle)}
      ${jobsBlock(now, { part, open: ui.open.has(part) })}
      ${missions.length ? linesBlock(project) : nothingYet(project)}
    </div>
    <aside class="split-side">${fortnight(project)}${ways(project)}</aside>
  </div>`;
}

export function projectPage(project) {
  const lines = threadsOf(project.id).filter((t) => !t.archived).length;
  const sessions = ui.claude.sessions.get(project.id)?.list.length || 0;
  const tab = ['list', 'sessions', 'settings'].includes(ui.wsTab) ? ui.wsTab : 'flow';
  const flow = tab === 'flow' && !narrow();
  const give = tab === 'flow' ? giveBox({ project }) : '';
  const body = { settings: projectSettings, sessions: sessionsTab, list: overview, flow: (p) => (flow ? projectFlow(p, give) : html`${projectTree(p)}<footer class="page-foot">${give}</footer>`) }[tab](project);
  return html`<div class="${cls('page', { fill: flow })}" data-key="project-${project.id}">
    ${head(project)}
    ${tab === 'flow' ? teamNotice() : ''}
    ${tabs([['flow', 'Workflow'], ['list', 'Danh sách', lines], ['sessions', 'Phiên Claude Code', sessions], ['settings', 'Cài đặt dự án']], tab, 'set-ws-tab')}
    ${body}
  </div>`;
}
