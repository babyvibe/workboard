// The box work is given through. On the home page it is one line that opens when it is written in, and
// asks which project; under a project's picture it asks which line of work; under a line's it adds the
// next request to it. Beside the lists of these pages it stands open.
import { cls, esc, html, raw } from '../dom.js';
import { PROVIDERS, REVIEW, TIER, TIERS, assignLabel, seatLabel, short } from '../format.js';
import { icon } from '../icons.js';
import { missionHash, missionsOfThread, state, threadActivity, threadsOf, ui, workspaces } from '../store.js';
import { teamNotice } from './accounts.js';
import { assignPair, attachBar, attachButton, button, checkbox, menu, option, segmented, select, submit } from './parts.js';

export const reviewOptions = (first) => [...(first ? [{ value: '', label: first }] : []), ...Object.entries(REVIEW).map(([value, r]) => ({ value, label: r.label }))];

/** The leader a mission gets when nobody names one: the leader seat, on whichever provider the routing picks. */
export const seatLeader = () =>
  PROVIDERS.filter((p) => state.providers?.[p]?.enabled && state.settings.team.leader[p])
    .map((p) => seatLabel(state.settings, state.settings.team.leader, p))
    .join(', ');

/** The project the home page's box gives work to: the one picked there, else the one that moved last. */
export function chosenProject() {
  const all = workspaces();
  const picked = state.workspaces.get(ui.composer.workspaceId);
  if (picked) return picked;
  const moved = (w) => threadsOf(w.id).reduce((latest, t) => (threadActivity(t) > latest ? threadActivity(t) : latest), w.createdAt || '');
  return all.map((w) => ({ w, at: moved(w) })).sort((a, b) => (a.at < b.at ? 1 : -1))[0]?.w || null;
}

const roles = () => Object.entries(state.roles).map(([value, r]) => ({ value, label: r.label }));

/** How many of the options differ from what the settings say. */
function changed(c, canStack) {
  const mine = c.mode === 'plan' ? [c.leader, !c.autoStart, c.each] : [c.tier !== 'medium', c.role !== 'build', c.assign !== 'auto'];
  return [...mine, c.review, c.toolset, canStack && c.stack].filter(Boolean).length;
}

function options(thread, canStack) {
  const c = ui.composer;
  const reviewDefault = thread?.review || state.settings.run.review;
  const leaderDefault = thread && thread.leaderAssign !== 'auto' ? assignLabel(state.settings, thread.leaderAssign) : seatLeader();
  const toolsDefault = { full: 'Đầy đủ', lean: 'Gọn' }[state.settings.run.toolset] || 'Tự động';
  const change = 'composer-opt';
  const field = (label, control, hint) => html`<div class="field"><span>${label}</span>${control}${hint ? html`<small>${hint}</small>` : ''}</div>`;
  return html`<div class="composer-options" data-key="options">
    ${c.mode === 'plan'
      ? field('Trưởng nhóm', assignPair(c.leader, { change: 'composer-leader', first: 'Theo cài đặt', firstValue: '', effortFirst: 'Suy nghĩ mặc định' }), `Lập kế hoạch và soát kết quả. Theo cài đặt là ${leaderDefault || 'model trưởng nhóm của bên nhận việc'}.`)
      : html`${field('Độ khó', select('tier', TIERS.map((value) => ({ value, label: TIER[value] })), c.tier, { change, klass: 'wide', label: 'Độ khó' }), 'Quyết định model nào nhận việc này.')}
          ${field('Loại việc', select('role', roles(), c.role, { change, klass: 'wide', label: 'Loại việc' }), state.roles[c.role]?.readOnly ? 'Chỉ đọc và trả lời, không sửa tệp.' : '')}
          ${field('Người làm', assignPair(c.assign, { change: 'composer-assign', first: 'Tự động', effortFirst: 'Suy nghĩ mặc định' }), 'Tự động là theo độ khó và cách điều phối đang chọn.')}`}
    ${field('Soát lại', select('review', reviewOptions(`Theo cài đặt (${REVIEW[reviewDefault].short.toLowerCase()})`), c.review, { change, klass: 'wide', label: 'Soát lại' }), REVIEW[c.review || reviewDefault].hint)}
    ${field(
      'Công cụ',
      select('toolset', [{ value: '', label: `Theo cài đặt (${toolsDefault.toLowerCase()})` }, { value: 'lean', label: 'Gọn' }, { value: 'full', label: 'Đầy đủ' }], c.toolset, { change, klass: 'wide', label: 'Công cụ' }),
      'Đầy đủ thì agent có cả MCP, skill và plugin của bạn, mỗi bước tốn gấp 3 đến 4 lần token.',
    )}
    ${c.mode === 'plan' || canStack
      ? html`<div class="composer-checks">
          ${c.mode === 'plan'
            ? html`${checkbox('autoStart', 'Chạy ngay khi có kế hoạch', 'Bỏ chọn thì kế hoạch chờ bạn xem rồi mới chạy.', c.autoStart, { change })}
                ${checkbox('each', 'Tôi duyệt từng việc', 'Mỗi việc sửa mã dừng lại chờ bạn duyệt trước khi việc sau chạy.', c.each, { change })}`
            : ''}
          ${canStack ? checkbox('stack', 'Nhánh riêng cho luồng', 'Các yêu cầu trong luồng nối nhau trên một nhánh. Nhánh của bạn chỉ đổi khi bạn gộp cả luồng.', c.stack, { change }) : ''}
        </div>`
      : ''}
  </div>`;
}

