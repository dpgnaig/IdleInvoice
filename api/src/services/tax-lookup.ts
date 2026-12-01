/**
 * Tra cứu MST ra ngoài.
 * Thứ tự ưu tiên (nguồn nào lỗi / không thấy / hết suất thì rơi sang nguồn kế tiếp):
 *   1. Casso (`https://openapi.casso.vn/idkit/v1/business/{MST}`) — chỉ chạy khi có
 *      `CASSO_APP_ID` + `CASSO_APP_SECRET`.
 *   2. VietQR (`https://api.vietqr.io/v2/business/{MST}`) — không cần key.
 *   3. doanhnghiep.vn (`/api/v1/companies/{mst}`) — chỉ chạy khi có `DNV_API_KEY`.
 * - Đặt `TAX_LOOKUP_URL` nếu muốn thay bằng nhà cung cấp khác; khi đó endpoint được gọi
 *   dạng `${TAX_LOOKUP_URL}?taxCode=...` và phải trả `{ name, address }`.
 * Mỗi kết quả tra được đều được lưu vào bảng `tax_registry`.
 */
import { logger } from '../lib/logger.js';
import { getTaxSources, saveTaxRegistry, saveTaxSource } from './tax-registry.js';

export interface TaxLookupInfo {
  taxCode: string;
  name: string;
  address: string;
  /** Tên viết tắt / tên quốc tế nếu nhà cung cấp có trả về. */
  shortName?: string;
  internationalName?: string;
  /** Tình trạng hoạt động của người nộp thuế, vd "NNT đang hoạt động". */
  status?: string;
  source: string;
}

export interface TaxLookupResult {
  info?: TaxLookupInfo;
  error?: string;
  /** Nhà cung cấp báo vượt giới hạn lượt gọi (HTTP 429). */
  rateLimited?: boolean;
}

/** Cache kết quả 10 phút — tránh gọi lại liên tục khi người dùng bấm nhầm nhiều lần. */
export const TAX_CACHE = new Map<string, { at: number; value: TaxLookupResult }>();
const TAX_CACHE_TTL = 10 * 60 * 1000;

export async function lookupTaxExternal(taxCode: string): Promise<TaxLookupResult> {
  const cached = TAX_CACHE.get(taxCode);
  if (cached && Date.now() - cached.at < TAX_CACHE_TTL) return cached.value;

  const value = await fetchTaxInfo(taxCode);
  // Chỉ cache kết quả chắc chắn (có thông tin hoặc "không tìm thấy"); lỗi tạm thời (timeout, 429, mất kết nối) thì không.
  if (!value.error) TAX_CACHE.set(taxCode, { at: Date.now(), value });
  if (value.info) {
    try {
      saveTaxRegistry(value.info);
    } catch (err) {
      logger.warn({ err, taxCode }, 'Không lưu được thông tin tra cứu MST');
    }
  }
  return value;
}

export async function fetchTaxInfo(taxCode: string): Promise<TaxLookupResult> {
  const override = process.env.TAX_LOOKUP_URL;
  if (override) return fetchCustom(taxCode, override);

  const casso = cassoCredentials();
  const dnvKey = process.env.DNV_API_KEY?.trim();
  const providers: Array<{ name: string; run: () => Promise<TaxLookupResult> }> = [];
  if (casso) providers.push({ name: 'casso', run: () => fetchCasso(taxCode, casso) });
  providers.push({ name: 'vietqr', run: () => fetchVietqr(taxCode) });
  if (dnvKey) providers.push({ name: 'doanhnghiep.vn', run: () => fetchDnv(taxCode, dnvKey) });

  let last: TaxLookupResult = {};
  let firstError: TaxLookupResult | undefined;
  for (const [i, p] of providers.entries()) {
    last = await p.run();
    if (last.info) return last;
    if (last.error) {
      firstError ??= last;
      if (i < providers.length - 1) logger.warn({ taxCode, error: last.error }, `${p.name} lỗi, thử nguồn kế tiếp`);
    }
  }
  // Không nguồn nào có kết quả: nếu có nguồn bị lỗi thì báo lỗi (không cache) thay vì "không tìm thấy".
  return last.error ? last : (firstError ?? last);
}

