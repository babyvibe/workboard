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
  <a href="#giá-trị-thực-tế-cho-developer">Giá trị thực tế</a> ·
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

> [!NOTE]
> Workboard là trình điều phối **local-first** chạy trên máy bạn thông qua các CLI chính thức đã cài sẵn — **Claude Code**, **Antigravity CLI (`agy`)**, **Codex CLI (`codex`)** — và **API của DeepSeek**. Máy chủ chỉ nghe trên `127.0.0.1`, không gửi telemetry, lưu khoá DeepSeek trong kho khoá của hệ điều hành, tách từng việc trên git worktree riêng, chặn `git push`/tạo PR ở mọi agent và đưa thay đổi về dạng chưa commit để bạn tự duyệt (xem [Tính năng & An toàn](#tính-năng--an-toàn)).

> [!WARNING]
> **Rủi ro tài khoản, hạn mức & thực thi cục bộ:** Workboard là công cụ độc lập, không chính thức — không liên kết, không được bảo trợ và không được Anthropic, Google, OpenAI hay DeepSeek chấp thuận; các hãng có thể thay đổi CLI hoặc điều khoản bất kỳ lúc nào. Việc chạy nhiều agent song song tự động hoặc chuyển đổi nhiều tài khoản gói thuê bao có thể làm cạn hạn mức nhanh, phát sinh chi phí API (DeepSeek), hoặc dẫn đến giới hạn tốc độ, yêu cầu xác minh, tạm khoá hay khoá tài khoản theo điều khoản của từng nhà cung cấp. Ngoài ra, agent có thể sửa tệp cục bộ và chạy lệnh shell (chưa nằm trong container/sandbox đầy đủ cấp HĐH) — hãy luôn xem diff trước khi commit, sao lưu git, không bật "Tự cho phép" với repo không tin cậy và đặt trần token. Workboard và những người đóng góp không chịu trách nhiệm cho việc tài khoản bị hạn chế, chi phí/hạn mức phát sinh, mã nguồn bị sửa ngoài ý muốn hay mất dữ liệu. Chỉ dùng tài khoản bạn sở hữu hoặc được phép sử dụng. **Bạn tự chịu rủi ro.**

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

> **Việc lớn (6 việc · Workboard Đội vs App Desktop):** **`−74%` token** · **`−50%` thời gian** (`nhanh gấp 2×`)

| Cỡ việc | Cách chạy | Tổng token | | Thời gian | |
|---|---|---|---:|---|---:|
| **Nhỏ**<br><sub>1 việc · 4 lượt</sub> | App Desktop | `██████████` | `128K` | `██████░░░░` **✓** | **`16 s`** |
| | **Workboard Một việc** | `█████░░░░░` **✓** | **`64K`** | `███████░░░` | `20 s` |
| | Workboard Đội | `███████░░░` | `87K` | `██████████` | `28 s` |
| **Vừa**<br><sub>3 việc · 15 lượt</sub> | App Desktop | `██████████` | `726K` | `█████████░` | `60 s` |
| | Workboard Một việc | `███████░░░` | `486K` | `██████████` | `64 s` |
| | **Workboard Đội** | `████░░░░░░` **✓** | **`310K`** | `███████░░░` **✓** | **`43 s`** |
| **Lớn**<br><sub>6 việc · 36 lượt</sub> | App Desktop | `██████████` | `2,876K` | `██████████` | `144 s` |
| | Workboard Một việc | `████████░░` | `2,300K` | `██████████` | `149 s` |
| | **Workboard Đội** | `███░░░░░░░` **✓** | **`736K`** | `█████░░░░░` **✓** | **`72 s`** |

<sub>**✓** Tốt nhất ở mỗi cỡ việc · Ngắn hơn là tốt hơn (thanh tỉ lệ theo từng cỡ việc) · Chạy lại bằng `npm run benchmark`</sub>

> **Vì sao?** Trong một phiên Desktop dài, lịch sử gửi lại tăng theo bình phương ($O(N^2)$) cộng thêm ~25K token công cụ mỗi lượt. Workboard Đội giữ ngữ cảnh mỗi agent ngắn (hồ sơ gọn ~9K), dùng chung cache `WORKER_SYSTEM` và chạy song song trên các git worktree riêng.

<details>
<summary>Bảng số liệu đo chi tiết &amp; lượt chạy thật trên Claude Code</summary>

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

## Giá trị thực tế cho Developer

Thay vì chỉ liệt kê tính năng, phần dưới giải thích từng nhóm **giải quyết vấn đề nào**, **thay đổi quy trình làm việc ra sao** và **mang lại lợi ích gì** khi bạn dùng nhiều AI agent cùng lúc.

### 1. Điều phối AI & Tự động hóa lập trình

| Tính năng | Giá trị thực tế đối với Developer |
|---|---|
| **Điều phối đa agent** | Giao một mục tiêu lớn thay vì liên tục nhắc từng AI. Hệ thống tự phân tích, chia việc và điều phối; bạn chuyển từ gõ lệnh thủ công sang giám sát và quyết định kỹ thuật. |
| **Đa nhà cung cấp** | Kết hợp Claude Code, Google Antigravity, ChatGPT Codex và DeepSeek trên cùng một bảng, giảm phụ thuộc vào năng lực hay trạng thái của một hãng duy nhất. |
| **Tự động chia nhỏ việc** | Biến yêu cầu phức tạp thành các việc nhỏ kèm hợp đồng API chốt sẵn, hạn chế AI bỏ sót yêu cầu, làm sai phạm vi hoặc nhồi quá nhiều ngữ cảnh vào một phiên. |
| **Định tuyến model thông minh** | Việc khó (kiến trúc, điều phối) giao model mạnh; việc nhẹ (test, sửa nhỏ, tài liệu) giao model tiết kiệm hơn. Hỗ trợ chế độ 1 chạm **Tiết kiệm / Cân bằng / Kỹ**. |
| **Chạy song song & giới hạn linh hoạt** | Các phần độc lập (như backend/frontend) chạy đồng thời, không phải chờ nối tiếp. Chỉnh số agent chạy cùng lúc từ **1 đến 50** (mặc định 2) để cân bằng tốc độ, tài nguyên máy và hạn mức. |
| **Chế độ Một việc** | Với sửa bug nhỏ, chỉnh giao diện hoặc thêm validation, giao thẳng 1 agent gọn thay vì bật cả quy trình lập kế hoạch — nhanh hơn và tránh tốn token thừa. |
| **Tự chuyển khi hết hạn mức** | Khi một bên chạm trần quota, việc phù hợp tự chuyển sang nhà cung cấp còn trống (vẫn tuân thủ hạn mức từng nền tảng), tránh dự án đứng giữa chừng. |

### 2. Quản lý mã nguồn & Hạn chế xung đột

Đây là nhóm giá trị cốt lõi khi chuyển từ **1 AI** sang **nhiều AI cùng sửa một repo**:

```mermaid
flowchart LR
  subgraph NoWT["Không có Git Worktree"]
    A1["Agent 1"] & A2["Agent 2"] & A3["Agent 3"] --> Direct["Ghi thẳng chung 1 thư mục<br/>⚠️ Nguy cơ ghi đè & xung đột"]
  end
  subgraph WithWT["Có Git Worktree (Workboard)"]
    B1["Agent 1<br/>worktree riêng"] & B2["Agent 2<br/>worktree riêng"] & B3["Agent 3<br/>worktree riêng"] --> Merge["Soát diff & gộp có kiểm soát<br/>✅ Thư mục dự án (chưa commit)"]
  end
```

| Tính năng | Giá trị thực tế đối với Developer |
|---|---|
| **Cô lập bằng Git Worktree** | Mỗi agent làm trên một nhánh và thư mục riêng (hỗ trợ cả shadow git cho thư mục chưa dùng git). Agent làm tính năng mới không ghi đè thay đổi của agent đang sửa lỗi. |
| **Cô lập phạm vi tệp** | Khai báo trước tệp sở hữu (`claims`) và chặn sửa ngoài phạm vi luồng để AI không tự ý chạm vào module không liên quan; có nút **Giao agent gộp xung đột** khi đụng độ merge. |
| **Chặn `git push` mặc định** | Thay đổi luôn vào dự án ở dạng **chưa commit**; chặn hoàn toàn `git push`, tạo PR và release ở mọi agent. Bạn giữ quyền quyết định cuối cùng trước khi đẩy code lên remote. |
| **Khôi phục & làm lại có chọn lọc** | Làm sai hướng thì quay lại/làm lại trong phạm vi được hỗ trợ thay vì dò sửa thủ công từng dòng; việc lỗi có thể chạy lại riêng mà không bắt cả đội làm lại từ đầu. |
| **Bảo mật cục bộ** | Chỉ nghe `127.0.0.1`; khoá DeepSeek lưu trong kho khoá HĐH (DPAPI / macOS Keychain / `secret-tool`); lọc biến môi trường nhạy cảm và chọn cách chia sẻ `.env` (`copy` / `example` / `none`). |

### 3. Kiểm soát chất lượng mã nguồn

| Tính năng | Giá trị thực tế đối với Developer |
|---|---|
| **Soát code & kiểm tra theo baseline** | Thêm lớp soát sau khi agent làm xong (đặc biệt siết chặt với đường dẫn nhạy cảm); so sánh kiểm tra với baseline để tách rõ **lỗi có sẵn** và **lỗi mới phát sinh**, giữ nguyên nhân lỗi đầu tiên trong log và dừng sớm khi lặp lỗi. |
| **Vòng lặp soát & sửa tự động** | Khi phát hiện lỗi hoặc thiếu sót, hệ thống tự gửi phản hồi lại cho agent sửa — bạn không phải copy kết quả review qua lại giữa nhiều cửa sổ. |
| **Con người quyết định cuối** | Giữ kiểm soát kiến trúc, nghiệp vụ và chất lượng sản phẩm trên các thay đổi quan trọng thay vì phó mặc hoàn toàn cho AI. |
| **Duyệt lệnh trước khi chạy** | Kiểm soát các lệnh agent muốn thực thi (chạy script, cài gói, thao tác ảnh hưởng môi trường máy) trước khi cho phép. |
| **Điều chỉnh hướng trực tiếp** | Thấy agent hiểu sai hoặc đi lệch hướng, bạn nhắn bẻ lái ngay giữa lượt chạy để tránh tốn thêm thời gian và token cho phương án sai. |

### 4. Tối ưu chi phí, token & hạn mức AI

| Tính năng | Giá trị thực tế đối với Developer |
|---|---|
| **Tận dụng gói thuê bao sẵn có** | Kết nối qua CLI chính thức và phương thức được nhà cung cấp cho phép, giảm nhu cầu mua thêm API rời (tuân theo điều khoản từng hãng). |
| **Theo dõi hạn mức & chi phí** | Xem mức tiêu thụ 5 giờ/tuần, đặt **trần token cả nhiệm vụ** và theo dõi sổ thống kê **token/chi phí trên mỗi việc được duyệt** để phân bổ ngân sách hợp lý. |
| **Chế độ Tiết kiệm Claude** | Dành Claude cho việc khó và vai trò trưởng nhóm; chuyển các việc vừa và nhẹ sang model/nhà cung cấp khác để tối ưu ngân sách. |
| **Phân tán tải & hồ sơ gọn** | Chia việc qua nhiều hãng thay vì dồn hết vào một model; hồ sơ worker gọn (~9K token/bước trên Claude, hỗ trợ hồ sơ Codex gọn) và dùng chung prompt cache giúp giảm mạnh token. |
| **Thử lại đúng việc hỏng** | Chỉ tiêu thêm token cho việc cần chạy lại (`Làm lại phần chưa xong`), rất giá trị với workflow nhiều bước. |
| **Chế độ Demo** | Chạy `npm run demo` để làm quen giao diện và quy trình điều phối trước khi kết nối tài khoản thật — không tốn token, không rủi ro. |

### 5. Quản lý tiến độ & Trải nghiệm Developer

| Tính năng | Giá trị thực tế đối với Developer |
|---|---|
| **Không gian làm việc tập trung** | Gom mọi phiên AI vào một bảng duy nhất thay vì mở hàng chục terminal, giảm hẳn việc chuyển đổi ngữ cảnh. |
| **Workflow trực quan** | Nhìn ngay toàn cảnh nhiệm vụ đang ở giai đoạn nào, việc nào đang chạy, việc nào bị chặn phụ thuộc hoặc cần bạn xử lý. |
| **Theo dõi trạng thái & cảnh báo treo** | Nắm rõ agent đang làm, xong hay lỗi kèm **cảnh báo agent im lặng/treo** mà không phải mở từng cửa sổ kiểm tra. |
| **Quản lý nhiệm vụ & ghi nhớ dự án** | Gom mọi việc thuộc cùng mục tiêu vào một luồng thống nhất, kèm ghi nhớ cấp dự án có dấu Git SHA để nhận biết thông tin cũ. |
| **Can thiệp ở mức từng việc** | Dừng, chạy lại, sửa yêu cầu hoặc trao đổi riêng với một việc gặp vấn đề thay vì phải can thiệp vào cả đội. |
| **Tích hợp Claude Code (MCP & Skill)** | Cài từ **Cài đặt > Ứng dụng** để giao việc trực tiếp từ chat Claude (`delegate` / `wait`), hoặc chép [`skill/workboard`](skill/workboard) vào `~/.claude/skills/` để dùng lệnh `/workboard`. |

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
