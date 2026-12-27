// The few things that reach outside the browser: a native folder picker,
// opening a folder, and opening a terminal with Claude Code in it.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { resolveAgy } from './agy.mjs';
import { resolveCli } from './cli.mjs';
import { resolveCodex } from './codexCli.mjs';
import { HOME } from './paths.mjs';
import { HttpError, fail, windowsExe } from './util.mjs';

/**
 * Start a program that lives on by itself (a folder window, a terminal) and let go of it.
 * Resolves once it has started. A program that cannot start (not found, not allowed) emits
 * an 'error' event, which with no listener ends the whole server: here it rejects with an
 * error the board shows (the API logs it), and a later one is only logged.
 */
function launchDetached(cmd, args, what) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const failed = (error) => {
      if (settled) {
        console.error(`[workboard] ${cmd} (${what}): ${error.message}`);
        return;
      }
      settled = true;
      reject(new HttpError(500, `Không mở được ${what}: ${error.message}`));
    };
    let child;
    try {
      child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false });
    } catch (error) {
      failed(error);
      return;
    }
    // Stays for the child's whole life: an 'error' after the start must not end the server either.
    child.on('error', failed);
    child.once('spawn', () => {
      settled = true;
      resolve();
    });
    child.unref();
  });
}

const PICKER = `
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; Width = 1; Height = 1; StartPosition = 'CenterScreen' }
$owner.Show()
$owner.Activate()
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Workboard: chon thu muc du an'
$dialog.ShowNewFolderButton = $false
$picked = ''
if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { $picked = $dialog.SelectedPath }
$owner.Close()
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Write-Output $picked
`;

/** Open the system's folder dialog. Resolves to the chosen path, or '' when cancelled. */
export function pickFolder() {
  if (process.platform !== 'win32') fail(501, 'Hộp chọn thư mục chỉ có trên Windows. Hãy dán đường dẫn.');
  return new Promise((resolve, reject) => {
    const shell = windowsExe('System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const child = spawn(shell, ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-Command', PICKER], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => child.kill(), 5 * 60_000);
    child.stdout.on('data', (chunk) => (out += chunk.toString('utf8')));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve(out.trim());
    });
  });
}

/** Show a folder in the system's file manager. Rejects, for the board to show, when that cannot start. */
export async function openFolder(target) {
  if (!target || !fs.existsSync(target)) fail(400, 'Thư mục không còn tồn tại.');
  // By full path: a server started with a trimmed PATH does not find explorer.exe by name.
  const cmd = process.platform === 'win32' ? windowsExe('explorer.exe') : process.platform === 'darwin' ? 'open' : 'xdg-open';
  await launchDetached(cmd, [target], 'thư mục');
}

/**
 * Open a terminal window running the Claude CLI with a provider's settings.
 * Going through a small .cmd file avoids every quoting problem of `cmd /k`.
 */
export async function openClaudeTerminal({ cwd, settingsFile, args = [], title = 'Workboard', env = {} }) {
  if (process.platform !== 'win32') fail(501, 'Mở terminal tự động chỉ hỗ trợ Windows.');
  if (!fs.existsSync(cwd)) fail(400, 'Thư mục làm việc không còn tồn tại.');
  const cli = resolveCli();
  const dir = path.join(HOME, 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `open-${Date.now()}.cmd`);
  const quote = (value) => `"${String(value).replace(/"/g, '')}"`;
  const command = [quote(cli.cmd), ...cli.prefix.map(quote), '--settings', quote(settingsFile), ...args.map((a) => (/^[\w.\-]+$/.test(a) ? a : quote(a)))].join(' ');
  const vars = Object.entries(env)
    .filter(([key]) => /^[A-Z0-9_]+$/i.test(key))
    .map(([key, value]) => `set "${key}=${String(value).replace(/"/g, '')}"\r\n`)
    .join('');
  fs.writeFileSync(file, `@echo off\r\nchcp 65001 >nul\r\ntitle ${title.replace(/[&|<>^%]/g, ' ')}\r\n${vars}cd /d ${quote(cwd)}\r\n${command}\r\n`);
  await launchDetached(windowsExe('System32', 'cmd.exe'), ['/c', 'start', '', file], 'cửa sổ dòng lệnh');
  // Old launchers are only clutter; drop the ones from earlier days.
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    try {
      if (full !== file && Date.now() - fs.statSync(full).mtimeMs > 24 * 3600_000) fs.rmSync(full, { force: true });
    } catch {}
  }
}

/**
 * Open a terminal window running Antigravity CLI (agy), as one Google account: the machine's own
 * sign-in, or a further account's folder. Used to look into a Google run's conversation.
 */
export async function openAgyTerminal({ cwd, account, args = [], title = 'Workboard Google' }) {
  if (process.platform !== 'win32') fail(501, 'Mở terminal tự động chỉ hỗ trợ Windows.');
  if (!fs.existsSync(cwd)) fail(400, 'Thư mục làm việc không còn tồn tại.');
  const agy = resolveAgy();
  if (agy.missing) fail(409, 'Chưa cài Antigravity CLI (agy).');
  const dir = path.join(HOME, 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `agy-${Date.now()}.cmd`);
  const quote = (value) => `"${String(value).replace(/"/g, '')}"`;
  const command = [quote(agy.cmd), ...agy.prefix.map(quote), ...args.map((a) => (/^[\w.\-]+$/.test(a) ? a : quote(a)))].join(' ');
  const env = account?.home ? `set "USERPROFILE=${String(account.home).replace(/"/g, '')}"\r\nset "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1"\r\n` : '';
  fs.writeFileSync(file, `@echo off\r\nchcp 65001 >nul\r\ntitle ${title.replace(/[&|<>^%]/g, ' ')}\r\n${env}cd /d ${quote(cwd)}\r\n${command}\r\n`);
  await launchDetached(windowsExe('System32', 'cmd.exe'), ['/c', 'start', '', file], 'cửa sổ dòng lệnh');
}

/**
 * Open a terminal window running Codex, as one ChatGPT account: the machine's own sign-in,
 * or a further account's CODEX_HOME. Used to look into a ChatGPT run's conversation.
 */
export async function openCodexTerminal({ cwd, env = {}, args = [], title = 'Workboard ChatGPT' }) {
  if (process.platform !== 'win32') fail(501, 'Mở terminal tự động chỉ hỗ trợ Windows.');
  if (!fs.existsSync(cwd)) fail(400, 'Thư mục làm việc không còn tồn tại.');
  const codex = resolveCodex();
  if (codex.missing) fail(409, 'Chưa cài Codex CLI (ChatGPT).');
  const dir = path.join(HOME, 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `codex-${Date.now()}.cmd`);
  const quote = (value) => `"${String(value).replace(/"/g, '')}"`;
  const command = [quote(codex.cmd), ...codex.prefix.map(quote), ...args.map((a) => (/^[\w.\-]+$/.test(a) ? a : quote(a)))].join(' ');
  const vars = Object.entries(env)
    .filter(([key]) => /^[A-Z0-9_]+$/i.test(key))
    .map(([key, value]) => `set "${key}=${String(value).replace(/"/g, '')}"\r\n`)
    .join('');
  fs.writeFileSync(file, `@echo off\r\nchcp 65001 >nul\r\ntitle ${title.replace(/[&|<>^%]/g, ' ')}\r\n${vars}cd /d ${quote(cwd)}\r\n${command}\r\n`);
  await launchDetached(windowsExe('System32', 'cmd.exe'), ['/c', 'start', '', file], 'cửa sổ dòng lệnh');
}
