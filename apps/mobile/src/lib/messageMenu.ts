import { useSyncExternalStore } from "react";

/**
 * Whether a message's focus menu is open in the thread on screen (threadProtocol's `messageMenu`). While it is, the app's floating chrome
 * (FloatingBar, ChatPage's composer) fades out, so the thread's blur and dim cover the whole screen, as a native context menu's do.
 */
let open = false;
const listeners = new Set<() => void>();

export function setMessageMenu(next: boolean) {
  if (open === next) return;
  open = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useMessageMenu = () => useSyncExternalStore(subscribe, () => open);
