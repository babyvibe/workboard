// The made-up projects and requests of the demo board. Everything here is invented: the shop, the
// notes app, the people, the numbers. The agents are stand-ins that follow the steps written below.

// How long the work that is "still running" goes on before it finishes by itself.
const HOLD = Number(process.env.DEMO_HOLD || 600_000);

const read = (file) => ({ name: 'read', arg: file });
const grep = (text, out) => ({ name: 'grep', arg: text, out });
const run = (command, out) => ({ name: 'run', arg: command, out });
const say = (text) => ({ name: 'say', arg: text });
const todo = (done, ...items) => ({ name: 'todo', arg: `${done}|${items.join(';')}` });
const write = (file, content) => ({ name: 'write', arg: `${file}|${content}` });
const wait = (ms) => ({ name: 'wait', arg: String(ms) });
/** A command that has to be approved on the board. */
const asked = (command) => ({ name: 'bash', arg: command });
const question = (text) => ({ name: 'ask', arg: text });

const PASSED = '# tests 6\n# pass 6\n# fail 0';
/** Steps with time between them, so work that is "still running" can be watched going on. */
const along = (ms, ...steps) => steps.flatMap((step) => [step, wait(ms / steps.length)]);
/** The same list of an agent's own, further along each time. */
const plan = (...items) => (done) => todo(done, ...items);

const COUPON_LIST = plan('Viết apMa theo quy tắc đã chốt', 'Dùng apMa trong tongTien', 'Tính thuế trên tiền sau giảm', 'Chạy npm test', 'Thử các đơn dễ lệch tiền');
const RULE_LIST = plan('Đọc cách tính tiền hiện tại', 'Chọn thứ tự giảm giá, thuế, phí giao', 'Liệt kê các mã không dùng được', 'Ghi lại quy tắc');
const STORE_LIST = plan('Tạo tệp mã mẫu', 'Viết hàm tìm mã', 'Chạy test giỏ hàng');
const ROUND_LIST = plan('Tìm phép làm tròn gây lệch', 'Sửa cách tính thuế', 'Thêm test cho đơn nhiều món', 'Chạy npm test');

// ---------------------------------------------------------------- the shop

const CART = `// Giỏ hàng: các món, số lượng và tiền hàng.
export const tienHang = (gio) => gio.reduce((tong, mon) => tong + mon.gia * mon.soLuong, 0);

export function themMon(gio, mon) {
  const daCo = gio.some((m) => m.ma === mon.ma);
  if (daCo) return gio.map((m) => (m.ma === mon.ma ? { ...m, soLuong: m.soLuong + 1 } : m));
  return [...gio, { ...mon, soLuong: 1 }];
}
`;

const CHECKOUT = `import { tienHang } from './gio-hang.js';

// Thuế làm tròn theo từng món nên tổng có thể lệch vài đồng.
export function tongTien(gio, { phiGiao = 30000, thue = 0.08 } = {}) {
  const hang = tienHang(gio);
  const tienThue = gio.reduce((t, m) => t + Math.round(m.gia * thue) * m.soLuong, 0);
  return { hang, tienThue, phiGiao, tong: hang + tienThue + phiGiao };
}
`;

const CHECKOUT_FIXED = `import { tienHang } from './gio-hang.js';

/** Tiền phải trả của một đơn. Mọi số là đồng, nguyên; thuế làm tròn một lần trên cả đơn. */
export function tongTien(gio, { phiGiao = 30000, thue = 0.08 } = {}) {
  const hang = tienHang(gio);
  const tienThue = Math.round(hang * thue);
  return { hang, tienThue, phiGiao, tong: hang + tienThue + phiGiao };
}
`;

const CHECKOUT_COUPON = `import { tienHang } from './gio-hang.js';
import { apMa } from './ma-giam-gia.js';

/** Tiền phải trả của một đơn. Mọi số là đồng, nguyên; thuế tính trên tiền hàng sau khi giảm. */
export function tongTien(gio, { phiGiao = 30000, thue = 0.08, ma = null, luc = new Date() } = {}) {
  const hang = tienHang(gio);
  const { giam, loi } = ma ? apMa(ma, hang, luc) : { giam: 0, loi: null };
  const tienThue = Math.round((hang - giam) * thue);
  return { hang, giam, loi, tienThue, phiGiao, tong: hang - giam + tienThue + phiGiao };
}
`;

const COUPON = `// Mã giảm giá: theo phần trăm (có mức trần) hoặc một số tiền cố định.
const tien = (n) => \`\${n.toLocaleString('vi-VN')}đ\`;

/**
 * Số tiền được giảm khi áp mã vào đơn.
 * @returns {{ giam: number, loi: string | null }} Mã không dùng được thì giảm 0 và nói rõ lý do.
 */
export function apMa(ma, tienHang, luc = new Date()) {
  const khong = (loi) => ({ giam: 0, loi });
  if (ma.hetHan && luc > new Date(ma.hetHan)) return khong('Mã đã hết hạn');
  if (ma.toiThieu && tienHang < ma.toiThieu) return khong(\`Đơn từ \${tien(ma.toiThieu)} mới dùng được mã này\`);

  const giam = ma.kieu === 'phan-tram' ? Math.round((tienHang * ma.giaTri) / 100) : ma.giaTri;
  // Không giảm quá mức trần, và không bao giờ quá tiền hàng.
  return { giam: Math.min(giam, ma.toiDa ?? Infinity, tienHang), loi: null };
}
`;

const COUPON_STORE = `import fs from 'node:fs';

const TEP = new URL('../data/ma-giam-gia.json', import.meta.url);

/** Tìm mã khách nhập, không phân biệt hoa thường và khoảng trắng thừa. */
export function timMa(nhap) {
  const can = String(nhap || '').trim().toUpperCase();
  return JSON.parse(fs.readFileSync(TEP, 'utf8')).find((ma) => ma.ma === can) || null;
}
`;

