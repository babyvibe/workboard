// Entry point: draws the current screen and turns clicks into server actions.
import { fitAll, lookAtNext, refit, scene, setDeps, settle, wire, zoomBy, zoomTo } from './canvas.js';
import { html, keepStanding, morph, resetStanding, still } from './dom.js';
import { PROVIDER, fmtDuration, fmtWhen, joinAssign } from './format.js';
import { pointAt } from './flow.js';
import { isVi, lang, setLang, t } from './i18n.js';
import { standing } from './place.js';
import { provider } from './providers.js';
import { act, api, askedFor, attention, closeToast, connect, currentMission, drawing, go, invalidate, keep, liveRuns, minutesOf, missionHash, missionWait, onRender, overtime, parseHash, redoChoices, state, threadHash, toast, ui, watchRun, whenDrawn } from './store.js';
import { refreshTip } from './tip.js';
import { accountFull } from './views/accounts.js';
import { hasDiff } from './views/acts.js';
import { agentsNow, mostAgents } from './views/agents.js';
import { chosenProject } from './views/composer.js';
import { dashboard, drawDashboard } from './views/dashboard.js';
import { dialogs } from './views/dialogs.js';
import { drawer, firstTab, shownRun } from './views/drawer.js';
import { settingsPage } from './views/settings.js';
import { shell } from './views/shell.js';
import { workspacePage } from './views/workspace.js';

const root = document.getElementById('app');

// ---------------------------------------------------------------- render

const told = new Set();
/** One part of the screen. When it cannot be drawn, only that part is missing, and the console says why, once. */
function part(draw, otherwise) {
  try {
    return draw();
  } catch (error) {
    const where = String(error?.stack || error);
    if (!told.has(where)) {
      told.add(where);
      console.error(error);
    }
    return otherwise(error);
  }
}
const broken = (error) => html`<div class="page narrow" data-key="broken"><div class="empty tall"><h1>${t('This page could not be rendered', 'Trang này chưa vẽ được')}</h1><p>${t('The team is still running normally — only the view hit an error. Reloading usually fixes it.', 'Đội vẫn chạy bình thường, chỉ phần hiển thị bị lỗi. Tải lại trang thường là hết.')}</p><p><code>${error?.message || error}</code></p><div class="acts"><button type="button" class="btn primary" data-action="reload-page">${t('Reload page', 'Tải lại trang')}</button>${ui.route.name === 'home' ? '' : html`<a class="btn" href="#/">${t('Back to Overview', 'Về Tổng quan')}</a>`}</div></div></div>`;

const PAGES = { settings: settingsPage, workspace: workspacePage };
function render(again = false) {
  if (!state.ready) {
    morph(root, html`<div class="boot">${t('Connecting to Workboard…', 'Đang nối với Workboard…')}</div>`);
    return;
  }
  const wantLang = state.settings?.ui?.lang;
  if (wantLang && setLang(wantLang)) resetStanding();
  const scroller = document.getElementById('drawer-body');
  const nearBottom = scroller ? scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80 : true;
  const lastRun = document.getElementById('log')?.dataset.run || null;

  const route = ui.route;
  scene.shown = false;
  const page = part(PAGES[route.name] || dashboard, broken);
  const side = route.name === 'workspace' ? part(drawer, () => '') : '';
  const theme = state.settings?.ui?.theme || 'dark';
  if (document.documentElement.dataset.theme !== theme) {
    document.documentElement.dataset.theme = theme;
    keep('theme', theme);
  }
  // A picture that is gone cannot fill the window.
  if (!scene.shown) ui.full = false;
  const over = part(dialogs, () => '');
  morph(root, part(() => shell(html`<div class="content" id="content">${page}</div>${side}`, over), (error) => html`<div class="boot">${broken(error)}</div>`));
  if (!keepStanding(root) && !again) return render(true);

  afterRender(nearBottom, lastRun);
  return undefined;
}

/** A dialog takes the focus when it opens and gives it back when it closes. */
let focused = null;
function guardFocus() {
  const dialog = document.querySelector('.overlay:not([data-leaving]) > .dialog');
  if (Boolean(dialog) === Boolean(focused)) return;
  if (dialog) {
    focused = { before: document.activeElement };
    (dialog.querySelector('[autofocus]') || dialog.querySelector('footer .btn') || dialog.querySelector('button'))?.focus({ preventScroll: true });
    return;
  }
  const { before } = focused;
  focused = null;
  if (before?.isConnected && before !== document.body) before.focus({ preventScroll: true });
}

/** Where a row of tabs is longer than the window, the open one is brought into sight when it changes. */
const openTabs = new WeakMap();
function showTabs() {
  for (const on of document.querySelectorAll('.tabs > .on')) {
    const row = on.parentElement;
    if (openTabs.get(row) === on) continue;
    openTabs.set(row, on);
    if (row.scrollWidth > row.clientWidth) row.scrollLeft += on.getBoundingClientRect().left - row.getBoundingClientRect().left - (row.clientWidth - on.offsetWidth) / 2;
  }
}

function afterRender(nearBottom, lastRun) {
  drawDashboard();
  refreshTip();
  settle();
  guardFocus();
  showTabs();
  // Follow the log of whichever run the side panel shows.
  const log = document.getElementById('log');
  if (log) {
    watchRun(log.dataset.run);
    const scroller = document.getElementById('drawer-body');
    if (scroller && (nearBottom || lastRun !== log.dataset.run)) scroller.scrollTop = scroller.scrollHeight;
  }
  // Load the diff the first time its tab is shown.
  if (ui.taskId && ui.tab === 'diff' && !ui.diff.has(`task:${ui.taskId}`)) loadDiff(`task:${ui.taskId}`);

  const needs = attention().length;
  const title = needs ? `(${needs}) Workboard` : 'Workboard';
  if (document.title !== title) document.title = title;

  // What Claude Code already has on this machine is read when a screen first shows it.
  const route = ui.route;
  if (route.name === 'home' || ui.dialog?.type === 'add-workspace') {
    if (!ui.claude.projects) loadProjects();
  } else if (onProject(route)) {
    if (!ui.claude.sessions.has(route.workspaceId)) loadSessions(route.workspaceId);
    readRepo(route.workspaceId);
  }
  if (document.querySelector('.agents')) readMachine();
  if (ui.show) {
    const { at, ...where } = ui.show;
    const wanted = document.querySelector(at);
    if (wanted) {
      ui.show = null;
      wanted.scrollIntoView(where);
    }
  }
}

/** A project's own page, not a line of work or a mission in it. */
const onProject = (route) => route.name === 'workspace' && !route.threadId && !route.missionId && state.workspaces.has(route.workspaceId);

/** What this machine has: read while the number of agents is on screen. */
async function readMachine() {
  if (Date.now() - (ui.machine?.at || 0) < 15_000) return;
  ui.machine = { ...ui.machine, at: Date.now() };
  try {
    ui.machine = { ...(await api('GET', '/api/machine')), at: Date.now() };
    invalidate();
  } catch {}
}

/** The branch that is open and what is not committed change outside the board, so a project's page asks again. */
const repoRead = new Map();
function readRepo(id) {
  if (document.hidden || Date.now() - (repoRead.get(id) || 0) < 30_000) return;
  repoRead.set(id, Date.now());
  api('POST', `/api/workspaces/${id}/refresh`).catch(() => {});
}

async function loadProjects(refresh = false) {
  ui.claude.projects = { loading: true, list: ui.claude.projects?.list || [], more: ui.claude.projects?.more || false };
  try {
    const { projects } = await api('GET', `/api/claude/projects${refresh ? '?refresh=1' : ''}`);
    ui.claude.projects = { loading: false, list: projects, more: ui.claude.projects.more };
  } catch (error) {
    ui.claude.projects = { loading: false, list: [], error: error.message };
  }
  invalidate();
}

async function loadSessions(workspaceId) {
  const before = ui.claude.sessions.get(workspaceId);
  ui.claude.sessions.set(workspaceId, { loading: true, list: before?.list || [], more: before?.more || false });
  invalidate();
  try {
    const { sessions } = await api('GET', `/api/workspaces/${workspaceId}/sessions`);
    ui.claude.sessions.set(workspaceId, { loading: false, list: sessions, more: before?.more || false });
  } catch (error) {
    ui.claude.sessions.set(workspaceId, { loading: false, list: [], error: error.message });
  }
  invalidate();
}

/** The model and the effort level chosen in an assign pair, as one value: '', 'auto' or 'provider:model[@effort]'. */
function pairValue(el) {
  const pair = el.closest('.assign-pair') || el.querySelector?.('.assign-pair');
  const model = pair?.querySelector('[name="assignModel"]')?.value ?? '';
  const effort = pair?.querySelector('[name="assignEffort"]')?.value || '';
  return /^(claude|google|chatgpt|deepseek):/.test(model) ? joinAssign(model, effort) : model;
}

const PROGRAM = { claude: 'Claude Code', google: 'Antigravity CLI', chatgpt: 'Codex CLI' };
/** Look at one provider again: its program may have been installed since, or signed in. */
const readAgain = (id) =>
  act(`${id}-refresh`, async () => {
    state.providers = await api('POST', `/api/providers/${id}/check`);
    const found = provider(id).state;
    if (found === 'missing') toast(t(`${PROGRAM[id]} was still not found on this machine.`, `Vẫn chưa thấy ${PROGRAM[id]} trên máy này.`), 'warn');
    else if (found === 'out') toast(t(`${PROGRAM[id]} is installed — sign-in still needed.`, `Đã có ${PROGRAM[id]}, còn bước đăng nhập.`), 'warn');
    else toast(t(`Refreshed ${PROVIDER[id]} ${id === 'claude' ? 'account' : 'accounts'}.`, `Đã đọc lại ${id === 'claude' ? 'tài khoản' : 'các tài khoản'} ${PROVIDER[id]}.`), 'ok');
  });

async function checkModel(provider, model) {
  const key = `${provider}:${model}`;
  if (ui.checking.has(key)) return;
  ui.checking.add(key);
  invalidate();
  try {
    const result = await api('POST', '/api/models/check', { provider, model });
    state.providers = { ...state.providers, models: { ...(state.providers.models || {}), [key]: result } };
  } catch (error) {
    toast(error.message, 'bad');
  } finally {
    ui.checking.delete(key);
    invalidate();
  }
}

/** Where a sign-in that has just begun waits for the user: its steps in the settings, brought into view. */
function showSignIn() {
  closeMenus();
  ui.show = { at: '.sign-steps', block: 'center' };
  ui.settingsTab = 'connect';
  go('#/settings/connect');
}

// ---------------------------------------------------------------- helpers

async function patchSettings(patch) {
  const next = await api('PATCH', '/api/settings', patch);
  state.settings = next;
  invalidate();
}

async function loadDiff(key) {
  const [kind, id] = key.split(':');
  ui.diff.set(key, null);
  invalidate();
  try {
    ui.diff.set(key, await api('GET', `/api/${{ task: 'tasks', mission: 'missions', thread: 'threads' }[kind]}/${id}/diff${ui.diffFull ? '?full=1' : ''}`));
  } catch (error) {
    ui.diff.set(key, { error: error.message });
  }
  invalidate();
}

/** @param say  the cursor goes into the box that writes to the task's agent */
function openTask(taskId, tab = '', say = false) {
  const task = state.tasks.get(taskId);
  if (!task) return;
  ui.taskId = taskId;
  ui.planRunId = null;
  ui.logRunId = null;
  ui.editing = false;
  ui.tab = tab || (say ? 'log' : firstTab(task));
  ui.diff.delete(`task:${taskId}`);
  const run = shownRun(task);
  if (run) watchRun(run.id);
  if (say) whenDrawn(() => document.querySelector(`form[data-attach="task:${taskId}"] textarea`), (field) => field.focus());
}

function closeDrawer() {
  ui.taskId = null;
  ui.planRunId = null;
  ui.editing = false;
}

// ---------------------------------------------------------------- attached files

