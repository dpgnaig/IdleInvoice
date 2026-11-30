"""Đọc báo giá/hợp đồng từ PDF scan: OCR -> các dòng văn bản -> ParsedQuote."""
from __future__ import annotations

import re

from . import ocr
from . import table_reader as tr
from . import text_utils as tu
from .models import ParsedQuote, QuoteLine

OCR_WARNING = (
    "Nội dung đọc bằng OCR từ PDF scan, có thể thiếu dấu hoặc sai ký tự: "
    "kiểm tra lại tên hàng, số lượng và đơn giá"
)

_MONEY_CELL = re.compile(r"^\d{1,3}(?:[.,]\d{3})+$")
_QTY_CELL = re.compile(r"^\d{1,4}(?:[.,]\d{1,2})?$")
_NO_CELL = re.compile(r"^\d{1,3}[.)]?$")
_PARTY_HEAD = re.compile(r"^ben\s*(mua|ban)\s*\|?\s*:")
_ARTICLE_HEAD = re.compile(r"^dieu\s*\d+")
_CONTRACT_NO = re.compile(r"^s[oôố6]\s*[:\-]\s*([A-Za-z0-9][\w\-/. ]{2,40})$", re.I)
_TAX_CODE = re.compile(r"\d{10}(?:\s*[-–]\s*\d{3})?")
_CONTRACT_NO_SCAN_LINES = 15


