// Two weeks of finished work for the demo board, so its charts have something to show. None of it ever ran:
// requests, tasks and runs are written straight into the store, in the shape the board keeps them.
import fs from 'node:fs';
import path from 'node:path';
import { deepseekCost } from '../src/providers.mjs';
import * as store from '../src/store.mjs';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// By chance, but the same chance at every start.
const dice = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const rand = dice(20261226);
const between = (a, b) => a + (b - a) * rand();
const pick = (list) => list[Math.floor(rand() * list.length)];
const weighted = (weights) => {
  let at = rand() * weights.reduce((sum, w) => sum + w, 0);
  return weights.findIndex((w) => (at -= w) <= 0);
};
const iso = (t) => new Date(t).toISOString();
let count = 0;
const uid = (prefix) => `${prefix}_demo${String((count += 1)).padStart(5, '0')}`;

const MODELS = {
  opus: ['claude', 'claude-opus-5-6', 'high'],
  sonnet: ['claude', 'claude-sonnet-5-6', 'medium'],
  haiku: ['claude', 'claude-haiku-5-5', null],
  neon: ['google', 'gemini-4-neon', 'high'],
  carbon: ['google', 'gemini-4-carbon', null],
  sol: ['chatgpt', 'gpt-6.2-sol', 'medium'],
  v4: ['deepseek', 'deepseek-v4-pro', 'high'],
  flash: ['deepseek', 'deepseek-flash', null],
};
const LABEL = { opus: 'Claude Opus 5.6', sonnet: 'Claude Sonnet 5.6', haiku: 'Claude Haiku 5.5', neon: 'Gemini Neon', carbon: 'Gemini Carbon', sol: 'GPT-6.2-Sol', v4: 'DeepSeek V4 Pro', flash: 'DeepSeek Flash' };
const FAMILY = [['opus', 'sonnet', 'haiku'], ['neon', 'carbon'], ['sol'], ['v4', 'flash']];
/** How often each model's work passes the first check. */
const PASS = { opus: 0.93, sonnet: 0.88, haiku: 0.77, neon: 0.86, carbon: 0.71, sol: 0.9, v4: 0.79, flash: 0.66 };
/** What Claude's own price list would ask, per million tokens: in, out, cache read, cache write. */
const PRICE = { opus: [4, 20, 0.2, 5], sonnet: [2, 10, 0.1, 2.5], haiku: [0.1, 0.5, 0.01, 0.125] };

