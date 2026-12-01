import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupTestEnv } from './helpers.js';

const env = setupTestEnv();
const { getDb, getRawDb, closeDb } = await import('../db/index.js');
const { rememberedTaxOf, buildDraft, confirmDraft } = await import('../services/quotes.js');

getDb();
const raw = getRawDb();
let custA = 0;
let custB = 0;
let prod = 0;
let userId = 0;

const now = new Date().toISOString();
const history = (tax: string, code: string, rate: number, date: string) =>
  raw
    .prepare(
      `INSERT INTO sales_history (created_at, updated_at, invoice_no, invoice_date, customer_tax_code, product_code, product_name, unit, qty, unit_price, tax_rate)
       VALUES (?, ?, 'HD1', ?, ?, ?, 'x', 'Cái', 1, 1000, ?)`,
    )
    .run(now, now, date, tax, code, rate);

beforeAll(() => {
  const addCustomer = (tax: string, name: string) =>
    Number(
      raw
        .prepare(
          `INSERT INTO customers (created_at, updated_at, tax_code, name, address, email, buyer_name, id_card, bank_account, budget_unit_code, source)
           VALUES (?, ?, ?, ?, '', '', '', '', '', '', 'MANUAL')`,
        )
        .run(now, now, tax, name).lastInsertRowid,
    );
  custA = addCustomer('0100000011', 'Cong ty A');
  custB = addCustomer('0100000012', 'Cong ty B');
  prod = Number(
    raw
      .prepare('INSERT INTO products (created_at, updated_at, code, name, unit) VALUES (?, ?, ?, ?, ?)')
      .run(now, now, 'TAX-1', 'Hang thue', 'Cái').lastInsertRowid,
  );
  userId = Number(
    raw
      .prepare(
        `INSERT INTO users (created_at, updated_at, email, password_hash, full_name, role, status)
         VALUES (?, ?, 'u@t.vn', 'x', 'U', 'admin', 'active')`,
      )
      .run(now, now).lastInsertRowid,
  );
});

afterAll(() => {
  closeDb();
  env.cleanup();
});

describe('rememberedTaxOf', () => {
  it('ưu tiên lịch sử của chính khách, rồi mới tới khách khác', () => {
    history('0100000012', 'TAX-1', 0.1, '2026-01-01');
    history('0100000011', 'TAX-1', 0.08, '2026-02-01');
    expect(rememberedTaxOf(custA, '0100000011', prod, 'TAX-1', 'MODEL-T1')).toEqual({ rate: 0.08, source: 'history_customer' });
    // khách chưa mua mã này -> lấy lần bán gần nhất của khách khác
    expect(rememberedTaxOf(null, '0100000099', prod, 'TAX-1', '')).toEqual({ rate: 0.08, source: 'history_any' });
    expect(rememberedTaxOf(null, null, prod, 'KHONG-CO', '')).toBeNull();
  });
});

