// The settings of one project: where the team works and where the result goes, who gets the work, what an
// agent may run, and the commands that tell whether the project is fine.
import { html } from '../dom.js';
import { ENV_MODE, HANDOVER, MODE, PERMISSION } from '../format.js';
import { icon } from '../icons.js';
import { t } from '../i18n.js';
import { state } from '../store.js';
import { button, checkbox, group, notice, select, setRow, submit } from './parts.js';

const SHARED = ['node_modules', '.venv', 'venv', 'vendor', '.env', 'artifacts', 'release'];
const general = (label) => t(`Global default (${label})`, `Theo cài đặt chung (${label})`);

function whereTo(project, s, data) {
  const repo = project.repo || {};
  // A folder without git gets a repository of Workboard's own, so the team works on branches there too.
  const shadow = Boolean(project.repo && !repo.isGit);
  const mayBranch = shadow || Boolean(repo.isGit && repo.hasCommits);
  const apart = s.isolation === 'worktree';
  const handover = s.handover || state.settings.run.handover;
  const commit = s.autoCommit === true ? '1' : s.autoCommit === false ? '0' : '';
  return group(t('Workspace & delivery', 'Nơi làm và kết quả'), html`
    <div class="rows">
      ${setRow(
        t('Where the team works', 'Đội làm ở đâu'),
        t('Isolated copy: each task runs in its own copy of the project so multiple agents work in parallel without colliding or touching your open files. Direct edit: agents edit this folder directly with instant changes; tasks touching different files still run in parallel.', 'Thư mục riêng: mỗi việc làm ở một bản sao của dự án, nhiều agent chạy song song mà không đè lên nhau và không đụng tệp bạn đang mở. Sửa trực tiếp: agent sửa ngay trong thư mục này, thay đổi hiện ra tức thì; các việc sửa những tệp khác nhau vẫn chạy song song.'),
        select('isolation', [{ value: 'worktree', label: t('Isolated copy', 'Thư mục riêng') }, { value: 'inplace', label: t('Direct edit', 'Sửa trực tiếp') }], s.isolation, { change: 'ws-setting', data, disabled: !mayBranch, label: t('Where the team works', 'Đội làm ở đâu') }),
      )}
      ${apart && !shadow && mayBranch
        ? setRow(t('When the team finishes', 'Khi đội làm xong'), HANDOVER[handover].hint, select('handover', [{ value: '', label: general(HANDOVER[state.settings.run.handover].short) }, ...Object.entries(HANDOVER).map(([value, h]) => ({ value, label: h.label }))], s.handover || '', { change: 'ws-setting', data, label: t('When the team finishes', 'Khi đội làm xong') }))
        : ''}
      ${apart && !shadow && mayBranch && handover === 'direct'
        ? setRow(
            t('Auto-commit on delivery', 'Tự commit khi đưa vào dự án'),
            t('Commits only the files changed by the team onto your current branch, using your git identity and the mission title. Never pushes.', 'Commit đúng các tệp đội đã đổi lên nhánh đang mở, bằng tên git của bạn, tiêu đề là tên nhiệm vụ. Không đẩy lên đâu cả.'),
            select('autoCommit', [{ value: '', label: general(state.settings.run.autoCommit ? t('Yes', 'Có') : t('No', 'Không')) }, { value: '1', label: t('Yes', 'Có') }, { value: '0', label: t('No', 'Không') }], commit, { change: 'ws-autocommit', data, label: t('Auto-commit on delivery', 'Tự commit khi đưa vào dự án') }),
          )
        : ''}
    </div>
    ${mayBranch ? '' : notice({ tone: 'warn', flat: true, text: t('This repo has no commits yet, so agents edit directly in the folder. Once you make an initial commit, isolated copies become available.', 'Repo này chưa có commit nào, nên agent sửa thẳng trong thư mục. Có commit đầu tiên rồi thì chọn được thư mục riêng.') })}
    ${shadow && apart ? notice({ flat: true, text: t('This folder does not use git. Workboard keeps a separate git repo outside the project folder so the team can still work in parallel, merge, and deliver changes here.', 'Thư mục này không dùng git. Workboard giữ một kho git riêng cho nó ở ngoài thư mục dự án, nên đội vẫn làm song song rồi gộp, xong thì đưa thay đổi vào đây.') }) : ''}
    ${mayBranch && apart && repo.dirty && handover === 'branch' ? notice({ tone: 'warn', flat: true, text: t(`This project has ${repo.dirty} uncommitted ${repo.dirty === 1 ? 'change' : 'changes'}. When keeping results on a separate branch, the team starts from the latest commit and will not see those changes.`, `Dự án có ${repo.dirty} thay đổi chưa commit. Khi giữ kết quả trên nhánh riêng, đội bắt đầu từ commit gần nhất nên không thấy các thay đổi đó.`) }) : ''}`);
}

