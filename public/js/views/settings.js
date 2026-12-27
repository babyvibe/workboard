// Settings, in five parts. Every control saves as soon as it changes.
import { attr, cls, html, raw } from '../dom.js';
import { EFFORT, EFFORTS, HANDOVER, MODE, PERMISSION, PROVIDER, PROVIDERS, REVIEW, TIER, fmtAgo, fmtWhen } from '../format.js';
import { glyph, icon } from '../icons.js';
import { provider, providers, usedBy } from '../providers.js';
import { state, ui } from '../store.js';
import { agentsForm } from './agents.js';
import { connectTab } from './connect.js';
import { button, choices, command, group, notice, segmented, select, setRow, submit, toggle } from './parts.js';

const TABS = [
  ['connect', 'Kết nối'],
  ['routing', 'Điều phối'],
  ['team', 'Đội và model'],
  ['safety', 'An toàn'],
  ['app', 'Ứng dụng'],
];

// ---------------------------------------------------------------- Điều phối: who takes the work

/** From how much of its quota a provider lets each level of work go to the next one. Over 100% it keeps it until the quota is gone. */
function gates() {
  const from = ui.shift ?? state.settings.routing.shiftFrom;
  return { light: from, medium: from + 10, heavy: from + 20 };
}

const KEEPS = {
  'light,medium,heavy': 'Nhận mọi việc',
  'medium,heavy': 'Nhận việc vừa và khó',
  heavy: 'Chỉ nhận việc khó',
  'light,medium': 'Nhận việc nhẹ và vừa',
  medium: 'Chỉ nhận việc vừa',
  '': 'Nhường cho bên kế tiếp',
};

/** What a provider takes right now, by the order and the marks: { text, tone, out }. The server decides by the same rule (src/router.mjs). */
function takes(p, mode, at) {
  if (p.state === 'full') return { text: `Hết hạn mức tới ${fmtWhen(p.until)}`, tone: 'bad' };
  if (p.state !== 'ready') return { text: p.word, tone: 'muted', out: true };
  if (mode === 'save' && p.id === 'claude') return { text: 'Nhận việc khó và lập kế hoạch', tone: '' };
  const levels = mode === 'save' ? ['light', 'medium'] : ['light', 'medium', 'heavy'];
  const kept = levels.filter((level) => {
    const used = usedBy(p, state.settings.team.tiers[level]?.[p.id]);
    return used === null || at[level] > 100 || used < at[level];
  });
  return { text: KEEPS[kept.join(',')] ?? KEEPS[''], tone: kept.length ? '' : 'warn' };
}

function turn(id, i, last, mode, at) {
  const p = provider(id);
  if (!p) return '';
  const { text, tone, out } = takes(p, mode, at);
  const metered = id !== 'deepseek' && !out;
  // Hard work and planning go to Claude whatever its quota says while the rest saves it.
  const marks = metered && !(mode === 'save' && id === 'claude') ? Object.entries(at).filter(([level, x]) => x <= 100 && !(mode === 'save' && level === 'heavy')) : [];
  return html`<li class="${cls('turn', { away: out })}" data-key="turn-${id}">
    <span class="turn-n">${i + 1}</span>
    <span class="turn-who">${glyph(id)}<span class="clip">${p.name}</span></span>
    <span class="turn-room">${metered
      ? html`<span class="gauge" role="img" aria-label="Đã dùng ${p.used ?? 0}% hạn mức"><i class="${p.used >= 100 ? 'bad' : ''}" style="width:${Math.min(100, p.used ?? 0)}%"></i>${marks.map(([level, x]) => html`<b data-key="${level}" style="left:${x}%" title="Việc ${TIER[level].toLowerCase()} nhường từ ${x}%"></b>`)}</span><span class="turn-used">${p.used === null ? 'chưa đo' : `${p.used}%`}</span>`
      : out
        ? ''
        : html`<span class="small muted">Trả theo token${p.money ? `, còn ${p.money}` : ''}</span>`}</span>
    <span class="turn-word ${tone === 'muted' ? 'muted' : tone ? `tone-${tone}` : ''}">${text}${out && p.state !== 'off' ? html` <a class="link" href="#/settings/connect">Kết nối</a>` : ''}</span>
    <span class="turn-acts">
      ${button('', 'move-provider', { kind: 'ghost small', iconName: 'up', data: { provider: id, dir: -1 }, disabled: i === 0, title: `Đưa ${p.name} lên trước` })}
      ${button('', 'move-provider', { kind: 'ghost small', iconName: 'down', data: { provider: id, dir: 1 }, disabled: last, title: `Đưa ${p.name} xuống sau` })}
    </span>
  </li>`;
}

