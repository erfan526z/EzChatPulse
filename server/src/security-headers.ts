import type { RequestHandler } from 'express';

/**
 * Baseline security headers for every response (HTML, API and static files).
 *
 * The app loads only its own bundle: images and media arrive as blob: URLs
 * (fetched with a bearer token), notification icons as data: URLs, and the
 * socket is same-origin. The admin page is the one screen with an inline
 * script, so its CSP allows 'unsafe-inline' for scripts; the app does not.
 */
export function securityHeaders(): RequestHandler {
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');

    const scripts = req.path.startsWith('/admin') ? "'self' 'unsafe-inline'" : "'self'";
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "img-src 'self' blob: data:",
        "media-src 'self' blob:",
        "style-src 'self' 'unsafe-inline'",
        `script-src ${scripts}`,
        "connect-src 'self'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ].join('; '),
    );
    next();
  };
}