/** What was asked for in each project, line by line, and how much of its work each provider gets. */
const PAST = {
  shop: {
    mix: [4, 3, 1, 2],
    lines: {
      'Đơn hàng': ['Huỷ đơn trong 30 phút', 'In phiếu giao hàng', 'Theo dõi đơn đang giao', 'Đặt lại đơn cũ', 'Ghi chú cho người giao'],
      'Sản phẩm': ['Ảnh sản phẩm nhiều góc', 'Lọc theo giá và màu', 'Sản phẩm xem gần đây', 'Chọn cỡ và màu', 'Đánh giá của khách', 'So sánh hai sản phẩm'],
      'Khách hàng': ['Sổ địa chỉ giao hàng', 'Đăng nhập bằng số điện thoại', 'Điểm thưởng', 'Danh sách yêu thích', 'Gợi ý mua kèm'],
      'Kho hàng': ['Nhập kho từ tệp CSV', 'Kiểm kho cuối tháng', 'Lịch sử xuất nhập'],
      'Giỏ hàng và thanh toán': ['Phí giao theo khu vực', 'Thanh toán khi nhận hàng', 'Giữ giỏ hàng khi đăng xuất', 'Hoá đơn điện tử'],
    },
  },
  notes: {
    mix: [2, 3, 5, 1],
    lines: {
      'Soạn thảo': ['Danh sách việc cần làm', 'Chèn bảng', 'Phím tắt khi soạn', 'Đếm số từ', 'Hoàn tác nhiều bước'],
      'Sắp xếp': ['Thẻ màu', 'Ghim ghi chú lên đầu', 'Thư mục lồng nhau', 'Thùng rác 30 ngày', 'Lọc theo ngày'],
      'Đồng bộ': ['Báo khi hai máy cùng sửa', 'Đồng bộ ảnh đính kèm', 'Nút đồng bộ ngay'],
      'Tìm kiếm': ['Tìm chữ trong ảnh', 'Lưu lượt tìm gần đây'],
      'Chia sẻ': ['Liên kết chỉ xem', 'Xuất ra PDF'],
    },
  },
  site: {
    mix: [1, 6, 1, 1],
    lines: {
      'Trang chủ': ['Phần lời khách nói', 'Dải hình đối tác', 'Chân trang mới'],
      'Trang con': ['Trang liên hệ', 'Trang tuyển dụng', 'Trang chính sách đổi trả'],
      'Tốc độ': ['Tải phông chữ nhanh hơn', 'Ảnh cho màn hình nhỏ', 'Bỏ mã không dùng'],
    },
  },
  api: {
    mix: [5, 1, 2, 2],
    lines: {
      'Đơn hàng': ['Lọc đơn theo trạng thái', 'Sửa nhiều đơn một lần', 'Báo khi đơn đổi trạng thái', 'Xuất đơn theo ngày'],
      'Bảo mật': ['Khoá riêng cho từng ứng dụng', 'Nhật ký đăng nhập', 'Hết phiên sau 30 ngày'],
      'Tài liệu': ['Ví dụ gọi bằng curl', 'Mã lỗi thống nhất', 'Trang thử ngay trên web'],
      'Tốc độ': ['Đệm danh sách sản phẩm', 'Gộp truy vấn tồn kho'],
    },
  },
  bot: {
    mix: [1, 1, 4, 2],
    lines: {
      'Nhắc lịch': ['Múi giờ của người dùng', 'Nhắc trước 15 phút', 'Gom nhiều nhắc thành một tin'],
      'Trò chuyện': ['Hiểu "chiều mai", "thứ Hai tới"', 'Lệnh xem lịch tuần', 'Trả lời khi không hiểu'],
    },
  },
  charts: {
    mix: [1, 3, 1, 2],
    lines: {
      'Biểu đồ': ['Cột chồng', 'Đường có vùng tô', 'Chú thích bấm được'],
      'Trục': ['Vạch chia tròn số', 'Định dạng tiền Việt'],
    },
  },
};

/** Today, by the minute: when the request was given, then [task, role, model, minutes after that, minutes it took, more]. */
const TODAY = [
  ['shop', 'Đơn hàng', 'Trang lịch sử đơn hàng', 348, [['API lịch sử đơn hàng', 'build', 'opus', 5, 21], ['Trang lịch sử đơn hàng', 'build', 'neon', 5, 17], ['Test cho lịch sử đơn', 'test', 'v4', 27, 9]]],
  ['notes', 'Tìm kiếm', 'Tìm kiếm trong ghi chú dài', 330, [['Chỉ mục tìm kiếm', 'build', 'sol', 5, 24], ['Ô tìm và kết quả', 'build', 'carbon', 5, 15], ['Test tìm tiếng Việt có dấu', 'test', 'flash', 30, 8]]],
  ['api', 'Đơn hàng', 'Phân trang danh sách đơn', 301, [['Phân trang danh sách đơn', 'build', 'sonnet', 4, 13], ['Cập nhật tài liệu API', 'docs', 'flash', 18, 5]]],
  ['site', 'Tốc độ', 'Ảnh trang chủ tải nhanh hơn', 282, [['Nén và đổi cỡ ảnh', 'build', 'neon', 4, 12], ['Đo lại tốc độ trang', 'review', 'flash', 17, 4]]],
  ['shop', 'Sản phẩm', 'Bảng quản lý mã giảm giá', 236, [['Luật áp mã giảm giá', 'build', 'opus', 5, 26], ['Trang tạo mã mới', 'build', 'neon', 5, 19], ['Bảng quản lý mã', 'build', 'carbon', 6, 9, { failed: true }], ['Bảng quản lý mã', 'build', 'sonnet', 16, 17, { again: true }], ['Test tạo và khoá mã', 'test', 'v4', 34, 11]]],
  ['bot', 'Nhắc lịch', 'Nhắc lịch lặp theo tuần', 205, [['Lịch lặp theo tuần', 'build', 'sol', 4, 18], ['Tin nhắn nhắc lịch', 'docs', 'haiku', 4, 6]]],
  ['api', 'Bảo mật', 'Giới hạn tần suất gọi', 172, [['Chặn gọi quá nhanh', 'build', 'sonnet', 4, 22], ['Test giới hạn tần suất', 'test', 'v4', 27, 9]]],
  ['notes', 'Soạn thảo', 'Ghi chú có ảnh', 158, [['Dán ảnh vào ghi chú', 'build', 'neon', 5, 24], ['Lưu ảnh theo ghi chú', 'build', 'sol', 5, 29], ['Thu nhỏ ảnh khi xem', 'build', 'flash', 36, 12]]],
  ['shop', 'Đơn hàng', 'Báo cáo doanh thu theo ngày', 122, [['Doanh thu theo ngày', 'build', 'sonnet', 4, 22], ['Biểu đồ doanh thu', 'build', 'carbon', 4, 27], ['Xuất tệp CSV', 'build', 'flash', 32, 11]]],
  ['charts', 'Trục', 'Xoay nhãn trục khi hẹp', 104, [['Xoay nhãn khi hẹp', 'build', 'neon', 3.4, 18]]],
  ['site', 'Trang con', 'Trang bảng giá', 82, [['Bảng so sánh gói', 'build', 'neon', 4, 21], ['Câu hỏi thường gặp', 'docs', 'haiku', 4, 13]]],
  ['bot', 'Trò chuyện', 'Nút hoãn nhắc', 69, [['Hoãn 10 phút hoặc 1 giờ', 'build', 'sol', 3.4, 23]]],
  ['api', 'Bảo mật', 'Nhật ký truy cập', 61, [['Ghi nhật ký truy cập', 'build', 'v4', 3.4, 16]]],
];

