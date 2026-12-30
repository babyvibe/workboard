// Settings, where the team is put together: the four providers, the program each of them runs with, the
// accounts it runs on, and signing in to those. Nothing here asks for a password: signing in happens on
// the provider's own page, or in its own program.
import { cls, html } from '../dom.js';
import { GOOGLE_GROUP, PROVIDER, fmtAgo, fmtClock, fmtUntil, fmtWhen } from '../format.js';
import { bi, isVi, lang, t } from '../i18n.js';
import { glyph, icon } from '../icons.js';
import { fullUntil, provider, providers, windowsOf } from '../providers.js';
import { state } from '../store.js';
import { autoSwitch, claudeSignIn, movesByItself, planOf, quota, signIn } from './accounts.js';
import { badge, button, command, notice, select, setRow, submit, toggle } from './parts.js';

const ABOUT = {
  claude: ({ accounts }) =>
    accounts
      ? t('Runs via Claude Code on your Claude plan.', 'Chạy bằng Claude Code, trên gói Claude của bạn.')
      : t('Runs via Claude Code using the account signed in on this machine.', 'Chạy bằng Claude Code, trên tài khoản Claude Code đang đăng nhập ở máy này.'),
  google: ({ agy }) => html`${t('Runs via', 'Chạy bằng')} <span title="${agy?.path || ''}">Antigravity CLI${agy?.version ? ` ${agy.version}` : ''}</span>${t(', on your Google AI plan.', ', trên gói Google AI của bạn.')}`,
  chatgpt: ({ cli }) => html`${t('Runs via', 'Chạy bằng')} <span title="${cli?.path || ''}">Codex CLI${cli?.version ? ` ${cli.version}` : ''}</span>${t(', on your ChatGPT plan.', ', trên gói ChatGPT của bạn.')}`,
  deepseek: () => t('Runs via Claude Code with a DeepSeek API key, billed per token.', 'Chạy bằng Claude Code với khoá API DeepSeek, trả tiền theo token.'),
};

function card(id, body) {
  const p = provider(id);
  if (!p) return '';
  const word = p.state === 'full' ? t(`At limit until ${fmtWhen(p.until)}`, `Hết hạn mức tới ${fmtWhen(p.until)}`) : p.word;
  return html`<section class="rows conn" data-key="conn-${id}" aria-labelledby="conn-${id}-name">
    <header class="conn-head">
      ${glyph(id, 'l')}
      <div class="conn-what"><div class="wrap"><h2 id="conn-${id}-name">${p.name}</h2>${badge(word, p.tone, p.state === 'checking' ? 'spinner' : '')}</div><p class="muted">${ABOUT[id](state.providers[id])}</p></div>
      <label class="conn-on"><span>${t('Enabled', 'Nhận việc')}</span>${toggle('set-provider', p.enabled, { name: id, label: t(`Route tasks to ${p.name}`, `Giao việc cho ${p.name}`) })}</label>
    </header>
    ${p.enabled ? body(p) : html`<div class="conn-part muted" data-key="off">${t(`The team will not route tasks to ${p.name}. Sign-in and settings are preserved.`, `Đội không giao việc cho ${p.name}. Đăng nhập và cài đặt vẫn giữ nguyên.`)}</div>`}
  </section>`;
}

/** What to install when a provider's program is not on this machine. */
const install = (id, title, line, text = '') =>
  html`<div class="conn-part" data-key="install">${notice({
    tone: 'warn',
    flat: true,
    iconName: 'terminal',
    title,
    text: html`${text}${t('Run this command in your terminal, then click Refresh.', 'Chạy lệnh này trong terminal, xong bấm Đọc lại.')}${command(line)}`,
    actions: button(t('Refresh', 'Đọc lại'), `${id}-refresh`, { iconName: 'retry', busyKey: `${id}-refresh` }),
  })}</div>`;

// ---------------------------------------------------------------- Claude

