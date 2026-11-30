import { eq } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { taxRegistry } from '../db/schema.js';
import type { TaxLookupInfo } from './tax-lookup.js';

export type TaxRegistryRow = typeof taxRegistry.$inferSelect;

/** Lưu (hoặc cập nhật) thông tin đăng ký tra được theo MST. */
export function saveTaxRegistry(info: TaxLookupInfo): void {
  const now = new Date().toISOString();
  const values = {
    name: info.name,
    address: info.address ?? '',
    status: info.status ?? '',
    shortName: info.shortName ?? '',
    internationalName: info.internationalName ?? '',
    source: info.source,
    fetchedAt: now,
    updatedAt: now,
  };
  getDb()
    .insert(taxRegistry)
    .values({ taxCode: info.taxCode, ...values })
    .onConflictDoUpdate({ target: taxRegistry.taxCode, set: values })
    .run();
}

export function getTaxRegistry(taxCode: string): TaxRegistryRow | undefined {
  return getDb().select().from(taxRegistry).where(eq(taxRegistry.taxCode, taxCode)).get();
}
