<h1 align="center">Workboard</h1>

<p align="center">
  <b>Bảng điều khiển trên máy cho cả một đội agent viết mã</b><br />
  Claude Code · Google Gemini · ChatGPT Codex · DeepSeek — cùng làm một dự án.
</p>

<p align="center">
  <a href="README.md">English</a> · <b>Tiếng Việt</b>
</p>

<p align="center">
  <img alt="Node 22+" src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white" />
  <img alt="Zero dependencies" src="https://img.shields.io/badge/dependencies-0-blue" />
  <img alt="UI EN/VI" src="https://img.shields.io/badge/UI-English%20%7C%20Ti%E1%BA%BFng%20Vi%E1%BB%87t-6f42c1" />
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-green" />
</p>

<p align="center">
  <a href="#chạy-nhanh">Chạy nhanh</a> ·
  <a href="#cách-dùng">Cách dùng (UI / MCP / Skill)</a> ·
  <a href="#app-desktop-vs-workboard">Hiệu năng</a> ·
  <a href="#kết-nối-nhà-cung-cấp">Nhà cung cấp</a> ·
  <a href="#kiến-trúc-hệ-thống">Kiến trúc</a>
</p>

<p align="center">
  <img src="docs/images/workboard-intro.webp" alt="Video giới thiệu Workboard (42 giây)" />
  <br />
  <sub><a href="https://github.com/babyvibe/workboard/raw/main/docs/workboard-intro.mp4">▶ Tải / xem bản 1080p MP4 có nhạc nền (6.5 MB)</a></sub>
</p>

---

## Điểm nổi bật

- **4 nhà cung cấp, 1 bảng** — Tự động chuyển việc giữa **Claude, Google, ChatGPT và DeepSeek** bằng gói thuê bao sẵn có (hỗ trợ nhiều tài khoản).
- **Chạy song song không đè code** — Mỗi việc có nhánh git worktree riêng, khai báo tệp sở hữu trước và tự ưu tiên việc chặn phụ thuộc.
- **Tiết kiệm token** — Hồ sơ gọn 6 công cụ (~9K vs ~25K token/bước trên Claude) + dùng chung prompt cache.
- **Can thiệp mọi lúc** — Xem workflow trực quan, nhắn agent giữa chừng, duyệt lệnh, nhờ agent gộp xung đột hoặc làm lại từ bất kỳ điểm nào.
- **An toàn mặc định** — Thay đổi vào dự án ở dạng **chưa commit**; chặn hoàn toàn `git push`, tạo PR và release ở mọi agent.
- **0 gói phụ thuộc** — Node.js 22+ ESM thuần, không build, chỉ nghe `127.0.0.1`, CI chạy trên Windows/macOS/Linux. Giao diện **Anh / Việt** (mặc định tiếng Anh, đổi 1 chạm).

## Cách hoạt động

```mermaid
flowchart LR
  User["Bạn / Claude Code (MCP)"] --> Leader["Trưởng nhóm<br/>(Lập kế hoạch & Soát)"]
  Leader --> W1["Agent 1<br/>git worktree"]
  Leader --> W2["Agent 2<br/>git worktree"]
  Leader --> W3["Agent N<br/>git worktree"]
  W1 & W2 & W3 --> Merge["Tự gộp +<br/>Chạy kiểm tra"]
  Merge --> Repo["Thư mục dự án<br/>(chưa commit)"]
```

1. **Giao mục tiêu** → Trưởng nhóm đọc repo, chốt hợp đồng API dùng chung và chia các việc độc lập.
2. **Chạy song song** → Các agent làm đồng thời trên nhánh riêng, tự phân bổ theo độ khó và hạn mức từng hãng.
3. **Kiểm tra & giao kết quả** → Chạy kiểm tra so với baseline và trưởng nhóm soát trước khi đưa sạch về thư mục dự án để bạn commit.

## Chạy nhanh

**Xem thử không cần tài khoản** (không tốn token, mở `http://127.0.0.1:7792`):

```bash
git clone https://github.com/babyvibe/workboard.git
cd workboard
npm run demo
```

**Chạy thật** (cần Node 22+ và Git 2.26+, mở `http://127.0.0.1:7790`, không cần `npm install`):

```bash
npm start
```

| Lệnh | Tác dụng |
|---|---|
| `node launch.mjs` | Chạy nền & mở cửa sổ riêng (`--status`, `--stop`) |
| `node scripts/shortcuts.mjs` | Tạo biểu tượng Desktop / Start Menu (Windows) |
| `npm run demo -- --all` | Bảng mẫu hiển thị đủ mọi trạng thái giao diện |

