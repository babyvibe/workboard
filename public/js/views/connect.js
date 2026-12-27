// Settings, where the team is put together: the four providers, the program each of them runs with, the
// accounts it runs on, and signing in to those. Nothing here asks for a password: signing in happens on
// the provider's own page, or in its own program.
import { cls, html } from '../dom.js';
import { GOOGLE_GROUP, PROVIDER, fmtAgo, fmtClock, fmtUntil, fmtWhen } from '../format.js';
import { glyph, icon } from '../icons.js';
import { fullUntil, provider, providers, windowsOf } from '../providers.js';
import { state } from '../store.js';
import { claudeSignIn, planOf, quota, signIn } from './accounts.js';
import { badge, button, command, notice, select, setRow, submit, toggle } from './parts.js';

const ABOUT = {
  claude: () => 'Chạy bằng Claude Code, trên tài khoản Claude Code đang đăng nhập ở máy này.',
  google: ({ agy }) => html`Chạy bằng <span title="${agy?.path || ''}">Antigravity CLI${agy?.version ? ` ${agy.version}` : ''}</span>, trên gói Google AI của bạn.`,
  chatgpt: ({ cli }) => html`Chạy bằng <span title="${cli?.path || ''}">Codex CLI${cli?.version ? ` ${cli.version}` : ''}</span>, trên gói ChatGPT của bạn.`,
  deepseek: () => 'Chạy bằng Claude Code với khoá API DeepSeek, trả tiền theo token.',
};

function card(id, body) {
  const p = provider(id);
  if (!p) return '';
  const word = p.state === 'full' ? `Hết hạn mức tới ${fmtWhen(p.until)}` : p.word;
  return html`<section class="rows conn" data-key="conn-${id}" aria-labelledby="conn-${id}-name">
    <header class="conn-head">
      ${glyph(id, 'l')}
      <div class="conn-what"><div class="wrap"><h2 id="conn-${id}-name">${p.name}</h2>${badge(word, p.tone, p.state === 'checking' ? 'spinner' : '')}</div><p class="muted">${ABOUT[id](state.providers[id])}</p></div>
      <label class="conn-on"><span>Nhận việc</span>${toggle('set-provider', p.enabled, { name: id, label: `Giao việc cho ${p.name}` })}</label>
    </header>
    ${p.enabled ? body(p) : html`<div class="conn-part muted" data-key="off">Đội không giao việc cho ${p.name}. Đăng nhập và cài đặt vẫn giữ nguyên.</div>`}
  </section>`;
}

/** What to install when a provider's program is not on this machine. */
const install = (id, title, line, text = '') =>
  html`<div class="conn-part" data-key="install">${notice({
    tone: 'warn',
    flat: true,
    iconName: 'terminal',
    title,
    text: html`${text}Chạy lệnh này trong terminal, xong bấm Đọc lại.${command(line)}`,
    actions: button('Đọc lại', `${id}-refresh`, { iconName: 'retry', busyKey: `${id}-refresh` }),
  })}</div>`;

// ---------------------------------------------------------------- Claude

const ENGINE = { desktop: 'đi kèm app Claude', npm: 'cài bằng npm', native: 'bản cài riêng', path: 'trong PATH', explicit: 'bạn chọn' };

/** Which Claude Code runs the work: one machine can have several, and an old one does not know the newest models. */
function engineRow() {
  const { version, source, path, missing, locked, explicit, engines = [] } = state.providers.cli;
  if (missing) return '';
  const newest = engines[0];
  const behind = !locked && version && newest?.version && newest.version !== version;
  const named = (e) => `${e.version || '?'}, ${ENGINE[e.source] || e.source}`;
  const picked = explicit ? engines.find((e) => e.path === path)?.path || path : '';
  return setRow(
    `Claude Code ${version || ''}`.trim(),
    html`<span class="path" title="${path}">${path}</span>${locked ? ' Đặt bằng biến môi trường WORKBOARD_CLAUDE_BIN.' : ''}${behind ? html`<span class="tone-warn"> Trên máy có bản ${newest.version} mới hơn. Model mới thường cần Claude Code mới.</span>` : ''}`,
    !locked && (engines.length > 1 || explicit)
      ? select(
          'engine',
          [{ value: '', label: 'Tự chọn bản mới nhất' }, ...engines.map((e) => ({ value: e.path, label: named(e) })), ...(picked && !engines.some((e) => e.path === picked) ? [{ value: picked, label: `${version || '?'}, bạn chọn` }] : [])],
          picked,
          { change: 'set-engine', label: 'Bản Claude Code' },
        )
      : '',
    { key: 'engine' },
  );
}

