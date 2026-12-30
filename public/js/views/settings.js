// Settings, in five parts. Every control saves as soon as it changes.
import { attr, cls, html, raw } from '../dom.js';
import { EFFORT, EFFORTS, HANDOVER, MODE, PERMISSION, PRESET, PROVIDER, PROVIDERS, REVIEW, TIER, fmtAgo, fmtWhen } from '../format.js';
import { bi, isVi, lang, t } from '../i18n.js';
import { glyph, icon } from '../icons.js';
import { provider, providers, usedBy } from '../providers.js';
import { state, ui } from '../store.js';
import { agentsForm } from './agents.js';
import { connectTab } from './connect.js';
import { button, choices, command, group, notice, segmented, select, setRow, submit, toggle } from './parts.js';

const settingsTabs = () => [
  ['connect', t('Connections', 'Kết nối')],
  ['routing', t('Routing', 'Điều phối')],
  ['team', t('Team & models', 'Đội và model')],
  ['safety', t('Safety', 'An toàn')],
  ['app', t('App', 'Ứng dụng')],
];

// ---------------------------------------------------------------- Routing: who takes the work

/** From how much of its quota a provider lets each level of work go to the next one. Over 100% it keeps it until the quota is gone. */
function gates() {
  const from = ui.shift ?? state.settings.routing.shiftFrom;
  return { light: from, medium: from + 10, heavy: from + 20 };
}

const KEEPS = bi(
  {
    'light,medium,heavy': 'Takes all tasks',
    'medium,heavy': 'Takes medium & heavy tasks',
    heavy: 'Heavy tasks only',
    'light,medium': 'Takes light & medium tasks',
    medium: 'Medium tasks only',
    '': 'Defers to next provider',
  },
  {
    'light,medium,heavy': 'Nhận mọi việc',
    'medium,heavy': 'Nhận việc vừa và khó',
    heavy: 'Chỉ nhận việc khó',
    'light,medium': 'Nhận việc nhẹ và vừa',
    medium: 'Chỉ nhận việc vừa',
    '': 'Nhường cho bên kế tiếp',
  },
);

