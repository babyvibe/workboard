// Labels and number formatting, all in one place.

export const TASK_STATUS = {
  todo: { label: 'Chờ', tone: 'idle' },
  running: { label: 'Đang chạy', tone: 'run' },
  review: { label: 'Chờ duyệt', tone: 'warn' },
  blocked: { label: 'Cần bạn', tone: 'warn' },
  failed: { label: 'Lỗi', tone: 'bad' },
  done: { label: 'Xong', tone: 'ok' },
  skipped: { label: 'Bỏ qua', tone: 'idle' },
};

export const MISSION_STATUS = {
  planning: { label: 'Đang lập kế hoạch', tone: 'run' },
  draft: { label: 'Chưa có kế hoạch', tone: 'warn' },
  planned: { label: 'Chờ bắt đầu', tone: 'idle' },
  running: { label: 'Đang chạy', tone: 'run' },
  paused: { label: 'Tạm dừng', tone: 'idle' },
  attention: { label: 'Cần bạn xử lý', tone: 'warn' },
  wrapping: { label: 'Đang tổng kết', tone: 'run' },
  checking: { label: 'Trưởng nhóm đang soát', tone: 'run' },
  verifying: { label: 'Đang chạy kiểm tra', tone: 'run' },
  review: { label: 'Chờ gộp', tone: 'warn' },
  done: { label: 'Hoàn tất', tone: 'ok' },
  discarded: { label: 'Đã bỏ', tone: 'idle' },
};

export const RUN_STATUS = {
  starting: 'Đang khởi động',
  running: 'Đang chạy',
  done: 'Xong',
  failed: 'Lỗi',
  stopped: 'Đã dừng',
};