const COUPON_DATA = `[
  { "ma": "CHAO10", "kieu": "phan-tram", "giaTri": 10, "toiDa": 50000, "hetHan": "2027-01-31" },
  { "ma": "FREESHIP", "kieu": "so-tien", "giaTri": 30000, "toiThieu": 200000, "hetHan": "2027-03-01" }
]
`;

const COUPON_TEST = `import assert from 'node:assert/strict';
import test from 'node:test';
import { apMa } from '../src/ma-giam-gia.js';
import { tongTien } from '../src/thanh-toan.js';

const chao10 = { kieu: 'phan-tram', giaTri: 10, toiDa: 50000, hetHan: '2027-01-31' };
const luc = new Date('2026-12-26');

test('giảm theo phần trăm, không quá mức trần', () => {
  assert.equal(apMa(chao10, 300000, luc).giam, 30000);
  assert.equal(apMa(chao10, 900000, luc).giam, 50000);
});

test('mã hết hạn thì không giảm và nói rõ lý do', () => {
  assert.deepEqual(apMa(chao10, 300000, new Date('2027-02-01')), { giam: 0, loi: 'Mã đã hết hạn' });
});

test('không bao giờ giảm quá tiền hàng', () => {
  const gio = [{ ma: 'ao', gia: 20000, soLuong: 1 }];
  assert.equal(tongTien(gio, { ma: { kieu: 'so-tien', giaTri: 30000 }, luc }).giam, 20000);
});
`;

const CART_PAGE = `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="utf-8" />
    <title>Giỏ hàng</title>
  </head>
  <body>
    <h1>Giỏ hàng</h1>
    <ul id="mon"></ul>
    <p>Tổng tiền: <strong id="tong">0đ</strong></p>
    <button id="dat">Đặt hàng</button>
  </body>
</html>
`;

const CART_PAGE_COUPON = `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="utf-8" />
    <title>Giỏ hàng</title>
  </head>
  <body>
    <h1>Giỏ hàng</h1>
    <ul id="mon"></ul>
    <form id="nhap-ma">
      <label for="ma">Mã giảm giá</label>
      <input id="ma" name="ma" autocomplete="off" placeholder="Ví dụ CHAO10" />
      <button>Áp dụng</button>
      <p id="loi-ma" role="alert" hidden></p>
    </form>
    <p>Đã giảm: <span id="giam">0đ</span></p>
    <p>Tổng tiền: <strong id="tong">0đ</strong></p>
    <button id="dat">Đặt hàng</button>
  </body>
</html>
`;

const STOCK = `// Tồn kho theo mã hàng.
export const conHang = (kho, ma) => (kho[ma]?.ton ?? 0) > 0;

export const xuatKho = (kho, ma, soLuong) => ({ ...kho, [ma]: { ...kho[ma], ton: kho[ma].ton - soLuong } });
`;

const STOCK_ALERT = `${STOCK}
/** Hàng đã xuống tới mức tối thiểu. Mặt hàng chưa đặt mức thì dùng mức chung. */
export const sapHet = (kho, mucChung = 5) =>
  Object.entries(kho)
    .filter(([, hang]) => hang.ton <= (hang.toiThieu ?? mucChung))
    .map(([ma, hang]) => ({ ma, ton: hang.ton, toiThieu: hang.toiThieu ?? mucChung }));
`;

const RESTOCK = `import { sapHet } from './kho.js';

/** Danh sách cần nhập: món thiếu nhiều nhất đứng đầu, nhập đủ gấp đôi mức tối thiểu. */
export const canNhap = (kho) =>
  sapHet(kho)
    .map((hang) => ({ ...hang, nhap: hang.toiThieu * 2 - hang.ton }))
    .sort((a, b) => b.nhap - a.nhap);
`;

const STOCK_TEST = `import assert from 'node:assert/strict';
import test from 'node:test';
import { sapHet } from '../src/kho.js';
import { canNhap } from '../src/nhap-hang.js';

const kho = { ao: { ton: 2, toiThieu: 10 }, quan: { ton: 40 }, mu: { ton: 5 } };

test('hàng ở đúng mức tối thiểu cũng được tính là sắp hết', () => {
  assert.deepEqual(sapHet(kho).map((h) => h.ma), ['ao', 'mu']);
});

test('món thiếu nhiều nhất đứng đầu danh sách nhập', () => {
  assert.deepEqual(canNhap(kho).map((h) => [h.ma, h.nhap]), [['ao', 18], ['mu', 5]]);
});
`;

const ROUND_TEST = `import assert from 'node:assert/strict';
import test from 'node:test';
import { tongTien } from '../src/thanh-toan.js';

test('thuế làm tròn một lần trên cả đơn, không theo từng món', () => {
  const gio = [{ ma: 'but', gia: 3333, soLuong: 3 }];
  assert.equal(tongTien(gio, { phiGiao: 0 }).tienThue, 800);
});
`;

const CART_TEST = `import assert from 'node:assert/strict';
import test from 'node:test';
import { themMon, tienHang } from '../src/gio-hang.js';

test('thêm lại một món thì tăng số lượng', () => {
  const ao = { ma: 'ao', gia: 120000 };
  const gio = themMon(themMon([], ao), ao);
  assert.equal(gio.length, 1);
  assert.equal(tienHang(gio), 240000);
});
`;

// ---------------------------------------------------------------- the notes app

const SEARCH = `// Tìm trong tiêu đề và nội dung ghi chú.
export const tim = (ghiChu, tu) =>
  ghiChu.filter((g) => \`\${g.tieuDe} \${g.noiDung}\`.toLowerCase().includes(tu.toLowerCase()));
`;

