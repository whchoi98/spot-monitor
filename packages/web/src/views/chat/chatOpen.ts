import { useSyncExternalStore } from 'react';

// Whether the chat panel is open. The button in the top bar and the panel read the same value.
// It is kept in the storage of the browser tab, so a reload shows the panel as it was.

export const CHAT_OPEN_KEY = 'sm.chat.open';
/** The id of the panel: the button that opens it names it in `aria-controls`. */
export const CHAT_PANEL_ID = 'chat-panel';

const listeners = new Set<() => void>();

function stored(): boolean {
  try {
    return sessionStorage.getItem(CHAT_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

let open = stored();

export function isChatOpen(): boolean {
  return open;
}

/** Opens or closes the panel. A browser without a storage keeps the value until the page is left. */
export function setChatOpen(next: boolean): void {
  if (next === open) return;
  open = next;
  try {
    if (next) sessionStorage.setItem(CHAT_OPEN_KEY, '1');
    else sessionStorage.removeItem(CHAT_OPEN_KEY);
  } catch {
    // a full or closed storage: the panel opens and closes all the same
  }
  for (const notify of [...listeners]) notify();
}

export function subscribeChatOpen(notify: () => void): () => void {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useChatOpen(): boolean {
  return useSyncExternalStore(subscribeChatOpen, isChatOpen);
}
