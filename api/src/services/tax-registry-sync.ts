import { getDb } from '../db/index.js';
import { customers, taxRegistry } from '../db/schema.js';
import { logger } from '../lib/logger.js';
import { fetchVietqr, type TaxLookupResult } from './tax-lookup.js';
import { saveTaxRegistry } from './tax-registry.js';

// Giờ Việt Nam (GMT+7) không có giờ mùa hè -> dùng offset cố định, không phụ thuộc TZ của máy chủ/Docker.
const VN_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;
const SYNC_HOUR_VN = 20;

const TAX_CODE_RE = /^\d{10}(-\d{3})?$/;

/** Mốc `hour`:00 GMT+7 kế tiếp (tính từ `now`), trả về epoch ms. */
export function nextVnTime(hour: number, now: number = Date.now()): number {
  const vnNow = now + VN_OFFSET_MS;
  let target = Math.floor(vnNow / DAY_MS) * DAY_MS + hour * 3_600_000;
  if (target <= vnNow) target += DAY_MS;
  return target - VN_OFFSET_MS;
}

export interface SyncStats {
  total: number;
  saved: number;
  notFound: number;
  failed: number;
  /** Dừng giữa chừng vì VietQR liên tục giới hạn lượt gọi; lần chạy sau sẽ làm tiếp. */
  aborted: boolean;
  /** Dừng vì đã quá hạn `deadline`; phần MST còn lại để lần sau. */
  deadlineReached?: boolean;
}

export interface SyncOptions {
  /** Nghỉ giữa hai lần gọi để tránh rate limit (mặc định 3 giây, đổi bằng TAX_SYNC_DELAY_MS). */
  delayMs?: number;
  /** Chờ khi bị 429 trước khi thử lại cùng MST (mặc định 60 giây). */
  backoffMs?: number;
  fetcher?: (taxCode: string) => Promise<TaxLookupResult>;
  sleep?: (ms: number) => Promise<void>;
  /** Chỉ tra những MST chưa có trong tax_registry. */
  onlyMissing?: boolean;
  /** Mốc (epoch ms) phải dừng; không gọi thêm MST nào từ mốc này trở đi. */
  deadline?: number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Tra VietQR lần lượt từng MST của danh sách khách hàng và lưu vào `tax_registry`.
 * MST chưa từng tra hoặc tra lâu nhất được làm trước, nên nếu lần chạy bị dừng vì rate limit
 * thì lần sau tự làm tiếp phần còn lại.
 */
export async function syncTaxRegistry(opts: SyncOptions = {}): Promise<SyncStats> {
  const delayMs = opts.delayMs ?? (Number(process.env.TAX_SYNC_DELAY_MS) || 3000);
  const backoffMs = opts.backoffMs ?? 60_000;
  const fetcher = opts.fetcher ?? fetchVietqr;
  const sleep = opts.sleep ?? realSleep;

  const db = getDb();
  const fetchedAt = new Map(
    db.select({ taxCode: taxRegistry.taxCode, at: taxRegistry.fetchedAt }).from(taxRegistry).all()
      .map((r) => [r.taxCode, r.at] as const),
  );
  const codes = db
    .select({ taxCode: customers.taxCode })
    .from(customers)
    .all()
    .map((r) => r.taxCode)
    .filter((c) => TAX_CODE_RE.test(c))
    .filter((c) => !opts.onlyMissing || !fetchedAt.has(c))
    .sort((a, b) => (fetchedAt.get(a) ?? '').localeCompare(fetchedAt.get(b) ?? ''));

  const stats: SyncStats = { total: codes.length, saved: 0, notFound: 0, failed: 0, aborted: false };
  const pastDeadline = () => opts.deadline !== undefined && Date.now() >= opts.deadline;
  for (const code of codes) {
    if (pastDeadline()) {
      stats.deadlineReached = true;
      break;
    }
    let result = await fetcher(code);
    for (let attempt = 0; result.rateLimited && attempt < 2; attempt++) {
      await sleep(backoffMs);
      if (pastDeadline()) break;
      result = await fetcher(code);
    }
    if (result.rateLimited && pastDeadline()) {
      stats.deadlineReached = true;
      break;
    }
    if (result.rateLimited) {
      stats.aborted = true;
      break;
    }
    if (result.info) {
      try {
        saveTaxRegistry(result.info);
        stats.saved++;
      } catch (err) {
        logger.warn({ err, taxCode: code }, 'Không lưu được thông tin tra cứu MST');
        stats.failed++;
      }
    } else if (result.error) {
      stats.failed++;
    } else {
      stats.notFound++;
    }
    await sleep(delayMs);
  }
  return stats;
}

let timer: NodeJS.Timeout | undefined;

export interface SyncStatus {
  running: boolean;
  startedAt?: string;
  finishedAt?: string;
  stats?: SyncStats;
  error?: string;
}

let status: SyncStatus = { running: false };

export function getSyncStatus(): SyncStatus {
  return status;
}

/** Chạy đồng bộ ở chế độ nền (cron và nút của quản trị viên dùng chung). Trả về false nếu đang có lần chạy khác. */
export function triggerTaxRegistrySync(opts?: SyncOptions): boolean {
  if (status.running) return false;
  status = { running: true, startedAt: new Date().toISOString() };
  void syncTaxRegistry(opts)
    .then((stats) => {
      status = { ...status, running: false, finishedAt: new Date().toISOString(), stats };
      logger.info(stats, 'Đã đồng bộ thông tin MST khách hàng');
    })
    .catch((err) => {
      status = { ...status, running: false, finishedAt: new Date().toISOString(), error: 'Đồng bộ thất bại' };
      logger.error({ err }, 'Đồng bộ thông tin MST thất bại');
    });
  return true;
}

/**
 * Hẹn chạy syncTaxRegistry lúc 20:00 GMT+7 mỗi ngày. Gọi một lần khi server khởi động.
 * Cron chỉ tra MST chưa có trong DB và dừng lúc 00:00 GMT+7; nút "Chạy đồng bộ ngay" của admin không bị giới hạn này.
 */
export function startTaxRegistrySync(): void {
  if (timer || process.env.TAX_SYNC_ENABLED === 'false' || process.env.TAX_LOOKUP_ENABLED === 'false') return;
  const schedule = () => {
    const delay = Math.max(nextVnTime(SYNC_HOUR_VN) - Date.now(), 1000);
    timer = setTimeout(() => {
      triggerTaxRegistrySync({ onlyMissing: true, deadline: nextVnTime(0) });
      schedule();
    }, delay);
    timer.unref();
  };
  schedule();
}

export function stopTaxRegistrySync(): void {
  if (timer) clearTimeout(timer);
  timer = undefined;
}