const MAX_ATTACH = 20 * 1024 * 1024;

/** Send files to the server and show them as chips in the box they were added to. */
async function addFiles(box, files) {
  const list = ui.attach.get(box) || [];
  ui.attach.set(box, list);
  for (const file of [...files].slice(0, 12 - list.length)) {
    if (file.size > MAX_ATTACH) {
      toast(t(`${file.name} is larger than 20 MB and cannot be attached.`, `${file.name} lớn hơn 20 MB nên không đính kèm được.`), 'warn');
      continue;
    }
    // A pasted screenshot has no useful name of its own.
    const name = file.name && file.name !== 'image.png' ? file.name : `${t('screenshot', 'anh-chup')}-${new Date().toTimeString().slice(0, 8).replace(/:/g, '')}.png`;
    const entry = { id: null, name, size: file.size, image: file.type.startsWith('image/'), loading: true };
    list.push(entry);
    invalidate();
    try {
      const res = await fetch(`/api/attachments?name=${encodeURIComponent(name)}`, { method: 'POST', body: file });
      const saved = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(saved.error || t('Could not upload file.', 'Không tải được tệp lên.'));
      Object.assign(entry, saved, { loading: false });
    } catch (error) {
      list.splice(list.indexOf(entry), 1);
      toast(error.message, 'bad');
    }
    invalidate();
  }
}

/** The ids of a box's uploaded files. Throws while one is still on its way, so nothing is sent without it. */
function attachedIds(box) {
  const list = ui.attach.get(box) || [];
  if (list.some((f) => f.loading)) throw new Error(t('Attachments are still uploading. Wait a moment and send again.', 'Tệp đính kèm đang tải lên. Đợi một chút rồi gửi lại.'));
  return list.map((f) => f.id);
}

const confirmThen = (title, text, confirm, exec, tone = 'danger') => {
  ui.dialog = { type: 'confirm', title, text, confirm, tone, exec };
};

const formData = (form) => Object.fromEntries(new FormData(form).entries());

/** The last look, at a workflow or at lists, holds for every level: the project, its lines, their missions. */
const viewOfLook = () => (ui.look === 'list' ? 'board' : 'flow');
function setLook(look) {
  ui.look = look;
  keep('look', look);
  if (['flow', 'list'].includes(ui.wsTab)) ui.wsTab = look;
  if (['flow', 'list'].includes(ui.threadTab)) ui.threadTab = look;
  if (['flow', 'board'].includes(ui.view)) ui.view = viewOfLook();
}

/** Put the cursor into the box work is given through, at the end of what is written there; the box opens by that. */
function openBox() {
  const put = (field) => {
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  };
  // The page it is on may still have to come: the address changes first, then the page is drawn.
  setTimeout(() => whenDrawn(() => document.querySelector('.give-text, .composer-text'), put), 40);
}

/** Put words into a box where work is given: what is kept for it, and the box itself when it is on screen. */
function fillBox(box, text) {
  ui.drafts.set(box, text);
  const field = document.querySelector(`form[data-attach="${CSS.escape(box)}"] textarea`);
  if (!field) return;
  field.value = text;
  field.focus();
}

function setAgents(n) {
  if (!(Number.isInteger(n) && n >= 1 && n <= mostAgents())) {
    toast(t(`Choose a number from 1 to ${mostAgents()}.`, `Hãy chọn một số từ 1 đến ${mostAgents()}.`), 'warn');
    return undefined;
  }
  return act('agents', async () => {
    await patchSettings({ run: { maxConcurrent: n } });
    ui.agents = null;
    for (const input of document.querySelectorAll('.agents input')) input.value = agentsNow();
    toast(t(`Up to ${agentsNow()} agents will now run concurrently.`, `Từ giờ tối đa ${agentsNow()} agent chạy cùng lúc.`), 'ok');
  });
}

const closeMenus = () => {
  ui.menu = null;
};

/** The part of the window a menu can show in: no box around it cuts it there. */
function openArea(box) {
  const area = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  for (let e = box; e && e !== document.body; e = e.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(e);
    if (overflowX === 'visible' && overflowY === 'visible') continue;
    const r = e.getBoundingClientRect();
    area.left = Math.max(area.left, r.left);
    area.top = Math.max(area.top, r.top);
    area.right = Math.min(area.right, r.right);
    area.bottom = Math.min(area.bottom, r.bottom);
  }
  // What stands at the foot of the page lies over the rest of it, and higher up while something is written in it.
  const foot = document.querySelector('.page-foot');
  if (foot?.offsetHeight && foot.parentElement.contains(box) && !foot.contains(box)) area.bottom = Math.min(area.bottom, (foot.querySelector('.give.open') || foot).getBoundingClientRect().top);
  return area;
}

/** A menu opens towards the side with room and never past an edge. Where neither side has room, the page goes along. */
function place(pop) {
  const box = pop.offsetParent;
  if (!box || !ui.menu || getComputedStyle(pop).position === 'fixed') return;
  // Its opening animation shows it smaller than it comes to be, and a page scrolls no further than what is in it.
  pop.style.animation = 'none';
  const free = box.matches('.wf-pop');
  const measure = (how) => {
    const at = box.getBoundingClientRect();
    const usual = { left: at.left + box.clientLeft + pop.offsetLeft, top: at.top + box.clientTop + pop.offsetTop, width: pop.offsetWidth, height: pop.offsetHeight };
    const side = free ? { left: at.left + Number(box.dataset.from), right: at.left + Number(box.dataset.to) } : null;
    return standing(at, usual, openArea(box), { own: box === pop.parentElement, free, side, ...how });
  };
  let to = measure();
  let glide = null;
  if (to.hidden) {
    glide = reveal(pop);
    to = measure({ last: true });
    glide(true);
  }
  pop.style.animation = '';
  // While it opens there may be nothing yet to scroll to: once it has its size, the page goes on to the end.
  if (glide) Promise.all(pop.getAnimations().map((one) => one.finished)).then(() => pop.isConnected && glide(false), () => {});
  if (!to.turn && !to.x && !to.y && !to.max) return;
  ui.menuAt = { name: ui.menu, turn: to.turn, x: to.x, y: to.y, max: to.max };
  invalidate();
}

function prToast(pr) {
  if (pr?.created) toast(t('Branch pushed and pull request opened. Click the Pull request badge to view.', 'Đã đẩy nhánh và mở pull request. Bấm thẻ Pull request để xem.'), 'ok');
  else if (pr?.url) toast(t('Branch pushed to origin. Click "Open pull request" to create it on your repo host.', 'Đã đẩy nhánh lên origin. Bấm thẻ "Mở pull request" để tạo pull request trên trang của repo.'), 'ok');
  else toast(t('Branch pushed to origin.', 'Đã đẩy nhánh lên origin.'), 'ok');
}
const missionOf = (el) => state.missions.get(el.dataset.mission);

/** The page moves just far enough to show all of a menu. @returns (start) => what shows that as a movement, not as a jump: from its start, or on from where it is */
function reveal(pop) {
  const moved = [];
  for (let page = pop.parentElement; page && page !== document.body; page = page.parentElement) {
    if (!/auto|scroll/.test(getComputedStyle(page).overflowY)) continue;
    const area = openArea(pop.offsetParent);
    const top = pop.offsetParent.getBoundingClientRect().top + pop.offsetTop;
    const above = top - 12 - area.top;
    const below = top + pop.offsetHeight + 12 - area.bottom;
    const by = above < 0 ? above : below > 0 ? Math.min(below, above) : 0;
    if (!by) break;
    const from = page.scrollTop;
    page.scrollTop = from + by;
    if (page.scrollTop !== from) moved.push([page, from, page.scrollTop]);
  }
  return (start) => {
    const behavior = still?.matches ? 'auto' : 'smooth';
    for (const [page, from, to] of moved) {
      if (start && behavior === 'smooth') page.scrollTop = from;
      if (Math.abs(page.scrollTop - to) > 1) page.scrollTo({ top: to, behavior });
    }
  };
}

function switchLang(next) {
  const value = next === 'vi' ? 'vi' : 'en';
  if (setLang(value)) resetStanding();
  if (state.settings?.ui) state.settings.ui.lang = value;
  render();
  api('PATCH', '/api/settings', { ui: { lang: value } }).catch(() => {});
}

// ---------------------------------------------------------------- actions