const SEARCH_PLAIN = `/** Chữ thường, không dấu: "Đi chợ" thành "di cho". */
export const boDau = (chu) =>
  chu.normalize('NFD').replace(/\\p{Diacritic}/gu, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

/** Tìm trong tiêu đề và nội dung ghi chú, gõ có dấu hay không đều ra. */
export const tim = (ghiChu, tu) => {
  const can = boDau(tu);
  return ghiChu.filter((g) => boDau(\`\${g.tieuDe} \${g.noiDung}\`).includes(can));
};
`;

const SYNC = `// Gửi các thay đổi đang chờ lên máy chủ.
export async function dongBo(hangDoi, gui) {
  for (const thayDoi of hangDoi) await gui(thayDoi);
  return [];
}
`;

const SYNC_RETRY = `const nghi = (ms) => new Promise((xong) => setTimeout(xong, ms));

/**
 * Gửi các thay đổi đang chờ lên máy chủ. Mất mạng giữa chừng thì giữ lại phần chưa gửi,
 * thử lại sau 1, 2, 4 giây rồi trả về những gì vẫn còn chờ.
 */
export async function dongBo(hangDoi, gui, { lan = 3, cho = 1000 } = {}) {
  const conLai = [...hangDoi];
  for (let thu = 0; conLai.length && thu <= lan; thu += 1) {
    try {
      while (conLai.length) {
        await gui(conLai[0]);
        conLai.shift();
      }
    } catch {
      if (thu < lan) await nghi(cho * 2 ** thu);
    }
  }
  return conLai;
}
`;

const pkg = (name) => `{
  "name": "${name}",
  "private": true,
  "type": "module",
  "scripts": { "test": "node --test" }
}
`;

export const projects = {
  shop: {
    folder: 'cua-hang',
    name: 'Cửa hàng online',
    checks: ['npm test'],
    files: {
      'package.json': pkg('cua-hang'),
      'README.md': '# Cửa hàng online\n\nTrang bán hàng nhỏ: giỏ hàng, thanh toán, kho.\n',
      'src/gio-hang.js': CART,
      'src/thanh-toan.js': CHECKOUT,
      'src/kho.js': STOCK,
      'trang/gio-hang.html': CART_PAGE,
      'tests/gio-hang.test.js': CART_TEST,
    },
  },
  notes: {
    folder: 'ghi-chu',
    name: 'App ghi chú',
    checks: ['npm test'],
    files: {
      'package.json': pkg('ghi-chu'),
      'src/tim-kiem.js': SEARCH,
      'src/dong-bo.js': SYNC,
      'tests/tim-kiem.test.js': `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { tim } from '../src/tim-kiem.js';\n\ntest('tìm theo tiêu đề', () => {\n  assert.equal(tim([{ tieuDe: 'Mua sữa', noiDung: '' }], 'sữa').length, 1);\n});\n`,
    },
  },
  site: {
    folder: 'trang-gioi-thieu',
    name: 'Trang giới thiệu',
    checks: [],
    files: {
      'index.html': '<!doctype html>\n<html lang="vi">\n  <head><meta charset="utf-8" /><title>Giới thiệu</title></head>\n  <body><h1>Cửa hàng nhỏ, giao nhanh trong ngày</h1></body>\n</html>\n',
      'styles.css': 'body { font: 16px/1.6 system-ui; margin: 0 auto; max-width: 60rem; }\n',
    },
  },
  api: {
    folder: 'api-don-hang',
    name: 'API đơn hàng',
    checks: ['npm test'],
    files: {
      'package.json': pkg('api-don-hang'),
      'src/hoa-don.js': "// Hoá đơn của từng đơn đã giao.\nexport const hoaDon = (don) => ({ ma: don.ma, ngay: don.ngay, tong: don.tong });\n",
      'tests/hoa-don.test.js': "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { hoaDon } from '../src/hoa-don.js';\n\ntest('giữ đúng tổng tiền', () => {\n  assert.equal(hoaDon({ ma: 'D1', ngay: '2026-12-01', tong: 250000 }).tong, 250000);\n});\n",
    },
  },
  bot: {
    folder: 'bot-nhac-lich',
    name: 'Bot nhắc lịch',
    checks: [],
    files: {
      'package.json': pkg('bot-nhac-lich'),
      'src/tra-loi.js': "export const traLoi = (cau) => (cau.includes('lịch') ? 'Hôm nay bạn có 2 lịch hẹn.' : 'Mình chưa hiểu ý bạn.');\n",
    },
  },
  charts: {
    folder: 'thu-vien-bieu-do',
    name: 'Thư viện biểu đồ',
    checks: [],
    files: {
      'package.json': pkg('thu-vien-bieu-do'),
      'src/truc.js': 'export const vach = (tu, den, soVach) => Array.from({ length: soVach + 1 }, (_, i) => tu + ((den - tu) * i) / soVach);\n',
    },
  },
};

