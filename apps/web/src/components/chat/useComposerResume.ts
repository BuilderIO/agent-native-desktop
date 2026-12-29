import { useStableCallback } from "../../hooks/useStableCallback";
import { requestConnectAi, type ConnectAiRequest } from "../../lib/connectAi";
import { useMessages, msg } from "gt-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import type { EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { useEffect, useRef, useState } from "react";
import { newMessageId } from "~/lib/utils";
import type { ComposerHandleRef } from "../../composerHandleContext";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import type { makeThreadErrorSetter } from "../ChatView.logic";
import { draftSendState } from "./chatViewSend";
import type { useTimelineFollow } from "./useTimelineFollow";
import type { useUsageLimitsPanel } from "./useUsageLimitsPanel";

interface ComposerResumeInput {
  readonly environmentId: EnvironmentId;
  readonly routeThreadKey: string;
  readonly currentRouteThreadKeyRef: { readonly current: string | null };
  readonly activeThread: EnvironmentThreadShell | undefined;
  readonly transportRetry: boolean;
  readonly reconnect?: ConnectAiRequest["reconnect"];
  readonly resumableRunId: RunId | null;
  readonly build?:
    | {
        readonly expectedRun: RunId | null;
        readonly held: RunId | undefined;
        readonly connect: (() => Promise<boolean>) | undefined;
      }
    | undefined;
  readonly canResume: boolean;
  readonly isSendBusy: boolean;
  readonly isRevertingCheckpoint: boolean;
  readonly threadDetailLoading: boolean;
  readonly activeEnvironmentUnavailable: boolean;
  readonly runtimeMode: RuntimeMode;
  readonly localCheckoutBranchMismatch: { readonly currentBranch: string } | null;
  readonly composerRef: ComposerHandleRef;
  readonly persistThreadSettingsForNextTurn: (input: {
    threadId: EnvironmentThreadShell["id"];
    createdAt: string;
    branch?: string;
    runtimeMode: RuntimeMode;
    interactionMode: ProviderInteractionMode;
  }) => Promise<AtomCommandResult<void, unknown>>;
  readonly clearUsageLimitsFor: ReturnType<typeof useUsageLimitsPanel>["clearFor"];
  readonly scrollToEnd: ReturnType<typeof useTimelineFollow>["scrollToEnd"];
  readonly setThreadError: ReturnType<typeof makeThreadErrorSetter>;
}

/**
 * Resumes an interrupted run and/or releases the turns held
 * in its queue. Shares the per-route send lock with the composer's send paths.
 */