function claude(p) {
  if (p.state === 'missing') return install('claude', 'Máy này chưa có Claude Code', 'npm install -g @anthropic-ai/claude-code', 'Cài app Claude là có sẵn, không thì cài riêng. ');
  const c = state.providers.claude;
  const acts = html`${button('Đo hạn mức', 'measure-claude', { kind: 'ghost small', iconName: 'gauge', busyKey: 'measure-claude', title: 'Hỏi Claude một câu rất ngắn để đọc mức đã dùng lúc này. Tốn vài nghìn token.' })}${button('', 'claude-refresh', { kind: 'ghost small', iconName: 'retry', busyKey: 'claude-refresh', title: 'Hỏi lại Claude Code xem đang đăng nhập tài khoản nào. Không tốn token.' })}`;
  return html`${p.state === 'out'
    ? html`<div class="conn-part" data-key="out">${claudeSignIn()}</div>`
    : html`<div class="conn-part" data-key="account">
        <div class="acc-head"><div class="acc-who"><strong>${c.email || 'Tài khoản Claude'}</strong><small class="muted">${[planOf(c.plan), c.quotaAt ? `hạn mức đo ${fmtAgo(c.quotaAt)}` : 'chưa đo hạn mức'].filter(Boolean).join(' · ')}</small></div><div class="acc-acts">${acts}</div></div>
        ${p.windows.length ? html`<div class="quotas">${p.windows.map((w) => quota(w))}</div>` : ''}
        ${p.error ? html`<p class="small tone-warn">${p.error}</p>` : ''}
        <p class="small muted">Đổi tài khoản thì đăng nhập lại trong Claude Code rồi bấm nút đọc lại ở trên.</p>
      </div>`}
    ${engineRow()}`;
}

// ---------------------------------------------------------------- Google and ChatGPT: several accounts, one in use

const APP = { google: 'app Antigravity', chatgpt: 'app Codex' };

/** Signing in to Google: its page in the browser, then the code it shows. The server makes a new address for every click. */
function googleSteps(login) {
  const id = login.id || 'machine';
  const until = login.expiresAt > Date.now() ? login.expiresAt : null;
  return html`<ol class="sign-steps" data-key="steps-${id}">
    <li data-key="open"><a class="btn" href="${login.open || login.url}" target="_blank" rel="noopener noreferrer"><span>Mở trang đăng nhập Google</span>${icon('external')}</a>
      <p class="small muted">Chọn tài khoản có gói Google AI. Tài khoản đó nằm ở cửa sổ trình duyệt khác thì mở bảng này trong cửa sổ ấy rồi bấm.</p></li>
    <li data-key="code"><form class="with-button" data-submit="google-code" data-login="${id}"><input class="input mono" name="code" data-draft autocomplete="off" spellcheck="false" aria-label="Mã xác thực Google" placeholder="Dán mã Google đưa" />${submit('Xong', { busyKey: `google-code:${id}` })}</form>
      <p class="small muted">Đăng nhập xong, Google hiện một mã xác thực: chép mã đó, hoặc cả địa chỉ trang, dán vào đây. ${until ? `Trang vừa mở nhận mã tới ${fmtClock(until)}.` : 'Mỗi lần mở trang có 5 phút để lấy mã.'} Workboard không thấy mật khẩu của bạn.</p></li>
  </ol>
  <div class="sign-end">${button('Huỷ đăng nhập', 'google-cancel', { kind: 'ghost small', data: { login: id } })}</div>`;
}

/** Signing in to ChatGPT: a short code to type on its page. Workboard sees by itself when that is done. */
function chatgptSteps(login) {
  const id = login.id || 'machine';
  const until = login.expiresAt > Date.now() ? login.expiresAt : null;
  return html`<ol class="sign-steps" data-key="steps-${id}">
    <li data-key="code"><div class="wrap"><span>Chép mã này</span>${login.userCode ? html`<span class="command big"><code>${login.userCode}</code>${button('', 'copy', { kind: 'ghost small', iconName: 'copy', data: { text: login.userCode }, title: 'Chép mã' })}</span>` : html`<span class="muted">${icon('spinner')}</span>`}</div>
      ${until ? html`<p class="small muted">Dùng được tới ${fmtClock(until)}.</p>` : ''}</li>
    <li data-key="open"><a class="btn" href="${login.open || login.url}" target="_blank" rel="noopener noreferrer"><span>Mở trang xác minh ChatGPT</span>${icon('external')}</a>
      <p class="small muted">Nhập mã rồi đăng nhập bằng tài khoản có gói ChatGPT. Bảng tự nhận ra khi bạn xong. Workboard không thấy mật khẩu của bạn.</p></li>
  </ol>
  <div class="sign-end">${button('Tôi đã đăng nhập', 'chatgpt-finish', { kind: 'secondary small', iconName: 'check', data: { login: id }, busyKey: `chatgpt-finish:${id}`, title: 'Trang đã báo xong mà bảng chưa đổi thì bấm nút này' })}${button('Huỷ đăng nhập', 'chatgpt-cancel', { kind: 'ghost small', data: { login: id } })}</div>`;
}
const steps = (id, login) => (id === 'google' ? googleSteps(login) : chatgptSteps(login));

