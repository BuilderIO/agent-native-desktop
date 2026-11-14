import type { AgentThreadState } from "@agent-native/agentkit";
import type { MessageId, ThreadId } from "@t3tools/contracts";

import type { ThreadFeedEntry } from "../../lib/threadActivity";

const iso = (value: string | undefined) => {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return new Date(Number.isNaN(parsed) ? Date.now() : parsed).toISOString();
};

/** The thread's messages as the native chat feed shows them. */
export function threadToFeed(thread: AgentThreadState, threadId: string): ThreadFeedEntry[] {
  const running = thread.activeRunIds.some((runId) => {
    const status = thread.runs[runId]?.status;
    return status === "running" || status === "queued";
  });
  const entries: ThreadFeedEntry[] = [];
  thread.messages.forEach((message, index) => {
    if (message.role !== "user" && message.role !== "assistant") return;
    const text = message.parts
      .flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
      .join("\n");
    if (text.trim().length === 0) return;
    const createdAt = iso(message.createdAt);
    entries.push({
      type: "message",
      id: message.id,
      createdAt,
      message: {
        id: message.id as MessageId,
        role: message.role,
        text,
        attachments: [],
        runId: null,
        streaming: running && message.role === "assistant" && index === thread.messages.length - 1,
        visibility: "local",
        sourceThreadId: threadId as ThreadId,
        createdAt,
        updatedAt: createdAt,
      },
    });
  });
  return entries;
}

export function isRunning(thread: AgentThreadState): boolean {
  return thread.activeRunIds.some((runId) => {
    const status = thread.runs[runId]?.status;
    return status === "running" || status === "queued" || status === "awaiting_approval";
  });
}
