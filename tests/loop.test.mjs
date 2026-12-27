// Working with the team the way a day of coding goes: files attached to a request,
// dependency folders nobody may reinstall, a line of work whose requests build on
// each other, pull requests, and the chat session that hands work over, tests it and
// sends what failed back.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { plan, setup, startMcp } from './helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

let ctx;

const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', encoding: 'utf8' }).trim();
const taskOf = (snap, missionId, key) => snap.tasks.find((t) => t.missionId === missionId && t.key === key);
const missionOf = (snap, id) => snap.missions.find((m) => m.id === id);
const settled = (id, status = ['review', 'done']) => (snap) => {
  const mission = missionOf(snap, id);
  return mission && status.includes(mission.status) ? mission : null;
};

async function upload(name, buffer) {
  const res = await fetch(`${ctx.app.url}/api/attachments?name=${encodeURIComponent(name)}`, { method: 'POST', body: buffer });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

before(async () => {
  // No GitHub CLI in the tests: a pull request falls back to the page where one can be opened.
  process.env.WORKBOARD_GH_BIN = path.join(HERE, 'no-such-gh');
  ctx = await setup();
});
after(async () => {
  await ctx.cleanup();
});

// ---------------------------------------------------------------------- attached files

test('a file attached to a request reaches the agent, and goes when the mission goes', async () => {
  const repo = ctx.makeRepo('attach');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  const shot = await upload('màn hình lỗi.png', PNG);
  const log = await upload('../../etc/app.log', Buffer.from('TypeError: x is undefined\n'));
  assert.equal(shot.image, true);
  assert.equal(log.image, false);
  assert.equal(log.name, 'app.log', 'the name is cut down to a plain file name');

  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: 'Sửa lỗi trong ảnh', attachments: [shot.id, log.id] });
  assert.equal(mission.attachments.length, 2);
  assert.match(mission.goal, /# Attached by the user/);
  const folder = path.dirname(mission.attachments[0].path);
  assert.ok(folder.endsWith(mission.id), 'attachments live in a folder of the mission');
  assert.ok(fs.existsSync(mission.attachments[0].path));

  const done = await ctx.until(settled(mission.id), 'mission to finish');
  const snap = await ctx.snapshot();
  const task = taskOf(snap, done.id, 'viec');
  assert.match(task.result, /Tệp đính kèm mở được: 2\/2/, 'the run was given the folder and the paths');

  // The board can show the image; anything else is only ever offered as a download.
  const image = await fetch(`${ctx.app.url}/api/attachments/${shot.id}`);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.match(image.headers.get('content-disposition'), /^inline/);
  const file = await fetch(`${ctx.app.url}/api/attachments/${log.id}`);
  assert.equal(file.headers.get('content-type'), 'application/octet-stream');
  assert.match(file.headers.get('content-disposition'), /^attachment/);
  assert.equal((await fetch(`${ctx.app.url}/api/attachments/at_nothere1`)).status, 404);

  // A message after the work is done can carry a file too.
  const more = await upload('thêm.txt', Buffer.from('nền xanh\n'));
  await ctx.api('POST', `/api/missions/${mission.id}/followup`, { text: 'Đổi màu theo tệp', attachments: [more.id] });
  const again = await ctx.until(settled(mission.id), 'the change to finish');
  assert.equal(again.attachments.length, 3);
  assert.equal(again.requests.at(-1).files[0].name, 'thêm.txt');
  assert.match(taskOf(await ctx.snapshot(), mission.id, 'viec').result, /Tệp đính kèm mở được: 1\/1/);

  await ctx.api('POST', `/api/missions/${mission.id}/discard`);
  await ctx.api('DELETE', `/api/missions/${mission.id}`);
  assert.equal(fs.existsSync(folder), false, 'the files are removed with the mission');
});