const TIER = { scout: 'light', design: 'heavy', build: 'medium', test: 'medium', review: 'heavy', docs: 'light' };
const REPORT = {
  scout: 'Đã đọc xong phần liên quan và ghi lại chỗ cần sửa.',
  design: 'Đã chốt cách làm và các trường hợp cần để ý.',
  build: 'Đã làm xong theo yêu cầu, test của dự án qua hết.',
  test: 'Đã thêm test cho các trường hợp chính và trường hợp lỗi. Mọi test qua.',
  review: 'Đã đọc lại các thay đổi, không thấy chỗ nào cần sửa thêm.',
  docs: 'Đã cập nhật phần hướng dẫn, có ví dụ.',
};
/** What an agent of each kind might say on the way. */
const REMARK = {
  scout: ['Chỗ này được gọi từ hai nơi, nên sửa ở hàm chung thì cả hai cùng đúng.', 'Phần cũ chưa có test nào. Ghi lại để việc sau thêm vào.'],
  design: ['Có hai cách làm. Cách thứ hai không phải đổi dữ liệu đã lưu nên chọn cách đó.'],
  build: ['Đã có sẵn một hàm gần giống, tôi dùng lại thay vì viết mới.', 'Chỗ gọi cũ giữ nguyên, tham số mới có giá trị mặc định.', 'Tách phần tính ra tệp riêng để test được mà không cần mở trang.'],
  test: ['Thêm một trường hợp danh sách rỗng, trước giờ chưa ai thử.', 'Test cũ dựa vào thứ tự ngẫu nhiên. Tôi cố định lại dữ liệu mẫu.'],
  review: ['Đối chiếu từng yêu cầu với phần đã đổi.', 'Có một chỗ đặt tên chưa thống nhất, đã ghi vào báo cáo.'],
  docs: ['Hướng dẫn cũ còn nhắc nút đã bỏ. Sửa luôn cho khớp.'],
};
const STEPS = { scout: ['Tìm nơi đang dùng', 'Đọc luồng chính', 'Ghi lại chỗ cần sửa'], design: ['Đọc phần đang có', 'So hai cách làm', 'Chốt và ghi lại'], build: ['Đọc phần đang có', 'Viết phần mới', 'Nối vào chỗ đang dùng', 'Chạy test của dự án'], test: ['Xem phần vừa làm', 'Viết test cho trường hợp chính', 'Thêm trường hợp lỗi', 'Chạy lại toàn bộ'], review: ['Đọc các thay đổi', 'Đối chiếu yêu cầu', 'Chạy test'], docs: ['Xem hướng dẫn cũ', 'Viết phần mới', 'Kiểm tra lại ví dụ'] };
const lot = dice(77);

