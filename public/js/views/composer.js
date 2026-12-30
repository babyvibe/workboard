// The box work is given through. On the home page it is one line that opens when it is written in, and
// asks which project; under a project's picture it asks which line of work; under a line's it adds the
// next request to it. Beside the lists of these pages it stands open.
import { cls, esc, html, raw } from '../dom.js';
import { PRESET, PROVIDERS, REVIEW, TIER, TIERS, assignLabel, seatLabel, short } from '../format.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';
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
  return [...mine, c.preset, c.review, c.toolset, canStack && c.stack].filter(Boolean).length;
}

const presetChoices = () => [
  ['', t('Use defaults', 'Theo cài đặt')],
  ['economy', PRESET.economy.label, PRESET.economy.hint],
  ['balanced', PRESET.balanced.label, PRESET.balanced.hint],
  ['thorough', PRESET.thorough.label, PRESET.thorough.hint],
];

function options(thread, canStack) {
  const c = ui.composer;
  const reviewDefault = thread?.review || state.settings.run.review;
  const leaderDefault = thread && thread.leaderAssign !== 'auto' ? assignLabel(state.settings, thread.leaderAssign) : seatLeader();
  const toolsDefault = { full: t('Full', 'Đầy đủ'), lean: t('Lean', 'Gọn') }[state.settings.run.toolset] || t('Auto', 'Tự động');
  const change = 'composer-opt';
  const field = (label, control, hint) => html`<div class="field"><span>${label}</span>${control}${hint ? html`<small>${hint}</small>` : ''}</div>`;
  return html`<div class="composer-options" data-key="options">
    ${field(t('Preset', 'Chế độ'), segmented(presetChoices(), c.preset || '', 'composer-preset', {}, { small: true }), c.preset ? PRESET[c.preset]?.hint || '' : t('Keep toolset, review level, and token budget from Settings.', 'Giữ nguyên bộ công cụ, mức soát và giới hạn token theo Cài đặt.'))}
    ${c.mode === 'plan'
      ? field(t('Leader', 'Trưởng nhóm'), assignPair(c.leader, { change: 'composer-leader', first: t('Use defaults', 'Theo cài đặt'), firstValue: '', effortFirst: t('Default effort', 'Suy nghĩ mặc định') }), t(`Plans the work and reviews results. Default is ${leaderDefault || 'the assigned provider’s leader model'}.`, `Lập kế hoạch và soát kết quả. Theo cài đặt là ${leaderDefault || 'model trưởng nhóm của bên nhận việc'}.`))
      : html`${field(t('Difficulty', 'Độ khó'), select('tier', TIERS.map((value) => ({ value, label: TIER[value] })), c.tier, { change, klass: 'wide', label: t('Difficulty', 'Độ khó') }), t('Determines which model handles this task.', 'Quyết định model nào nhận việc này.'))}
          ${field(t('Task type', 'Loại việc'), select('role', roles(), c.role, { change, klass: 'wide', label: t('Task type', 'Loại việc') }), state.roles[c.role]?.readOnly ? t('Read-only: answers without editing files.', 'Chỉ đọc và trả lời, không sửa tệp.') : '')}
          ${field(t('Assignee', 'Người làm'), assignPair(c.assign, { change: 'composer-assign', first: t('Auto', 'Tự động'), effortFirst: t('Default effort', 'Suy nghĩ mặc định') }), t('Auto picks based on difficulty and the active routing mode.', 'Tự động là theo độ khó và cách điều phối đang chọn.'))}`}
    ${field(t('Review', 'Soát lại'), select('review', reviewOptions(t(`Use defaults (${REVIEW[reviewDefault].short.toLowerCase()})`, `Theo cài đặt (${REVIEW[reviewDefault].short.toLowerCase()})`)), c.review, { change, klass: 'wide', label: t('Review', 'Soát lại') }), REVIEW[c.review || reviewDefault].hint)}
    ${field(
      t('Tools', 'Công cụ'),
      select('toolset', [{ value: '', label: t(`Use defaults (${toolsDefault.toLowerCase()})`, `Theo cài đặt (${toolsDefault.toLowerCase()})`) }, { value: 'lean', label: t('Lean', 'Gọn') }, { value: 'full', label: t('Full', 'Đầy đủ') }], c.toolset, { change, klass: 'wide', label: t('Tools', 'Công cụ') }),
      t('Full gives agents access to your MCP servers, skills, and plugins, using 3–4× more tokens per step.', 'Đầy đủ thì agent có cả MCP, skill và plugin của bạn, mỗi bước tốn gấp 3 đến 4 lần token.'),
    )}
    ${c.mode === 'plan' || canStack
      ? html`<div class="composer-checks">
          ${c.mode === 'plan'
            ? html`${checkbox('autoStart', t('Start as soon as planned', 'Chạy ngay khi có kế hoạch'), t('Uncheck to review the plan before running.', 'Bỏ chọn thì kế hoạch chờ bạn xem rồi mới chạy.'), c.autoStart, { change })}
                ${checkbox('each', t('Approve each task', 'Tôi duyệt từng việc'), t('Each edit task pauses for your approval before the next one runs.', 'Mỗi việc sửa mã dừng lại chờ bạn duyệt trước khi việc sau chạy.'), c.each, { change })}`
            : ''}
          ${canStack ? checkbox('stack', t('Dedicated branch for line', 'Nhánh riêng cho luồng'), t('Missions in this line stack onto one branch. Your branch changes only when you merge the line.', 'Các yêu cầu trong luồng nối nhau trên một nhánh. Nhánh của bạn chỉ đổi khi bạn gộp cả luồng.'), c.stack, { change }) : ''}
        </div>`
      : ''}
  </div>`;
}