const templatesMenu = (up = false) => {
  const templates = state.settings.templates || [];
  return menu(
    'template',
    html`${icon('doc')}<span class="opt-word">Mẫu</span>`,
    () => html`${templates.length ? templates.map((t) => option(t.name, 'use-template', { data: { template: t.id }, hint: short(t.text.replace(/\s+/g, ' '), 90) })) : html`<p class="pop-note">Yêu cầu hay lặp lại có thể lưu thành mẫu để dùng lại.</p>`}
      <hr />${option('Lưu ô này thành mẫu, quản lý mẫu', 'manage-templates', { iconName: 'edit' })}`,
    { kind: 'btn ghost small', klass: cls('left template-pop', { up }), title: 'Mẫu yêu cầu' },
  );
};

/** On a line of work whose newest result is not merged yet, a new request would not see it. */
function unmergedHint(thread) {
  const last = missionsOfThread(thread.id).find((m) => m.worktree && !m.worktree.removed && !m.worktree.parked && ['review', 'attention', 'paused', 'running'].includes(m.status));
  if (!last) return '';
  return html`<p class="composer-hint small">${icon('info')}<span><a class="link" href="${missionHash(last)}">${short(last.title, 60)}</a> chưa ${thread.stack ? 'nhận vào luồng' : 'gộp'}, nên việc giao ở đây chưa thấy kết quả đó. Muốn làm tiếp trên kết quả ấy thì mở nhiệm vụ và nhắn ở ô cuối trang.</span></p>`;
}

const MODES = [
  ['plan', 'Nhiều việc', 'Trưởng nhóm đọc dự án, chia thành nhiều việc rồi giao từng việc theo độ khó'],
  ['single', 'Một việc', 'Giao thẳng cho một agent, không lập kế hoạch'],
];
const optionsButton = (count) => button(count ? `Tuỳ chọn (${count})` : 'Tuỳ chọn', 'toggle-composer', { kind: `ghost small opts-btn${ui.composerOpen ? ' on' : ''}`, iconName: 'settings', key: 'options-button', title: 'Tuỳ chọn cho lần giao này' });
/** A new line of work may have a branch of its own where the project keeps results on branches. */
const mayStack = (project) => project.settings?.isolation === 'worktree' && Boolean(project.repo?.isGit && project.repo?.hasCommits);

export function composer(project, thread) {
  const c = ui.composer;
  const box = `composer:${project.id}:${thread?.id || 'new'}`;
  const canStack = !thread && mayStack(project);
  return html`${teamNotice()}<form class="card composer" data-key="${box}" data-submit="create-mission" data-workspace="${project.id}" data-thread="${thread?.id || ''}" data-attach="${box}">
    <textarea class="composer-text" name="goal" rows="2" data-draft data-input="keep-draft" data-keydown="composer-key" aria-label="Việc cần giao" placeholder="${thread ? 'Giao việc tiếp trong luồng này. Đội đã biết ghi nhớ và các nhiệm vụ trước của luồng.' : 'Giao việc cho đội. Ví dụ: thêm trang đổi mật khẩu, có kiểm tra độ mạnh và test.'}">${ui.drafts.get(box) || ''}</textarea>
    ${attachBar(box)}
    <div class="composer-bar">
      ${attachButton(box)}${templatesMenu()}${segmented(MODES, c.mode, 'composer-mode')}<span class="grow"></span>
      ${optionsButton(changed(c, canStack))}${submit('Giao việc', { iconName: 'send', busyKey: 'create-mission' })}
    </div>
    ${ui.composerOpen ? options(thread, canStack) : ''}
    ${thread ? unmergedHint(thread) : ''}
  </form>`;
}

