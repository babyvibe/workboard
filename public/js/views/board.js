// The other ways to look at a mission: its tasks as a board, what happened in order, and the report.
import { cls, html } from '../dom.js';
import { fmtAgo, fmtDay, fmtDuration, fmtTokens, fmtWhen, num, plainText, short, usageTotal } from '../format.js';
import { icon } from '../icons.js';
import { rich } from '../rich.js';
import { missionSpend, state, tasksOf, ui } from '../store.js';
import { dots } from './node-menu.js';
import { pendingOf, taskCard } from './nodes.js';
import { attachedFiles, badge, button, empty, mark, spend, taskMark, taskWho } from './parts.js';

// ---------------------------------------------------------------- the board

/** A command that waits for a yes needs the user, although its task is still at work. */
const columnOf = (task) => (pendingOf(task) ? 'needs' : { todo: 'todo', running: 'running', done: 'done', skipped: 'done' }[task.status] || 'needs');
const COLUMNS = [
  { id: 'todo', title: 'Chờ', none: 'Không còn việc chờ' },
  { id: 'running', title: 'Đang chạy', none: 'Chưa có việc nào chạy' },
  { id: 'needs', title: 'Cần bạn', none: 'Không có gì cần bạn' },
  { id: 'done', title: 'Xong', none: 'Chưa có việc xong' },
];

/** Four columns; where they do not fit side by side, one list with what needs the user on top. */
export function missionBoard(mission) {
  const tasks = tasksOf(mission.id);
  if (!tasks.length) return empty(mission.status === 'planning' ? 'Trưởng nhóm đang chia việc, vài phút nữa các việc hiện ở đây.' : 'Nhiệm vụ này chưa có việc nào.');
  return html`<div class="kb" data-key="board">
    ${COLUMNS.map((column) => {
      const items = tasks.filter((t) => columnOf(t) === column.id);
      return html`<section class="${cls('kb-col', `kb-${column.id}`, { none: !items.length })}" data-key="col-${column.id}">
        <header><h2>${column.title}</h2><span class="count">${items.length}</span></header>
        <ul>${items.length ? items.map((task) => html`<li data-key="card-${task.id}">${taskCard(task, mission, { more: dots(task.id, 'việc', 'tc-more') })}</li>`) : html`<li class="kb-none">${column.none}</li>`}</ul>
      </section>`;
    })}
  </div>`;
}

// ---------------------------------------------------------------- what happened, newest first

/** The sign of an entry and what it says: work that ended well, something that needs a look, something that went wrong. */
const SIGNS = {
  plan: ['layers'],
  start: ['play'],
  pause: ['pause'],
  redo: ['retry'],
  'task-start': ['agent'],
  'task-done': ['check', 'ok'],
  'task-failed': ['x', 'bad'],
  'task-blocked': ['bang', 'warn'],
  'task-stop': ['stop'],
  'task-wait': ['clock'],
  'task-merged': ['merge'],
  conflict: ['merge', 'warn'],
  reroute: ['route'],
  approve: ['check', 'ok'],
  skip: ['skip'],
  merge: ['merge', 'ok'],
  discard: ['trash'],
  done: ['flag', 'ok'],
  error: ['alert', 'bad'],
  note: ['doc'],
  check: ['shield'],
  'check-pass': ['shield', 'ok'],
  'check-fix': ['shield', 'warn'],
  ask: ['comment'],
  'verify-ok': ['check', 'ok'],
  'verify-bad': ['x', 'bad'],
};

const FEED = 80;
export function missionFeed(mission) {
  const entries = [...(mission.feed || [])].reverse();
  if (!entries.length) return empty('Chưa có gì. Mỗi bước của đội sẽ hiện ở đây theo thời gian.');
  const part = `feed:${mission.id}`;
  const shown = ui.open.has(part) ? entries : entries.slice(0, FEED);
  const days = [];
  for (const entry of shown) {
    const day = fmtDay(entry.t);
    if (days.at(-1)?.day !== day) days.push({ day, list: [] });
    days.at(-1).list.push(entry);
  }
  return html`<section class="block feed" data-key="feed">
    ${days.map(
      ({ day, list }) => html`<div data-key="day-${day}"><h2>${day === fmtDay(new Date()) ? 'Hôm nay' : day}</h2><ol>
        ${list.map((entry, i) => {
          const [sign, tone] = SIGNS[entry.type] || ['dot'];
          return html`<li data-key="f-${entry.t}-${i}">${mark(tone || 'idle', sign, { big: true })}<div>${entry.taskId && state.tasks.has(entry.taskId) ? html`<button type="button" class="feed-text" data-action="open-task" data-task="${entry.taskId}">${entry.text}</button>` : html`<p class="feed-text">${entry.text}</p>`}${entry.reasons?.length ? html`<p class="small muted">${entry.reasons.join('. ')}</p>` : ''}</div><time class="small muted">${new Date(entry.t).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}</time></li>`;
        })}
      </ol></div>`,
    )}
    ${entries.length > FEED ? button(ui.open.has(part) ? 'Thu gọn' : `Xem cả ${entries.length} dòng`, 'open-part', { kind: 'ghost small', data: { part }, key: 'more' }) : ''}
  </section>`;
}

