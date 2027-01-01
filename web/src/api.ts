import type { ChatDTO, ChatSummary, FileDTO, Lifetime, MessageDTO, ProfileResponse, SearchHit, Session, UserDTO } from './types';
import { getToken, isDesktop } from './client';
export { getToken, setToken } from './client';

export interface AudioTrack {
  fileId: number;
  name: string;
  sender: string;
}

// Desktop hosts use bearer authentication only. Keep the browser's admin
// cookie out of the dedicated application profile.
const credentials = isDesktop ? 'omit' : 'same-origin';
// Keep private desktop attachments in the window's blob cache. An immutable
// HTTP cache entry can otherwise be reused after a different account signs in.
const fileCache = isDesktop ? 'no-store' : 'default';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** parsed response body, when the server sent one (e.g. captchaRequired) */
    public body?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface CaptchaChallenge {
  token: string;
  svg: string;
  expiresInSec: number;
}

// <img>/<a> can't send Authorization headers, so files are fetched with
// the token and exposed as object URLs (cached per file URL).
const blobCache = new Map<string, string>();
const animated = new Set<string>();

export function isAnimatedBlob(blobUrl: string): boolean {
  return animated.has(blobUrl);
}
/** fetches already running, so N renders of one image cost one request */
const blobInFlight = new Map<string, { promise: Promise<string>; controller: AbortController }>();

export function forgetFile(id: number): void {
  for (const [url, pending] of blobInFlight) {
    if (url.split('?')[0] === `/api/files/${id}`) pending.controller.abort();
  }
  for (const [url, blob] of blobCache) {
    if (url.split('?')[0] !== `/api/files/${id}`) continue;
    URL.revokeObjectURL(blob);
    animated.delete(blob);
    blobCache.delete(url);
  }
}

/** With cache=false the caller owns the object URL and must revoke it on close. */
export async function authedFileUrl(url: string, cache = true): Promise<string> {
  if (!cache) {
    const res = await fetch(url, { credentials, cache: fileCache, headers: { authorization: `Bearer ${getToken()}` } });
    if (!res.ok) throw new ApiError(res.status, 'Failed to load file');
    return URL.createObjectURL(await res.blob());
  }
  const cached = blobCache.get(url);
  if (cached) return cached;

  const running = blobInFlight.get(url);
  if (running) return running.promise;

  const controller = new AbortController();
  const job = (async () => {
    const res = await fetch(url, {
      credentials, cache: fileCache, signal: controller.signal, headers: { authorization: `Bearer ${getToken()}` },
    });
    if (!res.ok) throw new ApiError(res.status, 'Failed to load file');
    const blob = await res.blob();
    controller.signal.throwIfAborted();
    const objUrl = URL.createObjectURL(blob);
    if (res.headers.get('x-animated-image') === '1') animated.add(objUrl);
    blobCache.set(url, objUrl);
    return objUrl;
  })().finally(() => blobInFlight.delete(url));

  blobInFlight.set(url, { promise: job, controller });
  return job;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...((options.headers as Record<string, string>) ?? {}) };
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(path, { credentials, ...options, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(res.status, (body as { error?: string }).error ?? res.statusText, body as Record<string, unknown>);
  }
  return body as T;
}

export interface CaptchaAnswer {
  token: string;
  answer: string;
}

export type Digest = 'off' | 'hourly' | 'daily';
export interface NotificationSettings {
  pushPublicKey: string | null;
  mailAvailable: boolean;
  emailVerified: boolean;
  digest: Digest;
}

