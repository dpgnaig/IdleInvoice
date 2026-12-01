# Các điểm cần cải thiện

Tài liệu này ghi lại những gì tôi thấy khi đọc toàn bộ dự án (api, parser, web, script deploy, test, tài liệu) để bạn review trước khi quyết định làm gì. Chưa có thay đổi code nào theo các mục dưới đây.

**Cách đọc**

- Mỗi mục có: vấn đề, bằng chứng (file và dòng), tác động, đề xuất, công sức (S ≤ nửa ngày, M ≈ 1 đến 2 ngày, L > 2 ngày).
- **Đã xác minh** nghĩa là tôi đọc code hoặc chạy thử và thấy đúng. **Suy luận** nghĩa là kết luận dựa trên cách triển khai thực tế nên cần bạn kiểm tra lại trên môi trường thật.
- Số dòng lấy theo trạng thái hiện tại của repo, có thể lệch sau khi sửa.
- Mức ưu tiên: **P0** nên xử lý trước khi cho nhiều người dùng, **P1** lỗi nghiệp vụ hoặc quyền, **P2** hiệu năng và bảo trì, **P3** dọn dẹp.

## Tóm tắt

| # | Mục | Mức | Công sức |
|---|---|---|---|
| 1 | Chưa cấu hình `trust proxy`, giới hạn tần suất dùng chung cho mọi người | P0 | S |
| 2 | Cửa sổ thiết lập ban đầu không cần đăng nhập | P0 | S |
| 3 | `.env.example` có secret mẫu vượt qua kiểm tra độ dài | P0 | S |
| 4 | Tải lên giữ tối đa 500 MB trong RAM trên máy 1 GB | P0 | M |
| 5 | "Xác nhận tất cả" dừng giữa chừng và để lại bản nháp đã lưu | P1 | S |
| 6 | Dashboard hiển thị sai số hóa đơn nháp và tiền hàng nháp | P1 | S |
| 7 | Phân quyền không nhất quán giữa báo giá, hóa đơn và danh mục | P1 | M |
| 8 | Làm tròn tiền và VAT chưa có quy tắc | P1 | S |
| 9 | Mã báo giá tự sinh dùng ngày UTC | P1 | S |
| 10 | Combobox ở chi tiết hóa đơn chỉ có 200 khách và 200 sản phẩm đầu | P1 | S |
| 11 | Xóa báo giá không nằm trong transaction | P1 | S |
| 12 | Cron đồng bộ MST chạy hơn 3 giờ mỗi đêm | P1 | S |
| 13 | Bộ lọc `to` của hóa đơn loại bỏ ngày cuối | P1 | S |
| 14 | Quét toàn bảng cho mỗi dòng hàng khi đối chiếu | P2 | M |
| 15 | Truy vấn lịch sử bán không dùng được index | P2 | M |
| 16 | Job xử lý báo giá chỉ nằm trong bộ nhớ, chạy cùng tiến trình API | P2 | L |
| 17 | Khóa mã hóa API key AI gắn với `JWT_ACCESS_SECRET` | P2 | S |
| 18 | Khóa hoặc hạ quyền người dùng có hiệu lực chậm tới 15 phút | P2 | S |
| 19 | Parser: tắt xác thực khi thiếu `INTERNAL_KEY`, mã chết, cảnh báo sai | P2 | S |
| 20 | Không có CI, lint, format; web không có test đơn vị | P2 | M |
| 21 | Test phụ thuộc file mẫu không có trong git; dữ liệu thật đang bị track | P2 | M |
| 22 | `quote-import.tsx` dài 2.187 dòng; không lazy-load trang | P2 | M |
| 23 | Phụ thuộc không dùng, nhiều chỗ ép kiểu `as never` | P3 | S |
| 24 | Quy tắc máy thổi khí viết cứng trong bộ ghép hàng | P3 | M |
| 25 | Triển khai: Caddy, systemd, Docker, tài liệu lệch nhau, thiếu backup định kỳ | P2 | M |
| 26 | Dọn file upload hằng đêm: cần chốt chính sách và ghi rõ | P2 | S |
| 27 | Tài liệu cũ và các mục `TODO.md` đã xong hoặc còn dở | P3 | S |

---

## P0: nên xử lý trước khi mở rộng người dùng

### 1. Chưa cấu hình `trust proxy`, giới hạn tần suất dùng chung cho mọi người