// ---------------------------------------------------------------- the report

const VERDICT = { pass: ['Đạt', 'ok'], fix: ['Trả lại', 'warn'], unchecked: ['Chưa soát', 'idle'] };
const REQUEST = { pending: ['Chờ xem', 'idle'], triage: ['Trưởng nhóm đang xem', 'idle'], applied: ['Đã giao', 'ok'], failed: ['Chưa xử lý được', 'warn'] };

/** The rounds in which the leader read one task: what it said each time. */
export function reviewList(reviews) {
  if (!reviews?.length) return '';
  return html`<ul class="reviews">
    ${reviews.map((r) => {
      const [label, tone] = VERDICT[r.verdict] || [r.verdict, 'idle'];
      return html`<li>${mark(tone, r.verdict === 'pass' ? 'check' : r.verdict === 'fix' ? 'retry' : 'minus')}<div><p><b>${r.round ? `Lần ${r.round}: ` : ''}${label}</b> <span class="small muted">${[r.by, fmtWhen(r.at)].filter(Boolean).join(', ')}</span></p>${r.summary ? html`<p>${r.summary}</p>` : ''}${r.verdict === 'fix' && r.fix && r.fix !== r.summary ? html`<div class="review-fix">${rich(r.fix)}</div>` : ''}</div></li>`;
    })}
  </ul>`;
}

function taskReport(task) {
  const run = state.runs.get(task.lastRunId);
  const files = task.changedFiles || [];
  return html`<details class="report-task" data-key="rep-${task.id}">
    <summary>${icon('chevron', 's')}${taskMark(task)}<span class="clip">${task.title}</span>${taskWho(task)}</summary>
    <div class="report-body">
      ${task.result ? rich(task.result) : html`<p class="muted">${task.error || (task.status === 'skipped' ? 'Việc này được bỏ qua.' : 'Chưa có báo cáo.')}</p>`}
      ${files.length ? html`<p class="small muted">Đã đổi ${files.length} tệp: ${files.slice(0, 12).map((f, i) => html`${i ? ', ' : ''}<code>${f}</code>`)}${files.length > 12 ? ` và ${files.length - 12} tệp nữa` : ''}</p>` : ''}
      ${reviewList(task.reviews)}
      <p>${button('Mở việc này', 'open-task', { kind: 'ghost small', iconName: 'panel', data: { task: task.id } })}${run?.usage ? html`<span class="small muted"> ${fmtTokens(usageTotal(run.usage))} token ở lượt cuối</span>` : ''}</p>
    </div>
  </details>`;
}

/** Where the result is and what is left to do with it, in full: the head of the page says it in a few words. */
function handed(mission) {
  const wt = mission.worktree;
  if (mission.status !== 'done' || !wt?.parked || wt.removed) return '';
  const d = wt.delivered || {};
  if (d.undone) return 'Các thay đổi đã được lấy ra khỏi thư mục dự án.';
  // Everything the mission has put into the folder and that is not committed yet: it may have handed over more than once.
  const n = (d.all?.length ? d.all : d.files || []).length;
  if (!n) return 'Nhiệm vụ không thay đổi tệp nào so với thư mục dự án.';
  const nth = d.count > 1 ? ` (lần giao thứ ${d.count})` : '';
  if (d.commit) return `Đã commit ${n} tệp lên ${d.commit.branch || 'nhánh đang mở'} (${String(d.commit.sha).slice(0, 8)})${nth}. Chưa đẩy lên đâu cả: bạn đẩy khi sẵn sàng.`;
  return `${n} tệp thay đổi đã nằm trong thư mục dự án${wt.repo ? '' : ', chưa commit'}${nth}, ${fmtAgo(d.at)}. Xem bằng trình soạn thảo của bạn${wt.repo ? '' : ' rồi tự commit và đẩy'}.`;
}