function whoAndHow(project, s, data) {
  const run = state.settings.run;
  const permission = s.permission || run.permission;
  return group(t('Routing & permissions', 'Giao việc và quyền'), html`<div class="rows">
    ${setRow(
      t('Routing override for this project', 'Cách giao việc riêng cho dự án này'),
      s.routingMode ? MODE[s.routingMode].hint : t('Using the global routing mode from the top bar.', 'Đang theo cách chung, chọn ở thanh trên cùng.'),
      select('routingMode', [{ value: '', label: general(MODE[state.settings.routing.mode].label) }, ...Object.entries(MODE).map(([value, m]) => ({ value, label: m.label }))], s.routingMode || '', { change: 'ws-setting', data, label: t('Routing mode', 'Cách giao việc') }),
    )}
    ${setRow(
      t('When an agent runs a command', 'Khi agent cần chạy lệnh'),
      PERMISSION[permission].hint,
      select('permission', [{ value: '', label: general(PERMISSION[run.permission].label) }, ...Object.entries(PERMISSION).map(([value, p]) => ({ value, label: p.label }))], s.permission || '', { change: 'ws-setting', data, label: t('When an agent runs a command', 'Khi agent cần chạy lệnh') }),
    )}
    ${s.allow?.length
      ? setRow(
          t('Always-allowed commands', 'Lệnh luôn được phép'),
          t('You chose "always allow" for commands starting with:', 'Bạn đã chọn "luôn cho phép" với các lệnh bắt đầu như sau.'),
          html`<div class="wrap">${s.allow.map((rule, index) => html`<span class="chip"><span class="mono">${rule.tool}${rule.prefix ? `: ${rule.prefix}` : ''}</span><button type="button" class="x" data-action="remove-rule" data-workspace="${project.id}" data-index="${index}" title="${t('Remove this rule', 'Bỏ quy tắc này')}" aria-label="${t('Remove this rule', 'Bỏ quy tắc này')}">${icon('x', 's')}</button></span>`)}</div>`,
          { tall: true },
        )
      : ''}
  </div>`);
}

