// Presentation and compatibility hints only. These strings grant no privileges.
const desktop = /(?:^|\s)EzChatPulseDesktop\/(\d+)(?:\s|$)/.exec(navigator.userAgent);
const android = /^android-v(\d+)$/.exec(new URLSearchParams(location.search).get('client') ?? '');
export const isDesktop = Boolean(desktop);
export const isAndroid = !isDesktop && Boolean(android);
export const isShell = Boolean(desktop || android);

// Consuming a chat link must not drop the Android protocol hint on reload.
export const clientHome = android ? `/?client=${android[0]}` : location.pathname;

export function clientInBackground(): boolean {
  return isShell && (document.visibilityState !== 'visible' || !document.hasFocus());
}

/** Chrome may skip history created without a user gesture, as on a cold start
 * from a notification. Forward the first system Back to our existing chat
 * layer until the user interacts with the page or the layer is popped. */
export function watchInitialAndroidBack(): void {
  const Watcher = (window as Window & {
    CloseWatcher?: new () => EventTarget & { destroy(): void };
  }).CloseWatcher;
  if (!android || !Watcher || navigator.userActivation?.hasBeenActive) return;
  const watcher = new Watcher();
  const events = new AbortController();
  const stop = () => { events.abort(); watcher.destroy(); };
  for (const event of ['pointerdown', 'keydown', 'pagehide', 'popstate']) {
    window.addEventListener(event, stop, { capture: true, signal: events.signal });
  }
  watcher.addEventListener('close', () => {
    stop();
    history.back();
  }, { once: true });
}

/** Only shells probe the public contract. Pre-versioning deployments speak v1. */
export async function compatibleClient(): Promise<boolean> {
  if (!isShell) return true;
  const response = await fetch('/api/client-info', {
    credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  if (response.status === 404) return true;
  if (!response.ok) throw new Error('Could not check the server version.');
  const info = await response.json();
  const minimum = info.minimumShell?.[desktop ? 'desktop' : 'android'];
  return Array.isArray(info.apiVersions) && info.apiVersions.includes(1) &&
    Number.isSafeInteger(minimum) && minimum > 0 && minimum <= Number((desktop ?? android)?.[1]);
}

/** The desktop window can reload or stay in the tray. Its bearer token normally
 * lasts for that window only; remembering it is an explicit sign-in choice.
 * Browsers, installed PWAs and Android use the existing origin's session. */
export const TOKEN = 'chatpulse.token';
export function getToken(): string | null {
  return (isDesktop && sessionStorage.getItem(TOKEN)) || localStorage.getItem(TOKEN);
}

export function setToken(token: string | null, remember?: boolean): void {
  if (isDesktop) {
    // Password changes replace a token without changing the original choice.
    const persist = remember ?? Boolean(localStorage.getItem(TOKEN));
    sessionStorage.removeItem(TOKEN);
    localStorage.removeItem(TOKEN);
    if (token) (persist ? localStorage : sessionStorage).setItem(TOKEN, token);
  } else if (token) localStorage.setItem(TOKEN, token);
  else localStorage.removeItem(TOKEN);
}