> **Lưu ý Windows:** Tránh Node.js `24.0–24.15` do [lỗi crash của Node](https://github.com/nodejs/node/issues/63620).

## Kết nối nhà cung cấp

Chỉ cần **ít nhất 1 bên** ở **Cài đặt > Kết nối** (CLI đã đăng nhập sẵn sẽ tự nhận):

| Nhà cung cấp | Yêu cầu | Cài & đăng nhập |
|---|---|---|
| **Claude** | Gói Claude | `npm i -g @anthropic-ai/claude-code` → `claude auth login` |
| **Google** | Google AI Pro / Ultra | Win: `winget install Google.AntigravityCLI` · Mac/Linux: `curl -fsSL https://antigravity.google/cli/install.sh \| bash` → bấm **Đăng nhập** trên bảng |
| **ChatGPT** | Gói ChatGPT | `npm i -g @openai/codex` → `codex login` |
| **DeepSeek** | Khoá API (theo token) | Cần Claude Code → dán khoá từ [platform.deepseek.com](https://platform.deepseek.com/api_keys) (lưu trong kho khoá HĐH) |

## Cách dùng

> **💡 Khuyên dùng để tiết kiệm token nhất:** Lên kế hoạch hoàn chỉnh (kiến trúc, danh sách tệp, yêu cầu chi tiết) trước bằng **Claude**, **ChatGPT (GPT)** hoặc **Google Antigravity**, sau đó dùng skill `/workboard` (hoặc MCP) giao thẳng bản kế hoạch cho Workboard thực thi. Nhờ không tốn lượt dò tìm qua lại, Workboard chia việc song song ngay với hồ sơ gọn và tiết kiệm token tối đa.

### 1. Dùng trực tiếp trên giao diện Workboard
1. Bấm **Thêm dự án** và chọn thư mục mã nguồn.
2. Nhập mục tiêu vào ô giao việc, chọn nhanh chế độ (**Tiết kiệm / Cân bằng / Kỹ**).
3. Bấm **Giao việc** (trưởng nhóm chia thành nhiều việc song song) hoặc **Một việc** (1 agent gọn cho sửa nhỏ).
4. Theo dõi trực tiếp trên workflow, xử lý thông báo ở biểu tượng chuông, rồi xem diff và bấm **Commit**.

### 2. Dùng ngay trong Claude Code qua MCP
Để phiên chat Claude Desktop / CLI giao code cho đội Workboard, còn Claude giữ trình duyệt, skill và MCP của nó để tự kiểm thử:

1. Mở **Cài đặt > Ứng dụng** → bấm **Cài vào Claude Code**.
2. Mở lại phiên Claude Code.
3. Nhắn tự nhiên trong khung chat:
   > *"Giao việc này cho đội: thêm xuất Excel cho trang báo cáo, xong thì mở app kiểm tra giúp tôi."*
4. **Vòng lặp:** Claude gọi `delegate` → `wait` (chỉ trả về khi xong hoặc cần bạn) → tự chạy thử kết quả → gửi lại yêu cầu sửa nếu còn lỗi.

### 3. Dùng lệnh nhanh `/workboard` (Skill)
1. Chép thư mục [`skill/workboard`](skill/workboard) vào `~/.claude/skills/workboard`.
2. Sửa đường dẫn thư mục Workboard của bạn ở đầu tệp `SKILL.md`.
3. Gõ `/workboard` để mở bảng cạnh khung chat, hoặc `/workboard <việc cần làm>` để mở và giao việc luôn.

## App Desktop vs Workboard

Đo bằng `npm run benchmark` (điều phối & git worktree thật của Workboard + hồ sơ token Claude Code đã đo: 25K Desktop đầy đủ vs 9K agent gọn / 6K trưởng nhóm, ~4 giây/lượt):

### So sánh trực tiếp

| Cỡ việc | App Desktop (1 phiên) | Workboard Một việc (1 agent) | Workboard Đội (song song) | Khuyến nghị |
|---|---|---|---|---|
| **Nhỏ**<br>1 việc · 4 lượt | **128K** tok · **16s** | **64K** tok · **20s**<br>🟢 `-50% tok` · `+4s` | 87K tok · 28s<br>🟡 `-32% tok` · `+12s` | **Desktop** nếu cần nhanh<br>**Một việc** để giảm nửa token |
| **Vừa**<br>3 việc · 15 lượt | **726K** tok · **60s** | 486K tok · 64s<br>🟡 `-33% tok` · `+4s` | **310K** tok · **43s** *(3 agent)*<br>🟢 **`-57% tok` · `-28% thời gian`** | **Workboard Đội** thắng cả hai |
| **Lớn**<br>6 việc · 36 lượt | **2,876K** tok · **144s** | 2,300K tok · 149s<br>🟡 `-20% tok` · `+5s` | **736K** tok · **72s** *(4 agent)*<br>🟢 **`-74% tok` · `nhanh gấp 2×`** | **Workboard Đội** vượt trội |

### Biểu đồ trực quan (Việc lớn: 6 việc, 36 lượt)

```text
Tổng token (càng thấp càng tốt)
App Desktop (đầy đủ, 1 phiên)   ████████████████████  2,876K
Workboard Một việc (gọn, 1 ag.) ████████████████      2,300K  (-20%)
Workboard Đội (4 agent)         █████                   736K  (-74%)

Thời gian chạy (càng thấp càng tốt)
App Desktop (tuần tự)           ████████████████████    144s
Workboard Một việc (tuần tự)    █████████████████████   149s  (+3%)
Workboard Đội (4 song song)     ██████████               72s  (-50%, nhanh gấp 2×)
```

> **Vì sao?** Trong một phiên Desktop dài, lịch sử gửi lại tăng theo bình phương ($O(N^2)$) cộng thêm ~25K token công cụ mỗi lượt. Workboard Đội giữ ngữ cảnh mỗi agent ngắn, dùng chung cache `WORKER_SYSTEM` và chạy song song trên các git worktree riêng.

<details>
<summary>Bảng số liệu đo chi tiết & lượt chạy thật trên Claude Code</summary>

| Cỡ việc | Cách chạy | Tổng token | Đủ giá | Thời gian | Trễ điều phối | So với Desktop |
|---|---|---:|---:|---:|---:|---|
| Nhỏ (1 việc, 4 lượt) | App Desktop (1 phiên, đầy đủ) | 128K | 39K | 16s | 0s | chuẩn |
| Nhỏ (1 việc, 4 lượt) | Workboard — Một việc (1 agent, gọn) | 64K | 23K | 20s | 3.8s | -50% token / +24% thời gian |
| Nhỏ (1 việc, 4 lượt) | Workboard — Đội (trưởng nhóm + 1 agent) | 87K | 37K | 28s | 4.4s | -32% token / +77% thời gian |
| Vừa (3 việc, 15 lượt) | App Desktop (1 phiên, đầy đủ) | 726K | 82K | 60s | 0s | chuẩn |
| Vừa (3 việc, 15 lượt) | Workboard — Một việc (1 agent, gọn) | 486K | 66K | 64s | 4.0s | -33% token / +7% thời gian |
| Vừa (3 việc, 15 lượt) | Workboard — Đội (3 agent song song) | 310K | 85K | 43s | 7.4s | -57% token / -28% thời gian |
| Lớn (6 việc, 36 lượt) | App Desktop (1 phiên, đầy đủ) | 2,876K | 164K | 144s | 0s | chuẩn |
| Lớn (6 việc, 36 lượt) | Workboard — Một việc (1 agent, gọn) | 2,300K | 148K | 149s | 5.0s | -20% token / +3% thời gian |
| Lớn (6 việc, 36 lượt) | Workboard — Đội (4 agent song song) | 736K | 163K | 72s | 7.8s | -74% token / -50% thời gian |

Lượt chạy thật với Claude Code (2 hàm + test + tài liệu): App Desktop **445K tổng (60K đủ giá) trong 35s** vs Workboard Một việc **120K (7K đủ giá) trong 29s** vs Workboard Đội 3 việc **234K (19K đủ giá) trong 65s**.

</details>

## Ảnh giao diện

| Workflow một nhiệm vụ | Toàn cảnh dự án |
|---|---|
| ![Workflow nhiệm vụ](docs/images/workflow-nhiem-vu.png) | ![Workflow dự án](docs/images/workflow-du-an.png) |
| **Diễn biến từng bước của agent** | **Diff & nhận xét từng dòng** |
| ![Diễn biến](docs/images/dien-bien.png) | ![Thay đổi](docs/images/thay-doi.png) |
| **Làm lại từ điểm tuỳ chọn** | **Điều phối & hạn mức** |
| ![Làm lại](docs/images/lam-lai.png) | ![Điều phối](docs/images/dieu-phoi.png) |

## Tính năng & An toàn

| Nhóm | Tính năng chính |
|---|---|
| **Điều phối & chi phí** | Chế độ 1 chạm **Tiết kiệm / Cân bằng / Kỹ**; trần token cả nhiệm vụ; bảng thống kê theo việc được duyệt (token & chi phí/việc); hồ sơ Codex gọn. |
| **Chất lượng** | Kiểm tra so với baseline (tách lỗi có sẵn khỏi lỗi mới); kiểm tra nhanh sau từng việc; soát theo rủi ro đường dẫn nhạy cảm; dừng sớm khi lỗi lặp lại; giữ nguyên nhân lỗi đầu tiên trong log. |
| **Độ tin cậy** | Cảnh báo agent treo; nút **Giao agent gộp xung đột**; ghi nhớ cấp dự án kèm dấu Git SHA; chốt sẵn hợp đồng API trong kế hoạch. |
| **An toàn** | Chỉ nghe `127.0.0.1`; khoá DeepSeek lưu trong kho khoá HĐH (DPAPI / macOS Keychain / `secret-tool`); lọc biến môi trường nhạy cảm; chọn chế độ chia sẻ `.env` (`copy` / `example` / `none`); chặn sửa ngoài phạm vi luồng; chặn `git push`/PR. |
| **Claude MCP** | Bấm **Cài đặt > Ứng dụng > Cài vào Claude Code** để giao việc thẳng từ khung chat Claude (`delegate` / `wait`). Chép [`skill/workboard`](skill/workboard) vào `~/.claude/skills/` để dùng `/workboard`. |

## Kiến trúc hệ thống

> Sơ đồ ngắn gọn giúp lập trình viên và AI agent nắm nhanh toàn bộ codebase.

```text
server.mjs              Điểm vào HTTP + SSE (mặc định 127.0.0.1:7790)
src/
  dispatcher.mjs        Điều phối lõi: dự án, luồng, nhiệm vụ, việc, lập lịch, soát, gộp
  router.mjs            Chính sách chọn nhà cung cấp, model, effort và tự chuyển khi hết hạn mức
  providers.mjs         Trạng thái nhà cung cấp, hạn mức, chi phí và sổ thống kê việc được duyệt
  quality.mjs           So sánh baseline, chữ ký lỗi lặp, cắt log giữ lỗi đầu, soát rủi ro, ưu tiên việc
  prompts.mjs           Prompt trưởng nhóm & agent, JSON schema, định dạng ghi nhớ & hợp đồng API
  git.mjs               Quản lý worktree, diff, gộp an toàn, shadow git cho thư mục chưa dùng git
  claims.mjs            Kiểm tra trùng phạm vi tệp giữa các việc
  engine.mjs            Tiến trình Claude Code & DeepSeek (stream-json)
  agyEngine.mjs         Tiến trình Google Antigravity CLI (agy)
  codexEngine.mjs       Tiến trình ChatGPT Codex app-server (hỗ trợ hồ sơ gọn)
  keychain.mjs          Lưu khoá bằng kho khoá HĐH (DPAPI / security / secret-tool)
  settings.mjs          Lưu cài đặt, chế độ nhanh, chuẩn hoá dữ liệu
  api.mjs               REST + SSE API và phục vụ tệp tĩnh
mcp/server.mjs          Máy chủ MCP kết nối với Claude Code
public/                 Giao diện ESM không build (public/js/i18n.js cho Anh/Việt, public/js/views/*)
scripts/benchmark.mjs   Script đo hiệu năng 3 cỡ việc Nhỏ / Vừa / Lớn
tests/                  Bộ test tự động dùng CLI giả lập (không tốn token thật)
```

- **Thư mục dữ liệu:** `~/.workboard` (đổi qua `WORKBOARD_HOME`), không ghi vào thư mục mã nguồn dự án.
- **Cấu hình `.env`:** Chép `.env.example` → `.env` (`WORKBOARD_PORT`, `WORKBOARD_HOME`, `WORKBOARD_BROWSER`, `WORKBOARD_*_BIN`).
- **Kiểm thử:** `npm test` (285 bài test, thư mục tạm riêng, 0 token) · `npm run benchmark`.
- **Hướng dẫn chi tiết:** [docs/huong-dan.md](docs/huong-dan.md).

## Giấy phép

[MIT](LICENSE) · Ghi nhận bên thứ ba: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Dự án độc lập, không liên kết với Anthropic, Google, OpenAI hay DeepSeek.
