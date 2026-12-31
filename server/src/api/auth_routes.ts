import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { getDb, getSetting } from '../db.js';
import { register, login, requireAuth, getUserById, getPrivateUser, updateDisplayName, changePassword, setEmail, setBio, setAvatar, setAccent, setAdminCookie, clearAdminCookie } from '../auth.js';
import { isOnline, broadcastUserUpdate } from '../ws/hub.js';
import { rateLimit } from '../rate-limit.js';
import { config, isAdminUsername } from '../config.js';
import { BadRequest } from '../errors.js';
import { createChallenge, verifyChallenge } from '../services/captcha.js';
import { sendVerificationEmail, requireVerifiedEmailSetting } from '../services/verification.js';
import { requestPasswordReset, resetPassword } from '../services/password-reset.js';

const router = Router();

// ── captcha policy + failed-login tracking ──────────────────────────────

/** In-memory failed-login counters (per username, 15-minute window). */
const loginFailures = new Map<string, { count: number; firstAt: number }>();
const FAILURE_WINDOW_MS = 15 * 60_000;
const FAILURE_MAX_KEYS = 5_000;

function captchaPolicy(db: ReturnType<typeof getDb>): { enabled: boolean; threshold: number } {
  const enabled = getSetting(db, 'captcha_enabled', 'true') === 'true';
  const raw = Number(getSetting(db, 'captcha_after_failures', '3'));
  const threshold = Number.isFinite(raw) ? Math.max(0, Math.min(50, Math.trunc(raw))) : 3;
  return { enabled, threshold };
}

/** Escalating lockout: failures beyond the captcha threshold start a cooldown. */
const cooldowns = new Map<string, number>(); // username → locked until (ms)
const COOLDOWN_BASE_MS = 60_000;
const COOLDOWN_MAX_MS = 15 * 60_000;
/** failures tolerated past the captcha threshold before the lockout starts */
const COOLDOWN_GRACE = 3;

function cooldownLeftMs(key: string): number {
  const until = cooldowns.get(key) ?? 0;
  return until > Date.now() ? until - Date.now() : 0;
}

/** 60s, 120s, 240s … capped at 15 min. */
function startCooldown(key: string, overshoot: number): number {
  const ms = Math.min(COOLDOWN_BASE_MS * 2 ** Math.max(0, overshoot - 1), COOLDOWN_MAX_MS);
  if (cooldowns.size > FAILURE_MAX_KEYS) cooldowns.clear();
  cooldowns.set(key, Date.now() + ms);
  return ms;
}

function failureCount(key: string): number {
  const state = loginFailures.get(key);
  if (!state) return 0;
  if (Date.now() - state.firstAt > FAILURE_WINDOW_MS) {
    loginFailures.delete(key);
    return 0;
  }
  return state.count;
}

function recordFailure(key: string): number {
  const now = Date.now();
  const state = loginFailures.get(key);
  if (!state || now - state.firstAt > FAILURE_WINDOW_MS) {
    if (loginFailures.size > FAILURE_MAX_KEYS) loginFailures.clear();
    loginFailures.set(key, { count: 1, firstAt: now });
    return 1;
  }
  state.count += 1;
  return state.count;
}