const templatesMenu = (up = false) => {
  const templates = state.settings.templates || [];
  return menu(
    'template',
    html`${icon('doc')}<span class="opt-word">${t('Templates', 'Mẫu')}</span>`,
    () => html`${templates.length ? templates.map((tpl) => option(tpl.name, 'use-template', { data: { template: tpl.id }, hint: short(tpl.text.replace(/\s+/g, ' '), 90) })) : html`<p class="pop-note">${t('Save recurring requests as templates to reuse them.', 'Yêu cầu hay lặp lại có thể lưu thành mẫu để dùng lại.')}</p>`}
      <hr />${option(t('Save draft as template, manage templates', 'Lưu ô này thành mẫu, quản lý mẫu'), 'manage-templates', { iconName: 'edit' })}`,
    { kind: 'btn ghost small', klass: cls('left template-pop', { up }), title: t('Request templates', 'Mẫu yêu cầu') },
  );
};

/** On a line of work whose newest result is not merged yet, a new request would not see it. */
function unmergedHint(thread) {
  const last = missionsOfThread(thread.id).find((m) => m.worktree && !m.worktree.removed && !m.worktree.parked && ['review', 'attention', 'paused', 'running'].includes(m.status));
  if (!last) return '';
  return html`<p class="composer-hint small">${icon('info')}<span><a class="link" href="${missionHash(last)}">${short(last.title, 60)}</a> ${t(
    `has not been ${thread.stack ? 'accepted into this line' : 'merged'} yet, so new work here will not see those changes. To build on them, open that mission and reply at the bottom.`,
    `chưa ${thread.stack ? 'nhận vào luồng' : 'gộp'}, nên việc giao ở đây chưa thấy kết quả đó. Muốn làm tiếp trên kết quả ấy thì mở nhiệm vụ và nhắn ở ô cuối trang.`,
  )}</span></p>`;
}

const modes = () => [
  ['plan', t('Multi-task', 'Nhiều việc'), t('Leader reads the project, splits into tasks, and assigns each by difficulty', 'Trưởng nhóm đọc dự án, chia thành nhiều việc rồi giao từng việc theo độ khó')],
  ['single', t('Single task', 'Một việc'), t('Assign directly to one agent without planning', 'Giao thẳng cho một agent, không lập kế hoạch')],
];
const optionsButton = (count) => button(count ? t(`Options (${count})`, `Tuỳ chọn (${count})`) : t('Options', 'Tuỳ chọn'), 'toggle-composer', { kind: `ghost small opts-btn${ui.composerOpen ? ' on' : ''}`, iconName: 'settings', key: 'options-button', title: t('Options for this request', 'Tuỳ chọn cho lần giao này') });
/** A new line of work may have a branch of its own where the project keeps results on branches. */
const mayStack = (project) => project.settings?.isolation === 'worktree' && Boolean(project.repo?.isGit && project.repo?.hasCommits);