def _item_row(cells: list[str]) -> QuoteLine | None:
    """Dòng hàng = hai ô tiền cuối (đơn giá, thành tiền) + tên.

    OCR hay làm rơi ô nhỏ trong bảng (STT, ĐVT, SL) nên các ô này là tùy chọn;
    SL thiếu được suy ra từ thành tiền / đơn giá.
    """
    if len(cells) < 3 or not (_MONEY_CELL.match(cells[-1]) and _MONEY_CELL.match(cells[-2])):
        return None
    rest = list(cells[:-2])
    qty_raw = ""
    if len(rest) >= 2 and _QTY_CELL.match(rest[-1]):
        qty_raw = rest.pop()
    item_no = ""
    if len(rest) >= 2 and _NO_CELL.match(rest[0]):
        item_no = rest.pop(0).rstrip(".)")
    unit = ""
    if len(rest) >= 2 and len(rest[-1]) <= 12 and not re.search(r"\d", rest[-1]):
        unit = rest.pop()
    name = " ".join(rest).strip()
    if not re.search(r"[^\W\d_]{2}", name):
        return None

    price = tu.parse_money(cells[-2])
    amount = tu.parse_money(cells[-1])
    qty = tu.parse_qty(qty_raw) if qty_raw else None
    if qty is None and price and amount and amount % price == 0:
        qty = float(amount // price)
    model, brand, origin = tu.extract_model_brand_origin(name)
    return QuoteLine(
        line_no=0,
        name=name,
        unit=unit,
        qty=qty,
        unit_price=price,
        amount=amount,
        model=model,
        brand=brand,
        origin=origin,
        item_no=item_no,
        confidence="medium",
    )


def lines_from_ocr(raw_lines: list[str]) -> tuple[list[QuoteLine], list[tuple[str, int]]]:
    lines: list[QuoteLine] = []
    totals: list[tuple[str, int]] = []
    current: QuoteLine | None = None
    for raw in raw_lines:
        # Sau bảng hàng, điều khoản kế tiếp của hợp đồng không còn là dòng hàng/tổng tiền.
        if lines and _ARTICLE_HEAD.match(tu.norm(raw)):
            break
        cells = [c.strip() for c in raw.split("|") if c.strip()]
        line = _item_row(cells)
        if line is not None:
            line.line_no = len(lines) + 1
            lines.append(line)
            current = line
            continue
        kind = tu.classify_total(raw)
        if kind:
            amount = tu.last_money_in_row([raw])
            if amount is not None:
                totals.append((kind, amount))
                current = None
                continue
        if current is not None:
            model, brand, origin = tu.extract_model_brand_origin(raw)
            if model and not current.model:
                current.model = model
            if brand and not current.brand:
                current.brand = brand
            if origin and not current.origin:
                current.origin = origin
            current.spec_text = (current.spec_text + "\n" + raw.strip()).strip()
    return lines, totals


def _apply_contract_meta(raw_lines: list[str], pq: ParsedQuote) -> None:
    """Hợp đồng mua bán: Bên mua = khách hàng; số hợp đồng nằm ở đầu văn bản."""
    section = ""
    found_tax = False
    for raw in raw_lines:
        n = tu.norm(raw)
        head = _PARTY_HEAD.match(n)
        if head:
            section = head.group(1)
            if section == "mua" and not pq.buyer_name and ":" in raw:
                name = raw.split(":", 1)[1].split("|")[0].strip(" .,;-")
                if name:
                    pq.buyer_name = name
                    pq.buyer_name_confidence = "medium"
            continue
        if _ARTICLE_HEAD.match(n):
            section = ""
        if section == "mua" and not found_tax and ("ma so thue" in n or "mst" in n):
            m = _TAX_CODE.search(raw)
            if m:
                pq.buyer_tax_code = re.sub(r"\s+", "", m.group(0))
                pq.buyer_tax_code_confidence = "medium"
                found_tax = True

    if not pq.quote_no:
        for raw in raw_lines[:_CONTRACT_NO_SCAN_LINES]:
            m = _CONTRACT_NO.match(raw.strip())
            if m:
                pq.quote_no = re.sub(r"\s+", "", m.group(1))
                pq.quote_no_confidence = "medium"
                break


def _reconcile_vat(pq: ParsedQuote) -> None:
    """OCR hay đọc sai vài chữ số của VAT; tổng − tạm tính đáng tin hơn khi khớp thuế suất."""
    sub, vat, total = pq.declared_subtotal, pq.declared_vat, pq.declared_total
    if not (sub and vat and total) or sub + vat == total:
        return
    implied = total - sub
    if pq.tax_rate and abs(implied - round(sub * pq.tax_rate)) <= max(1000, sub * 0.0005):
        pq.warnings.append(
            f"VAT đọc từ OCR ({vat:,.0f}) không khớp tạm tính + VAT = tổng; "
            f"dùng tổng − tạm tính = {implied:,.0f}"
        )
        pq.declared_vat = implied


def parse_ocr_lines(raw_lines: list[str], truncated: bool = False) -> ParsedQuote:
    pq = ParsedQuote()
    text = "\n".join(raw_lines)
    tr.extract_meta(text, pq)
    if pq.quote_date:
        pq.quote_date_confidence = "medium"
    if pq.buyer_tax_code:
        pq.buyer_tax_code_confidence = "medium"
    _apply_contract_meta(raw_lines, pq)

    pq.lines, totals = lines_from_ocr(raw_lines)
    tr.apply_totals(totals, pq)

    rate = tu.extract_tax_rate(text)
    if rate is not None and rate > 0:
        pq.tax_rate = rate
    tr.apply_line_taxes(pq, text)
    _reconcile_vat(pq)

    pq.warnings.append(OCR_WARNING)
    if truncated:
        pq.warnings.append(f"Chỉ OCR {ocr.OCR_MAX_PAGES} trang đầu của file")
    if not pq.lines:
        pq.warnings.append("Không trích được bảng hàng hóa từ PDF")
    return tr.finalize(pq)


def parse_scanned(data: bytes) -> ParsedQuote | None:
    """OCR PDF scan và bóc thông tin. None nếu OCR không khả dụng hoặc không đọc ra chữ."""
    result = ocr.ocr_pdf(data)
    if result is None:
        return None
    pages, truncated = result
    raw_lines = [line for page in pages for line in page]
    if len("".join(raw_lines).strip()) < 40:
        return None
    return parse_ocr_lines(raw_lines, truncated)
