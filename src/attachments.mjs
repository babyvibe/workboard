// Files the user attaches to a request: screenshots, logs, documents.
//
// An upload first lands in an inbox, because the request it belongs to does not exist
// yet. When the request is given, its files move into the mission's own folder, and
// every run of that mission is allowed to read that folder (the CLI's --add-dir).
// The agents get the absolute paths and open the files with their Read tool, the
// same way they open any other file, images included.
import fs from 'node:fs';
import path from 'node:path';
import { paths } from './paths.mjs';
import { renameRetry, uid } from './util.mjs';

const INBOX = path.join(paths.attachments, '_inbox');
export const MAX_UPLOAD = 20 * 1024 * 1024;
const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const ID = /^at_[a-z0-9]{6,24}$/;

const safeName = (name) => {
  const base = path.basename(String(name || '').replace(/\\/g, '/')).replace(/[^\p{L}\p{N}._ ()-]/gu, '_').replace(/^\.+/, '').slice(-90).trim();
  return base || 'tep-dinh-kem';
};

/** Keep an uploaded file until the request it belongs to is given. */
export function saveUpload(name, buffer) {
  const id = uid('at');
  const dir = path.join(INBOX, id);
  const file = safeName(name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), buffer);
  return { id, name: file, size: buffer.length, image: IMAGE.test(file) };
}

function inboxFile(id) {
  if (!ID.test(String(id))) return null;
  const dir = path.join(INBOX, id);
  try {
    const [name] = fs.readdirSync(dir);
    return name ? { dir, name, path: path.join(dir, name) } : null;
  } catch {
    return null;
  }
}

export const missionDir = (missionId) => path.join(paths.attachments, missionId);

/** Move uploads into a mission's folder. Unknown ids are skipped: the upload may have been swept. */
export function claim(ids, missionId) {
  const out = [];
  const dir = missionDir(missionId);
  for (const id of Array.isArray(ids) ? ids.slice(0, 12) : []) {
    const found = inboxFile(id);
    if (!found) continue;
    fs.mkdirSync(dir, { recursive: true });
    let name = found.name;
    for (let n = 2; fs.existsSync(path.join(dir, name)); n += 1) {
      const ext = path.extname(found.name);
      name = `${path.basename(found.name, ext)}-${n}${ext}`;
    }
    const target = path.join(dir, name);
    // A file written moments ago is often still open in the antivirus scanner.
    renameRetry(found.path, target);
    fs.rmSync(found.dir, { recursive: true, force: true });
    out.push({ id, name, path: target, size: fs.statSync(target).size, image: IMAGE.test(name) });
  }
  return out;
}

/** The file behind an attachment id, wherever it is now. `known` are attachments already claimed by missions. */
export function locate(id, known = []) {
  const hit = known.find((a) => a.id === id);
  if (hit && fs.existsSync(hit.path)) return hit.path;
  return inboxFile(id)?.path || null;
}

export function dropMission(missionId) {
  fs.rmSync(missionDir(missionId), { recursive: true, force: true });
}

/** Uploads nobody sent within a day are only clutter. */
export function sweepInbox() {
  try {
    for (const id of fs.readdirSync(INBOX)) {
      const dir = path.join(INBOX, id);
      if (Date.now() - fs.statSync(dir).mtimeMs > 24 * 3600_000) fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {}
}

const size = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export const ATTACH_MARK = '# Attached by the user';

/** What the agents are told about the attached files. Appended to the message they came with. */
export function describe(files) {
  if (!files?.length) return '';
  const lines = files.map((f) => `- ${f.path} (${f.image ? 'image, ' : ''}${size(f.size)})`);
  const images = files.some((f) => f.image)
    ? '\nImages are screenshots or mock-ups to look at. If Read answers "[Unsupported Image]" you cannot see images: do not try again, work from the text and say so in your report.'
    : '';
  return `\n\n${ATTACH_MARK}\nOpen these with the Read tool (absolute paths), only when your work needs them.\n${lines.join('\n')}${images}`;
}
