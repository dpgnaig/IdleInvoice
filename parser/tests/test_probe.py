"""Test endpoint /probe: báo file có phải PDF scan (cần OCR) hay không."""
from __future__ import annotations

import io
import pathlib

import pytest
from fastapi.testclient import TestClient

from app import main as main_module

FIX = pathlib.Path(__file__).parent / "fixtures"
HEADERS = {"X-Internal-Key": "test-key"}

# PDF tối thiểu một trang trắng, không có text layer (giống PDF scan khi chưa có ảnh)
BLANK_PDF = (
    b"%PDF-1.4\n"
    b"1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    b"2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n"
    b"trailer<</Root 1 0 R/Size 4>>\n%%EOF\n"
)


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setattr(main_module, "INTERNAL_KEY", "test-key")
    return TestClient(main_module.app)


def _probe(client, name: str, data: bytes, headers=HEADERS):
    return client.post("/probe", files={"file": (name, io.BytesIO(data))}, headers=headers)


def test_probe_requires_internal_key(client):
    r = _probe(client, "quote.pdf", BLANK_PDF, headers={})
    assert r.status_code == 401


def test_probe_wrong_key(client):
    r = _probe(client, "quote.pdf", BLANK_PDF, headers={"X-Internal-Key": "sai"})
    assert r.status_code == 401


def test_probe_empty_file(client):
    r = _probe(client, "quote.pdf", b"")
    assert r.status_code == 400


def test_probe_pdf_with_text_layer_is_not_scanned(client):
    data = (FIX / "111126_QM-ARK_NA-BGM.pdf").read_bytes()
    r = _probe(client, "quote.pdf", data)
    assert r.status_code == 200
    assert r.json()["scanned"] is False


def test_probe_excel_is_never_scanned(client):
    data = (FIX / "BG-6_26-Asia.xls").read_bytes()
    r = _probe(client, "BG-6_26-Asia.xls", data)
    assert r.status_code == 200
    assert r.json()["scanned"] is False


def test_probe_pdf_without_text_is_scanned(client):
    r = _probe(client, "scan.pdf", BLANK_PDF)
    assert r.status_code == 200
    assert r.json()["scanned"] is True


def test_probe_unreadable_pdf_is_left_to_parse(client):
    r = _probe(client, "broken.pdf", b"not a pdf at all")
    assert r.status_code == 200
    assert r.json()["scanned"] is False


def test_probe_reports_ocr_unavailable_when_disabled(client, monkeypatch):
    monkeypatch.setattr(main_module.ocr, "OCR_ENABLED", False)
    r = _probe(client, "scan.pdf", BLANK_PDF)
    assert r.status_code == 200
    assert r.json() == {"scanned": True, "ocr_available": False}


def test_probe_reports_ocr_unavailable_when_package_missing(client, monkeypatch):
    monkeypatch.setattr(main_module.ocr, "OCR_ENABLED", True)
    monkeypatch.setattr(main_module.importlib.util, "find_spec", lambda name: None)
    r = _probe(client, "scan.pdf", BLANK_PDF)
    assert r.json()["ocr_available"] is False


def test_probe_reports_ocr_available(client, monkeypatch):
    monkeypatch.setattr(main_module.ocr, "OCR_ENABLED", True)
    monkeypatch.setattr(main_module.importlib.util, "find_spec", lambda name: object())
    r = _probe(client, "scan.pdf", BLANK_PDF)
    assert r.json() == {"scanned": True, "ocr_available": True}
