import { useRouter } from "@tanstack/react-router";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { threadSelection } from "~/launcherThreadTabs";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { subscribeToT3Update } from "./sourceClient";
import { activeEditor, useLibrary } from "./library";
import { useLocalModRefresh } from "./localModRefresh";
import { ModReopenNotice } from "./ModReopenNotice";
import { currentModAppChat, openModChat } from "./modAppChat";
import { jobSummary, modJobStore, useModJobForThread, useModJobs, type ModJob } from "./modJobs";
import { askModJobAgent, attachModJobChat } from "./modJobChat";
import { modJobGateway } from "./modJobGateway";

export function beginReplay() {
  const job = modJobStore.beginT3Update();
  const current = currentModAppChat("t3");
  if (current && !job.thread) {
    modJobStore.patch(job.id, (value) => ({ ...value, thread: current.ref, chat: "ready" }));
  } else {
    void attachModJobChat(modJobStore, job.id, modJobGateway);
  }
}

// Toast and activity can race one another while the local workspace is starting.
let openRequest = 0;
function beginOpenRequest() {
  const id = ++openRequest;
  return () => id === openRequest;
}

function useOpenJob() {
  const router = useRouter();
  const gt = useGT();
  return useStableCallback(async function open(job: ModJob) {
    const stillCurrent = beginOpenRequest();
    const owner = threadSelection.current;
    const editor = activeEditor();
    const location = router.state.location;
    const thread = await attachModJobChat(modJobStore, job.id, modJobGateway, "user");
    if (
      !stillCurrent() ||
      owner !== threadSelection.current ||
      editor !== activeEditor() ||
      location !== router.state.location
    )
      return;
    if (!thread) {
      if (!modJobStore.get(job.id)) {
        toastManager.add({ type: "error", title: gt("This update is no longer listed.") });
        return;
      }
      toastManager.add({
        type: "error",
        title: gt("Couldn’t open this chat."),
        actionProps: { children: gt("Retry"), onClick: () => void open(job) },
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
  const open = useOpenJob();
  const gt = useGT();
  const messages = useMessages();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe once to replay events from Electron, including standalone launches.
  useEffect(() => {
    return subscribeToT3Update((phase) => {
      if (phase === "running") beginReplay();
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
          job.status === "failed" && prior.find((old) => old.id === job.id)?.status === "running",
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
        const toastId = toastManager.add({
          type: "error",
          title: jobSummary(job, messages),
          actionProps: { children: gt("Open chat"), onClick: () => void open(job) },
          onRemove: () => {
            // An earlier toast can finish exiting after the retry has failed again.
            if (failures.get(job.id) === toastId) failures.delete(job.id);
          },
        });
        failures.set(job.id, toastId);
      }
    });
  }, [gt, messages, open]);
  return null;
}

export function ModActivity() {
  const jobs = useModJobs();
  const gt = useGT();
  const messages = useMessages();
  const open = useOpenJob();
  if (!jobs.length) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-base font-semibold">{gt("Recent activity")}</h2>
      <div className="divide-y divide-border">
        {jobs.map((job) => (
          <div key={job.id} className="flex items-center justify-between gap-3 py-2 text-sm">
            <span className={job.status === "failed" ? "text-destructive" : undefined}>
              {jobSummary(job, messages)}
            </span>
            {(job.status === "failed" || (job.asked && job.thread)) && (
              <Button variant="outline" size="sm" onClick={() => void open(job)}>
                {job.status === "failed" ? gt("Open chat") : gt("See progress")}
              </Button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

// A successful Get saves the edition. The open editor can still be using the previous one.
function CompletedGet({ job, summary }: { job: ModJob; summary: string }) {
  const gt = useGT();
  const { tabs } = useLibrary();
  const refreshing = useLocalModRefresh();
  const pending = job.items.find((item) =>
    tabs.some(
      (tab) =>
        (tab.app.id === item.appId || (item.appId === "photocraft" && tab.photo)) &&
        tab.pendingMods?.has(item.id),
    ),
  );
  if (!pending) return <span>{summary}</span>;
  if (refreshing?.has(pending.id))
    return (
      <span>
        {gt("Refreshing…")} {pending.name}
      </span>
    );
  return (
    <>
      <span>
        {gt("Saved")} · {pending.name}
      </span>
      <ModReopenNotice appId={pending.appId} />
    </>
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
  if (!job) return null;
  const ask = async () => {
    setSending(true);
    try {
      await askModJobAgent(
        modJobStore,
        job.id,
        gt("What went wrong and how can we fix it?"),
        modJobGateway,
      );
    } catch {
      toastManager.add({ type: "error", title: gt("Could not send your question. Try again.") });
    }
    setSending(false);
  };
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2 text-sm"
    >
      {job.status === "succeeded" && job.kind === "install" ? (
        <CompletedGet job={job} summary={jobSummary(job, messages)} />
      ) : (
        <span>{jobSummary(job, messages)}</span>
      )}
      {job.status === "failed" && !job.asked && !draft && (
        <Button size="sm" variant="outline" disabled={sending} onClick={() => void ask()}>
          {gt("Ask agent for help")}
        </Button>
      )}
    </div>
  );
}
