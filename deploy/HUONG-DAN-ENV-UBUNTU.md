# Thêm biến môi trường (.env) mới trên Ubuntu

Áp dụng cho server đã cài bằng `deploy.sh` / `install.sh` (code ở `/opt/idleinvoice`, chạy bằng systemd).

## 1. Cần biết trước

- File cấu hình là **`/opt/idleinvoice/api/.env`**. Cả hai service `idleinvoice-api` và `idleinvoice-parser` đều đọc file này (`EnvironmentFile=` trong `/etc/systemd/system/*.service`).
- `install.sh`, `deploy.sh` và `update.sh` đều **không ghi đè** `.env` đã có (chạy lại `bash install.sh DOMAIN` cũng vậy; nếu DOMAIN khác `CORS_ORIGIN` trong `.env` thì script chỉ cảnh báo). Biến mới do bản code mới thêm vào sẽ **không tự xuất hiện**, phải thêm tay theo hướng dẫn này.
- File thuộc user `www-data`, quyền `600`, nên mọi thao tác đọc/sửa đều cần `sudo`.
- Sửa `.env` xong **phải restart service** thì biến mới có hiệu lực.
- Quy tắc của systemd `EnvironmentFile`:
  - Mỗi dòng dạng `TEN=giatri`, không có dấu cách quanh dấu `=`, không viết `export`.
  - Dòng chú thích bắt đầu bằng `#`. **Không** viết chú thích cuối dòng (`TEN=giatri # ghi chú` sẽ làm ghi chú thành một phần của giá trị).
  - Giá trị có dấu cách hoặc ký tự đặc biệt thì đặt trong dấu nháy kép: `TEN="gia tri"`.

## 2. Các biến mới

Tất cả đều **tùy chọn**. Không thêm thì hệ thống vẫn chạy với giá trị mặc định.

| Biến | Mặc định | Tác dụng |
|---|---|---|
| `CASSO_APP_ID` | trống | App ID của Casso. Phải có **cả** `CASSO_APP_ID` và `CASSO_APP_SECRET` thì mới bật Casso. |
| `CASSO_APP_SECRET` | trống | App Secret của Casso. |
| `DNV_API_KEY` | trống | Khóa doanhnghiep.vn (dạng `dnv_...`). Có khóa thì bật nguồn doanhnghiep.vn. |
| `TAX_LOOKUP_ENABLED` | bật | `false` = tắt hẳn tra cứu MST ra ngoài (chỉ dùng danh mục khách hàng). |
| `TAX_LOOKUP_URL` | trống | Thay **toàn bộ** các nguồn trên bằng một dịch vụ riêng (gọi `URL?taxCode=...`, trả `{name, address}`). Chỉ đặt khi thật sự cần. |
| `AUTO_ADD_CUSTOMER` | `true` | `false` = MST tra được nhưng chưa có trong DSKH thì chỉ gợi ý trên màn hình, không tự thêm. |
| `TAX_SYNC_ENABLED` | `true` | `false` = tắt cron tra VietQR cho các MST trong DSKH lúc 20:00 (GMT+7). |
| `TAX_SYNC_DELAY_MS` | `3000` | Thời gian nghỉ giữa hai lần gọi của cron (ms). |
| `INVOICE_TEMPLATE_PATH` | `/opt/idleinvoice/api/TempLaploHD_CA2.xlsx` | Đường dẫn file mẫu xuất Excel. Gói deploy đã có sẵn file này, thường không cần đặt. |

Thứ tự tra MST khi không đặt `TAX_LOOKUP_URL`: tất cả nguồn đang bật được gọi song song (Casso nếu có khóa, VietQR luôn bật, doanhnghiep.vn nếu có khóa). Màn hình nhập báo giá hiển thị mỗi nguồn thành một tab.

Casso: tạo App tại <https://open.casso.vn/api-tra-cuu-mst> với scope `idkit:business:read`. Giới hạn lấy token là 30 lần/phút.

## 3. Cách thêm biến

### Cách A: sửa tay bằng nano (nên dùng cho khóa bí mật)

```bash
sudo nano /opt/idleinvoice/api/.env
```

Thêm vào cuối file, ví dụ:

```
CASSO_APP_ID=abc123
CASSO_APP_SECRET=xxxxxxxxxxxxxxxx
DNV_API_KEY=dnv_xxxxxxxxxxxxxxxx
AUTO_ADD_CUSTOMER=true
```