/**
 * The log such a run would have left: what it read, looked for, changed and ran, one test that failed on the
 * way now and then, and the report at the end.
 * @returns {{ lines: object[], tools: number, todos: object[] }}
 */
function logOf({ s, e, model, provider, kind, role, title, files = [], stat = null, report, error = null }) {
  const some = (list) => list[Math.floor(lot() * list.length)];
  const lines = [];
  let tools = 0;
  const add = (k, data) => lines.push({ k, ...data });
  const step = (name, sort, label, text = '', { ok = true, detail = '', ...counts } = {}) => {
    const id = `s${(tools += 1)}`;
    add('tool', { id, name, kind: sort, label, detail, parent: null });
    add('tool_end', { id, ok, text, ...counts });
  };
  const own = STEPS[role] || STEPS.build;
  const keepsList = kind === 'task' && ['claude', 'deepseek'].includes(provider);
  const list = () => keepsList && step('TodoWrite', 'plan', 'Cập nhật danh sách bước');
  const test = (n) => step('Bash', 'run', 'Chạy: npm test', `# tests ${n}\n# pass ${n}\n# fail 0`, { detail: 'npm test' });

  add('init', { model, tools: kind === 'task' ? 6 : 4, mcp: [] });
  add('think', { text: kind === 'plan' ? 'Đọc qua dự án rồi mới chia việc.' : kind === 'final' ? 'Đọc mọi thay đổi và đối chiếu với yêu cầu.' : 'Xem phần đang có trước khi làm.', parent: null });
  const about = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().split(' ')[0];
  if (kind !== 'task') {
    step('Glob', 'search', 'Liệt kê **/*');
    for (const file of ['package.json', 'README.md', `src/${about}.js`].slice(0, 2 + Math.round(lot()))) step('Read', 'read', `Đọc ${file}`);
    if (kind === 'final') test(4 + Math.floor(lot() * 30));
  } else {
    list();
    for (const file of [...new Set(['package.json', ...files.slice(0, 3), `src/${about}.js`])]) step('Read', 'read', `Đọc ${file}`);
    step('Grep', 'search', `Tìm "${about}" trong src`, `src/${about}.js:${3 + Math.floor(lot() * 60)}`);
    if (error) add('say', { text: 'Đã rõ chỗ cần sửa, bắt đầu viết.', parent: null });
    else {
      add('say', { text: some(REMARK[role] || REMARK.build), parent: null });
      const all = 5 + Math.floor(lot() * 30);
      files.forEach((file, i) => {
        const part = (n) => Math.max(i ? 0 : 1, Math.round((n / files.length) * (0.6 + 0.8 * lot())));
        const fresh = i > 0 && lot() < 0.5;
        step(fresh ? 'Write' : 'Edit', 'edit', `${fresh ? 'Ghi' : 'Sửa'} ${file}`, '', { added: part(stat?.added || 12), removed: fresh ? 0 : part(stat?.removed || 4) });
      });
      list();
      if (files.length && lot() < 0.45) {
        step('Bash', 'run', 'Chạy: npm test', `# tests ${all}\n# pass ${all - 1}\n# fail 1\nnot ok 3 - danh sách rỗng\n  expected: []\n  actual: undefined`, { ok: false, detail: 'npm test' });
        add('say', { text: 'Một test hỏng khi danh sách rỗng. Sửa rồi chạy lại.', parent: null });
        step('Edit', 'edit', `Sửa ${files[0]}`, '', { added: 2, removed: 1 });
      }
      if (role !== 'scout' && role !== 'design') test(all);
      list();
    }
  }
  add('say', { text: `${error || report}${error || kind !== 'task' ? '' : '\n\nSTATUS: DONE'}`, parent: null });
  add('result', { ok: !error, text: error || report, subtype: error ? 'error' : 'success', turns: tools + 1, ms: Math.round(e - s) });
  // Spread over the time the run took, the last lines at its very end.
  lines.forEach((line, i) => Object.assign(line, { t: Math.round(s + ((e - s) * i) / (lines.length - 1)), i: i + 1 }));
  return { lines, tools, todos: keepsList && !error ? own.map((text) => ({ text, status: 'done' })) : [] };
}

