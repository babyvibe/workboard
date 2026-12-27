// The settings of one project: where the team works and where the result goes, who gets the work, what an
// agent may run, and the commands that tell whether the project is fine.
import { html } from '../dom.js';
import { HANDOVER, MODE, PERMISSION } from '../format.js';
import { icon } from '../icons.js';
import { state } from '../store.js';
import { button, checkbox, group, notice, select, setRow, submit } from './parts.js';

const SHARED = ['node_modules', '.venv', 'venv', 'vendor', '.env', 'artifacts', 'release'];
const general = (label) => `Theo cài đặt chung (${label})`;

function whereTo(project, s, data) {
  const repo = project.repo || {};
  // A folder without git gets a repository of Workboard's own, so the team works on branches there too.
  const shadow = Boolean(project.repo && !repo.isGit);
  const mayBranch = shadow || Boolean(repo.isGit && repo.hasCommits);
  const apart = s.isolation === 'worktree';
  const handover = s.handover || state.settings.run.handover;
  const commit = s.autoCommit === true ? '1' : s.autoCommit === false ? '0' : '';
  return group('Nơi làm và kết quả', html`
    <div class="rows">
      ${setRow(
        'Đội làm ở đâu',
        'Thư mục riêng: mỗi việc làm ở một bản sao của dự án, nhiều agent chạy song song mà không đè lên nhau và không đụng tệp bạn đang mở. Sửa trực tiếp: agent sửa ngay trong thư mục này, thay đổi hiện ra tức thì; các việc sửa những tệp khác nhau vẫn chạy song song.',
        select('isolation', [{ value: 'worktree', label: 'Thư mục riêng' }, { value: 'inplace', label: 'Sửa trực tiếp' }], s.isolation, { change: 'ws-setting', data, disabled: !mayBranch, label: 'Đội làm ở đâu' }),
      )}
      ${apart && !shadow && mayBranch
        ? setRow('Khi đội làm xong', HANDOVER[handover].hint, select('handover', [{ value: '', label: general(HANDOVER[state.settings.run.handover].short) }, ...Object.entries(HANDOVER).map(([value, h]) => ({ value, label: h.label }))], s.handover || '', { change: 'ws-setting', data, label: 'Khi đội làm xong' }))
        : ''}
      ${apart && !shadow && mayBranch && handover === 'direct'
        ? setRow(
            'Tự commit khi đưa vào dự án',
            'Commit đúng các tệp đội đã đổi lên nhánh đang mở, bằng tên git của bạn, tiêu đề là tên nhiệm vụ. Không đẩy lên đâu cả.',
            select('autoCommit', [{ value: '', label: general(state.settings.run.autoCommit ? 'Có' : 'Không') }, { value: '1', label: 'Có' }, { value: '0', label: 'Không' }], commit, { change: 'ws-autocommit', data, label: 'Tự commit khi đưa vào dự án' }),
          )
        : ''}
    </div>
    ${mayBranch ? '' : notice({ tone: 'warn', flat: true, text: 'Repo này chưa có commit nào, nên agent sửa thẳng trong thư mục. Có commit đầu tiên rồi thì chọn được thư mục riêng.' })}
    ${shadow && apart ? notice({ flat: true, text: 'Thư mục này không dùng git. Workboard giữ một kho git riêng cho nó ở ngoài thư mục dự án, nên đội vẫn làm song song rồi gộp, xong thì đưa thay đổi vào đây.' }) : ''}
    ${mayBranch && apart && repo.dirty && handover === 'branch' ? notice({ tone: 'warn', flat: true, text: `Dự án có ${repo.dirty} thay đổi chưa commit. Khi giữ kết quả trên nhánh riêng, đội bắt đầu từ commit gần nhất nên không thấy các thay đổi đó.` }) : ''}`);
}