function order(mode) {
  const at = gates();
  const { shiftFrom, order: list = PROVIDERS } = state.settings.routing;
  const from = ui.shift ?? shiftFrom;
  const mark = (x) => (x > 100 ? 'khi hết hẳn' : `${x}%`);
  return group(
    'Thứ tự và ngưỡng nhường việc',
    html`<div class="rows">
      <ol class="turns">${list.map((id, i) => turn(id, i, i === list.length - 1, mode, at))}</ol>
      <div class="set tall" data-key="shift">
        <span class="about"><strong>Ngưỡng nhường việc</strong><small>Hạn mức đã dùng tới ngưỡng thì việc mới đi sang bên kế tiếp. ${mode === 'save' ? 'Việc nhẹ nhường trước, việc vừa sau.' : 'Việc nhẹ nhường trước, việc khó và lập kế hoạch giữ lại lâu nhất.'} Vạch trên mỗi thanh là các ngưỡng này.</small></span>
        <input class="range" type="range" min="30" max="100" step="5" value="${from}" style="--at:${((from - 30) / 70) * 100}%" data-change="set-shift" data-input="preview-shift" aria-label="Việc nhẹ nhường từ bao nhiêu phần trăm" aria-valuetext="${from}%" />
        <div class="marks"><span>Việc nhẹ <b>${mark(at.light)}</b></span>${mode === 'save' ? html`<span>Việc vừa <b>${mark(at.medium)}</b></span>` : html`<span>Việc vừa <b>${mark(at.medium)}</b></span><span>Việc khó <b>${mark(at.heavy)}</b></span>`}</div>
      </div>
    </div>`,
    { key: 'order', text: mode === 'save' ? 'Việc nhẹ và vừa đi lần lượt từ trên xuống, bỏ qua Claude.' : 'Việc đi lần lượt từ trên xuống: bên trên giữ việc cho tới khi chạm ngưỡng. Bên nào chưa kết nối thì bỏ qua.' },
  );
}

function routingTab() {
  const r = state.settings.routing;
  const only = PROVIDERS.includes(r.mode);
  return html`${group(
      'Ai làm việc gì',
      choices(
        'mode',
        [
          ['auto', MODE.auto.label, 'Giao lần lượt theo thứ tự bên dưới. Bên nào sắp hết hạn mức thì việc tự sang bên kế tiếp.'],
          ['save', MODE.save.label, MODE.save.hint],
          ['only', 'Chỉ một bên', 'Mọi việc chạy trên một bên bạn chọn. Hết hạn mức thì việc chờ tới khi mở lại, không sang bên khác.', only ? segmented(PROVIDERS.map((id) => [id, PROVIDER[id]]), r.mode, 'set-mode') : ''],
        ],
        only ? 'only' : r.mode,
        'pick-mode',
        'Ai làm việc gì',
      ),
      { key: 'mode' },
    )}
    ${only ? '' : order(r.mode)}
    ${group('Khi có trục trặc', html`<div class="rows">
      ${only
        ? ''
        : setRow('Tự chuyển sang bên khác', 'Một bên hết hạn mức, hết số dư hoặc quá tải thì việc đó chạy lại ở bên kế tiếp. Việc bạn đã ghim model thì chờ, không chuyển.', toggle('set-routing', r.failover, { name: 'failover', label: 'Tự chuyển sang bên khác' }), { key: 'failover' })}
      ${setRow('Thử lại với model mạnh hơn', 'Việc lỗi được chạy lại một lần ở mức khó kế tiếp trước khi báo bạn.', toggle('set-routing', r.escalate, { name: 'escalate', label: 'Thử lại với model mạnh hơn' }), { key: 'escalate' })}
    </div>`, { key: 'trouble' })}
    ${group('Số agent chạy cùng lúc', html`<div class="rows"><div class="set tall">${agentsForm('settings')}</div></div>`, { key: 'agents', text: 'Tính chung cho cả bảng. Các việc sửa những tệp khác nhau chạy song song, hai việc cùng sửa một tệp thì chạy lần lượt.' })}`;
}