const small = (title) => (/^.[A-ZĐ]/.test(title) ? title : title[0].toLowerCase() + title.slice(1));

/** The tasks of an older request: always the work itself, and most of what goes around it. */
function tasksFor(title, mix) {
  const model = () => pick(FAMILY[weighted(mix)]);
  const x = small(title);
  const list = [];
  const read = rand() < 0.55 ? between(3, 8) : 0;
  if (read) list.push([`Đọc phần liên quan tới ${x}`, 'scout', model(), 3.5, read]);
  const start = 4 + read;
  const build = between(9, 25);
  list.push([title, 'build', model(), start, build]);
  if (rand() < 0.62) list.push([`Màn hình cho ${x}`, 'build', model(), start, between(8, 24)]);
  const after = start + build + 1;
  const test = between(5, 13);
  if (rand() < 0.75) list.push([`Test cho ${x}`, 'test', model(), after, test]);
  if (rand() < 0.42) list.push([`Hướng dẫn dùng ${x}`, 'docs', model(), after, between(3, 7)]);
  if (rand() < 0.3) list.push([`Rà soát ${x}`, 'review', model(), after + test + 1, between(4, 9)]);
  return list;
}

/** When each older request was given: working hours, quieter weekends, and a team that is used more each week. */
function schedule(at, total) {
  const midnight = new Date(at).setHours(0, 0, 0, 0);
  const days = Array.from({ length: 13 }, (_, i) => {
    const day = midnight - (i + 1) * DAY;
    const week = new Date(day + 12 * HOUR).getDay();
    return { day, load: (week === 0 ? 0.2 : week === 6 ? 0.45 : 1) * (1 - (i + 1) * 0.028) * between(0.8, 1.2) };
  });
  const sum = days.reduce((all, d) => all + d.load, 0);
  const times = days.flatMap(({ day, load }) =>
    Array.from({ length: Math.max(1, Math.round((load / sum) * total)) }, () => {
      const part = weighted([45, 42, 13]);
      return day + [between(8.3, 11), between(13.2, 16.9), between(20, 21.8)][part] * HOUR;
    }),
  );
  return times.sort((a, b) => a - b);
}

/**
 * Write the past into the store.
 * @param workspaces  the projects by the keys above; one that is not there is left out
 * @param runsDir     where the board keeps the log of each run
 */
/** File names that fit what a made-up task is called: "Trang bảng giá" wrote src/trang-bang-gia.js. */
const slug = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '-').split('-').filter(Boolean).slice(0, 3).join('-');
const PLACES = { build: ['src/{}.js', 'src/{}/index.js', 'trang/{}.html', 'src/kieu/{}.css', 'src/{}/doc.js'], test: ['tests/{}.test.js', 'tests/{}/mau.json', 'tests/{}-loi.test.js', 'tests/{}-dai.test.js', 'tests/{}/dung.js'], docs: ['docs/{}.md', 'README.md', 'docs/{}/vi-du.md', 'docs/muc-luc.md', 'docs/{}/anh.md'] };
const filesOf = (name, role, n) => PLACES[role].slice(0, n).map((place) => place.replace('{}', slug(name)));

