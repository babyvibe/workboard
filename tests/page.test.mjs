// Every page drawn as text, the way the browser would, on a real server's data: right after installing,
// with a project nothing was asked in yet, while the first plan is still being written, while the leader
// waits for a yes, and with work that is done. A page that throws would leave whoever gets there first
// with a screen that stands still.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { setup, startMcp } from './helpers.mjs';

// ---------------------------------------------------------------- as much of a browser as the pages ask for while they are drawn

const nothing = () => {};
const stub = {
  matchMedia: () => ({ matches: false, addEventListener: nothing }),
  ResizeObserver: class {
    observe() {}
    unobserve() {}
  },
  document: { hidden: false, documentElement: { dataset: {}, style: {} }, addEventListener: nothing, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
  location: { hash: '', port: '7788' },
  localStorage: { getItem: () => null, setItem: nothing },
  requestAnimationFrame: nothing,
  innerWidth: 1440,
  innerHeight: 900,
};
for (const [name, value] of Object.entries(stub)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
// The overview looks at the clock for as long as it lives, which is no reason to keep the tests going.
const { setInterval } = globalThis;
globalThis.setInterval = (...args) => setInterval(...args).unref();

const store = await import('../public/js/store.js');
const { page } = await import('../public/js/canvas.js');
const { esc, html } = await import('../public/js/dom.js');
const { standing } = await import('../public/js/place.js');
const { flow, litNodes } = await import('../public/js/flow.js');
const { dashboard } = await import('../public/js/views/dashboard.js');
const { dialogs } = await import('../public/js/views/dialogs.js');
const { drawer } = await import('../public/js/views/drawer.js');
const { settingsPage } = await import('../public/js/views/settings.js');
const { shell } = await import('../public/js/views/shell.js');
const { workspacePage } = await import('../public/js/views/workspace.js');
globalThis.setInterval = setInterval;
const { state, ui } = store;

const SCREENS = { home: dashboard, settings: settingsPage, workspace: workspacePage };
const WINDOWS = { wide: 1184, phone: 375 };

/** One screen as its HTML, at an address and with what else is chosen on it. */
function draw(hash, chosen = {}) {
  location.hash = hash;
  Object.assign(ui, { taskId: null, planRunId: null, dialog: null, menu: null, wsTab: 'flow', threadTab: 'flow', view: 'flow', settingsTab: 'connect' }, chosen, { route: store.parseHash() });
  const side = ui.route.name === 'workspace' ? drawer() : '';
  return String(shell(html`<div class="content" id="content">${SCREENS[ui.route.name]()}</div>${side}`, dialogs()));
}

/** What a reader would see of it, with the words that only show up on hovering. */
const words = (text) => `${text.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<(?:"[^"]*"|[^">])*>/g, ' ')} ${[...text.matchAll(/ (?:title|aria-label|placeholder)="([^"]*)"/g)].map((m) => m[1]).join(' ')}`;

/** A text to be looked for as it is. */
const plain = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const has = (text, what, where) => assert.ok(what.test(text), `${where}: no ${what} in «${words(text.slice(text.indexOf('id="content"'))).replace(/\s+/g, ' ').slice(0, 1200)}»`);

/** Draw everything there is to see of the board, wide and narrow. @returns how many screens that was */
function drawAll(snap) {
  store.take(snap);
  const screens = [['#/', {}], ['#/w/gone', {}]];
  for (const tab of ['connect', 'routing', 'team', 'safety', 'app']) screens.push([`#/settings/${tab}`, { settingsTab: tab }]);
  screens.push(['#/', { dialog: { type: 'add-workspace' } }]);
  for (const w of snap.workspaces) {
    for (const wsTab of ['flow', 'list', 'sessions', 'settings']) screens.push([`#/w/${w.id}`, { wsTab }]);
    screens.push([`#/w/${w.id}/m/gone`, {}], [`#/w/${w.id}/t/gone`, {}], [`#/w/${w.id}`, { dialog: { type: 'templates', text: '' } }]);
  }
  for (const t of snap.threads) for (const threadTab of ['flow', 'list', 'memory']) screens.push([store.threadHash(t), { threadTab }]);
  for (const m of snap.missions) {
    const at = store.missionHash(m);
    for (const view of ['flow', 'board', 'feed', 'report']) screens.push([at, { view }]);
    for (const menu of ['mission-details', 'mission-more', `node:${m.id}`]) screens.push([at, { menu }]);
    for (const type of ['diff', 'add-task', 'redo']) screens.push([at, { dialog: { type, missionId: m.id, scope: 'open' } }]);
  }
  for (const r of snap.runs.filter((run) => !run.taskId)) screens.push([store.missionHash({ id: r.missionId, workspaceId: r.workspaceId }), { planRunId: r.id }]);
  for (const t of snap.tasks) {
    const at = store.missionHash(state.missions.get(t.missionId));
    for (const tab of ['log', 'brief', 'diff', 'result']) screens.push([at, { taskId: t.id, tab }]);
    screens.push([at, { menu: `node:${t.id}` }], [at, { taskId: t.id, tab: 'brief', editing: true }]);
  }
  for (const [name, width] of Object.entries(WINDOWS)) {
    page.w = width;
    for (const [hash, chosen] of screens) {
      const where = `${name} ${hash} ${JSON.stringify(chosen)}`;
      let drawn;
      assert.doesNotThrow(() => (drawn = draw(hash, { editing: false, ...chosen })), where);
      assert.ok(!drawn.includes('<img src=x'), `${where}: what an agent wrote became part of the page`);
      const said = words(drawn);
      const bad = /undefined|\bNaN\b|\[object |\bnull\b|&lt;(div|span|button|svg)/.exec(said);
      assert.ok(!bad, `${where}: ${bad && said.slice(Math.max(0, bad.index - 80), bad.index + 40)}`);
    }
  }
  page.w = WINDOWS.wide;
  return screens.length * 2;
}

// ---------------------------------------------------------------- a board as it grows

let ctx;
before(async () => {
  ctx = await setup({ google: true, chatgpt: true });
});
after(() => ctx.cleanup());

const missionIn = (snap, id) => snap.missions.find((m) => m.id === id);

test('a board that was just installed', async () => {
  const snap = await ctx.snapshot();
  assert.equal(snap.workspaces.length + snap.missions.length + snap.tasks.length + snap.runs.length, 0);
  assert.ok(drawAll(snap) > 10);
});

let project;
test('a project nothing was asked in yet, and a line of work without a mission', async () => {
  project = await ctx.api('POST', '/api/workspaces', { path: ctx.makeRepo('trang-dau') });
  drawAll(await ctx.snapshot());
  has(draw(`#/w/${project.id}`), /data-action="use-example"/, 'an empty project');
  const thread = await ctx.api('POST', '/api/threads', { workspaceId: project.id, title: 'Luồng đầu' });
  drawAll(await ctx.snapshot());
  has(draw(`#/w/${project.id}/t/${thread.id}`), /Giao nhiệm vụ đầu tiên/, 'an empty line');
});

test('the first mission while its plan is still being written', async () => {
  const { id } = await ctx.api('POST', '/api/missions', { workspaceId: project.id, goal: 'Dựng khung trang [[planslow:60000]]', autoStart: true });
  const snap = await ctx.until((s) => missionIn(s, id)?.status === 'planning' && s.runs.length && s, 'the plan to be under way');
  assert.equal(snap.tasks.length, 0);
  drawAll(snap);
  await ctx.api('POST', `/api/missions/${id}/stop`);
  await ctx.until((s) => missionIn(s, id).status === 'draft', 'the plan to be stopped');
  drawAll(await ctx.snapshot());
  await ctx.api('DELETE', `/api/missions/${id}`);
});

test('while the folder of a mission is set up nobody is asked to start it', async () => {
  const { bus } = await import('../src/store.mjs');
  const seen = [];
  const watch = ({ kind, item }) => {
    const now = `${item?.status}${item?.starting ? ', starting' : ''}`;
    if (kind === 'missions' && now !== seen.at(-1)) seen.push(now);
  };
  bus.on('change', watch);
  const { id } = await ctx.api('POST', '/api/missions', { workspaceId: project.id, goal: 'Dựng khung trang', autoStart: true });
  const snap = await ctx.until((s) => missionIn(s, id)?.status === 'review' && s, 'the mission to be ready');
  bus.off('change', watch);
  assert.deepEqual(seen.slice(0, 4), ['planning', 'planned', 'planned, starting', 'running'], 'the board says so from the plan to the first task');

  // As the board looks in between.
  const mission = { ...missionIn(snap, id), worktree: null, startedAt: null, endedAt: null, verdict: null };
  const tasks = snap.tasks.map((t) => (t.missionId === id ? { ...t, status: 'todo', attempts: 0, runIds: [], lastRunId: null } : t));
  const board = (patch) => ({ ...snap, tasks, missions: snap.missions.map((m) => (m.id === id ? { ...mission, ...patch } : m)) });
  const at = store.missionHash(mission);
  for (const status of ['planned', 'paused']) {
    drawAll(board({ status, starting: Date.now() }));
    for (const hash of [at, `#/w/${project.id}`, '#/']) {
      const drawn = draw(hash);
      has(drawn, /Đang chuẩn bị thư mục làm việc/, `${status} ${hash}`);
      assert.doesNotMatch(drawn, /data-action="start-mission"/, `${status} ${hash}`);
    }
    assert.equal(store.attention().length, 0);
    // Cut off by a restart, it is up to the user again.
    drawAll(board({ status, starting: null }));
    has(draw(at), /data-action="start-mission"/, `${status}, not starting`);
  }
  drawAll(board({ status: 'planned', starting: null }));
  assert.deepEqual(store.attention().map((a) => a.kind), ['start']);
  has(draw('#/'), /Đội đang rảnh/, 'nothing goes on');

  // No agent is at work while the project's own checks run or a folder is cleared, but the team is not idle.
  for (const [patch, step] of [[{ status: 'verifying' }, /Đang chạy lệnh kiểm tra của dự án/], [{ status: 'review', redoing: Date.now() }, /Đang dọn thư mục để làm lại/], [{ status: 'planned', starting: Date.now() }, /Đang chuẩn bị thư mục làm việc/]]) {
    drawAll(board(patch));
    has(draw('#/'), step, 'the overview');
    assert.doesNotMatch(draw('#/'), /đang rảnh/i);
  }
  await ctx.api('POST', `/api/missions/${id}/discard`);
});

test('a machine without git says what to install wherever work is given', async () => {
  const snap = await ctx.snapshot();
  assert.equal(snap.providers.gitLack, null);
  for (const [platform, way] of [['win32', /winget install --id Git\.Git -e/], ['darwin', /xcode-select --install/], ['linux', /href="https:\/\/git-scm\.com\/downloads"/]]) {
    drawAll({ ...snap, server: { ...snap.server, platform }, providers: { ...snap.providers, gitLack: 'Máy này chưa có Git' } });
    for (const hash of ['#/', `#/w/${project.id}`]) {
      const drawn = draw(hash);
      has(drawn, way, `${platform} ${hash}`);
      has(drawn, /<button[^>]*data-action="check-providers"/, `${platform} ${hash}`);
      assert.equal(drawn.split('Máy này chưa có Git').length, 2, `${platform} ${hash}: said once`);
    }
  }
  store.take(snap);
  assert.doesNotMatch(draw('#/'), /chưa có Git/);
});

test('the settings say when the Node of this machine ends by itself now and then', async () => {
  const snap = await ctx.snapshot();
  store.take({ ...snap, server: { ...snap.server, nodeFault: 'Node.js 24.15.0 trên Windows có lỗi' } });
  has(draw('#/settings/app', { settingsTab: 'app' }), /data-key="node"[\s\S]*Node\.js 24\.15\.0 trên Windows có lỗi[\s\S]*href="https:\/\/nodejs\.org/, 'settings');
  store.take({ ...snap, server: { ...snap.server, nodeFault: null } });
  assert.doesNotMatch(draw('#/settings/app', { settingsTab: 'app' }), /data-key="node"/);
  store.take(snap);
});

test('a menu opens where all of it can be seen', () => {
  const area = { left: 0, top: 56, right: 390, bottom: 740 };
  const button = (top) => ({ top, bottom: top + 32 });
  const under = (box, height, left = 60) => ({ left, top: box.bottom + 8, width: 304, height });
  const above = (box, height, left = 60) => ({ left, top: box.top - 8 - height, width: 304, height });
  const usual = { turn: '', x: 0, y: 0, max: 0, hidden: false };

  assert.deepEqual(standing(button(100), under(button(100), 300), area), usual, 'room below');
  assert.equal(standing(button(600), under(button(600), 300), area).turn, 'up', 'no room below, but above');
  assert.equal(standing(button(100), above(button(100), 300), area).turn, 'down', 'one that opens upwards, with no room there');
  assert.deepEqual(standing(button(400), under(button(400), 500), area), { ...usual, hidden: true }, 'no room on either side: the page has to move');
  assert.deepEqual(standing(button(600), under(button(600), 300), area, { own: false }), { ...usual, hidden: true }, 'from a wider box it does not turn over');

  // The page has moved as far as it goes: the side with more room, and no higher than that.
  const low = standing(button(300), under(button(300), 500), area, { last: true });
  assert.deepEqual([low.turn, low.hidden, low.max], ['', false, 740 - 4 - 340], 'more room below');
  const high = standing(button(450), under(button(450), 500), area, { last: true });
  assert.deepEqual([high.turn, high.max], ['up', 450 - 8 - 4 - 56], 'more room above');
  assert.equal(standing(button(450), under(button(450), 500), area, { last: true, own: false }).turn, '', 'from a wider box it stays on its side');
  assert.deepEqual(standing(button(300), under(button(300), 300), area, { last: true }), usual, 'the page has made room for it');
  assert.deepEqual(standing(button(300), under(button(300), 400), area, { last: true }), usual, 'right up to the edge, where the page ends');

  const inside = (at, pop) => pop.left + at.x >= area.left && pop.left + at.x + pop.width <= area.right;
  for (const left of [-60, -20, 0, 60, 86, 120, 300]) assert.ok(inside(standing(button(100), under(button(100), 300, left), area), under(button(100), 300, left)), `from ${left}`);
  const wide = { left: -60, top: 108, width: 358, height: 300 };
  assert.equal(standing(button(68), wide, area).x, 76, 'one nearly as wide as the window stands in its middle');

  // On the canvas: at any height, never higher than the canvas.
  for (const [top, height] of [[60, 300], [380, 300], [700, 300], [700, 900]]) {
    const pop = under(button(top), height);
    const at = standing(button(top), pop, area, { free: true });
    const tall = at.max || height;
    assert.ok(pop.top + at.y >= area.top && pop.top + at.y + tall <= area.bottom, `canvas, ${top}, ${height}: ${JSON.stringify(at)}`);
    const up = above(button(top), height);
    const over = standing(button(top), up, area, { free: true });
    const real = over.max || height;
    assert.ok(button(top).top - 8 - real + over.y >= area.top && button(top).top - 8 + over.y <= area.bottom, `canvas upwards, ${top}, ${height}: ${JSON.stringify(over)}`);
  }
  // Too high to stand under its node, it stands beside it and does not lie on it; with no room there it stays.
  const canvas = { left: 0, top: 56, right: 1376, bottom: 900 };
  const long = (right) => ({ left: right - 304, top: 540, width: 304, height: 574 });
  const spot = (left, right) => { const pop = long(right); const { x, y } = standing({ top: 532, bottom: 532 }, pop, canvas, { free: true, side: { left, right } }); return [pop.left + x, pop.top + y]; };
  assert.deepEqual(spot(588, 854), [862, 310], 'to the right of it');
  assert.deepEqual(spot(1000, 1300), [1000 - 8 - 304, 310], 'to the left of it');
  assert.deepEqual(spot(100, 1300), [996, 310], 'no room beside a wide one');
  assert.equal(standing({ top: 100, bottom: 100 }, { ...long(854), top: 108 }, canvas, { free: true, side: { left: 588, right: 854 } }).x, 0, 'under it as long as it fits there');
});

test('a menu that left its usual place is drawn there, and only that one', async () => {
  const snap = await ctx.snapshot();
  store.take(snap);
  const at = (menuAt, menu = 'mode') => draw('#/', { menu, menuAt }).match(new RegExp(`<div class="([^"]*)" data-key="pop-${menu}"[^>]*>`));
  assert.doesNotMatch(at(null)[0], /style=|turned/);
  const [drawn, classes] = at({ name: 'mode', turn: 'up', x: 28, y: 0, max: 0 });
  assert.match(classes, /\bturned-up\b/);
  assert.match(drawn, / style="translate:28px 0px"/);
  assert.match(at({ name: 'mode', turn: '', x: 0, y: -12, max: 240 })[0], / style="translate:0px -12px;max-height:240px"/);
  draw('#/', { menuAt: null });
});

test('work given before anybody is connected says so, leads to where one connects, and goes on by itself', async () => {
  const take = (enabled, ...names) => ctx.api('PATCH', '/api/settings', { providers: Object.fromEntries(names.map((name) => [name, { enabled }])) });
  await take(false, 'claude', 'google', 'chatgpt', 'deepseek');
  const give = (goal, mode) => ctx.api('POST', '/api/missions', { workspaceId: project.id, goal, mode, autoStart: true });
  const one = await give('Sửa lỗi cộng', 'single');
  const team = await give('Viết lại phần đọc tệp', 'plan');
  const heldTask = (s) => s.tasks.find((t) => t.missionId === one.id);
  const snap = await ctx.until((s) => heldTask(s)?.waitOn && missionIn(s, team.id).planWait && s, 'both to wait');
  assert.deepEqual([heldTask(snap).wait, heldTask(snap).waitOn.provider], ['Chờ: Chưa kết nối nhà cung cấp nào', null]);
  assert.equal(missionIn(snap, team.id).planWait.provider, null);
  assert.equal(missionIn(snap, team.id).note, 'Chờ để lập kế hoạch: Chưa kết nối nhà cung cấp nào. Nối ít nhất một bên thì trưởng nhóm tự lập.');

  drawAll(snap);
  assert.deepEqual(store.attention().map((a) => [a.kind, a.on.provider]), [['limit', null], ['limit', null]]);
  const waits = /[Cc]hờ (?:Claude|Google|ChatGPT|DeepSeek)/;
  const connect = /<a class="btn[^"]*" href="#\/settings\/connect"/;
  for (const [name, width] of Object.entries(WINDOWS)) {
    page.w = width;
    for (const m of [one, team]) {
      const drawn = draw(store.missionHash(missionIn(snap, m.id)));
      has(drawn, connect, `${name}: ${m.goal}`);
      has(drawn, /Nối ít nhất một bên thì việc tự chạy/, `${name}: ${m.goal}`);
    }
    has(draw('#/').slice(draw('#/').indexOf('data-key="asks"')), connect, `${name}: on the overview`);
    for (const hash of ['#/', `#/w/${project.id}`, store.missionHash(missionIn(snap, one.id)), store.missionHash(missionIn(snap, team.id))]) assert.doesNotMatch(words(draw(hash)), waits, `${name} ${hash}`);
  }
  page.w = WINDOWS.wide;

  const mcp = startMcp(ctx.app.port);
  try {
    const view = await mcp.tool('wait', { mission_id: team.id, timeout_sec: 5 });
    assert.match(view.next, /^Nothing runs now: the plan waits, because no provider is connected to the board\..*\/#\/settings\/connect\. It goes on by itself then\./);
  } finally {
    mcp.child.kill();
  }

  await take(true, 'claude');
  const done = await ctx.until((s) => [one, team].every((m) => missionIn(s, m.id).status === 'review') && s, 'both to go on without being asked');
  drawAll(done);
  await take(true, 'google', 'chatgpt', 'deepseek');
  for (const m of [one, team]) await ctx.api('POST', `/api/missions/${m.id}/discard`);
});

/** With everything in it that would mean something else to a page that takes it for its own. */
const COMMAND = 'npm test "<img src=x onerror=alert(1)>" 2>&1 | grep "a&copy=1"';

test('the leader waits for a yes: it can be given wherever the mission is shown', async () => {
  const { id } = await ctx.api('POST', '/api/missions', { workspaceId: project.id, goal: `Dựng khung trang [[finalask:${COMMAND}]]`, autoStart: true, review: 'mission' });
  const snap = await ctx.until((s) => s.runs.some((r) => r.missionId === id && r.kind === 'final' && r.pendingPermission) && s, 'the leader to ask');
  drawAll(snap);
  const run = snap.runs.find((r) => r.missionId === id && r.pendingPermission);
  const mission = missionIn(snap, id);
  const at = store.missionHash(mission);
  /** A button with all of these on it, in any order. */
  const press = (...marks) => new RegExp(`<button${marks.map((mark) => `(?=[^<]* ${mark})`).join('')}`);
  const yes = press('data-action="permission"', `data-run="${run.id}"`, 'data-allow="1"');
  const no = press('data-action="permission"', `data-run="${run.id}"`, 'data-allow="0"');
  const part = (drawn, klass) => drawn.slice(drawn.indexOf(`class="${klass}"`));
  const see = press('data-action="open-plan"', `data-run="${run.id}"`, `title="[^"]*${plain(esc(COMMAND))}"`);
  for (const [name, width] of Object.entries(WINDOWS)) {
    page.w = width;
    const flow = draw(at);
    has(part(flow, 'gate-acts'), yes, `${name}: on its node`);
    has(part(flow, 'gate-acts'), no, `${name}: on its node`);
    has(flow, new RegExp(`Trưởng nhóm xin chạy: ${plain(esc(COMMAND))}`), `${name}: in words`);
    has(draw(at, { view: 'board' }), yes, `${name}: in the head of the page`);
    has(draw(at, { planRunId: run.id }), new RegExp(`Trưởng nhóm xin phép chạy lệnh[\\s\\S]*${plain(esc(COMMAND))}[\\s\\S]*data-remember="1"`), `${name}: in the panel`);
    for (const hash of [`#/w/${project.id}`, `#/w/${project.id}/t/${mission.threadId}`]) {
      // The command cannot be read there, so the button leads to it.
      has(draw(hash), see, `${name}: ${hash} as a workflow`);
      has(draw(hash, { wsTab: 'list', threadTab: 'list' }), yes, `${name}: ${hash} as a list`);
    }
    has(draw('#/'), yes, `${name}: on the overview`);
  }
  page.w = WINDOWS.wide;

  await ctx.api('POST', `/api/runs/${run.id}/permission`, { requestId: run.pendingPermission.requestId, allow: true });
  const done = await ctx.until((s) => missionIn(s, id).status === 'review' && s, 'the mission to be ready');
  assert.equal(missionIn(done, id).verdict.verdict, 'pass');
  drawAll(done);
  assert.doesNotMatch(draw(at), /data-action="permission"/);
});

test('what became of a finished mission waits for nobody, and a task whose run the board no longer keeps is simply done', () => {
  const at = new Date().toISOString();
  const project = { id: 'ws_old', name: 'Việc cũ', path: 'C:/cu', settings: {}, createdAt: at };
  const line = { id: 'th_old', workspaceId: project.id, title: 'Luồng cũ', createdAt: at };
  const mission = { id: 'm_old', workspaceId: project.id, threadId: line.id, title: 'Nhiệm vụ cũ', goal: 'Làm', status: 'done', createdAt: at, updatedAt: at };
  const task = { missionId: mission.id, workspaceId: project.id, brief: '', deps: [], files: [], runIds: ['run_gone'], lastRunId: 'run_gone', createdAt: at, updatedAt: at };
  state.workspaces.set(project.id, project);
  state.threads.set(line.id, line);
  state.missions.set(mission.id, mission);
  state.tasks.set('t_done', { ...task, id: 't_done', title: 'Phần xong', status: 'done', order: 0 });
  state.tasks.set('t_stuck', { ...task, id: 't_stuck', title: 'Phần bị chặn', status: 'blocked', needs: { type: 'blocked', text: 'Vướng' }, order: 1 });
  // On the project and on its line.
  const signs = () => [...draw(`#/w/${project.id}`).matchAll(/class="lv-sign tone-warn" title="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(signs(), []);
  has(draw(`#/w/${project.id}/m/${mission.id}`, { view: 'board' }), /Đã xong/, 'a task without its run');
  assert.doesNotMatch(draw(`#/w/${project.id}/m/${mission.id}`, { view: 'board' }), /0 token/);
  // The same while the mission is still open: there it is the user's turn.
  state.missions.set(mission.id, { ...mission, status: 'attention' });
  assert.deepEqual(signs(), ['1 việc cần bạn', '1 việc cần bạn']);
  for (const [kind, ids] of Object.entries({ workspaces: [project.id], threads: [line.id], missions: [mission.id], tasks: ['t_done', 't_stuck'] })) for (const id of ids) state[kind].delete(id);
});

test('the picture on the overview fades what does not belong to the pointer, only when there is something that does', () => {
  const s = { rows: [{ id: 'shop', members: ['shop'] }, { id: 'new', members: ['new'] }], links: [{ p: 'shop', v: 'claude', n: 3 }, { p: 'shop', v: 'google', n: 1 }] };
  const lit = (focus) => {
    flow.focus = focus;
    const nodes = litNodes(s);
    return nodes && [[...nodes.p], [...nodes.v]];
  };
  assert.deepEqual(lit({ p: 'shop' }), [['shop'], ['claude', 'google']]);
  assert.deepEqual(lit({ v: 'google' }), [['shop'], ['google']]);
  // Nothing went there yet, as everywhere on a board that was just installed: the card pointed at would fade with the rest.
  for (const focus of [{ v: 'deepseek' }, { p: 'new' }, null]) assert.equal(lit(focus), null);
  flow.focus = null;
});
