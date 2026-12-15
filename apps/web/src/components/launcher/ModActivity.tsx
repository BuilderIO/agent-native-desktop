import { useRouter } from "@tanstack/react-router";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useEffect, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { revealPlainChat } from "~/lib/revealChatPane";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { subscribeToT3Update } from "./sourceClient";
import { activeEditor, setAppPaneHidden } from "./library";
import { jobSummary, modJobStore, useModJobs, type ModJob } from "./modJobs";
import { askModJobAgent, attachModJobChat } from "./modJobChat";
import { modJobGateway } from "./modJobGateway";

export function beginReplay() {
  const job = modJobStore.beginT3Update();
  void attachModJobChat(modJobStore, job.id, modJobGateway);
}

function useOpenJob() {
  const router = useRouter();
  const gt = useGT();
  return useStableCallback(async (job: ModJob) => {
    const thread = await attachModJobChat(modJobStore, job.id, modJobGateway);
    if (!thread) {
      toastManager.add({
        type: "error",
        title: gt("Chat unavailable. Check your agent connection."),
      });
      return;
    }
    if (activeEditor()) setAppPaneHidden(true);
    revealPlainChat();
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: {
        environmentId: thread.environmentId as EnvironmentId,
        threadId: thread.threadId as ThreadId,
      },
    });
  });
}

export function ModNotifications() {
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
    let prior = modJobStore.list();
    return modJobStore.subscribe(() => {
      const next = modJobStore.list();
      const changed = next.filter(
        (job) =>
          job.status === "failed" && prior.find((old) => old.id === job.id)?.status === "running",
      );
      prior = next;
      for (const job of changed) {
        toastManager.add({
          type: "error",
          title: jobSummary(job, messages),
          actionProps: { children: gt("Open chat"), onClick: () => void open(job) },
        });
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
            <Button variant="outline" size="sm" onClick={() => void open(job)}>
              {gt("Open chat")}
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

export function ModChatStatus({
  environmentId,
  threadId,
}: {
  environmentId: string;
  threadId: string;
}) {
  const jobs = useModJobs();
  const job = jobs.find(
    (j) => j.thread?.environmentId === environmentId && j.thread.threadId === threadId,
  );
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
        gt("What went wrong and how can we fix it? Ask me before changing anything."),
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
      <span>{jobSummary(job, messages)}</span>
      {job.status === "failed" && !job.asked && (
        <Button size="sm" variant="outline" disabled={sending} onClick={() => void ask()}>
          {gt("Ask agent for help")}
        </Button>
      )}
    </div>
  );
}
