-- Migration 0006: ghi nho thue suat cung voi san pham theo tung cong ty.
-- tax_rate: thue suat so (0.08); tax_rate_code: 'KCT' | 'KKKNT'. NULL = chua ghi nho thue suat.
ALTER TABLE product_aliases ADD COLUMN tax_rate REAL;
ALTER TABLE product_aliases ADD COLUMN tax_rate_code TEXT;