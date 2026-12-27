// The .env file beside the app: it names this copy's data folder and port, whichever way it is started.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let app;

/** What a program sees of WORKBOARD_* once it has loaded env.mjs of a copy with this .env. */
function seen(file, env = {}) {
  fs.writeFileSync(path.join(app, '.env'), file);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(WORKBOARD_|NODE_TEST_CONTEXT|DEEPSEEK_|SECRET)/.test(key)));
  const code = `await import(${JSON.stringify(pathToFileURL(path.join(app, 'src', 'env.mjs')).href)}); console.log(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(WORKBOARD_|SECRET)/.test(k)))))`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...clean, ...env }, encoding: 'utf8' }));
}

before(() => {
  app = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-env-'));
  fs.mkdirSync(path.join(app, 'src'));
  fs.copyFileSync(path.join(ROOT, 'src', 'env.mjs'), path.join(app, 'src', 'env.mjs'));
});
after(() => fs.rmSync(app, { recursive: true, force: true }));

test('the file names the folder and the port, with ~ for the home folder', () => {
  assert.deepEqual(seen('# a remark\nWORKBOARD_PORT=7800\nWORKBOARD_HOME=~/.workboard-2\n'), { WORKBOARD_PORT: '7800', WORKBOARD_HOME: path.join(os.homedir(), '.workboard-2') });
  const full = process.platform === 'win32' ? 'D:\\du lieu\\workboard' : '/srv/du lieu/workboard';
  assert.equal(seen(`WORKBOARD_HOME=${full}\r\n`).WORKBOARD_HOME, full, 'a full path is taken as it is written');
  assert.equal(seen('WORKBOARD_HOME=./du-lieu\n').WORKBOARD_HOME, path.join(app, 'du-lieu'), 'any other one starts at the app folder, wherever the board is started from');
});

test('the environment comes first, an empty line changes nothing, other names are left alone', () => {
  assert.deepEqual(seen('WORKBOARD_PORT=7800\nWORKBOARD_HOME=\nSECRET=abc\n', { WORKBOARD_PORT: '7900' }), { WORKBOARD_PORT: '7900' });
});

test('tests and the demo never read it', () => {
  assert.deepEqual(seen('WORKBOARD_PORT=7800\n', { WORKBOARD_DEMO: '1' }), { WORKBOARD_DEMO: '1' });
  assert.deepEqual(seen('WORKBOARD_PORT=7800\n', { NODE_TEST_CONTEXT: 'child-v8' }), {});
});

test('an older Node is told what it lacks, and nothing starts', () => {
  const older = "data:text/javascript,Object.defineProperty(process,'versions',{value:{...process.versions,node:'18.20.4'}})";
  const home = path.join(app, 'node-cu');
  for (const args of [['server.mjs'], ['launch.mjs', '--status'], ['mcp/server.mjs']]) {
    const [file, ...rest] = args;
    const res = spawnSync(process.execPath, ['--import', older, path.join(ROOT, file), ...rest], { encoding: 'utf8', timeout: 20_000, input: '', env: { ...process.env, WORKBOARD_HOME: home, WORKBOARD_PORT: '47790' } });
    assert.equal(res.status, 1, file);
    assert.match(res.stderr, /^Workboard cần Node\.js từ bản 22, máy này đang chạy bản 18\.20\.4\./, file);
  }
  assert.equal(fs.existsSync(home), false);
});

test('the Node versions that end without a word on Windows are named, the others are not', async () => {
  const { nodeFault } = await import('../src/env.mjs');
  for (const version of ['24.0.0', '24.9.1', '24.15.0']) assert.match(nodeFault(version, 'win32'), new RegExp(`^Node\\.js ${version.replaceAll('.', '\\.')} trên Windows có lỗi`));
  for (const version of ['22.24.0', '24.16.0', '24.24.0', '26.15.1']) assert.equal(nodeFault(version, 'win32'), null, version);
  assert.equal(nodeFault('24.15.0', 'linux'), null);
});

test('every way to start or reach the server reads it before anything else', () => {
  for (const file of ['server.mjs', 'launch.mjs', 'mcp/server.mjs', 'src/paths.mjs', 'src/running.mjs']) {
    const first = /^import .*$/m.exec(fs.readFileSync(path.join(ROOT, file), 'utf8'))[0];
    assert.match(first, /env\.mjs'/, `${file} has to load env.mjs first`);
  }
});