/* ---------------- Casso (https://open.casso.vn/api-tra-cuu-mst) ---------------- */

interface CassoCredentials {
  appId: string;
  appSecret: string;
}

function cassoCredentials(): CassoCredentials | null {
  const appId = process.env.CASSO_APP_ID?.trim();
  const appSecret = process.env.CASSO_APP_SECRET?.trim();
  return appId && appSecret ? { appId, appSecret } : null;
}

/** JWT Casso sống ~15 phút, /oauth/token giới hạn 30 lần/phút/IP nên phải cache. */
let cassoToken: { value: string; expMs: number; appId: string } | null = null;
let cassoTokenInflight: Promise<string | { error: string }> | null = null;

export function resetCassoToken(): void {
  cassoToken = null;
  cassoTokenInflight = null;
}

async function getCassoToken(cred: CassoCredentials, signal: AbortSignal): Promise<string | { error: string }> {
  if (cassoToken && cassoToken.appId === cred.appId && Date.now() < cassoToken.expMs - 30_000) {
    return cassoToken.value;
  }
  if (cassoTokenInflight) return cassoTokenInflight;
  cassoTokenInflight = (async () => {
    const res = await fetch('https://openapi.casso.vn/oauth/token', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ app_id: cred.appId, app_secret: cred.appSecret }),
    });
    if (!res.ok) return { error: res.status === 429 ? 'Casso đang giới hạn lượt gọi' : 'Không lấy được token Casso' };
    const body = (await res.json()) as { access_token?: string; expires_in?: number; exp?: number };
    if (!body.access_token) return { error: 'Không lấy được token Casso' };
    const expMs = body.exp ? body.exp * 1000 : Date.now() + (body.expires_in ?? 900) * 1000;
    cassoToken = { value: body.access_token, expMs, appId: cred.appId };
    return body.access_token;
  })();
  try {
    return await cassoTokenInflight;
  } finally {
    cassoTokenInflight = null;
  }
}

/** Casso nhận MST 10 số, 10-3 số (chi nhánh) hoặc 12 số. Dạng 13 số liền "0102744230002" -> "0102744230-002". */
export function toCassoTaxCode(taxCode: string): string | null {
  const digits = taxCode.replace(/\D/g, '');
  if (digits.length === 10 || digits.length === 12) return digits;
  if (digits.length === 13) return `${digits.slice(0, 10)}-${digits.slice(10)}`;
  return null;
}

export function fetchCasso(taxCode: string, cred: CassoCredentials): Promise<TaxLookupResult> {
  const code = toCassoTaxCode(taxCode);
  // MST 12 số (hộ kinh doanh / cá nhân) dùng endpoint và scope riêng, chưa hỗ trợ: để nguồn sau xử lý.
  if (!code || code.length === 12) return Promise.resolve({});
  return guarded(async (signal) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await getCassoToken(cred, signal);
      if (typeof token !== 'string') return { error: token.error, rateLimited: /giới hạn/.test(token.error) };
      const res = await fetch(`https://openapi.casso.vn/idkit/v1/business/${encodeURIComponent(code)}`, {
        signal,
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 && attempt === 0) {
        cassoToken = null; // JWT hết hạn sớm: xin lại một lần
        continue;
      }
      if (res.status === 429) return { error: 'Casso đang giới hạn lượt gọi hoặc hết quota', rateLimited: true };
      if (res.status === 401 || res.status === 403) return { error: 'Khoá API Casso không hợp lệ hoặc thiếu scope' };
      if (!res.ok) {
        // Không tìm thấy: HTTP 400 + errorCode IDKIT_BUSINESS_NOT_FOUND
        const err = (await res.json().catch(() => null)) as { errorCode?: string } | null;
        if (err?.errorCode === 'IDKIT_BUSINESS_NOT_FOUND') return {};
        return { error: 'Dịch vụ tra cứu MST không phản hồi' };
      }
      const body = (await res.json()) as {
        business?: { name?: string | null; address?: string | null; status?: string | null } | null;
      };
      const b = body.business;
      if (!b?.name) return {};
      return {
        info: { taxCode, name: b.name, address: b.address ?? '', status: b.status ?? undefined, source: 'casso' },
      };
    }
    return { error: 'Khoá API Casso không hợp lệ hoặc thiếu scope' };
  });
}