const ENGINE = bi(
  { desktop: 'bundled with Claude app', npm: 'installed via npm', native: 'standalone install', path: 'in PATH', explicit: 'custom' },
  { desktop: 'đi kèm app Claude', npm: 'cài bằng npm', native: 'bản cài riêng', path: 'trong PATH', explicit: 'bạn chọn' },
);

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
    html`<span class="path" title="${path}">${path}</span>${locked ? t(' Set via WORKBOARD_CLAUDE_BIN environment variable.', ' Đặt bằng biến môi trường WORKBOARD_CLAUDE_BIN.') : ''}${behind ? html`<span class="tone-warn">${t(` Newer version ${newest.version} is available on this machine. Newer models often require a newer Claude Code.`, ` Trên máy có bản ${newest.version} mới hơn. Model mới thường cần Claude Code mới.`)}</span>` : ''}`,
    !locked && (engines.length > 1 || explicit)
      ? select(
          'engine',
          [{ value: '', label: t('Auto-pick newest version', 'Tự chọn bản mới nhất') }, ...engines.map((e) => ({ value: e.path, label: named(e) })), ...(picked && !engines.some((e) => e.path === picked) ? [{ value: picked, label: t(`${version || '?'}, custom`, `${version || '?'}, bạn chọn`) }] : [])],
          picked,
          { change: 'set-engine', label: t('Claude Code binary', 'Bản Claude Code') },
        )
      : '',
    { key: 'engine' },
  );
}

function claude(p) {
  if (p.state === 'missing') return install('claude', t('Claude Code is not installed on this machine', 'Máy này chưa có Claude Code'), 'npm install -g @anthropic-ai/claude-code', t('Included with the Claude app, or install it standalone. ', 'Cài app Claude là có sẵn, không thì cài riêng. '));
  const c = state.providers.claude;
  if (c.accounts) return several(p);
  const acts = html`${button(t('Measure quota', 'Đo hạn mức'), 'measure-claude', { kind: 'ghost small', iconName: 'gauge', busyKey: 'measure-claude', title: t('Send a short prompt to Claude to read current usage. Uses a few thousand tokens.', 'Hỏi Claude một câu rất ngắn để đọc mức đã dùng lúc này. Tốn vài nghìn token.') })}${button('', 'claude-refresh', { kind: 'ghost small', iconName: 'retry', busyKey: 'claude-refresh', title: t('Check which account Claude Code is signed into. Uses no tokens.', 'Hỏi lại Claude Code xem đang đăng nhập tài khoản nào. Không tốn token.') })}`;
  return html`${p.state === 'out'
    ? html`<div class="conn-part" data-key="out">${claudeSignIn()}</div>`
    : html`<div class="conn-part" data-key="account">
        <div class="acc-head"><div class="acc-who"><strong>${c.email || t('Claude account', 'Tài khoản Claude')}</strong><small class="muted">${[planOf(c.plan), c.quotaAt ? t(`quota checked ${fmtAgo(c.quotaAt)}`, `hạn mức đo ${fmtAgo(c.quotaAt)}`) : t('quota not measured', 'chưa đo hạn mức')].filter(Boolean).join(' · ')}</small></div><div class="acc-acts">${acts}</div></div>
        ${p.windows.length ? html`<div class="quotas">${p.windows.map((w) => quota(w))}</div>` : ''}
        ${p.error ? html`<p class="small tone-warn">${p.error}</p>` : ''}
        <p class="small muted">${t('To switch accounts, sign in again in Claude Code and click Refresh above.', 'Đổi tài khoản thì đăng nhập lại trong Claude Code rồi bấm nút đọc lại ở trên.')}</p>
      </div>`}
    ${engineRow()}`;
}

// ---------------------------------------------------------------- several accounts, one in use

const APP = bi(
  { claude: 'the Claude app', google: 'the Antigravity app', chatgpt: 'the Codex app' },
  { claude: 'app Claude', google: 'app Antigravity', chatgpt: 'app Codex' },
);
const PLAN = bi(
  { claude: 'Claude plan', google: 'Google AI plan' },
  { claude: 'gói Claude', google: 'gói Google AI' },
);

