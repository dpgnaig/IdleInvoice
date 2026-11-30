import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupTestEnv } from './helpers.js';

const env = setupTestEnv();
const { getDb, getRawDb, closeDb } = await import('../db/index.js');
const { customers } = await import('../db/schema.js');
const { nextVnTime, syncTaxRegistry } = await import('../services/tax-registry-sync.js');
const { getTaxRegistry, saveTaxRegistry } = await import('../services/tax-registry.js');
const { lookupTaxExternal, TAX_CACHE } = await import('../services/tax-lookup.js');

const A = '0100000001';
const B = '0100000002-001';
const C = '0100000003';

beforeAll(() => {
  const db = getDb();
  for (const row of [
    { taxCode: A, name: 'CÔNG TY A' },
    { taxCode: B, name: 'CÔNG TY B' },
    { taxCode: C, name: 'CÔNG TY C' },
    { taxCode: 'ABC', name: 'KHÔNG PHẢI MST' },
  ]) {
    db.insert(customers).values(row).run();
  }
});

beforeEach(() => {
  getRawDb().prepare('DELETE FROM tax_registry').run();
  TAX_CACHE.clear();
  delete process.env.DNV_API_KEY;
  delete process.env.TAX_LOOKUP_URL;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => {
  closeDb();
  env.cleanup();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('nextVnTime', () => {
  it('trước 20:00 GMT+7 thì hẹn đúng 20:00 hôm nay (13:00 UTC)', () => {
    const now = Date.UTC(2026, 10, 27, 10, 0);
    expect(nextVnTime(20, now)).toBe(Date.UTC(2026, 10, 27, 13, 0));
  });

  it('đúng 20:00 GMT+7 thì hẹn sang ngày hôm sau, không chạy lặp ngay', () => {
    const now = Date.UTC(2026, 10, 27, 13, 0);
    expect(nextVnTime(20, now)).toBe(Date.UTC(2026, 10, 28, 13, 0));
  });

  it('sau 20:00 GMT+7 thì hẹn 20:00 hôm sau', () => {
    const now = Date.UTC(2026, 10, 27, 16, 0);
    expect(nextVnTime(20, now)).toBe(Date.UTC(2026, 10, 28, 13, 0));
  });
});

describe('syncTaxRegistry', () => {
  it('tra lần lượt từng MST hợp lệ, nghỉ giữa các lần, lưu kết quả và bỏ qua MST sai định dạng', async () => {
    const sleeps: number[] = [];
    const called: string[] = [];
    const stats = await syncTaxRegistry({
      delayMs: 1234,
      sleep: async (ms) => void sleeps.push(ms),
      fetcher: async (code) => {
        called.push(code);
        if (code === A) return { info: { taxCode: code, name: 'CÔNG TY A', address: 'Hà Nội', source: 'vietqr' } };
        if (code === B) return {};
        return { error: 'lỗi mạng' };
      },
    });

    expect(stats).toEqual({ total: 3, saved: 1, notFound: 1, failed: 1, aborted: false });
    expect([...called].sort()).toEqual([A, B, C].sort());
    expect(called).not.toContain('ABC');
    expect(sleeps).toEqual([1234, 1234, 1234]);
    expect(getTaxRegistry(A)).toMatchObject({ name: 'CÔNG TY A', address: 'Hà Nội', source: 'vietqr' });
    expect(getTaxRegistry(B)).toBeUndefined();
  });

  it('MST chưa từng tra được làm trước, MST tra lâu nhất làm sau', async () => {
    saveTaxRegistry({ taxCode: A, name: 'CÔNG TY A', address: '', source: 'vietqr' });
    const called: string[] = [];
    await syncTaxRegistry({
      delayMs: 0,
      sleep: async () => {},
      fetcher: async (code) => {
        called.push(code);
        return {};
      },
    });
    expect(called[called.length - 1]).toBe(A);
    expect(called.slice(0, 2).sort()).toEqual([B, C].sort());
  });

  it('bị 429 liên tục thì thử lại 2 lần rồi dừng, lần sau làm tiếp', async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const stats = await syncTaxRegistry({
      delayMs: 10,
      backoffMs: 777,
      sleep: async (ms) => void sleeps.push(ms),
      fetcher: async () => {
        calls++;
        return { error: 'giới hạn', rateLimited: true };
      },
    });
    expect(stats.aborted).toBe(true);
    expect(stats.saved).toBe(0);
    expect(calls).toBe(3);
    expect(sleeps).toEqual([777, 777]);
  });

  it('bị 429 một lần rồi qua được thì vẫn lưu bình thường', async () => {
    let first = true;
    const stats = await syncTaxRegistry({
      delayMs: 0,
      backoffMs: 1,
      sleep: async () => {},
      fetcher: async (code) => {
        if (first) {
          first = false;
          return { error: 'giới hạn', rateLimited: true };
        }
        return { info: { taxCode: code, name: `CT ${code}`, address: '', source: 'vietqr' } };
      },
    });
    expect(stats).toMatchObject({ total: 3, saved: 3, aborted: false });
  });
});

describe('lookupTaxExternal lưu vào tax_registry', () => {
  it('không có khoá doanhnghiep.vn: dùng VietQR và lưu kết quả', async () => {
    const fetchSpy = vi.fn(async (_url: unknown) =>
      json({ code: '00', data: { name: 'CÔNG TY VIETQR', address: 'Đà Nẵng', status: 'NNT đang hoạt động' } }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const r = await lookupTaxExternal(A);
    expect(r.info?.source).toBe('vietqr');
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('api.vietqr.io');
    expect(getTaxRegistry(A)).toMatchObject({ name: 'CÔNG TY VIETQR', address: 'Đà Nẵng', source: 'vietqr' });
  });

  it('có khoá: gọi doanhnghiep.vn trước, đổi MST chi nhánh thành 13 số, ánh xạ trạng thái', async () => {
    process.env.DNV_API_KEY = 'dnv_test';
    const fetchSpy = vi.fn(async (_url: unknown, _init?: unknown) =>
      json({ name_vi: 'CÔNG TY DNV', name_en: 'DNV CO', address_full: 'Hà Nội', status: 'active' }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const r = await lookupTaxExternal(B);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe('https://doanhnghiep.vn/api/v1/companies/0100000002001');
    expect((fetchSpy.mock.calls[0]?.[1] as { headers: Record<string, string> }).headers['x-api-key']).toBe('dnv_test');
    expect(r.info).toMatchObject({ name: 'CÔNG TY DNV', status: 'Đang hoạt động', source: 'doanhnghiep.vn' });
    expect(getTaxRegistry(B)).toMatchObject({ name: 'CÔNG TY DNV', address: 'Hà Nội', source: 'doanhnghiep.vn' });
  });

  it.each([
    ['404 không có MST', () => json({}, 404)],
    ['429 hết suất', () => json({}, 429)],
    ['401 sai khoá', () => json({}, 401)],
  ])('doanhnghiep.vn %s thì rơi về VietQR', async (_label, dnvResponse) => {
    process.env.DNV_API_KEY = 'dnv_test';
    const fetchSpy = vi.fn(async (url: unknown) =>
      String(url).includes('doanhnghiep.vn')
        ? dnvResponse()
        : json({ code: '00', data: { name: 'CÔNG TY DỰ PHÒNG', address: 'Huế' } }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const r = await lookupTaxExternal(C);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(r.info?.source).toBe('vietqr');
    expect(getTaxRegistry(C)?.source).toBe('vietqr');
  });

  it('không tìm thấy hoặc lỗi thì không ghi gì vào bảng', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ code: '51', desc: 'not found' })));
    const r = await lookupTaxExternal(A);
    expect(r.info).toBeUndefined();
    expect(getTaxRegistry(A)).toBeUndefined();
  });
});
