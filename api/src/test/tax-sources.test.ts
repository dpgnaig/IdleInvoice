import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupTestEnv } from './helpers.js';

const env = setupTestEnv();
const { getRawDb, getDb, closeDb } = await import('../db/index.js');
const { getTaxSources, getTaxRegistry } = await import('../services/tax-registry.js');
const { lookupTaxAllSources, SOURCES_CACHE } = await import('../services/tax-lookup.js');

getDb();
const TAX = '0100000009';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const vietqrOk = (name: string) => json({ code: '00', data: { name, address: 'HN' } });

beforeEach(() => {
  getRawDb().prepare('DELETE FROM tax_registry').run();
  getRawDb().prepare('DELETE FROM tax_registry_sources').run();
  delete process.env.CASSO_APP_ID;
  delete process.env.CASSO_APP_SECRET;
  delete process.env.TAX_LOOKUP_URL;
  process.env.DNV_API_KEY = 'k';
});

afterEach(() => vi.unstubAllGlobals());
afterAll(() => {
  closeDb();
  env.cleanup();
});

describe('lookupTaxAllSources', () => {
  it('lưu từng nguồn thành một dòng riêng và dùng lại dữ liệu đã lưu khi nguồn lỗi', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('vietqr.io')
          ? vietqrOk('CONG TY VIETQR')
          : json({ name_vi: 'CONG TY DNV', address_full: 'HCM', status: 'active' }),
      ),
    );
    const first = await lookupTaxAllSources(TAX);
    expect(first.map((r) => r.source)).toEqual(['vietqr', 'doanhnghiep.vn']);
    const rows = getTaxSources(TAX);
    expect(rows.map((r) => r.source).sort()).toEqual(['doanhnghiep.vn', 'vietqr']);
    expect(getTaxRegistry(TAX)?.source).toBe('vietqr');

    // Lần sau doanhnghiep.vn lỗi (429): giữ dữ liệu đã lưu, đánh dấu fromDb; nguồn còn lại cập nhật mới
    SOURCES_CACHE.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (url.includes('vietqr.io') ? vietqrOk('CONG TY VIETQR MOI') : json({}, 429))),
    );
    const second = await lookupTaxAllSources(TAX);
    const dnv = second.find((r) => r.source === 'doanhnghiep.vn');
    expect(dnv?.fromDb).toBe(true);
    expect(dnv?.info?.name).toBe('CONG TY DNV');
    expect(dnv?.error).toBeTruthy();
    expect(second.find((r) => r.source === 'vietqr')?.info?.name).toBe('CONG TY VIETQR MOI');
    expect(getTaxSources(TAX).find((r) => r.source === 'vietqr')?.name).toBe('CONG TY VIETQR MOI');
    expect(getTaxSources(TAX).find((r) => r.source === 'doanhnghiep.vn')?.name).toBe('CONG TY DNV');  });
});