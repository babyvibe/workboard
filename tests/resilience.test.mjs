// What Windows does to a long-running server must not end it: a state file another program
// holds while it is being replaced, a temp file left by a server that died mid-save, a file
// manager that a trimmed PATH does not reach.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workboard-resilience-'));
const home = path.join(root, 'home');
const claudeDir = path.join(root, 'claude');
fs.mkdirSync(claudeDir, { recursive: true });
fs.writeFileSync(path.join(claudeDir, 'settings.json'), '{}');
process.env.WORKBOARD_HOME = home;
process.env.CLAUDE_CONFIG_DIR = claudeDir;
process.env.WORKBOARD_CLAUDE_BIN = JSON.stringify(['node', path.join(HERE, 'fake-claude.mjs')]);
process.env.WORKBOARD_AGY_BIN = JSON.stringify(['node', path.join(HERE, 'fake-agy.mjs')]);

// Left behind before the server starts: temp files of a process that has ended (its id is
// free again), one of a process that runs (a write under way), and other files.
const deadPid = spawnSync(process.execPath, ['-e', '0']).pid;
const livePid = process.ppid;
fs.mkdirSync(path.join(home, 'providers'), { recursive: true });
const leftovers = {
  dead: [`state.json.${deadPid}.tmp`, `settings.json.${deadPid}.tmp`, path.join('providers', `claude.settings.json.${deadPid}.tmp`)],
  live: [`state.json.${livePid}.tmp`],
  other: ['notes.tmp', 'state.json.bak'],
};
for (const name of [...leftovers.dead, ...leftovers.live, ...leftovers.other]) fs.writeFileSync(path.join(home, name), '{"half": "written"');

const { flushStore, get, insert, storeHealth, update } = await import('../src/store.mjs');
const { keptJson, removeStaleTemps, renameRetry, windowsExe, writeJsonAtomic } = await import('../src/util.mjs');

