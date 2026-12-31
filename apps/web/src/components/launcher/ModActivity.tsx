import { ModInstallReview } from "./ModInstallReview";
import { useRouter } from "@tanstack/react-router";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useRepairPhase } from "./ReviewedProgress";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { useQuietThreadShell } from "~/state/entities";
import { threadSelection } from "~/launcherThreadTabs";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { subscribeToT3Update } from "./sourceClient";
import { activeEditor } from "./library";
import { openModChat } from "./modAppChat";
import { jobSummary, modJobStore, useModJobForThread, type ModJob } from "./modJobs";
import { askModJobAgent, attachModJobChat } from "./modJobChat";
import { Elapsed } from "./getProgress";
import { getQueueSnapshot, isStoppingGet, subscribeToGets } from "./reviewedGetQueue";
import { useReviewedMods } from "./useReviewedMods";
import { modJobGateway } from "./modJobGateway";

function startReplay(mode: "automatic" | "confirmed" | "mac") {
  return import("./t3Update").then(({ requestT3Update }) => requestT3Update(mode));
}

export function beginReplay(thread?: ScopedThreadRef) {
  const job = modJobStore.beginT3Update();
  if (thread) modJobStore.patch(job.id, (current) => ({ ...current, thread, chat: "ready" }));
  else if (!job.thread) void attachModJobChat(modJobStore, job.id, modJobGateway);
}

function warrantsRecovery(job: ModJob) {
  return (
    job.status === "failed" &&
    !job.asked &&
    !job.thread &&
    job.chat !== "on-demand" &&
    (job.failure === "conflict" || job.failure === "edits-conflict")
  );
}

// Toast and activity can race one another while the local workspace is starting.
let openRequest = 0;
function beginOpenRequest(router: ReturnType<typeof useRouter>) {
  const id = ++openRequest;
  const owner = threadSelection.current;
  const editor = activeEditor();
  const location = router.state.location;
  return () =>
    id === openRequest &&
    owner === threadSelection.current &&
    editor === activeEditor() &&
    location === router.state.location;
}

function useOpenJob() {
  const router = useRouter();
  const gt = useGT();
  return useStableCallback(async function open(job: ModJob) {
    const stillCurrent = beginOpenRequest(router);
    const thread = await attachModJobChat(modJobStore, job.id, modJobGateway, "user");
    if (!stillCurrent()) return;
    if (!thread) {
      if (!modJobStore.get(job.id)) {
        toastManager.add({ type: "error", title: gt`This update is no longer listed.` });
        return;
      }
      toastManager.add({
        type: "error",
        title: gt`Couldn’t open this chat.`,
        actionProps: { children: gt`Retry`, onClick: () => void open(job) },
      });
      return;
    }
    modJobStore.select(job.id);
    await openModChat(router, {
      environmentId: thread.environmentId as EnvironmentId,
      threadId: thread.threadId as ThreadId,
    });
  });
}

