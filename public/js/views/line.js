// A line of work: missions that belong together. What it remembers is given to every later one, so the
// team does not have to find its way again.
import { attr, cls, html } from '../dom.js';
import { REVIEW, fmtAgo } from '../format.js';
import { icon } from '../icons.js';
import { rich } from '../rich.js';
import { attention, missionsOfThread, state, ui } from '../store.js';
import { agentsMenu } from './agents.js';
import { asksBlock, missionTitle } from './asks.js';
import { teamNotice } from './accounts.js';
import { composer, giveBox, reviewOptions, seatLeader } from './composer.js';
import { isDone, jobsBlock, pastRow, unfinished } from './jobs.js';
import { assignPair, button, checkbox, empty, menu, option, select, setRow, submit, tabs } from './parts.js';
import { lineTree } from './tree.js';
import { lineFlow, narrow } from './workflow.js';

/** A branch that was pushed for a pull request: a link to it, or to the page that opens one. */
export function prLink(pr) {
  if (!pr) return '';
  const when = `Đã đẩy ${pr.branch} lên origin ${fmtAgo(pr.pushedAt)}`;
  if (!pr.url) return html`<span title="${when}. Không nhận ra máy chủ git nên chưa có đường dẫn mở pull request.">${icon('pr', 's')}Đã đẩy lên origin</span>`;
  return html`<a class="link" href="${pr.url}" target="_blank" rel="noopener" title="${when}">${icon('pr', 's')}${pr.created ? 'Pull request' : 'Mở pull request'}</a>`;
}

function head(thread) {
  const data = { thread: thread.id };
  const base = thread.base?.branch || 'nhánh của bạn';
  const own = thread.stack && thread.branch;
  const scope = thread.scope || [];
  return html`<header class="page-head">
    <div><h1>${thread.title}</h1>
      <p class="under small">
        ${scope.length ? html`<span class="path" title="Thư mục của luồng: ${scope.join(', ')}">${icon('folder', 's')}${scope.slice(0, 2).join(', ')}${scope.length > 2 ? ` và ${scope.length - 2} thư mục` : ''}</span>` : ''}
        ${thread.stack ? html`<span title="Các nhiệm vụ trong luồng nối nhau trên nhánh này">${icon('branch', 's')}${thread.branch || 'nhánh riêng, tạo ở nhiệm vụ đầu'}</span>` : ''}
        ${prLink(thread.pr)}${thread.archived ? html`<span>${icon('archive', 's')}đã lưu trữ</span>` : ''}
        ${!scope.length && !thread.stack && !thread.archived ? html`<span>Cả dự án</span>` : ''}
      </p></div>
    <div class="acts">${own ? button('Thay đổi của luồng', 'open-thread-diff', { kind: 'head-btn', iconName: 'file', data, title: `Mọi thứ luồng đã nhận mà ${base} chưa có` }) : ''}${agentsMenu('agents-line')}${menu(
      'line-more',
      icon('more'),
      () => [
        own ? option(`Gộp cả luồng vào ${base}`, 'ask-merge-thread', { iconName: 'merge', data }) : '',
        own ? option(thread.pr ? 'Đẩy lại lên origin' : 'Tạo pull request', 'ask-pr-thread', { iconName: 'pr', data, hint: `Đẩy nhánh ${thread.branch} lên origin` }) : '',
        option('Ghi nhớ và thiết lập', 'set-thread-tab', { iconName: 'settings', data: { tab: 'memory' } }),
        option(thread.archived ? 'Bỏ lưu trữ' : 'Lưu trữ luồng', 'archive-thread', { iconName: 'archive', data: { ...data, archived: thread.archived ? '0' : '1' }, hint: thread.archived ? '' : 'Ẩn khỏi danh sách, không mất gì' }),
        html`<hr />`,
        option('Xoá luồng', 'ask-remove-thread', { iconName: 'trash', danger: true, data }),
      ],
      { kind: 'btn icon-only head-btn', title: 'Thao tác khác' },
    )}</div>
  </header>`;
}

const PAST = 12;
function past(thread, missions) {
  if (!missions.length) return '';
  const part = `past:${thread.id}`;
  const all = ui.open.has(part);
  return html`<section class="card list" data-key="past">
    <header><h2>Đã xong <span class="count">${missions.length}</span></h2></header>
    <ul>${missions.slice(0, all ? undefined : PAST).map(pastRow)}</ul>
    ${missions.length > PAST ? html`<footer>${button(all ? 'Thu gọn' : `Xem cả ${missions.length} nhiệm vụ`, 'open-part', { kind: 'ghost small', data: { part } })}</footer>` : ''}
  </section>`;
}

const saidBy = (thread) => (thread.memoryAt ? `${thread.memoryBy === 'user' ? 'Bạn' : 'Trưởng nhóm'} sửa ${fmtAgo(thread.memoryAt)}` : '');

function memoryCard(thread) {
  const part = `memory:${thread.id}`;
  const open = ui.open.has(part);
  const long = (thread.memory || '').length > 420;
  return html`<section class="block" data-key="memory">
    <header><h2>Ghi nhớ của luồng</h2><span class="grow"></span>${button('Sửa', 'set-thread-tab', { kind: 'ghost small', data: { tab: 'memory' } })}</header>
    ${thread.memory
      ? html`<div class="${cls('memory', { cut: long && !open })}">${rich(thread.memory)}</div>
          <footer class="memory-foot small muted"><span>${saidBy(thread)}${thread.memoryLock ? ', đã khoá' : ''}</span>${long ? button(open ? 'Thu gọn' : 'Xem đủ', 'open-part', { kind: 'ghost small', data: { part } }) : ''}</footer>`
      : html`<p class="muted">Chưa có. Trưởng nhóm ghi lại quy ước, đường dẫn chính và điều đã quyết sau lần lập kế hoạch đầu, để lần sau khỏi tìm lại.</p>`}
  </section>`;
}