/** The numbers of a mission, and where its result is. */
function summary(mission, tasks) {
  const done = tasks.filter((t) => t.status === 'done');
  const files = new Set(done.flatMap((t) => t.changedFiles || [])).size;
  const sum = (key) => done.reduce((n, t) => n + (t.diffStat?.[key] || 0), 0);
  const from = mission.startedAt || mission.createdAt;
  const took = from ? (mission.endedAt ? Date.parse(mission.endedAt) : Date.now()) - Date.parse(from) : 0;
  const runs = Object.values(missionSpend(mission.id)).reduce((n, s) => n + s.runs, 0);
  const fact = (label, value) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`;
  const where = handed(mission);
  return html`<section class="block report-sum" data-key="rs-sum">
    <dl class="facts">
      ${fact('Việc xong', html`${num(done.length)}<span class="muted">/${num(tasks.filter((t) => t.status !== 'skipped').length)}</span>`)}
      ${fact('Tệp đã đổi', num(files))}
      ${fact('Dòng', html`<span class="add">+${num(sum('added'))}</span> <span class="del">−${num(sum('removed'))}</span>`)}
      ${fact(mission.endedAt || mission.status === 'review' ? 'Từ đầu tới cuối' : 'Từ lúc bắt đầu', took > 0 ? fmtDuration(took) : '–')}
      ${fact('Lượt chạy', num(runs))}
    </dl>
    ${where ? html`<p class="report-where">${where}</p>` : ''}
  </section>`;
}

export function missionReport(mission) {
  const tasks = tasksOf(mission.id);
  const v = mission.verdict;
  const thread = state.threads.get(mission.threadId);
  const section = (id, title, content, side = '') => html`<section class="block" data-key="rs-${id}" id="report-${id}"><header><h2>${title}</h2>${side}</header>${content}</section>`;
  const checks = mission.checks?.results || [];
  const told = mission.report && v?.summary === mission.report;
  const used = spend(missionSpend(mission.id));
  const beside = [
    v &&
      section(
        'verdict',
        'Trưởng nhóm soát',
        html`${v.summary && !told ? rich(v.summary) : ''}<p class="small muted">${[v.by, v.round > 1 && `lần ${v.round}`, v.at && fmtWhen(v.at)].filter(Boolean).join(', ')}</p>${v.fixes?.length ? html`<ul class="points">${v.fixes.map((f) => html`<li>${state.tasks.has(f.taskId) ? html`<b>${state.tasks.get(f.taskId).title}:</b> ` : ''}${f.text}</li>`)}</ul>` : ''}`,
        badge(...(VERDICT[v.verdict] || [v.verdict])),
      ),
    checks.length &&
      section(
        'checks',
        'Lệnh kiểm tra',
        html`<ul class="reviews">${checks.map((r) => html`<li>${mark(r.ok ? 'ok' : 'bad')}<div><p><code>${r.command}</code></p><p class="small muted">${r.ok ? 'Chạy qua' : r.timedOut ? 'Quá 5 phút nên đã dừng' : `Lỗi, mã ${r.code}`}, ${(Math.round(r.ms / 100) / 10).toLocaleString('vi-VN')} giây</p>${r.output && !r.ok ? html`<pre class="out">${r.output}</pre>` : ''}</div></li>`)}</ul>`,
      ),
    mission.summary && section('plan', 'Kế hoạch', rich(mission.summary)),
    mission.context && section('context', 'Cả đội được biết trước', rich(mission.context)),
    used.length && section('spend', 'Đã dùng', html`<div class="detail-spend">${used}</div>`),
    thread?.memory && section('memory', 'Ghi nhớ của luồng', html`${rich(thread.memory)}<p class="small muted">Nhiệm vụ sau trong «${short(thread.title, 50)}» được đọc phần trên.</p>`),
  ].filter(Boolean);
  return html`<div class="report" data-key="report">
    ${summary(mission, tasks)}
    <div class="report-main">
      ${mission.report ? section('text', 'Tổng kết của trưởng nhóm', rich(mission.report)) : ''}
      ${section('tasks', 'Từng việc', tasks.length ? html`<div class="report-tasks">${tasks.map(taskReport)}</div>` : html`<p class="muted">Chưa có việc nào.</p>`, html`<span class="count">${tasks.length}</span>`)}
      ${mission.requests?.length
        ? section(
            'asked',
            'Bạn yêu cầu thêm',
            html`<ul class="said">${mission.requests.map((q) => html`<li><p class="small muted">${fmtWhen(q.at)}${q.from === 'claude' ? ', từ phiên Claude Code' : ''} ${badge(...(REQUEST[q.status] || [q.status]))}</p><p>${plainText(q.text)}</p>${attachedFiles(q.files)}${q.summary || q.did ? html`<p class="muted">${[q.summary, q.did && `Trưởng nhóm đã: ${q.did}`].filter(Boolean).join(' ')}</p>` : ''}</li>`)}</ul>`,
          )
        : ''}
      ${mission.teamNotes?.length
        ? section('notes', 'Điều các agent báo cho nhau', html`<ul class="points">${mission.teamNotes.map((n) => html`<li>${n.text} <span class="small muted">(${short(n.by, 40)})</span></li>`)}</ul><p class="small muted">Việc bắt đầu sau được đọc các dòng này nên không phải tự dò lại.</p>`)
        : ''}
    </div>
    ${beside.length ? html`<div class="report-side">${beside}</div>` : ''}
  </div>`;
}