export function ModNotifications() {
  const failureToasts = useRef(new Map<string, string>());
  const recovering = useRef(new Set<string>());
  const open = useOpenJob();
  const router = useRouter();
  const gt = useGT();
  const messages = useMessages();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe once to replay events from Electron, including standalone launches.
  useEffect(() => {
    return subscribeToT3Update((phase) => {
      if (phase === "automatic" || phase === "confirmed" || phase === "mac") {
        void startReplay(phase);
      } else if (phase === "running") beginReplay();
      else modJobStore.finishT3Update(phase);
    });
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A failure toast belongs to a job transition, never to restoring the activity list.
  useEffect(() => {
    const failures = failureToasts.current;
    let prior = modJobStore.list();
    return modJobStore.subscribe(() => {
      const next = modJobStore.list();
      const changed = next.filter(
        (job) =>
          !job.installChat &&
          job.status === "failed" &&
          prior.find((old) => old.id === job.id)?.status === "running",
      );
      prior = next;
      for (const job of next) {
        if (job.status !== "running") continue;
        const toastId = failures.get(job.id);
        if (!toastId) continue;
        failures.delete(job.id);
        toastManager.close(toastId);
      }
      for (const job of changed) {
        // A connection prompt already owns this request. A scratch conversation
        // would not have access to the blocked repair.
        if (!job.thread && job.repair?.phase === "needs-account") continue;
        const toastId = toastManager.add({
          type: "error",
          title: jobSummary(job, messages),
          actionProps:
            job.failure === "stale-revision" || job.failure === "operation-unavailable"
              ? {
                  children: gt`Refresh`,
                  onClick: () => window.dispatchEvent(new Event("launcher-source-updated")),
                }
              : job.failure === "unclear-place" && !job.repairMessageId
                ? {
                    children: gt`Ask agent for help`,
                    onClick: () =>
                      void askModJobAgent(
                        modJobStore,
                        job.id,
                        gt`What went wrong and how can we fix it?`,
                        modJobGateway,
                      ).then(
                        () => open(job),
                        () => open(job),
                      ),
                  }
                : {
                    children: job.repairMessageId ? gt`Continue in chat` : gt`Open chat`,
                    onClick: () => void open(job),
                  },
          onRemove: () => {
            // An earlier toast can finish exiting after the retry has failed again.
            if (failures.get(job.id) === toastId) failures.delete(job.id);
          },
        });
        failures.set(job.id, toastId);
        if (!warrantsRecovery(job) || recovering.current.has(job.id)) continue;
        recovering.current.add(job.id);
        const stillCurrent = beginOpenRequest(router);
        void askModJobAgent(
          modJobStore,
          job.id,
          gt`What went wrong and how can we fix it?`,
          modJobGateway,
        ).then(
          () => {
            if (stillCurrent()) return open(job);
          },
          () => {},
        );
      }
    });
  }, [gt, messages, open, router]);
  return null;
}

function RepairProgress({
  job,
  applying,
  stopping,
}: {
  job: ModJob;
  applying: boolean;
  stopping: boolean;
}) {
  const phase = useRepairPhase(job.thread as ScopedThreadRef, applying, stopping);
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-sm"
    >
      {phase?.label} <Elapsed key={job.id} paused={phase?.paused} />
    </div>
  );
}

function RetryRepair({ job }: { job: ModJob }) {
  const gt = useGT();
  const item = job.items[0];
  const mods = useReviewedMods(true, item?.appId);
  if (!item || modJobStore.latestInstall(item)?.id !== job.id) return null;
  const row = mods.items.find(
    (candidate) => candidate.id === item.id && candidate.appId === item.appId,
  );
  if (!row || row.installed || (!row.canAdapt && row.phase !== "failed")) return null;
  const connect = row.connectAI || job.repair?.phase === "needs-account";
  const retry = () => {
    if (
      modJobStore.latestInstall(item)?.id !== job.id ||
      modJobStore.get(job.id)?.status !== "failed"
    )
      return;
    const entry = getQueueSnapshot().get(row.id);
    if (connect && entry?.jobId === job.id && entry.connectAI) return entry.connectAI();
    if (connect || row.canAdapt || (job.repairMessageId && job.repairRequestId))
      void mods.install([row.id]);
    else void mods.retry(row.id);
  };
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={!!row.disabledReason && !row.canAdapt}
      onClick={retry}
    >
      {connect ? gt`Connect AI` : gt`Retry`}
    </Button>
  );
}

export function ModChatStatus({
  environmentId,
  threadId,
}: {
  environmentId: string;
  threadId: string;
}) {
  const job = useModJobForThread(environmentId, threadId);
  // Ask sends a server turn directly. An unsent app draft belongs to the normal composer.
  const draft = useComposerDraftStore((store) => {
    if (!job) return false;
    const session = store.getDraftSessionByRef({
      environmentId: environmentId as EnvironmentId,
      threadId: threadId as ThreadId,
    });
    return !!session && !session.promotedTo;
  });
  const gt = useGT();
  const messages = useMessages();
  const [sending, setSending] = useState(false);
  // An app draft or an Ask conversation is not the installer's repair thread.
  const repairPhase = useSyncExternalStore(subscribeToGets, () => {
    const entry = getQueueSnapshot().get(job?.items[0]?.id ?? "");
    if (
      !job ||
      entry?.jobId !== job.id ||
      (!entry.asked && !(entry.chat && entry.phase === "failed"))
    )
      return;
    return isStoppingGet(entry) ? "stopping" : entry.phase;
  });
  const repair = repairPhase || !!(job?.repairMessageId && job.repairRequestId);
  const shell = useQuietThreadShell(
    job?.status === "failed" && job.repairMessageId && job.repairRequestId && job.thread
      ? (job.thread as ScopedThreadRef)
      : null,
  );
  const writing =
    shell &&
    (shell.hasPendingApprovals ||
      shell.hasPendingUserInput ||
      threadRuntimeIsActive(shell.runtime));
  // Shared installs have one progress surface and one verified outcome per selection.
  if (!job || job.installChat)
    return (
      <ModInstallReview
        thread={{ environmentId: environmentId as EnvironmentId, threadId: threadId as ThreadId }}
      />
    );
  if (job && ((job.status === "running" && repair) || writing))
    return (
      <RepairProgress
        job={job}
        stopping={repairPhase === "stopping"}
        applying={
          job.repair?.phase === "applying" || (repairPhase ?? job.items[0]?.phase) === "building"
        }
      />
    );
  if (!job || job.status !== "failed") return null;
  const ask = async () => {
    setSending(true);
    try {
      await askModJobAgent(
        modJobStore,
        job.id,
        gt`What went wrong and how can we fix it?`,
        modJobGateway,
      );
    } catch {
      toastManager.add({ type: "error", title: gt`Could not send your question. Try again.` });
    }
    setSending(false);
  };
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2 text-sm"
    >
      <span>{jobSummary(job, messages)}</span>
      {(repair || job.repair?.phase === "needs-account") && <RetryRepair job={job} />}
      {!repair && !job.asked && !draft && job.repair?.phase !== "needs-account" && (
        <Button size="sm" variant="outline" disabled={sending} onClick={() => void ask()}>
          {gt`Ask agent for help`}
        </Button>
      )}
    </div>
  );
}
