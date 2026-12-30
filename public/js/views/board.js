// The other ways to look at a mission: its tasks as a board, what happened in order, and the report.
import { cls, html } from '../dom.js';
import { fmtAgo, fmtDay, fmtDuration, fmtTokens, fmtWhen, num, plainText, short, usageTotal } from '../format.js';
import { isVi, t } from '../i18n.js';
import { icon } from '../icons.js';
import { rich } from '../rich.js';
import { minutesOf, missionSpend, state, tasksOf, ui } from '../store.js';
import { dots } from './node-menu.js';
import { pendingOf, taskCard } from './nodes.js';
import { attachedFiles, badge, button, empty, mark, spend, taskMark, taskWho } from './parts.js';

// ---------------------------------------------------------------- the board

/** A command that waits for a yes needs the user, although its task is still at work. */
const columnOf = (task) => (pendingOf(task) ? 'needs' : { todo: 'todo', running: 'running', done: 'done', skipped: 'done' }[task.status] || 'needs');
const COLUMNS = [
  { id: 'todo', en: 'To do', vi: 'Chờ', noneEn: 'No pending tasks', noneVi: 'Không còn việc chờ' },
  { id: 'running', en: 'Running', vi: 'Đang chạy', noneEn: 'No running tasks', noneVi: 'Chưa có việc nào chạy' },
  { id: 'needs', en: 'Needs you', vi: 'Cần bạn', noneEn: 'Nothing needs your attention', noneVi: 'Không có gì cần bạn' },
  { id: 'done', en: 'Done', vi: 'Xong', noneEn: 'No completed tasks', noneVi: 'Chưa có việc xong' },
];

/** Four columns; where they do not fit side by side, one list with what needs the user on top. */
export function missionBoard(mission) {
  const tasks = tasksOf(mission.id);
  if (!tasks.length) return empty(mission.status === 'planning' ? t('The leader is splitting tasks; they will appear here shortly.', 'Trưởng nhóm đang chia việc, vài phút nữa các việc hiện ở đây.') : t('This mission has no tasks yet.', 'Nhiệm vụ này chưa có việc nào.'));
  return html`<div class="kb" data-key="board">
    ${COLUMNS.map((column) => {
      const items = tasks.filter((t) => columnOf(t) === column.id);
      return html`<section class="${cls('kb-col', `kb-${column.id}`, { none: !items.length })}" data-key="col-${column.id}">
        <header><h2>${t(column.en, column.vi)}</h2><span class="count">${items.length}</span></header>
        <ul>${items.length ? items.map((task) => html`<li data-key="card-${task.id}">${taskCard(task, mission, { more: dots(task.id, t('task', 'việc'), 'tc-more') })}</li>`) : html`<li class="kb-none">${t(column.noneEn, column.noneVi)}</li>`}</ul>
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
  if (!entries.length) return empty(t('Nothing yet. Every step from the team will appear here chronologically.', 'Chưa có gì. Mỗi bước của đội sẽ hiện ở đây theo thời gian.'));
  const part = `feed:${mission.id}`;
  const shown = ui.open.has(part) ? entries : entries.slice(0, FEED);
  const days = [];
  for (const entry of shown) {
    const day = fmtDay(entry.t);
    if (days.at(-1)?.day !== day) days.push({ day, list: [] });
    days.at(-1).list.push(entry);
  }
  const locale = isVi() ? 'vi-VN' : 'en-US';
  return html`<section class="block feed" data-key="feed">
    ${days.map(
      ({ day, list }) => html`<div data-key="day-${day}"><h2>${day === fmtDay(new Date()) ? t('Today', 'Hôm nay') : day}</h2><ol>
        ${list.map((entry, i) => {
          const [sign, tone] = SIGNS[entry.type] || ['dot'];
          return html`<li data-key="f-${entry.t}-${i}">${mark(tone || 'idle', sign, { big: true })}<div>${entry.taskId && state.tasks.has(entry.taskId) ? html`<button type="button" class="feed-text" data-action="open-task" data-task="${entry.taskId}">${entry.text}</button>` : html`<p class="feed-text">${entry.text}</p>`}${entry.reasons?.length ? html`<p class="small muted">${entry.reasons.join('. ')}</p>` : ''}</div><time class="small muted">${new Date(entry.t).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</time></li>`;
        })}
      </ol></div>`,
    )}
    ${entries.length > FEED ? button(ui.open.has(part) ? t('Collapse', 'Thu gọn') : t(`Show all ${entries.length} entries`, `Xem cả ${entries.length} dòng`), 'open-part', { kind: 'ghost small', data: { part }, key: 'more' }) : ''}
  </section>`;
}

// ---------------------------------------------------------------- the report

const verdictInfo = (v) =>
  ({ pass: [t('Passed', 'Đạt'), 'ok'], fix: [t('Returned', 'Trả lại'), 'warn'], unchecked: [t('Unchecked', 'Chưa soát'), 'idle'] })[v] || [v, 'idle'];
