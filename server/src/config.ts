import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readVapid, type Vapid } from './services/web-push.js';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  uploadsDir: string;
  dbPath: string;
  /** plain-HTTP port that 301s to https; 0 disables the listener */
  httpPort: number;
  certPath: string;
  keyPath: string;
  jwtSecret: string;
  maxUploadBytes: number;
  quotaBytes: number;
  temporaryPoolBytes: number;
  temporaryMaxBytes: number;
  maxWsFrameBytes: number;
  authRatePerMin: number;
  /** Automatic backup cadence in hours (0 disables the schedule). */
  backupIntervalHours: number;
  /** How many backups to keep before pruning the oldest. */
  backupKeep: number;
  /** Resend API key (send-only) — empty means mail is unavailable. */
  resendApiKey: string;
  /** From address for transactional mail. */
  mailFrom: string;
  /** Public origin, used to build links in emails. */
  appUrl: string;
  /** Master switch for outbound mail. */
  mailEnabled: boolean;
  vapid: Vapid | null;
}

// Assumes the server is launched from the server/ directory (npm -w server does this).
// Override with SERVER_ROOT when launching from elsewhere.
const serverRoot = path.resolve(process.env.SERVER_ROOT ?? process.cwd());

function loadOrCreateJwtSecret(dataDir: string): string {
  const fromEnv = process.env.JWT_SECRET;
  if (fromEnv) return fromEnv;
  const file = path.join(dataDir, '.jwt-secret');
  fs.mkdirSync(dataDir, { recursive: true });
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

function byteLimit(key: string, fallback: number): number {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${key} must be a non-negative integer`);
  return value;
}

export const config: Config = (() => {
  const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(serverRoot, '..', 'data'));
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  return {
    port: Number(process.env.PORT ?? 8443),
    host: process.env.HOST ?? '0.0.0.0',
    dataDir,
    uploadsDir,
    dbPath: process.env.DB_PATH ?? path.join(dataDir, 'chatpulse.db'),
    httpPort: Number(process.env.HTTP_PORT ?? 0),
    certPath: path.resolve(process.env.CERT_PATH ?? path.join(serverRoot, '..', 'certs', 'cert.pem')),
    keyPath: path.resolve(process.env.KEY_PATH ?? path.join(serverRoot, '..', 'certs', 'key.pem')),
    jwtSecret: loadOrCreateJwtSecret(dataDir),
    maxUploadBytes: Number(process.env.MAX_UPLOAD_BYTES ?? 25 * 1024 * 1024),
    quotaBytes: byteLimit('QUOTA_BYTES', 536870912),
    temporaryPoolBytes: byteLimit('TEMPORARY_POOL_BYTES', 1073741824),
    temporaryMaxBytes: byteLimit('TEMPORARY_MAX_BYTES', 10485760),
    maxWsFrameBytes: 64 * 1024,
    authRatePerMin: Number(process.env.AUTH_RATE_PER_MIN ?? 10),
    backupIntervalHours: Number(process.env.BACKUP_INTERVAL_HOURS ?? 24),
    backupKeep: Number(process.env.BACKUP_KEEP ?? 5),
    resendApiKey: process.env.RESEND_API_KEY ?? '',
    mailFrom: process.env.MAIL_FROM ?? 'EzChatPulse <noreply@example.com>',
    appUrl: (process.env.APP_URL ?? 'http://localhost:8443').replace(/\/+$/, ''),
    mailEnabled: (process.env.MAIL_ENABLED ?? '1') === '1',
    vapid: readVapid(process.env.VAPID_PRIVATE_KEY, process.env.VAPID_SUBJECT),
  };
})();

/**
 * Admin flag — comma-separated usernames via ADMIN_USERNAMES env.
 * Read lazily so tests (and restarts) can set it at any time.
 */
export function isAdminUsername(username: string): boolean {
  return (process.env.ADMIN_USERNAMES ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .includes(username.toLowerCase());
}