async function guarded(run: (signal: AbortSignal) => Promise<TaxLookupResult>): Promise<TaxLookupResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    return await run(controller.signal);
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      return { error: 'Tra cứu MST quá thời gian chờ, thử lại sau' };
    }
    return { error: 'Không kết nối được dịch vụ tra cứu MST' };
  } finally {
    clearTimeout(timeout);
  }
}

function fetchCustom(taxCode: string, url: string): Promise<TaxLookupResult> {
  return guarded(async (signal) => {
    const res = await fetch(`${url}?taxCode=${encodeURIComponent(taxCode)}`, { signal });
    if (!res.ok) return { error: 'Dịch vụ tra cứu MST không phản hồi' };
    const body = (await res.json()) as { name?: string; address?: string };
    if (!body.name) return {};
    return { info: { taxCode, name: body.name, address: body.address ?? '', source: 'custom' } };
  });
}

const DNV_STATUS: Record<string, string> = {
  active: 'Đang hoạt động',
  suspended: 'Tạm ngừng hoạt động',
  dissolved: 'Đã giải thể',
};

/** doanhnghiep.vn nhận MST 10 hoặc 13 số liền nhau: "0102744230-002" -> "0102744230002". */
export function fetchDnv(taxCode: string, apiKey: string): Promise<TaxLookupResult> {
  const digits = taxCode.replace(/\D/g, '');
  if (digits.length !== 10 && digits.length !== 13) return Promise.resolve({});
  return guarded(async (signal) => {
    const res = await fetch(`https://doanhnghiep.vn/api/v1/companies/${digits}`, {
      signal,
      headers: { Accept: 'application/json', 'x-api-key': apiKey },
    });
    if (res.status === 404) return {};
    if (res.status === 429) return { error: 'doanhnghiep.vn đang giới hạn lượt gọi', rateLimited: true };
    if (res.status === 401 || res.status === 403) return { error: 'Khoá API doanhnghiep.vn không hợp lệ' };
    if (!res.ok) return { error: 'Dịch vụ tra cứu MST không phản hồi' };
    const body = (await res.json()) as {
      name_vi?: string | null;
      name_en?: string | null;
      address_full?: string | null;
      status?: string | null;
    };
    if (!body.name_vi) return {};
    return {
      info: {
        taxCode,
        name: body.name_vi,
        address: body.address_full ?? '',
        internationalName: body.name_en ?? undefined,
        status: body.status ? (DNV_STATUS[body.status] ?? body.status) : undefined,
        source: 'doanhnghiep.vn',
      },
    };
  });
}