- **Bằng chứng (đã xác minh):** `api/src/index.ts:41` (giới hạn 600 yêu cầu/phút toàn API), `api/src/routes/auth.ts:50` và `:59` (30 và 10 yêu cầu mỗi 15 phút). Tìm trong `api/src` không có `app.set('trust proxy', ...)`.
- **Tác động (suy luận từ cách deploy):** API chạy sau Caddy, và web gọi qua rewrite của Vercel. Khi không đặt `trust proxy`, `req.ip` là địa chỉ của proxy (`127.0.0.1`). Mọi người dùng chung một bộ đếm: chỉ cần 10 lần đăng nhập trong 15 phút (kể cả sai mật khẩu hay nhiều người đăng nhập cùng lúc) là cả hệ thống không đăng nhập được nữa. Cột `ip` trong `refresh_tokens` cũng ghi địa chỉ proxy.
- **Đề xuất:** thêm biến `TRUST_PROXY` (số hop) và gọi `app.set('trust proxy', n)`. Với chuỗi Vercel, Caddy, API thường là 2; nếu gọi thẳng vào Caddy thì 1. Kiểm tra bằng cách ghi log `req.ip` từ hai máy khác nhau. Thêm test cho giới hạn theo IP.
- **Công sức:** S.

### 2. Cửa sổ thiết lập ban đầu không cần đăng nhập

- **Bằng chứng (đã xác minh):** `api/src/routes/setup.ts:38` chỉ chặn sau khi `setup_completed = true`. `POST /api/setup/admin` (`:72`) tạo admin cho bất kỳ ai gọi trước. `GET /api/setup/status` (`:44`, trả `adminEmail` ở `:58`) không cần đăng nhập. Sau khi admin được tạo, các route import danh mục và `complete` vẫn mở cho tới khi wizard kết thúc.
- **Tác động:** từ lúc server chạy (đã có domain công khai và HTTPS) đến lúc bạn hoàn tất wizard, người đầu tiên truy cập trở thành admin. Ngoài ra `status` làm lộ email admin cho người chưa đăng nhập.
- **Đề xuất:** yêu cầu một `SETUP_TOKEN` (biến môi trường, hoặc in ra log lúc khởi động) cho mọi route `/setup/*`. Bỏ `adminEmail` khỏi `status`. Hoặc tạo admin đầu tiên bằng lệnh CLI thay vì qua web.
- **Công sức:** S.

### 3. `.env.example` có secret mẫu vượt qua kiểm tra độ dài

- **Bằng chứng (đã xác minh):** `.env.example:3-5` đặt `JWT_ACCESS_SECRET=doi-access-secret-toi-thieu-32-ky-tu-nhe` và hai giá trị tương tự. Chúng dài đủ 32 ký tự nên `env.ts` chấp nhận. README Docker bảo `cp .env.example .env` rồi "sửa 3 secret".
- **Tác động:** quên sửa thì production chạy với secret công khai trong repo. Ai biết giá trị này ký được access token hợp lệ cho bất kỳ người dùng nào (kể cả admin), và giải mã được API key AI lưu trong DB (khóa suy ra từ `JWT_ACCESS_SECRET`).
- **Đề xuất:** để trống các giá trị này trong file mẫu. Ở `NODE_ENV=production`, từ chối khởi động nếu secret trùng giá trị mẫu hoặc `JWT_ACCESS_SECRET === JWT_REFRESH_SECRET`.
- **Công sức:** S.

### 4. Tải lên giữ tối đa 500 MB trong RAM trên máy 1 GB

- **Bằng chứng (đã xác minh):** `api/src/routes/quotes.ts:32-33` dùng `multer.memoryStorage()` với `fileSize: 10 MB`, `files: 50`. `processQuoteFiles` giữ các buffer cho tới khi xử lý xong. Tài liệu deploy nhắm tới VPS 1 GB và đặt `--max-old-space-size=256`.
- **Tác động:** một lần tải 50 file cỡ 10 MB chiếm tới 500 MB bộ nhớ ngoài heap (Buffer), cộng với parser và OCR. Hai người tải cùng lúc có thể làm tiến trình bị OOM kill, systemd khởi động lại và mọi job đang chạy mất (xem mục 16).
- **Đề xuất:** giới hạn tổng dung lượng và số file mỗi lần (ví dụ 10 file, 30 MB), hoặc đổi sang `diskStorage` và truyền file tới parser theo stream. Giới hạn số job chạy đồng thời.
- **Công sức:** M.

