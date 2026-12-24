import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";

function cleanReplyText(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The newest assistant message as plain text for the app panel's chat bubble, or null. */
export function latestAssistantReply(feed: ReadonlyArray<ThreadFeedEntry>): string | null {
  for (let index = feed.length - 1; index >= 0; index--) {
    const entry = feed[index];
    if (entry?.type !== "message" || entry.message.role !== "assistant") continue;
    const text = cleanReplyText(entry.message.text);
    if (text.length > 0) return text;
  }
  return null;
}

/** The newest assistant message from projected turn items when the feed is built lazily. */
export function latestAssistantReplyFromTurnItems(
  items: ReadonlyArray<{
    readonly item:
      | { readonly type: "assistant_message"; readonly text: string }
      | { readonly type: string };
  }>,
): string | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]?.item;
    if (item?.type !== "assistant_message" || !("text" in item)) continue;
    const text = cleanReplyText(item.text);
    if (text.length > 0) return text;
  }
  return null;
}
