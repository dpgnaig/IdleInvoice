import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupTestEnv } from './helpers.js';

const env = setupTestEnv();
const { getDb, getRawDb, closeDb } = await import('../db/index.js');
const { customers } = await import('../db/schema.js');
const { nextVnTime, syncTaxRegistry } = await import('../services/tax-registry-sync.js');
const { getTaxRegistry, saveTaxRegistry } = await import('../services/tax-registry.js');
const { lookupTaxExternal, TAX_CACHE, resetCassoToken } = await import('../services/tax-lookup.js');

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
  delete process.env.CASSO_APP_ID;
  delete process.env.CASSO_APP_SECRET;
  delete process.env.TAX_LOOKUP_URL;
  resetCassoToken();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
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

  it('onlyMissing: chỉ tra MST chưa có trong tax_registry', async () => {
    saveTaxRegistry({ taxCode: A, name: 'CÔNG TY A', address: '', source: 'vietqr' });
    const called: string[] = [];
    const stats = await syncTaxRegistry({
      delayMs: 0,
      sleep: async () => {},
      onlyMissing: true,
      fetcher: async (code) => {
        called.push(code);
        return {};
      },
    });
    expect(called.sort()).toEqual([B, C].sort());
    expect(stats.total).toBe(2);
  });

  it('deadline đã qua thì không gọi MST nào và báo deadlineReached', async () => {
    const fetcher = vi.fn(async () => ({}));
    const stats = await syncTaxRegistry({
      delayMs: 0,
      sleep: async () => {},
      deadline: Date.now() - 1,
      fetcher,
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(stats.deadlineReached).toBe(true);
  });

  it('deadline đến giữa chừng thì dừng, MST còn lại để lần sau', async () => {
    const called: string[] = [];
    const deadline = Date.now() + 1000;
    const stats = await syncTaxRegistry({
      delayMs: 0,
      sleep: async () => {},
      deadline,
      fetcher: async (code) => {
        called.push(code);
        if (called.length === 1) vi.setSystemTime(deadline + 1);
        return {};
      },
    });
    expect(called).toHaveLength(1);
    expect(stats.deadlineReached).toBe(true);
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

  it('có khoá doanhnghiep.vn: VietQR không thấy thì gọi doanhnghiep.vn, đổi MST chi nhánh thành 13 số, ánh xạ trạng thái', async () => {
    process.env.DNV_API_KEY = 'dnv_test';
    const fetchSpy = vi.fn(async (url: unknown, _init?: unknown) =>
      String(url).includes('vietqr')
        ? json({ code: '51', desc: 'not found' })
        : json({ name_vi: 'CÔNG TY DNV', name_en: 'DNV CO', address_full: 'Hà Nội', status: 'active' }),
    );
    vi.stubGlobal('fetch', fetchSpy);
    const r = await lookupTaxExternal(B);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toContain('api.vietqr.io');
    expect(String(fetchSpy.mock.calls[1]?.[0])).toBe('https://doanhnghiep.vn/api/v1/companies/0100000002001');
    expect((fetchSpy.mock.calls[1]?.[1] as { headers: Record<string, string> }).headers['x-api-key']).toBe('dnv_test');
    expect(r.info).toMatchObject({ name: 'CÔNG TY DNV', status: 'Đang hoạt động', source: 'doanhnghiep.vn' });
    expect(getTaxRegistry(B)).toMatchObject({ name: 'CÔNG TY DNV', address: 'Hà Nội', source: 'doanhnghiep.vn' });
  });

  it('có khoá doanhnghiep.vn nhưng VietQR đã trả kết quả thì không gọi doanhnghiep.vn', async () => {
    process.env.DNV_API_KEY = 'dnv_test';
    const fetchSpy = vi.fn(async () => json({ code: '00', data: { name: 'CÔNG TY VIETQR', address: 'Huế' } }));
    vi.stubGlobal('fetch', fetchSpy);
    const r = await lookupTaxExternal(C);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(r.info?.source).toBe('vietqr');
  });

  describe('Casso', () => {
    const cassoOk = (extra?: Record<string, unknown>) =>
      json({
        requestId: 'x',
        business: { taxCode: A, name: 'CÔNG TY CASSO', address: 'TP HCM', status: 'NNT đang hoạt động', ...extra },
      });
    const token = (exp = Math.floor(Date.now() / 1000) + 900) =>
      json({ access_token: 'jwt1', token_type: 'Bearer', expires_in: 900, exp });

    beforeEach(() => {
      process.env.CASSO_APP_ID = 'app';
      process.env.CASSO_APP_SECRET = 'sec';
    });

    it('có khoá Casso: gọi Casso trước (token + tra cứu), không gọi VietQR', async () => {
      const fetchSpy = vi.fn(async (url: unknown, _init?: unknown) =>
        String(url).endsWith('/oauth/token') ? token() : cassoOk(),
      );
      vi.stubGlobal('fetch', fetchSpy);
      const r = await lookupTaxExternal(A);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(String(fetchSpy.mock.calls[1]?.[0])).toBe(`https://openapi.casso.vn/idkit/v1/business/${A}`);
      expect((fetchSpy.mock.calls[1]?.[1] as { headers: Record<string, string> }).headers.Authorization).toBe('Bearer jwt1');
      expect(r.info).toMatchObject({ name: 'CÔNG TY CASSO', status: 'NNT đang hoạt động', source: 'casso' });
      expect(getTaxRegistry(A)?.source).toBe('casso');
    });

    it('cache JWT: lần tra thứ hai không xin token lại', async () => {
      const fetchSpy = vi.fn(async (url: unknown) => (String(url).endsWith('/oauth/token') ? token() : cassoOk()));
      vi.stubGlobal('fetch', fetchSpy);
      await lookupTaxExternal(A);
      await lookupTaxExternal(B);
      const tokenCalls = fetchSpy.mock.calls.filter((c) => String(c[0]).endsWith('/oauth/token'));
      expect(tokenCalls).toHaveLength(1);
    });

    it('MST chi nhánh 13 số liền được đổi sang dạng 10-3 số', async () => {
      const fetchSpy = vi.fn(async (url: unknown) => (String(url).endsWith('/oauth/token') ? token() : cassoOk()));
      vi.stubGlobal('fetch', fetchSpy);
      await lookupTaxExternal('0100000002001');
      expect(String(fetchSpy.mock.calls[1]?.[0])).toContain('/business/0100000002-001');
    });

    it.each([
      ['không tìm thấy (400 IDKIT_BUSINESS_NOT_FOUND)', () => json({ errorCode: 'IDKIT_BUSINESS_NOT_FOUND' }, 400)],
      ['429 hết quota', () => json({}, 429)],
      ['403 thiếu scope', () => json({}, 403)],
      ['502 nguồn lỗi', () => json({}, 502)],
    ])('Casso %s thì rơi về VietQR', async (_label, cassoResponse) => {
      const fetchSpy = vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.endsWith('/oauth/token')) return token();
        if (u.includes('casso.vn')) return cassoResponse();
        return json({ code: '00', data: { name: 'CÔNG TY DỰ PHÒNG', address: 'Huế' } });
      });
      vi.stubGlobal('fetch', fetchSpy);
      const r = await lookupTaxExternal(C);
      expect(r.info?.source).toBe('vietqr');
    });

    it('Casso 401 (JWT hết hạn sớm): xin token mới và thử lại một lần', async () => {
      let first = true;
      const fetchSpy = vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.endsWith('/oauth/token')) return token();
        if (first) {
          first = false;
          return json({}, 401);
        }
        return cassoOk();
      });
      vi.stubGlobal('fetch', fetchSpy);
      const r = await lookupTaxExternal(A);
      expect(r.info?.source).toBe('casso');
      expect(fetchSpy.mock.calls.filter((c) => String(c[0]).endsWith('/oauth/token'))).toHaveLength(2);
    });

    it('thứ tự đầy đủ: Casso lỗi -> VietQR lỗi -> doanhnghiep.vn', async () => {
      process.env.DNV_API_KEY = 'dnv_test';
      const fetchSpy = vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.endsWith('/oauth/token')) return token();
        if (u.includes('casso.vn')) return json({}, 502);
        if (u.includes('vietqr')) return json({}, 500);
        return json({ name_vi: 'CÔNG TY DNV', address_full: 'Hà Nội' });
      });
      vi.stubGlobal('fetch', fetchSpy);
      const r = await lookupTaxExternal(A);
      expect(r.info?.source).toBe('doanhnghiep.vn');
      const hosts = fetchSpy.mock.calls.map((c) => new URL(String(c[0])).host);
      expect(hosts).toEqual(['openapi.casso.vn', 'openapi.casso.vn', 'api.vietqr.io', 'doanhnghiep.vn']);
    });

    it('một nguồn lỗi, các nguồn còn lại không thấy: trả lỗi (không cache), không báo "không tìm thấy"', async () => {
      const fetchSpy = vi.fn(async (url: unknown) => {
        const u = String(url);
        if (u.endsWith('/oauth/token')) return token();
        if (u.includes('casso.vn')) return json({}, 502);
        return json({ code: '51', desc: 'not found' });
      });
      vi.stubGlobal('fetch', fetchSpy);
      const r = await lookupTaxExternal(A);
      expect(r.info).toBeUndefined();
      expect(r.error).toBeTruthy();
    });
  });
  it('không tìm thấy hoặc lỗi thì không ghi gì vào bảng', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ code: '51', desc: 'not found' })));
    const r = await lookupTaxExternal(A);
    expect(r.info).toBeUndefined();
    expect(getTaxRegistry(A)).toBeUndefined();
  });
});
