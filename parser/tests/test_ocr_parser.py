"""OCR PDF scan: gom dòng, bỏ chân trang, bóc dòng hàng từ văn bản OCR (không cần cài engine OCR)."""
from __future__ import annotations

from app import ocr, ocr_parser

# Trích từ kết quả OCR thật của hợp đồng scan "HD Quang Minh": mất dấu, rơi ô STT/ĐVT/SL.
SAMPLE = [
    "HQP DONG MUA BAN",
    "S6: 1507 /ASIA-QUANGMINH",
    "Hom nay, ngay 16thang07 nam 2026, Chung toigom co:",
    "BEN MUA | : CONG TY TNHH PHAT TRIEN CONG NGHE VA MOI TRUONG A DONG",
    "Ma so thué | :0302204296",
    "BEN BAN : CONG TY TNHH XAY DUNG VA THUONG MAI QUANG MINH",
    "Ma so thue | :0101397217",
    "Dieu 1. DOI TUONG VA GIA CA",
    "Chung loai - Thong so ky thuat | D.vi | SL",
    "TT | (VND) | (VND)",
    "ONG PHAN PHOI KHI | 272 | 1.500.000 | 408.000.000",
    "Hang SX:Jaeger -Dirc",
    "Model:TD90- 2-G1 -1000",
    "DIA PHAN PHOI KHI | cai | 16 | 155.000 | 2.480.000",
    "BOM HOA CHAT | cai | 12 | 13.100.000 | 157.200.000",
    "Hang SX: OBL (Alfa Valvole) -Italia",
    "Model:1M421P1155SVBSMV0M3-003",
    "Vat lieu:",
    "BOM HOA CHAT | cai | 18.000.000 | 108.000.000",
    "BOM HOA CHAT | cai | 13.100.000 | 52.400.000",
    "TONG TRUOC VAT | 728.080.000",
    "THUE VAT 8% | 58.246.400",
    "TONG CONG | 786.326.400",
    "Dieu 2. CHAT LUONG, QUY CACH",
    "Tong cong gia tri phat 20.000.000",
]


def test_dong_hang_va_so_luong_bi_rot():
    pq = ocr_parser.parse_ocr_lines(SAMPLE)
    assert [l.qty for l in pq.lines] == [272, 16, 12, 6, 4]
    assert [l.amount for l in pq.lines] == [408_000_000, 2_480_000, 157_200_000, 108_000_000, 52_400_000]
    assert pq.lines[0].unit == ""
    assert pq.lines[1].unit == "cai"
    assert pq.lines[0].model == "TD90- 2-G1 -1000"
    assert pq.lines[2].model.startswith("1M421P1155")
    assert "Vat lieu" in pq.lines[2].spec_text


def test_tong_va_thue():
    pq = ocr_parser.parse_ocr_lines(SAMPLE)
    assert pq.declared_subtotal == 728_080_000
    assert pq.declared_vat == 58_246_400
    assert pq.declared_total == 786_326_400
    assert pq.tax_rate == 0.08
    # Không có cảnh báo lệch tổng; chỉ có cảnh báo OCR
    assert pq.warnings == [ocr_parser.OCR_WARNING]


def test_thong_tin_hop_dong():
    pq = ocr_parser.parse_ocr_lines(SAMPLE)
    assert pq.buyer_name == "CONG TY TNHH PHAT TRIEN CONG NGHE VA MOI TRUONG A DONG"
    # MST của Bên mua, không phải của Bên bán
    assert pq.buyer_tax_code == "0302204296"
    assert pq.quote_no == "1507/ASIA-QUANGMINH"
    assert pq.quote_date == "2026-07-16"


def test_dung_o_dieu_khoan_sau_bang_hang():
    """Dòng 'Tong cong ...' ở Điều 2 không được tính vào tổng."""
    pq = ocr_parser.parse_ocr_lines(SAMPLE)
    assert pq.declared_total == 786_326_400


def test_vat_doc_sai_duoc_sua_theo_tong():
    """Thực tế OCR đọc VAT 58.246.400 thành 58.248.425 -> suy lại từ tổng − tạm tính."""
    lines = [l.replace("58.246.400", "58.248.425") for l in SAMPLE]
    pq = ocr_parser.parse_ocr_lines(lines)
    assert pq.declared_vat == 58_246_400
    assert any("58,248,425" in w for w in pq.warnings)


def _box(x1, y1, x2, y2):
    return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]]


def test_group_rows_theo_hang_ngang():
    items = [
        (_box(300, 12, 400, 32), "cai", "0.9"),
        (_box(10, 10, 100, 30), "BOM", "0.9"),
        (_box(10, 60, 120, 80), "Hang SX", "0.9"),
    ]
    assert ocr.group_rows(items) == ["BOM | cai", "Hang SX"]


def test_bo_chan_trang_lap_lai():
    pages = [
        ["dong hang 1", "CONG TY TNHH PHAT TRIEN CONG NGHE VA MOI TRUONG A DONG", "Dia chi: 165 Dao Duy Anh, TP.HCM"],
        ["dong hang 2", "CONGTYTNHHPHATTRIENCONGNGHEVAMOITRUONGADONG", "Dja chi:165 Dao Duy Anh, TP.HCM"],
    ]
    assert ocr.drop_repeated_footers(pages) == [["dong hang 1"], ["dong hang 2"]]


def test_pdf_khong_co_chu_tra_none(monkeypatch):
    monkeypatch.setattr(ocr, "ocr_pdf", lambda data: ([[], []], False))
    assert ocr_parser.parse_scanned(b"x") is None
    monkeypatch.setattr(ocr, "ocr_pdf", lambda data: None)
    assert ocr_parser.parse_scanned(b"x") is None
