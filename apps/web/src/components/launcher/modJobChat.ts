import type {
  CommandId,
  MessageId,
  ModelSelection,
  OrchestrationMessageContext,
} from "@t3tools/contracts";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import type { captureAgentChatOrigin } from "~/chatSidebarTabs";
import { modContext } from "~/lib/appViewContext";
import { jobPrompt, modJobTitle, type ModJobStore, type ModJobThread } from "./modJobs";

/**
 * What a job's conversation needs from the chat APIs. Injected so the effects stay testable
 * and the web app supplies the real commands (see modJobGateway.ts). None of these navigates.
 */
export type ModJobGateway = {
  /** Resolves an install chat or creates an empty job thread without sending a turn. */
  createThread(
    title: string,
    origin?: ReturnType<typeof captureAgentChatOrigin>,
    install?: {
      editor?: string;
      background?: boolean;
      project?: import("@t3tools/client-runtime/state/shell").EnvironmentProject;
      modelSelection?: ModelSelection;
      environmentId?: string;
      signal?: AbortSignal;
    },
  ): Promise<ModJobThread | null>;
  /** A model turn. Only called after the user asked. */
  sendTurn(
    thread: ModJobThread,
    text: string,
    context?: OrchestrationMessageContext,
    install?: {
      messageId: MessageId;
      commandId?: CommandId;
      requireIdle?: boolean;
      modelSelection?: ModelSelection;
      diagnostic?: boolean;
    },
  ): Promise<void>;
  /** Answers a question the agent asked in the job's thread. */
  answer(thread: ModJobThread, requestId: string, answers: Record<string, unknown>): Promise<void>;
  /** Approves or declines a tool request the agent made in the job's thread. */
  decide(thread: ModJobThread, requestId: string, approve: boolean): Promise<void>;
};

const inFlight = new Map<string, Promise<ModJobThread | null>>();

/** The launcher has resolved the app's own Recent. Leave explicit Ask and adaptation chats alone. */
export function bindOpeningModJobs(
  store: ModJobStore,
  ids: ReadonlySet<string>,
  thread: ModJobThread,
): boolean {
  let bound = false;
  for (const id of ids) {
    const job = store.get(id);
    if (
      !job ||
      job.chat !== "on-demand" ||
      job.thread ||
      job.asked ||
      job.status === "cancelled" ||
      inFlight.has(id)
    )
      continue;
    store.patch(id, (current) => ({ ...current, thread, chat: "ready" }));
    bound = true;
  }
  return bound;
}

/** Creates the job's conversation once, silently. A failure leaves the job working without chat. */
export function attachModJobChat(
  store: ModJobStore,
  jobId: string,
  gateway: ModJobGateway,
  trigger: "background" | "user" | "get" = "background",
): Promise<ModJobThread | null> {
  const current = store.get(jobId);
  if (!current) return Promise.resolve(null);
  if (current.thread) return Promise.resolve(current.thread);
  if (trigger === "background" && current.chat !== "pending") return Promise.resolve(null);
  const pending = inFlight.get(jobId);
  if (pending) return pending;
  const bind = async () => {
    // A different renderer may have bound this job while we waited for its creation.
    store.patch(jobId, (current) => current);
    const job = store.get(jobId);
    if (!job) return null;
    if (job.thread) return job.thread;
    if (job.chat !== "pending" && trigger === "background") return null;

    // Get binds the initiating app itself, even if another tab is now active.
    const title = modJobTitle(job);
    const creation =
      trigger === "get" ? gateway.createThread(title, null) : gateway.createThread(title);
    const thread = await creation.catch(() => null);
    // Adaptation may have bound its real conversation while scratch creation was pending.
    store.patch(jobId, (current) => {
      if (
        current.thread ||
        (trigger === "get" && job.status === "failed" && current.status !== "failed")
      )
        return current;
      return thread ? { ...current, chat: "ready", thread } : { ...current, chat: "unavailable" };
    });
    return store.get(jobId)?.thread ?? null;
  };
  // The promise map covers one renderer. Serialize the read/create/bind sequence across
  // renderers sharing this origin, independently for each job.
  const locks = globalThis.navigator?.locks;
  const attach = (locks ? locks.request(`agent-native.mod-chat:${jobId}`, bind) : bind()).finally(
    () => void inFlight.delete(jobId),
  );
  inFlight.set(jobId, attach);
  return attach;
}

/** Jobs left pending by a reload get their conversation now. */
export function resumeModJobChats(store: ModJobStore, gateway: ModJobGateway) {
  for (const job of store.list()) {
    // A running install may still bind the app or adaptation chat that started it.
    if (job.status !== "running" && job.chat === "pending" && !job.thread) {
      void attachModJobChat(store, job.id, gateway);
    }
  }
}

/** The one place a model turn starts: the user's question about a job, with its sanitized summary. */
export async function askModJobAgent(
  store: ModJobStore,
  jobId: string,
  question: string,
  gateway: ModJobGateway,
): Promise<void> {
  const job = store.get(jobId);
  if (!job) throw new Error("This update is no longer listed.");
  if (!question.trim()) throw new Error("Write a message first.");
  const thread = await attachModJobChat(store, jobId, gateway, "user");
  if (!thread) throw new Error("Chat is not ready yet.");
  const latest = store.get(jobId) ?? job;
  const record = modContext(modJobTitle(latest), jobPrompt(latest));
  await gateway.sendTurn(thread, question.trim() + " " + formatComposerContextReference(record), {
    version: 1,
    records: [record],
  });
  store.patch(jobId, (current) => (current.asked ? current : { ...current, asked: true }));
}

function threadOf(store: ModJobStore, jobId: string) {
  const thread = store.get(jobId)?.thread;
  if (!thread) throw new Error("This update has no conversation yet.");
  return thread;
}
export const answerModJob = (
  store: ModJobStore,
  jobId: string,
  requestId: string,
  answers: Record<string, unknown>,
  gateway: ModJobGateway,
) => gateway.answer(threadOf(store, jobId), requestId, answers);
export const decideModJob = (
  store: ModJobStore,
  jobId: string,
  requestId: string,
  approve: boolean,
  gateway: ModJobGateway,
) => gateway.decide(threadOf(store, jobId), requestId, approve);
