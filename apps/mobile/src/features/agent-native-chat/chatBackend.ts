import { useSyncExternalStore } from "react";

import { newThreadId } from "./session";

/** The environment id Agent Native chats run under. */
export const AGENT_NATIVE_ENVIRONMENT_ID = "agent-native";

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

let activeThread = newThreadId();
const threadListeners = new Set<() => void>();

/** The open Agent Native chat; it outlives the Chats screen so switching tabs keeps the conversation. */
export function setActiveAgentNativeThread(id: string) {
  if (id === activeThread) return;
  activeThread = id;
  for (const listener of threadListeners) listener();
}

/** Starts a fresh chat, e.g. when an app is launched from the Apps tab. */
export const startNewAgentNativeChat = () => setActiveAgentNativeThread(newThreadId());

export function useActiveAgentNativeThread(): string {
  return useSyncExternalStore(
    (listener) => {
      threadListeners.add(listener);
      return () => {
        threadListeners.delete(listener);
      };
    },
    () => activeThread,
  );
}
