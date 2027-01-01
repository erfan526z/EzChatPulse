import './tokens.css';
import './styles.css';
import { api, ApiError, getToken, setToken } from './api';
import { clientHome, compatibleClient, isDesktop, isShell, TOKEN } from './client';
import { watchClientSession } from './client-session';
import { disablePush } from './push';
import { store } from './store';
import { socket } from './ws';
import { closeActiveChat, markActiveRead, refreshChats, openChat } from './actions';
import { mountLogin } from './ui/login';
import { mountSidebar } from './ui/sidebar';
import { mountChatPane } from './ui/chat';
import { useDesktopDrafts } from './ui/drafts';
import { radio } from './ui/player';
import { applyAccent, initTheme } from './ui/theme';
import { mountIcons } from './ui/icons';
import { initNotifications, ensureNotifications } from './ui/notifications';

// the sprite must exist before any icon is built
mountIcons();

const loginView = document.querySelector<HTMLDivElement>('#login-view')!;
const mainView = document.querySelector<HTMLDivElement>('#main-view')!;
const emptyState = document.querySelector<HTMLDivElement>('#empty-state')!;

function showLogin(): void {
  loginView.classList.remove('hidden');
  mainView.classList.add('hidden');
  emptyState.classList.add('hidden');
}

function showMain(): void {
  loginView.classList.add('hidden');
  mainView.classList.remove('hidden');
}

function showClientError(message: string): void {
  showLogin();
  loginView.innerHTML = `<div class="login-card" role="alert">
    <h1>EzChatPulse</h1><p class="login-sub"></p><button class="link-btn" type="button">Retry</button>
  </div>`;
  loginView.querySelector('p')!.textContent = message;
  loginView.querySelector('button')!.onclick = () => location.reload();
}

async function enterApp(): Promise<void> {
  // The shared Android/browser login can change while /api/me is in flight.
  if (getToken() !== store.state.session?.token) return location.reload();
  showMain();
  const userId = store.state.session!.user.id;
  if (isDesktop) useDesktopDrafts(userId, localStorage.getItem(TOKEN) ? localStorage : sessionStorage);
  watchClientSession(() => {
    mainView.classList.add('hidden');
    socket.close();
    location.reload();
  });
  radio.mount(mainView, userId);
  socket.connect();
  initNotifications();
  try {
    await refreshChats();
  } catch (err) {
    console.warn('initial chat load failed:', err);
  }

  // a notification click that had to open a fresh tab carries the chat id in
  // the query string; a click on an already-open tab arrives as an event
  const wanted = Number(new URLSearchParams(location.search).get('open'));
  if (Number.isSafeInteger(wanted) && wanted > 0) {
    history.replaceState(null, '', clientHome);
    if (store.state.chats.has(wanted)) void openChat(wanted);
  }
  window.addEventListener('chatpulse:open-chat', (event) => {
    const chatId = (event as CustomEvent<{ chatId: number }>).detail?.chatId;
    if (store.state.chats.has(chatId)) void openChat(chatId);
  });
  if (isShell) {
    const restored = () => {
      socket.resume();
      if (store.activeChat()?.unread) markActiveRead();
    };
    window.addEventListener('focus', restored);
    window.addEventListener('online', restored);
    document.addEventListener('visibilitychange', restored);
  }
}

/** Keep the app the size of the *visible* area.
 *
 * Chrome honours `interactive-widget=resizes-content` (layout shrinks with the
 * keyboard); Firefox Android does not, so the keyboard merely pans the page and
 * the header scrolls away. Pinning --app-height to the visual viewport makes
 * both behave the same: the app gets shorter instead of sliding up. */
function pinAppHeight(): void {
  const vv = window.visualViewport;
  if (!vv) return;
  const set = (): void => {
    document.documentElement.style.setProperty('--app-height', `${Math.round(vv.height)}px`);
  };
  set();
  vv.addEventListener('resize', set);
}

async function boot(): Promise<void> {
  // before anything paints: theme from this device, accent from the account
  initTheme();
  pinAppHeight();
  if (isShell) {
    try {
      if (!await compatibleClient()) {
        return showClientError('This server requires a newer client. Update EzChatPulse or open it in your browser.');
      }
    } catch {
      return showClientError('Could not reach the server. Check your connection and try again.');
    }
  }
  mountLogin(() => { void enterApp(); });
  // register the worker on every load, logged in or not: it serves
  // notification clicks, and a registered worker is what makes the app
  // installable — Chrome will not offer install without one
  void ensureNotifications();
  mountSidebar((chatId) => {
    void openChat(chatId);
  });
  mountChatPane();

  // Esc closes the open chat (unless a modal, the lightbox or a screen is up)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // an overlay owns Escape: a modal, the lightbox, or an info/settings screen
    if (document.querySelector('#modal-root .modal-overlay, #lightbox:not(.hidden), .settings-screen.show')) return;
    if (store.state.activeChatId != null) closeActiveChat();
  });

  const token = getToken();
  if (!token) {
    void disablePush().catch(() => {});
    showLogin();
    return;
  }
  try {
    const { user, requireVerifiedEmail } = await api.me();
    applyAccent(user.accent ?? null);
    store.setSession({ token, user });
    store.setRequireVerifiedEmail(Boolean(requireVerifiedEmail));
    await enterApp();
  } catch (error) {
    if (getToken() !== token) return location.reload();
    if (isShell && (!(error instanceof ApiError) || error.status !== 401)) {
      return showClientError('Could not restore your session. Check your connection and try again.');
    }
    void disablePush().catch(() => {});
    setToken(null);
    showLogin();
  }
}

void boot();