export const api = {
  captcha: () => request<CaptchaChallenge>('/api/captcha'),
  registrationPolicy: () => request<{ open: boolean; emailRequired: boolean }>('/api/registration-policy'),

  forgotPassword: (email: string) =>
    request<{ ok: true }>('/api/auth/forgot-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    }),

  resetPassword: (token: string, password: string) =>
    request<{ ok: true }>('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, password }),
    }),

  register: (username: string, displayName: string, password: string, captcha?: CaptchaAnswer, email?: string) =>
    request<Session>('/api/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username,
        displayName,
        password,
        ...(email ? { email } : {}),
        ...(captcha ? { captchaToken: captcha.token, captchaAnswer: captcha.answer } : {}),
      }),
    }),
  login: (username: string, password: string, captcha?: CaptchaAnswer) =>
    request<Session>('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username,
        password,
        ...(captcha ? { captchaToken: captcha.token, captchaAnswer: captcha.answer } : {}),
      }),
    }),
  me: (signal?: AbortSignal) => request<{ user: UserDTO; requireVerifiedEmail?: boolean }>('/api/me', { signal }),
  notifications: () => request<NotificationSettings>('/api/notifications'),
  digest: (digest: Digest) => request<NotificationSettings>('/api/notifications/digest', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ digest }),
  }),
  subscribePush: (sub: PushSubscription) => request<{ ok: boolean }>('/api/notifications/push', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub.toJSON()),
  }),
  unsubscribePush: (endpoint: string) => request<{ ok: boolean }>('/api/notifications/push', {
    method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint }),
    keepalive: true, signal: AbortSignal.timeout(3000),
  }),
  resendVerification: () =>
    request<{ sent: boolean; to?: string; error?: string }>('/api/me/verify-email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    }),
  updateMe: (body: {
    displayName?: string;
    currentPassword?: string;
    newPassword?: string;
    email?: string;
    bio?: string;
    avatarFileId?: number | null;
    accent?: string | null;
  }) =>
    request<{ user: UserDTO; token?: string }>('/api/me', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  users: (q: string) => request<{ users: UserDTO[] }>(`/api/users?q=${encodeURIComponent(q)}`),
  profile: (userId: number) => request<ProfileResponse>(`/api/users/${userId}/profile`),
  chats: () => request<{ chats: ChatDTO[] }>('/api/chats'),
  createPrivate: (userId: number) =>
    request<{ chatId: number }>('/api/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'private', userId }),
    }),
  createGroup: (name: string, userIds: number[]) =>
    request<{ chatId: number }>('/api/chats', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'group', name, userIds }),
    }),
  chat: (id: number) => request<{ chat: ChatDTO }>(`/api/chats/${id}`),
  chatAudio: (id: number) => request<{ tracks: AudioTrack[] }>(`/api/chats/${id}/audio`),
  messages: (id: number, before?: number) =>
    request<{ messages: MessageDTO[] }>(`/api/chats/${id}/messages${before ? `?before=${before}` : ''}`),
  messagesSince: (id: number, since: number) =>
    request<{ messages: MessageDTO[]; hasMore: boolean }>(`/api/chats/${id}/messages?since=${since}`),
  messagesAround: (id: number, around: number, limit = 50) =>
    request<{ messages: MessageDTO[] }>(`/api/chats/${id}/messages?around=${around}&limit=${limit}`),
  search: (q: string, limit = 30) =>
    request<{ results: SearchHit[] }>(`/api/search?q=${encodeURIComponent(q)}&limit=${limit}`),
  read: (id: number, msgId: number) =>
    request<{ ok: boolean }>(`/api/chats/${id}/read`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ msgId }),
    }),
  updateChat: (chatId: number, body: { description?: string }) =>
    request<{ chat: ChatSummary }>(`/api/chats/${chatId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),

  addMember: (id: number, userId: number) =>
    request<{ members: unknown[] }>(`/api/chats/${id}/members`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId }),
    }),
  removeMember: (id: number, userId: number) =>
    request<{ ok: boolean }>(`/api/chats/${id}/members`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId }),
    }),
  leaveGroup: (id: number) =>
    request<{ ok: boolean; chatDeleted: boolean }>(`/api/chats/${id}/leave`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    }),
  deleteGroup: (id: number) =>
    request<{ ok: boolean }>(`/api/chats/${id}`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
    }),
  library: () => request<{
    files: FileDTO[];
    usage: { keptBytes: number; keptLimitBytes: number; temporaryBytes: number; temporaryLimitBytes: number };
  }>('/api/library'),
  keepFile: (id: number) => request<{ ok: boolean }>(`/api/library/${id}/keep`, { method: 'POST' }),
  feedback: (input: { kind: string; title: string; body: string }) =>
    request<{ id: number }>('/api/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
  saveToCloud: (fileId: number) => request<{ file: FileDTO; added: boolean }>('/api/library/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileId }),
  }),
  deleteFile: (id: number) => request<{ ok: boolean }>(`/api/library/${id}`, { method: 'DELETE' }),
  upload(file: File, onProgress?: (pct: number) => void, lifetime: Lifetime = 'kept') {
    const fd = new FormData();
    fd.append('lifetime', lifetime);
    fd.append('file', file);
    // Same-origin XHR always accepts cookies, even with withCredentials=false.
    // Use the cookie-free fetch path in a desktop profile, including for admins.
    if (isDesktop) return request<{ file: FileDTO }>('/api/upload', { method: 'POST', body: fd });
    return new Promise<{ file: FileDTO }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/upload');
      const token = getToken();
      if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(JSON.parse(xhr.responseText));
        } else {
          let message = 'Upload failed';
          try {
            message = JSON.parse(xhr.responseText).error ?? message;
          } catch {
            /* keep default */
          }
          reject(new ApiError(xhr.status, message));
        }
      };
      xhr.onerror = () => reject(new ApiError(0, 'Network error'));
      xhr.send(fd);
    });
  },
};