describe('ghi nhớ sản phẩm theo công ty kèm thuế suất', () => {
  it('confirm với rememberAlias lưu thuế suất và lần sau ưu tiên hơn lịch sử bán', () => {
    confirmDraft(
      {
        quoteNo: 'BG-TAX-1',
        quoteDate: null,
        customerId: custA,
        fileHash: 'h-tax-1',
        declaredSubtotal: null,
        declaredVat: null,
        declaredTotal: null,
        validityDays: null,
        lines: [{ productId: prod, qty: 1, unitPrice: 1000, taxRate: 0.1, rememberAlias: true, aliasText: 'MODEL-T1' }],
      },
      userId,
      null,
    );
    const row = raw.prepare('SELECT tax_rate, tax_rate_code FROM product_aliases WHERE customer_id = ?').get(custA) as {
      tax_rate: number | null;
      tax_rate_code: string | null;
    };
    expect(row).toEqual({ tax_rate: 0.1, tax_rate_code: null });
    expect(rememberedTaxOf(custA, '0100000011', prod, 'TAX-1', 'MODEL-T1')).toEqual({ rate: 0.1, source: 'alias' });
    // công ty khác không bị ảnh hưởng
    expect(rememberedTaxOf(custB, '0100000012', prod, 'TAX-1', 'MODEL-T2')?.source).toBe('history_customer');
  });

  it('lưu KCT/KKKNT bằng tax_rate_code', () => {
    confirmDraft(
      {
        quoteNo: 'BG-TAX-2',
        quoteDate: null,
        customerId: custB,
        fileHash: 'h-tax-2',
        declaredSubtotal: null,
        declaredVat: null,
        declaredTotal: null,
        validityDays: null,
        lines: [{ productId: prod, qty: 1, unitPrice: 1000, taxRate: 'KCT', rememberAlias: true, aliasText: 'MODEL-T2' }],
      },
      userId,
      null,
    );
    expect(rememberedTaxOf(custB, '0100000012', prod, 'TAX-1', 'MODEL-T2')).toEqual({ rate: 'KCT', source: 'alias' });
  });
});

describe('buildDraft: ghi nhớ theo công ty + model trước, lịch sử bán sau', () => {
  const parsed = (taxRate: number | null, model: string, lineTax: number | null = null) =>
    ({
      buyer_name: 'Cong ty A',
      buyer_name_confidence: 'high',
      buyer_tax_code: '0100000011',
      buyer_tax_code_confidence: 'high',
      quote_no: '',
      quote_no_confidence: 'low',
      quote_date: '',
      quote_date_confidence: 'low',
      sender_name: '',
      receiver_name: '',
      lines: [{ line_no: 1, name: 'Hang thue', unit: 'Cái', qty: 1, unit_price: 1000, amount: 1000, model, brand: '', origin: '', spec_text: '', item_no: '1', tax_rate: lineTax, confidence: 'high' }],
      declared_subtotal: 1000,
      declared_vat: null,
      declared_total: null,
      tax_rate: taxRate,
      payment_terms: '',
      validity_days: null,
      warnings: [],
    }) as never;

  it('báo giá có thuế chung chuẩn -> dùng thuế báo giá, thuế đã lưu chỉ để cảnh báo khi khác', () => {
    const d = buildDraft(parsed(0.08, 'MODEL-T1'), 'x.pdf', 'h-b1');
    expect(d.lines[0]!.taxRate).toBe(0.08);
    expect(d.lines[0]!.taxSource).toBe('default');
    expect(d.warnings.some((w) => w.includes('khác thuế đã dùng trước đây'))).toBe(true);
  });

  it('báo giá không có thuế: đúng model đã lưu cho công ty -> dùng thuế đã lưu', () => {
    const d = buildDraft(parsed(null, 'MODEL-T1'), 'x.pdf', 'h-b2');
    expect(d.lines[0]!.taxRate).toBe(0.1);
    expect(d.lines[0]!.taxSource).toBe('alias');
  });

  it('báo giá không có thuế và model chưa lưu -> dùng thuế ở sales-history theo mã hàng', () => {
    const d = buildDraft(parsed(0.0816, 'TAX-1'), 'x.pdf', 'h-b3');
    expect(d.lines[0]!.taxRate).toBe(0.08);
    expect(d.lines[0]!.taxSource).toBe('history_customer');
  });

  it('báo giá không có thuế và không tra được gì -> thuế mặc định 8%', () => {
    const d = buildDraft(parsed(null, 'KHONG-CO-MA'), 'x.pdf', 'h-b5');
    expect(d.lines[0]!.taxRate).toBe(0.08);
  });
  it('dòng có thuế riêng trong báo giá luôn được giữ', () => {
    const d = buildDraft(parsed(0.0816, 'MODEL-T1', 0.05), 'x.pdf', 'h-b4');
    expect(d.lines[0]!.taxRate).toBe(0.05);
    expect(d.lines[0]!.taxSource).toBe('line');
  });
});