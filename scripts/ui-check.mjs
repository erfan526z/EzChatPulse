/**
 * UI regression checks against a running dev stack (:5173 + :8443).
 *
 *   npm run ui:check            # or: node scripts/ui-check.mjs
 *
 * Needs playwright-core reachable (a dev dependency, or PLAYWRIGHT_CORE=/path/to/it)
 * and a Chromium (Playwright's own, or CHROME_PATH=/path/to/chrome).
 *
 * These assert the invariants that are easy to break silently: the design
 * tokens, the bubble chain geometry, the layout ladder, and the three screens
 * that open from the chat (profile, group info, settings). They are deliberately
 * DOM-measured (computed styles, bounding boxes, hit tests) rather than
 * markup-string checks — CP-24 was invisible in the DOM and only showed up when
 * geometry was asserted.
 */
import { createRequire } from 'node:module';
import { createECDH, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url).pathname;
const require = createRequire(ROOT + 'package.json');

/**
 * Resolve the browser without baking one machine's paths into a public repo.
 * Order: explicit env var, then the project's own node_modules, then the
 * Playwright-installed browsers directory.
 */
function resolvePlaywright() {
  const tries = [process.env.PLAYWRIGHT_CORE, 'playwright-core', 'playwright'].filter(Boolean);
  for (const t of tries) {
    try {
      return require.resolve(t);
    } catch {
      /* try the next candidate */
    }
  }
  console.error('playwright-core not found — install it, or set PLAYWRIGHT_CORE to its directory');
  process.exit(2);
}

const PLAYWRIGHT = resolvePlaywright();
const CHROME = process.env.CHROME_PATH ?? ''; // resolved from Playwright below when unset
const BASE = process.env.UI_BASE ?? 'http://localhost:5173';
const USER = process.env.UI_USER ?? 'demo';
const PASS = process.env.UI_PASS ?? 'demopass123';

if (CHROME && !existsSync(CHROME)) {
  console.error(`Chromium not found at ${CHROME} (set CHROME_PATH)`);
  process.exit(2);
}

const { chromium } = require(PLAYWRIGHT);

let pass = 0;
const failures = [];
function check(label, ok, detail = '') {
  if (ok) {
    pass++;
    console.log(`  ok   ${label}${detail ? ' — ' + detail : ''}`);
  } else {
    failures.push(label);
    console.log(`  FAIL ${label}${detail ? ' — ' + detail : ''}`);
  }
}

