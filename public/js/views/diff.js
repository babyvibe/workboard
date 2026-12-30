// Changes, file by file, and the remarks the user makes on single lines of them.
import { cls, esc, html, raw } from '../dom.js';
import { num, short } from '../format.js';
import { icon } from '../icons.js';
import { isVi, t } from '../i18n.js';
import { ui } from '../store.js';
import { button, notice, submit } from './parts.js';

/** Lines drawn at most: whole files make long patches, so more of those before cutting. */
const most = () => (ui.diffFull ? 20_000 : 4000);

/** What git writes for itself: the names are in the head of each file already. */
const NOISE = /^(index |--- |\+\+\+ |similarity index |dissimilarity index |(old|new) mode |rename to |copy to )/;
/** The rest of what it says before the lines of a file, in the words of the board. */
const meta = (line) =>
  [
    [/^new file mode .*/, t('New file', 'Tệp mới')],
    [/^deleted file mode .*/, t('Deleted file', 'Tệp bị xoá')],
    [/^rename from (.*)/, t('Renamed from $1', 'Đổi tên từ $1')],
    [/^copy from (.*)/, t('Copied from $1', 'Chép từ $1')],
    [/^(Binary files .*|GIT binary patch)/, t('Binary file, no lines to show', 'Tệp nhị phân, không có dòng nào để xem')],
  ].reduce((text, [from, to]) => text.replace(from, to), line);

/**
 * The lines of a patch as markup, numbered. With `notes` (the key of the diff) every line of code can be
 * clicked to remark on it.
 */
function lines(patch, notes) {
  const noted = new Set((notes ? ui.comments.get(notes) || [] : []).map((c) => `${c.file}:${c.side}:${c.line}`));
  let file = '';
  let [before, after] = [0, 0];
  let code = false;
  const out = [];
  for (const line of patch) {
    if (line.startsWith('diff --git')) {
      code = false;
      file = / b\/(.+)$/.exec(line)?.[1] || '';
      out.push(`<span class="l-file" data-file="${esc(file)}">${esc(file)}</span>`);
      continue;
    }
    if (line.startsWith('@@')) {
      const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)/.exec(line);
      if (at) [before, after, code] = [Number(at[1]), Number(at[2]), true];
      out.push(`<span class="l-hunk"><i class="no"></i>${esc(at?.[3]) || '…'}</span>`);
      continue;
    }
    if (!code || line.startsWith('\\')) {
      if (line && !NOISE.test(line)) out.push(`<span class="l-meta"><i class="no"></i>${esc(meta(line))}</span>`);
      continue;
    }
    const kind = line[0] === '+' ? 'l-add' : line[0] === '-' ? 'l-del' : '';
    const side = kind === 'l-del' ? 'old' : 'new';
    const no = kind === 'l-del' ? before : after;
    if (kind !== 'l-add') before += 1;
    if (kind !== 'l-del') after += 1;
    const text = `<i class="no">${no}</i>${esc(line) || ' '}`;
    if (!notes) out.push(`<span class="${kind}">${text}</span>`);
    else {
      const on = noted.has(`${file}:${side}:${no}`) ? ' noted' : '';
      out.push(`<span class="${kind} can-note${on}" data-action="diff-note" data-ck="${esc(notes)}" data-file="${esc(file)}" data-line="${no}" data-side="${side}" title="${esc(t('Click to comment on this line', 'Bấm để nhận xét dòng này'))}">${text}</span>`);
    }
  }
  // Each line is a block of its own. A line break between two would lie over the end of the line before it and catch the clicks there.
  return raw(out.join(''));
}

/** A long patch is worked out once for as long as nothing about it changes: the page draws itself every second. */
const drawn = new WeakMap();
function patchOf(diff, notes) {
  const token = `${isVi() ? 'vi' : 'en'}|${notes || ''}|${ui.diffFull}|${JSON.stringify(notes ? ui.comments.get(notes) || [] : [])}`;
  const before = drawn.get(diff);
  if (before?.token === token) return before;
  const all = String(diff.patch || '').split('\n');
  const made = { token, cut: all.length > most(), text: lines(all.slice(0, most()), notes), whole: new Map() };
  // git counts lines only; that a file is new or gone is said in the patch.
  all.forEach((line, i) => {
    const is = /^(new|deleted) file mode/.exec(line)?.[1];
    const name = is && / b\/(.+)$/.exec(all[i - 1])?.[1];
    if (name) made.whole.set(name, is);
  });
  drawn.set(diff, made);
  return made;
}

function origin(diff) {
  if (!diff.inplace) return '';
  const text = diff.history
    ? t(
        `This folder does not use git. Each file is compared against its contents right before the agent first edited it, using Claude Code history.${diff.unknown ? ` ${diff.unknown} ${diff.unknown === 1 ? 'file has' : 'files have'} no prior snapshot (usually changed by a shell command).` : ''}`,
        `Thư mục không dùng git. Mỗi tệp được so với nội dung ngay trước lần đầu agent sửa nó, theo ghi chép của Claude Code.${diff.unknown ? ` ${diff.unknown} tệp không có bản trước để so, thường là tệp bị đổi bằng lệnh shell.` : ''}`,
      )
    : t(
        `The team edited directly in the project folder. Below is the current state of files touched by agents compared to the latest commit${diff.noGit ? ' (this folder does not use git, so there is nothing to diff against)' : ''}.`,
        `Đội sửa trực tiếp trong thư mục dự án. Dưới đây là trạng thái hiện tại của các tệp agent đã chạm, so với commit gần nhất${diff.noGit ? ' (thư mục không dùng git nên không có gì để so)' : ''}.`,
      );
  return notice({ flat: true, text });
}