let app;
const api = async (method, route, body) => {
  const res = await fetch(`${app.url}${route}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
};

before(async () => {
  const { startServer } = await import('../src/app.mjs');
  app = await startServer({ port: 0, check: false });
});

after(async () => {
  await app?.close();
  for (let i = 0; i < 5; i += 1) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
});

const waitFor = async (check, label, timeout = 8000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
};

/** Make `fs.renameSync` fail the way Windows does while another program holds the file. */
function refuseRenames(times, code = 'EPERM') {
  const real = fs.renameSync;
  let calls = 0;
  fs.renameSync = (from, to) => {
    calls += 1;
    if (calls <= times) throw Object.assign(new Error(`${code}: operation not permitted, rename '${from}' -> '${to}'`), { code, syscall: 'rename', path: from, dest: to });
    return real(from, to);
  };
  return {
    calls: () => calls,
    restore: () => {
      fs.renameSync = real;
    },
  };
}

const tempsOf = (dir) => fs.readdirSync(dir).filter((name) => name.endsWith(`.${process.pid}.tmp`));

// ---------------------------------------------------------------------- temp files left by a crash

test('at start, temp files of a process that ended are removed, a running writer keeps its own', () => {
  for (const name of leftovers.dead) assert.equal(fs.existsSync(path.join(home, name)), false, `${name} is gone`);
  for (const name of [...leftovers.live, ...leftovers.other]) assert.equal(fs.existsSync(path.join(home, name)), true, `${name} is kept`);
});

test('a temp file is stale when its process is gone, is ours, or is older than any write takes', () => {
  const dir = path.join(root, 'temps');
  fs.mkdirSync(dir, { recursive: true });
  const names = ['a.json.4242.tmp', 'b.json.999.tmp', 'c.json.4242.tmp', `d.json.${process.pid}.tmp`, 'e.tmp', 'f.json'];
  for (const name of names) fs.writeFileSync(path.join(dir, name), '{}');
  // The id 4242 runs, but this file was written an hour ago: the id belongs to another program by now.
  const hourAgo = new Date(Date.now() - 3600_000);
  fs.utimesSync(path.join(dir, 'c.json.4242.tmp'), hourAgo, hourAgo);
  const removed = removeStaleTemps(dir, { alive: (pid) => pid === 4242 });
  assert.deepEqual(removed.sort(), ['b.json.999.tmp', 'c.json.4242.tmp', `d.json.${process.pid}.tmp`]);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.json.4242.tmp', 'e.tmp', 'f.json']);
  assert.deepEqual(removeStaleTemps(path.join(root, 'no-such-folder')), [], 'a missing folder is nothing to clean');
});

// ---------------------------------------------------------------------- renames Windows refuses

test('a rename refused for a moment is tried again and the file is written', () => {
  const file = path.join(root, 'moment.json');
  fs.writeFileSync(file, '{"v":1}');
  const lock = refuseRenames(3);
  try {
    writeJsonAtomic(file, { v: 2 });
  } finally {
    lock.restore();
  }
  assert.equal(lock.calls(), 4);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 2 });
  assert.deepEqual(tempsOf(root), [], 'no temp file is left');

  const from = path.join(root, 'from.txt');
  fs.writeFileSync(from, 'x');
  const busy = refuseRenames(2, 'EBUSY');
  try {
    assert.equal(renameRetry(from, path.join(root, 'to.txt')), 2, 'EBUSY is ridden out too');
  } finally {
    busy.restore();
  }
  assert.equal(fs.readFileSync(path.join(root, 'to.txt'), 'utf8'), 'x');
});

test('a rename that stays refused gives up after about a second, keeps the old file and removes the temp file', () => {
  const file = path.join(root, 'held.json');
  fs.writeFileSync(file, '{"v":1}');
  const lock = refuseRenames(Infinity);
  const started = Date.now();
  try {
    assert.throws(() => writeJsonAtomic(file, { v: 2 }), { code: 'EPERM' });
  } finally {
    lock.restore();
  }
  assert.equal(lock.calls(), 10, 'ten tries');
  assert.ok(Date.now() - started >= 1000, `the tries are spread over about a second (${Date.now() - started} ms)`);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { v: 1 });
  assert.deepEqual(tempsOf(root), []);
});

test('only "busy" errors are tried again', () => {
  const file = path.join(root, 'other-error.json');
  const lock = refuseRenames(Infinity, 'EXDEV');
  try {
    assert.throws(() => writeJsonAtomic(file, { v: 1 }), { code: 'EXDEV' });
  } finally {
    lock.restore();
  }
  assert.equal(lock.calls(), 1);
  assert.deepEqual(tempsOf(root), []);
});

// ---------------------------------------------------------------------- saves that wait in memory

test('a failed save keeps the value in memory and is tried again by itself, with the newest value', async () => {
  const logs = [];
  const written = [];
  let refusals = 2;
  let value = 1;
  const kept = keptJson(path.join(root, 'kept.json'), () => ({ value }), {
    pauses: [300, 50],
    log: (line) => logs.push(line),
    write: (file, data) => {
      if (refusals > 0) {
        refusals -= 1;
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      }
      written.push(data);
    },
  });
  kept.changed();
  assert.equal(kept.save(), false);
  assert.equal(kept.failures, 1);
  value = 2;
  kept.changed();
  assert.equal(kept.save(), false, 'while the pause runs, a new change waits for the retry');
  assert.equal(refusals, 1, 'without trying to write');
  await waitFor(() => written.length > 0, 'the retry to write');
  assert.deepEqual(written, [{ value: 2 }]);
  assert.equal(kept.failures, 0);
  assert.equal(kept.pending, false);
  assert.match(logs[0], /EBUSY/);
  assert.match(logs.at(-1), /again after 2 failed tries/);
});

test('a forced save writes at once, even while a retry is waiting', () => {
  let refusals = 1;
  const written = [];
  const kept = keptJson(path.join(root, 'forced.json'), () => ({ ok: true }), {
    pauses: [60_000],
    log: () => {},
    write: (file, data) => {
      if (refusals-- > 0) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      written.push(data);
    },
  });
  kept.changed();
  assert.equal(kept.save(), false);
  assert.equal(kept.save(), false, 'waits for the retry');
  assert.equal(kept.save({ force: true }), true);
  assert.deepEqual(written, [{ ok: true }]);
  assert.equal(kept.save(), true, 'nothing left to write');
});

test('the board stays up and in memory while state.json cannot be replaced, and is saved once it can', async () => {
  const stateFile = path.join(home, 'state.json');
  assert.equal(flushStore(), true, 'start from a saved board');
  const lock = refuseRenames(Infinity);
  try {
    insert('threads', { id: 'th_locked', title: 'Giữ trong bộ nhớ' });
    // The save runs from a timer: before, an exception there ended the whole server.
    await waitFor(() => storeHealth().failures >= 1, 'the save to fail');
    assert.equal(get('threads', 'th_locked')?.title, 'Giữ trong bộ nhớ', 'the board still has it');
    assert.equal(fs.readFileSync(stateFile, 'utf8').includes('th_locked'), false, 'the file still has the earlier board');
    assert.deepEqual(tempsOf(home), [], 'the 2 MB temp file is not left behind');
    update('threads', 'th_locked', { title: 'Đổi lần hai' });
    assert.equal(storeHealth().pending, true);
    assert.equal((await api('GET', '/api/health')).status, 200, 'the server answers');
  } finally {
    lock.restore();
  }
  assert.equal(flushStore(), true);
  const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(saved.threads.find((t) => t.id === 'th_locked')?.title, 'Đổi lần hai');
  assert.deepEqual(storeHealth(), { failures: 0, pending: false });
  assert.deepEqual(tempsOf(home), []);
});

// ---------------------------------------------------------------------- programs that cannot be started

test('Windows programs are taken by full path when they are there, by name otherwise', () => {
  const saved = { SystemRoot: process.env.SystemRoot, windir: process.env.windir };
  const fakeRoot = path.join(root, 'windows');
  fs.mkdirSync(path.join(fakeRoot, 'System32'), { recursive: true });
  fs.writeFileSync(path.join(fakeRoot, 'System32', 'tool.exe'), '');
  try {
    process.env.SystemRoot = fakeRoot;
    assert.equal(windowsExe('System32', 'tool.exe'), path.join(fakeRoot, 'System32', 'tool.exe'));
    assert.equal(windowsExe('explorer.exe'), 'explorer.exe');
  } finally {
    restoreEnv(saved);
  }
});

function restoreEnv(saved) {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('a file manager that cannot be started is an error on the board, not the end of the server', async () => {
  const folder = path.join(root, 'project');
  fs.mkdirSync(folder, { recursive: true });
  insert('workspaces', { id: 'ws_open', name: 'project', path: folder, settings: {} });
  // What crashed the real server: started from a Claude session, its PATH had System32 but
  // not the Windows folder itself, so explorer.exe was not found.
  const saved = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, windir: process.env.windir };
  let answer;
  try {
    process.env.PATH = '';
    process.env.SystemRoot = path.join(root, 'no-windows-here');
    process.env.windir = process.env.SystemRoot;
    answer = await api('POST', '/api/workspaces/ws_open/open');
  } finally {
    restoreEnv(saved);
  }
  assert.equal(answer.status, 500);
  assert.match(answer.data.error, /Không mở được thư mục: .*ENOENT/);
  const health = await api('GET', '/api/health');
  assert.equal(health.status, 200, 'the server is still up');

  const gone = await api('POST', '/api/workspaces/ws_missing/open');
  assert.equal(gone.status, 400, 'a folder that is gone is still a plain 400');
  assert.match(gone.data.error, /không còn tồn tại/);
});