const actions = {
  // frame
  'reload-page': () => location.reload(),
  'toggle-menu': (el) => {
    const name = el.dataset.menu;
    ui.menu = ui.menu === name ? null : name;
    ui.menuAt = null;
    if (ui.menu) whenDrawn(() => document.querySelector(`:is([data-key="pop-${name}"], .wf-pop > .pop):not([data-leaving])`), place);
  },
  'set-mode': (el) => act('settings', () => patchSettings({ routing: { mode: el.dataset.mode || el.dataset.value } })),
  // Long lists and long texts are cut until asked for.
  'open-part': (el) => {
    // Selecting words to copy them should not fold them.
    if (el.tagName !== 'BUTTON' && String(window.getSelection?.() || '')) return;
    const { part } = el.dataset;
    if (ui.open.has(part)) ui.open.delete(part);
    else ui.open.add(part);
  },
  'open-attention': (el) => {
    const mission = missionOf(el);
    if (!mission) return;
    closeMenus();
    ui.view = viewOfLook();
    go(missionHash(mission));
    ui.route = { name: 'workspace', workspaceId: mission.workspaceId, missionId: mission.id, threadId: null };
    if (el.dataset.task) openTask(el.dataset.task, el.dataset.tab);
    else if (el.dataset.run) {
      closeDrawer();
      ui.planRunId = el.dataset.run;
      watchRun(el.dataset.run);
    } else closeDrawer();
  },
  'set-theme': (el) => act('settings', () => patchSettings({ ui: { theme: el.dataset.value } })),
  'toggle-theme': () => act('settings', () => patchSettings({ ui: { theme: state.settings.ui.theme === 'dark' ? 'light' : 'dark' } })),
  'toggle-lang': () => switchLang(isVi() ? 'en' : 'vi'),
  'set-lang': (el) => switchLang(el.dataset.lang || el.dataset.value),
  'check-providers': () =>
    act('check-providers', async () => {
      state.providers = await api('POST', '/api/providers/check');
      const { gitLack } = state.providers;
      toast(gitLack ? t(`${gitLack} — the team cannot take work yet.`, `${gitLack}, đội chưa nhận việc được.`) : t('Connections checked.', 'Đã kiểm tra kết nối.'), gitLack ? 'warn' : 'ok');
    }),

  // A rail or in full in a wide window; in a narrow one it slides in over the page.
  'toggle-side': () => {
    if (window.innerWidth < 1024) {
      ui.sideOpen = !ui.sideOpen;
      return;
    }
    ui.rail = !ui.rail;
    keep('rail', ui.rail ? '1' : '0');
  },
  'measure-claude': () =>
    act('measure-claude', async () => {
      state.providers = await api('POST', '/api/providers/claude/measure');
      toast(t('Claude quota refreshed.', 'Đã đo lại hạn mức Claude.'), 'ok');
    }),

  // workspaces
  'add-workspace': () => {
    ui.dialog = { type: 'add-workspace' };
  },
  'pick-known-project': (el) => {
    const input = document.getElementById('ws-path');
    if (input) input.value = el.dataset.path;
    return false;
  },
  'add-known-project': (el) =>
    act(`add-known:${el.dataset.path}`, async () => {
      const workspace = await api('POST', '/api/workspaces', { path: el.dataset.path });
      state.workspaces.set(workspace.id, workspace);
      loadProjects(true);
      go(`#/w/${workspace.id}`);
    }),
  'more-known-projects': () => {
    if (ui.claude.projects) ui.claude.projects.more = true;
  },

  // sessions Claude Code already has
  'reload-sessions': (el) => {
    loadSessions(el.dataset.workspace);
  },
  'more-sessions': (el) => {
    const entry = ui.claude.sessions.get(el.dataset.workspace);
    if (entry) entry.more = true;
  },
  'open-continue-session': (el) => {
    const session = ui.claude.sessions.get(el.dataset.workspace)?.list.find((s) => s.id === el.dataset.session);
    if (session) ui.dialog = { type: 'continue-session', workspaceId: el.dataset.workspace, session };
  },
  'open-session-terminal': (el) =>
    act('open-terminal', async () => {
      await api('POST', `/api/workspaces/${el.dataset.workspace}/sessions/${el.dataset.session}/open`);
      toast(t('Session opened in a terminal window.', 'Đã mở phiên trong một cửa sổ terminal.'), 'ok');
    }),
  'submit-continue-session': (form) =>
    act('continue-session', async () => {
      const text = form.elements.text.value.trim();
      if (!text) throw new Error(t('Please enter what to do next.', 'Hãy viết việc cần làm tiếp.'));
      const mission = await api('POST', `/api/workspaces/${form.dataset.workspace}/sessions/${form.dataset.session}/continue`, {
        text,
        assign: pairValue(form) || undefined,
        toolset: form.elements.toolset.value || undefined,
      });
      state.missions.set(mission.id, mission);
      ui.dialog = null;
      closeDrawer();
      go(missionHash(mission));
    }),

  // lines of work
  'set-thread-tab': (el) => {
    ui.threadTab = el.dataset.tab;
    if (['flow', 'list'].includes(ui.threadTab)) setLook(ui.threadTab);
  },
  'save-thread': (form) =>
    act('save-thread', async () => {
      const thread = state.threads.get(form.dataset.thread);
      const data = new FormData(form);
      const patch = {
        title: String(data.get('title') || '').trim() || undefined,
        scope: String(data.get('scope') || '').split('\n'),
        memoryLock: data.get('memoryLock') === 'on',
        stack: data.get('stack') === 'on',
      };
      // Notes are only marked as the user's when the user changed them.
      const memory = String(data.get('memory') || '').trim();
      if (memory !== (thread?.memory || '')) patch.memory = memory;
      await api('PATCH', `/api/threads/${form.dataset.thread}`, patch);
      toast(t('Workstream saved.', 'Đã lưu luồng việc.'), 'ok');
    }),
  'thread-leader': (el) => act('thread-opt', () => api('PATCH', `/api/threads/${el.dataset.thread}`, { leaderAssign: pairValue(el) || 'auto' })),
  'thread-review': (el) => act('thread-opt', () => api('PATCH', `/api/threads/${el.dataset.thread}`, { review: el.value || null })),
  'archive-thread': (el) =>
    act('thread-opt', async () => {
      const thread = await api('PATCH', `/api/threads/${el.dataset.thread}`, { archived: el.dataset.archived === '1' });
      if (thread.archived) go(`#/w/${thread.workspaceId}`);
    }),
  'ask-remove-thread': (el) => {
    const thread = state.threads.get(el.dataset.thread);
    const count = [...state.missions.values()].filter((m) => m.threadId === thread.id).length;
    confirmThen(
      t('Delete this workstream?', 'Xoá luồng việc này?'),
      t(
        `«${thread.title}» along with ${count} ${count === 1 ? 'mission' : 'missions'} and their run history will be removed from the board, including unmerged work branches. Code already merged into your branch stays untouched.${thread.branch ? ` Branch ${thread.branch} is kept in the repo if it still has unmerged changes.` : ''}`,
        `«${thread.title}» cùng ${count} nhiệm vụ và lịch sử chạy của chúng sẽ bị xoá khỏi bảng, kể cả nhánh làm việc chưa gộp. Mã đã gộp vào nhánh của bạn thì giữ nguyên.${thread.branch ? ` Nhánh ${thread.branch} của luồng được giữ lại trong repo nếu còn thay đổi chưa vào nhánh của bạn.` : ''}`,
      ),
      t('Delete workstream', 'Xoá luồng'),
      async () => {
        const gone = await api('DELETE', `/api/threads/${thread.id}`);
        closeDrawer();
        go(`#/w/${thread.workspaceId}`);
        if (gone.keptBranch) toast(t(`Branch ${gone.keptBranch} still has unmerged changes and was kept in the repo.`, `Nhánh ${gone.keptBranch} còn thay đổi chưa gộp nên được giữ lại trong repo.`), 'info');
      },
    );
  },
  'open-thread-diff': (el) => {
    ui.dialog = { type: 'thread-diff', threadId: el.dataset.thread };
    loadDiff(`thread:${el.dataset.thread}`);
  },
  'ask-merge-thread': (el) => {
    const thread = state.threads.get(el.dataset.thread);
    const base = thread.base?.branch || t('your branch', 'nhánh của bạn');
    confirmThen(
      t(`Merge entire workstream into ${base}?`, `Gộp cả luồng vào ${base}?`),
      t(
        `All accepted missions in «${thread.title}» (branch ${thread.branch}) will be merged into ${base} in your project folder. If git reports a conflict, nothing is merged and your repo stays untouched.`,
        `Mọi nhiệm vụ đã nhận của «${thread.title}» (nhánh ${thread.branch}) sẽ được gộp vào ${base} trong thư mục dự án của bạn. Nếu git báo xung đột thì không gộp gì cả và repo giữ nguyên.`,
      ),
      t('Merge workstream', 'Gộp cả luồng'),
      async () => {
        await api('POST', `/api/threads/${thread.id}/merge`);
        toast(t(`Merged workstream into ${base}.`, `Đã gộp luồng vào ${base}.`), 'ok');
      },
      'primary',
    );
  },
  'ask-pr-thread': (el) => {
    const thread = state.threads.get(el.dataset.thread);
    confirmThen(
      t('Push workstream branch to origin?', 'Đẩy nhánh của luồng lên origin?'),
      t(
        `Branch ${thread.branch} will be pushed to origin and a pull request opened into ${thread.base?.branch || 'the base branch'} (via GitHub CLI if installed, otherwise you will get a link to open it). This pushes code outside your machine.`,
        `Nhánh ${thread.branch} sẽ được đẩy lên remote origin của repo, rồi mở pull request vào ${thread.base?.branch || 'nhánh gốc'} (bằng GitHub CLI nếu máy có, không thì bạn nhận đường dẫn để tự mở). Việc này đưa mã ra ngoài máy bạn.`,
      ),
      t('Push and open pull request', 'Đẩy lên và mở pull request'),
      async () => {
        const updated = await api('POST', `/api/threads/${thread.id}/pr`);
        prToast(updated.pr);
      },
      'primary',
    );
  },
  'pick-folder': () =>
    act('pick-folder', async () => {
      const { path } = await api('POST', '/api/pick-folder');
      const input = document.getElementById('ws-path');
      if (path && input) input.value = path;
    }),
  'save-workspace': (form) =>
    act('save-workspace', async () => {
      const data = formData(form);
      if (!data.path?.trim()) throw new Error(t('Please enter or choose a project folder.', 'Hãy nhập hoặc chọn thư mục dự án.'));
      const workspace = await api('POST', '/api/workspaces', { path: data.path, name: data.name });
      state.workspaces.set(workspace.id, workspace);
      ui.dialog = null;
      go(`#/w/${workspace.id}`);
    }),
  'set-ws-tab': (el) => {
    ui.wsTab = el.dataset.tab;
    if (['flow', 'list'].includes(ui.wsTab)) setLook(ui.wsTab);
  },
  'ws-setting': (el) =>
    act('ws-setting', () => api('PATCH', `/api/workspaces/${el.dataset.workspace}`, { settings: { [el.name]: el.value || null } })),
  'ws-autocommit': (el) => act('ws-setting', () => api('PATCH', `/api/workspaces/${el.dataset.workspace}`, { settings: { autoCommit: el.value === '' ? null : el.value === '1' } })),
  'save-ws-work': (form) =>
    act('ws-setting', async () => {
      const data = new FormData(form);
      const workspace = state.workspaces.get(form.dataset.workspace);
      const patch = {
        settings: {
          checks: String(data.get('checks') || '').split('\n'),
          autoCheck: data.get('autoCheck') === 'on',
          quickChecks: String(data.get('quickChecks') || '').split('\n').map((l) => l.trim()).filter(Boolean),
          autoQuickCheck: data.get('autoQuickCheck') === 'on',
          riskPaths: String(data.get('riskPaths') || '').split('\n').map((l) => l.trim()).filter(Boolean),
          envMode: String(data.get('envMode') || 'copy'),
          shared: String(data.get('shared') || '').split(','),
          depsLocked: data.get('depsLocked') === 'on',
        },
        memoryLock: data.get('memoryLock') === 'on',
      };
      const memory = String(data.get('memory') || '').trim();
      if (memory !== (workspace?.memory || '')) patch.memory = memory;
      await api('PATCH', `/api/workspaces/${form.dataset.workspace}`, patch);
      toast(t('Project settings saved.', 'Đã lưu cài đặt của dự án.'), 'ok');
    }),
  'remove-rule': (el) => {
    const workspace = state.workspaces.get(el.dataset.workspace);
    const allow = (workspace?.settings?.allow || []).filter((_, index) => index !== Number(el.dataset.index));
    return act('ws-setting', () => api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { allow } }));
  },
  'open-workspace-folder': (el) => act('open-folder', () => api('POST', `/api/workspaces/${el.dataset.workspace}/open`)),
  'ask-remove-workspace': (el) => {
    const workspace = state.workspaces.get(el.dataset.workspace);
    confirmThen(
      t('Remove project from board?', 'Xoá dự án khỏi bảng?'),
      t(
        `«${workspace.name}» and its missions will be removed from the board, and unmerged work branches will be deleted. Your folder and source code stay untouched.`,
        `«${workspace.name}» và các nhiệm vụ của nó sẽ biến mất khỏi bảng, các nhánh làm việc chưa gộp sẽ bị xoá. Thư mục và mã nguồn của bạn giữ nguyên.`,
      ),
      t('Remove project', 'Xoá dự án'),
      async () => {
        await api('DELETE', `/api/workspaces/${workspace.id}`);
        go('#/');
      },
    );
  },

  // the home page
  'give-project': (el) => {
    ui.composer.workspaceId = el.dataset.workspace;
  },
  'set-hours': (el) => {
    ui.hours = Number(el.dataset.value);
  },
  'toggle-motion': () => {
    ui.motion = !ui.motion;
    keep('motion', ui.motion ? 'on' : 'off');
  },
  'enable-provider': (el) => act('settings', () => patchSettings({ providers: { [el.dataset.provider]: { enabled: true } } })),

  // how many agents work at the same time
  'set-agents': (el) => setAgents(Number(el.dataset.value)),
  'type-agents': (el) => {
    ui.agents = Math.round(Number(el.value)) || null;
  },
  'step-agents': (el) => {
    const input = el.closest('form').elements.agents;
    ui.agents = Math.min(mostAgents(), Math.max(1, (ui.agents ?? agentsNow()) + Number(el.dataset.by)));
    input.value = ui.agents;
  },
  'save-agents': (form) => setAgents(Number(form.elements.agents.value)),

  // the workflow
  'flow-next': (el) => lookAtNext(scene.groups[el.dataset.kind] || []),
  'flow-zoom': (el) => {
    const by = Number(el.dataset.by);
    if (by) zoomBy(by > 0 ? 1.25 : 1 / 1.25);
    else zoomTo(1);
  },
  'flow-fit': fitAll,
  'flow-follow': () => {
    const on = !ui.follow;
    refit();
    ui.follow = on;
  },
  'flow-all': (el) => {
    ui.flowAll = el.dataset.value === '1';
    refit();
  },
  'flow-full': () => {
    ui.full = !ui.full;
  },
  // Very many missions: one lane of them as a list, and one of them by its name.
  'open-lane': (el) => {
    ui.lane = el.dataset.lane;
    const thread = state.threads.get(el.dataset.thread);
    if (!thread) {
      ui.wsTab = 'list';
      return;
    }
    go(threadHash(thread));
    ui.route = { name: 'workspace', workspaceId: thread.workspaceId, missionId: null, threadId: thread.id };
    ui.threadTab = 'list';
    ui.taskId = null;
    whenDrawn(() => document.getElementById('content'), (page) => page.scrollTo(0, 0));
  },
  'pick-lane': (el) => {
    ui.lane = el.dataset.value;
  },
  'show-more': (el) => {
    ui.shown.set(el.dataset.part, (ui.shown.get(el.dataset.part) || 0) + Number(el.dataset.by));
  },
  find: (el) => {
    ui.find = { at: el.dataset.at, text: el.value };
    refit();
  },
  'find-key': (el, event) => {
    if (event.key !== 'Escape' || !el.value) return false;
    event.stopPropagation();
    return actions['find-clear'](el);
  },
  'find-clear': () => {
    ui.find = { at: '', text: '' };
    const field = document.querySelector('[data-input="find"]');
    if (field) field.value = '';
    field?.focus();
    refit();
  },
  'cut-link': (el) => {
    const { from, to } = el.dataset;
    const task = state.tasks.get(to);
    if (task) setDeps(to, (task.deps || []).filter((id) => id !== from));
  },
  'add-after': (el) => {
    const task = state.tasks.get(el.dataset.task);
    if (task) ui.dialog = { type: 'add-task', missionId: task.missionId, after: task.id };
  },
  'give-line': (el) => {
    ui.composer.threadId = el.dataset.thread || null;
    openBox();
  },
  'open-mission': (el) => {
    const mission = missionOf(el);
    if (!mission) return;
    go(missionHash(mission));
    if (!el.dataset.run) return;
    closeDrawer();
    ui.planRunId = el.dataset.run;
    watchRun(el.dataset.run);
  },
  // A part of the report: what the check commands printed, what the leader said.
  'open-report': (el) => {
    ui.view = 'report';
    whenDrawn(() => document.getElementById(`report-${el.dataset.part}`), (part) => part.scrollIntoView({ block: 'start' }));
  },

  // composer
  // An example, or an earlier request, put into the box to be worded further.
  'use-example': (el) => fillBox(el.dataset.box, el.dataset.text),
  'composer-mode': (el) => {
    ui.composer.mode = el.dataset.value;
  },
  'composer-preset': (el) => {
    ui.composer.preset = el.dataset.value || '';
  },
  'toggle-composer': () => {
    ui.composerOpen = !ui.composerOpen;
  },
  // What is typed is remembered, so a look at another screen does not lose it.
  'keep-draft': (el) => {
    ui.drafts.set(el.form.dataset.attach, el.value);
    return false;
  },
  'composer-opt': (el) => {
    ui.composer[el.name] = el.type === 'checkbox' ? el.checked : el.value;
  },
  'composer-leader': (el) => {
    ui.composer.leader = pairValue(el);
  },
  'composer-assign': (el) => {
    ui.composer.assign = pairValue(el) || 'auto';
  },
  'manage-templates': (el) => {
    ui.dialog = { type: 'templates', text: el.closest('form').elements.goal.value };
  },
  'use-template': (el) => {
    const goal = el.closest('form').elements.goal;
    const template = (state.settings.templates || []).find((t) => t.id === el.dataset.template);
    if (!template) return;
    // The template's text goes in front of whatever is already typed, and its options are set.
    goal.value = goal.value.trim() ? `${template.text}\n\n${goal.value}` : template.text;
    ui.drafts.set(goal.form.dataset.attach, goal.value);
    Object.assign(ui.composer, { mode: template.mode || ui.composer.mode, leader: template.leader || '', review: template.review || '', toolset: template.toolset || '' });
    goal.focus();
  },
  'save-template': (form) =>
    act('settings', async () => {
      const text = form.elements.text.value.trim();
      if (!text) throw new Error(t('Template has no content.', 'Mẫu chưa có nội dung.'));
      const c = ui.composer;
      const template = { name: form.elements.name.value.trim(), text, mode: c.mode, leader: c.mode === 'plan' ? c.leader : '', review: c.review, toolset: c.toolset };
      await patchSettings({ templates: [...(state.settings.templates || []), template] });
      ui.dialog = null;
      toast(t('Template saved. Pick it from Templates next time you assign work.', 'Đã lưu mẫu. Lần sau chọn ở nút Mẫu khi giao việc.'), 'ok');
    }),
  'remove-template': (el) => act('settings', () => patchSettings({ templates: (state.settings.templates || []).filter((t) => t.id !== el.dataset.template) })),
  'attach-pick': (el) => {
    addFiles(el.dataset.box, [...el.files]);
    el.value = '';
    // Choosing a file took the focus away; give it back to the box the files belong to.
    el.closest('form')?.querySelector('textarea')?.focus();
  },
  'attach-remove': (el) => {
    const list = ui.attach.get(el.dataset.box) || [];
    list.splice(Number(el.dataset.index), 1);
  },
  'composer-key': (el, event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      el.form.requestSubmit();
    }
  },
  'create-mission': (form) => {
    const goal = form.elements.goal.value.trim();
    if (!goal) return form.elements.goal.focus();
    return act('create-mission', async () => {
      const c = ui.composer;
      const box = form.dataset.attach;
      const body = { workspaceId: form.dataset.workspace, goal, mode: c.mode, attachments: attachedIds(box) };
      // Inside a line of work the request joins it; on the project's page it opens a new line.
      if (form.dataset.thread) body.threadId = form.dataset.thread;
      else if (c.stack) body.stack = true;
      if (c.review) body.review = c.review;
      if (c.toolset) body.toolset = c.toolset;
      if (c.preset) body.preset = c.preset;
      if (c.mode === 'plan') Object.assign(body, { autoStart: c.autoStart, approval: c.each ? 'each' : 'auto', ...(c.leader ? { leaderAssign: c.leader } : {}) });
      else Object.assign(body, { tier: c.tier || 'medium', role: c.role || 'build', assign: c.assign || 'auto' });
      const mission = await api('POST', '/api/missions', body);
      state.missions.set(mission.id, mission);
      form.elements.goal.value = '';
      ui.drafts.delete(box);
      ui.attach.delete(box);
      c.threadId = null;
      closeDrawer();
      go(missionHash(mission));
    });
  },

  // missions
  'plan-mission': (el) => act(`mission:${el.dataset.mission}`, () => api('POST', `/api/missions/${el.dataset.mission}/plan`)),
  'start-mission': (el) => act(`mission:${el.dataset.mission}`, () => api('POST', `/api/missions/${el.dataset.mission}/start`)),
  'pause-mission': (el) => act(`mission:${el.dataset.mission}`, () => api('POST', `/api/missions/${el.dataset.mission}/pause`)),
  'stop-mission': (el) => act(`mission:${el.dataset.mission}`, () => api('POST', `/api/missions/${el.dataset.mission}/stop`)),
  'open-redo': (el) => {
    const mission = missionOf(el);
    const [scope] = redoChoices(mission);
    if (scope) ui.dialog = { type: 'redo', missionId: mission.id, scope };
    closeMenus();
  },
  // The words of the new request stay while the user looks at the other choices.
  'redo-scope': (el) => {
    ui.dialog = { ...ui.dialog, scope: el.value, goal: el.form.elements.goal?.value ?? ui.dialog.goal };
  },
  'submit-redo': (form) => {
    const id = form.dataset.mission;
    const { scope } = ui.dialog;
    const fresh = scope === 'plan';
    ui.dialog.sent = redoChoices(state.missions.get(id));
    return act(`redo:${id}`, async () => {
      const box = `redo:${id}`;
      const who = pairValue(form);
      const body = { scope, note: form.elements.note.value.trim(), ...(who ? { [fresh ? 'leader' : 'assign']: who } : {}) };
      if (fresh) Object.assign(body, { goal: form.elements.goal.value, autoStart: form.elements.autoStart.checked, attachments: attachedIds(box) });
      const mission = await api('POST', `/api/missions/${id}/redo`, body);
      ui.attach.delete(box);
      ui.dialog = null;
      // What was open belongs to the earlier go.
      closeDrawer();
      toast(fresh ? t('Cleared — leader is creating a new plan.', 'Đã dọn xong, trưởng nhóm đang lập kế hoạch mới.') : t('Cleared — team is restarting work.', 'Đã dọn xong, đội bắt đầu làm lại.'), 'ok');
      if (currentMission()?.id !== id) go(missionHash(mission));
    });
  },
  // A mission that is closed cannot be done again in place: what it was asked goes back into the box of its line.
  'give-again': (el) => {
    const mission = missionOf(el);
    if (!mission) return;
    const thread = state.threads.get(mission.threadId);
    ui.drafts.set(`composer:${mission.workspaceId}:${thread?.id || 'new'}`, askedFor(mission));
    closeMenus();
    ui.wsTab = ui.threadTab = ui.look;
    go(thread ? threadHash(thread) : `#/w/${mission.workspaceId}`);
    openBox();
  },
  'keep-mission': (el) => act(`mission:${el.dataset.mission}`, () => api('POST', `/api/missions/${el.dataset.mission}/keep`)),
  'open-mission-folder': (el) => act('open-folder', () => api('POST', `/api/missions/${el.dataset.mission}/open`)),
  'open-mission-diff': (el) => {
    ui.dialog = { type: 'diff', missionId: el.dataset.mission };
    loadDiff(`mission:${el.dataset.mission}`);
  },
  // The end of a workflow: what came out of it, as changes where there are some, else in words.
  'open-finish': (el) => {
    const mission = missionOf(el);
    if (!mission) return;
    if (!hasDiff(mission) || !['review', 'done'].includes(mission.status)) {
      ui.view = 'report';
      return;
    }
    ui.dialog = { type: 'diff', missionId: mission.id };
    loadDiff(`mission:${mission.id}`);
  },
  'deliver-mission': (el) =>
    act(`mission:${el.dataset.mission}`, async () => {
      const mission = await api('POST', `/api/missions/${el.dataset.mission}/deliver`);
      if (ui.dialog?.type === 'diff') ui.dialog = null;
      const n = mission.worktree?.delivered?.files?.length || 0;
      toast(t(`Applied ${n} changed ${n === 1 ? 'file' : 'files'} to your project folder (uncommitted).`, `Đã đưa ${n} tệp thay đổi vào thư mục dự án, chưa commit.`), 'ok');
    }),
  'ask-commit-mission': (el) => {
    const mission = missionOf(el);
    const d = mission.worktree?.delivered;
    const branch = state.workspaces.get(mission.workspaceId)?.repo?.branch || t('current branch', 'nhánh đang mở');
    const n = (d?.all?.length ? d.all : d?.files || []).length;
    confirmThen(
      t(`Commit to ${branch}?`, `Commit lên ${branch}?`),
      t(
        `Commit the ${n} ${n === 1 ? 'file' : 'files'} changed by «${mission.title}» to ${branch} under your git author name, using the mission title as the message. The full current contents of those files will be committed; other files you edited stay untouched. Nothing is pushed.`,
        `Commit đúng ${n} tệp mà «${mission.title}» đã đổi lên ${branch}, bằng tên git của bạn, với tiêu đề là tên nhiệm vụ. Toàn bộ nội dung hiện tại của các tệp đó được commit; các tệp khác bạn đang sửa không bị đụng tới. Không đẩy lên đâu cả.`,
      ),
      'Commit',
      () =>
        act(`mission:${mission.id}`, async () => {
          const updated = await api('POST', `/api/missions/${mission.id}/commit`);
          const target = updated.worktree?.delivered?.commit?.branch || branch;
          toast(t(`Committed to ${target}. Not pushed.`, `Đã commit lên ${target}. Chưa đẩy lên đâu cả.`), 'ok');
        }),
      'primary',
    );
  },
  'ask-undo-mission': (el) => {
    const mission = missionOf(el);
    const d = mission.worktree?.delivered;
    const n = (d?.all?.length ? d.all : d?.files || []).length;
    confirmThen(
      t('Revert from project folder?', 'Gỡ khỏi thư mục dự án?'),
      t(
        `The ${n} ${n === 1 ? 'file' : 'files'} applied by «${mission.title}» will be reverted to their previous state and the mission discarded. Only works if you have not edited those files since; otherwise nothing is touched.`,
        `${n} tệp «${mission.title}» đã đưa vào thư mục dự án sẽ trở về như trước, và nhiệm vụ được bỏ. Chỉ làm được khi bạn chưa sửa tiếp các tệp đó; nếu đã sửa thì không có gì bị đụng tới.`,
      ),
      t('Revert', 'Gỡ ra'),
      async () => {
        await api('POST', `/api/missions/${mission.id}/discard`);
        toast(t('Reverted changes from project folder.', 'Đã gỡ các thay đổi khỏi thư mục dự án.'), 'ok');
      },
    );
  },
  'ask-pr-mission': (el) => {
    const mission = missionOf(el);
    confirmThen(
      t('Push branch to origin and open pull request?', 'Đẩy nhánh lên origin và mở pull request?'),
      t(
        `Branch ${mission.worktree?.branch} will be pushed to origin and a pull request opened into ${mission.worktree?.baseBranch} (via GitHub CLI if installed, otherwise you will get a link to open it). This pushes code outside your machine. The mission stays open: keep editing and click again to push updates.`,
        `Nhánh ${mission.worktree?.branch} sẽ được đẩy lên remote origin của repo, rồi mở pull request vào ${mission.worktree?.baseBranch} (bằng GitHub CLI nếu máy có, không thì bạn nhận đường dẫn để tự mở). Việc này đưa mã ra ngoài máy bạn. Nhiệm vụ vẫn mở: sửa tiếp rồi bấm lại để đẩy thêm.`,
      ),
      t('Push and open pull request', 'Đẩy lên và mở pull request'),
      () =>
        act(`pr:${mission.id}`, async () => {
          const updated = await api('POST', `/api/missions/${mission.id}/pr`);
          prToast(updated.pr);
        }),
      'primary',
    );
  },
  'ask-merge-mission': (el) => {
    const mission = missionOf(el);
    if (mission.worktree?.line) {
      confirmThen(
        t('Accept into workstream?', 'Nhận vào luồng?'),
        t(
          `Results of «${mission.title}» will be merged into the workstream branch (${mission.worktree.baseBranch}), and the task branch cleaned up. Your branch and project folder stay untouched. Subsequent missions in this workstream will build on these changes.`,
          `Kết quả của «${mission.title}» được đưa vào nhánh của luồng (${mission.worktree.baseBranch}), rồi nhánh làm việc được dọn đi. Nhánh của bạn và thư mục dự án chưa đổi. Nhiệm vụ sau trong luồng sẽ làm tiếp trên kết quả này.`,
        ),
        t('Accept into workstream', 'Nhận vào luồng'),
        async () => {
          await api('POST', `/api/missions/${mission.id}/merge`);
          if (ui.dialog?.type === 'diff') ui.dialog = null;
          toast(t('Accepted into workstream branch.', 'Đã nhận vào nhánh của luồng.'), 'ok');
        },
        'primary',
      );
      return;
    }
    confirmThen(
      t(`Merge into ${mission.worktree?.baseBranch}?`, `Gộp vào ${mission.worktree?.baseBranch}?`),
      t(
        `All changes from «${mission.title}» will be merged into branch ${mission.worktree?.baseBranch} in your project folder, and the work branch cleaned up.`,
        `Mọi thay đổi của «${mission.title}» sẽ được gộp vào nhánh ${mission.worktree?.baseBranch} trong thư mục dự án của bạn, rồi nhánh làm việc được dọn đi.`,
      ),
      t('Merge', 'Gộp'),
      async () => {
        await api('POST', `/api/missions/${mission.id}/merge`);
        toast(t(`Merged into ${mission.worktree?.baseBranch}.`, `Đã gộp vào ${mission.worktree?.baseBranch}.`), 'ok');
      },
      'primary',
    );
  },
  'ask-discard-mission': (el) => {
    const mission = missionOf(el);
    confirmThen(
      t('Discard this mission?', 'Bỏ nhiệm vụ này?'),
      t(
        `All running turns of «${mission.title}» will stop${mission.worktree && !mission.worktree.removed ? ', and its work branch and changes will be deleted' : ''}. Uncommitted changes already applied to your project folder will be reverted; committed ones stay intact. This cannot be undone.`,
        `Mọi lượt đang chạy của «${mission.title}» sẽ dừng${mission.worktree && !mission.worktree.removed ? ', nhánh làm việc và mọi thay đổi trên đó bị xoá' : ''}. Thay đổi nó đã đưa vào thư mục dự án thì được gỡ ra nếu chưa commit, đã commit thì giữ nguyên. Không khôi phục được.`,
      ),
      t('Discard mission', 'Bỏ nhiệm vụ'),
      () => api('POST', `/api/missions/${mission.id}/discard`),
    );
  },
  'ask-delete-mission': (el) => {
    const mission = missionOf(el);
    confirmThen(
      t('Delete mission from board?', 'Xoá nhiệm vụ khỏi bảng?'),
      t(
        `«${mission.title}» and its run history will be deleted${mission.worktree && !mission.worktree.removed ? ', including its unmerged work branch' : ''}.`,
        `«${mission.title}» cùng lịch sử chạy của nó sẽ bị xoá${mission.worktree && !mission.worktree.removed ? ', kể cả nhánh làm việc chưa gộp' : ''}.`,
      ),
      t('Delete', 'Xoá'),
      async () => {
        await api('DELETE', `/api/missions/${mission.id}`);
        closeDrawer();
        go(`#/w/${mission.workspaceId}`);
      },
    );
  },
  'set-view': (el) => {
    ui.view = el.dataset.tab;
    if (['flow', 'board'].includes(ui.view)) setLook(ui.view === 'board' ? 'list' : 'flow');
  },
  'mission-leader': (el) => act('mission-opt', () => api('PATCH', `/api/missions/${el.dataset.mission}`, { leaderAssign: pairValue(el) || 'auto' })),
  'mission-review': (el) => act('mission-opt', () => api('PATCH', `/api/missions/${el.dataset.mission}`, { review: el.value })),
  'mission-approval': (el) => act('mission-opt', () => api('PATCH', `/api/missions/${el.dataset.mission}`, { approval: el.checked ? 'each' : 'auto' })),
  'review-mission': (el) => act(`mission:${el.dataset.mission}`, () => api('POST', `/api/missions/${el.dataset.mission}/review`)),
  'resolve-mission-merge': (el) =>
    act(`merge-resolve:${el.dataset.mission}`, async () => {
      await api('POST', `/api/missions/${el.dataset.mission}/resolve-merge`);
      toast(t('Assigned an agent to resolve the final merge conflict.', 'Đã giao cho agent gộp xung đột ở bước gộp cuối.'), 'ok');
    }),
  'verify-mission': (el) =>
    act(`verify:${el.dataset.mission}`, async () => {
      const mission = await api('POST', `/api/missions/${el.dataset.mission}/verify`);
      const { ok } = mission.checks || {};
      const late = !ok && overtime(mission) ? mission.checks.results.find((r) => r.timedOut) : null;
      toast(
        ok
          ? t('Project checks passed.', 'Lệnh kiểm tra của dự án chạy qua.')
          : late
            ? t(`Check timed out after ${minutesOf(late)}m and stopped — result unknown.`, `Lệnh kiểm tra chạy quá ${minutesOf(late)} phút nên đã dừng, chưa biết kết quả có ổn không.`)
            : t('Project checks failed. See the output on the mission.', 'Lệnh kiểm tra của dự án lỗi. Xem kết quả trên nhiệm vụ.'),
        ok ? 'ok' : late ? 'warn' : 'bad',
      );
    }),
  // A failed check is handed to the team as a request, with the command's own output.
  'fix-checks': (el) =>
    act(`followup:${el.dataset.mission}`, async () => {
      const bad = state.missions.get(el.dataset.mission)?.checks?.results?.find((r) => !r.ok);
      if (!bad) return;
      const text = t(
        `Project check \`${bad.command}\` failed${bad.timedOut ? ` (timed out after ${minutesOf(bad)}m)` : ` (exit code ${bad.code})`}. Please fix it so this check passes.\n\nCommand output:\n${String(bad.output || '').slice(-2500)}`,
        `Lệnh kiểm tra của dự án \`${bad.command}\` đang lỗi${bad.timedOut ? ` (chạy quá ${minutesOf(bad)} phút)` : ` (mã ${bad.code})`}. Hãy sửa cho lệnh này chạy qua.\n\nKết quả lệnh:\n${String(bad.output || '').slice(-2500)}`,
      );
      await api('POST', `/api/missions/${el.dataset.mission}/followup`, { text });
      ui.view = viewOfLook();
    }),
  'send-followup': (form) =>
    act(`followup:${form.dataset.mission}`, async () => {
      const text = form.elements.text.value.trim();
      if (!text) throw new Error(t('Please describe what you want to fix or add.', 'Hãy viết điều bạn muốn sửa hoặc thêm.'));
      const box = form.dataset.attach;
      await api('POST', `/api/missions/${form.dataset.mission}/followup`, { text, target: form.elements.target?.value || 'auto', attachments: attachedIds(box) });
      ui.attach.delete(box);
      ui.drafts.delete(box);
      form.elements.text.value = '';
      if (form.elements.target) form.elements.target.value = 'auto';
      ui.giveOpen = false;
      document.activeElement?.blur();
      ui.view = viewOfLook();
    }),

  // tasks
  'add-task': (el) => {
    ui.dialog = { type: 'add-task', missionId: el.dataset.mission };
  },
  'save-new-task': (form) =>
    act('save-task', async () => {
      const data = new FormData(form);
      const title = String(data.get('title') || '').trim();
      if (!title) throw new Error(t('Please enter a task title.', 'Hãy đặt tên việc.'));
      const task = await api('POST', `/api/missions/${form.dataset.mission}/tasks`, {
        title,
        brief: data.get('brief'),
        role: data.get('role'),
        tier: data.get('tier'),
        assign: pairValue(form) || 'auto',
        deps: data.getAll('dep'),
      });
      state.tasks.set(task.id, task);
      ui.dialog = null;
      openTask(task.id, 'brief');
    }),
  'open-task': (el) => openTask(el.dataset.task, el.dataset.tab, Boolean(el.dataset.say)),
  'open-plan': (el) => {
    if (!el.dataset.run) return;
    closeDrawer();
    ui.planRunId = el.dataset.run;
    watchRun(el.dataset.run);
  },
  'close-drawer': closeDrawer,
  'set-tab': (el) => {
    ui.tab = el.dataset.tab;
    ui.editing = false;
  },
  'pick-run': (el) => {
    ui.logRunId = el.value;
    watchRun(el.value);
  },
  'pick-plan': (el) => {
    ui.planRunId = el.value;
    watchRun(el.value);
  },
  'toggle-wide': () => {
    ui.wide = !ui.wide;
  },
  'edit-task': (el) => {
    if (el.dataset.task) openTask(el.dataset.task, 'brief');
    ui.editing = true;
  },
  'cancel-edit': () => {
    ui.editing = false;
  },
  'save-task': (form) =>
    act('save-task', async () => {
      const data = new FormData(form);
      await api('PATCH', `/api/tasks/${form.dataset.task}`, {
        title: data.get('title'),
        brief: data.get('brief'),
        role: data.get('role'),
        tier: data.get('tier'),
        acceptance: data.get('acceptance'),
        files: String(data.get('files') || '').split('\n').map((l) => l.trim()).filter(Boolean),
        deps: data.getAll('dep'),
      });
      ui.editing = false;
    }),
  'assign-task': (el) => act('assign', () => api('PATCH', `/api/tasks/${el.dataset.task}`, { assign: pairValue(el) || 'auto' })),
  'retry-task': (el) => act(`task:${el.dataset.task}`, () => api('POST', `/api/tasks/${el.dataset.task}/retry`, {})),
  'skip-task': (el) => act(`task:${el.dataset.task}`, () => api('POST', `/api/tasks/${el.dataset.task}/skip`)),
  'approve-task': (el) => act(`task:${el.dataset.task}`, () => api('POST', `/api/tasks/${el.dataset.task}/approve`)),
  'resolve-task': (el) => act(`task:${el.dataset.task}`, () => api('POST', `/api/tasks/${el.dataset.task}/resolve`)),
  'ask-remove-task': (el) => {
    const task = state.tasks.get(el.dataset.task);
    confirmThen(t('Delete this task?', 'Xoá việc này?'), t(`«${task.title}» will be removed from the plan.`, `«${task.title}» sẽ bị gỡ khỏi kế hoạch.`), t('Delete task', 'Xoá việc'), async () => {
      await api('DELETE', `/api/tasks/${task.id}`);
      closeDrawer();
    });
  },
  'reload-diff': (el) => loadDiff(el.dataset.key),
  // Whole files or only the changed parts. Every diff loaded so far is in the other form, so all are let go.
  'diff-full': (el) => {
    ui.diffFull = !ui.diffFull;
    ui.diff.clear();
    loadDiff(el.dataset.diff);
  },
  // A file in the list of a diff: scroll to its part of the patch.
  'diff-jump': (el) => {
    const target = [...(el.closest('.diff')?.querySelectorAll('pre.patch .l-file') || [])].find((span) => span.dataset.file === el.dataset.path);
    target?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    return false;
  },
  // Pick a line of a diff to comment on (a second click on it lets go of it).
  'diff-note': (el) => {
    // Dragging over lines to copy them is not a click on a line.
    if (String(window.getSelection?.() || '').length) return false;
    const key = el.dataset.ck;
    const list = ui.comments.get(key) || [];
    const { file, side } = el.dataset;
    const line = Number(el.dataset.line);
    const at = list.findIndex((c) => c.file === file && c.side === side && c.line === line);
    if (at >= 0) list.splice(at, 1);
    else list.push({ file, side, line, code: (el.lastChild?.textContent || '').slice(1) });
    ui.comments.set(key, list);
    if (at < 0) {
      // The cursor goes into the new row, and the box with the remarks comes into sight down to its button.
      // The box takes room from the lines: the one the remark is about stays in sight above it.
      const row = () => [...document.querySelectorAll('form.notes .note-row')].find((r) => r.dataset.key === `nr-${file}:${side}:${line}` && r.closest('form').dataset.ck === key);
      whenDrawn(row, (r) => {
        const form = r.closest('form');
        const room = form.parentElement;
        r.querySelector('input').focus();
        room.scrollTop += Math.max(0, form.getBoundingClientRect().bottom + 12 - room.getBoundingClientRect().bottom);
        const on = [...document.querySelectorAll('.patch .noted')].find((s) => s.dataset.ck === key && s.dataset.file === file && s.dataset.side === side && Number(s.dataset.line) === line);
        const box = on?.closest('.patch');
        if (!on) return;
        // By hand: bringing a line into view the usual way would also go to the far end of a long one.
        const [seen, frame, area] = [on, box, room].map((one) => one.getBoundingClientRect());
        const low = seen.bottom + 16 - Math.min(frame.top + box.clientHeight, area.bottom);
        const high = Math.max(frame.top, area.top) + 44 - seen.top;
        if (low > 0) box.scrollTop += low;
        else if (high > 0) box.scrollTop -= high;
      });
    }
  },
  'remove-note': (el) => {
    (ui.comments.get(el.dataset.ck) || []).splice(Number(el.dataset.index), 1);
  },
  'clear-notes': (el) => {
    ui.comments.delete(el.dataset.ck);
  },
  'send-notes': (form) => {
    const key = form.dataset.ck;
    return act(`notes:${key}`, async () => {
      const [kind, id] = key.split(':');
      const list = ui.comments.get(key) || [];
      const said = [...form.querySelectorAll('input[name="note"]')].map((input) => input.value.trim());
      const lines = list.map((c, index) => (said[index] ? `- ${c.file}, ${c.side === 'old' ? 'old line' : 'line'} ${c.line} (\`${c.code.trim().slice(0, 140)}\`): ${said[index]}` : null)).filter(Boolean);
      if (!lines.length) throw new Error(t('Please write a comment for at least one line.', 'Hãy viết nhận xét cho ít nhất một dòng.'));
      const text = `${t('My line-by-line review comments on the changes:', 'Nhận xét của tôi trên thay đổi, theo từng dòng:')}\n${lines.join('\n')}`;
      if (kind === 'task') {
        await api('POST', `/api/tasks/${id}/message`, { text });
        ui.tab = 'log';
        ui.logRunId = null;
      } else {
        await api('POST', `/api/missions/${id}/followup`, { text });
        ui.dialog = null;
        ui.view = viewOfLook();
      }
      ui.comments.delete(key);
      toast(t(`Sent ${lines.length} ${lines.length === 1 ? 'comment' : 'comments'} to the team.`, `Đã gửi ${lines.length} nhận xét cho đội.`), 'ok');
    });
  },

  // runs
  'stop-run': (el) => act(`stop:${el.dataset.run}`, () => api('POST', `/api/runs/${el.dataset.run}/stop`)),
  'open-run-terminal': (el) => act('open-terminal', () => api('POST', `/api/runs/${el.dataset.run}/open`)),
  permission: (el) =>
    act(`perm:${el.dataset.request}`, () =>
      api('POST', `/api/runs/${el.dataset.run}/permission`, { requestId: el.dataset.request, allow: el.dataset.allow === '1', remember: el.dataset.remember === '1' }),
    ),
  'message-key': (el, event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      el.form.requestSubmit();
    }
  },
  'send-message': (form) =>
    act(`msg:${form.dataset.task}`, async () => {
      const text = form.elements.text.value.trim();
      if (!text) return;
      const box = form.dataset.attach;
      await api('POST', `/api/tasks/${form.dataset.task}/message`, { text, attachments: attachedIds(box) });
      ui.attach.delete(box);
      ui.drafts.delete(box);
      form.elements.text.value = '';
      ui.tab = 'log';
      ui.logRunId = null;
    }),

  // settings
  copy: async (el) => {
    try {
      await navigator.clipboard.writeText(el.dataset.text);
      toast(t('Copied.', 'Đã chép.'), 'ok');
    } catch {
      toast(t('Browser blocked clipboard access. Select the text and press Ctrl + C.', 'Trình duyệt không cho chép. Bôi đen rồi bấm Ctrl + C.'), 'warn');
    }
  },
  'pick-mode': (el) => {
    const ready = () => (state.settings.routing.order || []).find((id) => provider(id)?.state === 'ready');
    return act('settings', () => patchSettings({ routing: { mode: el.value === 'only' ? ready() || 'claude' : el.value } }));
  },
  'set-shift': (el) =>
    act('settings', async () => {
      await patchSettings({ routing: { shiftFrom: Number(el.value) } });
      ui.shift = null;
    }),
  'preview-shift': (el) => {
    ui.shift = Number(el.value);
  },
  'set-models-of': (el) => {
    ui.modelsOf = el.dataset.value;
  },
  'set-routing': (el) => act('settings', () => patchSettings({ routing: { [el.name]: el.checked } })),
  'set-run': (el) => act('settings', () => patchSettings({ run: { [el.name]: el.type === 'checkbox' ? el.checked : Number(el.value) } })),
  'set-seat': (el) => {
    const seat = el.dataset.seat;
    const value = { [el.name]: el.value };
    return act('settings', () => patchSettings({ team: seat === 'leader' ? { leader: value } : { tiers: { [seat]: value } } }));
  },
  'add-model': (form) =>
    act('add-model', async () => {
      const provider = form.dataset.provider;
      const id = form.elements.id.value.trim();
      if (!id) throw new Error(t('Please enter a model ID.', 'Hãy nhập id của model.'));
      const list = state.settings.models[provider];
      if (list.some((m) => m.id === id)) throw new Error(t('This model is already in the list.', 'Model này đã có trong danh sách.'));
      await patchSettings({ models: { [provider]: [...list, { id, label: form.elements.label.value.trim() || id }] } });
      form.elements.id.value = '';
      form.elements.label.value = '';
      // A model is only worth listing when it runs: find out right away.
      checkModel(provider, id);
    }),
  'remove-model': (el) => {
    const { provider, model } = el.dataset;
    const seats = [state.settings.team.leader, ...Object.values(state.settings.team.tiers)];
    if (seats.some((seat) => seat[provider] === model)) {
      toast(t('This model is currently assigned to a tier. Change it in the table above first.', 'Model này đang được dùng cho một mức việc. Đổi ở bảng phía trên trước.'), 'warn');
      return undefined;
    }
    return act('settings', () => patchSettings({ models: { [provider]: state.settings.models[provider].filter((m) => m.id !== model) } }));
  },
  'set-vision': (el) => {
    const { provider, model } = el.dataset;
    const models = state.settings.models[provider].map((m) => (m.id === model ? { ...m, vision: el.checked } : m));
    return act('settings', () => patchSettings({ models: { [provider]: models } }));
  },
  'check-model': (el) => {
    checkModel(el.dataset.provider, el.dataset.model);
  },
  'check-all-models': () =>
    act('check-all-models', async () => {
      // One at a time: each check starts a CLI process.
      for (const provider of ['claude', 'google', 'chatgpt', 'deepseek']) {
        for (const model of state.settings.models[provider]) await checkModel(provider, model.id);
      }
    }),
  'set-engine': (el) =>
    act('settings', async () => {
      await patchSettings({ cli: { bin: el.value || null } });
      state.providers = await api('GET', '/api/providers');
      toast(t('Switched Claude Code binary. Consider re-checking models.', 'Đã đổi bản Claude Code. Nên kiểm tra lại các model.'), 'ok');
    }),
  'set-review': (el) => act('settings', () => patchSettings({ run: { review: el.value } })),
  'set-preset': (el) => act('settings', () => patchSettings({ preset: el.dataset.value })),
  'set-handover': (el) => act('settings', () => patchSettings({ run: { handover: el.value } })),
  'set-autocommit': (el) => act('settings', () => patchSettings({ run: { autoCommit: el.checked } })),
  'set-permission': (el) => act('settings', () => patchSettings({ run: { permission: el.value } })),
  'set-approval': (el) => act('settings', () => patchSettings({ run: { approval: el.checked ? 'each' : 'auto' } })),
  'set-toolset': (el) => act('settings', () => patchSettings({ run: { toolset: el.value } })),
  'set-notify': (el) => act('settings', () => patchSettings({ ui: { notify: el.checked } })),
  'ask-notify': async () => {
    if (typeof Notification !== 'undefined') await Notification.requestPermission();
  },
  'save-deepseek-key': (form) =>
    act('deepseek-key', async () => {
      const key = form.elements.key.value.trim();
      if (!key) throw new Error(t('Please paste your DeepSeek API key.', 'Hãy dán khoá API DeepSeek.'));
      state.providers = await api('POST', '/api/providers/deepseek/key', { key });
      form.elements.key.value = '';
      toast(state.providers.deepseek.ok ? t('Key saved — DeepSeek is ready.', 'Đã lưu khoá, DeepSeek sẵn sàng.') : t('Key saved, but DeepSeek rejected it.', 'Đã lưu khoá nhưng DeepSeek chưa nhận.'), state.providers.deepseek.ok ? 'ok' : 'bad');
    }),
  'clear-deepseek-key': () =>
    act('deepseek-key', async () => {
      state.providers = await api('POST', '/api/providers/deepseek/key', { key: '' });
    }),

  // Claude accounts. Each signs in through Claude Code, in a config folder of its own.
  'claude-refresh': () => readAgain('claude'),
  'claude-refresh-one': (el) =>
    act(`claude-refresh:${el.dataset.account}`, async () => {
      await api('POST', `/api/claude/accounts/${el.dataset.account}/refresh`);
      state.providers = await api('GET', '/api/providers');
    }),
  // A new account, or with `account` or `machine` one on the list whose sign-in is gone.
  'claude-add': (el) =>
    act('claude-add', async () => {
      const { machine, account } = el.dataset;
      await api('POST', '/api/claude/accounts', machine ? { machine: true } : account ? { account } : {});
      state.providers = await api('GET', '/api/providers');
      showSignIn();
    }),
  'claude-code': (form) =>
    act(`claude-code:${form.dataset.login}`, async () => {
      const code = form.elements.code.value.trim();
      if (!code) throw new Error(t('Please paste the Claude verification code.', 'Hãy dán mã xác thực Claude.'));
      const done = await api('POST', `/api/claude/logins/${form.dataset.login}/code`, { code });
      form.elements.code.value = '';
      state.providers = await api('GET', '/api/providers');
      const who = done.account ? accountFull(done.account) : t('Claude account', 'Tài khoản Claude');
      toast(
        done.warning ||
          (done.account?.active
            ? t(`${who} signed in.`, `${who} đã đăng nhập.`)
            : t(`${who} added. Click "Use this account" to run tasks on it.`, `${who} đã vào. Muốn chạy việc trên nó thì bấm "Dùng tài khoản này".`)),
        done.warning ? 'warn' : 'ok',
      );
    }),
  'claude-cancel': (el) =>
    act('claude-add', async () => {
      await api('DELETE', `/api/claude/logins/${el.dataset.login}`);
      state.providers = await api('GET', '/api/providers');
    }),
  'claude-use': (el) =>
    act(`claude-use:${el.dataset.account}`, async () => {
      const waiting = [...state.missions.values()].filter((m) => missionWait(m)?.on.provider === 'claude').length;
      await api('POST', `/api/claude/accounts/${el.dataset.account}/use`);
      state.providers = await api('GET', '/api/providers');
      closeMenus();
      const now = state.providers.claude.accounts.find((a) => a.active);
      const spent = now?.limitedUntil;
      const more = spent
        ? t(` This account is also rate-limited on Claude until ${fmtWhen(spent)}.`, ` Tài khoản này cũng hết hạn mức Claude tới ${fmtWhen(spent)}.`)
        : waiting
          ? t(` ${waiting} waiting ${waiting === 1 ? 'mission' : 'missions'} will resume.`, ` ${waiting} nhiệm vụ đang chờ sẽ chạy tiếp.`)
          : '';
      toast(t(`Claude tasks will now run on ${now ? accountFull(now) : 'this account'}.${more}`, `Việc Claude từ giờ chạy trên ${now ? accountFull(now) : 'tài khoản này'}.${more}`), spent ? 'warn' : 'ok');
    }),
  'claude-try': (el) =>
    act(`claude-try:${el.dataset.account}`, async () => {
      await api('POST', `/api/claude/accounts/${el.dataset.account}/try`);
      state.providers = await api('GET', '/api/providers');
      const trial = state.providers.claude.accounts.find((a) => a.id === el.dataset.account)?.trial;
      if (trial) toast(trial.ok ? t('This account can take work.', 'Tài khoản này nhận việc được.') : t(`Test run failed: ${trial.note}`, `Chạy thử không được: ${trial.note}`), trial.ok ? 'ok' : 'bad');
    }),
  'claude-remove': (el) => {
    const account = state.providers.claude?.accounts.find((a) => a.id === el.dataset.account);
    if (!account) return undefined;
    confirmThen(
      t('Remove Claude account?', 'Gỡ tài khoản Claude?'),
      t(
        `${accountFull(account)} will be signed out of Workboard and its dedicated config folder deleted. Your Claude account, plan, and sign-in in the Claude app are not affected.`,
        `${accountFull(account)} sẽ được đăng xuất khỏi Workboard và thư mục riêng của nó bị xoá. Tài khoản Claude, gói Claude và đăng nhập trong app Claude không bị ảnh hưởng.`,
      ),
      t('Remove', 'Gỡ'),
      () =>
        act('claude-remove', async () => {
          await api('DELETE', `/api/claude/accounts/${account.id}`);
          state.providers = await api('GET', '/api/providers');
        }),
    );
    return undefined;
  },
  // Work moves on by itself to an account that has room, or not.
  'set-auto-switch': (el) => act('settings', () => patchSettings({ providers: { [el.name]: { autoSwitch: el.checked } } })),
  'set-provider': (el) =>
    act('settings', async () => {
      await patchSettings({ providers: { [el.name]: { enabled: el.checked } } });
      // This server does not send the providers again when DeepSeek is switched.
      state.providers = await api('GET', '/api/providers');
    }),

  // ChatGPT accounts. Each runs Codex in a CODEX_HOME of its own.
  'chatgpt-refresh': () => readAgain('chatgpt'),
  'chatgpt-refresh-one': (el) =>
    act(`chatgpt-refresh:${el.dataset.account}`, async () => {
      await api('POST', `/api/chatgpt/accounts/${el.dataset.account}/refresh`);
      state.providers = await api('GET', '/api/providers');
    }),
  'chatgpt-add': (el) =>
    act('chatgpt-add', async () => {
      const { machine, account } = el.dataset;
      await api('POST', '/api/chatgpt/accounts', machine ? { machine: true } : account ? { account } : {});
      state.providers = await api('GET', '/api/providers');
      showSignIn();
    }),
  'chatgpt-finish': (el) =>
    act(`chatgpt-finish:${el.dataset.login}`, async () => {
      await api('POST', `/api/chatgpt/logins/${el.dataset.login}/finish`);
      state.providers = await api('GET', '/api/providers');
      toast(t('ChatGPT sign-in confirmed.', 'Đã xác nhận đăng nhập ChatGPT.'), 'ok');
    }),
  'chatgpt-cancel': (el) =>
    act('chatgpt-add', async () => {
      await api('DELETE', `/api/chatgpt/logins/${el.dataset.login}`);
      state.providers = await api('GET', '/api/providers');
    }),
  'chatgpt-use': (el) =>
    act(`chatgpt-use:${el.dataset.account}`, async () => {
      const waiting = [...state.missions.values()].filter((m) => missionWait(m)?.on.provider === 'chatgpt').length;
      await api('POST', `/api/chatgpt/accounts/${el.dataset.account}/use`);
      state.providers = await api('GET', '/api/providers');
      closeMenus();
      const now = state.providers.chatgpt.accounts.find((a) => a.active);
      const spent = now?.limitedUntil;
      const more = spent
        ? t(` This account is also rate-limited on ChatGPT until ${fmtWhen(spent)}.`, ` Tài khoản này cũng hết hạn mức ChatGPT tới ${fmtWhen(spent)}.`)
        : waiting
          ? t(` ${waiting} waiting ${waiting === 1 ? 'mission' : 'missions'} will resume.`, ` ${waiting} nhiệm vụ đang chờ sẽ chạy tiếp.`)
          : '';
      toast(t(`ChatGPT tasks will now run on ${now ? accountFull(now) : 'this account'}.${more}`, `Việc ChatGPT từ giờ chạy trên ${now ? accountFull(now) : 'tài khoản này'}.${more}`), spent ? 'warn' : 'ok');
    }),
  'chatgpt-try': (el) =>
    act(`chatgpt-try:${el.dataset.account}`, async () => {
      await api('POST', `/api/chatgpt/accounts/${el.dataset.account}/try`);
      state.providers = await api('GET', '/api/providers');
      const trial = state.providers.chatgpt.accounts.find((a) => a.id === el.dataset.account)?.trial;
      if (trial) toast(trial.ok ? t('This account can take work.', 'Tài khoản này nhận việc được.') : t(`Test run failed: ${trial.note}`, `Chạy thử không được: ${trial.note}`), trial.ok ? 'ok' : 'bad');
    }),
  'chatgpt-remove': (el) => {
    const account = state.providers.chatgpt?.accounts.find((a) => a.id === el.dataset.account);
    if (!account) return undefined;
    confirmThen(
      t('Remove ChatGPT account?', 'Gỡ tài khoản ChatGPT?'),
      t(
        `${accountFull(account)} will be signed out of Workboard and its dedicated CODEX_HOME folder deleted. Your ChatGPT account, plan, and sign-in in the Codex app are not affected.`,
        `${accountFull(account)} sẽ được đăng xuất khỏi Workboard và thư mục CODEX_HOME riêng của nó bị xoá. Tài khoản ChatGPT, gói và đăng nhập trong app Codex không bị ảnh hưởng.`,
      ),
      t('Remove', 'Gỡ'),
      () =>
        act('chatgpt-remove', async () => {
          await api('DELETE', `/api/chatgpt/accounts/${account.id}`);
          state.providers = await api('GET', '/api/providers');
        }),
    );
    return undefined;
  },
  'chatgpt-sync-models': () =>
    act('chatgpt-sync-models', async () => {
      const res = await api('POST', '/api/chatgpt/models/sync');
      state.settings = res.settings;
      const n = res.catalog.models.length;
      toast(t(`Codex has ${n} ${n === 1 ? 'model' : 'models'} for the active account. List updated.`, `Codex có ${n} model cho tài khoản đang dùng. Danh sách đã cập nhật.`), 'ok');
    }),

  // Google accounts. One is in use at a time, and only the user changes which.
  'google-refresh': () => readAgain('google'),
  'google-refresh-one': (el) =>
    act(`google-refresh:${el.dataset.account}`, async () => {
      await api('POST', `/api/google/accounts/${el.dataset.account}/refresh`);
      state.providers = await api('GET', '/api/providers');
    }),
  // A new account, or with `account` or `machine` one on the list whose sign-in is gone.
  'google-add': (el) =>
    act('google-add', async () => {
      const { machine, account } = el.dataset;
      await api('POST', '/api/google/accounts', machine ? { machine: true } : account ? { account } : {});
      state.providers = await api('GET', '/api/providers');
      showSignIn();
    }),
  'google-code': (form) =>
    act(`google-code:${form.dataset.login}`, async () => {
      const code = form.elements.code.value.trim();
      if (!code) throw new Error(t('Please paste the Google verification code.', 'Hãy dán mã xác thực Google.'));
      const done = await api('POST', `/api/google/logins/${form.dataset.login}/code`, { code });
      form.elements.code.value = '';
      state.providers = await api('GET', '/api/providers');
      const who = done.account ? accountFull(done.account) : t('Google account', 'Tài khoản Google');
      toast(
        done.warning ||
          (done.account?.active
            ? t(`${who} signed in.`, `${who} đã đăng nhập.`)
            : t(`${who} added. Click "Use this account" to run tasks on it.`, `${who} đã vào. Muốn chạy việc trên nó thì bấm "Dùng tài khoản này".`)),
        done.warning ? 'warn' : 'ok',
      );
    }),
  'google-cancel': (el) =>
    act('google-add', async () => {
      await api('DELETE', `/api/google/logins/${el.dataset.login}`);
      state.providers = await api('GET', '/api/providers');
    }),
  'google-use': (el) =>
    act(`google-use:${el.dataset.account}`, async () => {
      const waiting = [...state.missions.values()].filter((m) => missionWait(m)?.on.provider === 'google').length;
      await api('POST', `/api/google/accounts/${el.dataset.account}/use`);
      state.providers = await api('GET', '/api/providers');
      closeMenus();
      const now = state.providers.google.accounts.find((a) => a.active);
      const spent = now?.limited?.gemini;
      const more = spent
        ? t(` This account is also rate-limited on Gemini until ${fmtWhen(spent)}.`, ` Tài khoản này cũng hết hạn mức Gemini tới ${fmtWhen(spent)}.`)
        : waiting
          ? t(` ${waiting} waiting ${waiting === 1 ? 'mission' : 'missions'} will resume.`, ` ${waiting} nhiệm vụ đang chờ sẽ chạy tiếp.`)
          : '';
      toast(t(`Google tasks will now run on ${now ? accountFull(now) : 'this account'}.${more}`, `Việc Google từ giờ chạy trên ${now ? accountFull(now) : 'tài khoản này'}.${more}`), spent ? 'warn' : 'ok');
    }),
  'google-try': (el) =>
    act(`google-try:${el.dataset.account}`, async () => {
      await api('POST', `/api/google/accounts/${el.dataset.account}/try`);
      state.providers = await api('GET', '/api/providers');
      const trial = state.providers.google.accounts.find((a) => a.id === el.dataset.account)?.trial;
      if (trial) toast(trial.ok ? t('This account can take work.', 'Tài khoản này nhận việc được.') : t(`Test run failed: ${trial.note}`, `Chạy thử không được: ${trial.note}`), trial.ok ? 'ok' : 'bad');
    }),
  'google-remove': (el) => {
    const account = state.providers.google?.accounts.find((a) => a.id === el.dataset.account);
    if (!account) return undefined;
    confirmThen(
      t('Remove Google account?', 'Gỡ tài khoản Google?'),
      t(
        `${accountFull(account)} will be signed out of Workboard and its dedicated config folder deleted. Your Google account, AI Pro plan, and sign-in in the Antigravity app are not affected.`,
        `${accountFull(account)} sẽ được đăng xuất khỏi Workboard và thư mục riêng của nó bị xoá. Tài khoản Google, gói AI Pro và đăng nhập trong app Antigravity không bị ảnh hưởng.`,
      ),
      t('Remove', 'Gỡ'),
      () =>
        act('google-remove', async () => {
          await api('DELETE', `/api/google/accounts/${account.id}`);
          state.providers = await api('GET', '/api/providers');
        }),
    );
    return undefined;
  },
  'google-sync-models': () =>
    act('google-sync-models', async () => {
      const res = await api('POST', '/api/google/models/sync');
      state.settings = res.settings;
      const n = res.catalog.models.length;
      toast(t(`agy has ${n} ${n === 1 ? 'model' : 'models'} for the active account. List updated.`, `agy có ${n} model cho tài khoản đang dùng. Danh sách đã cập nhật.`), 'ok');
    }),
  'move-provider': (el) => {
    const order = [...(state.settings.routing.order || ['claude', 'google', 'chatgpt', 'deepseek'])];
    const from = order.indexOf(el.dataset.provider);
    const to = from + Number(el.dataset.dir);
    if (from < 0 || to < 0 || to >= order.length) return undefined;
    [order[from], order[to]] = [order[to], order[from]];
    return act('settings', () => patchSettings({ routing: { order } }));
  },
  'ask-quit': () => {
    const live = liveRuns().length;
    confirmThen(
      t('Quit Workboard?', 'Tắt Workboard?'),
      live
        ? t(
            `${live} ${live === 1 ? 'run is' : 'runs are'} still active: they will stop and their missions will pause so you can resume next time. Restart Workboard with npm start, or from the desktop shortcut if created.`,
            `Còn ${live} lượt đang chạy: chúng sẽ bị dừng và nhiệm vụ chuyển sang tạm dừng, lần mở sau bấm Tiếp tục để chạy lại. Mở lại Workboard bằng lệnh npm start, hoặc biểu tượng trên màn hình nếu đã tạo.`,
          )
        : t(
            'The Workboard server will stop and this page will disconnect. Restart it with npm start in the Workboard folder, or from the desktop shortcut if created.',
            'Máy chủ Workboard sẽ dừng và trang này mất kết nối. Mở lại bằng lệnh npm start ở thư mục Workboard, hoặc biểu tượng trên màn hình nếu đã tạo.',
          ),
      t('Quit', 'Tắt'),
      async () => {
        await api('POST', '/api/quit', { force: true });
        toast(t('Workboard stopped. To reopen: run npm start in the Workboard folder, or use the desktop shortcut.', 'Đã tắt Workboard. Mở lại: chạy npm start ở thư mục Workboard, hoặc bấm biểu tượng trên màn hình nếu đã tạo.'), 'info');
      },
    );
  },
  'claude-link': (el) =>
    act('claude-link', async () => {
      state.server.claudeLink = await api('POST', '/api/claude-link', { op: el.dataset.op });
      toast(
        el.dataset.op === 'remove'
          ? t('Removed Workboard tools from Claude Code.', 'Đã gỡ công cụ Workboard khỏi Claude Code.')
          : t('Installed. Reopen your Claude session to see Workboard tools.', 'Đã cài. Mở lại phiên Claude để thấy công cụ Workboard.'),
        'ok',
      );
    }),

  // The tools in Claude Code belong to another copy of Workboard on this machine.
  'ask-claude-link': () => {
    const other = state.server.claudeLink?.other;
    confirmThen(
      t('Switch Claude Code tools to this instance?', 'Chuyển công cụ của Claude Code sang bản này?'),
      t(
        `Claude sessions currently route work to the Workboard copy at ${other}. After switching, new Claude sessions will route to this board; the other copy keeps running and can be switched back in its Settings.`,
        `Hiện các phiên Claude giao việc cho bản Workboard ở ${other}. Chuyển rồi thì phiên Claude mở sau đó giao việc cho bảng này; bản kia vẫn chạy, và chuyển lại được ở Cài đặt của nó.`,
      ),
      t('Switch to this instance', 'Chuyển sang bản này'),
      async () => {
        state.server.claudeLink = await api('POST', '/api/claude-link', { op: 'install' });
        toast(t('Switched. Reopen your Claude session to use this instance’s tools.', 'Đã chuyển. Mở lại phiên Claude để dùng công cụ của bản này.'), 'ok');
      },
      'primary',
    );
  },

  'close-toast': (el) => closeToast(el.dataset.toast),

  // dialogs
  'close-dialog': () => {
    ui.dialog = null;
  },
  // Only a press that began beside the dialog closes it: not one that began on words being selected.
  'overlay-click': (el, event) => {
    if (event.target === el && pressed === el) ui.dialog = null;
  },
  'confirm-dialog': () => {
    const dialog = ui.dialog;
    if (!dialog?.exec) return undefined;
    return act('confirm', async () => {
      try {
        await dialog.exec();
      } finally {
        ui.dialog = null;
      }
    });
  },
};

