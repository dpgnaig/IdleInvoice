"""Thuế suất suy từ số tiền VAT từng mức + ghép lại thành tiền bị PDF tách ô."""
from __future__ import annotations

from app import table_reader as tr
from app.models import ParsedQuote, QuoteLine


def _line(no: str, amount: int) -> QuoteLine:
    return QuoteLine(line_no=1, name=f"h{no}", qty=1, unit_price=amount, amount=amount, item_no=no)


def test_suy_thue_suat_tu_so_tien_vat():
    pq = ParsedQuote(lines=[_line("1", 1_860_000), _line("2", 25_700_000), _line("3.1", 9_800_000), _line("3.2", 4_800_000), _line("4", 11_480_000), _line("5", 5_300_000)])
    tr.apply_line_taxes(pq, "THUẾ VAT 8% | 4.331.200\nTHUẾ VAT 10% | 480.000")
    assert [l.tax_rate for l in pq.lines] == [0.08, 0.08, 0.08, 0.10, 0.08, 0.08]


def test_khong_suy_khi_nhieu_nghiem():
    # Hai dòng cùng 4.800.000: không biết dòng nào chịu 10% -> để nguyên
    pq = ParsedQuote(lines=[_line("1", 4_800_000), _line("2", 4_800_000), _line("3", 10_000_000)])
    tr.apply_line_taxes(pq, "THUẾ VAT 8% | 1.184.000\nTHUẾ VAT 10% | 480.000")
    assert all(l.tax_rate is None for l in pq.lines)


def test_khong_suy_khi_tong_khong_khop():
    pq = ParsedQuote(lines=[_line("1", 1_000_000), _line("2", 2_000_000)])
    tr.apply_line_taxes(pq, "THUẾ VAT 8% | 999.999\nTHUẾ VAT 10% | 100.000")
    assert all(l.tax_rate is None for l in pq.lines)


def test_ghep_thanh_tien_bi_tach_o():
    raw = "5 MÁY KHUẤY CHÌM Cái 1 21,600,000 2 1,600,000"
    assert tr._repair_split_amount(raw) == "5 MÁY KHUẤY CHÌM Cái 1 21,600,000 21,600,000"
    lines, _ = tr.lines_from_text(raw + "\nModel: EFM-05T")
    assert len(lines) == 1
    l = lines[0]
    assert (l.qty, l.unit_price, l.amount, l.unit, l.model) == (1.0, 21_600_000, 21_600_000, "Cái", "EFM-05T")


def test_khong_ghep_khi_dong_hop_le():
    raw = "1 MÁY BƠM Cái 2 1,000,000 2,000,000"
    assert tr._repair_split_amount(raw) == raw