const checks = (project, s) => {
  const head = project.repo?.sha || project.repo?.head || '';
  const memSha = project.memorySha || '';
  const stale = Boolean(memSha && head && !head.startsWith(memSha) && !memSha.startsWith(head));
  return group(t('Checks & memory', 'Kiểm tra và ghi nhớ'), html`<form class="rows" data-key="work-${project.id}" data-submit="save-ws-work" data-workspace="${project.id}">
    ${setRow(
      t('Project check commands', 'Lệnh kiểm tra của dự án'),
      t(`One command per line. Workboard runs these on the merged mission result without spending tokens; the leader reads the output instead of rerunning them. Commands exceeding ${state.server?.checkMinutes || 5} min are stopped.`, `Mỗi dòng một lệnh. Workboard chạy chúng trên kết quả đã gộp của nhiệm vụ, không tốn token; trưởng nhóm đọc kết quả thay vì tự chạy lại. Lệnh nào quá ${state.server?.checkMinutes || 5} phút sẽ bị dừng.`),
      html`<textarea class="textarea mono" name="checks" rows="3" data-draft aria-label="${t('Check commands, one per line', 'Lệnh kiểm tra, mỗi dòng một lệnh')}" placeholder="npm test&#10;npx tsc --noEmit">${(s.checks || []).join('\n')}</textarea>
        ${checkbox('autoCheck', t('Run automatically when all mission tasks finish', 'Tự chạy khi mọi việc của nhiệm vụ đã xong'), '', s.autoCheck !== false)}`,
      { tall: true },
    )}
    ${setRow(
      t('Quick checks after each task', 'Kiểm tra nhanh sau từng việc'),
      t('One lightweight command per line (e.g. syntax check or small unit test). Runs right after each code edit task to catch errors before downstream tasks build on it.', 'Mỗi dòng một lệnh nhẹ (ví dụ kiểm tra cú pháp hoặc test đơn vị nhỏ). Chạy ngay sau từng việc sửa mã để phát hiện lỗi sớm trước khi việc sau xây tiếp.'),
      html`<textarea class="textarea mono" name="quickChecks" rows="2" data-draft aria-label="${t('Quick check commands, one per line', 'Lệnh kiểm tra nhanh, mỗi dòng một lệnh')}" placeholder="node --check src/index.mjs">${(s.quickChecks || []).join('\n')}</textarea>
        ${checkbox('autoQuickCheck', t('Run automatically after each edit task', 'Tự chạy sau mỗi việc sửa mã'), '', s.autoQuickCheck !== false)}`,
      { tall: true },
    )}
    ${setRow(
      t('High-risk paths', 'Đường dẫn rủi ro cao'),
      t('One path pattern per line (e.g. src/payment/**, src/auth/**). With "By path risk" review, tasks touching these files receive a thorough leader review.', 'Mỗi dòng một mẫu đường dẫn (ví dụ src/payment/**, src/auth/**). Khi chọn mức soát "Theo rủi ro đường dẫn", việc đụng các tệp này sẽ được trưởng nhóm soát kỹ.'),
      html`<textarea class="textarea mono" name="riskPaths" rows="2" data-draft aria-label="${t('High-risk paths, one pattern per line', 'Đường dẫn rủi ro cao, mỗi dòng một mẫu')}" placeholder="src/payment/**&#10;src/auth/**">${(s.riskPaths || []).join('\n')}</textarea>`,
      { tall: true },
    )}
    ${setRow(
      t('Environment file (.env)', 'Tệp môi trường (.env)'),
      t('Choose how .env files are handled when creating an isolated workspace for agents.', 'Chọn cách xử lý tệp .env khi tạo thư mục riêng cho agent làm việc.'),
      select('envMode', Object.entries(ENV_MODE).map(([value, label]) => ({ value, label })), s.envMode || 'copy', { klass: 'wide', label: t('.env file handling', 'Xử lý tệp .env') }),
    )}
    ${setRow(
      t('Shared dependency folders', 'Thư mục phụ thuộc dùng chung'),
      t('Isolated copies omit gitignored items like node_modules, so tests cannot run. Comma-separated names listed here are linked from the project; small files like .env are copied (unless overridden above). Leave blank to share nothing.', 'Bản sao để đội làm việc không có những gì git bỏ qua, như node_modules, nên không chạy được test. Tên ghi ở đây, cách nhau bằng dấu phẩy, được nối sang từ dự án; tệp nhỏ như .env thì được chép sang (trừ khi bạn đổi mục .env ở trên). Để trống là không dùng chung.'),
      html`<input class="input mono" name="shared" data-draft aria-label="${t('Shared folders', 'Thư mục dùng chung')}" value="${(Array.isArray(s.shared) ? s.shared : SHARED).join(', ')}" />
        ${checkbox('depsLocked', t('Block agents from installing or removing packages there', 'Chặn agent cài, gỡ gói trong các thư mục đó'), t('Those are your real project folders: changes there alter your local environment. Missing packages are noted in the report.', 'Đó là thư mục thật của dự án: agent đổi ở đó là đổi luôn môi trường của bạn. Gói còn thiếu được ghi vào báo cáo.'), s.depsLocked !== false)}`,
      { tall: true },
    )}
    ${setRow(
      t('Project memory', 'Ghi nhớ của dự án'),
      html`${t('Shared across all lines in this project (conventions, architecture, test commands).', 'Dùng chung cho mọi luồng trong dự án (quy ước, kiến trúc, lệnh test).')}${memSha ? html` ${t('Recorded at commit', 'Ghi tại commit')} <code>${memSha.slice(0, 7)}</code>${stale ? html` <span class="tone-warn">(${t('repo moved to', 'repo đã tiến sang')} <code>${head.slice(0, 7)}</code>${t(', worth reviewing', ', nên rà lại')})</span>` : ''}.` : ''}`,
      html`<textarea class="textarea" name="memory" rows="5" data-draft aria-label="${t('Project memory', 'Ghi nhớ của dự án')}" placeholder="${t('Example: Use ESM (.mjs), no external dependencies. Run tests with npm test.', 'Ví dụ: Dùng ESM (.mjs), không thêm dependency ngoài. Chạy test bằng npm test.')}">${project.memory || ''}</textarea>
        ${checkbox('memoryLock', t('Lock project memory', 'Khoá ghi nhớ dự án'), t('Prevents the leader from automatically updating this memory.', 'Trưởng nhóm không tự cập nhật phần ghi nhớ này.'), Boolean(project.memoryLock))}`,
      { tall: true },
    )}
    <div class="set end">${submit(t('Save', 'Lưu'), { iconName: 'check', busyKey: 'ws-setting' })}</div>
  </form>`);
};

export function projectSettings(project) {
  const s = project.settings || {};
  const data = { workspace: project.id };
  return html`<div class="settings-col" data-key="project-settings">
    ${whereTo(project, s, data)}${whoAndHow(project, s, data)}${checks(project, s)}
    ${group(t('Remove project', 'Xoá dự án'), html`<div class="rows">${setRow(t('Remove from board', 'Xoá khỏi bảng'), t('Only removes it from Workboard along with its missions and unmerged work branches. Your folder and source code stay intact.', 'Chỉ xoá khỏi Workboard, cùng các nhiệm vụ và nhánh làm việc chưa gộp. Thư mục và mã nguồn của bạn giữ nguyên.'), button(t('Remove project', 'Xoá dự án'), 'ask-remove-workspace', { kind: 'danger', iconName: 'trash', data }))}</div>`)}
  </div>`;
}