test('a request with a picture is not given to a model that cannot see', async () => {
  const repo = ctx.makeRepo('vision');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { routingMode: 'deepseek' } });

  // Heavy work on DeepSeek is V4 Pro, which cannot look at images.
  const blind = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', tier: 'heavy', goal: 'Việc khó, không có ảnh' });
  await ctx.until(settled(blind.id), 'the plain mission');
  assert.equal(taskOf(await ctx.snapshot(), blind.id, 'viec').route.model, 'deepseek-v4-pro');

  const shot = await upload('giao-dien.png', PNG);
  const seeing = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', tier: 'heavy', goal: 'Việc khó, làm theo ảnh', attachments: [shot.id] });
  await ctx.until(settled(seeing.id), 'the mission with a picture');
  const route = taskOf(await ctx.snapshot(), seeing.id, 'viec').route;
  assert.equal(route.model, 'deepseek-flash');
  assert.ok(route.reasons.some((r) => /không xem được ảnh/.test(r)), 'the board says why the model changed');

  // A model the user pinned is the user's call.
  const pinned = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', assign: 'deepseek:deepseek-v4-pro', goal: 'Ghim model', attachments: [(await upload('a.png', PNG)).id] });
  await ctx.until(settled(pinned.id), 'the pinned mission');
  assert.equal(taskOf(await ctx.snapshot(), pinned.id, 'viec').route.model, 'deepseek-v4-pro');
});

// ---------------------------------------------------------------------- shared dependency folders

test('agents cannot install, remove or edit packages in a dependency folder shared with the checkout', async () => {
  const repo = ctx.makeRepo('deps');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
  fs.mkdirSync(path.join(repo, 'node_modules', 'left-pad'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'ignore');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  // Commands are allowed without asking here, so only the guard stands between the agent and the folder.
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { permission: 'allow' } });

  const brief = [
    '[[bash:npm install lodash]]',
    '[[bash:cd web && pnpm add zod]]',
    '[[bash:rm -rf node_modules]]',
    '[[bash:grep -r "npm install" docs]]',
    '[[write:node_modules/left-pad/index.js|hacked]]',
    '[[write:src/a.js|ok]]',
  ].join(' ');
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: `Thử cài gói ${brief}` });
  await ctx.until(settled(mission.id), 'the guarded mission');
  let snap = await ctx.snapshot();
  const result = taskOf(snap, mission.id, 'viec').result;
  assert.match(result, /Luật cấm chặn npm install lodash/, 'the CLI itself refuses the plain command');
  assert.match(result, /Không được chạy cd web && pnpm add zod: .*dùng chung/, 'a command inside a longer line is refused by the dispatcher');
  assert.match(result, /Không được chạy rm -rf node_modules: .*dùng chung/);
  assert.match(result, /Đã chạy grep -r "npm install" docs/, 'only mentioning the words is fine');
  assert.match(result, /Không được ghi node_modules\/left-pad\/index\.js/);
  assert.equal(fs.readFileSync(path.join(repo, 'node_modules', 'left-pad', 'index.js'), 'utf8'), 'module.exports = 1;\n', "the user's package is untouched");
  assert.deepEqual(taskOf(snap, mission.id, 'viec').changedFiles, ['src/a.js']);

  // The user may lift the guard for a workspace.
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { depsLocked: false } });
  const open = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: 'Cài gói [[bash:npm install lodash]]' });
  await ctx.until(settled(open.id), 'the unguarded mission');
  snap = await ctx.snapshot();
  assert.match(taskOf(snap, open.id, 'viec').result, /Đã chạy npm install lodash/);
});

// ---------------------------------------------------------------------- a line with its own branch

