// Starting Workboard where one is up already: a data folder has one server at a time, and no copy takes
// another copy's board for its own.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setup, startMcp } from './helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW_OPEN = [];
let ctx;
let repo;

/** One of the app's programs, run as a user would. One that goes on running is stopped after half a minute. */
const run = (file, args = [], env = {}) =>
  new Promise((resolve) => {
    execFile(process.execPath, [path.join(ROOT, file), ...args], { env: { ...process.env, WORKBOARD_PORT: String(ctx.app.port), ...env }, encoding: 'utf8', timeout: 30_000 }, (error, stdout, stderr) =>
      resolve({ code: error ? (error.code ?? error.signal) : 0, out: `${stdout}${stderr}`.trim() }),
    );
  });
const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
const answers = (port) => fetch(`http://127.0.0.1:${port}/api/health`).then(() => true, () => false);
const markIn = (home) => path.join(home, 'server.json');

before(async () => {
  ctx = await setup();
  repo = ctx.makeRepo('dang-chay');
  await ctx.api('POST', '/api/workspaces', { path: repo });
  await new Promise((resolve) => setTimeout(resolve, 600)); // saved by now
});
after(async () => {
  for (const env of NOW_OPEN) await run('launch.mjs', ['--stop', '--force'], env);
  await ctx.cleanup();
});

test('a second start on the same data folder, at the same port or another one, only leads to the board that is up', async () => {
  const home = process.env.WORKBOARD_HOME;
  const files = () =>
    fs
      .readdirSync(home, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.join(entry.parentPath, entry.name))
      .map((file) => `${path.relative(home, file)} ${fs.statSync(file).size} ${fs.statSync(file).mtimeMs}`)
      .sort();
  const before = files();
  assert.ok(before.some((line) => line.startsWith('state.json ')));
  assert.deepEqual(JSON.parse(fs.readFileSync(markIn(home), 'utf8')), { port: ctx.app.port });

  const again = await run('server.mjs');
  assert.equal(again.code, 0, again.out);
  assert.equal(again.out, `Workboard đang chạy sẵn: ${ctx.app.url}`);

  const other = String(await freePort());
  for (const [file, args] of [['server.mjs', []], ['launch.mjs', ['--no-open']]]) {
    const moved = await run(file, args, { WORKBOARD_PORT: other });
    assert.equal(moved.code, 0, moved.out);
    assert.match(moved.out, new RegExp(`đang chạy sẵn trên thư mục dữ liệu này: ${ctx.app.url}\n.*cổng ${other}.*WORKBOARD_HOME`), file);
    assert.equal(await answers(other), false, 'no second server');
  }
  assert.match((await run('launch.mjs', ['--status'], { WORKBOARD_PORT: other })).out, new RegExp(`đang chạy: ${ctx.app.url} `));
  assert.deepEqual(files(), before, 'nothing in the data folder was written');
});

test('a port that belongs to a board with other data is refused, and that board is left alone', async () => {
  const { bus } = await import('../src/store.mjs');
  const env = { WORKBOARD_HOME: path.join(ctx.root, 'ban khac') };
  let asked = 0;
  const onQuit = () => {
    asked += 1;
  };
  bus.on('quit', onQuit);
  try {
    for (const [file, args] of [['server.mjs', []], ['launch.mjs', ['--no-open']]]) {
      const res = await run(file, args, env);
      assert.equal(res.code, 1, res.out);
      assert.match(res.out, new RegExp(`^Cổng ${ctx.app.port} đang được một Workboard khác dùng.*WORKBOARD_PORT`), file);
    }
    assert.match((await run('launch.mjs', ['--status'], env)).out, /^Workboard chưa chạy.*\nCổng .* Workboard khác/);
    assert.equal((await run('launch.mjs', ['--stop', '--force'], env)).out, 'Workboard chưa chạy.');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(asked, 0, 'the other board was not told to stop');
    assert.equal(fs.existsSync(env.WORKBOARD_HOME), false, 'nothing was started, so nothing was made');
  } finally {
    bus.off('quit', onQuit);
  }
});

test("Claude Code's tools go to the board of their own data folder, whatever port it is on", async () => {
  const moved = startMcp(await freePort());
  const wrong = startMcp(ctx.app.port, { WORKBOARD_HOME: path.join(ctx.root, 'ban khac') });
  try {
    const team = await moved.tool('team', { workspace_path: repo });
    assert.equal(team.board, ctx.app.url);
    assert.equal(team.workspace.name, 'dang-chay');
    await assert.rejects(wrong.tool('team', {}), /belongs to another copy of Workboard.*WORKBOARD_PORT/);
  } finally {
    moved.child.kill();
    wrong.child.kill();
  }
});

test('what a server that is gone left behind keeps nothing from starting, and a stopped one leaves nothing', async () => {
  // Its port has since gone to a board with other data.
  const env = { WORKBOARD_HOME: path.join(ctx.root, 'cu'), WORKBOARD_PORT: String(await freePort()) };
  fs.mkdirSync(env.WORKBOARD_HOME);
  fs.writeFileSync(markIn(env.WORKBOARD_HOME), JSON.stringify({ port: ctx.app.port }));
  NOW_OPEN.push(env);

  const started = await run('launch.mjs', ['--no-open'], env);
  assert.equal(started.out, `Đã bật Workboard: http://127.0.0.1:${env.WORKBOARD_PORT}`);
  assert.deepEqual(JSON.parse(fs.readFileSync(markIn(env.WORKBOARD_HOME), 'utf8')), { port: Number(env.WORKBOARD_PORT) });
  // Reached by its folder even when this copy is told another port, and stopped there.
  assert.equal((await run('launch.mjs', ['--stop'], { ...env, WORKBOARD_PORT: String(await freePort()) })).out, 'Đã tắt Workboard.');
  assert.equal(await answers(env.WORKBOARD_PORT), false);
  assert.equal(fs.existsSync(markIn(env.WORKBOARD_HOME)), false);
  NOW_OPEN.pop();
});

test('a board of an earlier version, which does not say where its data is, counts as this copy', async () => {
  const old = http.createServer((req, res) => res.end(JSON.stringify({ ok: true, app: 'workboard', runs: 3 })));
  await new Promise((resolve) => old.listen(0, '127.0.0.1', resolve));
  const env = { WORKBOARD_HOME: path.join(ctx.root, 'ban khac'), WORKBOARD_PORT: String(old.address().port) };
  try {
    assert.match((await run('launch.mjs', ['--status'], env)).out, /đang chạy: .* \(3 lượt đang chạy\)/);
    assert.match((await run('server.mjs', [], env)).out, /^Workboard đang chạy sẵn: /);
    assert.equal(fs.existsSync(env.WORKBOARD_HOME), false);
  } finally {
    old.closeAllConnections();
    await new Promise((resolve) => old.close(resolve));
  }
});

test('the demo does not empty the folder of a demo that is running', async () => {
  const folder = path.join(os.tmpdir(), `workboard-demo-${ctx.app.port}`);
  const kept = path.join(folder, 'dang-dung.txt');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(kept, 'x');
  try {
    const res = await run('demo/start.mjs', ['--port', String(ctx.app.port)]);
    assert.equal(res.code, 1, res.out);
    assert.match(res.out, new RegExp(`^Cổng ${ctx.app.port} đang bận`));
    assert.ok(fs.existsSync(kept));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