---

## P1: lỗi nghiệp vụ và phân quyền

### 5. "Xác nhận tất cả" dừng giữa chừng và để lại bản nháp đã lưu

- **Bằng chứng (đã xác minh):** `web/src/pages/quote-import.tsx:297-308`. Vòng `for (const d of ready) await confirmOne(d)` ném lỗi ở file đầu tiên bị từ chối (ví dụ 409 trùng số báo giá). `onSuccess` (xóa các thẻ đã lưu khỏi màn hình) chỉ chạy khi cả lô thành công. Sau khi xác nhận xong cũng không chuyển sang trang Hóa đơn như đặc tả.
- **Tác động:** các file đã lưu trước đó vẫn nằm trên màn hình. Bấm lại thì bị 409 "số báo giá đã tồn tại". Người dùng khó biết file nào đã lưu, file nào chưa.
- **Đề xuất:** xử lý từng file bằng `Promise.allSettled` hoặc vòng try/catch riêng, xóa thẻ ngay khi lưu thành công, báo riêng lỗi từng file, rồi `navigate('/invoices')` khi hết.
- **Công sức:** S.

### 6. Dashboard hiển thị sai số hóa đơn nháp và tiền hàng nháp

- **Bằng chứng (đã xác minh):** `web/src/pages/dashboard.tsx:21-26` lấy 200 hóa đơn đầu tiên, mọi trạng thái, không lọc `status`. Thẻ có nhãn "Hóa đơn nháp" (`:59-63`) lại hiển thị `pagination.total`, tức tổng cả hóa đơn đã xuất. "Tiền hàng nháp" cộng trên đúng 200 dòng đó.
- **Tác động:** số trên dashboard sai ngay khi có hóa đơn đã xuất, và sai thêm khi quá 200 hóa đơn.
- **Đề xuất:** truyền `status=draft` cho số đếm, thêm endpoint tổng hợp (`/invoices/stats`) tính `COUNT` và `SUM` ở server.
- **Công sức:** S.

### 7. Phân quyền không nhất quán giữa báo giá, hóa đơn và danh mục

- **Bằng chứng (đã xác minh):**
  - Hóa đơn lọc theo người tạo cho kế toán (`api/src/routes/invoices.ts`, hàm `invoiceFilterConds`).
  - Báo giá thì không: `GET /quotes/:id`, `/quotes/file/:hash`, `/preview/:hash`, `/view/:hash`, `/quotes/jobs/:id` không kiểm tra chủ sở hữu. `DELETE /quotes/:id` (`quotes.ts:633`) và `delete-batch` không yêu cầu admin.
  - Danh mục: xóa khách hàng và sản phẩm chỉ admin, nhưng sửa (`PUT`) thì mọi người. `POST/PUT /sales-history` mở cho mọi người, `DELETE` chỉ admin (`sales-history.ts:89,188,206,230`).
- **Tác động:** kế toán A đọc được file gốc và xóa báo giá của kế toán B (nếu hóa đơn chưa xuất), trong khi không xem được hóa đơn của B.
- **Đề xuất:** chốt ma trận quyền (ai xem, ai sửa, ai xóa theo từng loại dữ liệu), ghi vào README và viết test cho từng ô. Nếu báo giá phải riêng tư theo người thì thêm `uploaded_by` vào điều kiện.
- **Công sức:** M. **Cần bạn quyết định chính sách.**

### 8. Làm tròn tiền và VAT chưa có quy tắc

- **Bằng chứng (đã xác minh):** `api/src/routes/invoices.ts:94-96` tính `vat = Σ qty × unitPrice × taxRate` bằng số thực, không làm tròn, rồi `total = subtotal + vat`. `qty` là `real`, đơn giá là số nguyên.
- **Tác động:** tổng VAT có thể là số lẻ (ví dụ 4.331.200,4), khác cách làm tròn của phần mềm hóa đơn nhận file và khác tổng VAT ghi trong báo giá một vài đồng. Cảnh báo "lệch VAT" so với `declared_vat` có thể báo oan hoặc bỏ sót.
- **Đề xuất:** hỏi kế toán quy tắc (làm tròn từng dòng hay trên tổng theo từng mức thuế), áp dụng một hàm dùng chung cho API và giao diện, có test với các ca lẻ.
- **Công sức:** S.