const requestInfo = (s) =>
  ({ pending: [t('Pending', 'Chờ xem'), 'idle'], triage: [t('Leader reviewing', 'Trưởng nhóm đang xem'), 'idle'], applied: [t('Assigned', 'Đã giao'), 'ok'], failed: [t('Could not handle', 'Chưa xử lý được'), 'warn'] })[s] || [s];

/** The rounds in which the leader read one task: what it said each time. */
export function reviewList(reviews) {
  if (!reviews?.length) return '';
  return html`<ul class="reviews">
    ${reviews.map((r) => {
      const [label, tone] = verdictInfo(r.verdict);
      return html`<li>${mark(tone, r.verdict === 'pass' ? 'check' : r.verdict === 'fix' ? 'retry' : 'minus')}<div><p><b>${r.round ? t(`Round ${r.round}: `, `Lần ${r.round}: `) : ''}${label}</b> <span class="small muted">${[r.by, fmtWhen(r.at)].filter(Boolean).join(', ')}</span></p>${r.summary ? html`<p>${r.summary}</p>` : ''}${r.verdict === 'fix' && r.fix && r.fix !== r.summary ? html`<div class="review-fix">${rich(r.fix)}</div>` : ''}</div></li>`;
    })}
  </ul>`;
}

function taskReport(task) {
  const run = state.runs.get(task.lastRunId);
  const files = task.changedFiles || [];
  return html`<details class="report-task" data-key="rep-${task.id}">
    <summary>${icon('chevron', 's')}${taskMark(task)}<span class="clip">${task.title}</span>${taskWho(task)}</summary>
    <div class="report-body">
      ${task.result ? rich(task.result) : html`<p class="muted">${task.error || (task.status === 'skipped' ? t('This task was skipped.', 'Việc này được bỏ qua.') : t('No report yet.', 'Chưa có báo cáo.'))}</p>`}
      ${files.length ? html`<p class="small muted">${t(`Changed ${files.length} file${files.length === 1 ? '' : 's'}: `, `Đã đổi ${files.length} tệp: `)}${files.slice(0, 12).map((f, i) => html`${i ? ', ' : ''}<code>${f}</code>`)}${files.length > 12 ? t(` and ${files.length - 12} more`, ` và ${files.length - 12} tệp nữa`) : ''}</p>` : ''}
      ${reviewList(task.reviews)}
      <p>${button(t('Open task', 'Mở việc này'), 'open-task', { kind: 'ghost small', iconName: 'panel', data: { task: task.id } })}${run?.usage ? html`<span class="small muted">${t(` ${fmtTokens(usageTotal(run.usage))} tokens on last run`, ` ${fmtTokens(usageTotal(run.usage))} token ở lượt cuối`)}</span>` : ''}</p>
    </div>
  </details>`;
}