// ---------------------------------------------------------------- Đội và model: which model does each level of work

const SEATS = [
  ['leader', 'Trưởng nhóm', 'Chia việc, soát kết quả'],
  ['heavy', 'Việc khó', 'Thiết kế, thay đổi rủi ro, lỗi khó tìm'],
  ['medium', 'Việc vừa', 'Thay đổi đã rõ yêu cầu'],
  ['light', 'Việc nhẹ', 'Sửa máy móc, tài liệu, tìm kiếm'],
];
const seatOf = (key) => (key === 'leader' ? state.settings.team.leader : state.settings.team.tiers[key]);
const LEVELS = [{ value: '', label: 'Mặc định' }, ...EFFORTS.map((value) => ({ value, label: EFFORT[value] }))];

function seat(key, label, id) {
  const chosen = seatOf(key);
  const list = (state.settings.models[id] || []).map((m) => ({ value: m.id, label: m.label }));
  if (chosen[id] && !list.some((o) => o.value === chosen[id])) list.push({ value: chosen[id], label: chosen[id] });
  return html`<div class="seat" data-key="seat-${key}-${id}">
    <span class="seat-who">${glyph(id)}${PROVIDER[id]}</span>
    ${select(id, list, chosen[id], { change: 'set-seat', data: { seat: key }, klass: 'small', label: `${label}: model ${PROVIDER[id]}` })}
    ${select(`${id}Effort`, LEVELS, chosen[`${id}Effort`] ?? chosen.effort ?? '', { change: 'set-seat', data: { seat: key }, klass: 'small', label: `${label}: mức suy nghĩ trên ${PROVIDER[id]}` })}
  </div>`;
}

/** The levels of work down, the providers across. Those that are not connected stay out of the way until asked for. */
function seats() {
  const team = providers().filter((p) => p.known);
  const rest = providers().filter((p) => !p.known);
  const all = !team.length || ui.open.has('seats');
  const shown = PROVIDERS.filter((id) => all || team.some((p) => p.id === id));
  return group(
    'Model cho từng mức việc',
    html`<div class="rows seats" style="--n:${shown.length}">
      <div class="seat-row head" aria-hidden="true" data-key="head"><span></span>${shown.map((id) => html`<span class="seat-who" data-key="${id}">${glyph(id)}${PROVIDER[id]}</span>`)}</div>
      ${SEATS.map(([key, label, hint]) => html`<div class="seat-row" data-key="row-${key}"><div class="seat-what"><strong>${label}</strong><small class="muted">${hint}</small></div>${shown.map((id) => seat(key, label, id))}</div>`)}
    </div>
    ${team.length && rest.length ? html`<div>${button(all ? 'Ẩn bên chưa kết nối' : `Hiện cả ${rest.map((p) => p.name).join(', ')}`, 'open-part', { kind: 'ghost small', data: { part: 'seats' } })}</div>` : ''}`,
    { key: 'seats', text: 'Trưởng nhóm, hoặc bạn, chỉ chọn độ khó của việc. Bảng này quyết định model nào làm, ô dưới là mức suy nghĩ: càng cao càng kỹ, càng chậm và tốn token.' },
  );
}

/** Which levels of work a model is set for, in words. */
const setFor = (id, model) => SEATS.filter(([key]) => seatOf(key)?.[id] === model).map(([, label]) => label);

/** What the last check of a model found: { text, tone, icon, note }. */
function found(id, model) {
  const key = `${id}:${model.id}`;
  if (ui.checking.has(key)) return { text: 'Đang kiểm tra', tone: 'muted', sign: 'spinner' };
  const hit = state.providers.models?.[key];
  if (!hit) return { text: 'Chưa kiểm tra', tone: 'muted' };
  const program = id === 'chatgpt' ? ['Codex', state.providers.chatgpt?.cli?.version] : ['Claude Code', state.providers.cli.version];
  const older = id !== 'google' && hit.cli && program[1] && hit.cli !== program[1] ? `, với ${program[0]} ${hit.cli}` : '';
  const when = `Kiểm tra ${fmtAgo(hit.at)}${older}`;
  if (!hit.ok) return { text: 'Không chạy được', tone: 'bad', sign: 'alert', note: hit.note, title: when };
  if (hit.runsAs && hit.runsAs !== model.id) return { text: 'Chạy thành model khác', tone: 'warn', sign: 'alert', note: `Claude Code đổi tên này thành ${hit.runsAs}. Dùng id đầy đủ thì luôn đúng một model.`, title: when };
  return { text: 'Chạy được', tone: 'ok', sign: 'check', title: `${when}, trả lời sau ${(hit.ms / 1000).toFixed(1)} giây` };
}

