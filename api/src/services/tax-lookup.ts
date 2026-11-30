/**
 * Tra cứu MST ra ngoài.
 * - Có `DNV_API_KEY`: dùng doanhnghiep.vn (`/api/v1/companies/{mst}`) làm nguồn chính,
 *   lỗi / không thấy / hết suất thì rơi về VietQR.
 * - Không có khoá: dùng VietQR (`https://api.vietqr.io/v2/business/{MST}`) — không cần key.
 * - Đặt `TAX_LOOKUP_URL` nếu muốn thay bằng nhà cung cấp khác; khi đó endpoint được gọi
 *   dạng `${TAX_LOOKUP_URL}?taxCode=...` và phải trả `{ name, address }`.
 * Mỗi kết quả tra được đều được lưu vào bảng `tax_registry`.
 */
import { logger } from '../lib/logger.js';
import { saveTaxRegistry } from './tax-registry.js';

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

  const key = process.env.DNV_API_KEY?.trim();
  if (key) {
    const primary = await fetchDnv(taxCode, key);
    if (primary.info) return primary;
    if (primary.error) logger.warn({ taxCode, error: primary.error }, 'doanhnghiep.vn lỗi, dùng VietQR dự phòng');
    return fetchVietqr(taxCode);
  }
  return fetchVietqr(taxCode);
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
