import { api, ApiError, getToken } from './api';
import { isDesktop, isShell, TOKEN } from './client';
import { logout } from './push';

let checking = false;

/** Tray windows can outlive a session. Ask the authenticated endpoint to
 * confirm expiry or revocation; a network failure must never erase a login. */
export async function checkClientSession(): Promise<void> {
  const token = getToken();
  if (!isShell || checking || !token) return;
  checking = true;
  try {
    await api.me(AbortSignal.timeout(8000));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401 && getToken() === token) await logout();
  } finally { checking = false; }
}

export function watchClientSession(reopen: () => void): void {
  // Android and browser windows share the login. Do not leave an old account's
  // socket or conversations open after another window signs out or switches.
  if (!isDesktop) window.addEventListener('storage', event => {
    if (event.storageArea === localStorage && (event.key === TOKEN || event.key === null)) reopen();
  });
  if (isShell) window.addEventListener('focus', checkClientSession);
  if (isDesktop) window.setInterval(checkClientSession, 5 * 60_000);
}