const seesImages = (id, model) => model.vision !== false && !(id === 'deepseek' && model.vision === undefined && /v4-pro|reasoner/i.test(model.id));

function modelRow(id, model) {
  const check = found(id, model);
  const seated = setFor(id, model.id);
  return html`<div class="set model" data-key="mr-${id}-${model.id}">
    <span class="about"><strong>${model.label}</strong><small><span class="mono">${model.id}</span>${seated.length ? ` · ${seated.join(', ')}` : ''}</small>${check.note ? html`<small class="tone-${check.tone}">${check.note}</small>` : ''}</span>
    <span class="model-state small ${check.tone === 'muted' ? 'muted' : `tone-${check.tone}`}" title="${check.title || ''}">${check.sign ? icon(check.sign) : ''}${check.text}</span>
    <label class="check small" title="Model này xem được ảnh đính kèm. Yêu cầu có ảnh không giao cho model không xem được ảnh."><input type="checkbox"${attr('checked', seesImages(id, model))} data-change="set-vision" data-provider="${id}" data-model="${model.id}" /><span>Xem ảnh</span></label>
    <span class="model-acts">
      ${button('', 'check-model', { kind: 'ghost small', iconName: 'retry', data: { provider: id, model: model.id }, title: 'Hỏi model này một câu rất ngắn: có chạy không, và có đúng là model đó không' })}
      ${button('', 'remove-model', { kind: 'ghost small', iconName: 'trash', data: { provider: id, model: model.id }, disabled: seated.length > 0, title: seated.length ? `Đang dùng cho ${seated.join(', ')}. Đổi ở bảng trên trước` : 'Bỏ khỏi danh sách' })}
    </span>
  </div>`;
}

const EXAMPLE = { claude: 'claude-opus-5-6', google: 'gemini-4-neon', chatgpt: 'gpt-6.3-astra', deepseek: 'deepseek-v4-pro' };
const ABOUT = {
  claude: 'Dùng id đầy đủ, như trong app Claude: tên ngắn như "opus" chạy ra model nào là tuỳ bản Claude Code.',
  google: 'Mức suy nghĩ đi kèm riêng, model nào không có mức đã chọn thì dùng mức gần nhất. Các model Claude ở đây dùng hạn mức "Claude và GPT" của gói Google, không đụng tới gói Claude.',
  chatgpt: 'Mỗi model có những mức suy nghĩ riêng, mức không có thì Codex dùng mức gần nhất.',
  deepseek: 'Chạy qua Claude Code bằng khoá API DeepSeek.',
};

function models() {
  const team = providers();
  const id = ui.modelsOf || (team.find((p) => p.known) || team[0])?.id || 'claude';
  const list = state.settings.models[id] || [];
  const bad = (one) => (state.settings.models[one] || []).some((m) => state.providers.models?.[`${one}:${m.id}`]?.ok === false);
  const missing = id === 'google' ? state.providers.google?.agy?.missing : state.providers.chatgpt?.cli?.missing;
  const sync = ['google', 'chatgpt'].includes(id)
    ? button(id === 'google' ? 'Lấy từ agy' : 'Lấy từ Codex', `${id}-sync-models`, { kind: 'ghost small', iconName: 'retry', busyKey: `${id}-sync-models`, disabled: missing, title: 'Đọc danh sách model mà tài khoản đang dùng chạy được. Không tốn token.' })
    : '';
  return group(
    'Danh sách model',
    html`<div class="model-bar">${segmented(PROVIDERS.map((one) => [one, html`${PROVIDER[one]}${bad(one) ? html` <span class="tone-bad" title="Có model không chạy được">${icon('alert', 's')}</span>` : ''}`]), id, 'set-models-of')}<span class="grow"></span>${sync}${button('Kiểm tra tất cả', 'check-all-models', { kind: 'ghost small', iconName: 'check', busyKey: 'check-all-models', title: 'Hỏi mỗi model một câu rất ngắn. Tốn vài nghìn token mỗi model.' })}</div>
    <div class="rows" data-key="models-${id}">
      ${list.length ? list.map((m) => modelRow(id, m)) : html`<p class="empty" data-key="none">Chưa có model nào của ${PROVIDER[id]}.</p>`}
      <form class="set model-add" data-key="add" data-submit="add-model" data-provider="${id}">
        <input class="input mono" name="id" data-draft autocomplete="off" spellcheck="false" aria-label="Id của model" placeholder="Id, ví dụ ${EXAMPLE[id]}" />
        <input class="input" name="label" data-draft autocomplete="off" aria-label="Tên hiển thị" placeholder="Tên hiển thị" />
        ${submit('Thêm model', { kind: 'secondary', iconName: 'plus', busyKey: 'add-model' })}
      </form>
    </div>`,
    { key: 'models', text: ABOUT[id] },
  );
}