export function writeHistory({ workspaces, runsDir, at = Date.now() }) {
  const threads = new Map();
  const threadOf = (workspaceId, title, t) => {
    const known = threads.get(`${workspaceId}:${title}`) || store.list('threads').find((x) => x.workspaceId === workspaceId && x.title === title);
    const thread =
      known ||
      store.insert('threads', { id: uid('th'), workspaceId, title, autoTitle: false, scope: [], memory: '', memoryLock: false, leaderAssign: 'auto', review: null, stack: false, branch: null, base: null, archived: false, createdAt: iso(t), updatedAt: iso(t) });
    if (Date.parse(thread.createdAt) > t) store.update('threads', thread.id, { createdAt: iso(t) }, { quiet: true });
    threads.set(`${workspaceId}:${title}`, thread);
    return thread;
  };

  function addRun(model, kind, s, e, { mission, task = null, title, status = 'done', report, files = [], stat = null, ...extra }) {
    const [provider, id, effort] = MODELS[model];
    const tokens = Math.round((between(0.16, 0.5) + (e - s) / MIN / 34) * (kind === 'task' ? 1e6 : 0.45e6));
    const usage = { in: Math.round(tokens * 0.035), out: Math.round(tokens * between(0.012, 0.03)), cacheRead: Math.round(tokens * 0.87), cacheWrite: Math.round(tokens * 0.07) };
    const price = PRICE[model];
    const costUsd = provider === 'deepseek' ? deepseekCost(id, usage, new Date(s)) : price ? (usage.in * price[0] + usage.out * price[1] + usage.cacheRead * price[2] + usage.cacheWrite * price[3]) / 1e6 : null;
    const run = {
      id: uid('r'), kind, taskId: task?.id || null, missionId: mission.id, workspaceId: mission.workspaceId, provider, model: id, actualModel: id, effort, status,
      createdAt: iso(s), updatedAt: iso(e), startedAt: iso(s), endedAt: iso(e), cwd: '', writes: ['build', 'test', 'docs'].includes(task?.role), reasons: [], attempt: 1, resumed: false, resolving: false, fixing: false, toolset: 'lean',
      usage, costUsd, tools: Math.round(between(6, 40)), todos: [], activity: '', files: [], pendingPermission: null, error: null, failKind: null, resultText: report || '', ...extra,
    };
    const log = logOf({ s, e, model: id, provider, kind, role: task?.role, title: task?.title || title, files, stat, report, error: run.error });
    Object.assign(run, { tools: log.tools, todos: log.todos, eventCount: log.lines.length });
    store.insert('runs', run);
    fs.mkdirSync(runsDir, { recursive: true });
    fs.writeFileSync(path.join(runsDir, `${run.id}.jsonl`), log.lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
    return run;
  }

  function addRequest(project, line, title, start, tasks) {
    const workspaceId = workspaces[project].id;
    const feed = [];
    const say = (t, type, text, extra = {}) => feed.push({ t, type, text, ...extra });
    const summary = 'Đủ các phần đã yêu cầu, test của dự án qua hết.';
    const mission = {
      id: uid('m'), workspaceId, threadId: threadOf(workspaceId, line, start).id, title, goal: title, attachments: [], summary: `${tasks.length > 1 ? `Chia thành ${new Set(tasks.map(([name]) => name)).size} việc, làm song song khi không trùng tệp.` : ''}`, context: '', report: summary,
      status: 'done', mode: 'plan', origin: rand() < 0.3 ? 'claude' : 'board', approval: 'auto', autoStart: true, leaderAssign: 'auto', review: 'mission', finalRounds: 0, requests: [], inplace: false, toolset: null, note: null, worktree: null, rev: 0, createdAt: iso(start), startedAt: iso(start + 3.2 * MIN),
    };
    const plan = addRun('opus', 'plan', start, start + between(1.6, 3.2) * MIN, { mission, title: `chia việc cho "${title}"`, report: `Kế hoạch có ${tasks.length} việc.` });
    say(start, 'plan', 'Trưởng nhóm Claude Opus 5.6 bắt đầu lập kế hoạch', { runId: plan.id });
    let last = start + 3.2 * MIN;
    const records = new Map();
    for (const [name, role, model, delay, minutes, how = {}] of tasks) {
      const s = start + delay * MIN;
      let e = s + minutes * MIN;
      const [provider, id, effort] = MODELS[model];
      const task = records.get(name) || {
        id: uid('t'), missionId: mission.id, workspaceId, key: `viec-${records.size + 1}`, title: name, brief: name, role, tier: TIER[role], files: [], deps: [], acceptance: '', status: 'done', assign: 'auto', toolset: 'lean', runIds: [], attempts: 0, failovers: 0, escalations: 0, avoid: null, result: REPORT[role], error: null, needs: null, note: null, wait: null,
        changedFiles: [], touched: [], diffStat: null, work: null, merged: true, phase: null, reviewRounds: 0, verdict: null, reviews: [], sessionSeed: null, order: records.size, createdAt: iso(start + 3 * MIN),
      };
      records.set(name, task);
      const writes = ['build', 'test', 'docs'].includes(role);
      const touched = writes ? filesOf(name, role, Math.round(between(1, 5))) : [];
      const stat = writes ? { files: touched.length, added: Math.round(between(12, 190)), removed: Math.round(between(2, 70)) } : null;
      const run = addRun(model, 'task', s, e, { mission, task, title: name, report: REPORT[role], files: touched, stat, attempt: task.attempts + 1, ...(how.failed && { status: 'failed', error: 'Trả lời giữa chừng thì ngắt, chưa sửa tệp nào.', failKind: 'error' }) });
      say(s, how.again ? 'reroute' : 'task-start', how.again ? `«${name}» lỗi, chuyển sang ${LABEL[model]}` : `«${name}» giao cho ${LABEL[model]}`, { taskId: task.id, runId: run.id });
      task.runIds.push(run.id);
      task.attempts += 1;
      if (how.again) task.failovers += 1;
      if (!how.failed && !how.again && rand() > PASS[model]) {
        // Sent back once by the leader: the same agent puts it right.
        const verdict = { verdict: 'fix', summary: 'Thiếu trường hợp dữ liệu rỗng.', fix: 'Xử lý khi danh sách rỗng và thêm một test cho trường hợp đó.', round: 1, by: LABEL.opus, at: e + MIN, runId: run.id };
        const fixed = e + MIN + between(3, 7) * MIN;
        const again = addRun(model, 'task', e + MIN, fixed, { mission, task, title: name, report: 'Đã xử lý trường hợp rỗng và thêm test.', files: touched.slice(0, 1), stat: { added: 9, removed: 2 }, attempt: 1, fixing: true });
        task.runIds.push(again.id);
        task.reviews = [verdict, { ...verdict, verdict: 'pass', summary: 'Đã đúng yêu cầu.', fix: '', round: 2, at: fixed, runId: again.id }];
        task.reviewRounds = 1;
        say(e + MIN, 'check-fix', `Trưởng nhóm trả lại «${name}»: ${verdict.summary}`, { taskId: task.id });
        e = fixed;
      }
      Object.assign(task, { lastRunId: task.runIds.at(-1), mergedAt: iso(e), updatedAt: iso(e), route: { provider, model: id, effort, reasons: [] }, changedFiles: touched, diffStat: stat });
      if (!how.failed) say(e, 'task-done', `«${name}» xong: ${LABEL[model]}, ${Math.max(1, Math.round((e - s) / MIN))} phút`, { taskId: task.id, runId: task.lastRunId });
      last = Math.max(last, e);
    }
    // Who waited for whom, read back from the times.
    const spans = [...records].map(([name, task]) => {
      const own = tasks.filter(([n]) => n === name);
      return { task, from: own[0][3], to: Math.max(...own.map((o) => o[3] + o[4])) };
    });
    for (const one of spans) {
      const before = spans.filter((o) => o !== one && o.to <= one.from);
      one.task.deps = before.filter((o) => !before.some((p) => p.from >= o.to)).map((o) => o.task.id);
    }
    const final = addRun('opus', 'final', last + 0.6 * MIN, last + between(2.4, 4) * MIN, { mission, title: `soát "${title}"`, report: summary });
    const end = Date.parse(final.endedAt);
    say(end, 'check-pass', `Trưởng nhóm duyệt cả nhiệm vụ: ${summary}`, { runId: final.id });
    Object.assign(mission, { feed: feed.sort((a, b) => a.t - b.t), planRunId: plan.id, finalRunId: final.id, endedAt: iso(end), updatedAt: iso(end), verdict: { verdict: 'pass', summary, fixes: [], round: 1, by: LABEL.opus, at: end, runId: final.id } });
    store.insert('missions', mission);
    for (const task of records.values()) store.insert('tasks', task);
  }

  const asked = Object.entries(PAST)
    .filter(([key]) => workspaces[key])
    .flatMap(([key, { mix, lines }]) => Object.entries(lines).flatMap(([line, titles]) => titles.map((title) => ({ key, mix, line, title, order: rand() }))))
    .sort((a, b) => a.order - b.order);
  const times = schedule(at, asked.length);
  asked.slice(0, times.length).forEach(({ key, mix, line, title }, i) => addRequest(key, line, title, times[i], tasksFor(title, mix)));
  for (const [key, line, title, ago, tasks] of TODAY) if (workspaces[key]) addRequest(key, line, title, at - ago * MIN, tasks);
}