function fileRow(f, { counted, patch }) {
  const cut = f.path.lastIndexOf('/') + 1;
  const whole = patch?.whole.get(f.path);
  const tag = f.isNew || whole === 'new' ? html`<span class="chip">${t('new', 'mới')}</span>` : f.deleted || whole === 'deleted' ? html`<span class="chip">${t('deleted', 'đã xoá')}</span>` : '';
  const count = f.unknown ? html`<span class="muted">${t('no prior snapshot', 'không có bản trước')}</span>` : f.binary ? html`<span class="muted">${t('binary', 'nhị phân')}</span>` : counted ? html`<span class="add">+${num(f.added)}</span><span class="del">−${num(f.removed)}</span>` : '';
  return html`<li><button type="button" class="diff-file" data-action="diff-jump" data-path="${f.path}" title="${f.path}"${patch ? '' : raw(' disabled')}><span class="path"><span class="muted">${f.path.slice(0, cut)}</span><span>${f.path.slice(cut)}</span></span>${tag}<span class="diff-count small">${count}</span></button></li>`;
}

/**
 * @param o.notes  the key of the diff ('mission:<id>', 'task:<id>') when its lines may be remarked on
 * @param o.key    the same key: the head can then switch between the changed parts and whole files
 */
export function patchView(diff, { notes = null, key = null } = {}) {
  if (!diff) return html`<p class="empty">${t('Loading changes…', 'Đang tải thay đổi…')}</p>`;
  if (diff.error) return notice({ tone: 'bad', flat: true, text: diff.error, actions: key ? button(t('Reload', 'Tải lại'), 'reload-diff', { data: { key } }) : '' });
  if (!diff.files?.length) return html`${origin(diff)}<p class="empty">${t('No files changed.', 'Không có tệp nào thay đổi.')}</p>`;
  // Lines are counted unless the folder has no git and no record of what was there before either.
  const counted = !diff.noGit || diff.history;
  const patch = diff.patch ? patchOf(diff, notes) : null;
  return html`${origin(diff)}<div class="diff">
    <div class="diff-side">
      <div class="diff-head"><b>${t(`${num(diff.files.length)} ${diff.files.length === 1 ? 'file' : 'files'}`, `${num(diff.files.length)} tệp`)}</b>${counted ? html`<span class="add">+${num(diff.added)}</span><span class="del">−${num(diff.removed)}</span>` : ''}<span class="grow"></span>${key && patch
        ? button(ui.diffFull ? t('Changes only', 'Chỉ phần đổi') : t('Whole file', 'Cả tệp'), 'diff-full', { kind: 'ghost small', data: { diff: key }, title: ui.diffFull ? t('Show only changed hunks with context', 'Chỉ hiện phần thay đổi và vài dòng quanh nó') : t('Show full files with changes highlighted', 'Hiện toàn bộ từng tệp, phần thay đổi được tô màu') })
        : ''}</div>
      <ul class="diff-files">${diff.files.map((f) => fileRow(f, { counted, patch }))}</ul>
    </div>
    ${patch ? html`<div class="diff-main"><pre class="${cls('patch', { full: ui.diffFull })}" tabindex="0" aria-label="${t('Diff contents', 'Nội dung thay đổi')}">${patch.text}</pre>${patch.cut || diff.truncated ? html`<p class="small muted diff-cut">${t('Diff is too long, showing the beginning only. Open the folder to view everything.', 'Thay đổi quá dài nên chỉ hiện phần đầu. Mở thư mục để xem đủ.')}</p>` : ''}</div>` : ''}
  </div>`;
}

/**
 * The remarks on a diff, each with a box for its words, and the button that sends them all as one message:
 * to the task's own agent, or to the leader, who passes each one to the task that wrote that code.
 */
export function notesForm(key, { to }) {
  const list = ui.comments.get(key) || [];
  if (!list.length) return html`<p class="small muted notes-hint">${icon('comment')}<span>${t(`Click a line to comment. All comments are sent to ${to} in one message.`, `Bấm vào một dòng để nhận xét. Các nhận xét được gửi cho ${to} trong một tin nhắn.`)}</span></p>`;
  return html`<form class="notes" data-key="notes-${key}" data-submit="send-notes" data-ck="${key}">
    <h3>${t('Comments', 'Nhận xét')} <span class="count">${list.length}</span></h3>
    <div class="notes-rows">${list.map(
      (c, index) => html`<div class="note-row" data-key="nr-${c.file}:${c.side}:${c.line}">
        <p class="small clip" title="${c.code.trim()}"><b class="path">${c.file.split('/').at(-1)}:${c.line}</b>${c.side === 'old' ? t(' (old)', ' (bản cũ)') : ''} <span class="mono muted">${short(c.code.trim(), 90)}</span></p>
        <div class="note-say"><input class="input" name="note" data-draft aria-label="${t(`Comment for line ${c.line} of ${c.file}`, `Nhận xét cho dòng ${c.line} của ${c.file}`)}" placeholder="${t('What should change on this line?', 'Cần đổi gì ở dòng này?')}" />${button('', 'remove-note', { kind: 'ghost', iconName: 'x', title: t('Remove this comment', 'Bỏ nhận xét này'), data: { ck: key, index } })}</div>
      </div>`,
    )}</div>
    <div class="notes-foot">${button(t('Clear all', 'Bỏ hết'), 'clear-notes', { kind: 'ghost', data: { ck: key } })}${submit(t(`Send ${list.length} ${list.length === 1 ? 'comment' : 'comments'}`, `Gửi ${list.length} nhận xét`), { iconName: 'send', busyKey: `notes:${key}` })}</div>
  </form>`;
}