function memoryTab(thread) {
  const data = { thread: thread.id };
  const run = state.settings.run;
  return html`<form class="settings-col" data-key="line-form-${thread.id}" data-submit="save-thread" data-thread="${thread.id}">
    <div class="rows">
      ${setRow('Tên luồng', '', html`<input class="input" name="title" value="${thread.title}" data-draft aria-label="Tên luồng" />`, { tall: true })}
      ${setRow(
        'Ghi nhớ',
        `Mọi nhiệm vụ sau trong luồng đều đọc phần này: quy ước, lệnh kiểm thử, đường dẫn chính, điều đã quyết. Trưởng nhóm tự cập nhật sau mỗi lần lập kế hoạch.${thread.memoryAt ? ` ${saidBy(thread)}.` : ''}`,
        html`<textarea class="textarea" name="memory" rows="8" data-draft aria-label="Ghi nhớ" placeholder="Chưa có ghi nhớ. Trưởng nhóm sẽ ghi sau lần lập kế hoạch đầu tiên, hoặc bạn tự viết.">${thread.memory || ''}</textarea>
          ${checkbox('memoryLock', 'Khoá ghi nhớ', 'Trưởng nhóm không tự sửa phần này.', thread.memoryLock)}`,
        { tall: true },
      )}
      ${setRow(
        'Thư mục của luồng',
        'Mỗi dòng một đường dẫn. Trưởng nhóm chia việc trong các thư mục này, chỉ ra ngoài khi mục tiêu buộc phải vậy. Để trống là cả dự án.',
        html`<textarea class="textarea mono" name="scope" rows="3" data-draft aria-label="Thư mục của luồng" placeholder="src/gio-hang&#10;tests/gio-hang">${(thread.scope || []).join('\n')}</textarea>`,
        { tall: true },
      )}
      <div class="set tall"><label class="check"><input type="checkbox" name="stack" data-draft${attr('checked', thread.stack)} /><span>Nhánh riêng cho luồng<small>Nhiệm vụ sau làm tiếp trên kết quả nhiệm vụ trước, trên một nhánh chung. Nhánh của bạn chỉ đổi khi bạn gộp cả luồng hoặc mở pull request. Áp dụng cho các nhiệm vụ giao từ bây giờ.${thread.branch ? html` Nhánh: <code>${thread.branch}</code>` : ''}</small></span></label></div>
      <div class="set end">${submit('Lưu', { iconName: 'check', busyKey: 'save-thread' })}</div>
    </div>
    <section class="stack"><h2>Mặc định của luồng</h2><div class="rows">
      ${setRow('Trưởng nhóm', `Lập kế hoạch và soát kết quả. Theo cài đặt chung là ${seatLeader() || 'model trưởng nhóm của bên nhận việc'}.`, assignPair(thread.leaderAssign, { change: 'thread-leader', data, first: 'Theo cài đặt chung', effortFirst: 'Suy nghĩ mặc định' }), { tall: true })}
      ${setRow('Soát lại', REVIEW[thread.review || run.review].hint, select('review', reviewOptions(`Theo cài đặt chung (${REVIEW[run.review].short.toLowerCase()})`), thread.review || '', { change: 'thread-review', data, label: 'Soát lại' }))}
    </div></section>
  </form>`;
}

function missionsTab(thread, project) {
  const missions = missionsOfThread(thread.id);
  const now = unfinished(missions);
  const part = `jobs:${thread.id}`;
  const waiting = attention().filter((a) => a.mission.threadId === thread.id);
  return html`<div class="split" data-key="missions">
    <div class="split-main">
      ${composer(project, thread)}
      ${asksBlock(waiting, `asks:${thread.id}`, missionTitle)}
      ${jobsBlock(now, { part, open: ui.open.has(part) })}
      ${past(thread, missions.filter(isDone))}
      ${missions.length ? '' : empty('Luồng này chưa có nhiệm vụ nào. Viết việc cần làm vào ô trên rồi bấm Giao việc.')}
    </div>
    <aside class="split-side">${memoryCard(thread)}</aside>
  </div>`;
}

export function linePage(thread, project) {
  const tab = ['list', 'memory'].includes(ui.threadTab) ? ui.threadTab : 'flow';
  const flow = tab === 'flow' && !narrow();
  const give = tab === 'flow' ? giveBox({ project, thread }) : '';
  const body = tab === 'memory' ? memoryTab(thread) : tab === 'list' ? missionsTab(thread, project) : flow ? lineFlow(thread, give) : html`${lineTree(thread)}<footer class="page-foot">${give}</footer>`;
  return html`<div class="${cls('page', { fill: flow })}" data-key="line-${thread.id}">
    ${head(thread)}
    ${tab === 'flow' ? teamNotice() : ''}
    ${tabs([['flow', 'Workflow'], ['list', 'Danh sách', missionsOfThread(thread.id).length], ['memory', 'Ghi nhớ và thiết lập']], tab, 'set-thread-tab')}
    ${body}
  </div>`;
}

