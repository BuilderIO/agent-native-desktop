import { useSyncExternalStore } from "react";

/** Which backend the Chats tab shows: Agent Native's hosted chat (the default) or your own servers. */
export type ChatBackend = "agent-native" | "servers";

let current: ChatBackend = "agent-native";
const listeners = new Set<() => void>();

export function setChatBackend(next: ChatBackend) {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

export function useChatBackend(): ChatBackend {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => current,
  );
}
