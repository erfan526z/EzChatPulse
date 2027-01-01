import type { Db } from '../db.js';
import { getSetting, setSetting } from '../db.js';
import { config } from '../config.js';
import { BadRequest } from '../errors.js';

/** Global limits live in app_settings so an admin can tune them without a deploy. */
export interface QuotaSettings {
  quotaBytes: number;
  temporaryPoolBytes: number;
  temporaryMaxBytes: number;
}

const KEYS: Record<keyof QuotaSettings, string> = {
  quotaBytes: 'quota_bytes',
  temporaryPoolBytes: 'temporary_pool_bytes',
  temporaryMaxBytes: 'temporary_max_bytes',
};

const CEILING = 1024 ** 4; // 1 TiB — a typo guard, not a policy

function validate(name: string, value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > CEILING) {
    throw new BadRequest(`${name} must be a whole number of bytes between 1 and 1 TiB`);
  }
  return n;
}

export function quotaSettings(db: Db): QuotaSettings {
  return {
    quotaBytes: Number(getSetting(db, KEYS.quotaBytes, String(config.quotaBytes))),
    temporaryPoolBytes: Number(getSetting(db, KEYS.temporaryPoolBytes, String(config.temporaryPoolBytes))),
    temporaryMaxBytes: Number(getSetting(db, KEYS.temporaryMaxBytes, String(config.temporaryMaxBytes))),
  };
}

export function setQuotaSettings(db: Db, patch: Partial<QuotaSettings>): QuotaSettings {
  for (const key of Object.keys(KEYS) as (keyof QuotaSettings)[]) {
    if (patch[key] === undefined) continue;
    const value = validate(key, patch[key]);
    setSetting(db, KEYS[key], String(value));
  }
  return quotaSettings(db);
}

/** A per-user override wins over the global default; NULL means "use the global". */
export function keptLimit(db: Db, userId: number): number {
  const row = db.prepare('SELECT quota_bytes FROM users WHERE id = ?').get(userId) as
    | { quota_bytes: number | null }
    | undefined;
  return row?.quota_bytes ?? quotaSettings(db).quotaBytes;
}

export function setUserQuota(db: Db, userId: number, quotaBytes: number | null): number | null {
  const value = quotaBytes === null ? null : validate('quotaBytes', quotaBytes);
  db.prepare('UPDATE users SET quota_bytes = ? WHERE id = ?').run(value, userId);
  return value;
}
