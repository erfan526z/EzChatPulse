import { Router, type RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { requireAuth } from '../auth.js';
import { getDb } from '../db.js';
import { AppError, Unauthorized } from '../errors.js';
import { rateLimit } from '../rate-limit.js';
import { notificationSettings, setDigest, subscribe, unsubscribe } from '../services/notification-settings.js';

const router = Router();
router.use(requireAuth);
const limit: RequestHandler = (req, _res, next) => {
  if (!rateLimit(`notify:${req.userId}`, 30, 60_000)) throw new AppError(429, 'Too many changes. Try again shortly.');
  next();
};

router.get('/', (req, res) => {
  res.json(notificationSettings(getDb(), req.userId));
});

router.put('/digest', limit, (req, res) => {
  setDigest(getDb(), req.userId, req.body?.digest);
  res.json(notificationSettings(getDb(), req.userId));
});

router.put('/push', limit, (req, res) => {
  // requireAuth has already verified this token. Keep only the expiry, never the token.
  const claims = jwt.decode(req.headers.authorization!.slice(7));
  if (!claims || typeof claims === 'string' || !claims.exp) throw new Unauthorized('Session expiry required');
  subscribe(getDb(), req.userId, req.body, claims.exp * 1000);
  res.json({ ok: true });
});

router.delete('/push', (req, res) => {
  unsubscribe(getDb(), req.userId, req.body?.endpoint);
  res.json({ ok: true });
});

export default router;