/** Wrap an async route handler so AppError is forwarded to Express error middleware. */
function wrap(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

/** N attempts per minute per IP on auth endpoints (brute-force guard). */
function authLimiter(req: Request, res: Response, next: NextFunction): void {
  if (!rateLimit(`auth:${req.ip}`, config.authRatePerMin, 60_000)) {
    res.status(429).json({ error: 'Too many attempts — try again in a minute' });
    return;
  }
  next();
}

/**
 * What the signup form needs to know before anyone types: is registration open,
 * and is an address mandatory? Public by design — it reveals policy, not data.
 */
router.get('/registration-policy', wrap(async (_req, res) => {
  const db = getDb();
  res.json({
    open: getSetting(db, 'registration_open', process.env.REGISTRATION_OPEN ?? 'true') === 'true',
    emailRequired: requireVerifiedEmailSetting(db),
  });
}));

router.post('/register', authLimiter, wrap(async (req, res) => {
  const db = getDb();
  if (getSetting(db, 'registration_open', process.env.REGISTRATION_OPEN ?? 'true') !== 'true') {
    res.status(403).json({ error: 'Registration is currently closed' });
    return;
  }
  const { username, displayName, password, email, captchaToken, captchaAnswer } = req.body ?? {};
  if (!username || !displayName || !password) {
    res.status(400).json({ error: 'username, displayName, and password are required' });
    return;
  }
  // when the admin requires verified emails, an address is the only way to
  // become verified — refuse signups that cannot ever satisfy the policy
  if (requireVerifiedEmailSetting(db)) {
    const mail = typeof email === 'string' ? email.trim() : '';
    if (!mail) {
      res.status(400).json({ error: 'An email address is required to sign up', emailRequired: true });
      return;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) {
      res.status(400).json({ error: 'That email address does not look right', emailRequired: true });
      return;
    }
  }

  const policy = captchaPolicy(db);
  if (policy.enabled) {
    if (!captchaToken) {
      res.status(400).json({ error: 'Captcha required', captchaRequired: true, captcha: createChallenge() });
      return;
    }
    verifyChallenge(db, captchaToken, captchaAnswer); // 400 on wrong / expired / replayed
  }
  const result = register(getDb(), username, displayName, password, typeof email === 'string' ? email : undefined);
  // Best effort: a failed greeting mail must never fail the signup itself.
  if (typeof email === 'string' && email.trim()) {
    const userId = result.user.id;
    void sendVerificationEmail(db, userId).catch((err) => {
      console.error('verification mail on signup failed:', err instanceof Error ? err.message : err);
    });
  }
  res.status(201).json(result);
}));

router.post('/login', authLimiter, wrap(async (req, res) => {
  const db = getDb();
  const { username, password, captchaToken, captchaAnswer } = req.body ?? {};
  if (!username || !password) {
    res.status(400).json({ error: 'username and password are required' });
    return;
  }

  const policy = captchaPolicy(db);
  const key = String(username).trim().toLowerCase();

  const waitMs = cooldownLeftMs(key);
  if (waitMs > 0) {
    const sec = Math.ceil(waitMs / 1000);
    res.setHeader('retry-after', String(sec));
    res.status(429).json({
      error: `Too many failed attempts — try again in ${sec}s`,
      retryAfterSec: sec,
    });
    return;
  }

  const failures = failureCount(key);
  const requiresCaptcha = policy.enabled && policy.threshold > 0 && failures >= policy.threshold;

  if (requiresCaptcha) {
    if (!captchaToken) {
      res.status(400).json({
        error: 'Too many failed attempts — solve the captcha to continue',
        captchaRequired: true,
        captcha: createChallenge(),
      });
      return;
    }
    verifyChallenge(db, captchaToken, captchaAnswer);
  }

  try {
    const result = login(db, username, password);
    loginFailures.delete(key);
    cooldowns.delete(key);
    // the /admin gate cookie: set for admins, and cleared for anyone else who
    // signs in on this browser so a previous admin session does not linger
    if (isAdminUsername(result.user.username)) setAdminCookie(res, result.token);
    else clearAdminCookie(res);
    res.json({ ...result, user: { ...result.user, online: isOnline(result.user.id) } });
  } catch (err) {
    const count = recordFailure(key);
    if (policy.enabled && policy.threshold > 0 && count >= policy.threshold) {
      // a few more failures past the captcha threshold start a real cooldown,
      // so a captcha-solving script still cannot grind the password
      if (count >= policy.threshold + COOLDOWN_GRACE) {
        const ms = startCooldown(key, count - policy.threshold - COOLDOWN_GRACE + 1);
        const sec = Math.ceil(ms / 1000);
        res.setHeader('retry-after', String(sec));
        res.status(429).json({
          error: `Too many failed attempts — try again in ${sec}s`,
          retryAfterSec: sec,
          captchaRequired: true,
          captcha: createChallenge(),
        });
        return;
      }
      // hand back a challenge so the client can render it immediately
      res.status((err as { statusCode?: number }).statusCode ?? 401).json({
        error: 'Invalid username or password — captcha required from now on',
        captchaRequired: true,
        captcha: createChallenge(),
      });
      return;
    }
    throw err;
  }
}));

/**
 * Ask for a reset link. The answer is identical whether or not the address
 * exists — telling the difference would turn this into an account enumerator.
 * A "slow down" reply is the only exception, and only for a caller who already
 * made a recent request.
 */
router.post('/auth/forgot-password', authLimiter, wrap(async (req, res) => {
  const { email } = req.body ?? {};
  if (typeof email !== 'string' || !email.trim()) {
    res.status(400).json({ error: 'Enter the email address on your account' });
    return;
  }
  try {
    await requestPasswordReset(getDb(), email);
  } catch (err) {
    // cooldown is actionable feedback, not an enumeration signal
    if (err instanceof BadRequest) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    throw err;
  }
  res.json({ ok: true });
}));

/** Consume a reset link and set the new password. Public: the link is the credential. */
router.post('/auth/reset-password', authLimiter, wrap(async (req, res) => {
  const { token, password } = req.body ?? {};
  resetPassword(getDb(), token, password);
  res.json({ ok: true });
}));

router.get('/me', requireAuth, wrap(async (req, res) => {
  const db = getDb();
  const user = getPrivateUser(db, req.userId);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  res.json({
    user: { ...user, online: isOnline(user.id) },
    requireVerifiedEmail: requireVerifiedEmailSetting(db),
  });
}));

/**
 * Resend the verification email for the signed-in account.
 * Rate limited by a 60s cooldown per account (enforced in the service).
 */
router.post('/me/verify-email', requireAuth, wrap(async (req, res) => {
  const result = await sendVerificationEmail(getDb(), req.userId);
  res.json(result);
}));

/**
 * PATCH /api/me — update profile fields.
 * Body: { displayName?: string }, { currentPassword, newPassword } and/or { email }.
 * A display-name change is fanned out in real time to everyone who shares a chat
 * (email is private — never broadcast, never in public DTOs).
 */
router.patch('/me', requireAuth, wrap(async (req, res) => {
  const { displayName, currentPassword, newPassword, email, bio, avatarFileId, accent } = req.body ?? {};
  const userId = req.userId;
  let privateUser = getPrivateUser(getDb(), userId);
  if (!privateUser) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  let changed = false;
  if (displayName !== undefined) {
    updateDisplayName(getDb(), userId, displayName);
    privateUser = getPrivateUser(getDb(), userId)!;
    changed = true;
  }
  if (bio !== undefined) {
    if (typeof bio !== 'string') throw new BadRequest('bio must be a string');
    setBio(getDb(), userId, bio);
    privateUser = getPrivateUser(getDb(), userId)!;
    changed = true;
  }
  if (avatarFileId !== undefined) {
    if (avatarFileId !== null && !Number.isInteger(avatarFileId)) {
      throw new BadRequest('avatarFileId must be a file id or null');
    }
    await setAvatar(getDb(), userId, avatarFileId);
    privateUser = getPrivateUser(getDb(), userId)!;
    changed = true;
  }
  if (accent !== undefined) {
    if (accent !== null && typeof accent !== 'string') throw new BadRequest('accent must be a string or null');
    setAccent(getDb(), userId, accent);
    privateUser = getPrivateUser(getDb(), userId)!;
    changed = true;
  }
  let freshToken: string | undefined;
  if (newPassword !== undefined) {
    if (typeof currentPassword !== 'string') throw new BadRequest('currentPassword is required to change the password');
    // revokes every other session; this one keeps going with the new token
    freshToken = changePassword(getDb(), userId, currentPassword, newPassword);
    changed = true;
  }
  if (email !== undefined) {
    if (typeof email !== 'string') throw new BadRequest('email must be a string');
    privateUser = setEmail(getDb(), userId, email);
    changed = true;
    // kick off verification for the freshly set address (never blocks the response)
    void sendVerificationEmail(getDb(), userId).catch((err) => {
      console.error('verification mail on email set failed:', err instanceof Error ? err.message : err);
    });
  }
  if (!changed) throw new BadRequest('Nothing to update');
  if (displayName !== undefined || bio !== undefined || avatarFileId !== undefined) {
    // public DTO only — email never leaves this server in broadcasts
    broadcastUserUpdate(userId, { t: 'user.updated', user: getUserById(getDb(), userId) });
  }
  res.json({
    user: { ...privateUser, online: isOnline(privateUser.id) },
    ...(freshToken ? { token: freshToken } : {}),
  });
}));

export default router;
