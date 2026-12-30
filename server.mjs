// Workboard: one board for a team of coding agents (Claude, Google, ChatGPT and DeepSeek).
// Run with `node server.mjs` (add --open to open the board in the browser).
import { nodeFault } from './src/env.mjs';
import { spawn } from 'node:child_process';
import { portTaken, standing, unmark, upAlready } from './src/running.mjs';
import { windowsExe } from './src/util.mjs';

function show(url) {
  if (!process.argv.includes('--open')) return;
  const [cmd, args] = process.platform === 'win32' ? [windowsExe('System32', 'cmd.exe'), ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  // A browser that cannot be opened is no reason to stop the server.
  child.on('error', (error) => console.error(`Không mở được trình duyệt (${error.message}). Hãy mở ${url}`));
  child.unref();
}

async function start() {
  // Loaded only now: these read the data folder, and write to it, as they load.
  const { startServer } = await import('./src/app.mjs');
  const { shutdown } = await import('./src/dispatcher.mjs');
  const { resolveCli } = await import('./src/cli.mjs');
  const { HOME } = await import('./src/paths.mjs');
  const { bus, flushStore } = await import('./src/store.mjs');

  const app = await startServer();
  console.log(`Workboard đang chạy: ${app.url}`);
  console.log(`Claude CLI: ${resolveCli().display}`);
  console.log(`Dữ liệu: ${HOME}`);
  if (nodeFault()) console.log(nodeFault());
  console.log('Đóng cửa sổ này hoặc bấm Ctrl+C để dừng.');
  show(app.url);

  const quit = () => {
    shutdown();
    flushStore();
    setTimeout(() => {
      unmark(HOME, app.port);
      process.exit(0);
    }, 300);
  };
  const signals = process.platform === 'win32' ? ['SIGINT', 'SIGTERM', 'SIGBREAK'] : ['SIGINT', 'SIGTERM'];
  for (const signal of signals) process.on(signal, quit);
  // Asked to stop from the board or the launcher (the server may have no window of its own to close).
  bus.on('quit', quit);
}

const now = await standing();
if (now.up) {
  console.log(upAlready(now));
  show(now.url);
} else if (now.stranger) {
  console.error(portTaken(now.port));
  process.exitCode = 1;
} else {
  try {
    await start();
  } catch (error) {
    // Out at once: what was loaded must not be saved by a server that is not going to run.
    if (error.code === 'EADDRINUSE') console.error(`Cổng ${error.port} đang bận. Chọn cổng khác bằng dòng WORKBOARD_PORT trong tệp .env (xem .env.example), hoặc tắt chương trình đang dùng nó.`);
    else console.error('Không khởi động được Workboard:', error.message);
    process.exit(1);
  }
}
