-- Migration 0004: ghi nhớ model theo từng công ty (khách hàng).
-- Trước đây alias_text là UNIQUE toàn cục nên model đã nhớ ở công ty này sẽ tự điền cho mọi công ty khác.
-- Bảng cũ không biết alias thuộc công ty nào nên được giữ lại dưới tên product_aliases_legacy (không còn dùng).
ALTER TABLE product_aliases RENAME TO product_aliases_legacy;

CREATE TABLE product_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  alias_text TEXT NOT NULL,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  UNIQUE (customer_id, alias_text)
);

CREATE INDEX IF NOT EXISTS idx_product_aliases_customer ON product_aliases(customer_id);