/** What a provider takes right now, by the order and the marks: { text, tone, out }. The server decides by the same rule (src/router.mjs). */
function takes(p, mode, at) {
  if (p.state === 'full') return { text: t(`At limit until ${fmtWhen(p.until)}`, `Hết hạn mức tới ${fmtWhen(p.until)}`), tone: 'bad' };
  if (p.state !== 'ready') return { text: p.word, tone: 'muted', out: true };
  if (mode === 'save' && p.id === 'claude') return { text: t('Handles heavy tasks and planning', 'Nhận việc khó và lập kế hoạch'), tone: '' };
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
      ? html`<span class="gauge" role="img" aria-label="${t(`${p.used ?? 0}% of quota used`, `Đã dùng ${p.used ?? 0}% hạn mức`)}"><i class="${p.used >= 100 ? 'bad' : ''}" style="width:${Math.min(100, p.used ?? 0)}%"></i>${marks.map(([level, x]) => html`<b data-key="${level}" style="left:${x}%" title="${t(`${TIER[level]} tasks shift at ${x}%`, `Việc ${TIER[level].toLowerCase()} nhường từ ${x}%`)}"></b>`)}</span><span class="turn-used">${p.used === null ? t('unmeasured', 'chưa đo') : `${p.used}%`}</span>`
      : out
        ? ''
        : html`<span class="small muted">${t(`Pay per token${p.money ? `, ${p.money} left` : ''}`, `Trả theo token${p.money ? `, còn ${p.money}` : ''}`)}</span>`}</span>
    <span class="turn-word ${tone === 'muted' ? 'muted' : tone ? `tone-${tone}` : ''}">${text}${out && p.state !== 'off' ? html` <a class="link" href="#/settings/connect">${t('Connect', 'Kết nối')}</a>` : ''}</span>
    <span class="turn-acts">
      ${button('', 'move-provider', { kind: 'ghost small', iconName: 'up', data: { provider: id, dir: -1 }, disabled: i === 0, title: t(`Move ${p.name} up`, `Đưa ${p.name} lên trước`) })}
      ${button('', 'move-provider', { kind: 'ghost small', iconName: 'down', data: { provider: id, dir: 1 }, disabled: last, title: t(`Move ${p.name} down`, `Đưa ${p.name} xuống sau`) })}
    </span>
  </li>`;
}

function order(mode) {
  const at = gates();
  const { shiftFrom, order: list = PROVIDERS } = state.settings.routing;
  const from = ui.shift ?? shiftFrom;
  const mark = (x) => (x > 100 ? t('when exhausted', 'khi hết hẳn') : `${x}%`);
  return group(
    t('Order & overflow thresholds', 'Thứ tự và ngưỡng nhường việc'),
    html`<div class="rows">
      <ol class="turns">${list.map((id, i) => turn(id, i, i === list.length - 1, mode, at))}</ol>
      <div class="set tall" data-key="shift">
        <span class="about"><strong>${t('Overflow threshold', 'Ngưỡng nhường việc')}</strong><small>${t(`When usage reaches a threshold, new tasks overflow to the next provider. ${mode === 'save' ? 'Light tasks overflow first, then medium.' : 'Light tasks overflow first; heavy tasks and planning stay longest.'} Markers on each bar show these thresholds.`, `Hạn mức đã dùng tới ngưỡng thì việc mới đi sang bên kế tiếp. ${mode === 'save' ? 'Việc nhẹ nhường trước, việc vừa sau.' : 'Việc nhẹ nhường trước, việc khó và lập kế hoạch giữ lại lâu nhất.'} Vạch trên mỗi thanh là các ngưỡng này.`)}</small></span>
        <input class="range" type="range" min="30" max="100" step="5" value="${from}" style="--at:${((from - 30) / 70) * 100}%" data-change="set-shift" data-input="preview-shift" aria-label="${t('Percentage at which light tasks overflow', 'Việc nhẹ nhường từ bao nhiêu phần trăm')}" aria-valuetext="${from}%" />
        <div class="marks"><span>${t('Light', 'Việc nhẹ')} <b>${mark(at.light)}</b></span>${mode === 'save' ? html`<span>${t('Medium', 'Việc vừa')} <b>${mark(at.medium)}</b></span>` : html`<span>${t('Medium', 'Việc vừa')} <b>${mark(at.medium)}</b></span><span>${t('Heavy', 'Việc khó')} <b>${mark(at.heavy)}</b></span>`}</div>
      </div>
    </div>`,
    {
      key: 'order',
      text:
        mode === 'save'
          ? t('Light and medium tasks go down the list, skipping Claude.', 'Việc nhẹ và vừa đi lần lượt từ trên xuống, bỏ qua Claude.')
          : t('Tasks go down the list: each provider keeps work until it hits a threshold. Unconnected providers are skipped.', 'Việc đi lần lượt từ trên xuống: bên trên giữ việc cho tới khi chạm ngưỡng. Bên nào chưa kết nối thì bỏ qua.'),
    },
  );
}

function routingTab() {
  const r = state.settings.routing;
  const only = PROVIDERS.includes(r.mode);
  return html`${group(
      t('Who handles what', 'Ai làm việc gì'),
      choices(
        'mode',
        [
          ['auto', MODE.auto.label, t('Route down the priority order below. When a provider nears its limit, tasks move to the next one.', 'Giao lần lượt theo thứ tự bên dưới. Bên nào sắp hết hạn mức thì việc tự sang bên kế tiếp.')],
          ['save', MODE.save.label, MODE.save.hint],
          ['only', t('Single provider', 'Chỉ một bên'), t('Run everything on one chosen provider. When it hits its limit, tasks wait until it resets.', 'Mọi việc chạy trên một bên bạn chọn. Hết hạn mức thì việc chờ tới khi mở lại, không sang bên khác.'), only ? segmented(PROVIDERS.map((id) => [id, PROVIDER[id]]), r.mode, 'set-mode') : ''],
        ],
        only ? 'only' : r.mode,
        'pick-mode',
        t('Who handles what', 'Ai làm việc gì'),
      ),
      { key: 'mode' },
    )}
    ${only ? '' : order(r.mode)}
    ${group(t('Fallback & recovery', 'Khi có trục trặc'), html`<div class="rows">
      ${only
        ? ''
        : setRow(t('Automatic failover', 'Tự chuyển sang bên khác'), t('If a provider hits its limit, runs out of credit, or is overloaded, retry on the next provider. Tasks pinned to a specific model wait instead.', 'Một bên hết hạn mức, hết số dư hoặc quá tải thì việc đó chạy lại ở bên kế tiếp. Việc bạn đã ghim model thì chờ, không chuyển.'), toggle('set-routing', r.failover, { name: 'failover', label: t('Automatic failover', 'Tự chuyển sang bên khác') }), { key: 'failover' })}
      ${setRow(t('Escalate on failure', 'Thử lại với model mạnh hơn'), t('Retry a failed task once on the next tier up before alerting you.', 'Việc lỗi được chạy lại một lần ở mức khó kế tiếp trước khi báo bạn.'), toggle('set-routing', r.escalate, { name: 'escalate', label: t('Escalate on failure', 'Thử lại với model mạnh hơn') }), { key: 'escalate' })}
    </div>`, { key: 'trouble' })}
    ${group(t('Concurrent agents', 'Số agent chạy cùng lúc'), html`<div class="rows"><div class="set tall">${agentsForm('settings')}</div></div>`, { key: 'agents', text: t('Shared across the whole board. Tasks editing different files run in parallel; tasks touching the same file run sequentially.', 'Tính chung cho cả bảng. Các việc sửa những tệp khác nhau chạy song song, hai việc cùng sửa một tệp thì chạy lần lượt.') })}`;
}

// ---------------------------------------------------------------- Team & models: which model does each level of work

const seatsMeta = () => [
  ['leader', t('Leader', 'Trưởng nhóm'), t('Plans tasks, reviews results', 'Chia việc, soát kết quả')],
  ['heavy', t('Heavy', 'Việc khó'), t('Design, risky changes, hard bugs', 'Thiết kế, thay đổi rủi ro, lỗi khó tìm')],
  ['medium', t('Medium', 'Việc vừa'), t('Well-defined changes', 'Thay đổi đã rõ yêu cầu')],
  ['light', t('Light', 'Việc nhẹ'), t('Mechanical edits, docs, search', 'Sửa máy móc, tài liệu, tìm kiếm')],
];
const seatOf = (key) => (key === 'leader' ? state.settings.team.leader : state.settings.team.tiers[key]);
const effortLevels = () => [{ value: '', label: t('Default', 'Mặc định') }, ...EFFORTS.map((value) => ({ value, label: EFFORT[value] }))];

function seat(key, label, id) {
  const chosen = seatOf(key);
  const list = (state.settings.models[id] || []).map((m) => ({ value: m.id, label: m.label }));
  if (chosen[id] && !list.some((o) => o.value === chosen[id])) list.push({ value: chosen[id], label: chosen[id] });
  return html`<div class="seat" data-key="seat-${key}-${id}">
    <span class="seat-who">${glyph(id)}${PROVIDER[id]}</span>
    ${select(id, list, chosen[id], { change: 'set-seat', data: { seat: key }, klass: 'small', label: t(`${label}: ${PROVIDER[id]} model`, `${label}: model ${PROVIDER[id]}`) })}
    ${select(`${id}Effort`, effortLevels(), chosen[`${id}Effort`] ?? chosen.effort ?? '', { change: 'set-seat', data: { seat: key }, klass: 'small', label: t(`${label}: reasoning effort on ${PROVIDER[id]}`, `${label}: mức suy nghĩ trên ${PROVIDER[id]}`) })}
  </div>`;
}

/** The levels of work down, the providers across. Those that are not connected stay out of the way until asked for. */
function seats() {
  const team = providers().filter((p) => p.known);
  const rest = providers().filter((p) => !p.known);
  const all = !team.length || ui.open.has('seats');
  const shown = PROVIDERS.filter((id) => all || team.some((p) => p.id === id));
  return group(
    t('Models by task tier', 'Model cho từng mức việc'),
    html`<div class="rows seats" style="--n:${shown.length}">
      <div class="seat-row head" aria-hidden="true" data-key="head"><span></span>${shown.map((id) => html`<span class="seat-who" data-key="${id}">${glyph(id)}${PROVIDER[id]}</span>`)}</div>
      ${seatsMeta().map(([key, label, hint]) => html`<div class="seat-row" data-key="row-${key}"><div class="seat-what"><strong>${label}</strong><small class="muted">${hint}</small></div>${shown.map((id) => seat(key, label, id))}</div>`)}
    </div>
    ${team.length && rest.length ? html`<div>${button(all ? t('Hide unconnected providers', 'Ẩn bên chưa kết nối') : t(`Show ${rest.map((p) => p.name).join(', ')} too`, `Hiện cả ${rest.map((p) => p.name).join(', ')}`), 'open-part', { kind: 'ghost small', data: { part: 'seats' } })}</div>` : ''}`,
    { key: 'seats', text: t('The leader (or you) only picks a task tier. This table decides which model runs it; the lower selector sets reasoning effort—higher is more thorough, slower, and uses more tokens.', 'Trưởng nhóm, hoặc bạn, chỉ chọn độ khó của việc. Bảng này quyết định model nào làm, ô dưới là mức suy nghĩ: càng cao càng kỹ, càng chậm và tốn token.') },
  );
}

/** Which levels of work a model is set for, in words. */
const setFor = (id, model) => seatsMeta().filter(([key]) => seatOf(key)?.[id] === model).map(([, label]) => label);

/** What the last check of a model found: { text, tone, icon, note }. */
function found(id, model) {
  const key = `${id}:${model.id}`;
  if (ui.checking.has(key)) return { text: t('Checking', 'Đang kiểm tra'), tone: 'muted', sign: 'spinner' };
  const hit = state.providers.models?.[key];
  if (!hit) return { text: t('Not checked', 'Chưa kiểm tra'), tone: 'muted' };
  const program = id === 'chatgpt' ? ['Codex', state.providers.chatgpt?.cli?.version] : ['Claude Code', state.providers.cli.version];
  const older = id !== 'google' && hit.cli && program[1] && hit.cli !== program[1] ? t(`, with ${program[0]} ${hit.cli}`, `, với ${program[0]} ${hit.cli}`) : '';
  const when = t(`Checked ${fmtAgo(hit.at)}${older}`, `Kiểm tra ${fmtAgo(hit.at)}${older}`);
  if (!hit.ok) return { text: t('Failed', 'Không chạy được'), tone: 'bad', sign: 'alert', note: hit.note, title: when };
  if (hit.runsAs && hit.runsAs !== model.id) return { text: t('Ran as another model', 'Chạy thành model khác'), tone: 'warn', sign: 'alert', note: t(`Claude Code resolved this alias to ${hit.runsAs}. Use the full model ID to pin a specific model.`, `Claude Code đổi tên này thành ${hit.runsAs}. Dùng id đầy đủ thì luôn đúng một model.`), title: when };
  return { text: t('Working', 'Chạy được'), tone: 'ok', sign: 'check', title: t(`${when}, replied in ${(hit.ms / 1000).toFixed(1)}s`, `${when}, trả lời sau ${(hit.ms / 1000).toFixed(1)} giây`) };
}

const seesImages = (id, model) => model.vision !== false && !(id === 'deepseek' && model.vision === undefined && /v4-pro|reasoner/i.test(model.id));

function modelRow(id, model) {
  const check = found(id, model);
  const seated = setFor(id, model.id);
  return html`<div class="set model" data-key="mr-${id}-${model.id}">
    <span class="about"><strong>${model.label}</strong><small><span class="mono">${model.id}</span>${seated.length ? ` · ${seated.join(', ')}` : ''}</small>${check.note ? html`<small class="tone-${check.tone}">${check.note}</small>` : ''}</span>
    <span class="model-state small ${check.tone === 'muted' ? 'muted' : `tone-${check.tone}`}" title="${check.title || ''}">${check.sign ? icon(check.sign) : ''}${check.text}</span>
    <label class="check small" title="${t('This model can view attached images. Requests with images will not be routed to models without vision.', 'Model này xem được ảnh đính kèm. Yêu cầu có ảnh không giao cho model không xem được ảnh.')}"><input type="checkbox"${attr('checked', seesImages(id, model))} data-change="set-vision" data-provider="${id}" data-model="${model.id}" /><span>${t('Vision', 'Xem ảnh')}</span></label>
    <span class="model-acts">
      ${button('', 'check-model', { kind: 'ghost small', iconName: 'retry', data: { provider: id, model: model.id }, title: t('Send a short probe to verify this model responds and matches its ID', 'Hỏi model này một câu rất ngắn: có chạy không, và có đúng là model đó không') })}
      ${button('', 'remove-model', { kind: 'ghost small', iconName: 'trash', data: { provider: id, model: model.id }, disabled: seated.length > 0, title: seated.length ? t(`In use for ${seated.join(', ')}. Reassign in the table above first`, `Đang dùng cho ${seated.join(', ')}. Đổi ở bảng trên trước`) : t('Remove from list', 'Bỏ khỏi danh sách') })}
    </span>
  </div>`;
}

const EXAMPLE = { claude: 'claude-opus-5-6', google: 'gemini-4-neon', chatgpt: 'gpt-6.3-astra', deepseek: 'deepseek-v4-pro' };
const ABOUT = bi(
  {
    claude: 'Use full model IDs (as in the Claude app); short aliases like "opus" depend on your Claude Code version.',
    google: 'Each model supports its own effort levels; unsupported levels fall back to the nearest one. Claude models here use your Google plan\'s "Claude & GPT" quota, not your Claude plan.',
    chatgpt: 'Each model supports its own effort levels; Codex falls back to the nearest available one.',
    deepseek: 'Runs through Claude Code using your DeepSeek API key.',
  },
  {
    claude: 'Dùng id đầy đủ, như trong app Claude: tên ngắn như "opus" chạy ra model nào là tuỳ bản Claude Code.',
    google: 'Mức suy nghĩ đi kèm riêng, model nào không có mức đã chọn thì dùng mức gần nhất. Các model Claude ở đây dùng hạn mức "Claude và GPT" của gói Google, không đụng tới gói Claude.',
    chatgpt: 'Mỗi model có những mức suy nghĩ riêng, mức không có thì Codex dùng mức gần nhất.',
    deepseek: 'Chạy qua Claude Code bằng khoá API DeepSeek.',
  },
);

function models() {
  const team = providers();
  const id = ui.modelsOf || (team.find((p) => p.known) || team[0])?.id || 'claude';
  const list = state.settings.models[id] || [];
  const bad = (one) => (state.settings.models[one] || []).some((m) => state.providers.models?.[`${one}:${m.id}`]?.ok === false);
  const missing = id === 'google' ? state.providers.google?.agy?.missing : state.providers.chatgpt?.cli?.missing;
  const sync = ['google', 'chatgpt'].includes(id)
    ? button(id === 'google' ? t('Sync from agy', 'Lấy từ agy') : t('Sync from Codex', 'Lấy từ Codex'), `${id}-sync-models`, { kind: 'ghost small', iconName: 'retry', busyKey: `${id}-sync-models`, disabled: missing, title: t('Read available models from the active account. Uses no tokens.', 'Đọc danh sách model mà tài khoản đang dùng chạy được. Không tốn token.') })
    : '';
  return group(
    t('Model list', 'Danh sách model'),
    html`<div class="model-bar">${segmented(PROVIDERS.map((one) => [one, html`${PROVIDER[one]}${bad(one) ? html` <span class="tone-bad" title="${t('Some models failed check', 'Có model không chạy được')}">${icon('alert', 's')}</span>` : ''}`]), id, 'set-models-of')}<span class="grow"></span>${sync}${button(t('Check all', 'Kiểm tra tất cả'), 'check-all-models', { kind: 'ghost small', iconName: 'check', busyKey: 'check-all-models', title: t('Send a short probe to each model. Uses a few thousand tokens per model.', 'Hỏi mỗi model một câu rất ngắn. Tốn vài nghìn token mỗi model.') })}</div>
    <div class="rows" data-key="models-${id}">
      ${list.length ? list.map((m) => modelRow(id, m)) : html`<p class="empty" data-key="none">${t(`No ${PROVIDER[id]} models configured yet.`, `Chưa có model nào của ${PROVIDER[id]}.`)}</p>`}
      <form class="set model-add" data-key="add" data-submit="add-model" data-provider="${id}">
        <input class="input mono" name="id" data-draft autocomplete="off" spellcheck="false" aria-label="${t('Model ID', 'Id của model')}" placeholder="${t(`ID, e.g. ${EXAMPLE[id]}`, `Id, ví dụ ${EXAMPLE[id]}`)}" />
        <input class="input" name="label" data-draft autocomplete="off" aria-label="${t('Display name', 'Tên hiển thị')}" placeholder="${t('Display name', 'Tên hiển thị')}" />
        ${submit(t('Add model', 'Thêm model'), { kind: 'secondary', iconName: 'plus', busyKey: 'add-model' })}
      </form>
    </div>`,
    { key: 'models', text: ABOUT[id] },
  );
}

const teamTab = () => html`${seats()}${models()}`;

// ---------------------------------------------------------------- Safety: where the result goes, who looks at it, what an agent may do

const toolsets = () => [
  ['auto', t('Auto', 'Tự động'), t('When planning, the leader marks which tasks need the full toolset; others run lean. Recommended.', 'Khi chia việc, trưởng nhóm đánh dấu việc nào cần bộ đầy đủ, các việc khác chạy gọn. Nên dùng.')],
  ['lean', t('Lean', 'Gọn'), t('Six core tools: read, edit, write, run command, grep, glob. About 5k–9k tokens per step.', 'Sáu công cụ lõi: đọc, sửa, ghi, chạy lệnh, tìm nội dung, tìm tệp. Mỗi bước mang theo khoảng 5 tới 9 nghìn token.')],
  ['full', t('Full', 'Đầy đủ'), t('Adds MCP servers, skills, and plugins from your Claude Code setup. About 16k–25k tokens per step, or more with many MCP servers.', 'Thêm máy chủ MCP, skill và plugin như Claude Code của bạn. Mỗi bước mang theo khoảng 16 tới 25 nghìn token, nhiều hơn nếu bạn có nhiều máy chủ MCP.')],
];
const caps = () => [[0, t('Unlimited', 'Không giới hạn')], [500_000, t('500k', '500 nghìn')], [1_500_000, t('1.5M', '1,5 triệu')], [3_000_000, t('3M', '3 triệu')], [6_000_000, t('6M', '6 triệu')]];
const missionCaps = () => [[0, t('Unlimited', 'Không giới hạn')], [2_000_000, t('2M', '2 triệu')], [5_000_000, t('5M', '5 triệu')], [10_000_000, t('10M', '10 triệu')], [20_000_000, t('20M', '20 triệu')]];
const stallMins = () => [[0, t('Off', 'Tắt')], [5, t('5 min', '5 phút')], [10, t('10 min', '10 phút')], [20, t('20 min', '20 phút')], [30, t('30 min', '30 phút')]];

const PRESET_DEF = {
  economy: { shiftFrom: 55, toolset: 'lean', review: 'risk', reviewRounds: 1, autoReport: false, maxTokensPerRun: 800_000 },
  balanced: { shiftFrom: 70, toolset: 'auto', review: 'mission', reviewRounds: 2, autoReport: false, maxTokensPerRun: 1_500_000 },
  thorough: { shiftFrom: 85, toolset: 'auto', review: 'both', reviewRounds: 3, autoReport: true, maxTokensPerRun: 3_000_000 },
};

function currentPreset() {
  const r = state.settings.run || {};
  const shiftFrom = state.settings.routing?.shiftFrom;
  for (const [id, p] of Object.entries(PRESET_DEF)) {
    if (
      shiftFrom === p.shiftFrom &&
      r.toolset === p.toolset &&
      r.review === p.review &&
      r.reviewRounds === p.reviewRounds &&
      Boolean(r.autoReport) === p.autoReport &&
      r.maxTokensPerRun === p.maxTokensPerRun
    ) {
      return id;
    }
  }
  return 'custom';
}

function safetyTab() {
  const run = state.settings.run;
  const cap = run.maxTokensPerRun || 0;
  const missionCap = run.maxTokensPerMission || 0;
  const stallMin = run.stallMinutes ?? 10;
  const preset = currentPreset();
  const items = (map) => Object.entries(map).map(([id, one]) => [id, one.label, one.hint]);
  const capList = caps();
  const missionCapList = missionCaps();
  const stallList = stallMins();
  const numFmt = new Intl.NumberFormat(isVi() ? 'vi-VN' : 'en-US');
  return html`${group(
      t('Operating preset', 'Chế độ vận hành'),
      html`<div class="rows">${setRow(
        PRESET[preset].label,
        PRESET[preset].hint,
        segmented([['economy', PRESET.economy.label, PRESET.economy.hint], ['balanced', PRESET.balanced.label, PRESET.balanced.hint], ['thorough', PRESET.thorough.label, PRESET.thorough.hint]], preset, 'set-preset'),
        { key: 'preset' },
      )}</div>`,
      { key: 'preset', text: t('Quickly pick a balance between token cost and review thoroughness. Changing individual options below switches to Custom.', 'Chọn nhanh một cấu hình cân đối giữa chi phí token và độ kỹ lưỡng khi soát. Sửa riêng mục bên dưới thì chuyển sang Tuỳ chỉnh.') },
    )}
    ${group(
      t('When the team finishes', 'Khi đội làm xong'),
      html`${choices('handover', items(HANDOVER), run.handover, 'set-handover', t('When the team finishes', 'Khi đội làm xong'))}
        ${run.handover === 'direct' ? html`<div class="rows">${setRow(t('Auto-commit', 'Tự commit'), t('Commit only the files changed by the team onto the active branch using your git identity and the mission title. Never pushes. Turn off to review and commit manually.', 'Commit đúng các tệp đội đã đổi lên nhánh đang mở, bằng tên git của bạn, tiêu đề là tên nhiệm vụ. Không đẩy lên đâu cả. Tắt thì bạn xem rồi tự commit, hoặc bấm Commit trên nhiệm vụ.'), toggle('set-autocommit', run.autoCommit, { name: 'autoCommit', label: t('Auto-commit', 'Tự commit') }))}</div>` : ''}`,
      { key: 'handover', text: t('While working, agents stay in isolated worktrees so they never overwrite each other. Choose where results go here. Can be overridden per project.', 'Trong lúc làm, đội luôn ở thư mục riêng để nhiều agent không đè lên nhau. Ở đây chọn kết quả về đâu. Từng dự án đặt riêng được.') },
    )}
    ${group(
      t('Leader review', 'Trưởng nhóm soát lại'),
      html`${choices('review', items(REVIEW), run.review, 'set-review', t('Leader review', 'Trưởng nhóm soát lại'))}
        <div class="rows">${setRow(t('Max revision rounds', 'Số lần được trả lại'), t('If still not approved after this many rounds, the task pauses for you to accept, guide, or redo.', 'Hết số lần này mà vẫn chưa đạt thì việc dừng lại chờ bạn: nhận, nhắn agent sửa tiếp, hay làm lại.'), select('reviewRounds', [1, 2, 3, 4, 5].map((n) => ({ value: n, label: t(`${n} ${n === 1 ? 'round' : 'rounds'}`, `${n} lần`) })), run.reviewRounds || 2, { change: 'set-run', disabled: run.review === 'off', label: t('Max revision rounds', 'Số lần được trả lại') }))}</div>`,
      { key: 'review', text: t('The leader checks results against the brief and sends failed work back to the same agent. Can be overridden per thread or mission.', 'Trưởng nhóm đối chiếu kết quả với điều đã giao. Chưa đúng thì trả về cho chính agent đã làm rồi soát lại. Từng luồng và từng nhiệm vụ chọn riêng được.') },
    )}
    ${group(t('Your approval', 'Bạn duyệt'), html`<div class="rows">
      ${setRow(t('Approve each task', 'Tôi duyệt từng việc'), t('Pause every code-editing task for your approval after leader review. Turn off to let the team finish and review once at the end.', 'Mỗi việc sửa mã dừng lại chờ bạn duyệt, sau khi trưởng nhóm soát. Tắt thì đội chạy hết rồi bạn xem một lần ở cuối.'), toggle('set-approval', run.approval === 'each', { name: 'approval', label: t('Approve each task', 'Tôi duyệt từng việc') }), { key: 'approval' })}
      ${setRow(t('Write summary when review is off', 'Viết tổng kết khi trưởng nhóm không soát'), t('A brief light-tier pass summarizing what was done and what to check. When leader review is on, its verdict already serves as the summary.', 'Một lượt ngắn bằng model mức nhẹ: đã làm gì, cần xem gì. Khi trưởng nhóm có soát thì kết luận của trưởng nhóm đã là tổng kết.'), toggle('set-run', run.autoReport, { name: 'autoReport', label: t('Write mission summary', 'Viết tổng kết cuối nhiệm vụ') }), { key: 'report' })}
    </div>`, { key: 'approval' })}
    ${group(
      t('When an agent runs commands', 'Khi agent cần chạy lệnh'),
      html`${choices('permission', items(PERMISSION), run.permission, 'set-permission', t('When an agent runs commands', 'Khi agent cần chạy lệnh'))}
        ${provider('google')?.known && run.permission === 'ask' ? notice({ flat: true, key: 'agy', text: t('Google (agy) cannot pause mid-run to ask. Any command requiring approval is denied and the task pauses to alert you.', 'Google (agy) không dừng lại hỏi giữa chừng được. Lệnh nào nó cần hỏi thì bị từ chối và việc dừng lại báo bạn.') }) : ''}`,
      { key: 'permission', text: t('Agents can always edit files in their worktree. This controls shell commands and tools that need approval. Pushing to remotes is always blocked. Can be overridden per project.', 'Agent luôn được sửa tệp trong thư mục làm việc. Phần này nói về lệnh shell và công cụ cần duyệt. Lệnh đẩy mã lên remote luôn bị chặn. Từng dự án đặt riêng được.') },
    )}
    ${group(
      t('Toolset & token limits', 'Bộ công cụ và token'),
      html`${choices('toolset', toolsets(), ['lean', 'full'].includes(run.toolset) ? run.toolset : 'auto', 'set-toolset', t('Agent toolset', 'Bộ công cụ của agent'))}
        <div class="rows">
          ${setRow(t('Token limit per run', 'Giới hạn token cho một lượt'), t('Runs exceeding this cap stop and alert you instead of retrying. A typical lean task uses a few tens of thousands of tokens.', 'Lượt nào vượt mức này bị dừng và báo bạn, không tự chạy lại. Một việc bình thường ở bộ gọn dùng vài chục nghìn token.'), select('maxTokensPerRun', [...capList, ...(capList.some(([n]) => n === cap) ? [] : [[cap, numFmt.format(cap)]])].map(([value, label]) => ({ value, label })), cap, { change: 'set-run', label: t('Token limit per run', 'Giới hạn token cho một lượt') }))}
          ${setRow(t('Token limit per mission', 'Giới hạn token cho cả nhiệm vụ'), t('Missions exceeding this cap pause for your review so they do not burn through quota unattended.', 'Cả nhiệm vụ vượt mức này sẽ tạm dừng chờ bạn xem, tránh đốt hết hạn mức khi rời máy.'), select('maxTokensPerMission', [...missionCapList, ...(missionCapList.some(([n]) => n === missionCap) ? [] : [[missionCap, numFmt.format(missionCap)]])].map(([value, label]) => ({ value, label })), missionCap, { change: 'set-run', label: t('Token limit per mission', 'Giới hạn token cho cả nhiệm vụ') }))}
          ${setRow(t('Stall warning timeout', 'Cảnh báo khi agent im lặng'), t('Show a warning if a running agent has no new activity for this many minutes so you can check or stop it.', 'Nếu một lượt chạy không có bước mới sau ngần này phút thì hiện cảnh báo để bạn kiểm tra hoặc dừng.'), select('stallMinutes', [...stallList, ...(stallList.some(([n]) => n === stallMin) ? [] : [[stallMin, t(`${stallMin} min`, `${stallMin} phút`)]])].map(([value, label]) => ({ value, label })), stallMin, { change: 'set-run', label: t('Stall warning timeout', 'Cảnh báo khi agent im lặng') }))}
        </div>`,
      { key: 'toolset', text: t('Every agent step resends tool definitions, so a leaner toolset uses fewer tokens per task.', 'Mỗi bước của agent đều gửi lại phần mô tả công cụ, nên phần này càng gọn thì mỗi việc càng ít token.') },
    )}
    ${group(t('When two tasks conflict', 'Khi hai việc sửa đụng nhau'), html`<div class="rows">${setRow(t('Let the agent auto-merge', 'Để agent của việc đó tự gộp'), t('Neither side is overwritten: each task stays on its branch. After the agent merges, Workboard checks every added line from both sides and holds it for review if anything looks dropped. Turn off to resolve all conflicts yourself.', 'Không bên nào bị ghi đè: phần của mỗi việc nằm nguyên trên nhánh của nó. Agent gộp xong thì Workboard kiểm tra từng dòng mỗi bên đã thêm, nghi thiếu là giữ lại chờ bạn xem. Tắt thì mọi lần đụng nhau đều chờ bạn.'), toggle('set-run', run.autoResolve, { name: 'autoResolve', label: t('Let agent auto-merge', 'Để agent tự gộp') }))}</div>`, { key: 'merge' })}`;
}

// ---------------------------------------------------------------- App: this board itself

const reduced = matchMedia('(prefers-reduced-motion: reduce)');

function notify() {
  const on = state.settings.ui.notify;
  const may = typeof Notification === 'undefined' ? 'none' : Notification.permission;
  return html`<div class="rows">${setRow(t('Notify when attention is needed or work finishes', 'Báo khi cần bạn hoặc khi xong việc'), t('Show desktop notifications when you are in another window.', 'Hiện thông báo của máy khi bạn đang ở cửa sổ khác.'), toggle('set-notify', on && may !== 'none', { name: 'notify', label: t('Notify when attention is needed or work finishes', 'Báo khi cần bạn hoặc khi xong việc'), disabled: may === 'none' }))}</div>
    ${on && may === 'default' ? notice({ flat: true, iconName: 'bell', key: 'ask', text: t('Your browser has not granted notification permission yet.', 'Trình duyệt chưa cho trang này hiện thông báo.'), actions: button(t('Allow', 'Cho phép'), 'ask-notify') }) : ''}
    ${on && may === 'denied' ? notice({ tone: 'warn', flat: true, iconName: 'bell', key: 'denied', text: t('Notifications are blocked for this site. Re-enable them in site permissions next to the address bar.', 'Trình duyệt đang chặn thông báo của trang này. Mở lại ở phần quyền của trang, cạnh ô địa chỉ.') }) : ''}
    ${may === 'none' ? notice({ flat: true, iconName: 'bell', key: 'no', text: t('This browser does not support notifications.', 'Trình duyệt này không có thông báo.') }) : ''}`;
}

function appTab() {
  const { claudeLink: link, port, version, platform, nodeFault } = state.server || {};
  const noClaude = state.providers.cli?.missing;
  const curLang = lang();
  return html`${group(t('Appearance', 'Hiển thị'), html`<div class="rows">
      ${setRow(t('Theme', 'Giao diện'), '', segmented([['light', t('Light', 'Sáng')], ['dark', t('Dark', 'Tối')]], state.settings.ui.theme === 'light' ? 'light' : 'dark', 'set-theme'), { key: 'theme' })}
      ${setRow(
        t('Language', 'Ngôn ngữ'),
        '',
        html`<div class="seg" role="group" aria-label="${t('Language', 'Ngôn ngữ')}">
          <button type="button" class="${cls({ on: curLang === 'en' })}" aria-pressed="${curLang === 'en' ? 'true' : 'false'}" data-action="set-lang" data-lang="en">English</button>
          <button type="button" class="${cls({ on: curLang === 'vi' })}" aria-pressed="${curLang === 'vi' ? 'true' : 'false'}" data-action="set-lang" data-lang="vi">Tiếng Việt</button>
        </div>`,
        { key: 'lang' },
      )}
      ${setRow(t('Animations', 'Chuyển động'), reduced.matches ? t('Your system prefers reduced motion, so animations are paused.', 'Máy của bạn đang đặt giảm chuyển động nên các hình đứng yên.') : t('Animated dots on the overview and workflow while the team is working.', 'Chấm chạy trên hình tổng quan và trên workflow khi đội đang làm.'), toggle('toggle-motion', ui.motion && !reduced.matches, { name: 'motion', label: t('Animations', 'Chuyển động'), disabled: reduced.matches }), { key: 'motion' })}
    </div>`, { key: 'look' })}
    ${group(t('Notifications', 'Thông báo'), notify(), { key: 'notify' })}
    ${group(
      t('Delegate from Claude Code', 'Giao việc ngay trong Claude Code'),
      html`<div class="rows">
        ${setRow(html`${t('Workboard MCP tool', 'Công cụ Workboard')} ${link?.installed ? html`<span class="tone-ok">${t('installed', 'đã cài')}</span>` : ''}`, link?.other
          ? html`${t('Currently linked to another Workboard instance on this machine:', 'Đang nối với một bản Workboard khác trên máy này:')} <code>${link.other}</code>`
          : t('Adds "workboard" to Claude Code\'s MCP servers. Restart open sessions to pick it up.', 'Thêm mục "workboard" vào danh sách máy chủ MCP của Claude Code. Phiên đang mở cần mở lại để thấy.'), link?.installed
          ? button(t('Remove', 'Gỡ'), 'claude-link', { kind: 'ghost', data: { op: 'remove' }, busyKey: 'claude-link', key: 'remove' })
          : link?.other
            ? button(t('Switch to this instance', 'Chuyển sang bản này'), 'ask-claude-link', { kind: 'secondary', iconName: 'link', busyKey: 'claude-link', disabled: noClaude, key: 'move' })
            : button(t('Install in Claude Code', 'Cài vào Claude Code'), 'claude-link', { kind: 'primary', iconName: 'link', data: { op: 'install' }, busyKey: 'claude-link', disabled: noClaude, key: 'install' }), { key: 'link' })}
        ${link?.command && !link.installed && !link.other ? html`<div class="set tall" data-key="line"><span class="about"><small>${t('Or run this command in your terminal:', 'Hoặc tự chạy lệnh này trong terminal:')}</small></span>${command(link.command)}</div>` : ''}
      </div>
      ${noClaude ? notice({ tone: 'warn', flat: true, key: 'no-claude', text: t('Claude Code is not installed on this machine yet.', 'Máy này chưa có Claude Code nên chưa cài được.') }) : ''}`,
      { key: 'mcp', text: t('Install once. Then in any Claude chat just say "delegate this to the team": Claude sends work to Workboard while you track it here.', 'Cài một lần. Sau đó trong phiên chat Claude nào bạn cũng chỉ cần nói "chia việc này cho đội": Claude giao việc qua Workboard, còn bạn theo dõi trên bảng này.') },
    )}
    ${group(t('Server', 'Máy chủ'), html`<div class="rows">
      ${setRow(t('Address', 'Địa chỉ'), t('Accessible on this machine only.', 'Chỉ mở được trên máy này.'), command(`http://127.0.0.1:${port || location.port}`, t('Copy address', 'Chép địa chỉ')), { key: 'address' })}
      ${platform === 'win32' ? setRow(t('Quick launch', 'Mở nhanh'), t('Run this in the Workboard folder to add Desktop and Start Menu shortcuts that open the board in its own window.', 'Chạy lệnh này ở thư mục Workboard: có biểu tượng trên màn hình và trong Start, bấm là mở bảng trong cửa sổ riêng.'), command('node scripts/shortcuts.mjs'), { key: 'shortcut' }) : ''}
      ${setRow(t('Shut down Workboard', 'Tắt Workboard'), t('The server runs in the background with no window to close, so stop it here.', 'Máy chủ chạy nền, không có cửa sổ để đóng, nên tắt ở đây.'), button(t('Shut down', 'Tắt'), 'ask-quit', { kind: 'danger', iconName: 'stop' }), { key: 'quit' })}
    </div>
    ${nodeFault ? notice({ tone: 'warn', flat: true, key: 'node', text: nodeFault, actions: html`<a class="btn small" href="https://nodejs.org/en/download" target="_blank" rel="noopener noreferrer">${t('Download Node.js', 'Tải Node.js')}</a>` }) : ''}
    ${version ? html`<p class="small muted">Workboard ${version}</p>` : ''}`, { key: 'server' })}`;
}

// ---------------------------------------------------------------- the page

const BODY = { connect: connectTab, routing: routingTab, team: teamTab, safety: safetyTab, app: appTab };

export function settingsPage() {
  const tab = BODY[ui.settingsTab] ? ui.settingsTab : 'connect';
  return html`<div class="page narrow" data-key="settings">
    <div class="page-head"><div><h1>${t('Settings', 'Cài đặt')}</h1></div></div>
    <nav class="tabs" aria-label="${t('Settings sections', 'Các phần của cài đặt')}">${settingsTabs().map(([id, label]) => html`<a class="${cls({ on: id === tab })}" data-key="tab-${id}" href="#/settings/${id}"${id === tab ? raw(' aria-current="page"') : ''}>${label}</a>`)}</nav>
    <div class="settings-col" data-key="part-${tab}">${BODY[tab]()}</div>
  </div>`;
}