function whoAndHow(project, s, data) {
  const run = state.settings.run;
  const permission = s.permission || run.permission;
  return group('Giao việc và quyền', html`<div class="rows">
    ${setRow(
      'Cách giao việc riêng cho dự án này',
      s.routingMode ? MODE[s.routingMode].hint : 'Đang theo cách chung, chọn ở thanh trên cùng.',
      select('routingMode', [{ value: '', label: general(MODE[state.settings.routing.mode].label) }, ...Object.entries(MODE).map(([value, m]) => ({ value, label: m.label }))], s.routingMode || '', { change: 'ws-setting', data, label: 'Cách giao việc' }),
    )}
    ${setRow(
      'Khi agent cần chạy lệnh',
      PERMISSION[permission].hint,
      select('permission', [{ value: '', label: general(PERMISSION[run.permission].label) }, ...Object.entries(PERMISSION).map(([value, p]) => ({ value, label: p.label }))], s.permission || '', { change: 'ws-setting', data, label: 'Khi agent cần chạy lệnh' }),
    )}
    ${s.allow?.length
      ? setRow(
          'Lệnh luôn được phép',
          'Bạn đã chọn "luôn cho phép" với các lệnh bắt đầu như sau.',
          html`<div class="wrap">${s.allow.map((rule, index) => html`<span class="chip"><span class="mono">${rule.tool}${rule.prefix ? `: ${rule.prefix}` : ''}</span><button type="button" class="x" data-action="remove-rule" data-workspace="${project.id}" data-index="${index}" title="Bỏ quy tắc này" aria-label="Bỏ quy tắc này">${icon('x', 's')}</button></span>`)}</div>`,
          { tall: true },
        )
      : ''}
  </div>`);
}

const checks = (project, s) =>
  group('Kiểm tra', html`<form class="rows" data-key="work-${project.id}" data-submit="save-ws-work" data-workspace="${project.id}">
    ${setRow(
      'Lệnh kiểm tra của dự án',
      'Mỗi dòng một lệnh. Workboard chạy chúng trên kết quả đã gộp của nhiệm vụ, không tốn token; trưởng nhóm đọc kết quả thay vì tự chạy lại. Lệnh nào quá 5 phút sẽ bị dừng.',
      html`<textarea class="textarea mono" name="checks" rows="3" data-draft aria-label="Lệnh kiểm tra, mỗi dòng một lệnh" placeholder="npm test&#10;npx tsc --noEmit">${(s.checks || []).join('\n')}</textarea>
        ${checkbox('autoCheck', 'Tự chạy khi mọi việc của nhiệm vụ đã xong', '', s.autoCheck !== false)}`,
      { tall: true },
    )}
    ${setRow(
      'Thư mục phụ thuộc dùng chung',
      'Bản sao để đội làm việc không có những gì git bỏ qua, như node_modules, nên không chạy được test. Tên ghi ở đây, cách nhau bằng dấu phẩy, được nối sang từ dự án; tệp nhỏ như .env thì được chép sang. Để trống là không dùng chung.',
      html`<input class="input mono" name="shared" data-draft aria-label="Thư mục dùng chung" value="${(Array.isArray(s.shared) ? s.shared : SHARED).join(', ')}" />
        ${checkbox('depsLocked', 'Chặn agent cài, gỡ gói trong các thư mục đó', 'Đó là thư mục thật của dự án: agent đổi ở đó là đổi luôn môi trường của bạn. Gói còn thiếu được ghi vào báo cáo.', s.depsLocked !== false)}`,
      { tall: true },
    )}
    <div class="set end">${submit('Lưu', { iconName: 'check', busyKey: 'ws-setting' })}</div>
  </form>`);

export function projectSettings(project) {
  const s = project.settings || {};
  const data = { workspace: project.id };
  return html`<div class="settings-col" data-key="project-settings">
    ${whereTo(project, s, data)}${whoAndHow(project, s, data)}${checks(project, s)}
    ${group('Xoá dự án', html`<div class="rows">${setRow('Xoá khỏi bảng', 'Chỉ xoá khỏi Workboard, cùng các nhiệm vụ và nhánh làm việc chưa gộp. Thư mục và mã nguồn của bạn giữ nguyên.', button('Xoá dự án', 'ask-remove-workspace', { kind: 'danger', iconName: 'trash', data }))}</div>`)}
  </div>`;
}