const auth = await (await fetch(`${BASE}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: USER, password: PASS }),
})).json();
if (!auth.token) {
  console.error(`login failed for ${USER} — is the dev stack up and seeded? (scripts/dev-ui.sh)`);
  process.exit(2);
}

// CHROME is optional: without it Playwright uses the browser it installed
const browser = await chromium.launch({
  ...(CHROME ? { executablePath: CHROME } : {}),
  headless: true,
  args: ['--no-proxy-server'],
});

// A long-running Vite server appends ?t=... after an edit. Importing the
// unversioned path would create a second store or disconnected ChatSocket.
function installModuleHelper() {
  window.appModule = path => {
    const url = new URL(`/src/${path}.ts`, location.href).href;
    const loaded = performance.getEntriesByType('resource').find(r => r.name === url || r.name.startsWith(url + '?'));
    return import(loaded?.name ?? url);
  };
}

async function session(width, height) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  await ctx.addInitScript(installModuleHelper);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((t) => localStorage.setItem('chatpulse.token', t), auth.token);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  return { ctx, page, errors };
}

const openChat = async (page, name) => {
  await page.locator('.chat-item').filter({ hasText: name }).first().click();
  await page.waitForSelector('.msg-row', { timeout: 15000 });
  await page.waitForTimeout(600);
};





// ── message search: send a word, find it, jump to it ─────────────────────
{
  const { ctx, page, errors } = await session(390, 844);
  const word = `zebrafish${Date.now() % 100000}`; // unique per run
  await openChat(page, 'Our Group');

  // a message that only this run could produce
  await page.fill('#msg-input', `${word} quarantine protocol`);
  await page.press('#msg-input', 'Enter');
  await page.waitForFunction((w) => document.body.innerText.includes(w), word, { timeout: 15000 });

  // leave the conversation so the sidebar search is reachable
  await page.click('#chat-header .back-btn');
  await page.waitForTimeout(400);

  await page.fill('#sidebar-search', word);
  await page.waitForTimeout(1200); // debounce + request
  const results = await page.evaluate(() => ({
    section: document.querySelector('.search-section')?.textContent ?? '',
    hits: [...document.querySelectorAll('.search-hit')].map((h) => ({
      title: h.querySelector('.search-hit-title')?.textContent,
      text: h.querySelector('.search-hit-text')?.textContent,
    })),
  }));
  check('search finds the message and names its chat', results.hits.length >= 1 && /Our Group/.test(results.hits[0]?.title ?? ''), JSON.stringify(results.hits[0] ?? null));
  check('the hit is grouped under a Messages heading', /Messages/i.test(results.section), results.section);

  // opening a hit lands on that message, not on the newest page
  await page.click('.search-hit');
  await page.waitForTimeout(1500);
  const landed = await page.evaluate(() => ({
    headerShown: document.querySelector('#chat-header')?.getBoundingClientRect().width > 0,
    flashed: Boolean(document.querySelector('.msg-row.flash')),
    textOnScreen: document.body.innerText.includes('quarantine'),
  }));
  check('opening a hit shows the conversation at that message', landed.headerShown && landed.flashed, JSON.stringify(landed));
  check('no JS errors (message search)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ── forgot password: the affordance, the neutral answer, the landing page ──
{
  const API = process.env.API_BASE ?? 'https://localhost:8443';
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#login-form', { timeout: 20000 });

  check('sign-in offers a password reset', await page.evaluate(() => Boolean(document.querySelector('#btn-forgot'))));
  await page.click('#btn-forgot');
  await page.waitForTimeout(200);
  check('it asks for the account address', await page.evaluate(() => {
    const box = document.querySelector('#forgot-box');
    return Boolean(box && !box.classList.contains('hidden') && document.querySelector('#f-forgot-email'));
  }));

  // an address with no account must look identical to one that exists
  await page.fill('#f-forgot-email', 'nobody-at-all@example.com');
  await page.click('#btn-forgot-send');
  await page.waitForTimeout(1200);
  const answer = await page.evaluate(() => document.querySelector('#forgot-msg')?.textContent?.trim() ?? '');
  check(
    'unknown address gets the neutral answer',
    /if that address has an account/i.test(answer),
    JSON.stringify(answer),
  );

  // and it can be dismissed without reloading the page
  await page.click('#btn-forgot-cancel');
  await page.waitForTimeout(200);
  check('the reset panel can be dismissed back to sign-in', await page.evaluate(() => {
    const box = document.querySelector('#forgot-box');
    const link = document.querySelector('#forgot-link');
    return box.classList.contains('hidden') && !link.classList.contains('hidden');
  }));

  // the landing page refuses a dead link without showing a form
  const dead = await page.goto(`${API}/reset?token=not-a-real-token`, { waitUntil: 'domcontentloaded' });
  const deadText = await page.evaluate(() => document.body.innerText);
  check(
    'a dead reset link explains itself and offers no form',
    dead?.status() === 400 && /no longer valid/i.test(deadText) && !(await page.evaluate(() => Boolean(document.querySelector('#f')))),
    `status ${dead?.status()}`,
  );
  check('no JS errors (forgot password)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}


// ── the icon pack: sprite mounted, every reference resolves, no glyphs left ──
{
  const { ctx, page, errors } = await session(390, 844);
  await page.waitForTimeout(600);

  const sprite = await page.evaluate(() => ({
    mounted: Boolean(document.querySelector('#icon-sprite symbol')),
    symbols: document.querySelectorAll('#icon-sprite symbol').length,
  }));
  check('the icon sprite is mounted', sprite.mounted && sprite.symbols >= 20, JSON.stringify(sprite));

  // a broken <use> renders as nothing at all — the silent failure worth asserting
  const refs = await page.evaluate(() => {
    const uses = [...document.querySelectorAll('svg.icon use')];
    const broken = uses
      .map((u) => (u.getAttribute('href') || '').slice(1))
      .filter((id) => !document.getElementById(id));
    return { total: uses.length, broken };
  });
  check('every icon reference resolves to a symbol', refs.broken.length === 0 && refs.total > 0, JSON.stringify(refs));

  const composer = await page.evaluate(() =>
    ['attach-btn', 'emoji-btn', 'send-btn'].map((id) => Boolean(document.querySelector(`#${id} svg.icon use`))),
  );
  check('composer uses pack icons (attach · emoji · send)', composer.every(Boolean), JSON.stringify(composer));

  const leftovers = await page.evaluate(() => {
    const text = document.body.innerText;
    return ['＋', '😊', '➤', '‹', '✕', '✓', '✓✓', '⬇'].filter((g) => text.includes(g));
  });
  check('no text glyphs stand in for icons', leftovers.length === 0, JSON.stringify(leftovers));

  // open a conversation: back chevron, ticks and the send plane in place
  await openChat(page, 'Our Group');
  await page.waitForTimeout(700);
  const chatIcons = await page.evaluate(() => ({
    back: Boolean(document.querySelector('#chat-header svg.icon use')),
    ticks: document.querySelectorAll('.msg-ticks svg.icon use').length,
    send: Boolean(document.querySelector('#send-btn svg.icon use')),
  }));
  check('conversation carries back, ticks and send icons', chatIcons.back && chatIcons.send && chatIcons.ticks > 0, JSON.stringify(chatIcons));

  // the drawer and settings use the pack too — these were the last two screens
  // still carrying glyph stand-ins. On a phone the sidebar is hidden while a
  // conversation is open, so return to the list first.
  await page.click('#chat-header .back-btn');
  await page.waitForTimeout(500);
  await page.click('#btn-drawer');
  await page.waitForTimeout(500);
  const drawer = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('.drawer-item')].map((r) => Boolean(r.querySelector('svg.icon use'))),
    logout: Boolean(document.querySelector('.drawer-foot svg.icon use, .drawer-foot .icon')),
    stacked: [...document.querySelectorAll('.drawer-item')].some((r) => {
      const icon = r.querySelector('svg.icon');
      const text = [...r.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
      if (!icon || !text) return false;
      const a = icon.getBoundingClientRect(), b = r.getBoundingClientRect();
      // icon should sit on the same line as the label, not above it
      return a.bottom > b.bottom - 2;
    }),
  }));
  check('every drawer row carries an icon', drawer.rows.length > 0 && drawer.rows.every(Boolean), JSON.stringify(drawer.rows));
  check('drawer icons sit beside their labels', drawer.stacked === false, String(drawer.stacked));
  check('log out carries the door icon', drawer.logout === true, String(drawer.logout));

  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.click('#btn-me');
  await page.waitForTimeout(900);
  const setIcons = await page.evaluate(() => ({
    chevrons: document.querySelectorAll('.set-chev svg.icon use').length,
    glyph: document.body.innerText.includes('›'),
  }));

  const profileIcons = await page.evaluate(() => {
    const link = document.querySelector('.set-link');
    const logout = document.querySelector('.set-row.danger');
    const iconColour = logout ? getComputedStyle(logout.querySelector('.icon')).color : null;
    const labelColour = logout ? getComputedStyle(logout.querySelector('.label')).color : null;
    return {
      editLink: Boolean(link?.querySelector('svg.icon')),
      logoutDoor: Boolean(logout?.querySelector('svg.icon')),
      sameColour: iconColour === labelColour,
    };
  });
  check('the profile Edit link carries the pen', profileIcons.editLink, JSON.stringify(profileIcons));
  check('log out carries the door in the danger colour', profileIcons.logoutDoor && profileIcons.sameColour, JSON.stringify(profileIcons));

  check('settings chevrons come from the pack', setIcons.chevrons > 0 && !setIcons.glyph, JSON.stringify(setIcons));

  check('no JS errors (icon pack)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}


// ── native clients: hosted desktop window and Android browser session ───
{
  const ctx = await browser.newContext({
    viewport: { width: 1080, height: 760 },
    userAgent: 'Mozilla/5.0 EzChatPulseDesktop/1',
  });
  await ctx.addInitScript(installModuleHelper);
  const errors = [];
  ctx.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    window.notices = [];
    window.activations = [];
    window.chrome.webview = { postMessage: value => window.activations.push(value) };
    window.Notification = class {
      static permission = 'granted';
      constructor(title, options) {
        Object.assign(this, { title, ...options, closed: false });
        window.notices.push(this);
      }
      close() { this.closed = true; this.onclose?.(); }
    };
  });
  const versions = [];
  await ctx.route('**/api/client-info', route => {
    versions.push(route.request().headers().authorization);
    return route.continue();
  });
  await page.goto(BASE);
  const remember = page.locator('#remember-client');
  await remember.waitFor();
  check('desktop sign-in defaults to a window session and fits the card', !await remember.isChecked() &&
    await remember.evaluate(el => el.closest('form').scrollWidth <= el.closest('form').clientWidth));
  const login = async (target, keep) => {
    await target.fill('#f-username', USER);
    await target.fill('#f-password', PASS);
    await target.locator('#remember-client').setChecked(keep);
    await target.click('#login-submit');
    await target.waitForSelector('.chat-item');
  };
  await login(page, false);
  check('desktop login does not leave a persistent bearer token or admin cookie',
    await page.evaluate(() => !!sessionStorage.getItem('chatpulse.token') && !localStorage.getItem('chatpulse.token'))
    && (await ctx.cookies()).length === 0);
  check('desktop clears the password and keeps the selected token lifetime on refresh',
    await page.evaluate(async () => {
      const { getToken, setToken } = await window.appModule('client');
      setToken(getToken());
      return !document.querySelector('#f-password').value && !!sessionStorage.getItem('chatpulse.token') &&
        !localStorage.getItem('chatpulse.token');
    }));
  const uploaded = await page.evaluate(async () => {
    const { api, authedFileUrl, forgetFile } = await window.appModule('api');
    const body = 'desktop upload ' + crypto.randomUUID();
    const { file } = await api.upload(new File([body], 'test.txt', { type: 'text/plain' }), undefined, 'temporary');
    const original = window.fetch;
    let policy;
    window.fetch = (url, opts) => {
      if (url === file.url) policy = opts.cache;
      return original(url, opts);
    };
    try {
      const content = await (await fetch(await authedFileUrl(file.url))).text();
      return { correct: file.temporary && content === body, policy };
    } finally { window.fetch = original; forgetFile(file.id); await api.deleteFile(file.id); }
  });
  check('an authenticated desktop upload and download leave no browser admin cookie',
    uploaded.correct && (await ctx.cookies()).length === 0);
  check('desktop attachments stay out of the persistent HTTP cache', uploaded.policy === 'no-store');
  await page.reload();
  await page.waitForSelector('.chat-item');
  check('desktop can reload in place and the version probe sends no session',
    versions.length === 2 && versions.every(v => !v));
  await page.click('#btn-me');
  await page.waitForSelector('#set-offline-notifications:not([hidden])');
  check('desktop offers digests and tray notifications without a browser push toggle',
    await page.locator('[data-digest=off]').isVisible() && await page.locator('#set-push').count() === 0);
  await page.getByLabel('Notifications on this device').click();
  await page.locator('[data-sound=silent]').click();
  await page.keyboard.press('Escape');
  await page.waitForSelector('.settings-screen', { state: 'detached' });
  const result = await page.evaluate(async () => {
    const { notifyMessage, setNotifyPrefs } = await window.appModule('ui/notifications');
    const { store } = await window.appModule('store');
    const chat = [...store.state.chats.values()].find(c => c.name === 'Our Group');
    const message = { text: 'synthetic preview', kind: 'text', senderId: -1 };
    await notifyMessage(chat, message);
    await notifyMessage(chat, message);
    const [first, second] = window.notices;
    second.onclick();
    setNotifyPrefs({ showText: false });
    await notifyMessage(chat, message);
    const third = window.notices[2];
    setNotifyPrefs({ enabled: false });
    return {
      merged: first.closed && first.body === message.text && second.body === '2 new messages' && second.silent,
      opened: second.closed && store.state.activeChatId === chat.id,
      private: third.body === '1 new message' && third.closed,
    };
  });
  check('desktop merges a burst and preserves silent mode', result.merged);
  check('clicking the desktop notification opens its conversation', result.opened);
  check('activation sends only the fixed restore message to WebView2',
    await page.evaluate(() => JSON.stringify(window.activations) === '["ezchatpulse:activate"]'));
  check('desktop hides previews on request and clears notices on opt-out', result.private);
  // Replay an already delivered message instead of relying on the order of the
  // demo data. Never forward a test read receipt to the server.
  await page.waitForSelector('.msg-row');
  await page.fill('#msg-input', 'session-only draft');
  await page.waitForFunction(() => Object.keys(sessionStorage).some(k => k.startsWith('chatpulse.drafts.v1.')));
  check('default desktop drafts stay in the window and are private to the signed-in account',
    await page.evaluate(async () => {
      const { getDraft, useDesktopDrafts } = await window.appModule('ui/drafts');
      const { store } = await window.appModule('store');
      const id = store.state.session.user.id;
      const chatId = store.state.activeChatId;
      useDesktopDrafts(id + 1, sessionStorage);
      const other = getDraft(chatId);
      useDesktopDrafts(id, sessionStorage);
      return other === undefined && getDraft(chatId)?.text === 'session-only draft' &&
        !Object.keys(localStorage).some(k => k.startsWith('chatpulse.drafts.'));
    }));
  const tray = await page.evaluate(async () => {
    const { store } = await window.appModule('store');
    const { socket } = await window.appModule('ws');
    const { api } = await window.appModule('api');
    const { setNotifyPrefs } = await window.appModule('ui/notifications');
    const chat = [...store.state.chats.values()].find(c => store.chatTitle(c) === 'Sina');
    const { messages } = await api.messages(chat.id);
    const msg = messages.find(m => m.senderId !== store.state.session.user.id);
    const send = socket.send;
    const reads = [];
    socket.send = m => { if (m.t === 'read') reads.push(m); };
    try {
      setNotifyPrefs({ enabled: true });
      socket.dispatch({ t: 'msg.new', msg });
      window.notices.at(-1).onclick();
      const deadline = performance.now() + 4000;
      while (chat.loadingHistory && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
      const history = store.activeChat() === chat && chat.messages.length === messages.length && messages.length > 1;
      reads.length = 0;
      const before = chat.unread;
      Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });
      socket.dispatch({ t: 'msg.new', msg });
      const notice = window.notices.at(-1);
      const held = !reads.length && chat.unread === before + 1 && !notice.closed;
      Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true });
      window.dispatchEvent(new Event('focus'));
      return { history, held, restored: chat.unread === 0 && reads.length === 1 && reads[0].cid === chat.id && notice.closed };
    } finally {
      socket.send = send;
      delete document.hasFocus;
      setNotifyPrefs({ enabled: false });
    }
  });
  check('opening an incoming notice loads the rest of the conversation', tray.history);
  check('a background desktop window leaves new messages unread', tray.held);
  check('restoring the active conversation clears its notice and acknowledges it', tray.restored);
  await page.close();
  const again = await ctx.newPage();
  await again.goto(BASE);
  await again.waitForSelector('#login-submit');
  check('quitting the default desktop session requires a fresh login',
    await again.evaluate(() => !sessionStorage.getItem('chatpulse.token') && !localStorage.getItem('chatpulse.token')));
  await login(again, true);
  await openChat(again, 'Our Group');
  check('the next sign-in has no draft from the closed window', await again.inputValue('#msg-input') === '');
  await again.fill('#msg-input', 'remembered desktop draft');
  await again.waitForFunction(() => Object.keys(localStorage).some(k => k.startsWith('chatpulse.drafts.v1.')));
  await again.close();
  const remembered = await ctx.newPage();
  await remembered.goto(BASE);
  await remembered.waitForSelector('.chat-item');
  check('remembering a desktop session survives a new window', await remembered.evaluate(() =>
    !!localStorage.getItem('chatpulse.token') && !sessionStorage.getItem('chatpulse.token')));
  await openChat(remembered, 'Our Group');
  check('a remembered desktop session restores its draft', await remembered.inputValue('#msg-input') === 'remembered desktop draft');
  await remembered.route('**/api/me', r => r.fulfill({ status: 503 }));
  await remembered.reload();
  await remembered.waitForSelector('#login-view [role=alert]');
  check('temporary server failure preserves a remembered desktop session',
    await remembered.evaluate(() => !!localStorage.getItem('chatpulse.token')));
  await remembered.unroute('**/api/me');
  await remembered.click('#login-view [role=alert] button');
  await remembered.waitForSelector('.chat-item');
  await remembered.click('#btn-me');
  await remembered.click('#set-account .danger');
  await remembered.waitForSelector('#login-submit');
  check('desktop logout clears both session stores', await remembered.evaluate(() =>
    !localStorage.getItem('chatpulse.token') && !sessionStorage.getItem('chatpulse.token')));
  await remembered.route('**/api/client-info', route => route.abort());
  await remembered.reload();
  await remembered.waitForSelector('#login-view [role=alert]');
  check('a failed compatibility request offers a retry without showing a login form',
    await remembered.locator('#login-view [role=alert] button').isVisible() && !await remembered.locator('#login-form').count());
  await remembered.route('**/api/client-info', route => route.fulfill({ json: {
    apiVersions: [1], minimumShell: { desktop: 2, android: 1 },
  } }));
  await remembered.reload();
  await remembered.waitForSelector('#login-view [role=alert]');
  check('a required shell upgrade is explained before collecting credentials',
    /update/i.test(await remembered.innerText('#login-view')) && !await remembered.locator('#f-password').count());
  await remembered.route('**/api/client-info', route => route.fulfill({ status: 404 }));
  await remembered.reload();
  await remembered.waitForSelector('#login-form');
  check('a server predating version discovery still opens in the desktop app',
    await remembered.locator('#remember-client').isVisible());
  await remembered.evaluate(() => localStorage.setItem('chatpulse.token', 'expired-test-session'));
  await remembered.reload();
  await remembered.waitForSelector('#login-submit');
  check('a 401 clears an expired desktop token and offers sign-in',
    await remembered.evaluate(() => !sessionStorage.getItem('chatpulse.token') && !localStorage.getItem('chatpulse.token')));
  await remembered.evaluate(token => sessionStorage.setItem('chatpulse.token', token), auth.token);
  await remembered.reload();
  await remembered.waitForSelector('.chat-item');
  await remembered.route('**/api/me', route => route.fulfill({ status: 401 }));
  await remembered.evaluate(() => window.dispatchEvent(new Event('focus')));
  await remembered.waitForSelector('#login-submit');
  check('restoring a desktop window rechecks a session revoked while it was in the tray',
    await remembered.evaluate(() => !sessionStorage.getItem('chatpulse.token') && !localStorage.getItem('chatpulse.token')));
  check('no JS errors (desktop client)', !errors.length, errors.join(' | '));
  await ctx.close();

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.addInitScript(installModuleHelper);
  const mobile = await phone.newPage();
  mobile.on('pageerror', e => errors.push(e.message));
  const chats = await (await fetch(`${BASE}/api/chats`, { headers: { authorization: `Bearer ${auth.token}` } })).json();
  const group = chats.chats.find(c => c.name === 'Our Group');
  await mobile.goto(BASE);
  await mobile.waitForSelector('#login-submit');
  check('the normal phone sign-in screen stays unchanged', !await mobile.locator('#remember-client').count());
  await mobile.setViewportSize({ width: 390, height: 397 });
  await mobile.focus('#f-password');
  check('the keyboard-height Android sign-in view keeps the primary button in reach',
    await mobile.evaluate(() => document.querySelector('#login-submit').getBoundingClientRect().bottom <= innerHeight));
  await mobile.locator('[data-tab=register]').click();
  await mobile.locator('#login-submit').scrollIntoViewIfNeeded();
  check('the longer signup form scrolls above the Android keyboard', await mobile.evaluate(() =>
    document.querySelector('#login-view').scrollTop > 0 &&
    document.querySelector('#login-submit').getBoundingClientRect().bottom <= innerHeight + 1));
  await mobile.setViewportSize({ width: 390, height: 844 });
  await mobile.evaluate(token => localStorage.setItem('chatpulse.token', token), auth.token);
  await mobile.goto(`${BASE}/?open=${group.id}&client=android-v1`);
  await mobile.waitForSelector('.msg-row');
  await mobile.waitForSelector('.conn-online', { state: 'attached' });
  check('Android shares the site session and consumes the chat link without losing the client version',
    /Our Group/.test(await mobile.innerText('#chat-header')) && new URL(mobile.url()).search === '?client=android-v1');
  check('the Android conversation fits 390 × 844 including the composer', await mobile.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth && document.querySelector('#composer').getBoundingClientRect().bottom <= innerHeight + 1));
  check('an Android chat left in the background stays unread until the app is visible', await mobile.evaluate(async () => {
    const { store } = await window.appModule('store');
    const { socket } = await window.appModule('ws');
    const chat = store.activeChat();
    const incoming = chat.messages.find(m => m.senderId !== store.state.session.user.id);
    const start = chat.unread;
    const send = socket.send;
    const reads = [];
    socket.send = m => { if (m.t === 'read') reads.push(m); };
    try {
      Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      socket.dispatch({ t: 'msg.new', msg: incoming });
      if (chat.unread !== start + 1 || reads.length) return false;
      delete document.visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
      return chat.unread === 0 && reads.length === 1 && reads[0].cid === chat.id;
    } finally {
      delete document.visibilityState;
      delete document.hasFocus;
      socket.send = send;
    }
  }));
  // Hold the normal backoff long enough that only foregrounding the activity
  // can reconnect it. Android often resumes with the previous timer frozen.
  await mobile.evaluate(async () => {
    const { socket } = await window.appModule('ws');
    socket.reconnectDelay = 60_000;
    socket.ws.close();
  });
  await mobile.waitForSelector('.conn-offline', { state: 'attached' });
  let reopened = 0;
  mobile.on('websocket', () => { reopened++; });
  const caughtUp = mobile.waitForResponse(r => r.url().includes(`/api/chats/${group.id}/messages?since=`),
    { timeout: 8000 });
  const delayedRead = await mobile.evaluate(async () => {
    const { store } = await window.appModule('store');
    const { socket } = await window.appModule('ws');
    store.activeChat().unread = 1;
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
    return store.activeChat().unread === 1 && socket.retryTimer === undefined;
  });
  await caughtUp;
  await mobile.waitForSelector('.conn-online', { state: 'attached' });
  await mobile.waitForFunction(async () => (await window.appModule('store')).store.activeChat().unread === 0);
  check('resuming Android starts one immediate reconnect and acknowledges after catch-up', delayedRead && reopened === 1);
  await mobile.evaluate(async () => {
    const { socket } = await window.appModule('ws');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    socket.ws.close();
  });
  await mobile.waitForSelector('.conn-offline', { state: 'attached' });
  const paused = await mobile.evaluate(async () => {
    const { socket } = await window.appModule('ws');
    window.dispatchEvent(new Event('online'));
    const idle = socket.retryTimer === undefined && socket.ws.readyState === WebSocket.CLOSED;
    delete document.visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
    return idle;
  });
  await mobile.waitForSelector('.conn-online', { state: 'attached' });
  check('a disconnected Android activity defers retries while hidden and reconnects on return', paused && reopened === 2);
  await mobile.goBack();
  await mobile.waitForSelector('.chat-item');
  check('Android back returns to the list', await mobile.locator('#sidebar').isVisible() && !errors.length, errors.join(' | '));
  // Chrome's Android Back may skip programmatically created history when
  // an external notification is opened before the first in-page gesture.
  await mobile.addInitScript(() => {
    Object.defineProperty(navigator, 'userActivation', { value: { hasBeenActive: false } });
    const BrowserWatcher = window.CloseWatcher;
    window.CloseWatcher = class extends BrowserWatcher {
      constructor(...args) { super(...args); window.chatWatcher = this; }
    };
  });
  await mobile.goto(`${BASE}/?open=${group.id}&client=android-v1`);
  await mobile.waitForSelector('.msg-row');
  await mobile.evaluate(() => window.chatWatcher.requestClose());
  await mobile.waitForSelector('.chat-item');
  check('the first Android system Back after a notification also stays in the app',
    await mobile.locator('#sidebar').isVisible() && new URL(mobile.url()).search === '?client=android-v1' &&
    !errors.length, errors.join(' | '));
  await mobile.route('**/api/client-info', route => route.fulfill({ json: {
    apiVersions: [1], minimumShell: { desktop: 1, android: 2 },
  } }));
  await mobile.reload();
  await mobile.waitForSelector('#login-view [role=alert]');
  check('Android still checks its own minimum version on reload after following a link',
    /update/i.test(await mobile.innerText('#login-view')) &&
    await mobile.evaluate(() => !!localStorage.getItem('chatpulse.token')));
  await mobile.unroute('**/api/client-info');
  await mobile.reload();
  await mobile.waitForSelector('.chat-item');
  const browserTab = await phone.newPage();
  await browserTab.goto(BASE);
  await browserTab.waitForSelector('.chat-item');
  await browserTab.click('#btn-me');
  await browserTab.click('#set-account .danger');
  await browserTab.waitForSelector('#login-submit');
  await mobile.waitForSelector('#login-submit');
  check('signing out in the browser also closes the Android conversation session',
    !await mobile.locator('.chat-item').count() && !errors.length, errors.join(' | '));
  await mobile.evaluate(() => localStorage.setItem('chatpulse.token', 'old-session'));
  await mobile.route('**/api/me', async route => {
    await browserTab.evaluate(token => localStorage.setItem('chatpulse.token', token), auth.token);
    await route.fulfill({ status: 401 });
  }, { times: 1 });
  await mobile.reload();
  await mobile.waitForSelector('.chat-item');
  check('a delayed rejection of an old session leaves a newer browser login intact',
    await mobile.evaluate(token => localStorage.getItem('chatpulse.token') === token, auth.token) && !errors.length,
    errors.join(' | '));
  await phone.close();
}

