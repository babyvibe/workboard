// What has to be known before anything else of Workboard loads: which data folder and which port this copy
// uses. A file named .env in the app folder may say so (see .env.example); what the environment already
// says comes first. Every way to start or reach the server loads this, so they all mean the same board.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import util from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// An older Node would stop further on, with an error that does not say what is wrong.
if (Number.parseInt(process.versions.node, 10) < 22) {
  console.error(`Workboard cần Node.js từ bản 22, máy này đang chạy bản ${process.versions.node}. Cài bản mới ở https://nodejs.org rồi chạy lại.`);
  process.exit(1);
}

/**
 * Node 24.0 to 24.15 on Windows ends without a word now and then, while it opens a connection
 * (nodejs/node#63620). Nothing here can prevent that, so the board says what does.
 */
export const nodeFault = (version = process.versions.node, platform = process.platform) =>
  platform === 'win32' && /^24\.(?:\d|1[0-5])\./.test(version) ? `Node.js ${version} trên Windows có lỗi làm chương trình thỉnh thoảng tắt đột ngột, kể cả Workboard. Cập nhật Node.js lên từ bản 24.16 rồi mở lại.` : null;

// Tests and the demo name their own folder and port, and must never meet the user's.
if (!process.env.NODE_TEST_CONTEXT && !process.env.WORKBOARD_DEMO) {
  let text = '';
  try {
    text = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
  } catch {}
  for (const [key, value] of Object.entries(util.parseEnv(text))) {
    if (!key.startsWith('WORKBOARD_') || !value || process.env[key] !== undefined) continue;
    process.env[key] = /^~[\\/]/.test(value) ? path.join(os.homedir(), value.slice(2)) : value;
  }
}
// One folder for every way to start this copy, not another one for each folder it is started from.
if (process.env.WORKBOARD_HOME) process.env.WORKBOARD_HOME = path.resolve(ROOT, process.env.WORKBOARD_HOME);
