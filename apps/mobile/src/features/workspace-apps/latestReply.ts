import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";

/** The newest assistant message as plain text for the app panel's chat bubble, or null. */
export function latestAssistantReply(feed: ReadonlyArray<ThreadFeedEntry>): string | null {
  for (let index = feed.length - 1; index >= 0; index--) {
    const entry = feed[index];
    if (entry?.type !== "message" || entry.message.role !== "assistant") continue;
    const text = entry.message.text
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*_`#>]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (text.length > 0) return text;
  }
  return null;
}
