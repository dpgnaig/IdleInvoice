import { eq } from 'drizzle-orm';
import { getDb } from '../db/index.js';
import { appSettings } from '../db/schema.js';
import { getEnv } from '../env.js';

export function getSetting(key: string): string | null {
  const row = getDb().select().from(appSettings).where(eq(appSettings.key, key)).get();
  return row ? row.value : null;
}

export function setSetting(key: string, value: string): void {
  const db = getDb();
  const now = new Date().toISOString();
  const existing = db.select().from(appSettings).where(eq(appSettings.key, key)).get();
  if (existing) {
    db.update(appSettings).set({ value, updatedAt: now }).where(eq(appSettings.key, key)).run();
  } else {
    db.insert(appSettings).values({ key, value, createdAt: now, updatedAt: now }).run();
  }
}

/** Admin bật/tắt đăng ký tự do; chưa chỉnh thì theo REGISTRATION_MODE (closed = tắt). */
export function isRegistrationEnabled(): boolean {
  const v = getSetting('registration_enabled');
  return v === null ? getEnv().REGISTRATION_MODE !== 'closed' : v === 'true';
}

export function isSetupCompleted(): boolean {
  return getSetting('setup_completed') === 'true';
}