export const TIER = { heavy: 'Khó', medium: 'Vừa', light: 'Nhẹ' };
export const TIERS = ['heavy', 'medium', 'light'];
// The effort levels carry the names the Claude apps show for them.
export const EFFORT = { '': 'Mặc định', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra', max: 'Max' };
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** What the leader checks, and what each choice costs. */
export const REVIEW = {
  off: { label: 'Không soát', short: 'Không soát', hint: 'Việc xong là nhận. Không tốn thêm lượt nào.' },
  mission: {
    label: 'Soát khi xong hết',
    short: 'Soát khi xong',
    hint: 'Khi mọi việc xong, trưởng nhóm đọc toàn bộ thay đổi so với mục tiêu của bạn. Chỗ còn thiếu được trả về đúng việc đã làm phần đó, hoặc thành việc mới. Thêm một lượt cho cả nhiệm vụ.',
  },
  task: {
    label: 'Soát từng việc',
    short: 'Soát từng việc',
    hint: 'Mỗi việc sửa mã xong được trưởng nhóm đối chiếu với yêu cầu trước khi gộp, nên việc sau không xây trên nền sai. Thêm một lượt ngắn cho mỗi việc.',
  },
  both: { label: 'Soát từng việc và cả kết quả', short: 'Soát cả hai', hint: 'Chặt nhất và tốn nhiều lượt nhất. Hợp với thay đổi rủi ro.' },
};

export const RUN_KIND = {
  task: 'Làm việc',
  plan: 'Trưởng nhóm lập kế hoạch',
  report: 'Trưởng nhóm viết báo cáo',
  check: 'Trưởng nhóm soát việc này',
  final: 'Trưởng nhóm soát cả nhiệm vụ',
  followup: 'Trưởng nhóm xem yêu cầu thêm',
};

/** What happens to finished work. */
export const HANDOVER = {
  direct: {
    label: 'Đưa thẳng vào thư mục dự án',
    short: 'Đưa thẳng vào',
    hint: 'Thay đổi vào thư mục dự án ở dạng chưa commit, như khi một trình soạn thảo sửa tệp. Bạn xem rồi tự commit và đẩy. Đội bắt đầu từ đúng trạng thái hiện tại của thư mục, gồm cả những gì chưa commit. Bạn sửa trùng chỗ trong lúc đội làm thì Workboard không ghi gì cả và chờ bạn xem.',
  },
  branch: {
    label: 'Giữ trên nhánh riêng, chờ gộp',
    short: 'Nhánh riêng',
    hint: 'Kết quả nằm trên nhánh riêng của nhiệm vụ cho tới khi bạn bấm Gộp hoặc mở pull request. Đội bắt đầu từ commit gần nhất, không thấy những gì bạn chưa commit.',
  },
};

/** Where a saved Claude session was started. */
export const ENTRY = { 'claude-desktop': 'app Claude', cli: 'terminal', 'sdk-cli': 'công cụ', 'claude-vscode': 'VS Code' };

export const MODE = {
  auto: { label: 'Tự động', hint: 'Giao theo thứ tự trong Cài đặt (mặc định Claude → Google → ChatGPT → DeepSeek). Claude, Google và ChatGPT giữ việc tới khi hạn mức đầy dần hoặc không dùng được, rồi việc chuyển xuống nhà cung cấp kế tiếp.' },
  save: { label: 'Tiết kiệm Claude', hint: 'Claude chỉ làm việc khó và lập kế hoạch. Việc vừa và nhẹ giao Google/ChatGPT, hết hạn mức thì DeepSeek.' },
  claude: { label: 'Chỉ Claude', hint: 'Không dùng Google, ChatGPT hay DeepSeek. Hết hạn mức thì việc chờ.' },
  google: { label: 'Chỉ Google', hint: 'Mọi việc chạy trên Google. Hết hạn mức thì việc chờ tới khi mở lại, hoặc khi bạn chọn tài khoản khác.' },
  chatgpt: { label: 'Chỉ ChatGPT', hint: 'Mọi việc chạy trên ChatGPT. Hết hạn mức thì việc chờ tới khi mở lại, hoặc khi bạn chọn tài khoản khác.' },
  deepseek: { label: 'Chỉ DeepSeek', hint: 'Không đụng tới hạn mức Claude, Google và ChatGPT.' },
};

export const PROVIDERS = ['claude', 'google', 'chatgpt', 'deepseek'];
export const PROVIDER = { claude: 'Claude', google: 'Google', chatgpt: 'ChatGPT', deepseek: 'DeepSeek' };
/** The two quota groups of a Google AI subscription. */
export const GOOGLE_GROUP = { gemini: 'Gemini', '3p': 'Claude và GPT' };
const ASSIGN = /^(claude|google|chatgpt|deepseek):/;

export const LIMIT_KIND = {
  five_hour: '5 giờ',
  seven_day: 'Tuần',
  seven_day_opus: 'Tuần (Opus)',
  seven_day_sonnet: 'Tuần (Sonnet)',
  seven_day_fable: 'Tuần (Fable)',
  spend_limit: 'Chi tiêu',
};

export const PERMISSION = {
  ask: { label: 'Hỏi tôi', hint: 'Agent tự sửa tệp. Lệnh cần duyệt thì hỏi bạn trên bảng.' },
  allow: { label: 'Tự cho phép', hint: 'Agent chạy mọi lệnh không hỏi. Chỉ dùng với repo bạn tin.' },
  deny: { label: 'Từ chối', hint: 'Lệnh cần duyệt bị từ chối, agent phải tự xoay cách khác.' },
};

export function fmtDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}p ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}g ${String(m % 60).padStart(2, '0')}p`;
}

// ---------------------------------------------------------------- numbers and times as people say them

const whole = new Intl.NumberFormat('vi-VN');
const tenth = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 });
/** 1.240 */
export const num = (n) => whole.format(Math.round(n));
/** 14,2 */
export const one = (n) => tenth.format(n);
/** 4,2 tỷ, 38,4 triệu, 320 nghìn, 9.100 */
export const compact = (n) => (n >= 1e9 ? `${one(n / 1e9)} tỷ` : n >= 1e6 ? `${one(n / 1e6)} triệu` : n >= 1e4 ? `${num(n / 1e3)} nghìn` : num(n));
/** 24/12 */
export const fmtDay = (t) => `${new Date(t).getDate()}/${new Date(t).getMonth() + 1}`;
export const fmtSeconds = (t) => new Date(t).toLocaleTimeString('vi-VN');

/** 5 phút, 2 giờ 5 phút, 3 ngày 4 giờ */
export function fmtSpan(ms) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 1) return 'vài giây';
  if (m < 60) return `${m} phút`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h} giờ ${m % 60} phút` : `${h} giờ`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} ngày ${h % 24} giờ` : `${d} ngày`;
}

/** Agents of a project in words, those that wait for the user apart: ['2 việc đang chạy', '1 chờ bạn'] */
export const atWork = (live, waits = 0) => [live > waits ? `${live - waits} việc đang chạy` : '', waits ? `${waits} chờ bạn` : ''].filter(Boolean);

/** The command an agent asks to run, without the word in front of it. */
export const commandOf = (label) => String(label || '').replace(/^Chạy: /, '');

export const usageTotal = (u) => (u ? (u.in || 0) + (u.out || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0) : 0);

export function fmtTokens(n) {
  if (!n) return '0';
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.', ',')}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}K`;
  return String(n);
}

/** 18,42 US$; a fraction of a cent keeps four digits. */
export function fmtMoney(usd) {
  if (usd === null || usd === undefined) return '';
  return `${new Intl.NumberFormat('vi-VN', { maximumFractionDigits: usd < 0.01 ? 4 : 2 }).format(usd)} US$`;
}

export const fmtClock = (ts) => (ts ? new Date(ts).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : '');

export function fmtWhen(ts) {
  if (!ts) return '';
  const date = new Date(ts);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay ? fmtClock(ts) : `${fmtDay(ts)} ${fmtClock(ts)}`;
}