/** Requests in the order they are given. `age` is how many minutes ago they are made to look. */
export const requests = [
  {
    key: 'rounding',
    project: 'shop',
    line: 'Giỏ hàng và thanh toán',
    age: 60 * 26,
    goal: 'Sửa lỗi làm tròn tiền khi thanh toán\nĐơn nhiều món thì tiền thuế lệch vài đồng so với hoá đơn. Tìm nguyên nhân, sửa và thêm test để không lặp lại.',
    until: ['done'],
    final: 'Thuế giờ làm tròn một lần trên cả đơn nên khớp với hoá đơn. Có test cho đơn nhiều món, `npm test` qua hết.',
    plan: {
      title: 'Sửa lỗi làm tròn tiền khi thanh toán',
      summary: 'Tìm chỗ làm tròn gây lệch, sửa một chỗ duy nhất ở `src/thanh-toan.js` và thêm test cho đơn nhiều món.',
      context: 'Tiền là số nguyên, đơn vị đồng. Kiểm tra bằng `npm test`.',
      tasks: [
        { key: 'tim-loi', title: 'Tìm chỗ làm tròn gây lệch', role: 'scout', tier: 'light', brief: 'Đọc src/thanh-toan.js và src/gio-hang.js, chỉ ra phép làm tròn nào làm tổng bị lệch.', dependsOn: [] },
        { key: 'sua', title: 'Làm tròn thuế một lần trên cả đơn', role: 'build', tier: 'medium', brief: 'Tính thuế trên tổng tiền hàng rồi mới làm tròn. Thêm test cho đơn nhiều món.', files: ['src/thanh-toan.js', 'tests/lam-tron.test.js'], dependsOn: ['tim-loi'], acceptance: 'npm test qua hết' },
      ],
    },
    tasks: {
      'Tìm chỗ làm tròn gây lệch': {
        steps: [
          read('package.json'),
          read('src/thanh-toan.js'),
          read('src/gio-hang.js'),
          run('rg -n "Math.round" src', 'src/thanh-toan.js:6:  const tienThue = gio.reduce((t, m) => t + Math.round(m.gia * thue) * m.soLuong, 0);'),
          say('Chỉ có một phép làm tròn trong cả dự án, nằm trong vòng cộng từng món. Thử tính tay một đơn để chắc.'),
          run('node -e "console.log(Math.round(3333 * 0.08) * 3, Math.round(9999 * 0.08))"', '801 800'),
        ],
        report: 'Lệch do `src/thanh-toan.js:6` làm tròn thuế theo từng món rồi mới nhân số lượng. Đơn 3 cây bút giá 3.333đ ra thuế 801đ, đúng phải là 800đ.',
      },
      'Làm tròn thuế một lần trên cả đơn': {
        steps: [
          ROUND_LIST(1),
          read('src/thanh-toan.js'),
          read('tests/gio-hang.test.js'),
          write('src/thanh-toan.js', CHECKOUT_FIXED),
          ROUND_LIST(2),
          say('Viết test bằng đúng đơn đã báo lỗi: ba cây bút giá 3.333đ.'),
          write('tests/lam-tron.test.js', ROUND_TEST),
          ROUND_LIST(3),
          run('npm test', '# tests 2\n# pass 2\n# fail 0'),
          ROUND_LIST(4),
        ],
        report: 'Thuế tính trên tổng tiền hàng rồi làm tròn một lần. Thêm `tests/lam-tron.test.js` với đơn 3 món. `npm test` qua 2/2.',
        check: 'Đúng yêu cầu: chỉ còn một phép làm tròn, test bắt được lỗi cũ.',
      },
    },
  },
  {
    key: 'stock',
    project: 'shop',
    line: 'Kho hàng',
    age: 190,
    handover: 'branch',
    goal: 'Cảnh báo khi hàng sắp hết\nMỗi mặt hàng có mức tồn tối thiểu riêng. Xuống tới mức đó thì báo sắp hết và gom vào danh sách cần nhập, món thiếu nhiều nhất đứng đầu.',
    until: ['review'],
    final: 'Đủ hai phần: báo hàng sắp hết theo mức riêng của từng món và danh sách cần nhập xếp theo lượng thiếu. Có test cho cả hai.',
    plan: {
      title: 'Cảnh báo khi hàng sắp hết',
      summary: 'Thêm mức tồn tối thiểu vào `src/kho.js`, rồi dựng danh sách cần nhập dựa trên đó. Test viết sau cùng.',
      context: 'Kho là một object theo mã hàng. Kiểm tra bằng `npm test`.',
      tasks: [
        { key: 'muc-toi-thieu', title: 'Mức tồn tối thiểu cho từng món', role: 'build', tier: 'medium', brief: 'Thêm hàm sapHet(kho, mucChung) vào src/kho.js.', files: ['src/kho.js'], dependsOn: [] },
        { key: 'danh-sach', title: 'Danh sách cần nhập hàng', role: 'build', tier: 'light', brief: 'Viết src/nhap-hang.js dựa trên sapHet.', files: ['src/nhap-hang.js'], dependsOn: ['muc-toi-thieu'] },
        { key: 'test', title: 'Viết test cho cảnh báo tồn kho', role: 'test', tier: 'medium', brief: 'Test hàng ở đúng mức tối thiểu và thứ tự danh sách nhập.', files: ['tests/kho.test.js'], dependsOn: ['danh-sach'] },
      ],
    },
    tasks: {
      'Mức tồn tối thiểu cho từng món': {
        steps: [read('README.md'), read('src/kho.js'), run('rg -n "conHang|xuatKho" src trang', 'src/kho.js:2\nsrc/kho.js:4'), say('Hai hàm sẵn có không đụng tới mức tối thiểu, nên chỉ cần thêm một hàm mới bên dưới.'), write('src/kho.js', STOCK_ALERT), run('node --check src/kho.js', 'ok')],
        report: 'Thêm `sapHet` vào `src/kho.js`. Món chưa đặt mức riêng thì dùng mức chung là 5.',
      },
      'Danh sách cần nhập hàng': {
        steps: [read('src/kho.js'), say('Lượng thiếu tính từ mức tối thiểu trừ đi tồn hiện tại, nên dùng luôn kết quả của sapHet.'), write('src/nhap-hang.js', RESTOCK), run('node --check src/nhap-hang.js', 'ok')],
        report: 'Viết `canNhap` trong `src/nhap-hang.js`: nhập đủ gấp đôi mức tối thiểu, món thiếu nhiều nhất đứng đầu.',
      },
      'Viết test cho cảnh báo tồn kho': {
        steps: [read('src/kho.js'), read('src/nhap-hang.js'), write('tests/kho.test.js', STOCK_TEST), run('npm test', '# tests 3\n# pass 3\n# fail 0'), say('Qua hết. Thử đổi tạm dấu <= thành < để chắc test bắt được lỗi: test đầu tiên hỏng đúng như mong đợi, đã đổi lại.')],
        report: 'Hai test: hàng ở đúng mức tối thiểu vẫn được báo, và thứ tự danh sách nhập. `npm test` qua hết.',
      },
    },
  },
  {
    key: 'sync',
    project: 'notes',
    line: 'Đồng bộ',
    age: 60 * 50,
    mode: 'single',
    tier: 'heavy',
    goal: 'Giữ lại ghi chú chưa gửi khi mất mạng\nĐang gửi mà mất mạng thì không được mất phần còn lại. Thử lại vài lần, lần sau lâu hơn lần trước.',
    until: ['done'],
    final: 'Phần chưa gửi được giữ lại và gửi tiếp khi có mạng.',
    tasks: {
      'Giữ lại ghi chú chưa gửi khi mất mạng': {
        steps: [read('package.json'), read('src/dong-bo.js'), run('rg -n "dongBo" src tests', 'src/dong-bo.js:2'), say('Hàm hiện tại trả về mảng rỗng kể cả khi gửi lỗi giữa chừng, nên phần sau bị mất.'), write('src/dong-bo.js', SYNC_RETRY), run('npm test', '# tests 1\n# pass 1\n# fail 0'), say('Thử ngắt mạng ở thay đổi thứ hai: phần còn lại vẫn nằm trong hàng đợi.')],
        report: '`dongBo` giờ chỉ bỏ một thay đổi khỏi hàng đợi sau khi gửi xong. Lỗi thì thử lại sau 1, 2, 4 giây và trả về phần vẫn còn chờ.',
        check: 'Đúng yêu cầu.',
      },
    },
  },
  {
    key: 'search',
    project: 'notes',
    line: 'Tìm kiếm',
    age: 34,
    goal: 'Tìm ghi chú không cần gõ dấu\nGõ "di cho" phải ra ghi chú "Đi chợ". Kết quả khớp tiêu đề đứng trước khớp nội dung.',
    until: ['attention'],
    plan: {
      title: 'Tìm ghi chú không cần gõ dấu',
      summary: 'Bỏ dấu ở cả từ khoá lẫn ghi chú trước khi so. Sau đó xếp lại kết quả theo chỗ khớp.',
      context: 'Mọi thứ nằm trong `src/tim-kiem.js`. Kiểm tra bằng `npm test`.',
      tasks: [
        { key: 'bo-dau', title: 'Bỏ dấu khi so khớp', role: 'build', tier: 'medium', brief: 'Thêm boDau và dùng nó trong tim.', files: ['src/tim-kiem.js'], dependsOn: [] },
        { key: 'xep-hang', title: 'Xếp kết quả theo chỗ khớp', role: 'build', tier: 'medium', assign: 'chatgpt:gpt-6.2-sol', brief: 'Khớp tiêu đề đứng trước khớp nội dung.', files: ['src/xep-hang.js'], dependsOn: ['bo-dau'] },
      ],
    },
    tasks: {
      'Bỏ dấu khi so khớp': {
        steps: [read('src/tim-kiem.js'), read('tests/tim-kiem.test.js'), say('Chữ "đ" không tách được dấu bằng cách chuẩn hoá, phải đổi riêng.'), write('src/tim-kiem.js', SEARCH_PLAIN), run('npm test', '# tests 1\n# pass 1\n# fail 0')],
        report: 'Thêm `boDau`, dùng cho cả từ khoá lẫn ghi chú. Chữ "đ" xử lý riêng vì không tách dấu được.',
      },
      'Xếp kết quả theo chỗ khớp': {
        steps: [read('src/tim-kiem.js'), read('tests/tim-kiem.test.js'), run('rg -n "tim\\(" src tests', 'tests/tim-kiem.test.js:6'), say('Khớp tiêu đề đứng trước khớp nội dung thì rõ rồi. Còn khi hai ghi chú cùng khớp tiêu đề thì yêu cầu chưa nói.'), question('Hai ghi chú cùng khớp tiêu đề thì cái nào đứng trước: mới sửa gần đây, hay khớp ngay đầu tiêu đề?')],
        report: 'Phần tách điểm khớp tiêu đề và nội dung đã rõ cách làm, còn một chỗ cần bạn chọn.',
      },
    },
  },
  {
    key: 'landing',
    project: 'site',
    line: 'Trang chủ',
    age: 12,
    autoStart: false,
    goal: 'Viết lại phần giới thiệu trên trang chủ\nNgắn hơn, nói rõ giao trong ngày và đổi trả 7 ngày. Có nút xem hàng ngay dưới tiêu đề.',
    until: ['planned'],
    plan: {
      title: 'Viết lại phần giới thiệu trên trang chủ',
      summary: 'Viết nội dung trước, dựng lại phần đầu trang theo nội dung đó, rồi kiểm tra trên điện thoại.',
      tasks: [
        { key: 'noi-dung', title: 'Viết nội dung phần đầu trang', role: 'docs', tier: 'light', brief: 'Một tiêu đề, một đoạn dưới 30 từ, một nút.', files: ['noi-dung.md'], dependsOn: [] },
        { key: 'dung', title: 'Dựng lại phần đầu trang', role: 'build', tier: 'medium', brief: 'Theo nội dung mới, nút nằm ngay dưới tiêu đề.', files: ['index.html', 'styles.css'], dependsOn: ['noi-dung'] },
        { key: 'soat', title: 'Xem lại trên màn hình nhỏ', role: 'review', tier: 'medium', brief: 'Mở ở 375px, kiểm tra chữ và nút.', dependsOn: ['dung'] },
      ],
    },
    tasks: {},
  },
  {
    key: 'invoices',
    project: 'api',
    line: 'Hoá đơn',
    age: 0,
    goal: 'Tải nhiều hoá đơn một lần\nChọn một tháng rồi tải về một tệp nén, bên trong mỗi đơn một hoá đơn. Tháng không có đơn thì nói rõ thay vì trả về tệp rỗng.',
    settle: ({ running }) => running >= 2,
    final: 'Tải được hoá đơn cả tháng trong một tệp nén. Tháng không có đơn trả về lời nhắn rõ ràng.',
    plan: {
      title: 'Tải nhiều hoá đơn một lần',
      summary: 'Gom hoá đơn theo tháng và tạo tệp nén làm song song, rồi nối hai phần lại bằng một đường gọi mới. Test viết sau cùng.',
      context: 'Một hoá đơn có mã, ngày và tổng tiền. Kiểm tra bằng `npm test`.',
      tasks: [
        { key: 'gom', title: 'Gom hoá đơn theo tháng', role: 'build', tier: 'medium', brief: 'Viết hoaDonTheoThang trong src/theo-thang.js.', files: ['src/theo-thang.js'], dependsOn: [] },
        { key: 'nen', title: 'Tạo tệp nén để tải về', role: 'build', tier: 'medium', assign: 'chatgpt:gpt-6.2-sol', brief: 'Viết tepNen trong src/tep-nen.js.', files: ['src/tep-nen.js'], dependsOn: [] },
        { key: 'duong-goi', title: 'Đường gọi tải hoá đơn cả tháng', role: 'build', tier: 'medium', brief: 'Nối hai phần trên, trả lời rõ khi tháng không có đơn.', files: ['src/tai-hoa-don.js'], dependsOn: ['gom', 'nen'] },
        { key: 'test', title: 'Test tải hoá đơn', role: 'test', tier: 'light', brief: 'Tháng có đơn, tháng không có đơn.', files: ['tests/tai-hoa-don.test.js'], dependsOn: ['duong-goi'] },
      ],
    },
    tasks: {
      'Gom hoá đơn theo tháng': {
        steps: [read('src/hoa-don.js'), write('src/theo-thang.js', "import { hoaDon } from './hoa-don.js';\n\nexport const hoaDonTheoThang = (don, thang) => don.filter((d) => d.ngay.startsWith(thang)).map(hoaDon);\n"), ...along(HOLD * 0.15, say('Đang thử với các đơn nằm ở ngày đầu và ngày cuối tháng.'), run('node --test tests/hoa-don.test.js', '# tests 1\n# pass 1\n# fail 0'), read('tests/hoa-don.test.js'))],
        report: 'Viết `hoaDonTheoThang` trong `src/theo-thang.js`, nhận tháng dạng `2026-12`.',
      },
      'Tạo tệp nén để tải về': {
        steps: [read('src/hoa-don.js'), write('src/tep-nen.js', "import { gzipSync } from 'node:zlib';\n\nexport const tepNen = (danhSach) => gzipSync(JSON.stringify(danhSach));\n"), ...along(HOLD * 0.35, say('Đang đo cỡ tệp với một tháng có 2.000 đơn.'), run('node do-co-tep.mjs', '2000 đơn: 118 KB, nén còn 9 KB'), say('Nén còn chưa tới một phần mười. Thử thêm một tháng không có đơn nào.'), run('node do-co-tep.mjs --trong', '0 đơn: 2 byte, nén ra 22 byte'))],
        report: 'Viết `tepNen` trong `src/tep-nen.js`, dùng thư viện có sẵn của Node.',
      },
      'Đường gọi tải hoá đơn cả tháng': {
        steps: [read('src/theo-thang.js'), read('src/tep-nen.js'), write('src/tai-hoa-don.js', "import { tepNen } from './tep-nen.js';\nimport { hoaDonTheoThang } from './theo-thang.js';\n\nexport function taiHoaDon(don, thang) {\n  const danhSach = hoaDonTheoThang(don, thang);\n  return danhSach.length ? { tep: tepNen(danhSach) } : { loi: `Tháng ${thang} chưa có đơn nào.` };\n}\n"), wait(HOLD * 0.25)],
        report: 'Thêm `taiHoaDon`: có đơn thì trả về tệp nén, không có thì trả về lời nhắn.',
      },
      'Test tải hoá đơn': {
        steps: [read('src/tai-hoa-don.js'), write('tests/tai-hoa-don.test.js', "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { taiHoaDon } from '../src/tai-hoa-don.js';\n\ntest('tháng không có đơn thì nói rõ', () => {\n  assert.match(taiHoaDon([], '2026-12').loi, /chưa có đơn/);\n});\n"), run('npm test', '# tests 2\n# pass 2\n# fail 0')],
        report: 'Hai trường hợp: tháng có đơn và tháng không có đơn. `npm test` qua hết.',
      },
    },
  },
  {
    key: 'smalltalk',
    project: 'bot',
    line: 'Trò chuyện',
    age: 0,
    mode: 'single',
    tier: 'light',
    goal: 'Trả lời khi người dùng cảm ơn hoặc chào tạm biệt',
    settle: ({ running }) => running >= 1,
    final: 'Bot đáp lại lời cảm ơn và lời chào tạm biệt.',
    tasks: {
      'Trả lời khi người dùng cảm ơn hoặc chào tạm biệt': {
        steps: [read('src/tra-loi.js'), say('Lời cảm ơn hay đi kèm một yêu cầu khác, nên chỉ đáp lại khi cả câu chỉ có lời cảm ơn.'), ...along(HOLD * 0.6, run('rg -n "traLoi" .', 'src/tra-loi.js:1'), say('Gom các cách nói cảm ơn thường gặp vào một danh sách ở đầu tệp.'), read('package.json'), say('Đang thử với những câu vừa cảm ơn vừa hỏi lịch.'))],
        report: 'Bot đáp lại lời cảm ơn và tạm biệt, không cắt ngang yêu cầu khác trong cùng câu.',
      },
    },
  },
  {
    key: 'coupon',
    project: 'shop',
    line: 'Giỏ hàng và thanh toán',
    after: 'rounding',
    age: 0,
    goal: 'Thêm mã giảm giá vào giỏ hàng\nKhách nhập mã ở trang giỏ hàng, tổng tiền đổi ngay. Có hai loại: giảm theo phần trăm (có mức trần) và giảm một số tiền cố định. Mã có hạn dùng và đơn tối thiểu. Mã sai thì nói rõ vì sao.',
    until: ['running', 'attention'],
    settle: ({ running, waiting }) => running >= 2 && waiting >= 1,
    final: 'Đủ hai loại mã, hạn dùng và đơn tối thiểu. Mã sai không làm đổi tiền và có lý do rõ ràng. `npm test` qua hết.',
    plan: {
      title: 'Thêm mã giảm giá vào giỏ hàng',
      summary: 'Chốt quy tắc mã và đọc luồng tính tiền trước. Sau đó ba phần làm song song: tính tiền, ô nhập mã, kho mã. Cuối cùng viết test và rà soát phần tiền.',
      context: 'Tiền là số nguyên, đơn vị đồng. Tổng tiền chỉ tính ở `src/thanh-toan.js`. Kiểm tra bằng `npm test`.',
      tasks: [
        { key: 'doc-luong', title: 'Đọc luồng tính tiền hiện tại', role: 'scout', tier: 'light', brief: 'Tổng tiền tính ở đâu, ai gọi, chỗ nào hợp để thêm mã giảm giá.', dependsOn: [] },
        { key: 'quy-tac', title: 'Chốt quy tắc mã giảm giá', role: 'design', tier: 'heavy', brief: 'Thứ tự tính giảm giá, thuế và phí giao; các trường hợp mã không dùng được.', dependsOn: [] },
        { key: 'tinh-tien', title: 'Tính lại tổng tiền khi có mã', role: 'build', tier: 'heavy', brief: 'Viết apMa trong src/ma-giam-gia.js và dùng nó trong tongTien, theo quy tắc đã chốt.', files: ['src/ma-giam-gia.js', 'src/thanh-toan.js'], dependsOn: ['doc-luong', 'quy-tac'], acceptance: 'npm test qua hết' },
        { key: 'o-nhap', title: 'Ô nhập mã ở trang giỏ hàng', role: 'build', tier: 'medium', brief: 'Thêm ô nhập, nút Áp dụng và dòng báo lỗi dưới ô.', files: ['trang/gio-hang.html'], dependsOn: ['quy-tac'] },
        { key: 'kho-ma', title: 'Lưu mã và hạn dùng', role: 'build', tier: 'medium', assign: 'deepseek:deepseek-flash', brief: 'Đọc mã từ data/ma-giam-gia.json, tìm không phân biệt hoa thường.', files: ['src/kho-ma.js', 'data/ma-giam-gia.json'], dependsOn: ['doc-luong'] },
        { key: 'viet-test', title: 'Viết test cho các trường hợp áp mã', role: 'test', tier: 'medium', brief: 'Mức trần, hết hạn, đơn tối thiểu, giảm quá tiền hàng.', files: ['tests/ma-giam-gia.test.js'], dependsOn: ['tinh-tien', 'kho-ma'] },
        { key: 'ra-soat', title: 'Rà soát phần tiền', role: 'review', tier: 'heavy', brief: 'Đọc lại mọi phép tính tiền, tìm trường hợp ra số âm hoặc lệch thuế.', dependsOn: ['viet-test', 'o-nhap'] },
      ],
    },
    tasks: {
      'Đọc luồng tính tiền hiện tại': {
        steps: [read('README.md'), read('src/gio-hang.js'), read('src/thanh-toan.js'), read('trang/gio-hang.html'), run('rg -n "tongTien" src trang tests', 'src/thanh-toan.js:4\ntests/lam-tron.test.js:3'), say('Trang giỏ hàng không gọi tongTien: số tiền trên trang đang ghi cứng.')],
        report: 'Tổng tiền chỉ tính ở `src/thanh-toan.js`, hàm `tongTien`. Trang giỏ hàng chưa gọi hàm này, đang ghi cứng 0đ. Chỗ hợp để thêm mã: trước khi tính thuế.',
      },
      'Chốt quy tắc mã giảm giá': {
        steps: [RULE_LIST(0), read('src/thanh-toan.js'), read('src/gio-hang.js'), grep('thue', 'src/thanh-toan.js:4'), RULE_LIST(1), say('Thuế nên tính trên tiền hàng sau khi giảm, khớp với cách ghi hoá đơn.'), RULE_LIST(2), say('Mã giảm số tiền cố định có thể lớn hơn tiền hàng. Cần chặn ở đúng tiền hàng, không để đơn ra số âm.'), RULE_LIST(4)],
        report: '- Giảm giá tính trên tiền hàng, trước thuế và phí giao.\n- Giảm theo phần trăm có mức trần; giảm số tiền cố định không vượt tiền hàng.\n- Mã hết hạn hoặc đơn chưa đủ mức thì giảm 0 và trả về lý do.\n- Mỗi đơn dùng một mã.',
      },
      'Tính lại tổng tiền khi có mã': {
        steps: [
          COUPON_LIST(0),
          read('src/thanh-toan.js'),
          read('src/gio-hang.js'),
          read('tests/lam-tron.test.js'),
          say('Đặt phần tính giảm giá vào tệp riêng để trang giỏ hàng gọi lại được, `tongTien` chỉ nhận kết quả.'),
          write('src/ma-giam-gia.js', COUPON),
          COUPON_LIST(1),
          run('node --check src/ma-giam-gia.js', 'ok'),
          write('src/thanh-toan.js', CHECKOUT_COUPON),
          COUPON_LIST(3),
          run('npm test', '# tests 2\n# pass 2\n# fail 0'),
          COUPON_LIST(4),
          say('Test cũ qua hết. Đang thử thêm các đơn có tiền hàng nhỏ hơn số tiền giảm.'),
          ...along(
            HOLD,
            run('node thu.mjs --hang 20000 --giam 30000', 'giảm 20.000đ, tổng 30.000đ'),
            run('node thu.mjs --hang 199999 --ma FREESHIP', 'lỗi: Đơn từ 200.000đ mới dùng được mã này'),
            say('Đơn 199.999đ bị từ chối đúng lý do. Thử tới mức trần của CHAO10.'),
            run('node thu.mjs --hang 500000 --ma CHAO10', 'giảm 50.000đ, thuế 36.000đ, tổng 516.000đ'),
            run('node thu.mjs --hang 900000 --ma CHAO10', 'giảm 50.000đ, thuế 68.000đ, tổng 948.000đ'),
            read('src/ma-giam-gia.js'),
            say('Mức trần đúng ở cả hai đơn. Còn lại các đơn có nhiều món giá lẻ, dễ lệch thuế nhất.'),
            run('node thu.mjs --ngau-nhien 500', '500 đơn: 0 đơn ra số âm, 0 đơn lệch thuế'),
          ),
        ],
        report: 'Viết `apMa` trong `src/ma-giam-gia.js`, `tongTien` nhận thêm `ma` và trả về `giam`, `loi`. Thuế tính trên tiền hàng sau khi giảm. Đơn không có mã ra đúng số cũ.',
        check: 'Đúng quy tắc đã chốt, đơn không có mã không đổi.',
      },
      'Ô nhập mã ở trang giỏ hàng': {
        steps: [
          read('trang/gio-hang.html'),
          read('src/gio-hang.js'),
          say('Trang chưa có tệp kiểu riêng. Giữ nguyên cách trình bày, chỉ thêm một nhóm ô nhập ngay trên dòng tổng tiền.'),
          write('trang/gio-hang.html', CART_PAGE_COUPON),
          ...along(HOLD * 0.8, say('Đang xem lại ở khổ 375px: nút Áp dụng phải nằm cùng hàng với ô nhập.'), run('rg -n "role=" trang', 'trang/gio-hang.html:16:      <p id="loi-ma" role="alert"></p>'), say('Dòng báo lỗi đọc được bằng trình đọc màn hình. Thử bấm Áp dụng khi ô còn trống.'), read('trang/gio-hang.html')),
        ],
        report: 'Thêm ô nhập mã, nút Áp dụng và dòng báo lỗi có `role="alert"` ngay dưới ô.',
      },
      'Lưu mã và hạn dùng': {
        steps: [STORE_LIST(0), read('src/gio-hang.js'), read('package.json'), write('data/ma-giam-gia.json', COUPON_DATA), STORE_LIST(1), say('Khách hay gõ mã bằng chữ thường và thừa khoảng trắng, nên chuẩn hoá trước khi tìm.'), write('src/kho-ma.js', COUPON_STORE), STORE_LIST(2), asked('node --test tests/gio-hang.test.js')],
        report: 'Mã nằm trong `data/ma-giam-gia.json`. `timMa` bỏ khoảng trắng thừa và không phân biệt hoa thường.',
      },
      'Viết test cho các trường hợp áp mã': {
        steps: [read('src/ma-giam-gia.js'), read('src/kho-ma.js'), read('tests/lam-tron.test.js'), write('tests/ma-giam-gia.test.js', COUPON_TEST), run('npm test', '# tests 5\n# pass 5\n# fail 0')],
        report: 'Ba test: mức trần, mã hết hạn, giảm quá tiền hàng. `npm test` qua 5/5.',
      },
      'Rà soát phần tiền': {
        steps: [read('src/ma-giam-gia.js'), read('src/thanh-toan.js'), run('npm test', PASSED)],
        report: 'Không có trường hợp nào ra số âm. Thuế khớp với cách ghi hoá đơn. Một điểm để ý: phí giao chưa được miễn khi dùng mã FREESHIP, mã này đang trừ vào tiền hàng.',
      },
    },
  },
];

/** Sessions Claude Code "already has" for the shop, as it keeps them on a machine. */
export const sessions = [
  { title: 'Thiết kế lại trang giỏ hàng', first: 'Xem giúp trang giỏ hàng', last: 'Đưa nút đặt hàng lên trên cho màn hình nhỏ', model: 'claude-sonnet-5-6', context: 86_000, entry: 'claude-desktop', agoMin: 95 },
  { title: 'Đồng bộ tồn kho với kho hàng', first: 'Đồng bộ tồn kho', last: 'Chạy lại test sau khi sửa', model: 'claude-opus-5-6', context: 212_000, entry: 'claude-desktop', agoMin: 60 * 26 },
  { title: 'Tìm chỗ tải ảnh chậm', first: 'Trang sản phẩm tải chậm', last: 'Đổi sang ảnh webp', model: 'claude-haiku-5-5', context: 23_500, entry: 'cli', agoMin: 60 * 24 * 3 },
];
