import { useSyncExternalStore } from "react";

export type ChatAuth = "checking" | "signed-out" | "signed-in";

export interface SharedChatState {
  readonly auth: ChatAuth;
  readonly error: string | null;
  readonly needsAiSetup: boolean;
  readonly signingIn: boolean;
  readonly outbox: ReadonlyArray<{ id: string; text: string; threadId: string }>;
}

/**
 * The chat's session state is shared, so the Chats screen and the bottom bar (which sends from
 * every tab) agree on sign-in, pending messages and errors.
 */
let state: SharedChatState = {
  auth: "checking",
  error: null,
  needsAiSetup: false,
  signingIn: false,
  outbox: [],
};
const listeners = new Set<() => void>();

export function patchSharedChat(patch: Partial<SharedChatState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export const getSharedChat = () => state;

export function useSharedChat(): SharedChatState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
  );
}
