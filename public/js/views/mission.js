// A mission's page: where it stands and what can be done about it, then its workflow, its tasks as a
// board, what happened in order, and the report. What is said to the team goes in at the foot.
import { cls, html, raw } from '../dom.js';
import { PROVIDERS, REVIEW, fmtAgo, fmtDuration, plainText, short } from '../format.js';
import { icon } from '../icons.js';
import { isClosed, isOpenMission, missionHash, missionSpend, missionWait, redoChoices, tasksOf, ui } from '../store.js';
import { waitNotice } from './accounts.js';
import { DIFF, actButton, actsMenu, hasDiff, missionActs, redoButton } from './acts.js';
import { agentsMenu } from './agents.js';
import { missionBoard, missionFeed, missionReport } from './board.js';
import { reviewOptions, seatLeader } from './composer.js';
import { prLink } from './line.js';
import { IN_LINE, assignPair, attachedFiles, button, missionLine, missionMark, notice, select, spend, tabs, menu } from './parts.js';
import { mayEdit } from './node-menu.js';
import { lastSaid, sayBar } from './say.js';
import { missionTree } from './tree.js';
import { missionFlow, narrow } from './workflow.js';

// ---------------------------------------------------------------- the head

function head(mission) {
  const { text, tone } = missionLine(mission);
  const { first } = missionActs(mission);
  const queued = tasksOf(mission.id).some((t) => t.status === 'todo' && IN_LINE.test(t.wait || ''));
  return html`<header class="page-head mission-head">
    ${missionMark(mission, { big: true })}
    <div><h1 title="${mission.title}">${mission.title}</h1><p class="${cls('under-line', tone ? `tone-${tone}` : 'muted')}" title="${text}">${text}</p></div>
    <div class="acts">
      ${queued ? agentsMenu('agents-mission') : ''}
      ${hasDiff(mission) ? actButton(mission, DIFF, 'head-btn wide-only') : ''}${redoChoices(mission).length ? redoButton(mission, 'head-btn') : ''}
      ${first ? actButton(mission, first, cls('head-btn', first.kind)) : ''}
      ${actsMenu(mission, 'mission-more', { kind: 'btn icon-only head-btn', extra: [hasDiff(mission) && DIFF] })}
    </div>
  </header>`;
}

// ---------------------------------------------------------------- what the user should know, at most two at a time

/** The project's own check commands failed on the result: what they said, and handing it to the team. */
function checksNotice(mission) {
  const c = mission.checks;
  const bad = !c?.running && mission.status !== 'verifying' && c?.results?.find((r) => !r.ok);
  if (!bad) return '';
  return notice({
    tone: 'bad',
    key: 'checks',
    title: html`Lệnh kiểm tra của dự án báo lỗi: <code>${bad.command}</code> ${bad.timedOut ? '(quá 5 phút nên đã dừng)' : `(mã ${bad.code})`}`,
    text: bad.output ? html`<details class="more" data-key="checks-out"><summary>${icon('chevron', 's')}Xem lệnh in ra gì</summary><pre class="out">${bad.output}</pre></details>` : '',
    actions: html`${isOpenMission(mission) ? button('Giao đội sửa cho qua', 'fix-checks', { data: { mission: mission.id }, busyKey: `followup:${mission.id}`, title: 'Gửi những gì lệnh in ra cho đội như một yêu cầu thêm' }) : ''}${isClosed(mission) ? '' : button('Chạy lại lệnh', 'verify-mission', { kind: 'ghost', iconName: 'retry', data: { mission: mission.id }, busyKey: `verify:${mission.id}` })}`,
  });
}

/** The leader looked at the whole and is not satisfied. */
function verdictNotice(mission) {
  const v = mission.verdict;
  // A verdict is about a finished result: once the mission moves again it no longer describes it.
  if (v?.verdict !== 'fix' || !['review', 'done'].includes(mission.status)) return '';
  const tasks = new Map(tasksOf(mission.id).map((t) => [t.id, t]));
  const summary = v.summary || '';
  const fixes = v.fixes || [];
  return notice({
    tone: 'warn',
    iconName: 'shield',
    key: 'verdict',
    title: `Trưởng nhóm chưa duyệt kết quả${v.round > 1 ? ` (lần ${v.round})` : ''}`,
    text: html`<p>${short(summary, 280)}</p>${fixes.length || summary.length > 280
      ? html`<details class="more" data-key="verdict-all"><summary>${icon('chevron', 's')}Xem đủ${fixes.length ? `, ${fixes.length} chỗ cần sửa` : ''}</summary>${summary.length > 280 ? html`<p>${summary}</p>` : ''}${fixes.length ? html`<ul class="points">${fixes.map((f) => html`<li>${tasks.has(f.taskId) ? html`<b>${short(tasks.get(f.taskId).title, 60)}:</b> ` : ''}${f.text}</li>`)}</ul>` : ''}</details>`
      : ''}`,
    actions: isOpenMission(mission) ? button('Nhờ soát lại', 'review-mission', { data: { mission: mission.id }, busyKey: `mission:${mission.id}`, title: 'Muốn đội sửa thì viết ở ô cuối trang. Thấy đã ổn thì vẫn nhận kết quả được.' }) : '',
  });
}

function overlapNotice(mission) {
  const wt = mission.worktree;
  if (!mission.overlaps?.length || wt?.removed || wt?.parked) return '';
  return notice({
    tone: 'warn',
    key: 'overlaps',
    title: 'Sửa trùng tệp với nhiệm vụ khác',
    text: html`${mission.overlaps.map((o, i) => html`${i ? ', ' : ''}<a class="link" href="${missionHash({ id: o.missionId, workspaceId: mission.workspaceId })}">${short(o.title, 60)}</a>`)} cũng đang sửa <code>${mission.overlaps[0].file}</code>. Gộp nhiệm vụ đó trước thì tránh được xung đột lúc gộp.`,
  });
}

