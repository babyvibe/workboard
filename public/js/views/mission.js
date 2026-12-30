// A mission's page: where it stands and what can be done about it, then its workflow, its tasks as a
// board, what happened in order, and the report. What is said to the team goes in at the foot.
import { cls, html, raw } from '../dom.js';
import { PROVIDERS, REVIEW, fmtAgo, fmtDuration, plainText, short } from '../format.js';
import { t } from '../i18n.js';
import { icon } from '../icons.js';
import { isClosed, isOpenMission, minutesOf, missionHash, missionSpend, missionWait, overtime, redoChoices, tasksOf, ui } from '../store.js';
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
  // While the team is at work again, what the commands said about the result before is no news.
  const failed = !c?.running && !['verifying', 'running', 'planning'].includes(mission.status) ? (c?.results || []).filter((r) => !r.ok) : [];
  if (!failed.length) return '';
  const isPre = (r) => Boolean(r.preExistingOnly || r.baseline?.preExistingOnly);
  const regression = failed.filter((r) => !isPre(r));
  const preExisting = failed.filter(isPre);
  const bad = regression[0] || failed[0];
  // Too slow is not wrong: then running it again is the likelier step, and the team has nothing to mend yet.
  const slow = overtime(mission);
  const onlyPre = !regression.length && preExisting.length > 0;
  const again = isClosed(mission) ? '' : button(t('Re-run checks', 'Chạy lại lệnh'), 'verify-mission', { kind: slow || onlyPre ? '' : 'ghost', iconName: 'retry', data: { mission: mission.id }, busyKey: `verify:${mission.id}` });
  const mend = isOpenMission(mission) ? button(t('Ask team to fix', 'Giao đội sửa cho qua'), 'fix-checks', { kind: slow || onlyPre ? 'ghost' : '', data: { mission: mission.id }, busyKey: `followup:${mission.id}`, title: t('Send check output to the team as a follow-up request', 'Gửi những gì lệnh in ra cho đội như một yêu cầu thêm') }) : '';
  return notice({
    tone: slow || onlyPre ? 'warn' : 'bad',
    key: 'checks',
    title: slow
      ? html`${t(`Check command timed out after ${minutesOf(bad)}m`, `Lệnh kiểm tra chạy quá ${minutesOf(bad)} phút nên đã dừng`)}: <code>${bad.command}</code>`
      : onlyPre
        ? html`${t('Only pre-existing errors in base code', 'Chỉ có lỗi đã có sẵn ở mã gốc')}: <code>${bad.command}</code>`
        : html`${t('New error in check command', 'Lỗi mới phát sinh ở lệnh kiểm tra')}: <code>${bad.command}</code> ${bad.timedOut ? t(`(timed out after ${minutesOf(bad)}m)`, `(quá ${minutesOf(bad)} phút nên đã dừng)`) : t(`(exit ${bad.code})`, `(mã ${bad.code})`)}`,
    text: html`${regression.length && preExisting.length ? html`<p class="small muted">${t(`${regression.length} new failing check${regression.length === 1 ? '' : 's'} (${regression.map((r) => r.command).join(', ')}); ${preExisting.length} pre-existing (${preExisting.map((r) => r.command).join(', ')}).`, `${regression.length} lệnh lỗi mới (${regression.map((r) => r.command).join(', ')}); ${preExisting.length} lệnh lỗi có sẵn ở mã gốc (${preExisting.map((r) => r.command).join(', ')}).`)}</p>` : ''}${bad.output ? html`<details class="more" data-key="checks-out"><summary>${icon('chevron', 's')}${t('View command output', 'Xem lệnh in ra gì')}</summary><pre class="out">${bad.output}</pre></details>` : ''}`,
    actions: slow || onlyPre ? html`${again}${mend}` : html`${mend}${again}`,
  });
}