Lưu bằng `Ctrl+O`, Enter, rồi thoát bằng `Ctrl+X`.

### Cách B: dùng lệnh (thêm hoặc cập nhật, chạy lại nhiều lần không bị trùng dòng)

```bash
ENV_FILE=/opt/idleinvoice/api/.env
set_env() { sudo sed -i "/^$1=/d" "$ENV_FILE"; echo "$1=$2" | sudo tee -a "$ENV_FILE" >/dev/null; }

set_env TAX_LOOKUP_ENABLED true
set_env AUTO_ADD_CUSTOMER true
set_env TAX_SYNC_ENABLED true
```

Với khóa bí mật không nên gõ thẳng trong lệnh, vì giá trị sẽ nằm trong lịch sử shell (`~/.bash_history`). Dùng cách A, hoặc nhập ẩn:

```bash
read -rsp "CASSO_APP_SECRET: " V; echo; set_env CASSO_APP_SECRET "$V"; unset V
```

## 4. Áp dụng

```bash
sudo systemctl restart idleinvoice-api
```

Các biến tra MST chỉ do API dùng, không cần restart parser. Chỉ restart cả hai khi sửa `INTERNAL_KEY` (parser cũng đọc biến này):

```bash
sudo systemctl restart idleinvoice-parser idleinvoice-api
```

## 5. Kiểm tra

Xem service chạy bình thường:

```bash
systemctl is-active idleinvoice-api idleinvoice-parser
sudo journalctl -u idleinvoice-api -n 50 --no-pager
```

Xem biến đã được nạp vào tiến trình chưa (chỉ in tên biến, không in giá trị bí mật):

```bash
PID=$(systemctl show -p MainPID --value idleinvoice-api)
sudo tr '\0' '\n' < /proc/$PID/environ | grep -oE '^(CASSO_APP_ID|CASSO_APP_SECRET|DNV_API_KEY|TAX_LOOKUP_ENABLED|TAX_LOOKUP_URL|AUTO_ADD_CUSTOMER|TAX_SYNC_ENABLED|INVOICE_TEMPLATE_PATH)='
```

Kiểm tra trên giao diện: nhập một báo giá có MST, thẻ "Tra cứu MST từ API" phải có tab của từng nguồn đã bật (Casso, VietQR, doanhnghiep.vn). Nguồn nào thiếu khóa sẽ không có tab.

## 6. Lỗi thường gặp

| Hiện tượng | Nguyên nhân và cách xử lý |
|---|---|
| Service không lên sau khi sửa `.env` | Xem `journalctl -u idleinvoice-api -n 50`. Thường do dòng sai cú pháp (có dấu cách quanh `=`, thiếu nháy khi giá trị có dấu cách). |
| Đã thêm khóa nhưng không thấy tab Casso | Thiếu một trong hai `CASSO_APP_ID` / `CASSO_APP_SECRET`, hoặc chưa restart `idleinvoice-api`. |
| Tab Casso báo "khóa không hợp lệ hoặc thiếu scope" | App Casso chưa có scope `idkit:business:read`, hoặc sai App ID/Secret. |
| Tab báo lỗi giới hạn lượt gọi (429) | Nguồn bên ngoài đang chặn. Thử lại sau ít phút. Nếu nguồn đó từng tra được MST này, tab hiển thị dữ liệu đã lưu kèm giờ lưu. |
| Xuất Excel báo không tìm thấy file mẫu | Thiếu `/opt/idleinvoice/api/TempLaploHD_CA2.xlsx`. Chạy lại `deploy/package.ps1` rồi `update.sh`, hoặc đặt `INVOICE_TEMPLATE_PATH` đúng đường dẫn. |
| `Permission denied` khi đọc `.env` | Cần `sudo`. Đừng đổi chủ sở hữu hay quyền của file (`www-data`, `600`). |

## 7. Sao lưu `.env`

`.env` chứa `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `INTERNAL_KEY`. Mất file này mà sinh lại thì mọi người dùng bị đăng xuất. Nên giữ một bản sao ngoài server (không đưa vào git):

```bash
sudo cp /opt/idleinvoice/api/.env /root/idleinvoice.env.bak && sudo chmod 600 /root/idleinvoice.env.bak
```