### 9. Mã báo giá tự sinh dùng ngày UTC

- **Bằng chứng (đã xác minh):** `api/src/routes/quotes.ts:413` dùng `new Date().toISOString().slice(0, 10)` để tạo `BG-YYYYMMDD-NNN`.
- **Tác động:** từ 00:00 đến 07:00 giờ Việt Nam, mã mang ngày hôm trước. Phần dọn upload và cron trong cùng dự án đã tính GMT+7 rõ ràng, nên đây là chỗ không đồng nhất.
- **Đề xuất:** dùng hàm ngày theo GMT+7 như `upload-cleanup.ts`.
- **Công sức:** S.

### 10. Combobox ở chi tiết hóa đơn chỉ có 200 khách và 200 sản phẩm đầu

- **Bằng chứng (đã xác minh):** `web/src/pages/invoice-detail.tsx:65` và `:73` gọi danh sách với `pageSize: 200`, trong khi danh mục thật có hơn 4.000 khách và 1.800 sản phẩm. Màn nhập báo giá thì dùng `/customers/options` và `/products/options`, tải toàn bộ danh mục mỗi lần mở (`quote-import.tsx:759`, `:1270`).
- **Tác động:** ở chi tiết hóa đơn không chọn tay được khách hoặc mã hàng nằm ngoài 200 dòng đầu. Ở màn nhập báo giá thì mỗi lần mở tải vài nghìn bản ghi.
- **Đề xuất:** dùng `onSearch` đã có sẵn trong `components/ui/combobox.tsx` để tìm phía server (`?search=&pageSize=20`), luôn ghép mục đang chọn vào danh sách để nhãn không mất.
- **Công sức:** S.

### 11. Xóa báo giá không nằm trong transaction

- **Bằng chứng (đã xác minh):** `api/src/routes/quotes.ts:633-654` xóa `invoice_lines`, `invoices`, rồi `quotes` bằng ba câu lệnh riêng. `delete-batch` lặp tối đa 5.000 báo giá cũng không bọc transaction.
- **Tác động:** lỗi giữa chừng để lại hóa đơn nháp mất liên kết hoặc báo giá không còn dòng hàng.
- **Đề xuất:** bọc trong `db.transaction`. Với `delete-batch`, chia lô theo transaction.
- **Công sức:** S.

### 12. Cron đồng bộ MST chạy hơn 3 giờ mỗi đêm

- **Bằng chứng (đã xác minh):** `api/src/services/tax-registry-sync.ts:47-95` lấy mọi MST hợp lệ trong `customers`, sắp theo lần tra cũ nhất, rồi gọi VietQR lần lượt cách nhau `TAX_SYNC_DELAY_MS` (3 giây). Không có điều kiện bỏ qua bản ghi mới tra gần đây. Với 4.107 khách, tổng khoảng 3,4 giờ mỗi đêm. Cron chỉ ghi `tax_registry`, không ghi `tax_registry_sources`.
- **Tác động:** gọi lặp lại một dịch vụ bên ngoài cho dữ liệu hầu như không đổi, dễ chạm giới hạn 429 và làm tiến trình API bận I/O suốt đêm.
- **Đề xuất:** chỉ làm mới bản ghi quá N ngày (ví dụ 30) và giới hạn số MST mỗi đêm. Ghi cả vào `tax_registry_sources`. Cân nhắc cho phép tắt hẳn khi không dùng bảng tra.
- **Công sức:** S.

### 13. Bộ lọc `to` của hóa đơn loại bỏ ngày cuối

- **Bằng chứng (đã xác minh):** `invoices.ts`, `invoiceFilterConds`: `createdAt <= to` so sánh chuỗi ISO. Giá trị `to=2026-01-31` nhỏ hơn mọi `2026-01-31T…`, nên hóa đơn tạo trong ngày 31 bị loại. Web chưa gọi bộ lọc này (mục 5 của `TODO.md` cũ nói chưa làm), nên lỗi chưa lộ.
- **Đề xuất:** so sánh theo `< to + 1 ngày` hoặc cắt chuỗi ngày. Làm cùng lúc khi bổ sung bộ lọc ngày ở giao diện.
- **Công sức:** S.

---