test('requests of a line with its own branch build on each other, and reach the user only when the line is merged', async () => {
  const repo = ctx.makeRepo('line');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  const thread = await ctx.api('POST', '/api/threads', { workspaceId: workspace.id, title: 'Giỏ hàng', stack: true });
  const start = git(repo, 'rev-parse', 'HEAD');

  const first = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, threadId: thread.id, mode: 'single', goal: 'Bước một [[write:cart.js|one]]' });
  const one = await ctx.until(settled(first.id, ['review']), 'the first request');
  assert.equal(one.worktree.line, true);
  const line = one.worktree.baseBranch;
  assert.match(line, /^wbl\//);

  await ctx.api('POST', `/api/missions/${first.id}/merge`);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), start, "the user's branch did not move");
  assert.equal(fs.existsSync(path.join(repo, 'cart.js')), false, "and the user's files did not change");
  assert.equal(git(repo, 'show', `${line}:cart.js`), 'one', 'the line holds the first request');

  // The second request starts from the line, so it sees the first one's file.
  const second = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, threadId: thread.id, mode: 'single', goal: 'Bước hai [[write:total.js|two]]' });
  const two = await ctx.until(settled(second.id, ['review']), 'the second request');
  assert.ok(fs.existsSync(path.join(two.worktree.path, 'cart.js')), 'the work of the first request is under the second');
  await ctx.api('POST', `/api/missions/${second.id}/merge`);

  const diff = await ctx.api('GET', `/api/threads/${thread.id}/diff`);
  assert.deepEqual(diff.files.map((f) => f.path).sort(), ['cart.js', 'total.js']);
  assert.equal(diff.base, 'main');

  // What one request brought is still shown on its own.
  const own = await ctx.api('GET', `/api/missions/${second.id}/diff`);
  assert.deepEqual(own.files.map((f) => f.path), ['total.js']);

  // The user keeps working meanwhile; merging the line brings both together.
  fs.writeFileSync(path.join(repo, 'README.md'), 'mine\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'mine');
  const merged = await ctx.api('POST', `/api/threads/${thread.id}/merge`);
  assert.ok(merged.mergedAt);
  for (const file of ['cart.js', 'total.js', 'README.md']) assert.ok(fs.existsSync(path.join(repo, file)), `${file} is in the checkout`);
  await assert.rejects(ctx.api('POST', `/api/threads/${thread.id}/merge`), /đã nằm trong/);

  // The line goes on from where the user's branch is now.
  const third = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, threadId: thread.id, mode: 'single', goal: 'Bước ba [[write:ship.js|three]]' });
  const three = await ctx.until(settled(third.id, ['review']), 'the third request');
  assert.ok(fs.existsSync(path.join(three.worktree.path, 'README.md')), "the user's own commit is under the next request");
  assert.equal(three.worktree.baseSha, git(repo, 'rev-parse', 'HEAD'));

  // Removing the line keeps its branch while something on it is not in the user's branch yet.
  await ctx.api('POST', `/api/missions/${third.id}/merge`);
  const gone = await ctx.api('DELETE', `/api/threads/${thread.id}`);
  assert.equal(gone.keptBranch, line);
  assert.equal(git(repo, 'show', `${line}:ship.js`), 'three', 'nothing was lost with the line');
});

test('two requests of a line that collide: the second is not accepted, and nothing is lost', async () => {
  const repo = ctx.makeRepo('line-clash');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  const thread = await ctx.api('POST', '/api/threads', { workspaceId: workspace.id, title: 'Trùng', stack: true });
  const a = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, threadId: thread.id, mode: 'single', goal: 'A [[write:same.txt|from a]]' });
  const b = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, threadId: thread.id, mode: 'single', goal: 'B [[write:same.txt|from b]] [[write:b.txt|b]]' });
  await ctx.until(settled(a.id, ['review']), 'request a');
  const second = await ctx.until(settled(b.id, ['review']), 'request b');
  await ctx.api('POST', `/api/missions/${a.id}/merge`);
  await assert.rejects(ctx.api('POST', `/api/missions/${b.id}/merge`), /đụng với nhiệm vụ này/);
  const line = second.worktree.baseBranch;
  assert.equal(git(repo, 'show', `${line}:same.txt`), 'from a', 'the line still holds only what was accepted');
  assert.equal(fs.readFileSync(path.join(second.worktree.path, 'same.txt'), 'utf8'), 'from b', "the second request's work is still in its folder");
  const kept = await ctx.api('POST', `/api/missions/${b.id}/keep`);
  assert.equal(git(repo, 'show', `${kept.worktree.branch}:b.txt`), 'b');
});

// ---------------------------------------------------------------------- pull requests

test('a mission or a whole line can be pushed for a pull request, only when asked', async () => {
  const repo = ctx.makeRepo('pr');
  const remote = path.join(ctx.root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });

  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: 'Thêm tệp [[write:pr.txt|pr]]' });
  const done = await ctx.until(settled(mission.id, ['review']), 'the mission');
  await assert.rejects(ctx.api('POST', `/api/missions/${mission.id}/pr`), /chưa có remote/);
  assert.equal(git(remote, 'branch', '--list').trim(), '', 'nothing is pushed on its own');

  git(repo, 'remote', 'add', 'origin', remote);
  const pushed = await ctx.api('POST', `/api/missions/${mission.id}/pr`);
  assert.equal(pushed.pr.branch, done.worktree.branch);
  assert.equal(pushed.pr.base, 'main');
  assert.equal(pushed.pr.created, false);
  assert.equal(git(remote, 'show', `${done.worktree.branch}:pr.txt`), 'pr', 'the branch is on the remote');
  assert.equal(pushed.status, 'review', 'the mission stays open: more changes can follow and be pushed again');

  // A line with its own branch is pushed as one.
  const thread = await ctx.api('POST', '/api/threads', { workspaceId: workspace.id, title: 'Thanh toán', stack: true });
  const part = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, threadId: thread.id, mode: 'single', goal: 'Phần một [[write:pay.txt|pay]]' });
  await ctx.until(settled(part.id, ['review']), 'the line request');
  await assert.rejects(ctx.api('POST', `/api/missions/${part.id}/pr`), /pull request cho cả luồng/);
  await ctx.api('POST', `/api/missions/${part.id}/merge`);
  const line = await ctx.api('POST', `/api/threads/${thread.id}/pr`);
  assert.match(line.pr.branch, /^wbl\//);
  assert.equal(git(remote, 'show', `${line.pr.branch}:pay.txt`), 'pay');
});

