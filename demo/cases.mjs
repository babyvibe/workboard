// One request for every situation the board has to show, for work on the interface:
//   npm run demo -- --all
// Together with demo/content.mjs this covers: planning, no plan, waiting to start, running, paused,
// a command to approve (an agent's, and the leader's own), a question, a collision, work the leader
// keeps refusing, a failed task, work to approve by hand, failing project checks, waiting to be merged,
// done, merged, dropped, a very large plan, very long names, many lines of work, many projects, folders
// with and without git.
const HOLD = Number(process.env.DEMO_HOLD || 600_000);
const say = (text) => ({ name: 'say', arg: text });
const write = (file, content) => ({ name: 'write', arg: `${file}|${content}` });
const rawwrite = (file, content) => ({ name: 'rawwrite', arg: `${file}|${content}` });
const wait = (ms) => ({ name: 'wait', arg: String(ms) });

const LONG = 'Chuyển toàn bộ phần gửi thư xác nhận đơn hàng sang hàng đợi chạy nền và gửi lại khi máy chủ thư từ chối';

export const projects = {
  cases: {
    folder: 'dich-vu-gui-thu-xac-nhan-don-hang-va-thong-bao-cho-khach',
    name: 'Dịch vụ gửi thư xác nhận đơn hàng và thông báo cho khách',
    checks: ['node kiem-tra.mjs'],
    files: {
      'package.json': '{ "name": "gui-thu", "type": "module" }\n',
      'kiem-tra.mjs': "import fs from 'node:fs';\nif (fs.existsSync('hong.txt')) {\n  console.error('Mẫu thư thiếu dòng huỷ đăng ký');\n  process.exit(1);\n}\nconsole.log('ổn');\n",
      'mau/xac-nhan.txt': 'Chào bạn,\nĐơn hàng của bạn đã được nhận.\n',
      'src/gui.js': 'export const gui = (thu) => thu;\n',
    },
  },
  plain: { folder: 'tai-lieu', name: 'Tài liệu nội bộ', git: false, files: { 'gioi-thieu.md': '# Giới thiệu\n' } },
  ...Object.fromEntries(
    ['Báo cáo doanh thu', 'Bot trả lời khách', 'Kho ảnh sản phẩm', 'Trang tuyển dụng', 'Đồng bộ kế toán', 'Quản lý ca làm', 'Theo dõi giao hàng', 'Khảo sát khách hàng'].map((name, i) => [`more${i}`, { folder: `du-an-${i + 1}`, name, files: { 'README.md': `# ${name}\n` } }]),
  ),
};

const one = (key, title, extra = {}) => ({ key, title, role: 'build', tier: 'medium', brief: title, files: [], dependsOn: [], ...extra });
const base = { project: 'cases', line: 'Gửi thư' };