/** The one-word run on an account: made once when it is added, again when the user asks. */
function trial(id, a) {
  if (a.trying) return html`<p class="small muted wrap">${icon('spinner')}Đang chạy thử một câu ngắn trên tài khoản này</p>`;
  if (!a.trial || a.trial.ok || a.signedIn === false) return '';
  return notice({
    tone: 'bad',
    flat: true,
    title: 'Chạy thử không được',
    text: a.trial.note,
    actions: button('Thử lại', `${id}-try`, { iconName: 'retry', data: { account: a.id }, busyKey: `${id}-try:${a.id}`, title: 'Chạy lại một câu ngắn trên tài khoản này' }),
  });
}

function account(id, a, several) {
  const out = a.signedIn === false;
  const until = fullUntil(id, a);
  const machine = a.kind === 'machine';
  const windows = out ? [] : windowsOf(id, a);
  const facts = [planOf(a.plan), a.workspace, machine ? `Đăng nhập của máy, chung với ${APP[id]}` : 'Thêm trong Workboard, để ở thư mục riêng', a.quotaAt || a.checkedAt ? `đọc ${fmtAgo(a.quotaAt || a.checkedAt)}` : ''].filter(Boolean).join(' · ');
  const others = Object.entries(a.limited || {}).filter(([key, at]) => key !== 'gemini' && at > Date.now());
  return html`<div class="conn-part" data-key="acc-${a.id}">
    <div class="acc-head">
      <div class="acc-who">
        <div class="wrap"><strong>${a.name}</strong>${a.email && a.email !== a.name ? html`<span class="muted clip">${a.email}</span>` : ''}${several && a.active ? badge('Đang dùng', 'idle', 'check') : ''}${several ? (out ? badge('Chưa đăng nhập', 'warn') : until ? badge(`Hết hạn mức tới ${fmtWhen(until)}`, 'bad') : a.signedIn == null ? badge('Chưa kiểm tra') : '') : ''}</div>
        <small class="muted">${facts}</small>
      </div>
      <div class="acc-acts">
        ${several && !a.active && a.signedIn ? button('Dùng tài khoản này', `${id}-use`, { kind: 'secondary small', data: { account: a.id }, busyKey: `${id}-use:${a.id}`, title: `Từ giờ việc giao cho ${PROVIDER[id]} chạy trên tài khoản này. Việc đang chờ chạy tiếp ngay, lượt đang chạy vẫn chạy nốt trên tài khoản cũ` }) : ''}
        ${out && !a.signingIn ? button(machine ? 'Đăng nhập' : 'Đăng nhập lại', `${id}-add`, { kind: several ? 'secondary small' : 'primary small', iconName: 'user', data: signIn(a), busyKey: `${id}-add`, title: machine ? `Đăng nhập này dùng chung với ${APP[id]}` : '' }) : ''}
        ${several ? button('', `${id}-refresh-one`, { kind: 'ghost small', iconName: 'retry', data: { account: a.id }, busyKey: `${id}-refresh:${a.id}`, title: 'Đọc lại đăng nhập và hạn mức của tài khoản này. Không tốn token.' }) : ''}
        ${machine ? '' : button('', `${id}-remove`, { kind: 'ghost small', iconName: 'trash', data: { account: a.id }, title: 'Đăng xuất và gỡ tài khoản này khỏi Workboard' })}
      </div>
    </div>
    ${windows.length ? html`<div class="quotas">${windows.map((w) => quota(w))}</div>` : ''}
    ${others.map(([key, at]) => html`<p class="small tone-warn">${GOOGLE_GROUP[key] || key}: hết hạn mức, mở lại ${fmtWhen(at)} (${fmtUntil(at)}).</p>`)}
    ${a.lastError && !(out && /^Chưa đăng nhập/.test(a.lastError)) ? html`<p class="small ${out ? 'tone-bad' : 'tone-warn'}">${a.lastError}</p>` : ''}
    ${trial(id, a)}
    ${a.signingIn ? steps(id, { id: a.id, ...a.signingIn }) : ''}
  </div>`;
}

const INSTALL = {
  google: () => ['Máy này chưa có Antigravity CLI', state.server?.platform === 'win32' ? 'winget install Google.AntigravityCLI' : 'curl -fsSL https://antigravity.google/cli/install.sh | bash'],
  chatgpt: () => ['Máy này chưa có Codex CLI', 'npm install -g @openai/codex'],
};