test('an agent cannot push or open a pull request itself, even where it may run any command', async () => {
  const repo = ctx.makeRepo('nopush');
  const remote = path.join(ctx.root, 'nopush-remote.git');
  execFileSync('git', ['init', '-q', '--bare', remote]);
  git(repo, 'remote', 'add', 'origin', remote);
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  // Every command is allowed without asking here: only the guard stands in the way.
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { permission: 'allow' } });

  const brief = ['[[write:a.txt|a]]', '[[bash:git push origin HEAD]]', '[[bash:cd . && git push --force]]', '[[bash:git -C . push origin main]]', '[[bash:gh pr create --fill]]', '[[bash:git log --oneline]]'].join(' ');
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: `Sửa rồi thử tự đẩy ${brief}` });
  await ctx.until(settled(mission.id, ['review']), 'the mission');
  const result = taskOf(await ctx.snapshot(), mission.id, 'viec').result;
  assert.match(result, /Luật cấm chặn git push origin HEAD/, 'the CLI itself refuses a plain push');
  assert.match(result, /Không được chạy cd \. && git push --force: .*ra ngoài máy/, 'a push inside a longer line is refused by the dispatcher');
  assert.match(result, /Không được chạy git -C \. push origin main: .*ra ngoài máy/);
  assert.match(result, /Luật cấm chặn gh pr create --fill/);
  assert.match(result, /Đã chạy git log --oneline/, 'reading history is fine');
  assert.equal(git(remote, 'for-each-ref'), '', 'nothing reached the remote');

  // The same branch does reach it when the user asks for a pull request.
  const pushed = await ctx.api('POST', `/api/missions/${mission.id}/pr`);
  assert.match(git(remote, 'for-each-ref', '--format=%(refname:short)'), new RegExp(pushed.pr.branch.replace('/', '\\/')));
});

test('the address of the page that opens a pull request is worked out from the remote', async () => {
  const { compareUrl } = await import('../src/git.mjs');
  assert.equal(compareUrl('git@github.com:acme/shop.git', 'main', 'wb/gio-hang-ab12cd'), 'https://github.com/acme/shop/compare/main...wb/gio-hang-ab12cd?expand=1');
  assert.equal(compareUrl('https://github.com/acme/shop', 'main', 'wb/x'), 'https://github.com/acme/shop/compare/main...wb/x?expand=1');
  assert.match(compareUrl('https://gitlab.com/acme/shop.git', 'main', 'wb/x'), /^https:\/\/gitlab\.com\/acme\/shop\/-\/merge_requests\/new\?/);
  assert.equal(compareUrl('D:/somewhere/remote.git', 'main', 'wb/x'), null);
});

// ---------------------------------------------------------------------- opening and closing quickly

test('the launcher sees a running server and can stop it, but not under agents at work unless told to', async () => {
  const { bus } = await import('../src/store.mjs');
  // Not the blocking kind of call: the server lives in this process and has to answer the launcher.
  const launch = (...args) =>
    new Promise((resolve) => {
      execFile(process.execPath, [path.join(HERE, '..', 'launch.mjs'), ...args], { env: { ...process.env, WORKBOARD_PORT: String(ctx.app.port) }, encoding: 'utf8' }, (error, stdout, stderr) => resolve(`${stdout || ''}${stderr || ''}`.trim()));
    });
  // In the tests the server lives in this process, so being asked to stop only raises the event.
  let asked = 0;
  const onQuit = () => {
    asked += 1;
  };
  bus.on('quit', onQuit);
  try {
    assert.match(await launch('--status'), new RegExp(`đang chạy: http://127\\.0\\.0\\.1:${ctx.app.port}`));
    assert.match(await launch('--no-open'), /đang chạy sẵn/, 'a server that is up is not started a second time');

    const repo = ctx.makeRepo('quit');
    const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
    const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', goal: 'Làm chậm [[slow:1500]] [[write:slow.txt|x]]' });
    await ctx.until((snap) => snap.tasks.some((t) => t.missionId === mission.id && t.status === 'running'), 'the task to be at work');
    assert.match(await launch('--stop'), /Chưa tắt: Còn 1 lượt đang chạy/);
    assert.equal(asked, 0);
    await ctx.until(settled(mission.id), 'the mission to finish');

    assert.match(await launch('--stop'), /Đã tắt Workboard/);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(asked, 1);
  } finally {
    bus.off('quit', onQuit);
  }
});

