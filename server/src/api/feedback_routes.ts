import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { getDb } from '../db.js';
import { requireAuth } from '../auth.js';
import { rateLimit } from '../rate-limit.js';
import { AppError } from '../errors.js';
import { createFeedback } from '../services/feedback.js';

const router = Router();

/** Feedback from the menu dialog: stored for the admin console, nothing else. */
router.post('/feedback', requireAuth, (req: Request, _res: Response, next: NextFunction) => {
  // generous, but stops a stuck loop from filling the table
  if (!rateLimit(`feedback:${req.userId}`, 20, 3_600_000)) {
    throw new AppError(429, 'Too much feedback in one hour. Try again later.');
  }
  next();
}, (req, res) => {
  res.status(201).json(createFeedback(getDb(), req.userId, (req.body ?? {}) as Record<string, unknown>));
});

export default router;