/** Signing in to Claude or Google: its page in the browser, then the code it shows. The server makes a new address for every click. */
function codeSteps(provider, login) {
  const name = PROVIDER[provider];
  const id = login.id || 'machine';
  const until = login.expiresAt > Date.now() ? login.expiresAt : null;
  return html`<ol class="sign-steps" data-key="steps-${id}">
    <li data-key="open"><a class="btn" href="${login.open || login.url}" target="_blank" rel="noopener noreferrer"><span>${t(`Open ${name} sign-in page`, `Mở trang đăng nhập ${name}`)}</span>${icon('external')}</a>
      <p class="small muted">${t(`Choose the account with your ${PLAN[provider]}. If that account is in another browser window, open Workboard there and click again.`, `Chọn tài khoản có ${PLAN[provider]}. Tài khoản đó nằm ở cửa sổ trình duyệt khác thì mở bảng này trong cửa sổ ấy rồi bấm.`)}</p></li>
    <li data-key="code"><form class="with-button" data-submit="${provider}-code" data-login="${id}"><input class="input mono" name="code" data-draft autocomplete="off" spellcheck="false" aria-label="${t(`${name} verification code`, `Mã xác thực ${name}`)}" placeholder="${t(`Paste the code from ${name}`, `Dán mã ${name} đưa`)}" />${submit(t('Done', 'Xong'), { busyKey: `${provider}-code:${id}` })}</form>
      <p class="small muted">${t(`After signing in, ${name} shows a verification code: paste that code (or the full redirect URL) here. ${until ? `This link accepts a code until ${fmtClock(until)}.` : provider === 'google' ? 'Each sign-in link is valid for 5 minutes.' : 'If it expires, reopen the page for a new code.'} Workboard never sees your password.`, `Đăng nhập xong, ${name} hiện một mã xác thực: chép mã đó, hoặc cả địa chỉ trang, dán vào đây. ${until ? `Trang vừa mở nhận mã tới ${fmtClock(until)}.` : provider === 'google' ? 'Mỗi lần mở trang có 5 phút để lấy mã.' : 'Quá lâu thì bấm mở lại trang để lấy mã mới.'} Workboard không thấy mật khẩu của bạn.`)}</p></li>
  </ol>
  <div class="sign-end">${button(t('Cancel sign-in', 'Huỷ đăng nhập'), `${provider}-cancel`, { kind: 'ghost small', data: { login: id } })}</div>`;
}

/** Signing in to ChatGPT: a short code to type on its page. Workboard sees by itself when that is done. */
function chatgptSteps(login) {
  const id = login.id || 'machine';
  const until = login.expiresAt > Date.now() ? login.expiresAt : null;
  return html`<ol class="sign-steps" data-key="steps-${id}">
    <li data-key="code"><div class="wrap"><span>${t('Copy this code', 'Chép mã này')}</span>${login.userCode ? html`<span class="command big"><code>${login.userCode}</code>${button('', 'copy', { kind: 'ghost small', iconName: 'copy', data: { text: login.userCode }, title: t('Copy code', 'Chép mã') })}</span>` : html`<span class="muted">${icon('spinner')}</span>`}</div>
      ${until ? html`<p class="small muted">${t(`Valid until ${fmtClock(until)}.`, `Dùng được tới ${fmtClock(until)}.`)}</p>` : ''}</li>
    <li data-key="open"><a class="btn" href="${login.open || login.url}" target="_blank" rel="noopener noreferrer"><span>${t('Open ChatGPT verification page', 'Mở trang xác minh ChatGPT')}</span>${icon('external')}</a>
      <p class="small muted">${t('Enter the code and sign in with your ChatGPT account. Workboard detects completion automatically and never sees your password.', 'Nhập mã rồi đăng nhập bằng tài khoản có gói ChatGPT. Bảng tự nhận ra khi bạn xong. Workboard không thấy mật khẩu của bạn.')}</p></li>
  </ol>
  <div class="sign-end">${button(t('I have signed in', 'Tôi đã đăng nhập'), 'chatgpt-finish', { kind: 'secondary small', iconName: 'check', data: { login: id }, busyKey: `chatgpt-finish:${id}`, title: t('Click if the page confirmed sign-in but this board has not updated yet', 'Trang đã báo xong mà bảng chưa đổi thì bấm nút này') })}${button(t('Cancel sign-in', 'Huỷ đăng nhập'), 'chatgpt-cancel', { kind: 'ghost small', data: { login: id } })}</div>`;
}
const steps = (id, login) => (id === 'chatgpt' ? chatgptSteps(login) : codeSteps(id, login));