function several(p) {
  const { id } = p;
  if (p.state === 'missing') return install(id, ...INSTALL[id]());
  const pending = state.providers[id].pending || [];
  return html`${p.accounts.map((a) => account(id, a, p.several))}
    ${pending.map((login) => html`<div class="conn-part" data-key="new-${login.id}"><div class="acc-who"><strong>Tài khoản mới</strong><small class="muted">Đang chờ bạn đăng nhập. Các tài khoản đang có vẫn giữ nguyên.</small></div>${steps(id, login)}</div>`)}
    <footer class="conn-foot" data-key="foot">
      <p class="small muted">${p.several ? `Việc ${p.name} chạy trên tài khoản đang dùng, chỉ đổi khi bạn chọn.` : ''}</p>
      ${button('Đọc lại', `${id}-refresh`, { kind: 'ghost small', iconName: 'retry', busyKey: `${id}-refresh`, title: `Đọc lại đăng nhập và hạn mức${p.several ? ' của mọi tài khoản' : ''}. Không tốn token.` })}
      ${button('Thêm tài khoản', `${id}-add`, { kind: 'small', iconName: 'plus', busyKey: `${id}-add`, disabled: pending.length > 0, title: pending.length ? 'Đang có một tài khoản chờ đăng nhập' : `Thêm một tài khoản ${p.name} vào bảng` })}
    </footer>`;
}

// ---------------------------------------------------------------- DeepSeek

const FROM = { stored: 'Lưu trong Workboard, ở thư mục cá nhân của bạn trên máy này.', 'claude-settings': 'Lấy từ cấu hình Claude Code trên máy này.', env: 'Lấy từ biến môi trường DEEPSEEK_API_KEY.' };

function deepseek(p) {
  if (p.state === 'missing') return html`<div class="conn-part" data-key="needs">${notice({ tone: 'warn', flat: true, text: 'DeepSeek chạy qua Claude Code, mà máy này chưa có Claude Code. Cài theo hướng dẫn ở mục Claude phía trên.' })}</div>`;
  const d = state.providers.deepseek;
  return html`${d.configured
      ? html`${setRow(html`Khoá <span class="mono">…${d.keyTail}</span>`, FROM[d.keySource] || '', d.keySource === 'stored' ? button('Xoá khoá', 'clear-deepseek-key', { kind: 'ghost small', iconName: 'trash', busyKey: 'deepseek-key' }) : '', { key: 'key' })}
          ${setRow('Số dư', p.moneyAt ? `Đọc lúc ${p.moneyAt}` : 'Chưa đọc được', html`<span class="wrap"><strong>${p.money || '–'}</strong>${button('', 'check-providers', { kind: 'ghost small', iconName: 'retry', busyKey: 'check-providers', title: 'Đọc lại số dư' })}</span>`, { key: 'money' })}`
      : ''}
    ${p.state === 'broken' && p.error ? html`<div class="conn-part" data-key="error">${notice({ tone: 'bad', flat: true, text: p.error })}</div>` : ''}
    <form class="conn-part" data-key="form" data-submit="save-deepseek-key">
      <label class="field"><span>${d.configured ? 'Đổi khoá khác' : 'Khoá API'}</span><span class="with-button"><input class="input" type="password" name="key" data-draft autocomplete="off" placeholder="sk-…" />${submit('Lưu khoá', { kind: d.configured ? 'secondary' : 'primary', busyKey: 'deepseek-key' })}</span>
        <small>Tạo khoá ở <a class="link" href="https://platform.deepseek.com/api_keys" target="_blank" rel="noopener noreferrer">platform.deepseek.com</a>. Khoá chỉ gửi tới DeepSeek.</small></label>
    </form>`;
}

// ---------------------------------------------------------------- the tab

export function connectTab() {
  const team = providers();
  const known = team.filter((p) => p.known).length;
  return html`${known
      ? html`<div class="settings-note" data-key="note"><p class="muted">Bên nào tắt hoặc chưa kết nối thì đội bỏ qua. Có một bên là chạy được.</p>${button('Kiểm tra cả đội', 'check-providers', { kind: 'ghost small', iconName: 'retry', busyKey: 'check-providers', title: 'Đọc lại đăng nhập và hạn mức của cả bốn bên' })}</div>`
      : notice({ key: 'none', iconName: 'link', title: 'Chưa có bên nào nhận việc', text: 'Kết nối ít nhất một trong bốn bên là đội chạy được. Có nhiều bên thì việc tự sang bên kế tiếp khi một bên hết hạn mức.' })}
    <div class="${cls('conns')}" data-key="conns">${card('claude', claude)}${card('google', several)}${card('chatgpt', several)}${card('deepseek', deepseek)}</div>`;
}
