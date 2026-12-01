# IdleInvoice (QuoteFlow)

Công cụ nội bộ cho kế toán: nhận báo giá (PDF, Excel, Word) từ nhà cung cấp, đọc ra khách hàng và các dòng hàng, đối chiếu với danh mục khách hàng và sản phẩm, soạn hóa đơn nháp rồi xuất file Excel đúng mẫu `TempLaploHD_CA2.xlsx` để nhập vào phần mềm hóa đơn.

> Đã biết nhưng chưa sửa: xem [`IMPROVEMENTS.md`](IMPROVEMENTS.md). `TODO.md` ghi trạng thái từ 19/11/2026 và đã cũ.

## Mục lục

1. [Tính năng](#1-tính-năng)
2. [Kiến trúc](#2-kiến-trúc)
3. [Cấu trúc thư mục](#3-cấu-trúc-thư-mục)
4. [Yêu cầu](#4-yêu-cầu)
5. [Chạy môi trường dev](#5-chạy-môi-trường-dev)
6. [Cấu hình (`.env`)](#6-cấu-hình-env)
7. [Luồng nghiệp vụ](#7-luồng-nghiệp-vụ)
8. [Vai trò và phân quyền](#8-vai-trò-và-phân-quyền)
9. [API](#9-api)
10. [Dữ liệu và tác vụ định kỳ](#10-dữ-liệu-và-tác-vụ-định-kỳ)
11. [Bảo mật](#11-bảo-mật)
12. [Triển khai](#12-triển-khai)
13. [Sao lưu và khôi phục](#13-sao-lưu-và-khôi-phục)
14. [Kiểm thử](#14-kiểm-thử)
15. [Tài liệu khác](#15-tài-liệu-khác)

---

## 1. Tính năng

| Nhóm | Nội dung |
|---|---|
| Nhập báo giá | Tải tối đa 50 file mỗi lần (mỗi file ≤ 10 MB): `.pdf`, `.xlsx`, `.xls`, `.doc`, `.docx`. PDF scan được OCR. Có xem trước file gốc (PDF, Word, Excel) cạnh bản nháp để đối chiếu. |
| Đối chiếu | Khách hàng theo MST, tên đã nhớ, khớp mờ. Hàng hóa theo model, alias của công ty, mã hàng, tên. Có rapidfuzz và AI (tùy chọn) làm gợi ý. |
| Thuế suất | Lấy từ báo giá trước (thuế riêng từng dòng hoặc thuế chung). Báo giá không cho biết thì tra thuế đã lưu theo công ty + model, rồi tới lịch sử bán. |
| Tra cứu MST | Tra song song nhiều nguồn (Casso, VietQR, doanhnghiep.vn), hiển thị mỗi nguồn một tab, lưu kết quả từng nguồn vào DB để dùng lại. |
| Hóa đơn | Hóa đơn nháp sinh từ báo giá hoặc tạo tay, cảnh báo xuất trùng, xuất Excel hàng loạt theo mẫu có sẵn. |
| Danh mục | Khách hàng, sản phẩm, lịch sử bán (import Excel), xuất danh mục ra Excel. |
| Quản trị | Người dùng (duyệt, khóa, đổi vai trò, đặt lại mật khẩu), nhật ký thao tác, cấu hình nhà cung cấp AI, đồng bộ và import/export bảng tra MST. |
| Khác | Wizard thiết lập lần đầu, đổi giao diện (bảng màu, sáng/tối), command palette. |

## 2. Kiến trúc

```
Trình duyệt ──▶ web (React + Vite)
                  │  /api/*  (Vercel rewrite hoặc Vite proxy)
                  ▼
              api (Express + SQLite) ──X-Internal-Key──▶ parser (FastAPI)
                  │                                          pdfplumber, openpyxl, xlrd,
                  │                                          python-docx, olefile,
                  ▼                                          rapidfuzz, rapidocr
          data/app.db + uploads/
```

- **api** là dịch vụ duy nhất đọc và ghi SQLite. Parser chỉ nhận file và trả JSON, không đụng vào DB.
- **parser** chỉ nghe ở `127.0.0.1:8001` (systemd) hoặc mạng nội bộ (Docker). API gọi nó với header `X-Internal-Key`.
- **web** luôn gọi đường dẫn tương đối `/api/...` (`baseURL: '/api'`). Khi deploy, Vercel rewrite `/api/*` sang domain backend (`web/vercel.json`), nên trình duyệt coi API là cùng origin và cookie `SameSite=Strict` hoạt động.
- Xác thực: access token JWT 15 phút (giữ trong bộ nhớ trình duyệt) và refresh token 7 ngày trong cookie `httpOnly`, `SameSite=Strict`, `Secure` ở production, path `/api/auth`. Refresh token được xoay vòng mỗi lần dùng. Dùng lại token cũ sẽ thu hồi toàn bộ phiên của người dùng đó. DB chỉ lưu hash của refresh token.

Công nghệ chính:

| Phần | Công nghệ |
|---|---|
| web | React 18, Vite 6, TypeScript, Tailwind, Radix Slot, TanStack Query, react-hook-form + zod, axios, framer-motion, docx-preview, @js-preview/excel |
| api | Node 20+, Express 4, TypeScript (ESM), better-sqlite3 + Drizzle ORM, zod, argon2id, JWT, helmet, pino, exceljs, multer |
| parser | Python 3.11+, FastAPI, pdfplumber, openpyxl, xlrd, python-docx, olefile, rapidfuzz, rapidocr-onnxruntime |
| Kiểm thử | vitest + supertest (api), pytest (parser), Playwright (e2e) |

## 3. Cấu trúc thư mục

```
api/
  src/db/            schema Drizzle + migrations SQL (0001..0006, ghi vào bảng __migrations)
  src/routes/        auth, setup, customers, products, quotes, invoices, sales-history,
                     history, export-catalog, admin, ai-providers
  src/services/      quotes (draft, confirm, thuế), match (ghép khách/hàng), tax-lookup (+registry, sync),
                     parser-client, ai*, fuzzy-enrich, invoice-export, excel-import, quote-jobs,
                     upload-cleanup, tokens
  src/test/          vitest
parser/
  app/               main (FastAPI), pdf_parser, excel_parser, docx_parser, doc_reader,
                     table_reader (lõi đọc bảng), text_utils, fuzzy, ocr, ocr_parser, converter
  tests/             pytest + fixtures
web/
  src/pages/         dashboard, customers, products, quote-import, quotes, quote-detail,
                     sales-history, invoices, invoice-detail, admin, ai-settings, setup, login, register
  src/components/    layout (sidebar, header, command palette), ui (dialog, combobox, data-table, ...)
  src/lib/           api client (axios + refresh), endpoints.ts (toàn bộ route API), auth, theme
  vercel.json        rewrite /api/* sang backend
deploy/              script deploy Ubuntu (install.sh, deploy.sh, update.sh, package.ps1, systemd, Caddy)
docs/                deploy-backend.md (hướng dẫn deploy thủ công VPS 1 GB)
scripts/             dev-all, test-dev, pack
e2e/                 Playwright
tools/               script hỗ trợ debug parser (inspect_*.py, try_parser.py, smoke.mjs)
sample/              file báo giá mẫu (một phần không nằm trong git)
TempLaploHD_CA2.xlsx file mẫu xuất Excel hóa đơn (bắt buộc có khi chạy API)
```

## 4. Yêu cầu

| Thành phần | Phiên bản |
|---|---|
| Node.js | ≥ 20 (Dockerfile dùng 22) |
| Python | ≥ 3.11 |
| Docker | ≥ 24 (nếu chạy bằng container) |
| Ubuntu server | libgl1 và libglib2.0-0 để OCR chạy (script deploy đã cài) |

## 5. Chạy môi trường dev

**Một lệnh (Windows PowerShell):** tạo `parser/.venv`, cài dependency khi thiếu, mở mỗi service trong một cửa sổ riêng.

```powershell
.\scripts\dev-all.ps1              # parser :8001 + api :3000 + web :5173
.\scripts\dev-all.ps1 -Install     # cài lại dependency
.\scripts\dev-all.ps1 -Seed        # thêm dữ liệu mẫu (admin@example.com / Admin12345)
.\scripts\dev-all.ps1 -NoWeb       # bỏ một service: -NoApi, -NoParser
```

Script đặt sẵn các biến dev (`JWT_*_SECRET`, `INTERNAL_KEY`, `PARSER_URL`, `CORS_ORIGIN`, `PORT`, `DATABASE_PATH`, `REGISTRATION_MODE=open`). Biến đã có trong môi trường được giữ nguyên. Từ cmd dùng `scripts\dev-all.cmd`.

**Thủ công, ba terminal:**

```bash
# 1. parser
cd parser && python -m venv .venv
.venv\Scripts\activate            # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
set INTERNAL_KEY=local-internal-key   # macOS/Linux: export INTERNAL_KEY=...
uvicorn app.main:app --reload --port 8001

# 2. api (INTERNAL_KEY phải trùng parser; xem mục 6 cho các biến bắt buộc)
cd api && npm ci && npm run dev       # http://localhost:3000

# 3. web
cd web && npm ci && npm run dev       # http://localhost:5173, proxy /api -> localhost:3000
```

Đổi đích proxy của web bằng `VITE_API_TARGET`. Trên máy này Vite nghe ở `[::1]`, dùng `localhost` thay vì `127.0.0.1`.

**Lần đầu mở web:** ứng dụng chuyển tới `/setup`: tạo tài khoản admin, import danh mục khách hàng và sản phẩm từ Excel, tùy chọn import lịch sử hóa đơn. Hoàn tất wizard thì mọi `/api/setup/*` trả 403 vĩnh viễn.

**Dữ liệu mẫu** (không dùng cho production): `cd api && DATABASE_PATH=./data/dev.db npm run seed`.

File `.doc` (Word 97-2003) và `.xls` được parser đọc bằng Python thuần, không cần LibreOffice.

## 6. Cấu hình (`.env`)

API đọc `api/.env`, nếu không có thì `.env` ở gốc repo. Biến đã đặt trong môi trường luôn thắng giá trị trong file. Mẫu đầy đủ: [`.env.example`](.env.example). Không commit `.env`.

**Bắt buộc**

| Biến | Ghi chú |
|---|---|
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | ≥ 32 ký tự, khác nhau. Khóa mã hóa API key của nhà cung cấp AI cũng suy ra từ `JWT_ACCESS_SECRET`. |
| `INTERNAL_KEY` | ≥ 8 ký tự, dùng chung giữa api và parser. |

**API**

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `NODE_ENV` | `development` | `production` bật cookie `Secure`, tắt log pretty. |
| `PORT` | `3000` | |
| `DATABASE_PATH` | `./data/app.db` | |
| `UPLOAD_DIR` | `./uploads` | Nơi lưu file báo giá gốc. |
| `PARSER_URL` | `http://localhost:8001` | |
| `CORS_ORIGIN` | `http://localhost:5173` | Nhiều origin cách nhau bằng dấu phẩy. |
| `REGISTRATION_MODE` | `approval` | `open`, `approval` (admin duyệt), `closed`. |
| `SERVE_WEB` | trống | `true` để API phục vụ `public/` (Docker dùng). |
| `LOG_LEVEL` | `info` | |
| `LOGIN_RATE_MAX`, `AUTH_RATE_MAX` | `10`, `30` | Số lần mỗi 15 phút cho đăng nhập và các route `/auth`. |
| `INVOICE_TEMPLATE_PATH` | tự tìm | Đường dẫn file mẫu xuất Excel. Mặc định tìm `TempLaploHD_CA2.xlsx` ở thư mục chạy rồi ở thư mục cha. |

**Tra cứu MST**

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `TAX_LOOKUP_ENABLED` | bật | `false` tắt tra cứu ra ngoài. Lưu ý `docker-compose.yml` đặt mặc định `false`. |
| `CASSO_APP_ID`, `CASSO_APP_SECRET` | trống | Có cả hai thì bật nguồn Casso (scope `idkit:business:read`). |
| `DNV_API_KEY` | trống | Có thì bật nguồn doanhnghiep.vn. |
| `TAX_LOOKUP_URL` | trống | Thay toàn bộ nguồn trên bằng một dịch vụ riêng (`GET ?taxCode=` trả `{name, address}`). |
| `AUTO_ADD_CUSTOMER` | `true` | `false`: MST tra được nhưng chưa có trong danh mục thì chỉ gợi ý trên màn hình. |
| `TAX_SYNC_ENABLED` | `true` | Bật cron tra VietQR cho các MST trong danh mục lúc 20:00 GMT+7. |
| `TAX_SYNC_DELAY_MS` | `3000` | Nghỉ giữa hai lần gọi của cron. |

Hướng dẫn thêm biến trên server Ubuntu: [`deploy/HUONG-DAN-ENV-UBUNTU.md`](deploy/HUONG-DAN-ENV-UBUNTU.md).

**AI (tùy chọn):** `AI_ATTEMPT_TIMEOUT_MS` (10000), `AI_BULK_DEADLINE_MS` (20000), `AI_LINES_DEADLINE_MS` (20000), `AI_LINE_CONCURRENCY` (3), `AI_MAX_TOKENS` (800), `AI_TRANSIENT_COOLDOWN_MS` (30000), `AI_PERMANENT_COOLDOWN_MS` (600000). Nhà cung cấp, model và API key không nằm trong env mà cấu hình trong web tại **Quản trị → AI Agent**.

**Parser:** `INTERNAL_KEY`, `MAX_FILE_MB` (10), `OCR_ENABLED` (true), `OCR_MAX_PAGES` (12), `OCR_DPI` (144). `LLM_FALLBACK_ENABLED` hiện chỉ thêm một cảnh báo, chưa gọi model nào.

## 7. Luồng nghiệp vụ

### 7.1 Nhập báo giá

API nhận file, trả `jobId` ngay rồi xử lý nền trong cùng tiến trình. Giao diện poll `GET /api/quotes/jobs/:id` và hiện tiến trình từng file qua các bước:

`parsing` → `ocr` (chỉ PDF scan) → `matching` → `fuzzy` → `ai` (nếu bật) → `tax_lookup` → `done`

Job lưu trong bộ nhớ và hết hạn sau 30 phút. Restart API thì job đang chạy mất.

Parser đọc ra: tên và MST người mua, số và ngày báo giá, các dòng hàng (tên, ĐVT, SL, đơn giá, thành tiền, model, hãng, xuất xứ, thông số), tổng khai báo (trước thuế, VAT, sau thuế), thuế chung và thuế từng dòng, điều khoản. Các bước đáng chú ý:

- Dò header bảng theo từ khóa, gộp dòng phụ vào `spec_text`. Trang không có đường kẻ thì đọc từ text.
- PDF tách số tiền thành hai mảnh (`21,600,000` thành `2 1,600,000`) được ghép lại khi SL × đơn giá khớp số đã ghép.
- Thuế từng dòng: đọc từ dòng thuế dạng `VAT 8% (mục 1; 2; 3)`. Nếu báo giá chỉ ghi `VAT 8% = 4.331.200` và `VAT 10% = 480.000` mà không liệt kê mục, parser tìm tập dòng có tổng thành tiền × mức thuế bằng đúng số VAT đó. Chỉ gán khi có đúng một nghiệm.
- Đối chiếu tổng dòng với tổng khai báo, sinh cảnh báo khi lệch.

### 7.2 Đối chiếu khách hàng

1. MST trùng danh mục.
2. MST hợp lệ (≥ 10 số) nhưng chưa có trong danh mục: coi là khách mới, không đoán theo tên. Bước tra MST ở dưới sẽ lấy tên và địa chỉ chính thức.
3. Tên đã nhớ (`customer_aliases`).
4. Khớp mờ theo tên rút gọn. Tự chọn khi đủ chắc (điểm ≥ 0,85, hoặc ≥ 0,7 và hơn ứng viên thứ hai ≥ 0,15), ngược lại trả danh sách ứng viên.

### 7.3 Đối chiếu hàng hóa

Theo thứ tự ưu tiên, model là khóa chính:

1. Model trùng khít mã hàng (đúng dạng viết, bỏ khoảng trắng và hoa/thường).
2. Model giống mã sau khi bỏ dấu (`HD-270` với `HD270`): đưa ra làm ứng viên để người dùng chọn.
3. Model đã ghi nhớ cho đúng công ty này (`product_aliases`).
4. Máy thổi khí: model + công suất kW, hoặc model là thân máy.
5. Mã bắt đầu bằng model, mã chứa model, rồi tên hàng.

Nhiều mã cùng khớp thì trả `candidate`, ưu tiên mã khách từng mua. Sau bước tất định có rapidfuzz và AI (nếu bật) bổ sung gợi ý.

### 7.4 Thuế suất từng dòng

1. Thuế riêng của dòng ghi trong báo giá.
2. Nếu không dòng nào có thuế riêng và báo giá có một thuế chung chuẩn (0, 5, 8, 10%): dùng thuế chung đó. Nếu thuế đã lưu hoặc lịch sử bán khác thì chỉ hiện cảnh báo.
3. Báo giá không cho biết thuế của dòng: lấy thuế đã lưu theo công ty + model (khi xác nhận với "ghi nhớ").
4. Không có thì lấy thuế trong `sales_history` theo mã hàng (khách này trước, rồi khách khác).
5. Không tra được gì: 8%.

Mỗi dòng của bản nháp có trường `taxSource` (`line`, `alias`, `history_customer`, `history_any`, `default`).

### 7.5 Tra cứu MST

Khi MST có trong file (hoặc lấy từ khách đã khớp) mà chưa có trong danh mục, API gọi tất cả nguồn đang bật song song: Casso (nếu có khóa), VietQR (luôn bật), doanhnghiep.vn (nếu có khóa). Thẻ "Tra cứu MST từ API" ở màn hình nhập báo giá hiển thị mỗi nguồn một tab, chấm màu cho biết có dữ liệu, lỗi hay không có MST đó, và đối chiếu tên với khách đã chọn.

- Kết quả từng nguồn được lưu vào `tax_registry_sources` (mỗi cặp MST + nguồn một dòng). Nguồn ưu tiên cao nhất có dữ liệu mới còn được ghi vào `tax_registry` (mỗi MST một dòng).
- Nguồn đang lỗi (429, timeout) thì tab hiện dữ liệu đã lưu lần trước kèm giờ lưu.
- Kết quả được cache 10 phút khi không nguồn nào lỗi.
- `GET /api/customers/tax-registry/:taxCode` trả bản ghi đã lưu mà không gọi ra ngoài.

### 7.6 AI (tùy chọn)

Báo giá luôn được đọc bằng bộ phân tích tất định. Khi admin bật nhà cung cấp AI trong **Quản trị → AI Agent**, AI bổ sung hai việc: chuẩn hóa tên công ty và đoán MST khi file thiếu, tách tên/hãng/model/mô tả từ ô thông số và chọn mã hàng trong danh sách ứng viên. Hỗ trợ Gemini, OpenRouter, OpenAI Compatible và Anthropic. Provider chạy lần lượt theo thứ tự (kéo thả để đổi), lỗi thì tạm ngắt. API key mã hóa AES-256-GCM trong DB và không bao giờ trả lại trình duyệt. Cấu hình có thể sao lưu thành file JSON mã hóa bằng mật khẩu.

AI chỉ là gợi ý: không ghi đè MST đọc được từ file, và mã hàng AI chọn phải nằm trong danh sách ứng viên. **Khi bật AI, nội dung báo giá (tên công ty, thông số kỹ thuật) được gửi tới nhà cung cấp model.**

### 7.7 Xác nhận và hóa đơn

`POST /api/quotes/confirm` lưu báo giá và một hóa đơn nháp trong một transaction. Số báo giá lấy từ người dùng, từ file, hoặc tự sinh `BG-YYYYMMDD-NNN`; số trùng bị từ chối (409). Với từng dòng có thể chọn "ghi nhớ": lưu (công ty, model) → sản phẩm kèm thuế suất vào `product_aliases`. Mọi cảnh báo (lệch tổng, báo giá hết hạn, trùng số, nguy cơ bán trùng trong 30 ngày, lệch giá so với lần trước) hiện trước khi xác nhận và không chặn.

### 7.8 Xuất Excel

`POST /api/invoices/export {ids}` nạp `TempLaploHD_CA2.xlsx`, xóa dữ liệu mẫu ở cột A đến R, ghi dữ liệu vào đó, giữ nguyên header, định dạng, ô gộp và bảng chú giải ở cột S:T. Mỗi dòng hàng lặp đủ thông tin khách, giữa hai hóa đơn có một dòng trống, thuế ghi dạng chữ (`8%`, `KCT`, `KKKNT`). File tải về là bản đã điền, file mẫu không bị sửa. Hóa đơn đã xuất chuyển trạng thái `exported` và bị khóa sửa (409).

## 8. Vai trò và phân quyền

| Vai trò | Quyền |
|---|---|
| `accountant` | Nhập báo giá, quản lý khách hàng, sản phẩm, lịch sử bán, hóa đơn **của chính mình** (admin thấy tất cả). Không xóa được khách hàng, sản phẩm, lịch sử bán. |
| `admin` | Toàn bộ quyền trên, thêm: xóa danh mục, import lịch sử bán, `/api/admin/*` (người dùng, nhật ký, cấu hình AI, bảng tra MST). |

Đăng ký mới có vai trò `accountant`, trạng thái `pending` (mode `approval`) hoặc `active` (mode `open`). Sai mật khẩu 5 lần thì khóa tài khoản 15 phút. Mật khẩu ≥ 8 ký tự, có chữ và số, băm argon2id.

## 9. API

Mọi route nằm dưới `/api`. Trừ `/auth/*`, `/setup/*` và `/health`, tất cả cần header `Authorization: Bearer <access token>` và setup đã hoàn tất (nếu chưa thì trả 428). Danh sách phân trang nhận `page`, `pageSize` (tối đa 200), `search`, `sort`. Danh sách đầy đủ route phía client nằm ở [`web/src/lib/endpoints.ts`](web/src/lib/endpoints.ts).

| Prefix | Nội dung |
|---|---|
| `/auth` | register, login, refresh, logout, me, change-password |
| `/setup` | status, admin, import preview/commit (danh mục, lịch sử), complete |
| `/customers`, `/products` | CRUD, `/options` (danh sách rút gọn), `customers/lookup-tax`, `customers/tax-registry/:taxCode`, xóa chỉ admin |
| `/quotes` | parse (tải lên, trả jobId), jobs/:id, confirm, danh sách, chi tiết, file/preview/view (xem file gốc), delete, delete-batch |
| `/invoices` | CRUD, ids, duplicate-check, export |
| `/sales-history` | CRUD, import Excel (admin) |
| `/history/last-price` | giá lần bán gần nhất theo khách và mã hàng |
| `/export/customers.xlsx`, `/export/products.xlsx` | xuất danh mục |
| `/admin` | users, audit-logs, tax-registry (sync, export, import), ai-providers |
| `/health` | kiểm tra sống |

Parser (nội bộ, cần `X-Internal-Key`): `/health`, `/parse`, `/probe`, `/preview`, `/convert`, `/match/customers`, `/match/products`.

## 10. Dữ liệu và tác vụ định kỳ

Bảng: `users`, `refresh_tokens`, `app_settings`, `customers`, `customer_aliases`, `products`, `product_aliases` (theo công ty, có `tax_rate`, `tax_rate_code`), `quote_files`, `quotes`, `invoices`, `invoice_lines`, `sales_history`, `audit_logs`, `ai_providers`, `tax_registry`, `tax_registry_sources`. Tiền lưu số nguyên VND, số lượng là số thực, thời gian là chuỗi ISO. Migration SQL nằm ở `api/src/db/migrations`, chạy tự động khi API khởi động.

Tác vụ chạy trong tiến trình API:

| Tác vụ | Lịch | Việc làm |
|---|---|---|
| Dọn upload | 00:00 GMT+7 mỗi đêm (hẹn giờ khi API khởi động) | **Xóa toàn bộ** file báo giá gốc trong `uploads/quotes`. Sau đó không xem lại được file gốc của báo giá cũ, dữ liệu đã đọc vẫn còn trong DB. |
| Đồng bộ bảng tra MST | 20:00 GMT+7 mỗi ngày | Tra VietQR lần lượt từng MST trong danh mục (nghỉ `TAX_SYNC_DELAY_MS` giữa các lần), lưu vào `tax_registry`. Admin có thể chạy tay. |
| Dọn refresh token hết hạn | khi khởi động | |

## 11. Bảo mật

Đã có: helmet, CORS theo danh sách, argon2id, khóa tài khoản sau nhiều lần sai, giới hạn tần suất (600 yêu cầu/phút toàn API, 30 và 10 mỗi 15 phút cho `/auth` và đăng nhập), refresh token xoay vòng có phát hiện dùng lại, zod kiểm tra đầu vào, câu lệnh SQL tham số hóa, tên file lưu theo hash, nhật ký thao tác, API key AI mã hóa trong DB. Các điểm còn thiếu được liệt kê trong [`IMPROVEMENTS.md`](IMPROVEMENTS.md) (đáng chú ý nhất: cấu hình `trust proxy` và cửa sổ thiết lập ban đầu).

## 12. Triển khai

### A. Ubuntu + systemd + Caddy (đang dùng), web trên Vercel

Chạy trên máy Windows: `deploy\package.ps1` (build API, đóng gói vào `deploy/out`). Chép gói lên server rồi:

```bash
bash install.sh app.example.com          # chạy trên server, lần đầu hoặc cập nhật
# hoặc từ máy local:
bash deploy/out/deploy.sh user@IP https://app.example.com [key.pem]   # cài lần đầu
bash deploy/out/update.sh user@IP [key.pem]                            # cập nhật nhanh
```

- Tham số của `install.sh` là địa chỉ web gọi API (`CORS_ORIGIN`); tự thêm `https://` nếu thiếu. Domain API (Caddy) đang cố định trong script (`API_DOMAIN`).
- Code nằm ở `/opt/idleinvoice` (`api/`, `parser/`), chạy bằng hai service `idleinvoice-api` và `idleinvoice-parser` dưới user `www-data`; Caddy tự xin và gia hạn HTTPS. Cả hai service đọc `/opt/idleinvoice/api/.env`.
- Script không ghi đè `.env`, `data/`, `uploads/`. `update.sh` và `install.sh` sao lưu `data/app.db` vào `data/backup/` (giữ 5 bản) trước khi chạy migration.
- Gói deploy gồm cả `TempLaploHD_CA2.xlsx` và các migration; script ép LF cho `.sh`, `.service`, `Caddyfile`.
- Máy 1 GB RAM: cần swap 4 GB (script tự tạo), build ở máy local.
- Phía Vercel: sửa domain backend trong `web/vercel.json` rồi push.

Chi tiết từng bước thủ công: [`docs/deploy-backend.md`](docs/deploy-backend.md). Thêm biến `.env` mới trên server: [`deploy/HUONG-DAN-ENV-UBUNTU.md`](deploy/HUONG-DAN-ENV-UBUNTU.md).

### B. Docker Compose

```bash
cp .env.example .env      # đổi ba secret
docker compose up -d --build
docker compose logs -f api
```

Truy cập `http://localhost:3000`. Image api build nhiều tầng (web, api, runtime) và chạy bằng user `node`. Compose hiện chưa truyền các biến Casso và `OCR_*`; thêm vào `environment` của service tương ứng nếu cần. File mẫu xuất Excel đã được `COPY` vào image nên không cần đặt `INVOICE_TEMPLATE_PATH`. `docker compose down` giữ dữ liệu, `docker compose down -v` xóa cả volume.

### Build tay

```bash
cd api && npm run build          # tsc -> dist/ + chép migrations
cd web && npm run build          # -> web/dist
mkdir -p api/public && cp -r web/dist/. api/public/
cd api && SERVE_WEB=true NODE_ENV=production node dist/index.js
```

## 13. Sao lưu và khôi phục

SQLite chạy chế độ WAL, không copy nóng file `.db`.

**Máy Ubuntu (systemd):** dừng API rồi copy `data/app.db` (script `update.sh` đã làm việc này), hoặc dùng `better-sqlite3` `db.backup()` khi đang chạy:

```bash
cd /opt/idleinvoice/api
sudo -u www-data node -e "
const D=require('better-sqlite3');
new D('./data/app.db',{readonly:true}).backup('./data/backup-manual.db').then(()=>console.log('ok'));"
```

**Docker:**

```bash
docker compose exec api node -e "
const D=require('better-sqlite3');
new D('/data/app.db',{readonly:true}).backup('/data/backup-'+new Date().toISOString().slice(0,10)+'.db').then(()=>console.log('ok'));"
docker compose cp api:/data/backup-2026-01-01.db ./backup.db
```

Khôi phục: dừng API, thay `app.db`, xóa `app.db-wal` và `app.db-shm`, chạy lại. Giữ riêng một bản `.env` (chứa các secret JWT): mất file này thì mọi người dùng bị đăng xuất và API key AI đã lưu không giải mã được.

## 14. Kiểm thử

```bash
./scripts/test-dev.sh                 # parser + api (typecheck, vitest) + web (typecheck, build)
./scripts/test-dev.sh --e2e           # thêm Playwright (cần ba service đang chạy)
./scripts/test-dev.sh --only api      # parser | api | web | e2e
```

Từ Windows dùng `scripts\test-dev.cmd`. Chạy lẻ:

```bash
cd parser && python -m pytest -q      # 138 test
cd api && npm test                    # 134 test
cd web && npx tsc --noEmit            # web chưa có test đơn vị
cd e2e && npm ci && npx playwright install chromium && BASE_URL=http://localhost:5173 npx playwright test
```

Lưu ý khi chạy trên máy mới: một số test cần file báo giá mẫu đặt trong `sample/` (không đầy đủ trong git vì chứa dữ liệu thật). Thiếu file thì 16 test parser và 1 test `setup.test.ts` báo lỗi; có thể trỏ thư mục khác bằng `IDLEINVOICE_SAMPLE_DIR`. Khi chạy e2e nhiều lần, đặt `LOGIN_RATE_MAX=200` cho API để không chạm giới hạn đăng nhập.

## 15. Tài liệu khác

| File | Nội dung |
|---|---|
| [`IMPROVEMENTS.md`](IMPROVEMENTS.md) | Các điểm cần cải thiện, xếp theo mức ưu tiên, kèm bằng chứng trong code. |
| [`deploy/HUONG-DAN-ENV-UBUNTU.md`](deploy/HUONG-DAN-ENV-UBUNTU.md) | Thêm biến `.env` mới trên Ubuntu. |
| [`docs/deploy-backend.md`](docs/deploy-backend.md) | Deploy thủ công lên VPS 1 core / 1 GB. |
| [`prompt_web_lap_hoa_don_v2.md`](prompt_web_lap_hoa_don_v2.md) | Đặc tả ban đầu của hệ thống. |
| [`TODO.md`](TODO.md) | Danh sách việc cũ (19/11/2026), nhiều mục đã xong hoặc đổi hướng. |