const teamTab = () => html`${seats()}${models()}`;

// ---------------------------------------------------------------- An toàn: where the result goes, who looks at it, what an agent may do

const TOOLSETS = [
  ['auto', 'Tự động', 'Khi chia việc, trưởng nhóm đánh dấu việc nào cần bộ đầy đủ, các việc khác chạy gọn. Nên dùng.'],
  ['lean', 'Gọn', 'Sáu công cụ lõi: đọc, sửa, ghi, chạy lệnh, tìm nội dung, tìm tệp. Mỗi bước mang theo khoảng 5 tới 9 nghìn token.'],
  ['full', 'Đầy đủ', 'Thêm máy chủ MCP, skill và plugin như Claude Code của bạn. Mỗi bước mang theo khoảng 16 tới 25 nghìn token, nhiều hơn nếu bạn có nhiều máy chủ MCP.'],
];
const CAPS = [[0, 'Không giới hạn'], [500_000, '500 nghìn'], [1_500_000, '1,5 triệu'], [3_000_000, '3 triệu'], [6_000_000, '6 triệu']];

function safetyTab() {
  const run = state.settings.run;
  const cap = run.maxTokensPerRun || 0;
  const items = (map) => Object.entries(map).map(([id, one]) => [id, one.label, one.hint]);
  return html`${group(
      'Khi đội làm xong',
      html`${choices('handover', items(HANDOVER), run.handover, 'set-handover', 'Khi đội làm xong')}
        ${run.handover === 'direct' ? html`<div class="rows">${setRow('Tự commit', 'Commit đúng các tệp đội đã đổi lên nhánh đang mở, bằng tên git của bạn, tiêu đề là tên nhiệm vụ. Không đẩy lên đâu cả. Tắt thì bạn xem rồi tự commit, hoặc bấm Commit trên nhiệm vụ.', toggle('set-autocommit', run.autoCommit, { name: 'autoCommit', label: 'Tự commit' }))}</div>` : ''}`,
      { key: 'handover', text: 'Trong lúc làm, đội luôn ở thư mục riêng để nhiều agent không đè lên nhau. Ở đây chọn kết quả về đâu. Từng dự án đặt riêng được.' },
    )}
    ${group(
      'Trưởng nhóm soát lại',
      html`${choices('review', items(REVIEW), run.review, 'set-review', 'Trưởng nhóm soát lại')}
        <div class="rows">${setRow('Số lần được trả lại', 'Hết số lần này mà vẫn chưa đạt thì việc dừng lại chờ bạn: nhận, nhắn agent sửa tiếp, hay làm lại.', select('reviewRounds', [1, 2, 3, 4, 5].map((n) => ({ value: n, label: `${n} lần` })), run.reviewRounds || 2, { change: 'set-run', disabled: run.review === 'off', label: 'Số lần được trả lại' }))}</div>`,
      { key: 'review', text: 'Trưởng nhóm đối chiếu kết quả với điều đã giao. Chưa đúng thì trả về cho chính agent đã làm rồi soát lại. Từng luồng và từng nhiệm vụ chọn riêng được.' },
    )}
    ${group('Bạn duyệt', html`<div class="rows">
      ${setRow('Tôi duyệt từng việc', 'Mỗi việc sửa mã dừng lại chờ bạn duyệt, sau khi trưởng nhóm soát. Tắt thì đội chạy hết rồi bạn xem một lần ở cuối.', toggle('set-approval', run.approval === 'each', { name: 'approval', label: 'Tôi duyệt từng việc' }), { key: 'approval' })}
      ${setRow('Viết tổng kết khi trưởng nhóm không soát', 'Một lượt ngắn bằng model mức nhẹ: đã làm gì, cần xem gì. Khi trưởng nhóm có soát thì kết luận của trưởng nhóm đã là tổng kết.', toggle('set-run', run.autoReport, { name: 'autoReport', label: 'Viết tổng kết cuối nhiệm vụ' }), { key: 'report' })}
    </div>`, { key: 'approval' })}
    ${group(
      'Khi agent cần chạy lệnh',
      html`${choices('permission', items(PERMISSION), run.permission, 'set-permission', 'Khi agent cần chạy lệnh')}
        ${provider('google')?.known && run.permission === 'ask' ? notice({ flat: true, key: 'agy', text: 'Google (agy) không dừng lại hỏi giữa chừng được. Lệnh nào nó cần hỏi thì bị từ chối và việc dừng lại báo bạn.' }) : ''}`,
      { key: 'permission', text: 'Agent luôn được sửa tệp trong thư mục làm việc. Phần này nói về lệnh shell và công cụ cần duyệt. Lệnh đẩy mã lên remote luôn bị chặn. Từng dự án đặt riêng được.' },
    )}
    ${group(
      'Bộ công cụ và token',
      html`${choices('toolset', TOOLSETS, ['lean', 'full'].includes(run.toolset) ? run.toolset : 'auto', 'set-toolset', 'Bộ công cụ của agent')}
        <div class="rows">${setRow('Giới hạn token cho một lượt', 'Lượt nào vượt mức này bị dừng và báo bạn, không tự chạy lại. Một việc bình thường ở bộ gọn dùng vài chục nghìn token.', select('maxTokensPerRun', [...CAPS, ...(CAPS.some(([n]) => n === cap) ? [] : [[cap, new Intl.NumberFormat('vi-VN').format(cap)]])].map(([value, label]) => ({ value, label })), cap, { change: 'set-run', label: 'Giới hạn token cho một lượt' }))}</div>`,
      { key: 'toolset', text: 'Mỗi bước của agent đều gửi lại phần mô tả công cụ, nên phần này càng gọn thì mỗi việc càng ít token.' },
    )}
    ${group('Khi hai việc sửa đụng nhau', html`<div class="rows">${setRow('Để agent của việc đó tự gộp', 'Không bên nào bị ghi đè: phần của mỗi việc nằm nguyên trên nhánh của nó. Agent gộp xong thì Workboard kiểm tra từng dòng mỗi bên đã thêm, nghi thiếu là giữ lại chờ bạn xem. Tắt thì mọi lần đụng nhau đều chờ bạn.', toggle('set-run', run.autoResolve, { name: 'autoResolve', label: 'Để agent tự gộp' }))}</div>`, { key: 'merge' })}`;
}

