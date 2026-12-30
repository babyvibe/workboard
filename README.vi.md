<h1 align="center">Workboard</h1>

<p align="center">
  Bảng điều khiển trên máy bạn cho cả một đội agent viết mã:<br />
  <b>Claude Code</b>, <b>Google Gemini</b>, <b>ChatGPT Codex</b> và <b>DeepSeek</b> cùng làm một dự án.
</p>

<p align="center">
  <a href="README.md">English</a> · <b>Tiếng Việt</b>
</p>

<p align="center">
  <a href="#cài-và-chạy">Cài đặt</a> ·
  <a href="#kết-nối-nhà-cung-cấp">Kết nối</a> ·
  <a href="#giao-việc-đầu-tiên">Giao việc đầu tiên</a> ·
  <a href="docs/huong-dan.md">Hướng dẫn chi tiết</a> ·
  <a href="#hỏi-đáp">Hỏi đáp</a>
</p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/tong-quan-sang.png" />
  <img src="docs/images/tong-quan-toi.png" alt="Trang Tổng quan: các dự án bên trái, bốn nhà cung cấp bên phải, dải nối dày mỏng theo số việc" />
</picture>

Bạn viết điều muốn làm. Một model làm **trưởng nhóm** đọc dự án, chia thành các việc, giao từng việc cho model hợp với
độ khó, soát lại kết quả rồi đưa thay đổi vào thư mục dự án. Bạn theo dõi và can thiệp trên một workflow, và dùng các gói
thuê bao đang có thay vì khoá API.

- **Giao diện Tiếng Anh & Tiếng Việt.** Mặc định là Tiếng Anh; chuyển qua lại ngay trên thanh trên cùng hoặc ở **Cài đặt > Ứng dụng**.
- **Một bảng, bốn nhà cung cấp.** Bên nào gần hết hạn mức thì việc mới tự sang bên kế tiếp. Hỗ trợ nhiều tài khoản cho Claude, Google và ChatGPT.
- **Nhiều agent chạy song song mà không đè lên nhau.** Mỗi việc một nhánh git riêng, tệp nào do việc nào giữ đều khai báo trước, và tự ưu tiên việc đang chặn nhiều việc khác.
- **Workflow ở cả ba cấp.** Dự án, luồng việc, nhiệm vụ: các ô nối nhau từ trên xuống, vài trăm việc vẫn xem được. Có cả dạng danh sách.
- **Can thiệp lúc nào cũng được.** Nhắn agent đang chạy, duyệt lệnh, đổi model, thêm việc, nối lại phụ thuộc, giao agent gộp xung đột, làm lại một phần hay từ đầu.
- **Không bao giờ tự đẩy mã.** Thay đổi vào dự án ở dạng chưa commit. Agent bị chặn `git push` và mở pull request.
- **Chạy trên máy bạn.** Node thuần, không gói phụ thuộc, không cần build, không có máy chủ ở giữa. Có CI chạy kiểm thử trên Windows, macOS và Linux.

## Ảnh

| Workflow của một nhiệm vụ | Cả dự án trong một hình |
|---|---|
| ![Workflow của một nhiệm vụ: yêu cầu, kế hoạch, các việc nối nhau, lần soát](docs/images/workflow-nhiem-vu.png) | ![Workflow của dự án: các luồng việc, trong đó là nhiệm vụ và việc](docs/images/workflow-du-an.png) |
| **Xem agent đang làm gì, từng bước** | **Xem thay đổi và nhận xét từng dòng** |
| ![Diễn biến của một việc](docs/images/dien-bien.png) | ![Thay đổi của nhiệm vụ](docs/images/thay-doi.png) |
| **Làm lại, chọn từ đâu** | **Ai làm việc gì** |
| ![Hộp thoại Làm lại với ba mức](docs/images/lam-lai.png) | ![Cách giao việc, thứ tự nhà cung cấp và ngưỡng nhường việc](docs/images/dieu-phoi.png) |

Dự án, tài khoản và con số trong ảnh là dữ liệu mẫu của `npm run demo`.

## Xem thử trước, không cần tài khoản