/** The one-word run on an account: made once when it is added, again when the user asks. */
function trial(id, a) {
  if (a.trying) return html`<p class="small muted wrap">${icon('spinner')}${t('Running a quick test prompt on this account', 'Đang chạy thử một câu ngắn trên tài khoản này')}</p>`;
  if (!a.trial || a.trial.ok || a.signedIn === false) return '';
  return notice({
    tone: 'bad',
    flat: true,
    title: t('Test prompt failed', 'Chạy thử không được'),
    text: a.trial.note,
    actions: button(t('Retry', 'Thử lại'), `${id}-try`, { iconName: 'retry', data: { account: a.id }, busyKey: `${id}-try:${a.id}`, title: t('Run a quick test prompt on this account again', 'Chạy lại một câu ngắn trên tài khoản này') }),
  });
}

function account(id, a, several) {
  const out = a.signedIn === false;
  const until = fullUntil(id, a);
  const machine = a.kind === 'machine';
  const windows = out ? [] : windowsOf(id, a);
  const facts = [
    planOf(a.plan),
    a.workspace,
    machine ? t(`Machine sign-in, shared with ${APP[id]}`, `Đăng nhập của máy, chung với ${APP[id]}`) : t('Added in Workboard, stored separately', 'Thêm trong Workboard, để ở thư mục riêng'),
    a.quotaAt || a.checkedAt ? t(`checked ${fmtAgo(a.quotaAt || a.checkedAt)}`, `đọc ${fmtAgo(a.quotaAt || a.checkedAt)}`) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const others = Object.entries(a.limited || {}).filter(([key, at]) => key !== 'gemini' && at > Date.now());
  return html`<div class="conn-part" data-key="acc-${a.id}">
    <div class="acc-head">
      <div class="acc-who">
        <div class="wrap"><strong>${a.name}</strong>${a.email && a.email !== a.name ? html`<span class="muted clip">${a.email}</span>` : ''}${several && a.active ? badge(t('Active', 'Đang dùng'), 'idle', 'check') : ''}${several ? (out ? badge(t('Signed out', 'Chưa đăng nhập'), 'warn') : until ? badge(t(`At limit until ${fmtWhen(until)}`, `Hết hạn mức tới ${fmtWhen(until)}`), 'bad') : a.signedIn == null ? badge(t('Not checked', 'Chưa kiểm tra')) : '') : ''}</div>
        <small class="muted">${facts}</small>
      </div>
      <div class="acc-acts">
        ${several && !a.active && a.signedIn ? button(t('Use this account', 'Dùng tài khoản này'), `${id}-use`, { kind: 'secondary small', data: { account: a.id }, busyKey: `${id}-use:${a.id}`, title: t(`Run ${PROVIDER[id]} tasks on this account from now on. Queued tasks resume immediately; active runs finish on the previous account`, `Từ giờ việc giao cho ${PROVIDER[id]} chạy trên tài khoản này. Việc đang chờ chạy tiếp ngay, lượt đang chạy vẫn chạy nốt trên tài khoản cũ`) }) : ''}
        ${out && !a.signingIn ? button(machine ? t('Sign in', 'Đăng nhập') : t('Sign in again', 'Đăng nhập lại'), `${id}-add`, { kind: several ? 'secondary small' : 'primary small', iconName: 'user', data: signIn(a), busyKey: `${id}-add`, title: machine ? t(`This sign-in is shared with ${APP[id]}`, `Đăng nhập này dùng chung với ${APP[id]}`) : '' }) : ''}
        ${several ? button('', `${id}-refresh-one`, { kind: 'ghost small', iconName: 'retry', data: { account: a.id }, busyKey: `${id}-refresh:${a.id}`, title: t('Refresh sign-in and quota for this account. Uses no tokens.', 'Đọc lại đăng nhập và hạn mức của tài khoản này. Không tốn token.') }) : ''}
        ${machine ? '' : button('', `${id}-remove`, { kind: 'ghost small', iconName: 'trash', data: { account: a.id }, title: t('Sign out and remove this account from Workboard', 'Đăng xuất và gỡ tài khoản này khỏi Workboard') })}
      </div>
    </div>
    ${windows.length ? html`<div class="quotas">${windows.map((w) => quota(w))}</div>` : ''}
    ${others.map(([key, at]) => html`<p class="small tone-warn">${GOOGLE_GROUP[key] || key}: ${t(`at limit, resets ${fmtWhen(at)} (${fmtUntil(at)}).`, `hết hạn mức, mở lại ${fmtWhen(at)} (${fmtUntil(at)}).`)}</p>`)}
    ${a.lastError && !(out && /^(Chưa đăng nhập|Not signed in|Signed out)/i.test(a.lastError)) ? html`<p class="small ${out ? 'tone-bad' : 'tone-warn'}">${a.lastError}</p>` : ''}
    ${trial(id, a)}
    ${a.signingIn ? steps(id, { id: a.id, ...a.signingIn }) : ''}
  </div>`;
}

const INSTALL = {
  google: () => [t('Antigravity CLI is not installed on this machine', 'Máy này chưa có Antigravity CLI'), state.server?.platform === 'win32' ? 'winget install Google.AntigravityCLI' : 'curl -fsSL https://antigravity.google/cli/install.sh | bash'],
  chatgpt: () => [t('Codex CLI is not installed on this machine', 'Máy này chưa có Codex CLI'), 'npm install -g @openai/codex'],
};

function several(p) {
  const { id } = p;
  if (p.state === 'missing') return install(id, ...INSTALL[id]());
  const pending = state.providers[id].pending || [];
  return html`${p.accounts.map((a) => account(id, a, p.several))}
    ${pending.map((login) => html`<div class="conn-part" data-key="new-${login.id}"><div class="acc-who"><strong>${t('New account', 'Tài khoản mới')}</strong><small class="muted">${t('Waiting for you to sign in. Existing accounts are unaffected.', 'Đang chờ bạn đăng nhập. Các tài khoản đang có vẫn giữ nguyên.')}</small></div>${steps(id, login)}</div>`)}
    ${autoSwitch(id)}
    ${id === 'claude' ? engineRow() : ''}
    <footer class="conn-foot" data-key="foot">
      <p class="small muted">${p.several && !movesByItself(id) ? t(`${p.name} tasks run on the active account and only switch when you choose.`, `Việc ${p.name} chạy trên tài khoản đang dùng, chỉ đổi khi bạn chọn.`) : ''}</p>
      ${id === 'claude' ? button(t('Measure quota', 'Đo hạn mức'), 'measure-claude', { kind: 'ghost small', iconName: 'gauge', busyKey: 'measure-claude', disabled: ['off', 'out'].includes(p.state), title: t('Send a short prompt to Claude on the active account to read current usage. Uses a few thousand tokens.', 'Hỏi Claude một câu rất ngắn trên tài khoản đang dùng để đọc mức đã dùng lúc này. Tốn vài nghìn token.') }) : ''}
      ${button(t('Refresh', 'Đọc lại'), `${id}-refresh`, { kind: 'ghost small', iconName: 'retry', busyKey: `${id}-refresh`, title: t(`Refresh sign-in and quota${p.several ? ' for all accounts' : ''}. Uses no tokens.`, `Đọc lại đăng nhập và hạn mức${p.several ? ' của mọi tài khoản' : ''}. Không tốn token.`) })}
      ${button(t('Add account', 'Thêm tài khoản'), `${id}-add`, { kind: 'small', iconName: 'plus', busyKey: `${id}-add`, disabled: pending.length > 0, title: pending.length ? t('Another account is waiting for sign-in', 'Đang có một tài khoản chờ đăng nhập') : t(`Add a ${p.name} account to the board`, `Thêm một tài khoản ${p.name} vào bảng`) })}
    </footer>`;
}

// ---------------------------------------------------------------- DeepSeek

const FROM = bi(
  { stored: 'Saved in Workboard in your local user folder.', 'claude-settings': 'Read from Claude Code settings on this machine.', env: 'Read from the DEEPSEEK_API_KEY environment variable.' },
  { stored: 'Lưu trong Workboard, ở thư mục cá nhân của bạn trên máy này.', 'claude-settings': 'Lấy từ cấu hình Claude Code trên máy này.', env: 'Lấy từ biến môi trường DEEPSEEK_API_KEY.' },
);

function deepseek(p) {
  if (p.state === 'missing') return html`<div class="conn-part" data-key="needs">${notice({ tone: 'warn', flat: true, text: t('DeepSeek runs through Claude Code, which is not installed on this machine. Follow the Claude setup instructions above.', 'DeepSeek chạy qua Claude Code, mà máy này chưa có Claude Code. Cài theo hướng dẫn ở mục Claude phía trên.') })}</div>`;
  const d = state.providers.deepseek;
  return html`${d.configured
      ? html`${setRow(html`${t('Key', 'Khoá')} <span class="mono">…${d.keyTail}</span>`, FROM[d.keySource] || '', d.keySource === 'stored' ? button(t('Remove key', 'Xoá khoá'), 'clear-deepseek-key', { kind: 'ghost small', iconName: 'trash', busyKey: 'deepseek-key' }) : '', { key: 'key' })}
          ${setRow(t('Balance', 'Số dư'), p.moneyAt ? t(`Checked at ${p.moneyAt}`, `Đọc lúc ${p.moneyAt}`) : t('Not checked yet', 'Chưa đọc được'), html`<span class="wrap"><strong>${p.money || '–'}</strong>${button('', 'check-providers', { kind: 'ghost small', iconName: 'retry', busyKey: 'check-providers', title: t('Refresh balance', 'Đọc lại số dư') })}</span>`, { key: 'money' })}`
      : ''}
    ${p.state === 'broken' && p.error ? html`<div class="conn-part" data-key="error">${notice({ tone: 'bad', flat: true, text: p.error })}</div>` : ''}
    <form class="conn-part" data-key="form" data-submit="save-deepseek-key">
      <label class="field"><span>${d.configured ? t('Replace API key', 'Đổi khoá khác') : t('API key', 'Khoá API')}</span><span class="with-button"><input class="input" type="password" name="key" data-draft autocomplete="off" placeholder="sk-…" />${submit(t('Save key', 'Lưu khoá'), { kind: d.configured ? 'secondary' : 'primary', busyKey: 'deepseek-key' })}</span>
        <small>${t('Create a key at', 'Tạo khoá ở')} <a class="link" href="https://platform.deepseek.com/api_keys" target="_blank" rel="noopener noreferrer">platform.deepseek.com</a>. ${t('Your key is only sent to DeepSeek.', 'Khoá chỉ gửi tới DeepSeek.')}</small></label>
    </form>`;
}

// ---------------------------------------------------------------- the tab

export function connectTab() {
  const team = providers();
  const known = team.filter((p) => p.known).length;
  return html`${known
      ? html`<div class="settings-note" data-key="note"><p class="muted">${t('Disabled or unconnected providers are skipped. Only one is needed to start.', 'Bên nào tắt hoặc chưa kết nối thì đội bỏ qua. Có một bên là chạy được.')}</p>${button(t('Check all providers', 'Kiểm tra cả đội'), 'check-providers', { kind: 'ghost small', iconName: 'retry', busyKey: 'check-providers', title: t('Refresh sign-in and quotas for all four providers', 'Đọc lại đăng nhập và hạn mức của cả bốn bên') })}</div>`
      : notice({ key: 'none', iconName: 'link', title: t('No providers connected', 'Chưa có bên nào nhận việc'), text: t('Connect at least one of the four providers to get started. With multiple connected, work automatically overflows when one hits its limit.', 'Kết nối ít nhất một trong bốn bên là đội chạy được. Có nhiều bên thì việc tự sang bên kế tiếp khi một bên hết hạn mức.') })}
    <div class="${cls('conns')}" data-key="conns">${card('claude', claude)}${card('google', several)}${card('chatgpt', several)}${card('deepseek', deepseek)}</div>`;
}
