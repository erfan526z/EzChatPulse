/**
 * Per-chat composer drafts, kept on this device (localStorage).
 *
 * A chat's draft can hold two things at once:
 *   text — the half-written new message
 *   edit — an unfinished edit of one specific message (msgId + its text)
 * Leaving a chat stores both; coming back restores them — including re-arming
 * the edit so the bubble is ringed again and the composer holds the edit text.
 */

export interface EditDraft {
  msgId: number;
  text: string;
}

export interface ChatDraft {
  text: string;
  edit?: EditDraft;
}

let storageKey = 'chatpulse.drafts.v1';
let storage: Storage | undefined;

function load(): Record<number, ChatDraft> {
  try {
    const raw = (storage ?? localStorage).getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, ChatDraft>;
    const out: Record<number, ChatDraft> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const id = Number(key);
      if (!Number.isInteger(id) || id <= 0 || typeof value !== 'object' || value === null) continue;
      const text = typeof value.text === 'string' ? value.text : '';
      const edit =
        value.edit && Number.isInteger(value.edit.msgId) && typeof value.edit.text === 'string'
          ? { msgId: value.edit.msgId, text: value.edit.text }
          : undefined;
      if (text || edit) out[id] = { text, ...(edit ? { edit } : {}) };
    }
    return out;
  } catch {
    return {};
  }
}

let drafts: Record<number, ChatDraft> = load();

/** A second person on the same desktop may belong to the same group. Keep
 * drafts separate by account and respect the selected sign-in lifetime. */
export function useDesktopDrafts(userId: number, area: Storage): void {
  storageKey = `chatpulse.drafts.v1.${userId}`;
  storage = area;
  drafts = load();
}

function persist(): void {
  try {
    (storage ?? localStorage).setItem(storageKey, JSON.stringify(drafts));
  } catch {
    /* private mode: keep the in-memory copy for this session */
  }
}

export function getDraft(chatId: number): ChatDraft | undefined {
  return drafts[chatId];
}

/** Store a draft; an empty one (no text, no edit) removes the entry. */
export function setDraft(chatId: number, draft: ChatDraft): void {
  const text = draft.text ?? '';
  const edit = draft.edit && draft.edit.text.length ? draft.edit : undefined;
  if (!text && !edit) {
    if (chatId in drafts) {
      delete drafts[chatId];
      persist();
    }
    return;
  }
  drafts[chatId] = { text, ...(edit ? { edit } : {}) };
  persist();
}

export function clearDraft(chatId: number): void {
  if (chatId in drafts) {
    delete drafts[chatId];
    persist();
  }
}
