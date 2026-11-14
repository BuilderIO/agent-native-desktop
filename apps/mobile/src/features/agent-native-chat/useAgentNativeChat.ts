import type { AgentThreadState } from "@agent-native/agentkit";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  setActiveAgentNativeThread,
  startNewAgentNativeChat,
  useActiveAgentNativeThread,
} from "./chatBackend";
import { failedRunMessage, isRunning, localFeedEntry, threadToFeed, userTexts } from "./feed";
import {
  AgentNativeAuthError,
  chatClient,
  clearToken,
  readToken,
  signInToAgentNative,
} from "./session";

export type ChatAuth = "checking" | "signed-out" | "signed-in";

/** One Agent Native chat thread: its messages as native feed entries, plus send and stop. */
export function useAgentNativeChat() {
  const [auth, setAuth] = useState<ChatAuth>("checking");
  const threadId = useActiveAgentNativeThread();
  const [error, setError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [needsAiSetup, setNeedsAiSetup] = useState(false);
  const failedAuth = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the saved session token from the device keychain, which lives outside React
  useEffect(() => {
    let cancelled = false;
    void readToken().then((token) => {
      if (!cancelled) setAuth(token ? "signed-in" : "signed-out");
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const client = auth === "signed-in" ? chatClient() : null;
  const [thread, setThread] = useState<AgentThreadState | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the chat client's thread store, which lives outside React
  useEffect(() => {
    if (!client) return undefined;
    const update = () => setThread(client.getThread(threadId));
    update();
    return client.subscribe(update);
  }, [client, threadId]);

  const [outbox, setOutbox] = useState<
    ReadonlyArray<{ id: string; text: string; threadId: string }>
  >([]);
  const feed = useMemo(() => {
    const entries = thread ? threadToFeed(thread, threadId) : [];
    const known = thread ? userTexts(thread) : [];
    // A sent message shows at once; it gives way to the thread's own copy once that arrives.
    for (const sent of outbox) {
      if (sent.threadId === threadId && !known.includes(sent.text))
        entries.push(localFeedEntry(sent.id, "user", sent.text, threadId));
    }
    const problem = error ?? (thread ? failedRunMessage(thread) : null);
    if (problem)
      entries.push(
        localFeedEntry("local-problem", "assistant", `Could not send: ${problem}`, threadId),
      );
    return entries;
  }, [thread, threadId, outbox, error]);
  const running = thread ? isRunning(thread) : false;

  const handleFailure = (cause: unknown) => {
    if (cause instanceof AgentNativeAuthError) {
      failedAuth.current = true;
      void clearToken().then(() => setAuth("signed-out"));
      setError("Your session expired. Sign in again.");
      return;
    }
    if (cause instanceof Error && cause.name === "AgentChatAiSetupRequiredError") {
      // The account has no Builder.io connection or AI key on the hosted chat yet.
      setNeedsAiSetup(true);
      setError("Connect Builder.io to start chatting.");
      return;
    }
    console.warn("[agent-native-chat]", cause);
    setError(cause instanceof Error ? cause.message : "Something went wrong.");
  };

  return {
    auth,
    threadId,
    feed,
    running,
    error,
    needsAiSetup,
    signingIn,
    openThread: (id: string) => {
      setError(null);
      setOutbox([]);
      setActiveAgentNativeThread(id);
      void chatClient().loadThread(id).catch(handleFailure);
    },
    newChat: () => {
      setError(null);
      setOutbox([]);
      startNewAgentNativeChat();
    },
    signIn: async () => {
      setSigningIn(true);
      setError(null);
      try {
        if (await signInToAgentNative()) setAuth("signed-in");
        else setError("Google sign-in did not finish. Try again.");
      } catch (cause) {
        handleFailure(cause);
      } finally {
        setSigningIn(false);
      }
    },
    send: async (text: string) => {
      setError(null);
      setOutbox((current) => [...current, { id: `local-${Date.now()}`, text, threadId }]);
      try {
        const active = chatClient();
        await active.loadThread(threadId);
        await active.sendMessage({ threadId, text, options: {} });
      } catch (cause) {
        handleFailure(cause);
      }
    },
    stop: () => {
      const active = thread?.activeRunIds.at(-1);
      if (active) void chatClient().cancelRun(threadId, active);
    },
  };
}