export function fetchVietqr(taxCode: string): Promise<TaxLookupResult> {
  return guarded(async (signal) => {
    const res = await fetch(`https://api.vietqr.io/v2/business/${encodeURIComponent(taxCode)}`, {
      signal,
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      if (res.status === 429) {
        return { error: 'Tra cứu MST đang bị giới hạn, thử lại sau ít phút', rateLimited: true };
      }
      return { error: 'Dịch vụ tra cứu MST không phản hồi' };
    }
    const body = (await res.json()) as {
      code?: string;
      desc?: string;
      data?: {
        id?: string;
        name?: string;
        internationalName?: string | null;
        shortName?: string | null;
        address?: string;
        status?: string;
      } | null;
    };
    // VietQR: code "00" = thành công, "51" = không tìm thấy MST
    if (body.code !== '00' || !body.data?.name) {
      if (body.code === '51') return {};
      return { error: body.desc ?? 'Dịch vụ tra cứu MST trả về lỗi' };
    }
    return {
      info: {
        taxCode,
        name: body.data.name,
        address: body.data.address ?? '',
        shortName: body.data.shortName ?? undefined,
        internationalName: body.data.internationalName ?? undefined,
        status: body.data.status ?? undefined,
        source: 'vietqr',
      },
    };
  });
}

export interface TaxSourceResult {
  /** Tên nguồn: casso | vietqr | doanhnghiep.vn | custom */
  source: string;
  info?: TaxLookupInfo;
  /** Có lỗi khi gọi nguồn này (timeout, 429, ...). */
  error?: string;
  /** Gọi được nhưng nguồn không có MST này. */
  notFound?: boolean;
  /** Dữ liệu lấy từ DB (lần tra trước) vì lần gọi này bị lỗi. */
  fromDb?: boolean;
  fetchedAt?: string;
}

export const SOURCES_CACHE = new Map<string, { at: number; value: TaxSourceResult[] }>();

/**
 * Tra MST ở TẤT CẢ nguồn đang bật (song song) để giao diện đối chiếu từng nguồn.
 * Nguồn không đủ điều kiện (thiếu key, MST sai định dạng) vẫn có mặt với `notFound`.
 */
export async function lookupTaxAllSources(taxCode: string): Promise<TaxSourceResult[]> {
  const cached = SOURCES_CACHE.get(taxCode);
  if (cached && Date.now() - cached.at < TAX_CACHE_TTL) return cached.value;

  const override = process.env.TAX_LOOKUP_URL;
  const casso = cassoCredentials();
  const dnvKey = process.env.DNV_API_KEY?.trim();
  const providers: Array<{ name: string; run: () => Promise<TaxLookupResult> }> = override
    ? [{ name: 'custom', run: () => fetchCustom(taxCode, override) }]
    : [
        ...(casso ? [{ name: 'casso', run: () => fetchCasso(taxCode, casso) }] : []),
        { name: 'vietqr', run: () => fetchVietqr(taxCode) },
        ...(dnvKey ? [{ name: 'doanhnghiep.vn', run: () => fetchDnv(taxCode, dnvKey) }] : []),
      ];

  const results: TaxSourceResult[] = await Promise.all(
    providers.map(async (p): Promise<TaxSourceResult> => {
      const r = await p.run();
      if (r.info) return { source: p.name, info: { ...r.info, source: p.name } };
      if (r.error) return { source: p.name, error: r.error };
      return { source: p.name, notFound: true };
    }),
  );

  // Lưu kết quả từng nguồn; nguồn bị lỗi thì dùng lại dữ liệu đã lưu lần trước (nếu có).
  let stored: ReturnType<typeof getTaxSources> = [];
  try {
    stored = getTaxSources(taxCode);
  } catch (err) {
    logger.warn({ err, taxCode }, 'Không đọc được kết quả MST đã lưu');
  }
  for (const r of results) {
    if (r.info) {
      try {
        saveTaxSource(r.info);
      } catch (err) {
        logger.warn({ err, taxCode, source: r.source }, 'Không lưu được kết quả tra MST theo nguồn');
      }
    } else if (r.error) {
      const row = stored.find((s) => s.source === r.source);
      if (row) {
        r.info = {
          taxCode,
          name: row.name,
          address: row.address,
          shortName: row.shortName || undefined,
          internationalName: row.internationalName || undefined,
          status: row.status || undefined,
          source: r.source,
        };
        r.fromDb = true;
        r.fetchedAt = row.fetchedAt;
      }
    }
  }

  const fresh = results.filter((r) => r.info && !r.fromDb);
  if (results.every((r) => !r.error)) SOURCES_CACHE.set(taxCode, { at: Date.now(), value: results });
  const first = fresh[0]?.info;
  if (first) {
    try {
      saveTaxRegistry(first);
    } catch (err) {
      logger.warn({ err, taxCode }, 'Không lưu được thông tin tra cứu MST');
    }
  }
  return results;
}
