import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { setupTestEnv } from './helpers.js';

const env = setupTestEnv();
const { createApp } = await import('../index.js');
const { getRawDb, closeDb } = await import('../db/index.js');
const { setSetting } = await import('../lib/settings.js');
const { matchProduct, candidatesForAi } = await import('../services/match.js');

const app = createApp();
const raw = getRawDb();
let token = '';
let customerA = 0;
let customerB = 0;
let productA = 0;
let productB = 0;

const MODEL = 'ZZ-ALIAS-9';

const line = (model: string) =>
  ({ line_no: 1, name: '', model, brand: '', origin: '', spec_text: '', unit: '' }) as never;

beforeAll(async () => {
  setSetting('setup_completed', 'true');
  await request(app).post('/api/auth/register').send({
    fullName: 'Kế toán alias',
    email: 'alias@test.vn',
    password: 'Matkhau@12345',
  });
  const login = await request(app)
    .post('/api/auth/login')
    .send({ email: 'alias@test.vn', password: 'Matkhau@12345' });
  token = login.body.accessToken;
  expect(token).toBeTruthy();

  const now = new Date().toISOString();
  const addCustomer = (tax: string, name: string) =>
    Number(
      raw
        .prepare(
          `INSERT INTO customers (created_at, updated_at, tax_code, name, address, email, buyer_name, id_card, bank_account, budget_unit_code, source)
           VALUES (?, ?, ?, ?, '', '', '', '', '', '', 'MANUAL')`,
        )
        .run(now, now, tax, name).lastInsertRowid,
    );
  const addProduct = (code: string, name: string) =>
    Number(
      raw
        .prepare('INSERT INTO products (created_at, updated_at, code, name, unit) VALUES (?, ?, ?, ?, ?)')
        .run(now, now, code, name, 'Cái').lastInsertRowid,
    );
  customerA = addCustomer('0100000001', 'Công ty A');
  customerB = addCustomer('0100000002', 'Công ty B');
  productA = addProduct('QCA-1', 'Hàng của A');
  productB = addProduct('QCB-1', 'Hàng của B');
});

afterAll(() => {
  closeDb();
  env.cleanup();
});

const confirm = (quoteNo: string, customerId: number, productId: number, remember: boolean) =>
  request(app)
    .post('/api/quotes/confirm')
    .set('Authorization', `Bearer ${token}`)
    .send({
      quoteNo,
      quoteDate: null,
      customerId,
      fileHash: `hash-alias-${quoteNo}`,
      declaredSubtotal: null,
      declaredVat: null,
      declaredTotal: null,
      validityDays: null,
      note: '',
      lines: [{ productId, qty: 1, unitPrice: 1000, taxRate: 0.08, rememberAlias: remember, aliasText: MODEL }],
    });

describe('ghi nhớ model theo từng công ty', () => {
  it('model đã nhớ ở công ty A không tự điền cho công ty B', async () => {
    const res = await confirm('BG-ALIAS-A1', customerA, productA, true);
    expect(res.status).toBe(201);

    const forA = matchProduct(line(MODEL), customerA, '0100000001');
    expect(forA.status).toBe('matched');
    expect(forA.productId).toBe(productA);
    expect(forA.method).toBe('alias');

    const forB = matchProduct(line(MODEL), customerB, '0100000002');
    expect(forB.status).toBe('unmatched');
    expect(forB.productId).toBeNull();

    const noCustomer = matchProduct(line(MODEL), null, null);
    expect(noCustomer.status).toBe('unmatched');
  });

  it('mỗi công ty nhớ cùng một model sang hàng hóa riêng của mình', async () => {
    const res = await confirm('BG-ALIAS-B1', customerB, productB, true);
    expect(res.status).toBe(201);

    expect(matchProduct(line(MODEL), customerA, null).productId).toBe(productA);
    expect(matchProduct(line(MODEL), customerB, null).productId).toBe(productB);
  });

  it('chọn lại hàng khác cho cùng model thì cập nhật alias của đúng công ty đó', async () => {
    const res = await confirm('BG-ALIAS-A2', customerA, productB, true);
    expect(res.status).toBe(201);

    expect(matchProduct(line(MODEL), customerA, null).productId).toBe(productB);
    const rows = raw
      .prepare('SELECT COUNT(*) AS n FROM product_aliases WHERE customer_id = ?')
      .get(customerA) as { n: number };
    expect(rows.n).toBe(1);
  });

  it('không tick ghi nhớ thì không lưu alias', async () => {
    const before = (raw.prepare('SELECT COUNT(*) AS n FROM product_aliases').get() as { n: number }).n;
    const res = await confirm('BG-ALIAS-A3', customerA, productA, false);
    expect(res.status).toBe(201);
    const after = (raw.prepare('SELECT COUNT(*) AS n FROM product_aliases').get() as { n: number }).n;
    expect(after).toBe(before);
  });

  it('candidatesForAi chỉ đưa alias của công ty đang xử lý', () => {
    const ids = (cid: number | null) => candidatesForAi(line('ZZ-ALIAS-9'), 20, cid).map((p) => p.id);
    expect(ids(customerA)).toContain(productB);
    expect(ids(customerB)).toContain(productB);
    expect(ids(customerB)).not.toContain(productA);
    expect(ids(null)).not.toContain(productA);
  });
});