// ---------------------------------------------------------------- event wiring

/** Where the last press of the pointer began. */
let pressed = null;
document.addEventListener('pointerdown', (event) => (pressed = event.target), true);

function dispatch(attribute, event) {
  const el = event.target.closest?.(`[data-${attribute}]`);
  if (!el || el.disabled) return;
  const handler = actions[el.dataset[attribute]];
  if (!handler) return;
  const result = handler(el, event);
  if (result !== false) invalidate();
}

root.addEventListener('click', (event) => {
  // A click outside closes the open menu, and so does choosing something in it.
  const inside = event.target.closest('.pop-wrap, [data-action="toggle-menu"]');
  const chosen = event.target.closest('.pop :is(.opt, a, .btn, .item)');
  if (ui.menu && (!inside || (chosen && !chosen.hasAttribute('data-stay')))) {
    closeMenus();
    invalidate();
  }
  dispatch('action', event);
});
root.addEventListener('change', (event) => dispatch('change', event));
root.addEventListener('input', (event) => dispatch('input', event));
root.addEventListener('keydown', (event) => dispatch('keydown', event));
root.addEventListener('submit', (event) => {
  const form = event.target.closest('form[data-submit]');
  if (!form) return;
  event.preventDefault();
  const handler = actions[form.dataset.submit];
  if (handler) {
    handler(form, event);
    invalidate();
  }
});

