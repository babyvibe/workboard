// Put a Workboard icon on the Desktop and in the Start menu (Windows), or take them away.
// The icon opens Workboard without a console window: it starts the server in the
// background when needed and shows the board in a window of its own (launch.mjs).
//   node scripts/shortcuts.mjs            create or refresh the icon file, the launcher and both shortcuts
//   node scripts/shortcuts.mjs --remove   remove both shortcuts
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ICON = path.join(ROOT, 'public', 'workboard.ico');
const LAUNCHER = path.join(ROOT, 'Workboard.vbs');

if (process.platform !== 'win32') {
  console.log(`Lối tắt chỉ tạo được trên Windows. Trên máy này chạy: node "${path.join(ROOT, 'launch.mjs')}"`);
  process.exit(0);
}

// ---------------------------------------------------------------- the icon
// The board's own mark, as its browser tab has it (public/index.html), in units of a sixteenth of the icon:
// one dot that leads to two others, white on a dark rounded square.

const DOTS = [[4.6, 8], [11.4, 5], [11.4, 11]];
/** From the first dot to one of the two others, as a row of points. */
const arm = (y) =>
  Array.from({ length: 13 }, (_, i) => {
    const t = i / 12;
    const at = (a, b, c, d) => a * (1 - t) ** 3 + 3 * b * t * (1 - t) ** 2 + 3 * c * t ** 2 * (1 - t) + d * t ** 3;
    return [at(7.6, 9.2, 8.4, 10.2), at(8, 8, y, y)];
  });
const ARMS = [[[6, 8], ...arm(5)], arm(11)];
const within = (x, y, cx, cy, reach) => (x - cx) ** 2 + (y - cy) ** 2 <= reach * reach;
const alongLine = (x, y, points, reach) => {
  for (let i = 1; i < points.length; i += 1) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    const t = Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
    if (within(x, y, ax + t * (bx - ax), ay + t * (by - ay), reach)) return true;
  }
  return false;
};
const inMark = (x, y) => x > 3 && x < 13 && y > 3 && y < 13 && (DOTS.some(([cx, cy]) => within(x, y, cx, cy, 1.5)) || ARMS.some((points) => alongLine(x, y, points, 0.7)));
const inRound = (x, y) => within(x, y, Math.min(Math.max(x, 4.5), 11.5), Math.min(Math.max(y, 4.5), 11.5), 4.5);

function draw(size) {
  const px = Buffer.alloc(size * size * 4);
  const unit = size / 16;
  const sub = 4; // samples per pixel edge, for smooth outlines
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let j = 0; j < sub; j += 1) {
        for (let i = 0; i < sub; i += 1) {
          const sx = (x + (i + 0.5) / sub) / unit;
          const sy = (y + (j + 0.5) / sub) / unit;
          if (!inRound(sx, sy)) continue;
          const c = inMark(sx, sy) ? [255, 255, 255] : [0x18, 0x18, 0x18];
          r += c[0];
          g += c[1];
          b += c[2];
          a += 1;
        }
      }
      const at = (y * size + x) * 4;
      if (a) {
        px[at] = Math.round(r / a);
        px[at + 1] = Math.round(g / a);
        px[at + 2] = Math.round(b / a);
        px[at + 3] = Math.round((a / (sub * sub)) * 255);
      }
    }
  }
  return px;
}

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}
function png(size, px) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y += 1) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
/** A small size as a plain bitmap: every part of Windows can draw those. */
function bmp(size, px) {
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0);
  head.writeInt32LE(size, 4);
  head.writeInt32LE(size * 2, 8); // image plus mask
  head.writeUInt16LE(1, 12);
  head.writeUInt16LE(32, 14);
  const body = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const from = ((size - 1 - y) * size + x) * 4; // rows run bottom-up
      const to = (y * size + x) * 4;
      body[to] = px[from + 2];
      body[to + 1] = px[from + 1];
      body[to + 2] = px[from];
      body[to + 3] = px[from + 3];
    }
  }
  const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size); // all zero: the alpha channel decides
  return Buffer.concat([head, body, mask]);
}
function ico() {
  const images = [256, 48, 32, 16].map((size) => ({ size, data: size === 256 ? png(size, draw(size)) : bmp(size, draw(size)) }));
  const dir = Buffer.alloc(6 + images.length * 16);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(images.length, 4);
  let offset = dir.length;
  images.forEach(({ size, data }, index) => {
    const at = 6 + index * 16;
    dir[at] = size === 256 ? 0 : size;
    dir[at + 1] = size === 256 ? 0 : size;
    dir.writeUInt16LE(1, at + 4);
    dir.writeUInt16LE(32, at + 6);
    dir.writeUInt32LE(data.length, at + 8);
    dir.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([dir, ...images.map((image) => image.data)]);
}

// ---------------------------------------------------------------- shortcuts

const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).trim();
const quoted = (text) => `'${String(text).replace(/'/g, "''")}'`;
const FOLDERS = `@([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))`;

if (process.argv.includes('--remove')) {
  const gone = ps(`foreach ($dir in ${FOLDERS}) { $f = Join-Path $dir 'Workboard.lnk'; if (Test-Path $f) { Remove-Item $f; Write-Output $f } }`);
  console.log(gone ? `Đã gỡ:\n${gone}` : 'Không có lối tắt nào để gỡ.');
  process.exit(0);
}

fs.writeFileSync(ICON, ico());
// wscript runs the launcher with no window at all; node on its own would flash a console.
// UTF-16 is the only encoding it reads that has every letter, for the message and for the folder's own name.
fs.writeFileSync(
  LAUNCHER,
  `\ufeff${[
    "' Opens Workboard with no console window: starts the server in the background when it is not running,",
    "' then shows the board in a window of its own. Made by scripts/shortcuts.mjs.",
    'Set shell = CreateObject("WScript.Shell")',
    `shell.CurrentDirectory = "${ROOT}"`,
    `If shell.Run("""${process.execPath}"" ""${path.join(ROOT, 'launch.mjs')}""", 0, True) <> 0 Then`,
    `  MsgBox "Không mở được Workboard. Chạy tệp start.cmd trong thư mục này để xem lý do:" & vbCrLf & "${ROOT}", 48, "Workboard"`,
    'End If',
    '',
  ].join('\r\n')}`,
  'utf16le',
);
const made = ps(
  [
    '$ws = New-Object -ComObject WScript.Shell',
    `foreach ($dir in ${FOLDERS}) {`,
    "  $s = $ws.CreateShortcut((Join-Path $dir 'Workboard.lnk'))",
    "  $s.TargetPath = (Join-Path $env:WINDIR 'System32\\wscript.exe')",
    `  $s.Arguments = ${quoted(`"${LAUNCHER}"`)}`,
    `  $s.WorkingDirectory = ${quoted(ROOT)}`,
    `  $s.IconLocation = ${quoted(`${ICON},0`)}`,
    "  $s.Description = 'Workboard'",
    '  $s.Save()',
    '  Write-Output $s.FullName',
    '}',
  ].join('\n'),
);
console.log(`Biểu tượng: ${ICON}\nTrình mở: ${LAUNCHER}\nLối tắt:\n${made}`);
