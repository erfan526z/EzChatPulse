import path from 'node:path';
import type { Request, Response } from 'express';
import { isAdminSession } from '../auth.js';

/**
 * The admin console page. The page holds no data of its own — every figure and
 * action comes from /api/admin/*, which requires an admin bearer token — but it
 * should not sit in public sight either. So the server serves it only to a
 * browser holding a valid admin session cookie (set at login for an
 * ADMIN_USERNAMES account, refreshed on each authenticated request). Everyone
 * else is sent back to the app.
 *
 * Lives in its own module so the test harness can mount the same handler the
 * production server mounts.
 */
const adminPage = path.resolve(import.meta.dirname, '../../admin-page.html');

export function adminPageHandler(req: Request, res: Response): void {
  if (!isAdminSession(req)) {
    res.redirect(302, '/');
    return;
  }
  res.sendFile(adminPage);
}
