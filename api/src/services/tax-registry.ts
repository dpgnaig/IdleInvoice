import { eq } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { taxRegistry, taxRegistrySources } from '../db/schema.js';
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

export type TaxSourceRow = typeof taxRegistrySources.$inferSelect;

/** Lưu (hoặc cập nhật) kết quả của một nguồn, mỗi cặp MST + nguồn một dòng. */
export function saveTaxSource(info: TaxLookupInfo): void {
  const now = new Date().toISOString();
  const values = {
    name: info.name,
    address: info.address ?? '',
    status: info.status ?? '',
    shortName: info.shortName ?? '',
    internationalName: info.internationalName ?? '',
    fetchedAt: now,
    updatedAt: now,
  };
  getDb()
    .insert(taxRegistrySources)
    .values({ taxCode: info.taxCode, source: info.source, ...values })
    .onConflictDoUpdate({ target: [taxRegistrySources.taxCode, taxRegistrySources.source], set: values })
    .run();
}

/** Kết quả đã lưu của MST theo từng nguồn. */
export function getTaxSources(taxCode: string): TaxSourceRow[] {
  return getDb().select().from(taxRegistrySources).where(eq(taxRegistrySources.taxCode, taxCode)).all();
}