## P2: hiệu năng, độ tin cậy, bảo trì

### 14. Quét toàn bảng cho mỗi dòng hàng khi đối chiếu

- **Bằng chứng (đã xác minh):** `api/src/services/match.ts:63` (`matchCustomer` đọc toàn bộ khách), `:244` (`matchProduct` đọc toàn bộ sản phẩm) và `:292` (toàn bộ lịch sử bán của khách) cho từng dòng báo giá. Các danh sách `/quotes` và `/invoices` truy vấn thêm từng dòng (N+1): 2 và 3 câu lệnh phụ cho mỗi dòng kết quả.
- **Tác động:** báo giá 30 dòng đọc bảng sản phẩm (khoảng 1.800 dòng) 30 lần. Với SQLite trong tiến trình thì còn chấp nhận được, nhưng tăng theo số dòng và kích thước danh mục.
- **Đề xuất:** nạp danh mục một lần cho mỗi báo giá (hoặc cache có hạn theo phiên) rồi truyền vào hàm ghép. Gộp truy vấn danh sách bằng JOIN và `GROUP BY`.
- **Công sức:** M.

### 15. Truy vấn lịch sử bán không dùng được index

- **Bằng chứng (đã xác minh):** `api/src/services/quotes.ts` (khoảng `:228`, `:236`, `:366`) lọc `code_key(product_code) = code_key(?)`. `code_key` và `norm_text` là hàm SQL tự đăng ký trong `db/index.ts`, nên index `idx_sales_history_cust_prod(customer_tax_code, product_code)` chỉ giúp lọc theo khách, phần còn lại quét hết. `sales-history.ts:68-70` tìm kiếm bằng `norm_text(...) LIKE '%…%'` quét toàn bảng.
- **Tác động:** chậm dần khi lịch sử bán lên hàng chục nghìn dòng.
- **Đề xuất:** thêm cột `product_code_key` (và `product_name_norm` nếu cần), cập nhật khi import, tạo index trên (`customer_tax_code`, `product_code_key`).
- **Công sức:** M.

### 16. Job xử lý báo giá chỉ nằm trong bộ nhớ, chạy cùng tiến trình API

- **Bằng chứng (đã xác minh):** `api/src/services/quote-jobs.ts` giữ `Map` trong RAM, hết hạn sau 30 phút. `processQuoteFiles` chạy ngầm trong cùng tiến trình sau khi trả `jobId`, xử lý tuần tự từng file. Parser chạy `--workers 1`. Mỗi file được gửi hai lần tới parser (`/probe` rồi `/parse`, `quotes.ts:94` và `:98`) và PDF được mở hai lần.
- **Tác động:** restart API (deploy, OOM) làm mất job đang chạy; giao diện poll sẽ nhận 404. Nhiều người tải cùng lúc xếp hàng chờ nhau, không có thông báo thứ tự hay giới hạn.
- **Đề xuất:** ngắn hạn: giới hạn số job đồng thời, báo rõ trên giao diện khi job mất, gộp `probe` vào `parse` (parser tự trả cờ `scanned`). Dài hạn: lưu job vào DB và có hàng đợi.
- **Công sức:** M đến L.

### 17. Khóa mã hóa API key AI gắn với `JWT_ACCESS_SECRET`

- **Bằng chứng (đã xác minh):** `api/src/lib/ai-key-crypto.ts:3,16` suy khóa AES từ `JWT_ACCESS_SECRET`. Giải mã thất bại thì trả chuỗi rỗng, không log (`:55`).
- **Tác động:** đổi secret JWT (ví dụ sau sự cố lộ secret) làm mất toàn bộ API key đã lưu mà không có thông báo lỗi; các provider chỉ âm thầm không dùng được.
- **Đề xuất:** dùng biến riêng cho khóa mã hóa dữ liệu, ghi cảnh báo khi giải mã thất bại, và viết quy trình quay vòng secret trong tài liệu.
- **Công sức:** S.

### 18. Khóa hoặc hạ quyền người dùng có hiệu lực chậm tới 15 phút

- **Bằng chứng (đã xác minh):** `middleware/auth.ts:42` chỉ `jwt.verify`, không đọc DB. `PATCH /admin/users/:id` (`admin.ts:85`) không thu hồi phiên. Refresh token được kiểm tra trạng thái nên sau tối đa 15 phút người dùng bị khóa mất quyền.
- **Đề xuất:** khi khóa hoặc đổi vai trò, gọi `revokeAllForUser` và cân nhắc kiểm tra trạng thái người dùng ở `requireAuth` (một truy vấn theo khóa chính). Ít quan trọng nếu 15 phút là chấp nhận được.
- **Công sức:** S.