// ── notifications: the "tab is alive" path ────────────────────────────────
{
  const { ctx, page, errors } = await session(390, 844);
  await ctx.grantPermissions(['notifications'], { origin: BASE });
  await page.waitForTimeout(600);

  // the worker registers even when notifications are off — it also serves clicks
  const sw = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return { scope: reg.scope, hasShow: typeof reg.showNotification === 'function' };
  });
  check('the service worker registers', sw.scope.startsWith(BASE) && sw.hasShow, JSON.stringify(sw));

  await page.click('#btn-me');
  await page.waitForTimeout(900);

  const section = await page.evaluate(() => {
    const sec = document.querySelector('#set-notifications');
    if (!sec) return null;
    return {
      navItem: [...document.querySelectorAll('.set-nav-item')].some((n) => /Notifications/.test(n.textContent || '')),
      rows: sec.querySelectorAll('.set-row').length,
      switches: sec.querySelectorAll('.set-switch:not(#set-push)').length,
      chips: [...sec.querySelectorAll('[data-sound]')].map((c) => c.textContent),
    };
  });
  check('settings has a Notifications section with its nav entry', Boolean(section?.navItem), JSON.stringify(section));
  check('notifications offers master + text toggles and three sound modes',
    section?.switches === 2 && section.chips.join(',') === 'Silent,System,Tab', JSON.stringify(section));

  // master on → permission granted in this context → persists
  const master = page.locator('#set-notifications .set-switch').first();
  await master.click();
  await page.waitForTimeout(500);
  const afterOn = await page.evaluate(() => JSON.parse(localStorage.getItem('chatpulse.notify.v1') || '{}'));
  check('the master toggle turns on when permission is granted', afterOn.enabled === true, JSON.stringify(afterOn));

  // the two dependent controls are dead while the master is off
  await master.click();
  await page.waitForTimeout(300);
  const afterOff = await page.evaluate(() => {
    const sec = document.querySelector('#set-notifications');
    const switches = [...sec.querySelectorAll('.set-switch')];
    const chips = [...sec.querySelectorAll('[data-sound]')];
    return {
      enabled: JSON.parse(localStorage.getItem('chatpulse.notify.v1') || '{}').enabled,
      textDisabled: switches[1].disabled,
      chipsDisabled: chips.every((c) => c.disabled),
    };
  });
  check('turning notifications off disables text and sound', afterOff.enabled === false && afterOff.textDisabled && afterOff.chipsDisabled, JSON.stringify(afterOff));

  // sound mode persists
  await master.click();
  await page.waitForTimeout(300);
  await page.locator('#set-notifications .set-chip', { hasText: 'Tab' }).click();
  const sound = await page.evaluate(() => JSON.parse(localStorage.getItem('chatpulse.notify.v1') || '{}').sound);
  check('sound mode persists', sound === 'tab', String(sound));

  check('no JS errors (notifications)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ── offline notifications: real worker, simulated browser enrollment and mail settings ──
{
  const { ctx, page, errors } = await session(390, 844);
  await ctx.grantPermissions(['notifications'], { origin: BASE });
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  const settings = {
    digest: 'off', mailAvailable: true, emailVerified: true,
    pushPublicKey: createECDH('prime256v1').generateKeys().toString('base64url'),
  };
  const sub = {
    endpoint: 'https://fcm.googleapis.com/wp/synthetic-ui-check',
    keys: { p256dh: createECDH('prime256v1').generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
  const changes = [];
  await page.route('**/api/notifications**', async route => {
    const req = route.request();
    if (req.url().endsWith('/push')) {
      changes.push([req.method(), req.postDataJSON().endpoint === sub.endpoint]);
      return route.fulfill({ json: { ok: true } });
    }
    if (req.url().endsWith('/digest')) settings.digest = req.postDataJSON().digest;
    await route.fulfill({ json: settings });
  });
  await page.evaluate(data => {
    let active = null;
    PushManager.prototype.getSubscription = async () => active;
    PushManager.prototype.subscribe = async options => {
      if (!options.userVisibleOnly || options.applicationServerKey?.length !== 65) throw new Error('Bad VAPID key');
      active = { ...data, toJSON: () => data, unsubscribe: async () => { active = null; return true; } };
      return active;
    };
  }, sub);
  await page.click('#btn-me');
  const panel = page.locator('#set-offline-notifications');
  await panel.waitFor({ state: 'visible' });
  const push = page.locator('#set-push');
  check('background push is opt-in and needs notification permission and the master switch',
    await push.isDisabled() && await push.getAttribute('aria-checked') === 'false');
  check('email digest starts off and can be set independently',
    await panel.locator('[data-digest=off]').getAttribute('aria-pressed') === 'true' &&
    await panel.locator('[data-digest=hourly]').isEnabled());
  for (const cadence of ['hourly', 'daily', 'off']) {
    await panel.locator(`[data-digest=${cadence}]`).click();
    await page.waitForSelector(`[data-digest=${cadence}][aria-pressed=true]`);
    check(`saves the ${cadence} email digest choice`, settings.digest === cadence);
  }
  check('offline notification controls fit a phone', await panel.evaluate(p =>
    p.scrollWidth <= p.clientWidth + 1 && p.getBoundingClientRect().right <= innerWidth));
  const master = page.locator('#set-notifications .set-switch').first();
  await master.click();
  await page.click('[data-sound=silent]');
  await push.click();
  await page.waitForSelector('#set-push.on:enabled');
  check('only an explicit gesture registers this push device', JSON.stringify(changes) === '[["PUT",true]]');

  const worker = ctx.serviceWorkers().find(w => w.url().endsWith('/sw.js'));
  const show = async (device, count) => worker.evaluate(async payload => {
    await self.showPush({ json: () => payload });
    return (await self.registration.getNotifications({ tag: `chat-${payload.chatId}` }))
      .map(n => [n.title, n.body, n.silent, n.data.chatId]);
  }, { device, count, chatId: 911, text: 'do not reveal' });
  check('a push for another device is ignored', (await show('another-device', 1)).length === 0);
  // Dispatch a real browser push event without contacting a push provider.
  const cdp = await ctx.newCDPSession(page);
  const registration = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No service worker registration')), 5000);
    cdp.on('ServiceWorker.workerRegistrationUpdated', event => {
      const reg = event.registrations.find(r => r.scopeURL === new URL('/', BASE).href && !r.isDeleted);
      if (reg) { clearTimeout(timer); resolve(reg.registrationId); }
    });
  });
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.deliverPushMessage', {
    origin: new URL(BASE).origin, registrationId: await registration,
    data: JSON.stringify({ device: sub.keys.p256dh, chatId: 911, count: 1, text: 'do not reveal' }),
  });
  const first = await worker.evaluate(async () => {
    const deadline = Date.now() + 3000;
    do {
      const list = await self.registration.getNotifications({ tag: 'chat-911' });
      if (list.length) return list.map(n => [n.title, n.body, n.silent, n.data.chatId]);
      await new Promise(resolve => setTimeout(resolve, 25));
    } while (Date.now() < deadline);
    return [];
  });
  await cdp.detach();
  check('offline push hides content, follows silent mode and carries the click target',
    JSON.stringify(first) === '[["EzChatPulse","1 new message",true,911]]', JSON.stringify(first));
  const second = await show(sub.keys.p256dh, 2);
  check('the worker merges bursts into one count per chat',
    second.length === 1 && second[0][1] === '3 new messages', JSON.stringify(second));
  const concurrent = await worker.evaluate(async device => {
    await Promise.all([2, 4, 1].map(count => self.showPush({ json: () => ({ device, chatId: 911, count }) })));
    return (await self.registration.getNotifications({ tag: 'chat-911' })).map(n => n.body);
  }, sub.keys.p256dh);
  check('events delivered together after reconnect retain every count',
    JSON.stringify(concurrent) === '["10 new messages"]', JSON.stringify(concurrent));
  const revoked = page.waitForResponse(r => r.url().endsWith('/notifications/push') && r.request().method() === 'DELETE');
  await master.click();
  await revoked;
  check('master off unregisters the device and blocks late deliveries',
    (await show(sub.keys.p256dh, 1)).length === 0 && await push.isDisabled() && changes.at(-1)?.[0] === 'DELETE');

  await master.click();
  await push.click();
  await page.waitForSelector('#set-push.on:enabled');
  const beforeSync = changes.length;
  await page.evaluate(async () => {
    const { api } = await window.appModule('api');
    const { store } = await window.appModule('store');
    const { disablePush, syncPush } = await window.appModule('push');
    const original = api.notifications;
    api.notifications = async () => {
      const current = await original();
      await disablePush();
      return current;
    };
    try { await syncPush(store.state.session.user.id, true); }
    finally { api.notifications = original; }
  });
  check('turning off push during a settings refresh cannot re-register a browser',
    changes.length === beforeSync + 1 && changes.at(-1)?.[0] === 'DELETE' &&
    !(await page.evaluate(() => caches.has('chatpulse-push-v1'))));
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  await page.click('#btn-me');
  await panel.waitFor({ state: 'visible' });
  await push.click();
  await page.waitForSelector('#set-push.on:enabled');
  const silentUpdate = await page.evaluate(async () => {
    const { disablePush, pushEnabled, updatePushSound } = await window.appModule('push');
    const { store } = await window.appModule('store');
    const original = Cache.prototype.match;
    let interrupted = false;
    Cache.prototype.match = async function (...args) {
      const current = await original.apply(this, args);
      if (current && !interrupted) {
        interrupted = true;
        await disablePush();
      }
      return current;
    };
    try { await updatePushSound(false); } finally { Cache.prototype.match = original; }
    const { api } = await window.appModule('api');
    const settings = await api.notifications();
    return interrupted && !await pushEnabled(store.state.session.user.id, settings.pushPublicKey);
  });
  check('a delayed sound change cannot restore consent after opt-out',
    silentUpdate && (await show(sub.keys.p256dh, 1)).length === 0);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  await page.click('#btn-me');
  await panel.waitFor({ state: 'visible' });
  await push.click();
  await page.waitForSelector('#set-push.on:enabled');
  await page.evaluate(async () => {
    const { syncPush } = await window.appModule('push');
    await syncPush(-1, true);
  });
  check('another account cannot inherit an opted-in browser subscription',
    !(await page.evaluate(() => caches.has('chatpulse-push-v1'))) && changes.at(-1)?.[0] === 'DELETE');
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  settings.emailVerified = false;
  settings.pushPublicKey = null;
  await page.click('#btn-me');
  await panel.waitFor({ state: 'visible' });
  check('missing server push configuration and unverified email disable only the affected choices',
    await push.isDisabled() && await panel.locator('[data-digest=daily]').isDisabled() && await master.isEnabled());
  check('no JS errors (offline notifications)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ── an older server still supports local notifications ───────────────────
{
  const { ctx, page, errors } = await session(390, 844);
  await ctx.grantPermissions(['notifications'], { origin: BASE });
  await page.route('**/api/notifications', route => route.fulfill({ status: 404 }));
  const old = page.waitForResponse(r => r.url().endsWith('/api/notifications'));
  await page.click('#btn-me');
  await old;
  await page.locator('#set-notifications .set-switch').first().click();
  await page.waitForSelector('#set-notifications .set-switch.on');
  check('a server without the offline API still offers live alerts',
    await page.locator('#set-offline-notifications').isHidden() && !errors.length, errors.join(' | '));
  await ctx.close();
}


// ── late thumbnails must not strand the list above the newest message ──────
{
  // the bug only shows when pictures arrive after the open, so delay them
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.addInitScript((t) => localStorage.setItem('chatpulse.token', t), auth.token);
  await page.route(/\/api\/files\//, async (route) => {
    await new Promise((r) => setTimeout(r, 1200));
    await route.continue();
  });
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  await openChat(page, 'Jack');
  await page.waitForTimeout(3500);
  const state = await page.evaluate(() => {
    const el = document.querySelector('#messages');
    return {
      gap: Math.round(el.scrollHeight - el.scrollTop - el.clientHeight),
      loaded: [...el.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth > 0).length,
    };
  });
  check('delayed thumbnails still land the chat at the bottom', state.gap <= 4 && state.loaded > 0, JSON.stringify(state));

  // and a real scroll-up must not be fought
  await page.evaluate(() => {
    const el = document.querySelector('#messages');
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -200, bubbles: true }));
    el.scrollTop = 0;
  });
  await page.waitForTimeout(600);
  const stayed = await page.evaluate(() => {
    const el = document.querySelector('#messages');
    return Math.round(el.scrollHeight - el.scrollTop - el.clientHeight);
  });
  check('scrolling up releases the pin', stayed > 80, `gap ${stayed}px`);
  await ctx.close();
}


