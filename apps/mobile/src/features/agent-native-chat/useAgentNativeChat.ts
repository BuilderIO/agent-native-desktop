import type { AgentThreadState } from "@agent-native/agentkit";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type { ProviderApprovalDecision, RuntimeRequestId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useMemo, useRef, useState } from "react";

import { isApprovalAccepted, threadPendingApprovals } from "./approvals";
import {
  setActiveAgentNativeThread,
  startNewAgentNativeChat,
  useActiveAgentNativeThread,
} from "./chatBackend";
import { failedRunMessage, isRunning, localFeedEntry, threadToFeed, userTexts } from "./feed";
import { followHostedApp, hostedAppContextAllowed, hostedMessage } from "./hostedAppPane";
import {
  getSharedChat,
  patchSharedChat,
  useSharedChat,
  type ChatAuth,
  type SharedChatState,
} from "./sharedChatState";
import {
  AgentNativeAuthError,
  chatClient,
  clearToken,
  readToken,
  signInToAgentNative,
} from "./session";
import { msg } from "gt-react-native";
import { m } from "../../i18n/messages";

export type { ChatAuth } from "./sharedChatState";

/** One Agent Native chat thread: its messages as native feed entries, plus send and stop. */
export function useAgentNativeChat() {
  const { auth, error, needsAiSetup, signingIn, outbox } = useSharedChat();
  const setAuth = (next: ChatAuth) => patchSharedChat({ auth: next });
  const setError = (next: string | null) => patchSharedChat({ error: next });
  const threadId = useActiveAgentNativeThread();
  const failedAuth = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the saved session token from the device keychain, which lives outside React
  useEffect(() => {
    let cancelled = false;
    void readToken().then((token) => {
      // A sign-in or sign-out that finished while the keychain was read wins.
      if (!cancelled && getSharedChat().auth === "checking")
        patchSharedChat({ auth: token ? "signed-in" : "signed-out" });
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
    const update = () => {
      const next = client.getThread(threadId);
      if (next) followHostedApp(next);
      setThread(next);
    };
    update();
    return client.subscribe(update);
  }, [client, threadId]);

  const setOutbox = (next: SharedChatState["outbox"]) => patchSharedChat({ outbox: next });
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
        localFeedEntry(
          "local-problem",
          "assistant",
          m(msg("Could not send: {problem}", { problem })),
          threadId,
        ),
      );
    return entries;
  }, [thread, threadId, outbox, error]);
  const running = thread ? isRunning(thread) : false;
  const hostedApprovals = useMemo(() => (thread ? threadPendingApprovals(thread) : []), [thread]);
  const pendingApprovals = useMemo(
    () => hostedApprovals.map((entry) => entry.approval),
    [hostedApprovals],
  );
  const activePendingApproval = pendingApprovals[0] ?? null;
  const [respondingApproval, setRespondingApproval] = useState<{
    readonly threadId: string;
    readonly requestId: RuntimeRequestId;
  } | null>(null);
  const respondingApprovalRef = useRef<RuntimeRequestId | null>(null);
  const respondingApprovalId =
    respondingApproval?.threadId === threadId ? respondingApproval.requestId : null;

  const handleFailure = (cause: unknown) => {
    if (cause instanceof AgentNativeAuthError) {
      failedAuth.current = true;
      void clearToken().then(() => setAuth("signed-out"));
      setError(m(msg("Your session expired. Sign in again.")));
      return;
    }
    if (cause instanceof Error && cause.name === "AgentChatAiSetupRequiredError") {
      // The account has no Builder.io connection or AI key on the hosted chat yet.
      patchSharedChat({ needsAiSetup: true });
      setError(m(msg("Connect Builder.io to start chatting.")));
      return;
    }
    console.warn("[agent-native-chat]", cause);
    setError(cause instanceof Error ? cause.message : m(msg("Something went wrong.")));
  };

  const respondToApproval = async (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
    feedback?: string,
  ): Promise<AtomCommandResult<unknown, unknown> | undefined> => {
    if (respondingApprovalRef.current !== null) return undefined;
    const entry = hostedApprovals.find((candidate) => candidate.approval.requestId === requestId);
    if (!entry || entry.approval.responseCapability !== "live" || entry.runId === null) {
      return undefined;
    }

    const approved = isApprovalAccepted(decision);
    const optionId = approved ? entry.approveOptionId : entry.denyOptionId;
    const trimmedFeedback = feedback?.trim();
    const targetThreadId = threadId;
    const resolveInput = {
      threadId: targetThreadId,
      runId: entry.runId,
      approvalId: requestId,
      ...(optionId ? { optionId } : {}),
      response: {
        decision: (approved ? "approve" : "deny") as "approve" | "deny",
        optionIds: [optionId ?? (approved ? "approve" : "deny")],
        ...(trimmedFeedback ? { other: trimmedFeedback } : {}),
      },
    };

    setError(null);
    respondingApprovalRef.current = requestId;
    setRespondingApproval({ threadId: targetThreadId, requestId });

    let succeeded = false;
    try {
      await chatClient().resolveApproval(resolveInput);
      succeeded = true;
    } catch (cause) {
      handleFailure(cause);
    }

    // Not a `finally`: React Compiler cannot lower try/finally, and the catch above absorbs errors.
    if (respondingApprovalRef.current === requestId) respondingApprovalRef.current = null;
    setRespondingApproval((current) =>
      current?.threadId === targetThreadId && current.requestId === requestId ? null : current,
    );
    return succeeded ? AsyncResult.success(undefined) : undefined;
  };

  return {
    auth,
    threadId,
    feed,
    running,
    activePendingApproval,
    pendingApprovals,
    respondingApprovalId,
    respondToApproval,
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
      patchSharedChat({ signingIn: true });
      setError(null);
      try {
        if (await signInToAgentNative()) setAuth("signed-in");
        else setError(m(msg("Google sign-in did not finish. Try again.")));
      } catch (cause) {
        handleFailure(cause);
      }
      // Not a `finally`: React Compiler cannot lower try/finally, and the catch above absorbs errors.
      patchSharedChat({ signingIn: false });
    },
    send: async (text: string) => {
      // Capture the currently included page before loading the thread can switch the visible app.
      const message = hostedMessage(threadId, text, hostedAppContextAllowed(threadId));
      setError(null);
      setOutbox([...getSharedChat().outbox, { id: `local-${Date.now()}`, text, threadId }]);
      try {
        const active = chatClient();
        await active.loadThread(threadId);
        await active.sendMessage({
          threadId,
          text: await message,
          options: {},
        });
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
