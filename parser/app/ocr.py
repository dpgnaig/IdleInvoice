"""OCR cho PDF scan bằng RapidOCR (onnxruntime, chạy CPU, không cần cài phần mềm hệ thống)."""
from __future__ import annotations

import difflib
import io
import os
import re
import statistics
import threading

from . import text_utils as tu

OCR_ENABLED = os.environ.get("OCR_ENABLED", "true").lower() == "true"
OCR_MAX_PAGES = int(os.environ.get("OCR_MAX_PAGES", "12"))
OCR_DPI = int(os.environ.get("OCR_DPI", "144"))

FOOTER_TAIL_LINES = 4
FOOTER_MIN_KEY_LEN = 15
FOOTER_SIMILARITY = 0.85

_lock = threading.Lock()
_engine = None
_engine_error = ""


def _get_engine():
    global _engine, _engine_error
    if _engine is not None:
        return _engine
    if _engine_error:
        return None
    try:
        from rapidocr_onnxruntime import RapidOCR

        _engine = RapidOCR()
    except Exception as exc:  # noqa: BLE001 - thiếu thư viện/model: coi như không có OCR
        _engine_error = str(exc)
        return None
    return _engine


def group_rows(items) -> list[str]:
    """Gom các ô chữ OCR cùng hàng ngang thành một dòng, các ô cách nhau bằng " | "."""
    boxes = []
    for box, text, _score in items:
        text = (text or "").strip()
        if not text:
            continue
        top = min(p[1] for p in box)
        bottom = max(p[1] for p in box)
        left = min(p[0] for p in box)
        boxes.append(((top + bottom) / 2, left, bottom - top, text))
    if not boxes:
        return []
    tol = max(6.0, 0.5 * statistics.median(b[2] for b in boxes))
    boxes.sort()
    rows = [[boxes[0]]]
    cy = boxes[0][0]
    for b in boxes[1:]:
        if abs(b[0] - cy) <= tol:
            rows[-1].append(b)
            cy = sum(x[0] for x in rows[-1]) / len(rows[-1])
        else:
            rows.append([b])
            cy = b[0]
    return [" | ".join(b[3] for b in sorted(r, key=lambda b: b[1])) for r in rows]


def _key(line: str) -> str:
    return re.sub(r"[^a-z0-9]", "", tu.norm(line))


def drop_repeated_footers(pages: list[list[str]]) -> list[list[str]]:
    """Bỏ chân trang lặp lại ở nhiều trang (tên công ty, địa chỉ, website...).

    Chỉ xét vài dòng cuối mỗi trang và so gần đúng với dòng cuối của trang khác,
    vì OCR đọc cùng một chân trang ra các chuỗi hơi khác nhau ở mỗi trang.
    """
    if len(pages) < 2:
        return pages
    tails = [[_key(l) for l in p[-FOOTER_TAIL_LINES:]] for p in pages]
    out = []
    for i, page in enumerate(pages):
        drop: set[int] = set()
        for j in range(max(0, len(page) - FOOTER_TAIL_LINES), len(page)):
            k = _key(page[j])
            if len(k) < FOOTER_MIN_KEY_LEN:
                continue
            for o, tail in enumerate(tails):
                if o != i and any(
                    len(t) >= FOOTER_MIN_KEY_LEN
                    and difflib.SequenceMatcher(None, k, t).ratio() >= FOOTER_SIMILARITY
                    for t in tail
                ):
                    drop.add(j)
                    break
        out.append([l for j, l in enumerate(page) if j not in drop])
    return out


def ocr_pdf(data: bytes) -> tuple[list[list[str]], bool] | None:
    """OCR từng trang PDF. Trả (các dòng theo trang, có bị cắt bớt trang không).

    Trả None khi OCR tắt hoặc chưa cài rapidocr-onnxruntime.
    """
    if not OCR_ENABLED:
        return None
    with _lock:
        engine = _get_engine()
        if engine is None:
            return None
        import numpy as np
        import pdfplumber

        pages: list[list[str]] = []
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            total = len(pdf.pages)
            for page in pdf.pages[:OCR_MAX_PAGES]:
                image = page.to_image(resolution=OCR_DPI).original.convert("RGB")
                result, _elapsed = engine(np.array(image))
                pages.append(group_rows(result or []))
    return drop_repeated_footers(pages), total > OCR_MAX_PAGES
