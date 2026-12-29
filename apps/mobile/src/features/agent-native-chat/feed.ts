import type { AgentThreadState } from "@agent-native/agentkit";
import type { MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { hostedMessageText } from "./hostedAppPane";

import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import { msg } from "gt-react-native";
import { m } from "../../i18n/messages";

const iso = (value: string | undefined) => {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return new Date(Number.isNaN(parsed) ? Date.now() : parsed).toISOString();
};

/** A message the phone holds itself: the one just sent, or a note about what went wrong. */
export function localFeedEntry(
  id: string,
  role: "user" | "assistant",
  text: string,
  threadId: string,
): ThreadFeedEntry {
  const createdAt = new Date().toISOString();
  return {
    type: "message",
    id,
    createdAt,
    message: {
      id: id as MessageId,
      role,
      text,
      attachments: [],
      runId: null,
      streaming: false,
      visibility: "local",
      sourceThreadId: threadId as ThreadId,
      createdAt,
      updatedAt: createdAt,
    },
  };
}

/** What the latest failed run reported, if a run has failed. */
export function failedRunMessage(thread: AgentThreadState): string | null {
  const failed = Object.values(thread.runs)
    .reverse()
    .find((run) => run?.status === "failed");
  const message = failed?.error?.message;
  return failed ? (message ?? m(msg("The run failed."))) : null;
}

/** The user messages the thread already holds, to tell which local sends it has caught up with. */
export function userTexts(thread: AgentThreadState): string[] {
  return thread.messages.flatMap((message) =>
    message.role === "user"
      ? [
          hostedMessageText(
            message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
          ),
        ]
      : [],
  );
}

/** The thread's messages as the native chat feed shows them. */
export function threadToFeed(thread: AgentThreadState, threadId: string): ThreadFeedEntry[] {
  const running = thread.activeRunIds.some((runId) => {
    const status = thread.runs[runId]?.status;
    return status === "running" || status === "queued";
  });
  const entries: ThreadFeedEntry[] = [];
  thread.messages.forEach((message, index) => {
    if (message.role !== "user" && message.role !== "assistant") return;
    const rawText = message.parts
      .flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
      .join("\n");
    const text = message.role === "user" ? hostedMessageText(rawText) : rawText;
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