/**
 * A box that is one line until it is written in and opens then: downward on the home page, upward where it
 * stands at the foot of a page.
 * @param o.left   (open) => what goes with the words: files, a template, where they go
 * @param o.right  what stands before the button that sends
 * @param o.below  more to choose, once it is open
 */
export function foldBox({ box, submitTo, data = {}, name = 'goal', label, placeholder, left, right = '', send, below = '', up = false }) {
  const open = ui.giveOpen;
  return html`<div class="${cls('give-slot', { up })}" data-key="give"><form class="${cls('give', { open })}" data-key="${box}" data-submit="${submitTo}"${raw(Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join(''))} data-attach="${box}">
    <textarea class="give-text" name="${name}" rows="1" data-draft data-input="keep-draft" data-keydown="composer-key" aria-label="${label}" placeholder="${placeholder}">${ui.drafts.get(box) || ''}</textarea>
    ${open ? attachBar(box) : ''}
    <div class="give-bar">
      <div class="give-side" data-key="what">${left(open)}</div>
      <div class="give-side end" data-key="how">${open ? right : ''}${send}</div>
    </div>
    ${open ? below : ''}
  </form></div>`;
}

/** Which line of work a request from a project's picture goes to: a new one unless another is picked. */
const chosenLine = (project) => {
  const thread = state.threads.get(ui.composer.threadId);
  return thread?.workspaceId === project.id && !thread.archived ? thread : null;
};

/**
 * Where work is given. Without `at` it is the home page's box, which asks for the project; with it the box
 * under a picture: a project's asks for the line of work, a line's asks for nothing.
 */
export function giveBox(at = null) {
  const project = at ? at.project : chosenProject();
  if (!project) return '';
  const c = ui.composer;
  const up = Boolean(at);
  const thread = at?.thread || (at ? chosenLine(project) : null);
  const box = at ? `composer:${project.id}:${at.thread?.id || 'new'}` : 'composer:home';
  const canStack = !thread && mayStack(project);
  const pick = (open, name, sign, words, title, content) => menu(name, html`${icon(sign)}<span class="clip">${words}</span>${icon('down')}`, content, { kind: 'btn ghost small give-project', klass: cls({ left: open, up }), title });
  const where = (open) => {
    if (at?.thread) return '';
    if (at) {
      const lines = threadsOf(project.id).filter((t) => !t.archived);
      if (!lines.length) return '';
      return pick(open, 'give-line', 'layers', thread ? thread.title : 'Luồng mới', 'Giao vào luồng việc nào', () => html`${option('Luồng mới', 'give-line', { iconName: 'plus', data: { thread: '' }, on: !thread, hint: 'Việc không nối tiếp luồng nào đang có' })}<hr />${lines.map((t) => option(t.title, 'give-line', { iconName: 'layers', data: { thread: t.id }, on: t.id === thread?.id }))}`);
    }
    const all = workspaces();
    if (all.length < 2) return html`<span class="give-only">${icon('folder')}<span class="clip">${project.name}</span></span>`;
    return pick(open, 'give-project', 'folder', project.name, 'Giao cho dự án nào', () => all.map((w) => option(w.name, 'give-project', { iconName: 'folder', data: { workspace: w.id }, on: w.id === project.id })));
  };
  return foldBox({
    box,
    up,
    submitTo: 'create-mission',
    data: { workspace: project.id, thread: thread?.id || '' },
    label: 'Việc cần giao',
    placeholder: thread ? 'Giao việc tiếp trong luồng này. Đội đã biết ghi nhớ và các nhiệm vụ trước.' : 'Giao việc cho đội. Ví dụ: thêm trang đổi mật khẩu, có test.',
    left: (open) => html`${open ? html`${attachButton(box)}${templatesMenu(up)}` : ''}${where(open)}`,
    right: html`${segmented(MODES, c.mode, 'composer-mode')}${optionsButton(changed(c, canStack))}`,
    send: submit('Giao việc', { kind: 'primary give-send', iconName: 'send', busyKey: 'create-mission', key: 'send' }),
    below: html`${thread ? unmergedHint(thread) : ''}${ui.composerOpen ? options(thread, canStack) : ''}`,
  });
}
