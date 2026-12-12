import type { Request, Response } from 'express';
import { config } from '../config.js';
import { getDb } from '../db.js';
import { checkResetToken } from '../services/password-reset.js';

/**
 * Password-reset landing page. The emailed link opens this directly, so it has
 * to work with no session — the token in the query string is the credential.
 * The form posts to the API; the page never handles the token itself.
 *
 * Lives in its own module so the test harness can mount the same handler the
 * production server mounts (testing a re-implementation would prove nothing).
 */
export function resetPageHandler(req: Request, res: Response): void {
  const token = String(req.query.token ?? '');
  const usable = checkResetToken(getDb(), token);
  res.set('cache-control', 'no-store');
  res.status(usable ? 200 : 400).type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${usable ? 'Choose a new password' : 'Link not valid'} — EzChatPulse</title>
<style>
  :root { color-scheme: light dark }
  body { margin:0; min-height:100vh; display:grid; place-items:center; background:#0f1115;
         font-family:system-ui,-apple-system,Segoe UI,sans-serif; color:#e7e9ee }
  .card { width:min(420px,calc(100vw - 32px)); padding:32px 28px; background:#171a21;
          border:1px solid #262b35; border-radius:16px }
  h1 { font-size:19px; margin:0 0 6px }
  p.sub { color:#9aa3b2; font-size:14px; line-height:1.55; margin:0 0 22px }
  label { display:block; font-size:12px; color:#9aa3b2; margin:0 0 6px }
  input { width:100%; box-sizing:border-box; padding:12px 14px; margin-bottom:14px; border-radius:10px;
          border:1px solid #2b3140; background:#0f1115; color:#e7e9ee; font-size:15px }
  input:focus { outline:2px solid #4f46e5; outline-offset:1px }
  button { width:100%; padding:13px 18px; border:0; border-radius:10px; background:#4f46e5; color:#fff;
           font-weight:600; font-size:14px; cursor:pointer }
  button[disabled] { opacity:.55; cursor:default }
  .msg { font-size:13px; line-height:1.5; margin:14px 0 0; min-height:18px }
  .msg.err { color:#f87171 } .msg.ok { color:#4ade80 }
  a { color:#8ab4ff }
</style></head>
<body><div class="card">
  <h1>${usable ? 'Choose a new password' : 'This link is no longer valid'}</h1>
  <p class="sub">${
    usable
      ? 'Enter it twice. The link works once, and every other signed-in device will be logged out.'
      : 'Reset links work once and expire after an hour. Request a new one from the sign-in screen.'
  }</p>
  ${
    usable
      ? `<form id="f" novalidate>
    <label for="p1">New password</label>
    <input id="p1" type="password" autocomplete="new-password" minlength="8" required />
    <label for="p2">Repeat it</label>
    <input id="p2" type="password" autocomplete="new-password" minlength="8" required />
    <button id="go" type="submit">Set password</button>
    <p class="msg" id="m"></p>
  </form>`
      : `<p class="sub"><a href="${config.appUrl}">Back to EzChatPulse</a></p>`
  }
</div>
<script>
  const form = document.getElementById('f');
  if (form) {
    const m = document.getElementById('m');
    const go = document.getElementById('go');
    const say = (text, cls) => { m.textContent = text; m.className = 'msg ' + cls; };
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const p1 = document.getElementById('p1').value;
      const p2 = document.getElementById('p2').value;
      if (p1.length < 8) return say('Use at least 8 characters.', 'err');
      if (p1 !== p2) return say('The two passwords do not match.', 'err');
      go.disabled = true;
      say('Saving…', '');
      try {
        const res = await fetch('/api/auth/reset-password', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token: ${JSON.stringify(token)}, password: p1 }),
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || 'Could not reset the password');
        // replace the card rather than the form: the confirmation has to be
        // readable, and the form contains the element the message lives in
        document.querySelector('.card').innerHTML =
          '<h1>Password changed</h1>' +
          '<p class="sub">Every other signed-in device was logged out.</p>' +
          '<p class="sub"><a href="' + ${JSON.stringify(config.appUrl)} + '">Open EzChatPulse and sign in</a></p>';
      } catch (err) {
        say(err.message, 'err');
        go.disabled = false;
      }
    });
  }
</script>
</body></html>`);
}