export function fmtAgo(ts) {
  if (!ts) return '';
  const s = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000));
  if (s < 60) return 'vừa xong';
  if (s < 3600) return `${Math.floor(s / 60)} phút trước`;
  if (s < 86400) return `${Math.floor(s / 3600)} giờ trước`;
  return `${Math.floor(s / 86400)} ngày trước`;
}

/** How long until a timestamp, for limit resets. */
export function fmtUntil(ms) {
  const s = Math.floor((ms - Date.now()) / 1000);
  if (s <= 0) return 'ngay bây giờ';
  if (s < 3600) return `sau ${Math.ceil(s / 60)} phút`;
  if (s < 86400) return `sau ${Math.floor(s / 3600)} giờ ${Math.floor((s % 3600) / 60)} phút`;
  return `sau ${Math.floor(s / 86400)} ngày ${Math.floor((s % 86400) / 3600)} giờ`;
}

/** A Claude id as people say it: 'claude-opus-5-5' is Opus 5.5. Any other id stays as it is. */
const spoken = (id) =>
  String(id || '').replace(/^claude-([a-z])([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/, (all, first, rest, major, minor) => `${first.toUpperCase()}${rest} ${major}${minor ? `.${minor}` : ''}`);

/** What a model is called: its label on the list or, for one no longer there (runs from months ago), what its id says. */
export const modelLabel = (settings, provider, id) => settings?.models?.[provider]?.find((m) => m.id === id)?.label || spoken(id);

/** 'claude:claude-opus-5-6@high' is a model and an effort level; this takes them apart. */
export function splitAssign(value) {
  const text = String(value || '');
  if (!ASSIGN.test(text)) return { base: text === 'auto' ? 'auto' : '', effort: '' };
  const at = text.lastIndexOf('@');
  return at > 0 ? { base: text.slice(0, at), effort: text.slice(at + 1) } : { base: text, effort: '' };
}
export const joinAssign = (base, effort) => (ASSIGN.test(base || '') ? (effort ? `${base}@${effort}` : base) : base || 'auto');

/**
 * Every model a task or a leader can be pinned to, behind one "let it be decided" choice.
 * @param first    the label of that first choice, or null for none
 * @param current  a pinned value that must stay selectable even when the model left the list
 * @param only     keep one provider's models
 */
export function assignOptions(settings, { first = 'Tự động theo chính sách', firstValue = 'auto', current = '', only = null } = {}) {
  const out = first === null ? [] : [{ value: firstValue, label: first }];
  for (const provider of PROVIDERS) {
    if (only && only !== provider) continue;
    for (const model of settings?.models?.[provider] || []) {
      out.push({ value: `${provider}:${model.id}`, label: `${PROVIDER[provider]} ${model.label}` });
    }
  }
  const { base } = splitAssign(current);
  if (base && base !== 'auto' && !out.some((o) => o.value === base)) {
    const [provider, model] = [base.slice(0, base.indexOf(':')), base.slice(base.indexOf(':') + 1)];
    out.push({ value: base, label: `${PROVIDER[provider]} ${modelLabel(settings, provider, model)}` });
  }
  return out;
}

export const effortOptions = (first = 'Suy nghĩ mặc định') => [{ value: '', label: first }, ...EFFORTS.map((value) => ({ value, label: EFFORT[value] }))];

/** "Opus 5.6 · High": a seat as people read it. */
export function seatLabel(settings, seat, provider = 'claude') {
  if (!seat) return '';
  const effort = seat[`${provider}Effort`] ?? seat.effort ?? '';
  return `${modelLabel(settings, provider, seat[provider])}${effort ? ` · ${EFFORT[effort] || effort}` : ''}`;
}

/** A pinned choice as people read it: "Claude Sonnet 5.6 · Medium". */
export function assignLabel(settings, value) {
  const { base, effort } = splitAssign(value);
  if (!base || base === 'auto') return '';
  const provider = base.slice(0, base.indexOf(':'));
  return `${PROVIDER[provider]} ${modelLabel(settings, provider, base.slice(base.indexOf(':') + 1))}${effort ? ` · ${EFFORT[effort] || effort}` : ''}`;
}

export function fmtBytes(n) {
  if (!n) return '0';
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}

/** A folder's path short enough for one line: the drive, and the two folders it ends in. */
export function shortPath(path, max = 48) {
  const text = String(path || '');
  const parts = text.split(/[\\/]/).filter(Boolean);
  if (text.length <= max || parts.length < 4) return text;
  const sep = text.includes('\\') ? '\\' : '/';
  return `${text.startsWith('/') ? '/' : ''}${parts[0]}${sep}…${sep}${parts.slice(-2).join(sep)}`;
}

export const short = (text, max = 80) => {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};

/** The block the server appends to a message for the agents: where the attached files are. Not for reading on the board. */
const ATTACH_MARK = '\n\n# Attached by the user';
export const plainText = (text) => String(text ?? '').split(ATTACH_MARK)[0];
