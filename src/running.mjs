// Which board is up on this copy's data folder, and at which address. Asked before anything that reads that
// folder is loaded: two servers on one folder would each write their own memory over the other's.
import './env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const homeOf = () => process.env.WORKBOARD_HOME || path.join(os.homedir(), '.workboard');
/** Holds the port of the server on this folder while it is up, for when this copy has been given another port since. */
const markOf = (home) => path.join(home, 'server.json');

function read(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** One folder under two names (another case, a short name, a link) is still one folder. */
function same(a, b) {
  const real = (dir) => {
    try {
      return fs.realpathSync.native(dir);
    } catch {
      return path.resolve(dir);
    }
  };
  return path.relative(real(a), real(b)) === '';
}

/** The port this copy takes: the environment or .env, else its settings, else 7790. */
const portOf = () => Number(process.env.WORKBOARD_PORT) || Number(read(path.join(homeOf(), 'settings.json'))?.server?.port) || 7790;
const urlOf = (port) => `http://127.0.0.1:${port}`;

/** What the Workboard on a port says of itself; null when none answers there. */
async function ask(port) {
  try {
    const res = await fetch(`${urlOf(port)}/api/health`, { signal: AbortSignal.timeout(1500) });
    const data = await res.json();
    return res.ok && data.app === 'workboard' ? data : null;
  } catch {
    return null;
  }
}

/**
 * Where this copy stands: { port, url, up, moved, stranger }.
 * `up` is what its running board says of itself, `moved` when that board has another port than this copy would
 * take now, `stranger` is a Workboard on this copy's port that keeps its data elsewhere.
 */
export async function standing() {
  // An earlier version does not say where it keeps its data, and is taken for this copy's own.
  const mine = (board) => !board.home || same(board.home, homeOf());
  const port = portOf();
  const here = await ask(port);
  if (here && mine(here)) return { port, url: urlOf(port), up: here };
  const marked = Number(read(markOf(homeOf()))?.port);
  const there = marked && marked !== port ? await ask(marked) : null;
  if (there && mine(there)) return { port: marked, url: urlOf(marked), up: there, moved: true };
  return { port, url: urlOf(port), stranger: here };
}

/** For the terminal: there is nothing to start, and why. */
export const upAlready = ({ url, moved }) =>
  moved
    ? `Workboard đang chạy sẵn trên thư mục dữ liệu này: ${url}\nMuốn chuyển nó sang cổng ${portOf()} thì tắt nó rồi mở lại. Muốn chạy hai bản cùng lúc thì đặt thêm WORKBOARD_HOME riêng cho bản này trong tệp .env.`
    : `Workboard đang chạy sẵn: ${url}`;
export const portTaken = (port) => `Cổng ${port} đang được một Workboard khác dùng, với thư mục dữ liệu khác. Đặt WORKBOARD_PORT riêng cho bản này trong tệp .env (xem .env.example).`;

export function mark(home, port) {
  try {
    fs.writeFileSync(markOf(home), JSON.stringify({ port }));
  } catch (error) {
    console.error(`[workboard] server.json: ${error.message}`);
  }
}
export function unmark(home, port) {
  if (read(markOf(home))?.port === port) fs.rmSync(markOf(home), { force: true });
}
