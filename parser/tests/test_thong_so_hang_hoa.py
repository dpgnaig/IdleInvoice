"""Báo giá Word có cột tên hàng ghi "THÔNG SỐ HÀNG HÓA" và dòng tổng "(Đã bao gồm thuế VAT)".

Dựng file .docx tại chỗ, không commit dữ liệu khách hàng thật.
"""
from __future__ import annotations

import io

import pytest
from docx import Document

from app.docx_parser import DocxTableParser
from app.text_utils import classify_total

HEADER = ["STT", "THÔNG SỐ HÀNG HÓA", "ĐV", "SL", "ĐƠN GIÁ", "THÀNH TIỀN"]
ROWS = [
    ["1", "BƠM CHÌM Hãng SX: Evergush - Đài Loan Model: EA", "Cái", "9", "3,300,000", "29,700,000"],
    ["2", "PHAO ĐIỆN", "Cái", "6", "280,000", "1,680,000"],
    ["", "Tổng tiền hàng trước thuế", "", "", "", "31,380,000"],
    ["", "Thuế VAT 8%", "", "", "", "2,510,400"],
    ["", "Tổng giá trị sau thuế", "", "", "", "33,890,400"],
]
PARAS = [
    "Mã số thuế: 0107644303",
    "Tổng giá trị Hợp đồng: 33.890.400 VNĐ (Đã bao gồm thuế VAT)",
]


def _build() -> bytes:
    doc = Document()
    for p in PARAS:
        doc.add_paragraph(p)
    table = doc.add_table(rows=1, cols=len(HEADER))
    for i, h in enumerate(HEADER):
        table.rows[0].cells[i].text = h
    for row in ROWS:
        cells = table.add_row().cells
        for i, v in enumerate(row):
            cells[i].text = v
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def test_header_thong_so_hang_hoa_doc_duoc_bang_hang():
    pq = DocxTableParser().parse(_build(), "hd.docx")
    assert len(pq.lines) == 2
    assert pq.lines[0].qty == 9
    assert pq.lines[1].qty == 6


def test_tong_da_bao_gom_thue_khong_bi_tinh_la_tien_thue():
    pq = DocxTableParser().parse(_build(), "hd.docx")
    assert pq.declared_vat != 33890400


@pytest.mark.parametrize(
    "label,expected",
    [
        ("Tổng giá trị Hợp đồng (Đã bao gồm thuế VAT)", "total"),
        ("Tổng giá trị đã bao gồm VAT", "total"),
        ("Giá chưa bao gồm thuế", "subtotal"),
        ("Thuế VAT 8%", "vat"),
    ],
)
def test_classify_total_bao_gom_thue(label, expected):
    assert classify_total(label) == expected