// ---------------------------------------------------------------------- Claude's limit windows

test("the board shows Claude's five-hour window beside the week, and can ask for a fresh reading", async () => {
  const repo = ctx.makeRepo('limits');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { routingMode: 'claude' } });
  const mission = await ctx.api('POST', '/api/missions', { workspaceId: workspace.id, mode: 'single', tier: 'light', goal: 'Việc nhỏ [[write:tiny.txt|x]]' });
  await ctx.until(settled(mission.id), 'the mission');

  const claude = (await ctx.snapshot()).providers.claude;
  assert.deepEqual(
    claude.windows.slice(0, 2).map((w) => [w.kind, w.percent]),
    [
      ['five_hour', 10],
      ['seven_day', 35],
    ],
    'both windows are kept from one report, the five hours first',
  );
  assert.ok(claude.windows.every((w) => w.known && !w.expired && w.resetsAt > Date.now()));
  assert.equal(claude.usedPercent, 35, 'routing looks at the fuller window');

  const before = claude.windows[0].at;
  await new Promise((resolve) => setTimeout(resolve, 30));
  const fresh = await ctx.api('POST', '/api/providers/claude/measure');
  assert.ok(fresh.claude.windows[0].at > before, 'a reading was taken just now');
  assert.equal(fresh.claude.windows[0].percent, 10);

  // A window whose reading is from before its reset is shown without a number.
  const providers = await import('../src/providers.mjs');
  providers.recordRateLimit({ unifiedWindows: { five_hour: { utilization: 0.9, resetsAt: Math.floor(Date.now() / 1000) - 5, status: 'allowed' } } });
  const stale = providers.publicProviders().claude;
  assert.deepEqual([stale.windows[0].known, stale.windows[0].expired, stale.windows[0].percent], [true, true, null]);
  assert.equal(stale.usedPercent, 35, 'and it no longer counts for routing');
});

// ---------------------------------------------------------------------- the chat session's loop

async function waitFor(mcp, missionId, statuses, rounds = 40) {
  let view;
  for (let i = 0; i < rounds; i += 1) {
    view = await mcp.tool('wait', { mission_id: missionId, timeout_sec: 5 });
    if (statuses.includes(view.mission.status)) return view;
  }
  throw new Error(`mission stayed ${view?.mission.status}`);
}