/** B2: final merge conflict or suspicious dropped lines. */
function mergeConflictNotice(mission) {
  const mc = mission.mergeConflict;
  const fmc = mission.finalMergeCheck;
  const parts = [];
  if (mc) {
    const files = mc.files || [];
    parts.push(
      notice({
        tone: 'warn',
        iconName: 'merge',
        key: 'merge-conflict',
        title: t('Final mission merge conflict', 'Xung đột khi gộp cuối nhiệm vụ'),
        text: html`<p>${files.length ? html`${t('Conflicting files', 'Các tệp đụng nhau')}: ${files.map((f, i) => html`${i ? ', ' : ''}<code>${f}</code>`)}.` : t('Git reported a conflict while merging into the target branch.', 'Git báo xung đột khi gộp vào nhánh đích.')}</p>`,
        actions: isOpenMission(mission) ? button(t('Ask agent to resolve merge', 'Giao agent gộp xung đột'), 'resolve-mission-merge', { kind: 'primary', data: { mission: mission.id }, busyKey: `merge-resolve:${mission.id}` }) : '',
      }),
    );
  }
  const suspicious = Array.isArray(fmc) ? fmc.filter((f) => f?.suspicious) : fmc?.suspicious || [];
  if (suspicious.length) {
    parts.push(
      notice({
        tone: 'warn',
        iconName: 'alert',
        key: 'final-merge-check',
        title: t('Check for dropped lines before merging', 'Cần kiểm tra dòng bị thiếu trước khi gộp'),
        text: html`<p>${t('Some merged files may have dropped added lines', 'Một số tệp sau khi gộp có thể bị mất dòng đã thêm')}: ${suspicious.map((f, i) => html`${i ? ', ' : ''}<code>${typeof f === 'string' ? f : f.file || ''}</code>`)}.</p>`,
      }),
    );
  }
  return parts;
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
    title: t(`Leader has not approved the result${v.round > 1 ? ` (round ${v.round})` : ''}`, `Trưởng nhóm chưa duyệt kết quả${v.round > 1 ? ` (lần ${v.round})` : ''}`),
    text: html`<p>${short(summary, 280)}</p>${fixes.length || summary.length > 280
      ? html`<details class="more" data-key="verdict-all"><summary>${icon('chevron', 's')}${t('Show full review', 'Xem đủ')}${fixes.length ? t(`, ${fixes.length} item${fixes.length === 1 ? '' : 's'} to fix`, `, ${fixes.length} chỗ cần sửa`) : ''}</summary>${summary.length > 280 ? html`<p>${summary}</p>` : ''}${fixes.length ? html`<ul class="points">${fixes.map((f) => html`<li>${tasks.has(f.taskId) ? html`<b>${short(tasks.get(f.taskId).title, 60)}:</b> ` : ''}${f.text}</li>`)}</ul>` : ''}</details>`
      : ''}`,
    actions: isOpenMission(mission) ? button(t('Re-review', 'Nhờ soát lại'), 'review-mission', { data: { mission: mission.id }, busyKey: `mission:${mission.id}`, title: t('To ask the team for fixes, type in the box at the bottom. If it looks good, you can still accept the result.', 'Muốn đội sửa thì viết ở ô cuối trang. Thấy đã ổn thì vẫn nhận kết quả được.') }) : '',
  });
}

function overlapNotice(mission) {
  const wt = mission.worktree;
  if (!mission.overlaps?.length || wt?.removed || wt?.parked) return '';
  const others = mission.overlaps;
  const shown = others.slice(0, others.length > 4 ? 3 : 4);
  const rest = others.length - shown.length;
  return notice({
    tone: 'warn',
    key: 'overlaps',
    title: t('Overlapping file edits with another mission', 'Sửa trùng tệp với nhiệm vụ khác'),
    text: html`${shown.map((o, i) => html`${i ? ', ' : ''}<a class="link" href="${missionHash({ id: o.missionId, workspaceId: mission.workspaceId })}">${short(o.title, 60)}</a>`)}${rest ? html` ${t('and', 'và')} <span title="${others.slice(3).map((o) => o.title).join('\n')}">${t(`${rest} other mission${rest === 1 ? '' : 's'}`, `${rest} nhiệm vụ khác`)}</span>` : ''} ${t('also editing', 'cũng đang sửa')} <code>${mission.overlaps[0].file}</code>. ${others.length > 1 ? t('Merge one mission at a time to avoid merge conflicts.', 'Gộp lần lượt từng nhiệm vụ thì tránh được xung đột lúc gộp.') : t('Merge that mission first to avoid merge conflicts.', 'Gộp nhiệm vụ đó trước thì tránh được xung đột lúc gộp.')}`,
  });
}

function notices(mission) {
  const waits = mission.planWait || mission.finalWait || missionWait(mission);
  const line = missionLine(mission).text;
  const said = [
    waitNotice(mission),
    ...mergeConflictNotice(mission),
    checksNotice(mission),
    verdictNotice(mission),
    !waits && mission.note && !line.includes(mission.note) ? notice({ tone: 'warn', key: 'note', text: mission.note }) : '',
    overlapNotice(mission),
  ].filter((n) => String(n));
  if (!said.length) return '';
  const part = `notices:${mission.id}`;
  const all = ui.open.has(part);
  return html`<div class="notices" data-key="notices">${said.slice(0, all ? undefined : 2)}${said.length > 2 ? button(all ? t('Collapse', 'Thu gọn') : t(`Show ${said.length - 2} more notice${said.length - 2 === 1 ? '' : 's'}`, `Xem thêm ${said.length - 2} thông báo`), 'open-part', { kind: 'ghost small', data: { part }, key: 'more' }) : ''}</div>`;
}