export function composer(project, thread) {
  const c = ui.composer;
  const box = `composer:${project.id}:${thread?.id || 'new'}`;
  const canStack = !thread && mayStack(project);
  return html`${teamNotice()}<form class="card composer" data-key="${box}" data-submit="create-mission" data-workspace="${project.id}" data-thread="${thread?.id || ''}" data-attach="${box}">
    <textarea class="composer-text" name="goal" rows="2" data-draft data-input="keep-draft" data-keydown="composer-key" aria-label="${t('Task to assign', 'Việc cần giao')}" placeholder="${thread ? t('Assign follow-up work in this line. The team already knows the line memory and prior missions.', 'Giao việc tiếp trong luồng này. Đội đã biết ghi nhớ và các nhiệm vụ trước của luồng.') : t('Assign work to the team. E.g., add a change-password page with strength validation and tests.', 'Giao việc cho đội. Ví dụ: thêm trang đổi mật khẩu, có kiểm tra độ mạnh và test.')}">${ui.drafts.get(box) || ''}</textarea>
    ${attachBar(box)}
    <div class="composer-bar">
      ${attachButton(box)}${templatesMenu()}${segmented(modes(), c.mode, 'composer-mode')}<span class="grow"></span>
      ${optionsButton(changed(c, canStack))}${submit(t('Assign', 'Giao việc'), { iconName: 'send', busyKey: 'create-mission' })}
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
      const lines = threadsOf(project.id).filter((x) => !x.archived);
      if (!lines.length) return '';
      return pick(open, 'give-line', 'layers', thread ? thread.title : t('New line', 'Luồng mới'), t('Which line of work to assign to', 'Giao vào luồng việc nào'), () => html`${option(t('New line', 'Luồng mới'), 'give-line', { iconName: 'plus', data: { thread: '' }, on: !thread, hint: t('Work not continuing any existing line', 'Việc không nối tiếp luồng nào đang có') })}<hr />${lines.map((x) => option(x.title, 'give-line', { iconName: 'layers', data: { thread: x.id }, on: x.id === thread?.id }))}`);
    }
    const all = workspaces();
    if (all.length < 2) return html`<span class="give-only">${icon('folder')}<span class="clip">${project.name}</span></span>`;
    return pick(open, 'give-project', 'folder', project.name, t('Which project to assign to', 'Giao cho dự án nào'), () => all.map((w) => option(w.name, 'give-project', { iconName: 'folder', data: { workspace: w.id }, on: w.id === project.id })));
  };
  return foldBox({
    box,
    up,
    submitTo: 'create-mission',
    data: { workspace: project.id, thread: thread?.id || '' },
    label: t('Task to assign', 'Việc cần giao'),
    placeholder: thread ? t('Assign follow-up work in this line. The team already knows the line memory and prior missions.', 'Giao việc tiếp trong luồng này. Đội đã biết ghi nhớ và các nhiệm vụ trước.') : t('Assign work to the team. E.g., add a change-password page with tests.', 'Giao việc cho đội. Ví dụ: thêm trang đổi mật khẩu, có test.'),
    left: (open) => html`${open ? html`${attachButton(box)}${templatesMenu(up)}` : ''}${where(open)}`,
    right: html`${segmented(modes(), c.mode, 'composer-mode')}${optionsButton(changed(c, canStack))}`,
    send: submit(t('Assign', 'Giao việc'), { kind: 'primary give-send', iconName: 'send', busyKey: 'create-mission', key: 'send' }),
    below: html`${thread ? unmergedHint(thread) : ''}${ui.composerOpen ? options(thread, canStack) : ''}`,
  });
}