// ── info parity: right column on wide, full screen on a phone ──────────────
{
  const wide = await session(1280, 800);
  await openChat(wide.page, 'Our Group');
  await wide.page.waitForTimeout(500);
  await wide.page.click('#chat-header');
  await wide.page.waitForTimeout(700);
  const wideBox = await wide.page.evaluate(() => {
    const pane = document.querySelector('#chat-pane').getBoundingClientRect();
    const screen = document.querySelector('#chat-pane > .settings-screen');
    const sidebar = document.querySelector('#sidebar').getBoundingClientRect();
    const r = screen?.getBoundingClientRect();
    return {
      inPane: Boolean(screen),
      sameBox: Boolean(r) && Math.abs(r.x - pane.x) < 2 && Math.abs(r.width - pane.width) < 2 && Math.abs(r.height - pane.height) < 2,
      sidebarVisible: sidebar.width > 200,
    };
  });
  check('group info takes the right column on wide', wideBox.inPane && wideBox.sameBox && wideBox.sidebarVisible, JSON.stringify(wideBox));

  // Escape closes the screen and leaves the conversation open
  await wide.page.keyboard.press('Escape');
  await wide.page.waitForTimeout(500);
  const afterEsc = await wide.page.evaluate(() => ({
    screens: document.querySelectorAll('.settings-screen').length,
    headerVisible: Boolean(document.querySelector('#chat-header')?.offsetParent),
  }));
  check('Escape closes the info screen, not the chat', afterEsc.screens === 0 && afterEsc.headerVisible, JSON.stringify(afterEsc));

  // a person's profile uses the same shell — no modal card any more
  await wide.page.click('#chat-header');
  await wide.page.waitForTimeout(600);
  await wide.page.locator('.ci-member').nth(1).click();
  await wide.page.waitForTimeout(800);
  const prof = await wide.page.evaluate(() => ({
    screen: Boolean(document.querySelector('#chat-pane > .profile-screen')),
    modal: Boolean(document.querySelector('#modal-root .modal-overlay')),
    title: document.querySelector('.profile-screen .screen-title')?.textContent,
  }));
  check('a profile opens as the same screen, not a modal', prof.screen && !prof.modal && prof.title === 'Profile', JSON.stringify(prof));
  await wide.ctx.close();

  const phone = await session(390, 844);
  await openChat(phone.page, 'Our Group');
  await phone.page.waitForTimeout(500);
  await phone.page.click('#chat-header');
  await phone.page.waitForTimeout(700);
  const phoneBox = await phone.page.evaluate(() => {
    const screen = document.querySelector('.settings-screen');
    const r = screen?.getBoundingClientRect();
    return {
      full: Boolean(r) && Math.round(r.width) === window.innerWidth && Math.round(r.height) === window.innerHeight,
      w: r ? Math.round(r.width) : 0,
      h: r ? Math.round(r.height) : 0,
    };
  });
  check('on a phone the same info is a full screen', phoneBox.full, JSON.stringify(phoneBox));
  await phone.ctx.close();
}


