-- Migration 0005: luu ket qua tra MST theo tung nguon (moi cap MST + nguon la mot dong)
CREATE TABLE IF NOT EXISTS tax_registry_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  tax_code TEXT NOT NULL,
  source TEXT NOT NULL,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  short_name TEXT NOT NULL DEFAULT '',
  international_name TEXT NOT NULL DEFAULT '',
  fetched_at TEXT NOT NULL,
  UNIQUE (tax_code, source)
);

CREATE INDEX IF NOT EXISTS idx_tax_registry_sources_tax ON tax_registry_sources(tax_code);

-- Dua du lieu da luu trong tax_registry sang bang moi
INSERT OR IGNORE INTO tax_registry_sources
  (created_at, updated_at, tax_code, source, name, address, status, short_name, international_name, fetched_at)
SELECT created_at, updated_at, tax_code, source, name, address, status, short_name, international_name, fetched_at
FROM tax_registry;