export const requests = [
  {
    ...base,
    key: 'merged',
    handover: 'branch',
    age: 60 * 24 * 4,
    mode: 'single',
    goal: 'Thêm tên khách vào thư xác nhận',
    tasks: { 'Thêm tên khách vào thư xác nhận': { steps: [write('mau/xac-nhan.txt', 'Chào {ten},\nĐơn hàng của bạn đã được nhận.\n')], report: 'Mẫu thư có tên khách.' } },
    then: ({ api, id }) => api('POST', `/api/missions/${id}/merge`),
  },
  {
    ...base,
    key: 'dropped',
    handover: 'branch',
    age: 60 * 24 * 3,
    mode: 'single',
    goal: 'Đổi thư sang dạng HTML',
    tasks: { 'Đổi thư sang dạng HTML': { steps: [write('mau/xac-nhan.html', '<p>Chào bạn</p>\n')], report: 'Đã đổi.' } },
    then: ({ api, id }) => api('POST', `/api/missions/${id}/discard`),
  },
  { ...base, key: 'draft', age: 55, goal: `${LONG}\nGiữ nguyên mẫu thư. Thư nào gửi hỏng quá năm lần thì đưa vào danh sách cần xem tay.`, fail: 'Trả lời của model bị cắt giữa chừng nên không đọc được kế hoạch.', until: ['draft'], tasks: {} },
  {
    ...base,
    key: 'failed',
    age: 41,
    mode: 'manual',
    goal: 'Gửi thư qua máy chủ mới',
    until: ['attention'],
    plan: { title: 'Gửi thư qua máy chủ mới', summary: 'Đổi địa chỉ máy chủ rồi gửi thử một thư.', tasks: [one('gui-thu', 'Gửi thử một thư qua máy chủ mới'), one('doi', 'Đổi cấu hình trên máy chủ thật', { dependsOn: ['gui-thu'] })] },
    tasks: { 'Gửi thử một thư qua máy chủ mới': { steps: [say('Máy chủ từ chối kết nối ở cổng 587.'), { name: 'fail', arg: 'Không kết nối được tới máy chủ thư ở cổng 587: ECONNREFUSED' }] } },
  },
  {
    ...base,
    key: 'rejected',
    age: 38,
    mode: 'manual',
    review: 'task',
    goal: 'Viết lại thư nhắc thanh toán',
    until: ['attention'],
    plan: { title: 'Viết lại thư nhắc thanh toán', tasks: [one('thu-nhac', 'Viết lại thư nhắc thanh toán', { brief: 'Giọng nhẹ nhàng, có số tiền và hạn trả.\n[[write:mau/nhac.txt|Chào bạn, đơn hàng chưa được thanh toán.]] [[reject:9|Thư chưa có số tiền và hạn trả.]]', files: ['mau/nhac.txt'] })] },
    tasks: {},
  },
  {
    ...base,
    key: 'approve',
    age: 30,
    mode: 'manual',
    approval: 'each',
    goal: 'Thêm dòng huỷ đăng ký vào mọi mẫu thư',
    until: ['attention', 'running'],
    settle: ({ tasks }) => tasks.some((t) => t.status === 'review'),
    plan: { title: 'Thêm dòng huỷ đăng ký vào mọi mẫu thư', tasks: [one('them-dong', 'Thêm dòng huỷ đăng ký', { files: ['mau/xac-nhan.txt'] }), one('doc-lai', 'Đọc lại mọi mẫu thư', { role: 'review', dependsOn: ['them-dong'] })] },
    tasks: { 'Thêm dòng huỷ đăng ký': { steps: [write('mau/xac-nhan.txt', 'Chào {ten},\nĐơn hàng của bạn đã được nhận.\n\nKhông muốn nhận thư nữa? Bấm vào đây để huỷ.\n')], report: 'Mẫu xác nhận đã có dòng huỷ đăng ký ở cuối.' } },
  },
  {
    ...base,
    key: 'checks',
    line: 'Mẫu thư',
    handover: 'branch',
    age: 25,
    mode: 'single',
    review: 'off',
    goal: 'Gom các mẫu thư về một thư mục',
    until: ['review'],
    tasks: { 'Gom các mẫu thư về một thư mục': { steps: [write('hong.txt', 'x\n'), write('mau/tat-ca.txt', 'Mọi mẫu thư\n')], report: 'Đã gom các mẫu về `mau/`.' } },
  },
  {
    ...base,
    key: 'conflict',
    line: 'Mẫu thư',
    handover: 'branch',
    age: 22,
    mode: 'manual',
    goal: 'Hai kiểu lời chào',
    until: ['attention'],
    plan: { title: 'Hai kiểu lời chào', tasks: [one('trang-trong', 'Lời chào trang trọng'), one('than-mat', 'Lời chào thân mật')] },
    tasks: {
      'Lời chào trang trọng': { steps: [wait(600), rawwrite('mau/xac-nhan.txt', 'Kính gửi Quý khách,\nĐơn hàng của Quý khách đã được nhận.\n')], report: 'Đổi lời chào sang trang trọng.' },
      'Lời chào thân mật': { steps: [wait(600), rawwrite('mau/xac-nhan.txt', 'Chào bạn thân mến,\nBọn mình đã nhận đơn của bạn.\n')], report: 'Đổi lời chào sang thân mật.' },
    },
  },
  {
    ...base,
    key: 'leader-asks',
    line: 'Mẫu thư',
    age: 1,
    mode: 'manual',
    review: 'mission',
    goal: 'Thêm mẫu thư báo giao hàng thành công',
    ask: 'npm test 2>&1 | tail -n 25',
    settle: ({ waiting }) => waiting >= 1,
    plan: { title: 'Thêm mẫu thư báo giao hàng thành công', tasks: [one('mau-moi', 'Viết mẫu thư báo giao hàng', { files: ['mau/giao-hang.txt'] }), one('test-mau', 'Test mẫu thư mới', { role: 'test', tier: 'light', files: ['tests/giao-hang.test.js'], dependsOn: ['mau-moi'] })] },
    tasks: {
      'Viết mẫu thư báo giao hàng': { steps: [write('mau/giao-hang.txt', 'Chào {ten},\nĐơn hàng của bạn đã được giao.\n')], report: 'Có mẫu thư báo giao hàng.' },
      'Test mẫu thư mới': { steps: [write('tests/giao-hang.test.js', "import '../src/gui.js';\n")], report: 'Mẫu thư mới có tên khách.' },
    },
  },
  {
    ...base,
    key: 'paused',
    line: 'Gửi lại',
    age: 18,
    mode: 'manual',
    goal: 'Gửi lại thư bị trả về',
    settle: ({ running }) => running >= 1,
    plan: { title: 'Gửi lại thư bị trả về', tasks: [one('doc-loi', 'Đọc lý do bị trả về', { role: 'scout', tier: 'light' }), one('gui-lai', 'Gửi lại sau 30 phút', { files: ['src/gui-lai.js'], dependsOn: ['doc-loi'] })] },
    tasks: { 'Đọc lý do bị trả về': { steps: [wait(HOLD)] } },
    then: async ({ api, id }) => {
      await api('POST', `/api/missions/${id}/stop`);
    },
  },
  {
    ...base,
    key: 'big',
    line: 'Gửi lại',
    mode: 'manual',
    goal: `${LONG}, làm từng phần một`,
    settle: ({ running }) => running >= 2,
    plan: {
      title: LONG,
      summary: 'Mười bốn việc, chia theo từng loại thư. Phần chung làm trước, rồi mỗi loại thư một nhánh, cuối cùng ghép lại và đo thời gian gửi.',
      tasks: [
        one('khung', 'Dựng khung hàng đợi dùng chung cho mọi loại thư, có ghi lại số lần đã thử gửi', { files: ['src/hang-doi.js'] }),
        ...['xác nhận đơn', 'nhắc thanh toán', 'báo giao hàng', 'mời đánh giá', 'đổi mật khẩu', 'chào khách mới'].flatMap((kind, i) => [
          one(`thu-${i}`, `Đưa thư ${kind} vào hàng đợi`, { files: [`src/thu-${i}.js`], dependsOn: ['khung'] }),
          one(`thu-test-${i}`, `Test gửi lại thư ${kind}`, { role: 'test', tier: 'light', files: [`tests/thu-${i}.test.js`], dependsOn: [`thu-${i}`] }),
        ]),
        one('ghep', 'Ghép lại và đo thời gian gửi', { role: 'review', tier: 'heavy', dependsOn: [0, 1, 2, 3, 4, 5].map((i) => `thu-test-${i}`) }),
      ],
    },
    tasks: {
      'Dựng khung hàng đợi dùng chung cho mọi loại thư, có ghi lại số lần đã thử gửi': { steps: [write('src/hang-doi.js', 'export const hangDoi = [];\n')], report: 'Có hàng đợi dùng chung.' },
      ...Object.fromEntries(['xác nhận đơn', 'nhắc thanh toán', 'báo giao hàng', 'mời đánh giá', 'đổi mật khẩu', 'chào khách mới'].map((kind, i) => [`Đưa thư ${kind} vào hàng đợi`, { steps: i < 2 ? [write(`src/thu-${i}.js`, `export const loai = '${kind}';\n`)] : [wait(HOLD)], report: `Thư ${kind} đi qua hàng đợi.` }])),
    },
  },
  { ...base, key: 'planning', line: 'Thống kê', goal: 'Thống kê tỉ lệ mở thư theo tuần', wait: HOLD, settle: ({ running }) => running >= 1, tasks: {} },
  {
    project: 'plain',
    line: 'Hướng dẫn cho người mới',
    key: 'plain',
    age: 60 * 5,
    mode: 'single',
    goal: 'Viết phần cài đặt cho người mới',
    tasks: { 'Viết phần cài đặt cho người mới': { steps: [write('cai-dat.md', '# Cài đặt\n\n1. Tải bản mới nhất.\n2. Mở và đăng nhập.\n')], report: 'Có trang cài đặt hai bước.' } },
  },
];

export async function before({ api, workspaces }) {
  await api('PATCH', '/api/settings', { run: { autoResolve: false } });
  for (const title of ['Báo cáo tháng 10', 'Báo cáo tháng 11', 'In hoá đơn', 'Đổi trả', 'Khuyến mãi cuối năm', 'Vận chuyển liên tỉnh', 'Nhập hàng từ tệp Excel', 'Tìm kiếm sản phẩm', 'Phân quyền nhân viên', 'Ảnh sản phẩm', 'Trang chủ mùa Tết', 'Đánh giá của khách', 'Nhắc giỏ hàng bỏ quên'])
    await api('POST', '/api/threads', { workspaceId: workspaces.shop.id, title });
}