function notices(mission) {
  const waits = mission.planWait || mission.finalWait || missionWait(mission);
  const line = missionLine(mission).text;
  const said = [
    waitNotice(mission),
    checksNotice(mission),
    verdictNotice(mission),
    !waits && mission.note && !line.includes(mission.note) ? notice({ tone: 'warn', key: 'note', text: mission.note }) : '',
    overlapNotice(mission),
  ].filter((n) => String(n));
  if (!said.length) return '';
  const part = `notices:${mission.id}`;
  const all = ui.open.has(part);
  return html`<div class="notices" data-key="notices">${said.slice(0, all ? undefined : 2)}${said.length > 2 ? button(all ? 'Thu gọn' : `Xem thêm ${said.length - 2} thông báo`, 'open-part', { kind: 'ghost small', data: { part }, key: 'more' }) : ''}</div>`;
}

// ---------------------------------------------------------------- behind "Chi tiết"

const LED_BY_CHAT = (mission) => mission.origin === 'claude' && mission.mode === 'manual';

function details(mission) {
  const wt = mission.worktree;
  const data = { mission: mission.id };
  const goal = plainText(mission.goal);
  const from = mission.startedAt ? Date.parse(mission.startedAt) : 0;
  const row = (label, value) => html`<div><dt class="muted">${label}</dt><dd>${value}</dd></div>`;
  const used = spend(missionSpend(mission.id));
  const still = isClosed(mission);
  return html`<div class="detail">
    <section><h3>Yêu cầu</h3><p class="detail-goal">${goal}</p>${attachedFiles(mission.attachments)}</section>
    <dl class="ways">
      ${row('Giao lúc', `${fmtAgo(mission.createdAt)}${mission.origin === 'claude' ? ', từ một phiên Claude Code' : ''}`)}
      ${from ? row('Đã chạy', fmtDuration((mission.endedAt ? Date.parse(mission.endedAt) : Date.now()) - from)) : ''}
      ${wt && !still ? row('Làm ở', wt.direct ? 'Thư mục riêng của đội, xong thì đưa vào dự án' : html`${icon('branch', 's')} <code>${wt.branch}</code>`) : ''}
      ${mission.pr ? row('Đã đẩy', prLink(mission.pr)) : ''}
      ${mission.toolset === 'full' ? row('Công cụ', 'Đầy đủ: có cả MCP, skill và plugin của bạn') : ''}
      ${used.length ? row('Đã dùng', html`<span class="detail-spend">${used}</span>`) : ''}
    </dl>
    ${LED_BY_CHAT(mission)
      ? html`<p class="small muted">Phiên Claude Code bạn đang chat lập kế hoạch và tự xem kết quả của nhiệm vụ này.</p>`
      : still
        ? ''
        : html`<section class="detail-set"><h3>Cho các lượt sắp tới</h3>
            <label class="field"><span>Trưởng nhóm</span>${assignPair(mission.leaderAssign, { change: 'mission-leader', data, first: 'Theo cài đặt', effortFirst: 'Suy nghĩ mặc định' })}<small>Theo cài đặt là ${seatLeader() || 'model trưởng nhóm của bên nhận việc'}.</small></label>
            <label class="field"><span>Soát lại</span>${select('review', reviewOptions(null), mission.review || 'off', { change: 'mission-review', data, klass: 'wide', label: 'Soát lại' })}<small>${REVIEW[mission.review || 'off'].hint}</small></label>
            <label class="detail-switch"><span>Tôi duyệt từng việc<small class="muted">Mỗi việc sửa mã dừng lại chờ bạn duyệt trước khi việc sau chạy.</small></span><input class="switch" type="checkbox" role="switch" data-change="mission-approval" data-mission="${mission.id}"${raw(mission.approval === 'each' ? ' checked' : '')} /></label>
          </section>`}
  </div>`;
}

// ---------------------------------------------------------------- the page

const VIEWS = { board: missionBoard, feed: missionFeed, report: missionReport };

export function missionPage(mission) {
  const view = VIEWS[ui.view] ? ui.view : 'flow';
  const flow = view === 'flow' && !narrow();
  const used = missionSpend(mission.id);
  const body = VIEWS[view]?.(mission) ?? (flow ? missionFlow(mission, sayBar(mission)) : missionTree(mission));
  return html`<div class="${cls('page', { fill: flow })}" data-key="mission-${mission.id}">
    ${head(mission)}
    ${notices(mission)}
    <div class="tabs-row">
      ${tabs([['flow', 'Workflow'], ['board', 'Bảng việc', tasksOf(mission.id).length], ['feed', 'Nhật ký'], ['report', 'Báo cáo']], view, 'set-view')}
      <div class="tabs-side">
        ${PROVIDERS.some((p) => used[p].runs) ? html`<span class="tabs-spend">${spend(used)}</span>` : ''}
        ${menu('mission-details', html`${icon('info')}<span>Chi tiết</span>`, () => details(mission), { kind: 'btn ghost small', klass: 'detail-pop', title: 'Yêu cầu, tệp kèm, ai lập kế hoạch và soát, đã dùng bao nhiêu' })}
        ${mayEdit(mission) ? button('Thêm việc', 'add-task', { kind: 'ghost small add-btn', iconName: 'plus', data: { mission: mission.id }, title: 'Thêm một việc vào nhiệm vụ này' }) : ''}
      </div>
    </div>
    ${body}
    ${flow ? '' : html`<footer class="page-foot">${view === 'flow' ? '' : lastSaid(mission)}${sayBar(mission)}</footer>`}
  </div>`;
}