export function useComposerResume(input: ComposerResumeInput) {
  const m = useMessages();
  const {
    environmentId,
    routeThreadKey,
    currentRouteThreadKeyRef,
    activeThread,
    resumableRunId,
    reconnect,
    canResume,
    build,
    isSendBusy,
    isRevertingCheckpoint,
    threadDetailLoading,
    activeEnvironmentUnavailable,
    runtimeMode,
    localCheckoutBranchMismatch,
    composerRef,
    persistThreadSettingsForNextTurn,
    clearUsageLimitsFor,
    scrollToEnd,
    setThreadError,
  } = input;
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const resumeThreadQueue = useOrchestrationCommand(threadEnvironment.resumeThreadQueue, {
    reportFailure: false,
  });
  const [resumingThreadKeys, setResumingThreadKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const isResuming = resumingThreadKeys.has(routeThreadKey);
  const { sendInFlight: sendInFlightRef } = draftSendState(routeThreadKey);

  const acceptedRun = useRef<RunId | null>(null);
  const acceptedBuild = useRef<string | null>(null);
  const buildKey = build ? JSON.stringify([routeThreadKey, build.held, build.expectedRun]) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The server can stop the same run after releasing it from the held queue.
  useEffect(() => {
    if (acceptedBuild.current !== buildKey) acceptedBuild.current = null;
  }, [buildKey]);
  const retry = input.transportRetry || !!reconnect;
  const resumeRun = async () => {
    if (
      currentRouteThreadKeyRef.current !== routeThreadKey ||
      !activeThread ||
      (!canResume && (!build || reconnect)) ||
      (buildKey !== null && acceptedBuild.current === buildKey) ||
      (retry && resumableRunId !== null && acceptedRun.current === resumableRunId) ||
      isSendBusy ||
      isResuming ||
      isRevertingCheckpoint ||
      threadDetailLoading ||
      activeEnvironmentUnavailable ||
      sendInFlightRef.current
    ) {
      return;
    }
    const threadId = activeThread.id;
    sendInFlightRef.current = true;
    setResumingThreadKeys((current) => new Set(current).add(routeThreadKey));
    setThreadError(threadId, null);
    // Commands settle into a result, so this always runs.
    let retryDispatched = false;
    const resume = async () => {
      if (!build && resumableRunId === null) {
        return resumeThreadQueue({ environmentId, input: { threadId } });
      }
      // Read before the first await: the composer follows the route, so after the user switches
      // threads it holds the other thread's model.
      const modelSelection = composerRef.current?.getSendContext().selectedModelSelection;
      if (build?.held) {
        return resumeThreadQueue({
          environmentId,
          input: {
            threadId,
            runId: build.held,
            ...(modelSelection ? { modelSelection } : {}),
          },
        });
      }
      const interactionMode = retry ? activeThread.interactionMode : DEFAULT_INTERACTION_MODE;
      const createdAt = new Date().toISOString();
      const settingsResult = await persistThreadSettingsForNextTurn({
        threadId,
        createdAt,
        ...(localCheckoutBranchMismatch
          ? { branch: localCheckoutBranchMismatch.currentBranch }
          : {}),
        runtimeMode,
        interactionMode,
      });
      if (settingsResult._tag === "Failure") return settingsResult;
      // A manual continuation releases the queue in the same dispatch. A second release
      // could undo a newer Stop while the client is reconnecting.
      retryDispatched = retry;
      return startThreadTurn({
        environmentId,
        input: {
          threadId,
          ...(resumableRunId !== null ? { manualContinuationOfRunId: resumableRunId } : {}),
          ...(build ? { expectedStoppedRunId: build.expectedRun } : {}),
          ...(modelSelection ? { modelSelection } : {}),
          message: {
            messageId: newMessageId(),
            role: "user",
            text: resumableRunId === null ? m(msg("Continue")) : "",
            attachments: [],
          },
          runtimeMode,
          interactionMode,
          dispatchMode: "start",
        },
      });
    };
    const unlock = () => {
      sendInFlightRef.current = false;
      setResumingThreadKeys((current) => {
        const next = new Set(current);
        next.delete(routeThreadKey);
        return next;
      });
    };
    if (
      build?.connect &&
      (!(await build.connect()) || currentRouteThreadKeyRef.current !== routeThreadKey)
    ) {
      unlock();
      return;
    }
    const result = await resume();
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setThreadError(
          threadId,
          !retryDispatched
            ? (thrownErrorMessage(error, m) ?? m(msg("Could not resume thread.")))
            : [
                thrownErrorMessage(error, m),
                m(msg("This server could not retry the turn. Send a new message to continue.")),
              ]
                .filter(Boolean)
                .join(" "),
        );
      }
    } else {
      acceptedBuild.current = buildKey;
      acceptedRun.current = resumableRunId;
      clearUsageLimitsFor(routeThreadKey);
      if (currentRouteThreadKeyRef.current === routeThreadKey) scrollToEnd();
    }
    unlock();
  };
  const resumeAfterSignIn = useStableCallback(
    (expected: RunId | null, account: NonNullable<ConnectAiRequest["reconnect"]>) => {
      if (
        expected === resumableRunId &&
        account.instanceId === reconnect?.instanceId &&
        account.plan === reconnect.plan
      ) {
        void resumeRun();
      }
    },
  );
  const onResume = async () => {
    if (!reconnect) return resumeRun();
    requestConnectAi({
      environmentId,
      reconnect,
      onConnected: (plan, selection, instanceId) => {
        if (
          currentRouteThreadKeyRef.current !== routeThreadKey ||
          plan !== reconnect.plan ||
          (selection?.instanceId ?? instanceId) !== reconnect.instanceId
        )
          return;
        resumeAfterSignIn(resumableRunId, reconnect);
      },
    });
  };
  return { onResume, isResuming };
}