// ── out-of-order delivery keeps the list chronological ────────────────────
{
  const { ctx, page, errors } = await session(390, 844);
  await openChat(page, 'Jack');
  await page.waitForTimeout(700);

  const order = await page.evaluate(async () => {
    const mod = await window.appModule('store');
    const store = mod.store;
    const chatId = store.state.activeChatId;
    const chat = store.state.chats.get(chatId);
    const real = chat.messages.filter((m) => m.id > 0);
    const [a, b] = real.slice(-2);
    const base = { chatId, senderId: a.senderId, kind: 'text', replyTo: null, editedAt: null };
    // what a resync brings back: a message older than what is already on screen
    store.addMessage(chatId, { ...base, id: 900001, text: 'LATE OLDER', createdAt: Math.round((a.createdAt + b.createdAt) / 2) }, 'append');
    await new Promise((r) => setTimeout(r, 250));

    const keys = () => [...document.querySelectorAll('#messages .msg-row')].map((r) => r.dataset.key);
    const storeKeys = () => chat.messages.map((m) => (m.tempId ? `t:${m.tempId}` : `m:${m.id}`));
    const dom = keys();
    const storeOrder = storeKeys();
    const probeIdxDom = dom.indexOf('m:900001');
    const probeIdxStore = storeOrder.indexOf('m:900001');
    return {
      sorted: chat.messages.every((m, i, arr) => i === 0 || arr[i - 1].createdAt <= m.createdAt),
      probeBeforeLast: probeIdxDom >= 0 && probeIdxDom < dom.length - 1,
      domMatchesStore: dom.join(',') === storeOrder.join(','),
      probeIdxDom, probeIdxStore, total: dom.length,
    };
  });
  check('a late message is inserted in time order, not pushed to the end',
    order.sorted && order.probeBeforeLast && order.domMatchesStore, JSON.stringify(order));
  check('no JS errors (out-of-order)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}


// ── editing lives in the composer; drag & drop; circle action rows ─────────
{
  const { ctx, page, errors } = await session(390, 844);
  await openChat(page, 'Jack');
  await page.waitForSelector('#msg-input');
  await page.waitForTimeout(600);

  // send something of ours to edit
  await page.fill('#msg-input', 'composer edit probe');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1000);

  await page.locator('.msg-row').filter({ hasText: 'composer edit probe' }).last().click({ button: 'right' });
  await page.waitForTimeout(300);
  await page.locator('.ctx-item').filter({ hasText: 'Edit' }).first().click();
  await page.waitForTimeout(400);

  const editing = await page.evaluate(() => ({
    input: document.querySelector('#msg-input').value,
    barHidden: document.querySelector('#edit-bar').classList.contains('hidden'),
    barText: document.querySelector('#edit-bar')?.textContent ?? '',
    sendTitle: document.querySelector('#send-btn').title,
    ring: document.querySelectorAll('.msg-row.editing-row').length,
    inline: Boolean(document.querySelector('.msg-bubble textarea')),
  }));
  check('Edit moves the text into the composer (no inline box)',
    editing.input === 'composer edit probe' && !editing.barHidden && editing.ring === 1 && !editing.inline && editing.sendTitle === 'Save edit',
    JSON.stringify(editing));
  check('the edit bar names the target', editing.barText.includes('composer edit probe'), editing.barText.slice(0, 60));

  // Escape cancels, leaving the message untouched and the chat open
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const afterEsc = await page.evaluate(() => ({
    input: document.querySelector('#msg-input').value,
    barHidden: document.querySelector('#edit-bar').classList.contains('hidden'),
    title: document.querySelector('#send-btn').title,
    ring: document.querySelectorAll('.msg-row.editing-row').length,
    chatOpen: Boolean(document.querySelector('#chat-header')?.offsetParent),
  }));
  check('Escape cancels the edit without closing the chat',
    afterEsc.input === '' && afterEsc.barHidden && afterEsc.title === 'Send' && afterEsc.ring === 0 && afterEsc.chatOpen,
    JSON.stringify(afterEsc));

  // drag & drop: file over the conversation shows the target, drop asks for a
  // caption, Send sends file + caption
  const drag = await page.evaluate(async () => {
    const pane = document.querySelector('#chat-pane');
    const dt = new DataTransfer();
    dt.items.add(new File(['dropped file body'], 'dropped-note.txt', { type: 'text/plain' }));
    pane.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const overlayShown = !document.querySelector('.drop-overlay')?.classList.contains('hidden');
    pane.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    await new Promise((r) => setTimeout(r, 500));
    const dialog = Boolean(document.querySelector('.send-file-modal .send-file-caption'));
    const caption = document.querySelector('.send-file-caption');
    if (caption) caption.value = 'dropped caption';
    document.querySelector('.confirm-send')?.click();
    await new Promise((r) => setTimeout(r, 2000));
    return {
      overlayShown,
      overlayHiddenAfter: document.querySelector('.drop-overlay')?.classList.contains('hidden'),
      dialog,
      sent: document.querySelector('#messages')?.textContent.includes('dropped-note.txt') ?? false,
      captioned: document.querySelector('#messages')?.textContent.includes('dropped caption') ?? false,
    };
  });
  check('dropping a file asks for a caption, then sends both', drag.overlayShown && drag.overlayHiddenAfter && drag.dialog && drag.sent && drag.captioned, JSON.stringify(drag));

  // attach picker: caption dialog, Enter sends, Escape cancels without sending
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await page.setInputFiles('#file-input', { name: 'picker-caption.png', mimeType: 'image/png', buffer: png });
  await page.waitForSelector('.send-file-caption', { timeout: 4000 });
  const picker = await page.evaluate(() => ({
    title: document.querySelector('.send-file-title')?.textContent,
    previewImg: Boolean(document.querySelector('.send-file-preview img')),
    name: document.querySelector('.send-file-preview .file-name')?.textContent,
  }));
  check('an image defaults to Temporary', await page.locator('.file-lifetime [aria-pressed=true]').textContent() === 'Temporary');
  // the dev dataset is persistent: count rows with this caption before sending
  const capBefore = await page.locator('.msg-row').filter({ hasText: 'picker caption text' }).count();
  await page.fill('.send-file-caption', 'picker caption text');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1800);
  const sentWithCaption = await page.locator('.msg-row').filter({ hasText: 'picker caption text' }).count();
  check('picking a file asks for a caption, Enter sends it with the caption',
    picker.title === 'Send image' && picker.previewImg && picker.name === 'picker-caption.png' && sentWithCaption === capBefore + 1,
    JSON.stringify({ picker, capBefore, sentWithCaption }));

  const rowsBeforeCancel = await page.locator('#messages .msg-row').count();
  await page.setInputFiles('#file-input', { name: 'picker-cancel.png', mimeType: 'image/png', buffer: png });
  await page.waitForSelector('.send-file-caption', { timeout: 4000 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  const afterCancel = await page.evaluate(() => ({
    dialog: Boolean(document.querySelector('.send-file-modal')),
    hasCancelName: document.querySelector('#messages')?.textContent.includes('picker-cancel.png') ?? false,
  }));
  const rowsAfterCancel = await page.locator('#messages .msg-row').count();
  check('Escape dismisses the send dialog without sending anything',
    !afterCancel.dialog && !afterCancel.hasCancelName && rowsAfterCancel === rowsBeforeCancel,
    JSON.stringify({ ...afterCancel, rowsBeforeCancel, rowsAfterCancel }));

  // a file message edits its caption through the same Edit flow
  // (row-scoped by file name: the dev dataset persists between runs, and the
  // picker checks above already left newer messages)
  const fileRow = page.locator('.msg-row').filter({ hasText: 'dropped-note.txt' }).last();
  await fileRow.click({ button: 'right' });
  await page.waitForTimeout(300);
  const capHasEdit = await page.locator('.ctx-item').filter({ hasText: 'Edit' }).count();
  await page.locator('.ctx-item').filter({ hasText: 'Edit' }).first().click();
  await page.waitForTimeout(400);
  const capEditState = await page.evaluate(() => ({
    bar: document.querySelector('#edit-bar')?.textContent ?? '',
    value: document.querySelector('#msg-input')?.value,
    placeholder: document.querySelector('#msg-input')?.getAttribute('placeholder'),
  }));
  await page.fill('#msg-input', 'edited caption');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1300);
  const capEdited = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#messages .msg-row')].filter((r) => r.textContent.includes('dropped-note.txt'));
    const row = rows[rows.length - 1]?.textContent ?? '';
    return {
      hasNew: row.includes('edited caption'),
      hasOld: row.includes('dropped caption'),
      barHidden: document.querySelector('#edit-bar')?.classList.contains('hidden'),
    };
  });
  check('a file message\'s caption is editable from the menu',
    capHasEdit === 1 && capEditState.value === 'dropped caption' && capEditState.bar.startsWith('Editing caption') &&
      capEditState.placeholder === 'Caption' && capEdited.hasNew && !capEdited.hasOld && capEdited.barHidden,
    JSON.stringify({ capHasEdit, capEditState, capEdited }));

  // and clearing it is allowed (text messages still refuse an empty body)
  await page.locator('.msg-row').filter({ hasText: 'dropped-note.txt' }).last().click({ button: 'right' });
  await page.waitForTimeout(300);
  await page.locator('.ctx-item').filter({ hasText: 'Edit' }).first().click();
  await page.waitForTimeout(400);
  await page.fill('#msg-input', '');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1200);
  const capCleared = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#messages .msg-row')].filter((r) => r.textContent.includes('dropped-note.txt'));
    const row = rows[rows.length - 1]?.textContent ?? '';
    return {
      hasCaption: row.includes('edited caption'),
      barHidden: document.querySelector('#edit-bar')?.classList.contains('hidden'),
    };
  });
  check('clearing a media caption sends an empty edit',
    !capCleared.hasCaption && capCleared.barHidden, JSON.stringify(capCleared));

  // circle rows: group (admin) and person — leave Jack first (private header opens a profile)
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await openChat(page, 'Our Group');
  await page.waitForTimeout(600);
  await page.click('.chat-header-main');
  await page.waitForTimeout(700);
  const groupCircles = await page.evaluate(() => [...document.querySelectorAll('.ci-action .ci-action-label')].map((l) => l.textContent));
  check('group actions are circles under the head', groupCircles.includes('Add member') && groupCircles.includes('Leave group'), JSON.stringify(groupCircles));

  await page.locator('.ci-member').nth(1).click();
  await page.waitForTimeout(800);
  const profCircles = await page.evaluate(() => {
    const screen = document.querySelector('.profile-screen');
    return {
      labels: [...(screen?.querySelectorAll('.ci-action .ci-action-label') ?? [])].map((l) => l.textContent),
      hasCircle: Boolean(screen?.querySelector('.ci-action-circle svg')),
    };
  });
  check('a person has one Message circle', profCircles.labels.join(',') === 'Message' && profCircles.hasCircle, JSON.stringify(profCircles));
  check('no JS errors (edit · drop · circles)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}


// ── drafts: per chat, and an unfinished edit is a draft too ────────────────
{
  const { ctx, page, errors } = await session(390, 844);
  const leave = async () => {
    await page.click('#chat-header .back-btn');
    await page.waitForTimeout(400);
  };

  await openChat(page, 'Jack');
  await page.waitForTimeout(500);
  await page.fill('#msg-input', 'draft for jack');
  await page.waitForTimeout(450); // debounce
  await leave();

  await openChat(page, 'Our Group');
  await page.waitForTimeout(500);
  const groupVal = await page.inputValue('#msg-input');
  await leave();
  await openChat(page, 'Jack');
  await page.waitForTimeout(500);
  const jackVal = await page.inputValue('#msg-input');
  check('drafts are per chat and come back', groupVal === '' && jackVal === 'draft for jack', JSON.stringify({ groupVal, jackVal }));

  // reload: drafts live in localStorage
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.chat-item', { timeout: 20000 });
  await openChat(page, 'Jack');
  await page.waitForTimeout(600);
  const afterReload = await page.inputValue('#msg-input');
  check('drafts survive a reload', afterReload === 'draft for jack', JSON.stringify(afterReload));

  // an unfinished edit survives leaving the chat
  await page.fill('#msg-input', 'edit draft target');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1100);
  await page.locator('.msg-row').filter({ hasText: 'edit draft target' }).last().click({ button: 'right' });
  await page.waitForTimeout(300);
  await page.locator('.ctx-item').filter({ hasText: 'Edit' }).first().click();
  await page.waitForTimeout(400);
  await page.fill('#msg-input', 'unsaved edit text');
  await page.waitForTimeout(450);
  const attachWhileEditing = await page.evaluate(() => getComputedStyle(document.querySelector('#attach-btn')).display);
  check('attaching is hidden while editing', attachWhileEditing === 'none', attachWhileEditing);

  await leave();
  await openChat(page, 'Our Group');
  await page.waitForTimeout(500);
  const groupAfterEdit = await page.inputValue('#msg-input');
  await leave();
  await openChat(page, 'Jack');
  await page.waitForTimeout(600);
  const rearmed = await page.evaluate(() => ({
    input: document.querySelector('#msg-input').value,
    editBar: !document.querySelector('#edit-bar').classList.contains('hidden'),
    ring: document.querySelectorAll('.msg-row.editing-row').length,
    title: document.querySelector('#send-btn').title,
  }));
  check('leaving mid-edit keeps the edit draft; returning re-arms it',
    groupAfterEdit === '' && rearmed.input === 'unsaved edit text' && rearmed.editBar && rearmed.ring === 1 && rearmed.title === 'Save edit',
    JSON.stringify({ groupAfterEdit, rearmed }));

  // cancelling the edit does not throw away the normal draft
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const afterCancel = await page.evaluate(() => ({
    input: document.querySelector('#msg-input').value,
    editBar: !document.querySelector('#edit-bar').classList.contains('hidden'),
    title: document.querySelector('#send-btn').title,
  }));
  check('Escape cancels the re-armed edit', afterCancel.input === '' && !afterCancel.editBar && afterCancel.title === 'Send', JSON.stringify(afterCancel));
  check('no JS errors (drafts)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}


// ── multi-device: the account's other sessions receive what one sends ──────
{
  const a = await session(390, 844);
  const b = await session(390, 844);
  await openChat(a.page, 'Jack');
  await openChat(b.page, 'Jack');
  await a.page.waitForTimeout(700);
  await b.page.waitForTimeout(700);

  await a.page.fill('#msg-input', 'multi-device probe');
  await a.page.keyboard.press('Enter');
  await a.page.waitForTimeout(1500);
  const liveSeen = await b.page.evaluate(() => document.querySelector('#messages')?.textContent.includes('multi-device probe') ?? false);
  check('a message from another device appears in the open conversation', liveSeen, String(liveSeen));

  // and when B is on the chat list, the preview updates
  await b.page.click('#chat-header .back-btn');
  await b.page.waitForTimeout(500);
  await a.page.fill('#msg-input', 'multi-device preview probe');
  await a.page.keyboard.press('Enter');
  await a.page.waitForTimeout(1500);
  const preview = await b.page.evaluate(() => {
    const row = [...document.querySelectorAll('.chat-item')].find((r) => r.textContent.includes('Jack'));
    return row?.textContent.includes('multi-device preview probe') ?? false;
  });
  check('…and updates the chat list preview of an unopened chat', preview, String(preview));
  await a.ctx.close();
  await b.ctx.close();
}


// ── copy text from the message menu ────────────────────────────────────────
{
  const { ctx, page, errors } = await session(390, 844);
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  await openChat(page, 'Jack');
  await page.waitForTimeout(600);
  await page.fill('#msg-input', 'copy probe text');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1000);
  await page.locator('.msg-row').filter({ hasText: 'copy probe text' }).last().click({ button: 'right' });
  await page.waitForTimeout(300);
  const hasCopy = await page.locator('.ctx-item').filter({ hasText: 'Copy text' }).count();
  await page.locator('.ctx-item').filter({ hasText: 'Copy text' }).first().click();
  await page.waitForTimeout(300);
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  check('the message menu copies text to the clipboard', hasCopy === 1 && clip === 'copy probe text', JSON.stringify({ hasCopy, clip }));
  check('no JS errors (copy)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ── installable: manifest + icons + a worker from the first paint ──────────
{
  // a fresh, logged-out visitor: install must be possible before signing in
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForTimeout(1200);

  const link = await page.evaluate(() => {
    const el = document.querySelector('link[rel="manifest"]');
    return el ? el.getAttribute('href') : null;
  });
  check('the page links a web app manifest', Boolean(link), String(link));

  const manifest = await page.evaluate(async (href) => {
    const res = await fetch(href);
    const json = await res.json();
    return {
      status: res.status,
      type: res.headers.get('content-type'),
      name: json.name,
      display: json.display,
      start: json.start_url,
      icons: (json.icons || []).map((i) => ({ src: i.src, sizes: i.sizes, purpose: i.purpose })),
    };
  }, link);
  check('the manifest names the app and installs standalone',
    manifest.name === 'EzChatPulse' && manifest.display === 'standalone' && manifest.start === '/',
    JSON.stringify({ name: manifest.name, display: manifest.display, start: manifest.start }));

  const wanted = ['192x192', '512x512'];
  const anyIcons = manifest.icons.filter((i) => (i.purpose ?? 'any') === 'any');
  const maskable = manifest.icons.filter((i) => i.purpose === 'maskable');
  check('the manifest declares any + maskable icons at 192 and 512',
    wanted.every((s) => anyIcons.some((i) => i.sizes === s)) && wanted.every((s) => maskable.some((i) => i.sizes === s)),
    JSON.stringify(manifest.icons));

  const iconStatuses = await page.evaluate(async (icons) => {
    const out = [];
    for (const icon of icons) {
      const res = await fetch(icon.src);
      out.push({ src: icon.src, status: res.status, type: res.headers.get('content-type'), bytes: (await res.blob()).size });
    }
    return out;
  }, manifest.icons);
  check('every declared icon is served as a PNG',
    iconStatuses.every((i) => i.status === 200 && /png/.test(i.type ?? '') && i.bytes > 800),
    JSON.stringify(iconStatuses.map((i) => `${i.src}:${i.status}:${i.bytes}`)));

  const sw = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return null;
    const reg = await navigator.serviceWorker.ready;
    return { scope: reg.scope, active: Boolean(reg.active) };
  });
  check('the service worker registers before login', Boolean(sw?.active), JSON.stringify(sw));

  // the two iOS-specific bits that make "Add to Home Screen" look right
  const ios = await page.evaluate(() => ({
    touch: Boolean(document.querySelector('link[rel="apple-touch-icon"]')),
    capable: Boolean(document.querySelector('meta[name="apple-mobile-web-app-capable"]')),
    theme: document.querySelector('meta[name="theme-color"]')?.getAttribute('content'),
  }));
  check('iOS home-screen metadata is present', ios.touch && ios.capable && ios.theme === '#111a2f', JSON.stringify(ios));
  check('no JS errors (installable)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ── the admin console: gated to an admin session, no login form on the page ──
{
  const API = process.env.API_BASE ?? 'https://localhost:8443';
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  // a stranger asking for /admin lands back in the app
  await page.goto(`${API}/admin`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  const landed = page.url();

  // an admin session (app login + the gate cookie it sets) opens the console
  await page.goto(`${API}/`, { waitUntil: 'domcontentloaded' });
  const loginStatus = await page.evaluate(async () => {
    const r = await fetch('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'demo', password: 'demopass123' }),
    });
    const b = await r.json();
    localStorage.setItem('chatpulse.token', b.token);
    return r.status;
  });
  const res = await page.goto(`${API}/admin`, { waitUntil: 'networkidle', timeout: 20000 });
  await page.waitForTimeout(500);
  const admin = await page.evaluate(() => ({
    hasLogin: Boolean(document.querySelector('#login-box')),
    hasApp: Boolean(document.querySelector('#app:not(.hidden)')),
    leaksAllowlist: /ADMIN_USERNAMES/i.test(document.body.innerText),
    sub: document.querySelector('.sub')?.textContent?.trim() ?? '',
  }));
  check('a stranger at /admin is sent back to the app', landed === `${API}/`, landed);
  check('an admin session gets the console page', loginStatus === 200 && res?.status() === 200 && admin.hasApp && !admin.hasLogin, JSON.stringify({ loginStatus, status: res?.status(), ...admin }));
  check('admin page does not advertise the admin allowlist', admin.leaksAllowlist === false);
  check('no JS errors (admin page)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ── Feedback: the menu dialog stores a row the console can read ───────────
{
  const { ctx, page, errors } = await session(390, 844);
  const lastToast = () => page.evaluate(() => {
    const all = document.querySelectorAll('.toast');
    return all.length ? all[all.length - 1].textContent ?? '' : '';
  });
  await page.click('#btn-drawer');
  const feedbackNav = page.locator('.drawer .drawer-item', { hasText: 'Feedback' });
  await feedbackNav.waitFor();
  check('the menu carries Feedback', await feedbackNav.count() === 1);
  await feedbackNav.click();
  await page.waitForSelector('.feedback-modal');
  check('feedback asks for a type, a title and a description',
    await page.locator('#feedback-kind option').count() === 3 &&
    await page.locator('#feedback-title').count() === 1 &&
    await page.locator('#feedback-body').count() === 1);
  await page.click('#feedback-send');
  await page.waitForSelector('.toast');
  check('empty feedback is refused before it is sent', (await lastToast()).includes('title'));
  const title = `ui-check ${Date.now()}`;
  await page.selectOption('#feedback-kind', 'idea');
  await page.fill('#feedback-title', title);
  await page.fill('#feedback-body', 'Stored by the UI check.');
  const posted = page.waitForResponse(r => r.url().endsWith('/api/feedback') && r.request().method() === 'POST');
  await page.click('#feedback-send');
  const response = await posted;
  await page.locator('.feedback-modal').waitFor({ state: 'detached' });
  check('sending feedback posts it and closes the dialog', response.status() === 201);
  check('feedback confirms with a toast', (await lastToast()).includes('Thanks'));
  const listed = await ctx.request.get(`${BASE}/api/admin/feedback`, {
    headers: { authorization: `Bearer ${auth.token}` },
  });
  const { feedback = [] } = await listed.json().catch(() => ({ feedback: [] }));
  const row = feedback.find(f => f.title === title);
  check('the feedback lands in the database for admins',
    Boolean(row) && row.kind === 'idea' && row.status === 'new' && row.username === USER,
    JSON.stringify(row ?? null));
  check('no JS errors (feedback)', !errors.length, errors.join(' | '));
  await ctx.close();
}

// ── sign-in actually submits (a hidden required field used to kill it) ───
{
  // no token: this is the real login screen, policy fetch included
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const posts = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/login')) posts.push(r.method());
  });
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#login-form', { timeout: 20000 });
  await page.waitForTimeout(1200); // the registration-policy request

  const state = await page.evaluate(() => {
    const form = document.querySelector('#login-form');
    const hidden = [...form.querySelectorAll('input')].filter(
      (i) => !i.disabled && i.required && i.getBoundingClientRect().width === 0,
    );
    return { hiddenRequired: hidden.map((i) => i.id), registerHidden: getComputedStyle(document.querySelector('#register-fields')).display === 'none' };
  });
  check(
    'no required field hides inside the inactive tab',
    state.hiddenRequired.length === 0,
    `${state.registerHidden ? 'register tab hidden' : 'register tab shown'}${state.hiddenRequired.length ? ' — offenders: ' + state.hiddenRequired.join(',') : ''}`,
  );

  await page.fill('#f-username', USER);
  await page.fill('#f-password', PASS);
  await page.waitForTimeout(100);
  const valid = await page.evaluate(() => document.querySelector('#login-form').checkValidity());
  check('login form is valid once filled', valid);

  await page.click('#login-submit');
  // generous: this runs right after a login, and a freshly restarted API can be
  // slower than the steady state (a 15 s wait flaked once on a cold dev stack)
  await page.waitForSelector('.chat-item', { timeout: 25000 }).catch(() => {});
  check('clicking Sign in issues a login request', posts.length === 1, `${posts.length} request(s)`);
  check(
    'and the app actually loads',
    await page.evaluate(() => document.querySelectorAll('.chat-item').length > 0),
  );

  // the register tab still demands an address when the server requires one
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page2 = await ctx2.newPage();
  await page2.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page2.waitForSelector('#login-form', { timeout: 20000 });
  await page2.waitForTimeout(1200);
  await page2.click('.tab[data-tab="register"]');
  await page2.waitForTimeout(300);
  const reg = await page2.evaluate(() => {
    const email = document.querySelector('#f-reg-email');
    const form = document.querySelector('#login-form');
    document.querySelector('#f-username').value = 'somebody';
    document.querySelector('#f-password').value = 'password123';
    return { required: email.required, disabled: email.disabled, validWithoutEmail: form.checkValidity() };
  });
  check(
    'register tab: email is required when the policy is on',
    reg.required && !reg.disabled,
    JSON.stringify(reg),
  );
  check('and an empty address blocks the form (not silently)', reg.validWithoutEmail === false);
  await ctx2.close();
  check('no JS errors (login)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ── tokens + layout ladder ───────────────────────────────────────────────
{
  const { ctx, page, errors } = await session(1280, 800);
  const t = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return {
      accent: cs.getPropertyValue('--accent').trim(),
      radius: cs.getPropertyValue('--r-bubble').trim(),
      root: parseFloat(cs.fontSize),
      cols: getComputedStyle(document.querySelector('#main-view')).gridTemplateColumns.split(' ').length,
    };
  });
  check('accent token resolves', /^#[0-9a-f]{6}$/i.test(t.accent) || t.accent.startsWith('grad'), t.accent);
  check('bubble radius token is 10px', t.radius === '0.625rem', t.radius);
  check('desktop root scale is 15px', t.root === 15, String(t.root));
  check('desktop shows two columns', t.cols === 2, `${t.cols} tracks`);
  check('no JS errors (desktop)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

{
  const { ctx, page } = await session(390, 844);
  const t = await page.evaluate(() => ({
    root: parseFloat(getComputedStyle(document.documentElement).fontSize),
    cols: getComputedStyle(document.querySelector('#main-view')).gridTemplateColumns.split(' ').length,
  }));
  check('phone root scale is 16px', Math.abs(t.root - 16) < 0.1, String(t.root));
  check('phone is a single column', t.cols === 1, `${t.cols} tracks`);
  await ctx.close();
}

// ── Video and animated pictures: real browser decoders, no external media ──
{
  const { ctx, page, errors } = await session(390, 844);
  const stamp = Date.now();
  await openChat(page, 'Dr. Green');
  async function send(name, mimeType, buffer) {
    const caption = `media ${stamp} ${name}`;
    await page.setInputFiles('#file-input', { name, mimeType, buffer });
    await page.fill('.send-file-caption', caption);
    await page.click('.modal-overlay.show .confirm-send');
    const row = page.locator('.msg-row:not(.pending)').filter({ hasText: caption });
    await row.waitFor();
    await page.waitForSelector('.modal-overlay', { state: 'detached' });
    return row;
  }
  const clip = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const context = canvas.getContext('2d');
    const stream = canvas.captureStream(12);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    const chunks = [];
    recorder.ondataavailable = e => chunks.push(e.data);
    const done = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    for (let i = 0; i < 12; i++) {
      context.fillStyle = `hsl(${i * 15} 60% 50%)`;
      context.fillRect(0, 0, canvas.width, canvas.height);
      await new Promise(resolve => setTimeout(resolve, 90));
    }
    recorder.stop();
    await done;
    stream.getTracks().forEach(t => t.stop());
    return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
  });
  const videoRow = await send(`clip-${stamp}.webm`, 'video/webm', Buffer.from(clip));
  const poster = videoRow.locator('.video-poster');
  await poster.locator('canvas').waitFor();
  const posterInfo = await poster.locator('canvas').evaluate(canvas => ({
    width: canvas.width,
    height: canvas.height,
    alpha: canvas.getContext('2d').getImageData(0, 0, 1, 1).data[3],
  }));
  check('video bubble has a decoded poster and a play badge',
    posterInfo.width === 320 && posterInfo.alpha > 0 && await poster.locator('.media-badge').isVisible(),
    JSON.stringify(posterInfo));
  await poster.click();
  await page.waitForFunction(() => document.querySelector('#lightbox video')?.readyState >= 1);
  const player = await page.locator('#lightbox video').elementHandle();
  check('lightbox video is inline, authenticated and paused with controls', await player.evaluate(v =>
    v.src.startsWith('blob:') && v.controls && v.playsInline && v.preload === 'metadata' && !v.autoplay && v.paused));
  await player.evaluate(v => v.play());
  await page.keyboard.press('Escape');
  check('Escape pauses and removes the video while leaving the chat open',
    await player.evaluate(v => !v.isConnected && v.paused) && await page.locator('#chat-header').isVisible());

  // Two solid frames (green, blue) in a looping GIF.
  const gif = Buffer.from('R0lGODlhJAAYAPAAACFcQwAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAHgAAACwAAAAAJAAYAAACHISPqcvtD6OctNqLs968+w+G4kiW5omm6sq2RwEAIfkEAB4AAAAsAAAAACQAGACAeqL/AAAAAhyEj6nL7Q+jnLTai7PevPsPhuJIluaJpurKtkcBADs=', 'base64');
  const picture = await send(`loop-${stamp}.gif`, 'image/gif', gif);
  const animation = picture.locator('.animated-picture');
  await animation.locator('img').waitFor();
  check('animated pictures autoplay by default', await animation.locator('img').isVisible());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await animation.locator('.media-badge').waitFor();
  check('reduced motion shows the first frame', await animation.locator('canvas').evaluate(c =>
    c.getContext('2d').getImageData(0, 0, 1, 1).data[1] === 92));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await animation.locator('img').waitFor();
  await page.click('#chat-header .back-btn');
  await page.click('#btn-me');
  const toggle = page.getByRole('switch', { name: 'Autoplay animated media' });
  await toggle.click();
  check('Autoplay animated media can be switched off', await toggle.getAttribute('aria-checked') === 'false');
  await page.reload();
  await openChat(page, 'Dr. Green');
  await animation.locator('.media-badge').waitFor();
  check('off persists after reload and shows a still with a play badge', await animation.locator('canvas').isVisible() &&
    await animation.locator('img').count() === 0);
  await animation.click();
  check('tap plays the animation in place', await animation.locator('img').isVisible() && !await animation.locator('.media-badge').count());
  await animation.click();
  await page.waitForFunction(() => document.querySelector('#lightbox img')?.naturalWidth > 0);
  await page.click('.lb-close');
  check('image lightbox still opens and closes', await page.locator('#lightbox').isHidden());
  // The same two solid frames encoded as WebP and PNG with an acTL chunk.
  for (const [type, data] of [
    ['webp', 'UklGRswAAABXRUJQVlA4WAoAAAACAAAAHwAAFwAAQU5JTQYAAAD/////AABBTk1GSgAAAAAAAAAAAB8AABcAACwBAAJWUDggMgAAABADAJ0BKiAAGAA+kUKcSiWjoqGoCACwEgllAMq0GHBeAAD+73Q7/zh3Z52dHvSXoAAAQU5NRk4AAAAAAAAAAAAfAAAXAAAsAQAAVlA4IDYAAADUAgCdASogABgAPpFCnEoCgIAAASCWUAy1qAAEBQUAAP7n5L/+Ic6HOhzMZ/XwBTxiiLvQAAA='],
    ['png', 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAYCAIAAAAUMWhjAAAACXBIWXMAAAABAAAAAQBPJcTWAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAAgAAAAGAAAAAAAAAAAAAEAAgAAlxofBAAAACZJREFUeJxjVIhyYqAlYKGp6aMWjFowasGoBaMWjFowasGoBVQDAGD+ARpo9+xyAAAAGmZjVEwAAAABAAAAIAAAABgAAAAAAAAAAAABAAIAAAxp9dAAAAArZmRBVAAAAAJ4nGOsXPCPgZaAhaamj1owasGoBaMWjFowasGoBaMWUA0AALIhAnVtexPoAAAAAElFTkSuQmCC'],
  ]) {
    const row = await send(`animation-${stamp}.${type}`, `image/${type}`, Buffer.from(data, 'base64'));
    const preview = row.locator('.animated-picture');
    await preview.locator('canvas').waitFor();
    const paused = await preview.locator('.media-badge').isVisible() && !await preview.locator('img').count();
    await preview.click();
    check(`animated ${type} waits for a tap when autoplay is off`, paused && await preview.locator('img').isVisible());
  }
  check('media fits the phone without horizontal scrolling', await page.locator('#messages').evaluate(el => el.scrollWidth <= el.clientWidth));
  check('no JS errors (video and motion)', !errors.length, errors.join(' | '));
  await ctx.close();
}

// ── Radio: real, silent PCM, unique per run even on a persistent database ─
{
  const { ctx, page, errors } = await session(390, 844);
  const stamp = Date.now();
  const names = [`first-${stamp}.wav`, `second-${stamp}.wav`];
  await openChat(page, 'Our Group');
  for (const [i, name] of names.entries()) {
    const bytes = 8000 * 20;
    const wav = Buffer.alloc(60 + bytes, 128);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24);
    wav.writeUInt32LE(8000, 28);
    wav.writeUInt16LE(1, 32);
    wav.writeUInt16LE(8, 34);
    wav.write('JUNK', 36);
    wav.writeUInt32LE(8, 40);
    wav.writeDoubleLE(stamp + i, 44);
    wav.write('data', 52);
    wav.writeUInt32LE(bytes, 56);
    await page.setInputFiles('#file-input', { name, mimeType: 'audio/wav', buffer: wav });
    await page.click('.modal-overlay.show .confirm-send');
    await page.locator('.msg-row:not(.pending)').filter({ hasText: name }).locator('.radio-play').waitFor();
    await page.waitForSelector('.modal-overlay', { state: 'detached' });
  }
  const bar = page.locator('.radio-bar');
  const playing = () => page.waitForFunction(() => {
    const audio = document.querySelector('audio');
    return audio && !audio.paused && audio.currentTime > 0;
  });
  await page.locator('.msg-row').filter({ hasText: names[0] }).locator('.radio-play').click();
  await playing();
  check('an audio bubble starts one app-level Radio player', await bar.isVisible() &&
    await page.locator('#main-view > audio').count() === 1 && (await bar.innerText()).includes(`Radio · ${names[0]}`));
  check('Radio sits above the phone composer without covering it', await bar.evaluate(el => {
    const radio = el.getBoundingClientRect();
    const composer = document.querySelector('#composer').getBoundingClientRect();
    return radio.width > 0 && radio.right <= innerWidth && radio.bottom <= composer.top && composer.bottom <= innerHeight + 1;
  }));
  await page.click('#chat-header .back-btn');
  check('closing the conversation leaves Radio visible', await bar.isVisible());
  await page.click('#btn-me');
  await page.waitForSelector('.settings-screen.show');
  await page.keyboard.press('Escape');
  await openChat(page, 'Jack');
  check('playback survives Settings and a chat switch', await bar.isVisible() && await page.locator('audio').evaluate(a => !a.paused));
  await bar.focus();
  await page.keyboard.press('Space');
  check('Space pauses focused Radio', await page.locator('audio').evaluate(a => a.paused));
  await page.keyboard.press('Space');
  await playing();
  await page.click('#chat-header .back-btn');
  await openChat(page, 'Our Group');
  await page.click('.chat-header-main');
  const chatRadio = page.locator('.radio-chat:not(.hidden)');
  await chatRadio.waitFor();
  check('chat info offers the conversation queue', /Radio · this chat \(\d+\)/.test(await chatRadio.innerText()));
  await chatRadio.click();
  await page.click('.radio-title');
  const sheet = page.locator('.radio-sheet');
  await sheet.locator('.radio-queue button').filter({ hasText: names[0] }).click();
  check('sheet lists tracks and names the current sender', await sheet.locator('h2').textContent() === names[0] &&
    Boolean(await sheet.locator(':scope > span').textContent()) && await sheet.locator('.radio-queue button').count() >= 2);
  await page.keyboard.press('Escape');
  await playing();
  // Let the browser emit a real ended event.
  await page.locator('audio').evaluate(a => { a.currentTime = a.duration - 0.1; });
  await page.waitForFunction(name => document.querySelector('.radio-title').textContent.includes(name), names[1]);
  await playing();
  check('ended advances Radio and Media Session', await page.evaluate(name =>
    !navigator.mediaSession || navigator.mediaSession.metadata?.title === name, names[1]));
  await bar.locator('[title="Previous"]').click();
  await playing();
  check('previous returns to the preceding file', (await bar.innerText()).includes(names[0]));
  await bar.locator('[title="Next"]').click();
  await playing();
  check('next selects the following file', (await bar.innerText()).includes(names[1]));
  await bar.locator('[title="Pause"]').click();
  await page.locator('.radio-seek').evaluate(input => {
    input.value = '7';
    input.dispatchEvent(new Event('input'));
    document.querySelector('audio').volume = 0.4;
  });
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('chatpulse.radio.v1')).volume === 0.4);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('chatpulse.radio.v1')));
  await page.reload();
  await page.waitForFunction(() => document.querySelector('audio')?.readyState >= 1);
  const restored = await page.locator('audio').evaluate(a => ({
    paused: a.paused, position: a.currentTime, volume: a.volume,
    saved: JSON.parse(localStorage.getItem('chatpulse.radio.v1')),
  }));
  check('reload restores the paused queue, track, seek position and volume', restored.paused &&
    Math.abs(restored.position - 7) < 0.25 && restored.volume === 0.4 && saved.index === restored.saved.index &&
    JSON.stringify(saved.queue) === JSON.stringify(restored.saved.queue) && (await bar.innerText()).includes(names[1]));
  await bar.locator('[title="Play"]').click();
  await playing();
  await bar.locator('[title="Close Radio"]').click();
  check('close stops and hides Radio', await bar.isHidden() && await page.locator('audio').evaluate(a => a.paused && !a.src));
  check('no JS errors (Radio)', !errors.length, errors.join(' | '));
  await ctx.close();
}