// ---------------------------------------------------------------- Ứng dụng: this board itself

const reduced = matchMedia('(prefers-reduced-motion: reduce)');

function notify() {
  const on = state.settings.ui.notify;
  const may = typeof Notification === 'undefined' ? 'none' : Notification.permission;
  return html`<div class="rows">${setRow('Báo khi cần bạn hoặc khi xong việc', 'Hiện thông báo của máy khi bạn đang ở cửa sổ khác.', toggle('set-notify', on && may !== 'none', { name: 'notify', label: 'Báo khi cần bạn hoặc khi xong việc', disabled: may === 'none' }))}</div>
    ${on && may === 'default' ? notice({ flat: true, iconName: 'bell', key: 'ask', text: 'Trình duyệt chưa cho trang này hiện thông báo.', actions: button('Cho phép', 'ask-notify') }) : ''}
    ${on && may === 'denied' ? notice({ tone: 'warn', flat: true, iconName: 'bell', key: 'denied', text: 'Trình duyệt đang chặn thông báo của trang này. Mở lại ở phần quyền của trang, cạnh ô địa chỉ.' }) : ''}
    ${may === 'none' ? notice({ flat: true, iconName: 'bell', key: 'no', text: 'Trình duyệt này không có thông báo.' }) : ''}`;
}