// A screenshot pasted into a message box, or files dropped on it, are attached to that message.
root.addEventListener('paste', (event) => {
  const form = event.target.closest?.('form[data-attach]');
  const files = [...(event.clipboardData?.files || [])];
  if (!form || !files.length) return;
  event.preventDefault();
  addFiles(form.dataset.attach, files);
});
root.addEventListener('dragover', (event) => {
  if (event.target.closest?.('form[data-attach]') && [...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault();
});
root.addEventListener('drop', (event) => {
  const form = event.target.closest?.('form[data-attach]');
  const files = [...(event.dataTransfer?.files || [])];
  if (!form || !files.length) return;
  event.preventDefault();
  addFiles(form.dataset.attach, files);
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  if (ui.dialog) ui.dialog = null;
  else if (ui.menu) closeMenus();
  else if (ui.giveOpen) {
    ui.giveOpen = false;
    document.activeElement?.blur();
  } else if (ui.sideOpen) ui.sideOpen = false;
  else if (ui.taskId || ui.planRunId) closeDrawer();
  else if (ui.full) ui.full = false;
  else return;
  invalidate();
});

// A box that is one line opens when it is written in and closes when the user turns to something else; the text stays.
document.addEventListener('focusin', (event) => {
  const box = event.target.closest('.give');
  if (box ? !event.target.matches('.give-text') || ui.giveOpen : !ui.giveOpen || ui.dialog) return;
  // While it is being written, the project does not change by itself.
  if (box?.dataset.attach === 'composer:home') ui.composer.workspaceId = chosenProject()?.id;
  ui.giveOpen = Boolean(box);
  invalidate();
});
document.addEventListener('pointerdown', (event) => {
  if (!ui.giveOpen || ui.dialog || event.target.closest('.give')) return;
  ui.giveOpen = false;
  invalidate();
});

// The picture on the home page shows what belongs together with whatever is pointed at.
document.addEventListener('pointerover', (event) => pointAt(event.pointerType === 'touch' ? null : event.target));
document.addEventListener('focusin', (event) => pointAt(event.target.matches(':focus-visible') ? event.target : null));

// ---------------------------------------------------------------- boot

function onRoute() {
  const next = parseHash();
  const threadOf = (route) => route.threadId || state.missions.get(route.missionId)?.threadId || null;
  const changedMission = next.missionId !== ui.route.missionId || next.workspaceId !== ui.route.workspaceId || next.threadId !== ui.route.threadId;
  const changedThread = threadOf(next) !== threadOf(ui.route);
  const before = ui.route;
  ui.route = next;
  if (next.tab) ui.settingsTab = next.tab;
  // Every page starts at its top, and a tab further along a narrow row of tabs comes into sight.
  if (changedMission || next.name !== before.name || next.tab !== before.tab) {
    document.getElementById('content')?.scrollTo(0, 0);
    if (next.name === 'settings') ui.show ||= { at: '.tabs > .on', block: 'nearest', inline: 'center' };
  }
  if (changedMission) {
    const task = ui.taskId ? state.tasks.get(ui.taskId) : null;
    const shown = currentMission();
    if (!task || !shown || task.missionId !== shown.id) closeDrawer();
    if (next.workspaceId !== before.workspaceId) ui.wsTab = ui.look;
    ui.view = viewOfLook();
  }
  if (changedThread) {
    ui.threadTab = ui.look;
    ui.lane = '';
  }
  ui.sideOpen = false;
  ui.giveOpen = false;
  closeMenus();
  invalidate();
}

window.addEventListener('hashchange', onRoute);
window.addEventListener('resize', invalidate);
onRender(render);
ui.route = parseHash();
if (ui.route.tab) ui.settingsTab = ui.route.tab;
ui.wsTab = ui.threadTab = ui.look;
ui.view = viewOfLook();
wire(root);
connect();
render();
// The clocks of what runs go on by themselves. The page is drawn again for the time alone only now and then, so that
// "5 phút trước" stays true; the home page, which draws the last hours, more often.
setInterval(() => {
  if (document.hidden) return;
  for (const el of document.querySelectorAll('time[data-since]')) {
    const text = fmtDuration(Date.now() - Date.parse(el.dataset.since));
    if (el.textContent !== text) el.textContent = text;
  }
  const rest = ui.route.name === 'home' && liveRuns().length ? 5000 : 20_000;
  if (performance.now() - drawing.at > rest) invalidate();
}, 1000);