// ── bubble chain geometry ────────────────────────────────────────────────
{
  const { ctx, page, errors } = await session(390, 844);
  await openChat(page, 'Jack');
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('.msg-row')].map((r) => {
      const b = r.querySelector('.msg-bubble');
      const cs = getComputedStyle(b);
      const after = getComputedStyle(b, '::after');
      // the WALL side is left for incoming, right for outgoing — that is where
      // the tail attaches, so measure that corner rather than a fixed one
      const wall = r.dataset.side === 'in' ? 'borderBottomLeftRadius' : 'borderBottomRightRadius';
      const wallTop = r.dataset.side === 'in' ? 'borderTopLeftRadius' : 'borderTopRightRadius';
      return {
        run: r.dataset.run,
        side: r.dataset.side,
        top: parseFloat(cs[wallTop]),
        bottom: parseFloat(cs[wall]),
        tail: after.content !== 'none',
      };
    }),
  );
  check('every message carries a run marker', rows.length > 0 && rows.every((r) => Boolean(r.run)), `${rows.length} rows`);
  const first = rows.find((r) => r.run === 'first');
  const last = rows.find((r) => r.run === 'last');
  if (first) check('first of a run: rounded top, no tail', first.top > 8 && !first.tail, JSON.stringify(first));
  if (last) check('last of a run: square tail corner, hook drawn', last.bottom < 1 && last.tail, JSON.stringify(last));
  const thread = await page.evaluate(() => {
    const t = document.querySelector('#messages');
    return { scroll: t.scrollWidth, client: t.clientWidth };
  });
  check('thread has no horizontal overflow', thread.scroll === thread.client, `${thread.scroll}/${thread.client}`);
  check('no JS errors (thread)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ── header opens the right screen in both chat types ─────────────────────
{
  const { ctx, page, errors } = await session(390, 844);

  await openChat(page, 'Jack');
  const privateTitle = await page.evaluate(() => document.querySelector('.chat-header-main')?.title);
  await page.click('.chat-header-main');
  await page.waitForTimeout(600);
  check('private header opens the profile', Boolean(await page.evaluate(() => document.querySelector('.profile-screen .screen-title'))), privateTitle);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);

  await page.click('#chat-header .back-btn');
  await page.waitForTimeout(500);
  await openChat(page, 'Our Group');
  const groupTitle = await page.evaluate(() => document.querySelector('.chat-header-main')?.title);
  await page.click('.chat-header-main');
  await page.waitForTimeout(700);
  const info = await page.evaluate(() => {
    const s = document.querySelector('.chat-info');
    if (!s) return null;
    return {
      name: s.querySelector('.ci-name')?.textContent,
      sub: s.querySelector('.ci-sub')?.textContent,
      members: s.querySelectorAll('.ci-member').length,
      desc: Boolean(s.querySelector('.ci-desc-text, .ci-desc-empty')),
      actions: s.querySelectorAll('.ci-action, .ci-danger .label').length,
      circles: [...s.querySelectorAll('.ci-action .ci-action-label')].map((l) => l.textContent),
    };
  });
  check('group header opens group info', Boolean(info) && info.members > 0, `${groupTitle} · ${info?.members} members`);
  check('info page shows name and count', Boolean(info?.name) && /member/.test(info?.sub ?? ''), `${info?.name} · ${info?.sub}`);
  check('info page has description + actions', Boolean(info?.desc) && (info?.actions ?? 0) >= 3);
  check('no JS errors (info page)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}


// ── reconnect: two live clients, a real socket cut, more than one page ──
{
  const a = await session(390, 844);
  const b = await session(390, 844);
  await Promise.all([openChat(a.page, 'Someone'), openChat(b.page, 'Someone')]);
  const prefix = `catch-up-${Date.now()}-`;
  const before = await a.page.evaluate(async () => {
    const { socket } = await window.appModule('ws');
    const { store } = await window.appModule('store');
    const chat = store.activeChat();
    const cursor = Math.max(0, ...chat.messages.map(m => m.id));
    const closed = new Promise(resolve => socket.ws.addEventListener('close', () => resolve(), { once: true }));
    socket.close();
    await closed;
    return { chatId: chat.id, cursor };
  });
  const count = 65;
  await b.page.evaluate(async ({ prefix, count }) => {
    const { socket } = await window.appModule('ws');
    const { store } = await window.appModule('store');
    const cid = store.state.activeChatId;
    for (let i = 0; i < count; i++) {
      if (i && i % 25 === 0) await new Promise(resolve => setTimeout(resolve, 1100));
      socket.send({ t: 'msg.send', cid, tempId: prefix + i, text: prefix + i });
    }
  }, { prefix, count });
  const rows = page => page.locator('#messages .msg-content').filter({ hasText: prefix });
  await rows(b.page).nth(count - 1).waitFor();
  check('disconnected client missed more than a page', await rows(a.page).count() === 0);
  const resync = a.page.waitForResponse(r => r.url().endsWith(`/api/chats/${before.chatId}/messages?since=${before.cursor}`));
  await a.page.evaluate(async () => (await window.appModule('ws')).socket.connect());
  const result = await (await resync).json();
  await rows(a.page).nth(count - 1).waitFor();
  const restored = await rows(a.page).allTextContents();
  check('reconnect uses the last real id and restores every message exactly once in order',
    result.messages.length === count && !result.hasMore && restored.length === count &&
    restored.every((text, i) => text === prefix + i), `${restored.length} messages`);
  check('no JS errors (reconnect)', !a.errors.length && !b.errors.length, [...a.errors, ...b.errors].join(' | '));
  await Promise.all([a.ctx.close(), b.ctx.close()]);
}

// ── emoji: broad set + recents ──────────────────────────────────────────
{
  const { ctx, page, errors } = await session(390, 844);
  await openChat(page, 'Jack');
  await page.click('#emoji-btn');
  await page.waitForTimeout(400);
  const panel = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('.emoji-cat-btn')];
    return {
      open: !document.querySelector('.emoji-panel')?.classList.contains('hidden'),
      tabs: tabs.length,
      cells: document.querySelectorAll('.emoji-cell').length,
      titles: tabs.map((t) => t.title),
    };
  });
  check('emoji panel opens with a recents tab', panel.open && panel.titles[0] === 'Recently used', panel.titles.join(', '));
  check('emoji set is broad', panel.tabs >= 10 && panel.cells >= 80, `${panel.tabs} categories, ${panel.cells} cells in the active one`);

  // pick one, reopen: it should now be first in recents
  const first = await page.evaluate(() => document.querySelector('.emoji-cell')?.textContent ?? '');
  await page.click('.emoji-cell');
  await page.waitForTimeout(200);
  const typed = await page.evaluate(() => document.querySelector('#composer textarea')?.value ?? '');
  check('clicking an emoji inserts it at the cursor', typed.includes(first), JSON.stringify(typed.slice(0, 12)));

  // the panel is still open — clicking a cell does not close it
  const panelOpen = await page.evaluate(() => !document.querySelector('.emoji-panel').classList.contains('hidden'));
  check('panel stays open after picking an emoji', panelOpen);
  const recents = await page.evaluate(() => {
    document.querySelector('.emoji-cat-btn[title="Recently used"]')?.click();
    return [...document.querySelectorAll('.emoji-cell')].map((c) => c.textContent).slice(0, 3);
  });
  check('a used emoji appears in recents', recents.includes(first), JSON.stringify(recents));

  // the panel must open from its trigger, and the category strip must not need
  // a sideways scrollbar (eleven tabs, one row, inside the panel)
  const geometry = await page.evaluate(() => {
    const panel = document.querySelector('.emoji-panel');
    const btn = document.querySelector('#emoji-btn');
    const cats = document.querySelector('.emoji-cats');
    const tabs = [...document.querySelectorAll('.emoji-cat-btn')];
    return {
      panelLeft: Math.round(panel.getBoundingClientRect().left),
      btnLeft: Math.round(btn.getBoundingClientRect().left),
      panelRight: Math.round(panel.getBoundingClientRect().right),
      viewport: window.innerWidth,
      overflow: cats.scrollWidth - cats.clientWidth,
      rows: new Set(tabs.map((t) => t.offsetTop)).size,
    };
  });
  check(
    'panel is open and inside the viewport',
    geometry.panelRight > 0 && geometry.panelRight <= geometry.viewport,
    JSON.stringify(geometry),
  );
  check('category strip has no horizontal scrollbar', geometry.overflow <= 0, `overflow ${geometry.overflow}px`);
  check('all categories sit on one row', geometry.rows === 1, `${geometry.rows} row(s)`);
  check('no JS errors (emoji)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

{
  // desktop: the trigger is not at the window's edge, so anchoring matters
  const { ctx, page } = await session(1280, 800);
  await openChat(page, 'Our Group');
  await page.click('#emoji-btn');
  await page.waitForTimeout(400);
  const geo = await page.evaluate(() => {
    const panel = document.querySelector('.emoji-panel').getBoundingClientRect();
    const btn = document.querySelector('#emoji-btn').getBoundingClientRect();
    return { delta: Math.round(panel.left - btn.left), panelW: Math.round(panel.width) };
  });
  check('desktop: panel opens from the emoji button, not the opposite corner', Math.abs(geo.delta) <= 2, `off by ${geo.delta}px, ${geo.panelW}px wide`);
  await ctx.close();
}

// ── hardware back walks back through the app, not out of it ──────────────
{
  const { ctx, page, errors } = await session(390, 844);
  const shown = (sel) =>
    page.evaluate((s) => {
      const el = document.querySelector(s);
      return Boolean(el && el.getBoundingClientRect().width > 0);
    }, sel);
  const goBack = async () => {
    await page.evaluate(() => history.back());
    await page.waitForTimeout(600);
  };

  await openChat(page, 'Jack');
  check('phone: the conversation replaces the list', await shown('#chat-header'));
  await goBack();
  check(
    'back closes the conversation and stays in the app',
    !(await shown('#chat-header')) && (await shown('#sidebar')),
    `app alive: ${await page.evaluate(() => Boolean(document.querySelector('#main-view')?.offsetParent))}`,
  );

  await page.click('#btn-drawer');
  await page.waitForTimeout(500);
  check('drawer opens', await shown('.drawer'));
  await goBack();
  check('back closes the drawer', !(await shown('.drawer')) && (await shown('#sidebar')));

  await page.click('#btn-me');
  await page.waitForTimeout(600);
  check('settings opens', await shown('.settings-screen'));
  await goBack();
  check('back closes settings', !(await shown('.settings-screen')) && (await shown('#sidebar')));

  // a modal sits on top of a chat: back must close the modal first, then the chat
  await openChat(page, 'Jack');
  await page.click('.chat-header-main');
  await page.waitForTimeout(600);
  const screenUp = await shown('.profile-screen');
  await goBack();
  const screenGone = !(await shown('.profile-screen'));
  check('back closes the profile screen first', screenUp && screenGone && (await shown('#chat-header')));
  await goBack();
  check('and then the conversation', !(await shown('#chat-header')) && (await shown('#sidebar')));

  check('no JS errors (back stack)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ── settings: accent + theme + profile editor ────────────────────────────
{
  const { ctx, page, errors } = await session(390, 844);
  await page.click('#btn-me');
  await page.waitForTimeout(700);

  const swatches = await page.evaluate(() => document.querySelectorAll('.set-swatch').length);
  check('appearance offers the accent palette', swatches >= 5, `${swatches} swatches`);

  // pick a swatch that is NOT the current one, so the check is repeatable
  const target = await page.evaluate(() => {
    const active = document.querySelector('.set-swatch.on')?.dataset.accent;
    const other = [...document.querySelectorAll('.set-swatch')].find((b) => b.dataset.accent !== active);
    return other?.dataset.accent ?? null;
  });
  const before = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  await page.click(`.set-swatch[data-accent="${target}"]`);
  await page.waitForTimeout(800);
  const after = await page.evaluate(() => ({
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    on: document.querySelector('.set-swatch.on')?.dataset.accent,
  }));
  check('picking an accent applies it', after.on === target && after.accent !== before, `${before} → ${after.accent} (${target})`);

  await page.click('.set-chip:has-text("Light")');
  await page.waitForTimeout(300);
  check('light theme toggles', await page.evaluate(() => document.documentElement.dataset.theme === 'light'));
  await page.click('.set-chip:has-text("Dark")');
  await page.waitForTimeout(300);

  const closed = await page.evaluate(() => {
    const editor = document.querySelector('.profile-editor');
    return { h: Math.round(editor.getBoundingClientRect().height), label: document.querySelector('.set-profile .set-link')?.textContent };
  });
  await page.click('.set-profile .set-row-side');
  await page.waitForTimeout(600);
  const open = await page.evaluate(() => {
    const editor = document.querySelector('.profile-editor');
    return {
      h: Math.round(editor.getBoundingClientRect().height),
      label: document.querySelector('.set-profile .set-link')?.textContent,
      rows: document.querySelectorAll('.pe-row').length,
      avatar: Math.round(document.querySelector('.set-profile .avatar').getBoundingClientRect().width),
      applies: [...document.querySelectorAll('.pe-apply')].map((b) => b.disabled),
    };
  });
  check('profile editor is closed by default', closed.h === 0 && closed.label === 'Edit', JSON.stringify(closed));
  check('Edit unwinds two rows and grows the picture', open.h > 150 && open.rows === 2 && open.avatar > 70, JSON.stringify({ h: open.h, avatar: open.avatar }));
  check('Apply starts disabled in both rows', open.applies.every(Boolean), JSON.stringify(open.applies));
  check('no JS errors (settings)', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ── An open chat reacts to the same file.expired event as pool eviction ───
{
  const { ctx, page, errors } = await session(390, 844);
  const name = `temporary-${Date.now()}.txt`;
  const caption = `lifetime ${Date.now()}`;
  await openChat(page, 'Buddy');
  await page.setInputFiles('#file-input', { name, mimeType: 'text/plain', buffer: Buffer.from(name) });
  check('a document defaults to My cloud with two choices',
    await page.locator('.file-lifetime button').count() === 2 &&
    await page.locator('.file-lifetime [aria-pressed=true]').textContent() === 'My cloud');
  await page.getByRole('button', { name: 'Temporary' }).click();
  await page.fill('.send-file-caption', caption);
  const upload = page.waitForResponse(r => r.url().endsWith('/api/upload'));
  await page.click('.confirm-send');
  const { file } = await (await upload).json();
  const row = page.locator('.msg-row:not(.pending)').filter({ hasText: caption });
  await row.waitFor();
  check('selected temporary lifetime reaches the server and bubble', file.temporary && await row.locator('.temporary-chip').isVisible());
  await ctx.request.delete(`${BASE}/api/library/${file.id}`, { headers: { authorization: `Bearer ${auth.token}` } });
  await row.locator('.file-unavailable').waitFor();
  check('file.expired replaces an open temporary bubble with only the tile and caption',
    await row.locator('.temporary-chip, .file-name, .file-size, img').count() === 0 &&
    await row.locator('.file-unavailable').textContent() === 'File unavailable');
  check('no JS errors (file lifetime)', !errors.length, errors.join(' | '));
  await ctx.close();
}

// ── My cloud: a file shared in chat and uploaded from Settings ────────────
{
  const { ctx, page, errors } = await session(390, 844);
  const name = `library-${Date.now()}.txt`;
  const file = { name, mimeType: 'text/plain', buffer: Buffer.from(`contents of ${name}`) };
  await openChat(page, 'Buddy');
  await page.setInputFiles('#file-input', file);
  await page.fill('.send-file-caption', `caption ${Date.now()}`);
  const uploaded = page.waitForResponse(r => r.url().endsWith('/api/upload'));
  await page.press('.send-file-caption', 'Enter');
  const { file: sent } = await (await uploaded).json();
  await page.locator('.msg-row:not(.pending) .file-name').filter({ hasText: name }).waitFor();
  const desktop = await session(1280, 900);
  await openChat(desktop.page, 'Buddy');
  await desktop.page.locator('.file-name').filter({ hasText: name }).click({ button: 'right' });
  check('a message with an attachment offers Save to my cloud',
    await desktop.page.locator('.ctx-menu').getByText('Save to my cloud', { exact: true }).count() === 1);
  await desktop.page.locator('.ctx-menu').getByText('Reply', { exact: true }).click();
  const reply = desktop.page.locator('#reply-bar .reply-info');
  const preview = desktop.page.locator('.chat-item.active .chat-item-preview');
  await reply.filter({ hasText: name }).waitFor();
  await preview.filter({ hasText: name }).waitFor();
  const headers = { authorization: `Bearer ${auth.token}` };
  const temp = `temp-${name}`;
  const uploadTemp = await ctx.request.post(`${BASE}/api/upload`, { headers, multipart: {
    lifetime: 'temporary', file: { ...file, name: temp, buffer: Buffer.from(temp) },
  } });
  const { file: temporary } = await uploadTemp.json();
  await page.click('#chat-header .back-btn');
  await page.click('#btn-me');
  await page.getByText('My cloud', { exact: true }).click();
  const row = page.locator(`.library-file[data-file-id="${sent.id}"]`);
  await row.waitFor();
  const usage = page.locator('.library-usage progress').first();
  const before = await usage.evaluate(el => el.value);
  check('My cloud opens with usage and a shared file', await row.isVisible() && before >= file.buffer.length);
  check('every cloud row can be sent to a chat', await row.getByRole('button', { name: 'Send to chat' }).count() === 1);
  await row.getByRole('button', { name: 'Send to chat' }).click();
  await page.locator('.share-modal .share-chat').first().waitFor();
  await page.locator('.modal-overlay.show').waitFor();
  check('Share lists chats to pick from', await page.locator('.share-modal .share-chat').count() > 0);
  await page.keyboard.press('Escape');
  await page.locator('.modal-overlay').waitFor({ state: 'detached' });
  // the hamburger menu is the shortcut to this screen
  await page.locator('.library .screen-top button').first().click();
  await page.locator('.library').waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await page.locator('.settings-screen').waitFor({ state: 'detached' });
  await page.click('#btn-drawer');
  const cloudNav = page.locator('.drawer .drawer-item', { hasText: 'My cloud' });
  await cloudNav.waitFor();
  check('the menu carries a My cloud shortcut', await cloudNav.count() === 1);
  await cloudNav.click();
  await row.waitFor();
  check('the shortcut opens My cloud', await page.locator('.library').isVisible());
  const promoted = page.locator(`.library-file[data-file-id="${temporary.id}"]`);
  await promoted.getByRole('button', { name: 'Keep' }).click();
  await promoted.locator('.temporary-chip').waitFor({ state: 'detached' });
  check('Keep moves a temporary row to My cloud and updates usage', await promoted.isVisible() &&
    !await promoted.getByRole('button', { name: 'Keep' }).count() && await usage.evaluate(el => el.value) === before + temp.length);
  await ctx.request.delete(`${BASE}/api/library/${temporary.id}`, { headers });
  await promoted.waitFor({ state: 'detached' });
  check('remote deletion refreshes an open library', await usage.evaluate(el => el.value) === before);
  const extra = `kept-${name}`;
  await page.setInputFiles('#library-upload', { ...file, name: extra, buffer: Buffer.from(extra) });
  const kept = page.locator('.library-file').filter({ hasText: extra });
  await kept.waitFor();
  check('library upload is kept and updates usage', await kept.locator('.temporary-chip').count() === 0 &&
    await usage.evaluate(el => el.value) === before + extra.length);
  check('cloud list fits a phone', await page.locator('.library .set-scroll').evaluate(el => el.scrollWidth <= el.clientWidth));
  const download = page.waitForEvent('download');
  await kept.getByRole('button', { name: 'Download' }).click();
  check('library download keeps its filename', (await download).suggestedFilename() === extra);
  await kept.getByRole('button', { name: 'Delete' }).click();
  await page.click('.confirm-delete');
  await kept.waitFor({ state: 'detached' });
  await row.getByRole('button', { name: 'Delete' }).click();
  await page.waitForSelector('.modal-overlay.show .confirm-delete');
  check('Delete asks before removing the file', await row.isVisible());
  await page.keyboard.press('Escape');
  await page.waitForSelector('.modal-overlay', { state: 'detached' });
  check('Escape cancels just the confirmation', await row.isVisible());
  await row.getByRole('button', { name: 'Delete' }).click();
  await page.click('.confirm-delete');
  await row.waitFor({ state: 'detached' });
  check('Delete removes the row and reduces usage', await usage.evaluate(el => el.value) === before - file.buffer.length);
  await reply.filter({ hasText: 'File unavailable' }).waitFor();
  check('an open reply and chat preview lose the expired filename', (await preview.innerText()).includes('File unavailable') &&
    !(await desktop.page.locator('#main-view').innerText()).includes(name));
  check('no JS errors (live deletion)', !desktop.errors.length, desktop.errors.join(' | '));
  await desktop.ctx.close();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await openChat(page, 'Buddy');
  const tile = page.locator('.msg-row .file-unavailable').last();
  check('attachment disappears from cached history and leaves a generic tile',
    await tile.textContent() === 'File unavailable' && !(await page.locator('#messages').innerText()).includes(name));
  check('no JS errors (My cloud)', !errors.length, errors.join(' | '));
  await ctx.close();
}

await browser.close();
console.log(`\n${pass}/${pass + failures.length} UI checks passed`);
if (failures.length) {
  console.log('failed: ' + failures.join(' | '));
  process.exit(1);
}