function appTab() {
  const { claudeLink: link, port, version, platform, nodeFault } = state.server || {};
  const noClaude = state.providers.cli?.missing;
  return html`${group('Hiển thị', html`<div class="rows">
      ${setRow('Giao diện', '', segmented([['light', 'Sáng'], ['dark', 'Tối']], state.settings.ui.theme === 'light' ? 'light' : 'dark', 'set-theme'), { key: 'theme' })}
      ${setRow('Chuyển động', reduced.matches ? 'Máy của bạn đang đặt giảm chuyển động nên các hình đứng yên.' : 'Chấm chạy trên hình tổng quan và trên workflow khi đội đang làm.', toggle('toggle-motion', ui.motion && !reduced.matches, { name: 'motion', label: 'Chuyển động', disabled: reduced.matches }), { key: 'motion' })}
    </div>`, { key: 'look' })}
    ${group('Thông báo', notify(), { key: 'notify' })}
    ${group(
      'Giao việc ngay trong Claude Code',
      html`<div class="rows">
        ${setRow(html`Công cụ Workboard ${link?.installed ? html`<span class="tone-ok">đã cài</span>` : ''}`, link?.other
          ? html`Đang nối với một bản Workboard khác trên máy này: <code>${link.other}</code>`
          : 'Thêm mục "workboard" vào danh sách máy chủ MCP của Claude Code. Phiên đang mở cần mở lại để thấy.', link?.installed
          ? button('Gỡ', 'claude-link', { kind: 'ghost', data: { op: 'remove' }, busyKey: 'claude-link', key: 'remove' })
          : link?.other
            ? button('Chuyển sang bản này', 'ask-claude-link', { kind: 'secondary', iconName: 'link', busyKey: 'claude-link', disabled: noClaude, key: 'move' })
            : button('Cài vào Claude Code', 'claude-link', { kind: 'primary', iconName: 'link', data: { op: 'install' }, busyKey: 'claude-link', disabled: noClaude, key: 'install' }), { key: 'link' })}
        ${link?.command && !link.installed && !link.other ? html`<div class="set tall" data-key="line"><span class="about"><small>Hoặc tự chạy lệnh này trong terminal:</small></span>${command(link.command)}</div>` : ''}
      </div>
      ${noClaude ? notice({ tone: 'warn', flat: true, key: 'no-claude', text: 'Máy này chưa có Claude Code nên chưa cài được.' }) : ''}`,
      { key: 'mcp', text: 'Cài một lần. Sau đó trong phiên chat Claude nào bạn cũng chỉ cần nói "chia việc này cho đội": Claude giao việc qua Workboard, còn bạn theo dõi trên bảng này.' },
    )}
    ${group('Máy chủ', html`<div class="rows">
      ${setRow('Địa chỉ', 'Chỉ mở được trên máy này.', command(`http://127.0.0.1:${port || location.port}`, 'Chép địa chỉ'), { key: 'address' })}
      ${platform === 'win32' ? setRow('Mở nhanh', 'Chạy lệnh này ở thư mục Workboard: có biểu tượng trên màn hình và trong Start, bấm là mở bảng trong cửa sổ riêng.', command('node scripts/shortcuts.mjs'), { key: 'shortcut' }) : ''}
      ${setRow('Tắt Workboard', 'Máy chủ chạy nền, không có cửa sổ để đóng, nên tắt ở đây.', button('Tắt', 'ask-quit', { kind: 'danger', iconName: 'stop' }), { key: 'quit' })}
    </div>
    ${nodeFault ? notice({ tone: 'warn', flat: true, key: 'node', text: nodeFault, actions: html`<a class="btn small" href="https://nodejs.org/en/download" target="_blank" rel="noopener noreferrer">Tải Node.js</a>` }) : ''}
    ${version ? html`<p class="small muted">Workboard ${version}</p>` : ''}`, { key: 'server' })}`;
}

// ---------------------------------------------------------------- the page

const BODY = { connect: connectTab, routing: routingTab, team: teamTab, safety: safetyTab, app: appTab };

export function settingsPage() {
  const tab = BODY[ui.settingsTab] ? ui.settingsTab : 'connect';
  return html`<div class="page narrow" data-key="settings">
    <div class="page-head"><div><h1>Cài đặt</h1></div></div>
    <nav class="tabs" aria-label="Các phần của cài đặt">${TABS.map(([id, label]) => html`<a class="${cls({ on: id === tab })}" data-key="tab-${id}" href="#/settings/${id}"${id === tab ? raw(' aria-current="page"') : ''}>${label}</a>`)}</nav>
    <div class="settings-col" data-key="part-${tab}">${BODY[tab]()}</div>
  </div>`;
}