```bash
git clone https://github.com/babyvibe/workboard.git
cd workboard
npm run demo
```

Mở http://127.0.0.1:7792. Bảng mẫu có sẵn vài dự án và agent giả lập: không gọi AI thật, không tốn token, không đụng tới dữ liệu của bạn.

## Cần có gì

- [Node.js](https://nodejs.org) 22 trở lên. Trên Windows tránh các bản 24.0 đến 24.15: chúng có [lỗi](https://github.com/nodejs/node/issues/63620) làm chương trình thỉnh thoảng tắt đột ngột.
- [Git](https://git-scm.com) 2.26 trở lên.
- Ít nhất một trong bốn nhà cung cấp ở mục [Kết nối](#kết-nối-nhà-cung-cấp).

CI tự động kiểm thử trên Windows, macOS và Linux với Node 22. Nếu gặp lỗi trên hệ điều hành của bạn, vui lòng mở issue.

## Cài và chạy

```bash
git clone https://github.com/babyvibe/workboard.git
cd workboard
npm start
```

Bảng mở ở http://127.0.0.1:7790. Không có `npm install`, vì Workboard không dùng gói phụ thuộc nào.

Muốn máy chủ chạy nền, không phải giữ cửa sổ terminal:

```bash
node launch.mjs
```

Trên Windows, lệnh sau tạo biểu tượng trên màn hình và trong Start:

```bash
node scripts/shortcuts.mjs
```

Tắt ở Cài đặt > Ứng dụng, hoặc `node launch.mjs --stop`. Cập nhật bằng `git pull` rồi mở lại.

## Kết nối nhà cung cấp

Có **một** bên là chạy được. Càng nhiều bên thì càng ít phải chờ hạn mức. Bảng báo bên nào còn thiếu gì ở Cài đặt > Kết nối.

| | Cần | Cài và đăng nhập |
|---|---|---|
| **Claude** | Gói Claude có Claude Code | `npm install -g @anthropic-ai/claude-code`, rồi `claude auth login` ([tài liệu](https://code.claude.com/docs/en/setup)) |
| **Google** | Gói Google AI Pro hoặc Ultra | Windows: `winget install Google.AntigravityCLI`<br>macOS, Linux: `curl -fsSL https://antigravity.google/cli/install.sh \| bash`<br>Rồi bấm **Đăng nhập** ngay trên bảng |
| **ChatGPT** | Gói ChatGPT có Codex | `npm install -g @openai/codex`, rồi `codex login` |
| **DeepSeek** | Khoá API, trả tiền theo token | Cần Claude Code như trên. Tạo khoá ở [platform.deepseek.com](https://platform.deepseek.com/api_keys) rồi dán vào Cài đặt > Kết nối |

- Đã đăng nhập sẵn các chương trình này trên máy thì Workboard dùng luôn, không phải đăng nhập lại.
- Cài thêm khi bảng đang mở thì bấm **Đọc lại** ở bên đó, không phải bật lại bảng.
- Claude, Google và ChatGPT đều hỗ trợ thêm nhiều tài khoản.

## Giao việc đầu tiên

1. Bấm **Thêm dự án**, chọn thư mục mã nguồn.
2. Viết việc cần làm vào ô giao việc, càng cụ thể càng tốt. Ví dụ: *"Thêm trang đổi mật khẩu, có kiểm tra độ mạnh và test."*
3. Bấm **Giao việc**. Trưởng nhóm đọc dự án, chia việc, rồi đội bắt đầu. Thay đổi nhỏ thì chọn **Một việc** cho nhanh và rẻ.
4. Bấm vào một ô trên workflow để xem agent đang làm gì. Có gì cần bạn thì chuông trên thanh trên cùng báo.
5. Xong thì thay đổi nằm trong thư mục dự án, **chưa commit**. Bạn xem rồi tự commit, hoặc bấm **Commit** trên nhiệm vụ.

Chưa ưng thì viết điều cần sửa vào ô ở cuối trang nhiệm vụ: đúng agent đã viết phần đó sửa tiếp. Sai hướng hẳn thì bấm **Làm lại**.

## Những tính năng nổi bật

- **Chế độ nhanh một chạm.** Chọn **Tiết kiệm**, **Cân bằng** hoặc **Kỹ** ngay trong Cài đặt hoặc khung giao việc.
- **Cách giao việc & số agent.** *Tự động* nhường dần khi gần hết hạn mức, *Tiết kiệm Claude*, hoặc *Chỉ một bên*. Chạy song song 1–50 agent (mặc định 2).
- **Kiểm tra thông minh hơn.** So sánh lỗi kiểm tra với commit gốc để tách lỗi có sẵn khỏi lỗi mới do AI gây ra; hỗ trợ kiểm tra nhanh sau từng việc; tự dừng khi lỗi lặp lại giống nhau; giữ lại nguyên nhân lỗi đầu tiên trong log.
- **Soát theo rủi ro đường dẫn.** Việc thường soát nhẹ, tệp nhạy cảm (thanh toán, xác thực, bảo mật…) được trưởng nhóm soát kỹ từng việc.
- **Phát hiện agent treo & gộp xung đột.** Tự cảnh báo khi agent im lặng quá thời gian đặt trước; có nút **Giao agent gộp xung đột** khi bước gộp cuối gặp xung đột.
- **Kiểm soát token & hiệu suất.** Trần token cho cả nhiệm vụ, hồ sơ Codex gọn (lược bớt MCP/plugin không cần), bảng thống kê theo việc được duyệt (tỷ lệ đạt lần đầu, token/việc, chi phí/việc) ngay trên Tổng quan.
- **Ghi nhớ cấp dự án & hợp đồng API.** Lưu quy ước dùng chung cho mọi luồng việc kèm dấu commit Git để biết khi ghi nhớ đã cũ; chốt sẵn hợp đồng API/giao diện trong kế hoạch để frontend và backend không lệch nhau.

Mọi phần được mô tả đầy đủ trong [hướng dẫn chi tiết](docs/huong-dan.md).

## Hiệu năng: App Desktop trực tiếp vs Workboard

Mỗi bước agent thực hiện đều phải gửi lại system prompt, mô tả công cụ và lịch sử hội thoại. Khi việc càng lớn, Workboard tiết kiệm rõ rệt cả **token** lẫn **thời gian** nhờ ba cơ chế:
- **Hồ sơ gọn cho agent:** chỉ giữ 6 công cụ lõi (không nạp MCP, skill, plugin trừ khi việc cần), giảm phần cố định mỗi bước từ **~25K → ~9K token** với Claude (và **~16K → ~5K** với DeepSeek; trưởng nhóm chỉ đọc còn **~6K / ~4K**).
- **Ngữ cảnh ngắn độc lập + dùng chung cache:** thay vì một phiên dài khiến lượng token gửi lại tăng theo bình phương ($O(N^2)$), mỗi agent chạy trên ngữ cảnh nhỏ của riêng việc đó và dùng chung prefix cache `WORKER_SYSTEM`.
- **Chạy song song trên git worktree:** các việc độc lập chạy cùng lúc trên nhánh riêng và tự gộp lại.

### Bảng ước tính hiệu năng theo cỡ việc

Đo bằng `npm run benchmark` (chạy thật dispatcher, tạo git worktree, lập lịch song song và gộp git của Workboard, kết hợp cấu hình token đã đo trên Claude Code: 25K hồ sơ đầy đủ vs 9K agent gọn / 6K trưởng nhóm, ước tính ~4 giây/lượt):

| Cỡ việc | Cách chạy | Tổng token | Token tính đủ giá | Thời gian ước tính | Trễ điều phối thực tế | So với App Desktop (Token / Thời gian) |
|---|---|---:|---:|---:|---:|---|
| **Nhỏ** (1 việc, 4 lượt) | App Desktop (1 phiên, đầy đủ) | 128K | 39K | 16s | 0s | chuẩn so sánh |
| | Workboard — Một việc (1 agent, gọn) | 64K | 23K | 20s | 3.8s | **-50% token** / +24% thời gian |
| | Workboard — Đội (trưởng nhóm + 1 agent) | 87K | 37K | 28s | 4.4s | -32% token / +77% thời gian |
| **Vừa** (3 việc song song, 15 lượt) | App Desktop (1 phiên, đầy đủ) | 726K | 82K | 60s | 0s | chuẩn so sánh |
| | Workboard — Một việc (1 agent, gọn) | 486K | 66K | 64s | 4.0s | -33% token / +7% thời gian |
| | Workboard — Đội (3 agent song song) | **310K** | 85K | **43s** | 7.4s | **-57% token / -28% thời gian** |
| **Lớn** (6 việc song song, 36 lượt) | App Desktop (1 phiên, đầy đủ) | 2,876K | 164K | 144s | 0s | chuẩn so sánh |
| | Workboard — Một việc (1 agent, gọn) | 2,300K | 148K | 149s | 5.0s | -20% token / +3% thời gian |
| | Workboard — Đội (4 agent song song) | **736K** | 163K | **72s** | 7.8s | **-74% token / -50% thời gian** |

> Trên một lượt chạy thật với Claude Code (thêm hai hàm, viết test và cập nhật tài liệu), một phiên Claude bình thường tốn **445K tổng token (60K tính đủ giá) trong 35 giây**, trong khi Workboard **Một việc** tốn **120K tổng (7K tính đủ giá) trong 29 giây**, và Workboard **Đội (3 việc)** tốn **234K tổng (19K tính đủ giá) trong 65 giây**.

### Ưu nhược điểm: khi nào nên dùng cách nào

| Cách làm việc | Ưu điểm | Nhược điểm | Phù hợp nhất |
|---|---|---|---|
| **App Desktop (trực tiếp)** | Không mất thời gian tạo nhánh/worktree; trao đổi qua lại tức thì; có sẵn trình duyệt, MCP và skill trong cùng khung chat. | Gửi lại ~25K token công cụ + toàn bộ lịch sử phình to ở mỗi lượt; chỉ chạy tuần tự; bị giới hạn trong 1 nhà cung cấp/hạn mức. | Sửa nhanh 1 tệp, hỏi đáp thăm dò, gỡ lỗi giao diện cần tương tác trực tiếp. |
| **Workboard — Một việc** | Giảm **~20–50% tổng token** nhờ hồ sơ gọn; chạy trên nhánh git riêng dễ hoàn lại. | Thêm ~3–5 giây tạo/gộp worktree; vẫn chạy tuần tự. | Việc nhỏ, yêu cầu rõ ràng, muốn tiết kiệm token và tách biệt an toàn trên git. |
| **Workboard — Đội (nhiều agent)** | Giảm **~55–75% tổng token** và **~30–50% thời gian** cho việc vừa và lớn; có trưởng nhóm soát, chặn phạm vi tệp và tự chuyển qua lại giữa Claude, Google, ChatGPT, DeepSeek khi gần hết hạn mức. | Bước lập kế hoạch + soát cuối tốn thêm ~12–20 giây cố định nên chậm hơn chat trực tiếp nếu việc quá nhỏ. | Tính năng nhiều tệp, refactor lớn, làm song song frontend/backend/test, hoặc nhiều việc độc lập. |

## Dùng ngay trong Claude Code

Ở Cài đặt > Ứng dụng bấm **Cài vào Claude Code**, rồi mở lại phiên Claude. Từ đó chỉ cần nói:

> Giao việc này cho đội: thêm xuất Excel cho trang báo cáo, xong thì mở app kiểm tra giúp tôi.

Claude chuyển yêu cầu cho đội, đợi, tự chạy thử kết quả bằng trình duyệt và skill của nó, rồi gửi lại cho đội những chỗ còn sai.

Muốn gõ `/workboard` để mở bảng và giao việc thì chép thư mục [`skill/workboard`](skill/workboard) vào `~/.claude/skills/` và sửa đường
dẫn ở đầu tệp `SKILL.md`.

## An toàn và riêng tư

- Máy chủ chỉ nghe trên `127.0.0.1` và từ chối yêu cầu đến từ trang web khác.
- Workboard không có máy chủ riêng và không gửi thống kê đi đâu. Mã nguồn của bạn đi tới nhà cung cấp mà bạn cho nhận việc, qua chương trình chính thức của họ.
- **Lưu khoá bằng kho khoá hệ điều hành.** Khoá DeepSeek được bảo vệ bằng kho khoá của HĐH (Windows DPAPI, macOS Keychain, Linux `secret-tool`) thay vì lưu chữ thường.
- **Cô lập biến môi trường và `.env`.** Tự lọc bỏ các biến nhạy cảm (đám mây, VCS, cơ sở dữ liệu, khoá API) trước khi chạy agent; mỗi dự án chọn được cách chia sẻ `.env` (chép `.env`, dùng `.env.example`, hoặc không chép).
- **Chặn sửa ngoài phạm vi và chặn lệnh đẩy git.** Luồng việc có thể chặn gộp nếu agent sửa tệp ngoài thư mục được phép (chỉ gộp khi bạn duyệt thủ công). `git push`, mở hay gộp pull request, tạo repo hay release bị chặn ở mọi agent.
- Dùng gói thuê bao nào thì theo điều khoản của hãng đó. Đừng dùng tài khoản của người khác.

## Đổi cổng, thư mục dữ liệu

Chép `.env.example` thành `.env` rồi bỏ dấu `#` ở dòng cần đổi:

| Biến | Mặc định |
|---|---|
| `WORKBOARD_PORT` | `7790` |
| `WORKBOARD_HOME` | `~/.workboard` |
| `WORKBOARD_BROWSER` | Chrome hoặc Edge ở cửa sổ riêng (Windows), trình duyệt mặc định ở máy khác |
| `WORKBOARD_CLAUDE_BIN`, `WORKBOARD_AGY_BIN`, `WORKBOARD_CODEX_BIN` | Tự tìm |

## Hỏi đáp

**Có cần khoá API của Claude, Google hay OpenAI không?**
Không. Ba bên đó chạy trên gói thuê bao bạn đã đăng nhập. Chỉ DeepSeek cần khoá.

**Hết hạn mức giữa chừng thì sao?**
Việc sang bên kế tiếp theo thứ tự. Ở chế độ chỉ một bên thì việc chờ, tới giờ mở lại tự chạy tiếp, không mất phần đã làm.

**Đội làm hỏng thì lấy lại thế nào?**
Thay đổi chưa commit thì bấm **Gỡ khỏi thư mục dự án** trên nhiệm vụ. Đã commit thì dùng git như thường.

**Dùng được với thư mục không có git không?**
Được. Workboard giữ một kho git riêng cho thư mục đó, nằm ngoài dự án của bạn.

**Model mới không chạy được?**
Thường là do Claude Code cũ. Cập nhật Claude Code, rồi bấm kiểm tra cạnh model ở Cài đặt > Đội và model.

**Cổng 7790 đang bận?**
Một chương trình khác đang dùng cổng đó: đổi `WORKBOARD_PORT` trong `.env`. Còn nếu Workboard đã chạy sẵn thì `npm start` chỉ mở lại bảng, không bật thêm.

**Tốn token hơn dùng một agent không?**
Mỗi agent mới phải tự định hướng nên chia việc có tốn thêm. Thay đổi nhỏ thì chọn **Một việc**. Đội có lợi khi mục tiêu lớn và có nhiều phần độc lập.

## Phát triển

```bash
npm test
```

Test chạy với Claude Code, Antigravity CLI và Codex giả lập: không tốn token, mỗi tệp test một thư mục dữ liệu tạm. Làm giao diện thì dùng `npm run demo -- --all`, có đủ mọi tình huống. Cấu trúc mã ở [hướng dẫn chi tiết](docs/huong-dan.md#mã-nguồn-và-kiểm-thử).

Những gì chưa làm được: [Giới hạn hiện tại](docs/huong-dan.md#giới-hạn-hiện-tại).

## Giấy phép

[MIT](LICENSE). Logo và bộ quy tắc thiết kế dùng trong dự án: xem [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Claude, Gemini, ChatGPT, DeepSeek và logo của họ là nhãn hiệu của các chủ sở hữu tương ứng. Dự án này độc lập, không thuộc và không được các hãng đó bảo trợ.