### 19. Parser: tắt xác thực khi thiếu `INTERNAL_KEY`, mã chết, cảnh báo sai

- **Bằng chứng (đã xác minh):**
  - `parser/app/main.py:48`: `if not INTERNAL_KEY: return` bỏ qua xác thực. Chỗ so sánh khóa dùng `!=`, không phải so sánh hằng thời gian.
  - `main.py:241` (`/parse-file-path` luôn trả 404) và `:246` (`_tmp()`) không dùng.
  - `main.py:149-151`: khi `LLM_FALLBACK_ENABLED=true`, parser thêm cảnh báo "nội dung file có thể đã được gửi ra dịch vụ ngoài (Claude API)" dù không có đoạn nào gọi model. Cảnh báo này sai.
- **Tác động:** thiếu biến thì parser mở không xác thực (systemd chỉ bind `127.0.0.1`, Docker bind mạng nội bộ nên rủi ro thấp, nhưng nên fail-fast). Cảnh báo sai làm người dùng lo ngại không có cơ sở.
- **Đề xuất:** ở production, từ chối khởi động nếu thiếu `INTERNAL_KEY`; dùng `hmac.compare_digest`; xóa mã chết; xóa hoặc triển khai thật cơ chế LLM fallback.
- **Công sức:** S.

### 20. Không có CI, lint, format; web không có test đơn vị

- **Bằng chứng (đã xác minh):** không có `.github/`, không có cấu hình ESLint, Prettier hay `.editorconfig` trong repo. Kiểm thử chạy tay qua `scripts/test-dev.sh`. `web/` không có framework test; e2e Playwright chỉ có 3 kịch bản (`e2e/tests/main-flow.spec.ts`), chưa phủ wizard setup, tab nhiều nguồn MST, xuất Excel theo mẫu.
- **Đề xuất:** thêm workflow (typecheck + vitest + pytest + build web) chạy mỗi lần push. Thêm ESLint và Prettier, vitest cho phần logic thuần của web (định dạng tiền, chuẩn hóa MST). Bổ sung e2e cho các luồng mới.
- **Công sức:** M.

### 21. Test phụ thuộc file mẫu không có trong git; dữ liệu thật đang bị track

- **Bằng chứng (đã xác minh):** chạy trên máy này, 16 test parser và `setup.test.ts` (kịch bản "sau setup…") báo lỗi vì thiếu file trong `sample/` (không có trong git). Ngược lại `sample/` (3 file) và `parser/tests/fixtures/` (5 file) đang được track và chứa báo giá thật (tên công ty, MST, giá). `.gitignore` đã ghi chú nhưng chưa thay dữ liệu.
- **Tác động:** máy mới hoặc CI không chạy hết test; còn nếu đẩy repo lên remote công khai thì lộ dữ liệu khách hàng.
- **Đề xuất:** tạo bộ fixture ẩn danh cùng cấu trúc cột (tên và MST giả, giá thay đổi), cập nhật `.expected.json`, bỏ dữ liệu thật khỏi git (và cân nhắc dọn lịch sử nếu repo từng bị chia sẻ).
- **Công sức:** M.

### 22. `quote-import.tsx` dài 2.187 dòng; không lazy-load trang

- **Bằng chứng (đã xác minh):** `web/src/pages/quote-import.tsx` chứa khoảng 15 component (`DraftCard` hơn 400 dòng, các dialog, trình xem file). `ai-settings.tsx` 772 dòng, `setup.tsx` 852 dòng. `App.tsx` import tĩnh mọi trang, không dùng `React.lazy` (bundle khoảng 660 KB theo `TODO.md`).
- **Đề xuất:** tách `quote-import` thành thư mục (`components/`, `hooks/`, `types.ts`), và `React.lazy` cho các trang nặng (`setup`, `admin`, `quote-import`).
- **Công sức:** M.

---

## P3: dọn dẹp và cải thiện nhỏ

### 23. Phụ thuộc không dùng, nhiều chỗ ép kiểu `as never`