// ---------------------------------------------------------------- behind "Details"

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
    <section><h3>${t('Request', 'Yêu cầu')}</h3><p class="detail-goal">${goal}</p>${attachedFiles(mission.attachments)}</section>
    ${mission.contracts ? html`<section><h3>${t('Agreed API contracts', 'Hợp đồng API đã chốt')}</h3><pre class="out">${typeof mission.contracts === 'string' ? mission.contracts : JSON.stringify(mission.contracts, null, 2)}</pre></section>` : ''}
    <dl class="ways">
      ${row(t('Created', 'Giao lúc'), `${fmtAgo(mission.createdAt)}${mission.origin === 'claude' ? t(', from a Claude Code session', ', từ một phiên Claude Code') : ''}`)}
      ${from ? row(t('Duration', 'Đã chạy'), fmtDuration((mission.endedAt ? Date.parse(mission.endedAt) : Date.now()) - from)) : ''}
      ${wt && !still ? row(t('Working in', 'Làm ở'), wt.direct ? t('Isolated team folder, applied to project when done', 'Thư mục riêng của đội, xong thì đưa vào dự án') : html`${icon('branch', 's')} <code>${wt.branch}</code>`) : ''}
      ${mission.pr ? row(t('Pushed', 'Đã đẩy'), prLink(mission.pr)) : ''}
      ${mission.toolset === 'full' ? row(t('Toolset', 'Công cụ'), t('Full: includes your MCPs, skills, and plugins', 'Đầy đủ: có cả MCP, skill và plugin của bạn')) : ''}
      ${used.length ? row(t('Usage', 'Đã dùng'), html`<span class="detail-spend">${used}</span>`) : ''}
    </dl>
    ${LED_BY_CHAT(mission)
      ? html`<p class="small muted">${t('Your active Claude Code chat session plans and reviews this mission.', 'Phiên Claude Code bạn đang chat lập kế hoạch và tự xem kết quả của nhiệm vụ này.')}</p>`
      : still
        ? ''
        : html`<section class="detail-set"><h3>${t('For upcoming runs', 'Cho các lượt sắp tới')}</h3>
            <label class="field"><span>${t('Leader', 'Trưởng nhóm')}</span>${assignPair(mission.leaderAssign, { change: 'mission-leader', data, first: t('Use settings', 'Theo cài đặt'), effortFirst: t('Default effort', 'Suy nghĩ mặc định') })}<small>${t(`Current default: ${seatLeader() || 'assigned provider leader model'}.`, `Theo cài đặt là ${seatLeader() || 'model trưởng nhóm của bên nhận việc'}.`)}</small></label>
            <label class="field"><span>${t('Review', 'Soát lại')}</span>${select('review', reviewOptions(null), mission.review || 'off', { change: 'mission-review', data, klass: 'wide', label: t('Review', 'Soát lại') })}<small>${REVIEW[mission.review || 'off'].hint}</small></label>
            <label class="detail-switch"><span>${t('Approve each task', 'Tôi duyệt từng việc')}<small class="muted">${t('Pause after each code-editing task for your approval before running the next.', 'Mỗi việc sửa mã dừng lại chờ bạn duyệt trước khi việc sau chạy.')}</small></span><input class="switch" type="checkbox" role="switch" data-change="mission-approval" data-mission="${mission.id}"${raw(mission.approval === 'each' ? ' checked' : '')} /></label>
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
      ${tabs([['flow', 'Workflow'], ['board', t('Board', 'Bảng việc'), tasksOf(mission.id).length], ['feed', t('Feed', 'Nhật ký')], ['report', t('Report', 'Báo cáo')]], view, 'set-view')}
      <div class="tabs-side">
        ${PROVIDERS.some((p) => used[p].runs) ? html`<span class="tabs-spend">${spend(used)}</span>` : ''}
        ${menu('mission-details', html`${icon('info')}<span>${t('Details', 'Chi tiết')}</span>`, () => details(mission), { kind: 'btn ghost small', klass: 'detail-pop', title: t('Request, attachments, planner & reviewer, usage', 'Yêu cầu, tệp kèm, ai lập kế hoạch và soát, đã dùng bao nhiêu') })}
        ${mayEdit(mission) ? button(t('Add task', 'Thêm việc'), 'add-task', { kind: 'ghost small add-btn', iconName: 'plus', data: { mission: mission.id }, title: t('Add a task to this mission', 'Thêm một việc vào nhiệm vụ này') }) : ''}
      </div>
    </div>
    ${body}
    ${flow ? '' : html`<footer class="page-foot">${view === 'flow' ? '' : lastSaid(mission)}${sayBar(mission)}</footer>`}
  </div>`;
}
