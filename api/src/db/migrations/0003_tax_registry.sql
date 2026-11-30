-- Migration 0003: lưu thông tin đăng ký doanh nghiệp đã tra cứu theo MST
-- source: doanhnghiep.vn | vietqr | custom
CREATE TABLE IF NOT EXISTS tax_registry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  tax_code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  short_name TEXT NOT NULL DEFAULT '',
  international_name TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tax_registry_fetched ON tax_registry(fetched_at);