- **Bằng chứng (đã xác minh):** `pino-http` có trong `api/package.json` nhưng không được import ở đâu, nên API không có access log theo từng yêu cầu. `@tanstack/react-table` có trong `web/package.json` nhưng `DataTable` tự viết. Có 15 chỗ `as never`, `as any` hoặc `as unknown as` trong `api/src` (không tính test), ví dụ `confirmDraft(payload as never, …)` trong `routes/quotes.ts`.
- **Đề xuất:** dùng `pino-http` để có access log (hữu ích khi điều tra giới hạn tần suất, mục 1) hoặc gỡ ra; gỡ `@tanstack/react-table` nếu không định dùng; thay các ép kiểu bằng kiểu đúng.
- **Công sức:** S.

### 24. Quy tắc máy thổi khí viết cứng trong bộ ghép hàng

- **Bằng chứng (đã xác minh):** `api/src/services/match.ts` có `isBlowerLine`, `powerKw`, `isBodyProduct`, tiền tố `THAN` cho riêng máy thổi khí.
- **Tác động:** quy tắc ghép theo từng ngành hàng phải sửa code mỗi lần thêm; khó kiểm thử độc lập.
- **Đề xuất:** tách thành module quy tắc riêng với bảng cấu hình (mẫu nhận diện, cách ghép mã), hoặc ít nhất đưa vào một file có test riêng.
- **Công sức:** M.

### 25. Triển khai: Caddy, systemd, Docker, tài liệu lệch nhau, thiếu backup định kỳ

- **Bằng chứng (đã xác minh):**
  - `deploy/Caddyfile.tmpl` không bật nén (`encode zstd gzip`).
  - `deploy/systemd/*.service` không có hardening (`NoNewPrivileges`, `ProtectSystem=strict` kèm `ReadWritePaths`, `PrivateTmp`, `MemoryMax`).
  - `API_DOMAIN` viết cứng trong `deploy/deploy.sh:10` và `install.sh`.
  - `docs/deploy-backend.md` đã lệch script: unit parser trong tài liệu dùng `Environment=INTERNAL_KEY=…`, còn script dùng `EnvironmentFile=` chung với API.
  - `docker-compose.yml:41` đặt mặc định `TAX_LOOKUP_ENABLED=false` (khác mặc định bật của API), không truyền biến Casso và `OCR_*`. `parser/Dockerfile` dùng `python:3.11-slim` không có `libgl1` nên OCR sẽ tự tắt trong container.
  - Chỉ có sao lưu DB khi chạy `install.sh` hoặc `update.sh`, không có cron sao lưu và không có bản sao ngoài máy chủ. Không thấy cấu hình xoay log hay giám sát.
- **Đề xuất:** thêm `encode`, hardening cho systemd, tham số hóa domain API, cập nhật hoặc thay `docs/deploy-backend.md` bằng một tài liệu duy nhất, thêm cron sao lưu (`sqlite3 .backup` hoặc `better-sqlite3`) kèm đẩy ra nơi khác, sửa Dockerfile parser.
- **Công sức:** M.

### 26. Dọn file upload hằng đêm: cần chốt chính sách và ghi rõ

- **Bằng chứng (đã xác minh):** `api/src/services/upload-cleanup.ts` xóa mọi file trong `uploads/quotes` lúc 00:00 GMT+7 mỗi ngày. Sau đó `GET /quotes/file/:hash` trả 404 "File gốc không còn trên đĩa". README cũ còn hướng dẫn sao lưu thư mục upload, mâu thuẫn với việc xóa hằng đêm.
- **Tác động:** không xem lại được file gốc của báo giá cũ, dù bản ghi báo giá và dòng hàng vẫn còn. Đây có thể là chủ ý về quyền riêng tư, nhưng chưa được ghi ở đâu ngoài code.
- **Đề xuất:** chốt chính sách (giữ N ngày, hoặc giữ vô thời hạn với báo giá đã xác nhận), cho cấu hình qua biến môi trường, và ghi vào README (README mới đã ghi hành vi hiện tại).
- **Công sức:** S.

### 27. Tài liệu cũ và các mục `TODO.md` đã xong hoặc còn dở

Trạng thái `TODO.md` (ngày 19/11/2026) so với code hiện tại:

| Mục cũ | Hiện trạng |
|---|---|
| 1. `tsc` sinh file `.js` vào `web/src` | Đã xong: `tsconfig.json` có `noEmit`, không còn file `.js` trong `web/src`. |
| 2. Combobox chỉ nạp 200 bản ghi | Xong một phần: màn nhập báo giá dùng `/options`, chi tiết hóa đơn vẫn 200 (mục 10 ở trên). |
| 3. `.gitignore` | Đã xong. Phần dữ liệu thật vẫn còn (mục 21). |
| 4. Gợi ý giá gần nhất | Chưa làm: web chưa gọi `/history/last-price`. |
| 5. "Xác nhận tất cả" chuyển trang | Chưa làm (mục 5 ở trên). |
| 6. Lọc hóa đơn theo ngày và khách | Chưa làm ở giao diện; API đã có (mục 13). |
| 7. Cảnh báo xuất trùng ở danh sách | Chưa làm. |
| 8. Kiểm tra trùng MST/mã khi rời ô | Chưa làm. |
| 9. `source = 'TAX_LOOKUP'` | Cần xác minh lại; tra MST đa nguồn đã có (README mục 7.5). |
| 10. Tạo nhanh sản phẩm | Đã có `NewProductDialog`. |
| 11. Xem trước Excel gốc | Đã có (`/quotes/preview`, `/quotes/view`). |
| 12. LLM fallback | Vẫn là khung rỗng (mục 19). |
| 13. Chạy thử Docker | Chưa rõ; compose đã sửa được vài thứ (mục 25). |
| 14. E2E cho wizard | Chưa làm. |
| 15. TanStack Table | Chưa dùng (mục 23). |
| 16. Tách bundle | Chưa làm (mục 22). |
| 17. Tìm kiếm trang Lịch sử báo giá | Chưa làm: `quotes.tsx` chưa có ô tìm kiếm. |
| 18. Bổ sung test API | Một phần: đã có test mới cho thuế, nguồn MST; các ca liệt kê vẫn chưa đủ. |

**Đề xuất:** thay `TODO.md` bằng danh sách rút gọn lấy từ tài liệu này sau khi bạn review, hoặc chuyển các mục sang trình theo dõi issue. Cập nhật `docs/deploy-backend.md` (mục 25) và số liệu kiểm thử trong README (đã cập nhật).

---

## Đề xuất thứ tự thực hiện

1. **Đợt 1 (bảo mật và độ ổn định, khoảng 1 đến 2 ngày):** mục 1, 2, 3, 4, 17, 19. Phần lớn là thay đổi nhỏ.
2. **Đợt 2 (đúng đắn nghiệp vụ):** mục 5, 6, 8, 9, 10, 11, 12, 13. Mục 7 cần bạn quyết định chính sách trước.
3. **Đợt 3 (nền tảng):** mục 20, 21 (CI và fixture ẩn danh) làm trước, sau đó 14, 15, 16, 22, 25.
4. **Khi rảnh:** mục 18, 23, 24, 26, 27.

## Những điểm cần bạn quyết định

- Phân quyền báo giá và file gốc giữa các kế toán (mục 7).
- Quy tắc làm tròn tiền và VAT, nên hỏi kế toán và phần mềm hóa đơn nhận file (mục 8).
- Thời gian giữ file báo giá gốc (mục 26).
- Có cần bảng tra MST hằng đêm không, và nếu cần thì làm mới bao lâu một lần (mục 12).
- Có định mở dịch vụ ra công khai (Vercel và domain thật) trước khi xử lý các mục P0 hay không.

## Những gì đang tốt (để giữ)

- Tách rõ api (duy nhất ghi DB) và parser (không đụng DB), giao tiếp bằng khóa nội bộ.
- Phiên đăng nhập làm khá kỹ: refresh token xoay vòng, phát hiện dùng lại, chỉ lưu hash, cookie `httpOnly` và `SameSite=Strict`, khóa tài khoản khi sai nhiều lần.
- Kiểm tra đầu vào bằng zod ở các route, truy vấn tham số hóa, tên file lưu theo hash, nhật ký thao tác.
- Migration SQL tuần tự có bảng theo dõi, tiền lưu số nguyên.
- Bộ test API và parser phủ nhiều ca nghiệp vụ (đối chiếu hàng, thuế từng dòng, ghi nhớ theo công ty, nguồn MST, phân quyền).
- Script deploy idempotent, không ghi đè `.env` và dữ liệu.
