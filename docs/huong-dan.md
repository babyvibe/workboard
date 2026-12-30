# Hướng dẫn chi tiết

Tài liệu này mô tả từng phần của Workboard. Muốn cài và chạy thử trước thì xem [README](../README.vi.md).

- [Bốn cấp: dự án, luồng việc, nhiệm vụ, việc](#bốn-cấp-dự-án-luồng-việc-nhiệm-vụ-việc)
- [Trang Tổng quan](#trang-tổng-quan)
- [Giao việc](#giao-việc)
- [Workflow](#workflow)
- [Theo dõi và can thiệp](#theo-dõi-và-can-thiệp)
- [Nhắn cho đội khi đang chạy](#nhắn-cho-đội-khi-đang-chạy)
- [Trưởng nhóm soát lại](#trưởng-nhóm-soát-lại)
- [Khi đội làm xong: kết quả về đâu](#khi-đội-làm-xong-kết-quả-về-đâu)
- [Sửa tiếp, hoặc làm lại](#sửa-tiếp-hoặc-làm-lại)
- [Luồng việc: khi dự án lớn dần](#luồng-việc-khi-dự-án-lớn-dần)
- [Ai làm việc gì](#ai-làm-việc-gì)
- [Bốn nhà cung cấp](#bốn-nhà-cung-cấp)
- [Dùng ngay trong Claude Code](#dùng-ngay-trong-claude-code)
- [Dùng hằng ngày trên dự án thật](#dùng-hằng-ngày-trên-dự-án-thật)
- [Không đè code của nhau](#không-đè-code-của-nhau)
- [Token và chi phí](#token-và-chi-phí)
- [Dữ liệu, cổng, hai bản trên một máy](#dữ-liệu-cổng-hai-bản-trên-một-máy)
- [Mã nguồn và kiểm thử](#mã-nguồn-và-kiểm-thử)
- [Giới hạn hiện tại](#giới-hạn-hiện-tại)

## Bốn cấp: dự án, luồng việc, nhiệm vụ, việc

| Cấp | Là gì |
|---|---|
| **Dự án** | Một thư mục mã nguồn trên máy. Có git hay không đều được. |
| **Luồng việc** | Một mạch công việc trong dự án, ví dụ "Giỏ hàng" hay "Trang cài đặt". Luồng giữ ghi nhớ, nên yêu cầu sau không phải tìm hiểu lại từ đầu. |
| **Nhiệm vụ** | Một yêu cầu bạn giao. Có kế hoạch, kết quả và lần soát riêng. |
| **Việc** | Một phần của nhiệm vụ, do một agent làm từ đầu tới cuối. |

Người chia việc và soát kết quả gọi là **trưởng nhóm**. Trưởng nhóm cũng là một model, bạn chọn được.

## Trang Tổng quan

Trang đầu tiên khi mở bảng, cho thấy cả hệ thống đang làm gì:

- **Hình dòng chảy**: bên trái là các dự án, bên phải là các nhà cung cấp, ở giữa là trưởng nhóm. Dải nối
  càng dày thì càng nhiều việc trong 7 ngày qua. Chấm chạy dọc dải là việc đang làm; chấm vàng đứng yên là
  agent đang chờ bạn cho phép; việc vừa xong là một chấm xanh bay về dự án.
- **Việc cần bạn**: lệnh cần duyệt, agent hỏi, việc lỗi, kết quả chờ xem. Bấm ngay trên dòng đó để xử lý.
- **Ô giao việc**: chọn dự án rồi viết yêu cầu, không cần vào trang dự án.
- **Con số hôm nay**: việc xong, số agent chạy song song, dòng mã đã đổi, token.
- **Biểu đồ**: việc nào chạy lúc nào, token mỗi ngày của từng bên, tỉ lệ đạt ngay lần soát đầu. Hai biểu
  đồ đầu đổi được sang dạng bảng.

Biểu đồ tính từ 800 lượt chạy gần nhất mà Workboard giữ.

Không thích chuyển động thì tắt bằng nút trên trang, hoặc ở Cài đặt > Ứng dụng. Máy đang đặt giảm
chuyển động thì các hình tự đứng yên.

## Giao việc

Ô giao việc có ở trang Tổng quan, trang dự án và trang luồng việc. Viết càng cụ thể càng tốt: muốn gì,
ở đâu, thế nào là xong. `Ctrl + Enter` để gửi.

- **Nhiều việc** (mặc định): trưởng nhóm đọc dự án, chia thành các việc, ghi rõ mỗi việc sửa tệp nào và
  chờ việc nào, rồi đội chạy. Mục tiêu nhỏ thì trưởng nhóm chỉ tạo một việc.
- **Một việc**: giao thẳng cho một agent, không lập kế hoạch. Rẻ và nhanh nhất với thay đổi nhỏ, rõ ràng.
- **Kẹp giấy**: đính kèm ảnh, log, tài liệu, tối đa 20 MB mỗi tệp. Dán ảnh bằng `Ctrl + V` hoặc kéo thả
  cũng được.
- **Mẫu**: yêu cầu hay lặp lại thì lưu thành mẫu, kèm các tuỳ chọn đang đặt.

Bấm **Tuỳ chọn** để đặt riêng cho lần giao này:

| Tuỳ chọn | Nghĩa |
|---|---|
| Trưởng nhóm | Model và mức suy nghĩ dùng để lập kế hoạch và soát |
| Độ khó, Loại việc, Người làm | Khi giao "Một việc" |
| Soát lại | Xem mục [Trưởng nhóm soát lại](#trưởng-nhóm-soát-lại) |
| Công cụ | Gọn: sáu công cụ lõi. Đầy đủ: thêm máy chủ MCP, skill và plugin của bạn |
| Chạy ngay khi có kế hoạch | Bỏ chọn thì kế hoạch chờ bạn xem rồi mới chạy |
| Tôi duyệt từng việc | Mỗi việc sửa mã dừng lại chờ bạn duyệt |

## Workflow

Trang dự án, trang luồng việc và trang nhiệm vụ đều mở ra ở dạng workflow: các ô nối với nhau, đi từ
trên xuống. Bên cạnh có dạng danh sách, chọn ở hàng tab.

- **Trang dự án**: dự án, bên dưới là các luồng việc, trong mỗi luồng là các nhiệm vụ, trong nhiệm vụ là
  các việc. Luồng còn việc dở đứng trước, luồng chưa có gì đứng sau cùng.
- **Trang luồng việc**: các nhiệm vụ của luồng, nối theo thứ tự đã giao, cùng ghi nhớ của luồng.
- **Trang nhiệm vụ**: yêu cầu, kế hoạch, từng việc với mũi tên phụ thuộc, lần soát, kết quả. Mỗi lần bạn
  nhắn thêm cho trưởng nhóm cũng thành một ô trong hình.

Nhiệm vụ đã xong được gập lại để phần đang làm dễ đọc. Bấm **Tất cả** để hiện hết. Hình lớn hơn màn
hình thì chữ và ô tự đổi theo mức thu phóng, và có bản đồ nhỏ ở góc.

| Thao tác | Kết quả |
|---|---|
| Kéo nền, hoặc phím mũi tên | Di chuyển |
| Lăn chuột, hoặc phím `+` `−` | Phóng to, thu nhỏ |
| Phím `0` / `f` | Về cỡ 100% / xem vừa cả hình |
| Bấm một việc | Mở diễn biến, yêu cầu, thay đổi, báo cáo của việc đó |
| Kéo từ chân một việc sang việc chưa chạy | Việc kia sẽ chờ việc này |
| Bấm vào nút ở chân một việc | Thêm việc nối sau |
| Bấm ✕ trên mũi tên | Bỏ phụ thuộc đó |
| Ba chấm trên ô | Nhắn, dừng, chạy lại, bỏ qua, sửa yêu cầu, làm lại... |
| Các nhãn đếm ở góc trên | Nhảy lần lượt tới từng việc đang chạy, cần bạn, lỗi... |
| **Bám theo** | Giữ việc đang chạy trong tầm nhìn |
| Nút toàn màn hình, `Esc` | Mở rộng và thu lại |

Trên điện thoại hoặc cửa sổ hẹp, workflow thành dạng cây chạy dọc trang, có đủ thông tin và các nút.

## Theo dõi và can thiệp

Bấm vào một việc để mở bảng bên phải:

- **Diễn biến**: agent đang đọc gì, sửa gì, chạy lệnh gì, theo từng bước.
- **Yêu cầu**: trưởng nhóm đã giao gì, việc được sửa tệp nào, chờ việc nào.
- **Thay đổi**: các dòng mã đã đổi.
- **Báo cáo**: agent tự kết luận gì.

Ở đó bạn nhắn cho agent, dừng, chạy lại từ đầu, bỏ qua, đổi model, sửa yêu cầu. Mỗi việc ghi rõ vì sao
nó được giao cho model đó.

**Cần bạn xử lý** (chuông trên thanh trên cùng) gom mọi thứ đang chờ bạn:

- Lệnh cần duyệt: **Cho phép**, **Luôn cho phép** lệnh dạng này trong dự án, hoặc **Từ chối**. Các nút này cũng
  có ngay trên ô đang xin trong workflow. Chỗ nào không đủ rộng để đọc hết lệnh thì nút là **Xem lệnh**: mở ra
  đọc rồi mới duyệt. Trưởng nhóm cũng có thể xin chạy một lệnh ở lượt soát cuối.
- Agent hỏi lại hoặc bị vướng: trả lời ngay tại đó, nó làm tiếp trong cùng phiên.
- Việc lỗi, kết quả chờ xem, việc đang chờ hạn mức.

Trang nhiệm vụ còn có **Bảng việc** (các việc theo trạng thái), **Nhật ký** (mọi chuyện theo thứ tự thời
gian) và **Báo cáo**.

## Nhắn cho đội khi đang chạy

Giữa chừng bạn nhớ ra một điều, hoặc yêu cầu thay đổi. Không cần dừng rồi giao lại, viết vào ô ở cuối
trang nhiệm vụ:

- **Trưởng nhóm điều phối lại cả đội** (mặc định): trưởng nhóm đọc tin nhắn cùng tình trạng từng việc, rồi
  trong một lượt ngắn nhắn lại các agent bị ảnh hưởng, sửa yêu cầu của việc chưa chạy, giao lại việc đã
  xong, thêm hoặc bớt việc, và ghi vào ghi nhớ của luồng. Việc không liên quan thì không bị làm phiền.
- **Nhắn thẳng một việc**: việc đang chạy nhận ngay giữa chừng, việc chưa chạy được thêm điều đó vào yêu cầu.
- **Thành một việc mới**.
- **Chỉ ghi nhớ, không gọi ai**: việc bắt đầu sau và yêu cầu sau được biết. Không tốn lượt nào.

Nhiệm vụ chỉ có một việc thì tin nhắn đi thẳng tới việc đó.

## Trưởng nhóm soát lại

Trưởng nhóm đối chiếu kết quả với điều đã giao. Chưa đúng thì trả về cho chính agent đã làm, trong phiên cũ
của nó, kèm điều phải sửa, rồi soát lại, tới khi đạt hoặc hết số lần. Hết số lần mà vẫn chưa đạt thì
dừng lại chờ bạn quyết định.

| Mức soát | Trưởng nhóm làm gì | Tốn thêm |
|---|---|---|
| Không soát | Việc xong là nhận | Không |
| Soát khi xong hết (mặc định) | Đọc toàn bộ thay đổi so với mục tiêu. Chỗ thiếu trả về đúng việc đã làm phần đó, hoặc thành việc mới | Một lượt cho cả nhiệm vụ |
| Soát từng việc | Mỗi việc sửa mã được đối chiếu với yêu cầu trước khi gộp, nên việc sau không xây trên nền sai | Một lượt ngắn mỗi việc |
| Soát từng việc và cả kết quả | Chặt nhất | Nhiều nhất |

Chọn mặc định ở Cài đặt > An toàn. Từng luồng và từng lần giao việc chọn riêng được. Nhiệm vụ đã xong mà
chưa soát thì bấm **Nhờ trưởng nhóm soát**. Không muốn chờ lượt soát thì mở việc đó, bấm **Nhận luôn và gộp**.

## Khi đội làm xong: kết quả về đâu

Mặc định dành cho người tự xem thay đổi bằng trình soạn thảo rồi tự commit: **không có bước "chờ gộp"**.

- Trong lúc làm, đội ở thư mục riêng, mỗi việc sửa mã một bản sao riêng của dự án. Nhiều agent chạy song
  song không đè lên nhau, và không đụng tới tệp bạn đang mở.
- Đội bắt đầu từ **đúng trạng thái hiện tại của thư mục dự án**, gồm cả những gì bạn chưa commit và tệp git
  chưa theo dõi.
- Xong (lệnh kiểm tra qua, trưởng nhóm duyệt), thay đổi được **ghi vào thư mục dự án ở dạng chưa commit**, như
  khi một trình soạn thảo sửa tệp. Không commit, không đẩy, không để lại nhánh hay thư mục nào.
- **Commit lên \<nhánh\>** commit đúng các tệp đội đã đổi, bằng tên git của bạn. Muốn tự động thì bật
  "Tự commit" ở Cài đặt > An toàn. Workboard không tự đẩy nhánh của bạn lên đâu.
- **Gỡ khỏi thư mục dự án** lấy lại mọi thay đổi chưa commit của nhiệm vụ đó, khi bạn chưa sửa tiếp các tệp ấy.

Vì sao không đè mất code của bạn:

1. Thư mục dự án chỉ được **đọc** qua một bản sao riêng của index. Không có gì của bạn bị stage, stash hay reset.
2. Ngay trước khi giao, Workboard đọc lại thư mục. Những gì bạn sửa trong lúc đội làm được ghép với kết quả
   của đội **trong thư mục của đội**, không phải trong thư mục của bạn. Hai bên sửa trùng dòng thì dừng,
   không ghi gì, và nhiệm vụ chờ bạn xem.
3. Lần ghi là một bản vá mà git áp **trọn vẹn hoặc không gì cả**, và chỉ lên những tệp còn đúng như lúc đội
   ghép. Một tệp lệch là không tệp nào bị ghi.
4. Kết quả được giữ dưới `refs/workboard/<nhiệm vụ>` (không phải nhánh) cho tới khi bạn xoá nhiệm vụ khỏi
   bảng, nên luôn lấy lại được.

Kết quả bị giữ lại, không tự giao, khi lệnh kiểm tra của dự án lỗi hoặc trưởng nhóm chưa duyệt. Khi đó nhiệm vụ
có nút **Đưa vào thư mục dự án** để bạn tự quyết.

**Làm qua nhánh và pull request**: ở Cài đặt > An toàn, hoặc riêng từng dự án ở tab Cài đặt dự án, chọn
"Giữ trên nhánh riêng, chờ gộp". Kết quả nằm trên nhánh `wb/...` tới khi bạn bấm **Gộp** hoặc
**Tạo pull request**, và đội bắt đầu từ commit gần nhất.

## Sửa tiếp, hoặc làm lại

**Sửa tiếp** khi kết quả gần đúng: viết vào ô cuối trang nhiệm vụ. Thay đổi vào phần một việc đã làm thì quay
lại đúng agent đã làm, trong phiên cũ của nó, nên nó không đọc lại từ đầu. Phần chưa việc nào làm thì thành
việc mới. Nhiệm vụ mở lại, sửa xong thì thay đổi lại được đưa vào thư mục dự án.

**Làm lại** khi kết quả đi sai hướng, hoặc nhiệm vụ đang chạy mà bạn muốn bắt đầu lại. Nút Làm lại có ở trang
dự án, trang nhiệm vụ và trong menu ba chấm, với ba mức:

| Mức | Chuyện gì xảy ra |
|---|---|
| Làm lại phần chưa xong | Các việc đang dở, lỗi hoặc bị vướng chạy lại từ đầu trong phiên mới. Việc đã xong giữ nguyên. |
| Giữ kế hoạch, làm lại mọi việc | Mọi việc chạy lại theo kế hoạch đang có, từ trạng thái hiện tại của dự án. |
| Làm lại từ đầu, lập kế hoạch mới | Bỏ kế hoạch cũ. Bạn sửa được lời yêu cầu, trưởng nhóm đọc lại dự án và chia việc lại. |

Có ô "Dặn thêm cho đội" để nói lần trước chưa ổn ở đâu, và chọn được model khác. Hộp thoại ghi rõ những gì sẽ
mất trước khi bạn bấm: lượt đang chạy dừng lại, thay đổi lần trước chưa commit được gỡ khỏi thư mục dự án (bạn
đã sửa tiếp các tệp đó thì Workboard dừng, không đổi gì), phần đã commit giữ nguyên.

## Luồng việc: khi dự án lớn dần

- **Giao việc ở trang dự án** mở một luồng mới, hoặc chọn luồng có sẵn ngay trong ô giao việc. **Giao việc ở
  trang luồng** thêm nhiệm vụ kế tiếp vào luồng đó.
- **Ghi nhớ của luồng** là vài dòng mà mọi nhiệm vụ sau đều được đọc: quy ước, lệnh kiểm thử, đường dẫn chính,
  điều đã quyết. Trưởng nhóm tự ghi sau mỗi lần lập kế hoạch. Bạn sửa được, và khoá được để trưởng nhóm không tự
  sửa. Nhiệm vụ sau còn biết mỗi nhiệm vụ trước đã làm gì và đổi tệp nào.
- **Thư mục của luồng** giới hạn phạm vi: trưởng nhóm chia việc trong các thư mục đó.
- Mỗi luồng có trưởng nhóm và mức soát mặc định riêng.
- **Nhánh riêng cho luồng**: luồng có một nhánh `wbl/...` của riêng nó. Mỗi nhiệm vụ bắt đầu từ nhánh đó và
  bấm **Nhận vào luồng** thì kết quả vào nhánh đó, nên nhiệm vụ sau làm tiếp trên kết quả nhiệm vụ trước mà
  nhánh của bạn chưa đổi gì. Xong cả mạch thì bấm **Thay đổi của luồng** để xem tất cả, rồi **Gộp cả luồng**
  hoặc **Tạo pull request**.

Vì sao là ghi nhớ mà không dùng lại hội thoại cũ: một phiên dài bị đọc lại toàn bộ ở mỗi bước. Phiên đang giữ
700 nghìn token thì mỗi bước đọc 700 nghìn token, còn ghi nhớ của luồng chỉ vài trăm. Phiên cũ chỉ được dùng
lại cho đúng việc nó đã làm (trả lời, sửa, gộp xung đột).

**Phiên Claude Code có sẵn.** Trang dự án có tab liệt kê các phiên Claude Code đã có trong thư mục đó (app
Claude hoặc terminal), kèm model và lượng ngữ cảnh mỗi phiên đang giữ. Bấm **Làm tiếp** để giao việc cho một
phiên: agent có sẵn mọi thứ phiên đó đã biết. Workboard làm trên một bản sao, phiên gốc không bị đụng tới. Việc
chạy ngay trong thư mục dự án, bằng model cùng nhà cung cấp với phiên gốc.

## Ai làm việc gì

Trưởng nhóm chỉ chọn độ khó của từng việc (khó, vừa, nhẹ). Bảng ở Cài đặt > Đội và model quyết định model nào và
mức suy nghĩ nào ứng với mỗi độ khó, trên từng nhà cung cấp. Mặc định:

| Mức | Claude | Google | ChatGPT | DeepSeek |
|---|---|---|---|---|
| Trưởng nhóm, việc khó | Opus 5.6 | Gemini Neon | GPT-6.3-Astra | V4 Pro |
| Việc vừa | Sonnet 5.6 | Gemini Helium | GPT-6.2-Sol | Flash |
| Việc nhẹ | Haiku 5.5 | Gemini Helium | GPT-6.1-Sol | Flash |

**Cách giao việc** (nút trên thanh trên cùng, hoặc Cài đặt > Điều phối) quyết định việc đi về bên nào, theo thứ
tự nhà cung cấp mà bạn sắp:

| Cách giao | Việc đi đâu |
|---|---|
| Tự động (mặc định) | Bên đầu tiên trong thứ tự làm trước. Hạn mức của nó càng đầy thì việc càng chuyển xuống bên kế tiếp: việc nhẹ từ 70%, việc vừa từ 80%, việc khó và việc của trưởng nhóm từ 90%. Kéo thanh ngưỡng để đổi. DeepSeek trả theo token nên không có ngưỡng. |
| Tiết kiệm Claude | Claude chỉ làm việc khó và việc của trưởng nhóm, còn lại giao các bên khác theo thứ tự. |
| Chỉ Claude, Chỉ Google, Chỉ ChatGPT, Chỉ DeepSeek | Mọi việc ở một bên. Hết hạn mức thì việc chờ tới giờ mở lại, không sang bên khác. |

Một bên hết hạn mức, hết số dư hoặc quá tải thì việc đó chạy lại ở bên kế tiếp (tắt được). Việc bạn đã ghim vào một
model thì chờ, không chuyển. Việc lỗi được thử lại một lần ở mức khó kế tiếp trước khi báo bạn (tắt được). Từng dự
án đặt cách giao riêng được.

**Số agent chạy cùng lúc**: từ 1 đến 50, mặc định 2, tính chung cho cả bảng. Chọn ở Cài đặt > Điều phối hoặc nút trên
trang dự án và trang luồng việc: có vài số bấm sẵn và ô tự nhập. Workboard ghi máy có bao nhiêu nhân, bao nhiêu RAM và
báo khi con số quá sức máy. Mỗi agent là một chương trình riêng, cần từ khoảng 0,5 GB RAM.

**Danh sách model** ở Cài đặt > Đội và model dùng id đầy đủ (`claude-opus-5-6`, `gemini-4-neon`...). Thêm model mới bằng
cách nhập id, hoặc bấm **Lấy từ agy** / **Lấy từ Codex**. Nút kiểm tra bên cạnh mỗi model gửi một câu rất ngắn để biết
model có chạy không và có đúng là model đó không. Model mới thường cần Claude Code mới: máy có vài bản Claude Code thì
Workboard tự dùng bản mới nhất, đổi được ở Cài đặt > Kết nối.

## Bốn nhà cung cấp

Có một bên là chạy được. Workboard không đọc mật khẩu và không lấy đăng nhập ra dùng ở chỗ khác: nó chạy đúng chương
trình của từng hãng, trên tài khoản bạn đã đăng nhập.

Cài một chương trình khi bảng đang mở thì bấm **Đọc lại** ở bên đó, không phải bật lại bảng. Việc giao lúc chưa nối bên
nào thì chờ, nối xong là tự chạy.

### Claude

Chạy bằng Claude Code, trên tài khoản Claude Code đang đăng nhập ở máy. Chưa đăng nhập thì bảng đưa lệnh để bạn chạy
trong terminal, xong bấm **Đọc lại**. Đổi tài khoản cũng làm trong Claude Code. Đặt biến `CLAUDE_CONFIG_DIR` thì
Workboard theo thư mục đó.

Claude Code tự báo mức đã dùng của cửa sổ 5 giờ và cửa sổ tuần sau mỗi lượt chạy. Bạn dùng Claude ở nơi khác thì hai cửa
sổ đó cũng đầy lên: bấm **Đo hạn mức** để hỏi lại (tốn vài nghìn token).

### Google (Gemini)

Chạy bằng **Antigravity CLI** (`agy`), trên gói Google AI Pro hoặc Ultra, chung đăng nhập với app Antigravity.

- **Nhiều tài khoản.** Cài đặt > Kết nối > **Thêm tài khoản**, mở trang đăng nhập Google, đăng nhập, rồi dán mã Google
  hiện ra vào ô trên bảng. Tài khoản cũ không bị đăng xuất. Mỗi lúc dùng một tài khoản, và chỉ đổi khi bạn bấm
  **Dùng tài khoản này**. Lượt đang chạy thì chạy nốt trên tài khoản cũ.
- **Hạn mức** chia hai nhóm: model Gemini, và model Claude/GPT chạy qua Google. Mỗi nhóm có cửa sổ 5 giờ và cửa sổ tuần.
  Workboard đọc bằng `agy usage`, không tốn token. Một nhóm hết thì model của nhóm kia vẫn chạy.
- **Quyền.** `agy` chạy nền không dừng lại hỏi được, nên quyền được định sẵn cho cả lượt: *Hỏi tôi* thì `agy` tự quyết
  trong sandbox của nó, lệnh nó cần hỏi bị từ chối và việc báo vướng; *Tự cho phép* thì chạy mọi lệnh trừ các lệnh luôn
  chặn; *Từ chối* thì không chạy lệnh nào.

### ChatGPT

Chạy bằng **Codex CLI**, trên gói ChatGPT của bạn, chung đăng nhập với app Codex.

- **Nhiều tài khoản.** **Thêm tài khoản**, Workboard đưa một mã; bạn mở trang xác minh của ChatGPT, nhập mã và đăng nhập.
  Mỗi tài khoản thêm có `CODEX_HOME` riêng trong thư mục dữ liệu của Workboard. Mỗi lúc dùng một tài khoản, chỉ đổi khi
  bạn chọn.
- **Hạn mức** 5 giờ và tuần đọc từ Codex, không tốn token.
- **Quyền.** Từng yêu cầu chạy lệnh hoặc sửa tệp đi qua cơ chế duyệt của bảng, như với Claude.
- Lượt ChatGPT dùng `config.toml`, skill, plugin và máy chủ MCP của Codex trên máy bạn.

### DeepSeek

Chạy qua Claude Code với khoá API DeepSeek, trả tiền theo token. Dán khoá ở Cài đặt > Kết nối. Khoá lưu ở
`secrets.json` trong thư mục dữ liệu trên máy bạn, dạng chữ thường, và chỉ gửi tới DeepSeek. Số dư đọc từ API của
DeepSeek; chi phí tính theo bảng giá trong `settings.json`, sửa được khi giá đổi.

## Dùng ngay trong Claude Code

Vào Cài đặt > Ứng dụng, bấm **Cài vào Claude Code**, rồi mở lại phiên Claude. Từ đó trong phiên chat nào cũng chỉ cần
nói "giao việc này cho đội".

Agent của đội có tệp và shell, nhưng không có trình duyệt, skill hay công cụ khác của phiên bạn đang chat. Phiên Claude
thì có. Nên hai bên chia việc như sau:

1. **Giao** (`delegate`): Claude chuyển yêu cầu của bạn và điều nó đã biết. Trưởng nhóm của đội đọc dự án, chia việc,
   soát kết quả. Khi Claude đã hiểu rõ mã, nó có thể tự viết kế hoạch bằng `start_mission`.
2. **Đợi** (`wait`): chỉ trả về khi có việc cho Claude làm, không trả về theo từng bước của đội.
3. **Kiểm thử**: Claude chạy thử kết quả bằng công cụ của chính nó: mở app trong trình duyệt, dùng skill, và gọi `verify`
   để chạy lệnh kiểm tra của dự án (không tốn token).
4. **Phản hồi** (`feedback`): thấy sai thì Claude gửi đúng điều đã thấy, kèm ảnh chụp. Trưởng nhóm giao phần sửa cho đúng
   agent đã viết đoạn đó.
5. Lặp lại 2 đến 4 cho tới khi đạt. Sau ba vòng không tiến triển, Claude dừng và báo bạn.

Các công cụ: `team`, `delegate`, `start_mission`, `wait`, `verify`, `feedback`, `add_tasks`, `task_action`,
`task_result`, `mission_action` (có `redo` để làm lại), `mission_diff`, `google_accounts`, `chatgpt_accounts`.

**Skill `/workboard`** mở bảng cạnh khung chat và giao việc bằng một dòng. Chép thư mục [`skill/workboard`](../skill/workboard)
vào `~/.claude/skills/`, rồi sửa đường dẫn ghi ở đầu tệp `SKILL.md` thành nơi bạn đặt Workboard.

## Dùng hằng ngày trên dự án thật

- **Lệnh kiểm tra của dự án.** Ở tab Cài đặt dự án, ghi các lệnh cho biết dự án có ổn không (`npm test`,
  `npx tsc --noEmit`). Khi mọi việc đã gộp, Workboard tự chạy chúng trên kết quả. Trưởng nhóm đọc kết quả đó thay vì tự
  chạy lại, và lệnh lỗi thì trả việc về cho tới khi qua. Không bật soát thì bấm **Giao đội sửa cho qua**. Lệnh nào quá
  15 phút bị dừng, và như thế không tính là kết quả hỏng.
- **Chạy được test ở thư mục riêng của đội.** Thư mục riêng không có những thứ git bỏ qua. Workboard nối các thư mục phụ
  thuộc (`node_modules`, `.venv`, `vendor`...) từ thư mục dự án sang, không sao chép; tệp cấu hình nhỏ như `.env` thì được
  chép sang. Danh sách sửa được ở tab Cài đặt dự án.
- **Chặn cài, gỡ gói.** Thư mục phụ thuộc là thư mục thật của dự án, nên lệnh cài, gỡ, cập nhật gói (npm, pnpm, yarn, bun,
  pip, poetry, composer, bundle) bị từ chối. Agent ghi gói còn thiếu vào báo cáo để bạn cài. Tắt được.
- **Xem thay đổi.** Bấm tên tệp để tới phần của nó, "Cả tệp" để xem toàn bộ nội dung với phần đổi được tô màu.
- **Nhận xét từng dòng.** Bấm vào dòng cần sửa, viết nhận xét, rồi gửi tất cả trong một tin. Trưởng nhóm giao từng nhận xét
  cho đúng việc.
- **Pull request.** Đẩy nhánh của nhiệm vụ, hoặc của cả luồng, lên `origin` rồi mở pull request bằng GitHub CLI nếu máy có,
  không thì cho đường dẫn để tự mở. Chỉ chạy khi bạn bấm và xác nhận.
- **Bộ công cụ theo từng việc.** Mặc định là Tự động: trưởng nhóm đánh dấu việc nào cần bộ đầy đủ (máy chủ MCP, skill,
  plugin của bạn), việc khác chạy với sáu công cụ lõi. Agent không được dùng công cụ của chính Workboard, nên không tự
  giao việc lồng nhau.
- **Agent báo cho nhau.** Agent phát hiện điều việc khác cần (lệnh chạy được, tên đã đổi, một cái bẫy) thì ghi một dòng cho
  đội. Việc bắt đầu sau được đọc các dòng đó.
- **Cảnh báo trùng tệp.** Hai nhiệm vụ cùng chưa gộp mà sửa trùng tệp thì nhiệm vụ bắt đầu sau được báo ngay.

**Không gì rời máy khi bạn chưa bấm.** Ở mọi lượt chạy của mọi agent, `git push`, `gh pr create`, `gh pr merge`,
`gh repo create`, `gh release create` đều bị từ chối, kể cả khi dự án cho agent chạy mọi lệnh.

## Không đè code của nhau

- Nhiệm vụ có một **nhánh tích hợp** `wb/...` trong thư mục riêng. Mỗi việc sửa mã làm trên **nhánh riêng của nó**, bắt đầu
  từ nhánh tích hợp tại lúc đó.
- Mỗi việc **khai báo tệp nó giữ**. Việc giữ tệp khác nhau chạy song song. Việc cùng giữ một tệp chạy lần lượt, việc sau bắt
  đầu từ kết quả của việc trước. Việc sửa mã mà không khai báo tệp thì chạy riêng một mình.
- Đang chạy mà agent định sửa tệp do việc khác giữ thì **bị từ chối ngay**, kèm lời nhắn ghi nhu cầu đó vào báo cáo.
- Việc xong được gộp vào nhánh tích hợp bằng git merge thật, từng việc một. Việc dở, bị vướng, bị trả lại hoặc lỗi thì không
  gộp: phần của nó nằm lại trên nhánh riêng.
- Hai việc vẫn đụng nhau thì **không bên nào bị ghi đè**. Agent của chính việc đó gộp hai bên, rồi Workboard kiểm: hết dấu
  xung đột chưa, từng dòng mỗi bên đã thêm còn không. Nghi thiếu là giữ lại chờ bạn xem.

**Thư mục không dùng git** cũng được chia nhánh như vậy: Workboard giữ một kho git riêng cho nó, nằm ngoài thư mục dự án.

**Sửa trực tiếp trong thư mục** (tab Cài đặt dự án): agent sửa ngay trong thư mục của bạn, hợp khi bạn muốn thấy thay đổi hiện
ra tức thì trong app đang chạy. Các việc sửa những tệp khác nhau vẫn chạy song song.

## Token và chi phí

Mỗi bước của agent đều gửi lại lời hệ thống và mô tả công cụ, nên phần này quyết định một việc tốn bao nhiêu:

- **Hồ sơ gọn**: sáu công cụ lõi, không MCP, không skill, không plugin. Phần cố định mỗi bước giảm từ khoảng 16 nghìn xuống
  5 nghìn token với DeepSeek, từ 25 nghìn xuống 9 nghìn với Claude (đo với Claude Code 2.1.325).
- **Dùng chung cache**: các agent cùng model có phần mở đầu giống nhau, nên agent sau đọc lại từ cache của agent trước.
- **Không chia việc thừa**: mỗi agent mới phải tự định hướng, nên mục tiêu nhỏ chạy "Một việc" là rẻ và nhanh nhất. Đội có
  lợi ở mục tiêu lớn, nhiều phần độc lập.
- **Tận dụng phiên**: trả lời, yêu cầu sửa, lần trả lại, gộp xung đột đều tiếp tục trong phiên của agent đã làm việc đó.
- **Giới hạn token cho một lượt** (Cài đặt > An toàn): lượt nào vượt mức thì dừng và báo bạn.

Claude, Google và ChatGPT là gói thuê bao, không tính theo token; tiền hiện cho Claude là quy đổi theo giá API để tham khảo.
DeepSeek tính tiền thật.

## Dữ liệu, cổng, hai bản trên một máy

Dữ liệu nằm ở `~/.workboard` (Windows: `%USERPROFILE%\.workboard`): trạng thái, cài đặt, khoá, nhật ký từng lượt, thư mục
làm việc của đội. Nhật ký máy chủ ở `server.log` trong đó. Thư mục mã nguồn của Workboard không chứa dữ liệu của bạn.

Đổi cổng hay thư mục dữ liệu bằng tệp `.env` cạnh mã nguồn (chép từ `.env.example`), hoặc biến môi trường cùng tên:

| Biến | Nghĩa |
|---|---|
| `WORKBOARD_PORT` | Cổng, mặc định 7790 |
| `WORKBOARD_HOME` | Thư mục dữ liệu |
| `WORKBOARD_BROWSER` | Trình duyệt mở bảng: `chrome`, `edge`, `default` |
| `WORKBOARD_CLAUDE_BIN`, `WORKBOARD_AGY_BIN`, `WORKBOARD_CODEX_BIN` | Đường dẫn chương trình, khi Workboard không tự tìm thấy |

**Hai bản cùng chạy**: đặt cho bản thứ hai một cổng và một thư mục dữ liệu khác trong `.env` của nó, cần cả hai dòng. Mỗi thư mục
dữ liệu chỉ có một máy chủ, vì hai máy chủ cùng ghi một chỗ sẽ xoá dữ liệu của nhau: chỉ đổi cổng thì Workboard không bật thêm mà mở
bảng đang chạy trên thư mục đó. Đừng để cả hai bản làm việc trong cùng một dự án cùng lúc. Công cụ trong Claude Code chỉ nối được với
một bản: nút **Chuyển sang bản này** ở Cài đặt > Ứng dụng đổi nó.

Bật và tắt (đang chạy sẵn thì hai lệnh đầu chỉ mở bảng, không bật thêm):

| Lệnh | Việc |
|---|---|
| `npm start` | Chạy trong cửa sổ terminal và mở bảng. Đóng cửa sổ là dừng |
| `node launch.mjs` | Bật máy chủ chạy nền nếu chưa chạy, rồi mở bảng trong cửa sổ riêng. Thêm `--tab` để mở trong trình duyệt mặc định, `--no-open` để chỉ bật |
| `node launch.mjs --status` | Xem có đang chạy không |
| `node launch.mjs --stop` | Tắt máy chủ chạy nền. Đang có agent chạy thì cần thêm `--force` |
| `node scripts/shortcuts.mjs` | Tạo biểu tượng trên màn hình và trong Start (Windows). Thêm `--remove` để gỡ |

## Mã nguồn và kiểm thử

Node thuần, không có gói phụ thuộc, không có bước build.

```
server.mjs, launch.mjs     điểm vào; bật chạy nền, mở bảng, tắt
src/dispatcher.mjs         luồng việc, nhiệm vụ, việc, lịch chạy, soát lại, làm lại
src/router.mjs             chọn nhà cung cấp, model và mức suy nghĩ
src/prompts.mjs            lời giao cho trưởng nhóm và agent
src/claims.mjs             tệp mỗi việc giữ, kiểm tra trùng
src/git.mjs                nhánh riêng, diff, gộp có kiểm tra, đưa kết quả vào dự án
src/engine.mjs             một lượt chạy Claude Code (Claude, DeepSeek)
src/agyEngine.mjs          một lượt chạy Antigravity CLI (Google)
src/codexEngine.mjs        một lượt chạy Codex (ChatGPT)
src/claude.mjs, google.mjs, chatgpt.mjs, providers.mjs
                           đăng nhập, hạn mức, số dư, kiểm tra model
src/claudeLink.mjs         cài bộ công cụ vào Claude Code
src/api.mjs, store.mjs     HTTP và cập nhật trực tiếp; trạng thái trên đĩa
src/env.mjs, paths.mjs, running.mjs
                           tệp .env, thư mục dữ liệu; bảng của bản này đang chạy ở đâu
mcp/server.mjs             bộ công cụ cho phiên Claude Code
public/                    giao diện: HTML, CSS và mô-đun JS chạy thẳng trong trình duyệt
demo/                      bảng mẫu với dự án và agent giả lập
tests/                     kiểm thử, kèm Claude Code, agy và Codex giả lập
skill/workboard            skill cho Claude Code
```

```bash
npm test          # chạy với agent giả lập, không tốn token, không đụng dữ liệu thật
npm run demo      # bảng mẫu ở http://127.0.0.1:7792
```

`npm run demo` dựng một bảng với các dự án bịa sẵn và agent giả lập, trong một thư mục tạm bị xoá ở mỗi lần chạy. Hợp để xem thử
giao diện trước khi nối tài khoản, và để làm giao diện. Thêm `-- --all` để có mọi tình huống, `-- --empty` để xem lần chạy đầu tiên,
`-- --limit` để xem lúc hết hạn mức, `-- --port 8000` để đổi cổng.

## Giới hạn hiện tại

- Mới chạy thử trên Windows. Mã có xử lý macOS và Linux nhưng chưa được kiểm chứng ở đó.
- Giao diện chỉ có tiếng Việt.
- Agent sửa tệp bằng lệnh shell (không qua công cụ sửa tệp) thì không bị chặn tại chỗ. Trường hợp đó được bắt ở bước gộp.
- Dò dòng bị mất sau khi gộp là so từng dòng, nên báo nhầm được khi agent viết lại dòng theo cách khác. Khi đó nó chỉ giữ kết quả
  lại chờ bạn xem, không tự bỏ gì.
- Đụng nhau với nhánh của bạn ở bước gộp cuối thì chưa có agent tự gộp: giữ nhánh để tự gộp, hoặc thêm một việc cho agent xử lý.
- Nội dung chưa lưu trong trình soạn thảo thì Workboard không thấy. Tệp git chưa theo dõi mà lớn hơn 5 MB không có trong thư mục làm
  việc của đội.
- Thư mục của luồng là chỉ dẫn cho trưởng nhóm, chưa phải hàng rào cứng.
- Tin nhắn cho trưởng nhóm lúc trưởng nhóm đang soát, hoặc lúc lệnh kiểm tra đang chạy, thì chưa nhận: đợi bước đó xong.
- Pull request cần remote `origin`.
- Agent Google không dừng giữa lượt được: nút Dừng kết thúc tiến trình, tin nhắn gửi lúc nó đang làm được nhận ở lượt kế tiếp.
- Phiên Claude Code có sẵn chỉ làm tiếp được bằng model cùng nhà cung cấp. Phiên Codex có sẵn thì Workboard chưa liệt kê.
- Lượt ChatGPT chưa có hồ sơ gọn riêng, nên có thể tốn token hơn Claude ở cùng một việc.