/** Where the result is and what is left to do with it, in full: the head of the page says it in a few words. */
function handed(mission) {
  const wt = mission.worktree;
  if (mission.status !== 'done' || !wt?.parked || wt.removed) return '';
  const d = wt.delivered || {};
  if (d.undone) return t('Changes have been removed from the project folder.', 'Các thay đổi đã được lấy ra khỏi thư mục dự án.');
  // Everything the mission has put into the folder and that is not committed yet: it may have handed over more than once.
  const n = (d.all?.length ? d.all : d.files || []).length;
  if (!n) return t('This mission made no file changes compared to the project folder.', 'Nhiệm vụ không thay đổi tệp nào so với thư mục dự án.');
  const nth = d.count > 1 ? t(` (delivery #${d.count})`, ` (lần giao thứ ${d.count})`) : '';
  if (d.commit) return t(`Committed ${n} file${n === 1 ? '' : 's'} to ${d.commit.branch || 'current branch'} (${String(d.commit.sha).slice(0, 8)})${nth}. Not pushed anywhere: push when ready.`, `Đã commit ${n} tệp lên ${d.commit.branch || 'nhánh đang mở'} (${String(d.commit.sha).slice(0, 8)})${nth}. Chưa đẩy lên đâu cả: bạn đẩy khi sẵn sàng.`);
  return t(`${n} changed file${n === 1 ? '' : 's'} in the project folder${wt.repo ? '' : ', uncommitted'}${nth}, ${fmtAgo(d.at)}. Review in your editor${wt.repo ? '' : ', then commit and push'}.`, `${n} tệp thay đổi đã nằm trong thư mục dự án${wt.repo ? '' : ', chưa commit'}${nth}, ${fmtAgo(d.at)}. Xem bằng trình soạn thảo của bạn${wt.repo ? '' : ' rồi tự commit và đẩy'}.`);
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
      ${fact(t('Tasks done', 'Việc xong'), html`${num(done.length)}<span class="muted">/${num(tasks.filter((t) => t.status !== 'skipped').length)}</span>`)}
      ${fact(t('Files changed', 'Tệp đã đổi'), num(files))}
      ${fact(t('Lines', 'Dòng'), html`<span class="add">+${num(sum('added'))}</span> <span class="del">−${num(sum('removed'))}</span>`)}
      ${fact(mission.endedAt || mission.status === 'review' ? t('Total duration', 'Từ đầu tới cuối') : t('Elapsed', 'Từ lúc bắt đầu'), took > 0 ? fmtDuration(took) : '–')}
      ${fact(t('Runs', 'Lượt chạy'), num(runs))}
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
  const locale = isVi() ? 'vi-VN' : 'en-US';
  const beside = [
    v &&
      section(
        'verdict',
        t('Leader review', 'Trưởng nhóm soát'),
        html`${v.summary && !told ? rich(v.summary) : ''}<p class="small muted">${[v.by, v.round > 1 && t(`round ${v.round}`, `lần ${v.round}`), v.at && fmtWhen(v.at)].filter(Boolean).join(', ')}</p>${v.fixes?.length ? html`<ul class="points">${v.fixes.map((f) => html`<li>${state.tasks.has(f.taskId) ? html`<b>${state.tasks.get(f.taskId).title}:</b> ` : ''}${f.text}</li>`)}</ul>` : ''}`,
        badge(...verdictInfo(v.verdict)),
      ),
    checks.length &&
      section(
        'checks',
        t('Check commands', 'Lệnh kiểm tra'),
        html`<ul class="reviews">${checks.map((r) => html`<li>${mark(r.ok ? 'ok' : 'bad')}<div><p><code>${r.command}</code></p><p class="small muted">${r.ok ? t('Passed', 'Chạy qua') : r.timedOut ? t(`Timed out after ${minutesOf(r)}m`, `Quá ${minutesOf(r)} phút nên đã dừng`) : t(`Failed, exit ${r.code}`, `Lỗi, mã ${r.code}`)}, ${(Math.round(r.ms / 100) / 10).toLocaleString(locale)} ${t('s', 'giây')}</p>${r.output && !r.ok ? html`<pre class="out">${r.output}</pre>` : ''}</div></li>`)}</ul>`,
      ),
    mission.summary && section('plan', t('Plan', 'Kế hoạch'), rich(mission.summary)),
    mission.context && section('context', t('Shared team context', 'Cả đội được biết trước'), rich(mission.context)),
    used.length && section('spend', t('Usage', 'Đã dùng'), html`<div class="detail-spend">${used}</div>`),
    thread?.memory && section('memory', t('Thread memory', 'Ghi nhớ của luồng'), html`${rich(thread.memory)}<p class="small muted">${t(`Future missions in "${short(thread.title, 50)}" read the above.`, `Nhiệm vụ sau trong «${short(thread.title, 50)}» được đọc phần trên.`)}</p>`),
  ].filter(Boolean);
  return html`<div class="report" data-key="report">
    ${summary(mission, tasks)}
    <div class="report-main">
      ${mission.report ? section('text', t('Leader summary', 'Tổng kết của trưởng nhóm'), rich(mission.report)) : ''}
      ${section('tasks', t('Tasks', 'Từng việc'), tasks.length ? html`<div class="report-tasks">${tasks.map(taskReport)}</div>` : html`<p class="muted">${t('No tasks yet.', 'Chưa có việc nào.')}</p>`, html`<span class="count">${tasks.length}</span>`)}
      ${mission.requests?.length
        ? section(
            'asked',
            t('Follow-up requests', 'Bạn yêu cầu thêm'),
            html`<ul class="said">${mission.requests.map((q) => html`<li><p class="small muted">${fmtWhen(q.at)}${q.from === 'claude' ? t(', from Claude Code session', ', từ phiên Claude Code') : ''} ${badge(...requestInfo(q.status))}</p><p>${plainText(q.text)}</p>${attachedFiles(q.files)}${q.summary || q.did ? html`<p class="muted">${[q.summary, q.did && t(`Leader: ${q.did}`, `Trưởng nhóm đã: ${q.did}`)].filter(Boolean).join(' ')}</p>` : ''}</li>`)}</ul>`,
          )
        : ''}
      ${mission.teamNotes?.length
        ? section('notes', t('Team notes', 'Điều các agent báo cho nhau'), html`<ul class="points">${mission.teamNotes.map((n) => html`<li>${n.text} <span class="small muted">(${short(n.by, 40)})</span></li>`)}</ul><p class="small muted">${t('Later tasks read these notes so they do not have to re-investigate.', 'Việc bắt đầu sau được đọc các dòng này nên không phải tự dò lại.')}</p>`)
        : ''}
    </div>
    ${beside.length ? html`<div class="report-side">${beside}</div>` : ''}
  </div>`;
}
