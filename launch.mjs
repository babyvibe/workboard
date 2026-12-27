#!/usr/bin/env node
// Open Workboard quickly: start the server in the background when it is not running
// (no console window to keep open), then show the board in a window of its own.
//   node launch.mjs            start if needed, open the board
//   node launch.mjs --no-open  start if needed, open nothing (the Claude skill shows the board itself)
//   node launch.mjs --tab      open in the default browser instead of an app window
//   node launch.mjs --status   say whether it runs
//   node launch.mjs --stop     stop the background server (add --force while agents are running)
import './src/env.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { homeOf, portTaken, standing, upAlready } from './src/running.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const args = new Set(process.argv.slice(2));

/** Start the server detached from this process, with no window, writing what it prints to a log. */
function startServer() {
  // The server must not inherit the variables of whatever started this: a Claude session
  // sets ANTHROPIC_* and CLAUDE_*, and the agents would then run with the wrong account.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC_|CLAUDE_|CLAUDECODE)/i.test(key) || key === 'CLAUDE_CONFIG_DIR'));
  fs.mkdirSync(homeOf(), { recursive: true });
  const log = path.join(homeOf(), 'server.log');
  try {
    if (fs.statSync(log).size > 1024 * 1024) fs.rmSync(log);
  } catch {}
  const out = fs.openSync(log, 'a');
  detach(process.execPath, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, env, windowsHide: true, stdio: ['ignore', out, out] });
  return log;
}

/** Start a program that lives on by itself. One that cannot start is reported, not left as an unhandled 'error' event. */
function detach(cmd, list, options) {
  const child = spawn(cmd, list, { detached: true, stdio: 'ignore', ...options });
  child.on('error', (error) => {
    console.error(`Không chạy được ${path.basename(cmd)}: ${error.message}`);
    process.exitCode = 1;
  });
  child.unref();
}

/** A browser that can show a page as an app: a window of its own, with no tabs or address bar. */
function appBrowser() {
  if (process.platform !== 'win32') return null;
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const known = {
    chrome: [path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')],
    edge: [path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')],
  };
  // WORKBOARD_BROWSER=edge | chrome picks one; "default" skips the app window.
  const wanted = String(process.env.WORKBOARD_BROWSER || '').toLowerCase();
  if (wanted === 'default') return null;
  const order = wanted === 'edge' ? ['edge', 'chrome'] : ['chrome', 'edge'];
  for (const name of order) {
    const exe = known[name].find((file) => fs.existsSync(file));
    if (exe) return { name, exe };
  }
  return null;
}

function openBoard(url) {
  const app = args.has('--tab') ? null : appBrowser();
  if (app) {
    detach(app.exe, [`--app=${url}`, '--window-size=1480,940']);
    return `cửa sổ riêng (${app.name === 'chrome' ? 'Chrome' : 'Edge'})`;
  }
  const [cmd, list] = process.platform === 'win32' ? [process.env.ComSpec || 'cmd.exe', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  detach(cmd, list, { windowsHide: true });
  return 'trình duyệt mặc định';
}

// The process ends by itself when there is nothing left to do. Ending it by hand right after
// a request trips an assertion inside Node on Windows, so the exit code is only set.
async function main() {
  const now = await standing();
  const { port, url, up, stranger } = now;

  if (args.has('--status')) {
    console.log(up ? `Workboard đang chạy: ${url} (${up.runs} lượt đang chạy)` : `Workboard chưa chạy (cổng ${port}).`);
    if (stranger) console.log(portTaken(port));
    return;
  }

  if (args.has('--stop')) {
    if (!up) {
      console.log('Workboard chưa chạy.');
      return;
    }
    const res = await fetch(`${url}/api/quit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ force: args.has('--force') }) });
    const data = await res.json().catch(() => ({}));
    // The server answers before it has finished closing: wait until it is gone, so a start
    // right after this does not find the old one still listening and leave it at that.
    for (let i = 0; res.ok && i < 40 && (await standing()).up; i += 1) await new Promise((resolve) => setTimeout(resolve, 250));
    console.log(res.ok ? 'Đã tắt Workboard.' : `Chưa tắt: ${data.error || `HTTP ${res.status}`}`);
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (stranger) {
    console.error(portTaken(port));
    process.exitCode = 1;
    return;
  }
  if (!up) {
    const log = startServer();
    let started = false;
    for (let i = 0; i < 60 && !started; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      started = Boolean((await standing()).up);
    }
    if (!started) {
      console.error(`Không khởi động được Workboard ở cổng ${port}. Xem ${log}`);
      process.exitCode = 1;
      return;
    }
  }
  console.log(up ? upAlready(now) : `Đã bật Workboard: ${url}`);
  if (!args.has('--no-open')) console.log(`Mở trong ${openBoard(url)}.`);
}

await main();