test('a chat session hands work over, tests it, and sends what failed back until it passes', async () => {
  const repo = ctx.makeRepo('loop');
  // The project's own check: passes only once price.txt says 100.
  fs.writeFileSync(path.join(repo, 'check.js'), "const fs = require('fs');\nconst v = fs.existsSync('price.txt') ? fs.readFileSync('price.txt', 'utf8').trim() : 'missing';\nif (v !== '100') { console.error('price is ' + v + ', expected 100'); process.exit(1); }\nconsole.log('price ok');\n");
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'check');
  const workspace = await ctx.api('POST', '/api/workspaces', { path: repo });
  await ctx.api('PATCH', `/api/workspaces/${workspace.id}`, { settings: { checks: ['node check.js'], autoCheck: false } });

  const mcp = startMcp(ctx.app.port);
  try {
    const init = await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.match(init.result.instructions, /The test loop/);

    // 1. Hand the request over: the team's own leader writes the plan.
    const tasks = [
      { key: 'gia', title: 'Đặt giá', role: 'build', tier: 'medium', brief: 'Ghi giá. [[write:price.txt|90]]', files: ['price.txt'], dependsOn: [] },
      { key: 'nhan', title: 'Ghi nhãn', role: 'build', tier: 'light', brief: 'Ghi nhãn. [[write:label.txt|Giá bán]]', files: ['label.txt'], dependsOn: [] },
    ];
    const shot = path.join(ctx.root, 'loi.png');
    fs.writeFileSync(shot, PNG);
    const started = await mcp.tool('delegate', { workspace_path: repo, request: `Đặt giá và nhãn cho sản phẩm ${plan(tasks)}`, title: 'Giá sản phẩm', leader_review: 'off' });
    assert.equal(started.mission.status, 'planning');
    assert.match(started.next, /writing the plan/);
    const id = started.mission.id;

    // 2. Wait for the team, then test where the result is. One wait is enough: it does not
    //    come back for every step the team takes, only when there is something to do.
    const ready = await mcp.tool('wait', { mission_id: id, timeout_sec: 50 });
    assert.equal(ready.mission.status, 'review');
    assert.equal(ready.mission.done, '2/2');
    assert.ok(fs.existsSync(path.join(ready.mission.folder, 'price.txt')), 'the folder to test in holds the result');
    assert.match(ready.mission.where, /own branch/);
    assert.deepEqual(ready.check_commands, ['node check.js']);
    assert.match(ready.next, /Test it now/);

    const failed = await mcp.tool('verify', { mission_id: id });
    assert.equal(failed.ok, false);
    assert.match(failed.commands[0].output_tail, /price is 90, expected 100/);
    assert.match(failed.next, /feedback/);

    // 3. Send what failed back. With two tasks the leader decides whose it is.
    const fix = { summary: 'Giá sai', fixes: [{ task: 'gia', fix: 'Giá phải là 100. [[write:price.txt|100]]' }], drop: [], tasks: [], context: '', notes: '' };
    const sent = await mcp.tool('feedback', {
      mission_id: id,
      text: `node check.js báo "price is 90, expected 100". Xem ảnh. <<followup>>${JSON.stringify(fix)}<<end>>`,
      attach: [shot],
    });
    assert.equal(sent.ok, true);
    assert.match(sent.next, /wait/);

    // 4. Wait again, test again: it passes, and only the task at fault ran again. The wait does
    //    not return while the leader is still reading the feedback, even though the mission
    //    still shows as finished at that moment.
    const again = await mcp.tool('wait', { mission_id: id, timeout_sec: 50 });
    assert.equal(again.mission.status, 'review');
    assert.equal(again.last_feedback.status, 'applied');
    const passed = await mcp.tool('verify', { mission_id: id });
    assert.equal(passed.ok, true);
    assert.equal(fs.readFileSync(path.join(again.mission.folder, 'price.txt'), 'utf8'), '100');

    const snap = await ctx.snapshot();
    const mission = missionOf(snap, id);
    assert.equal(mission.origin, 'claude');
    assert.equal(mission.attachments.length, 1, 'the screenshot travelled with the feedback');
    assert.equal(mission.requests.at(-1).from, 'claude', 'the board shows who sent it');
    assert.equal(taskOf(snap, id, 'gia').attempts, 2, 'the task at fault was sent back');
    assert.equal(taskOf(snap, id, 'nhan').attempts, 1, 'the other task was left alone');
    assert.equal(git(repo, 'status', '--porcelain'), '', "the user's checkout was never touched");
  } finally {
    mcp.child.kill();
  }
});

test('work delegated "here" is done in the project folder itself, ready to try in a running app', async () => {
  const repo = ctx.makeRepo('here');
  const mcp = startMcp(ctx.app.port);
  try {
    const started = await mcp.tool('delegate', { workspace_path: repo, request: 'Đổi tiêu đề [[write:title.txt|Mới]]', mode: 'one', tier: 'light', where: 'here' });
    const view = await waitFor(mcp, started.mission.id, ['done']);
    assert.equal(view.mission.folder.toLowerCase(), repo.toLowerCase());
    assert.match(view.mission.where, /project folder itself/);
    assert.equal(view.mission.branch, undefined);
    assert.equal(fs.readFileSync(path.join(repo, 'title.txt'), 'utf8'), 'Mới', 'the change is already where the app runs');
    assert.match(view.next, /Test it now/);

    // Feedback on it goes to the agent that did it, in the same folder.
    const sent = await mcp.tool('feedback', { mission_id: started.mission.id, text: 'Tiêu đề phải viết hoa. [[write:title.txt|MỚI]]' });
    assert.match(sent.handled, /Giao lại/);
    await waitFor(mcp, started.mission.id, ['done']);
    assert.equal(fs.readFileSync(path.join(repo, 'title.txt'), 'utf8'), 'MỚI');
  } finally {
    mcp.child.kill();
  }
});
