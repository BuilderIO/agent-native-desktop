import {
  ALWAYS_ON_SILENT_REPLY,
  ALWAYS_ON_WAKE_MARKER,
  isAlwaysOnWelcomePrompt,
  alwaysOnInlineAppMatches,
} from "@t3tools/shared/alwaysOnPolicy";

import {
  WEEKLY_WORKFLOW_DISCOVERY_TITLE,
  isWorkflowSuggestion,
} from "@t3tools/shared/workflowDiscovery";

import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";

const filtered = new WeakMap<ReadonlyArray<ThreadFeedEntry>, ReadonlyArray<ThreadFeedEntry>>();

const isWakePrompt = (entry: ThreadFeedEntry): boolean =>
  entry.type === "message" &&
  entry.message.role === "user" &&
  entry.message.text.startsWith(ALWAYS_ON_WAKE_MARKER);

const isRealUserMessage = (entry: ThreadFeedEntry): boolean =>
  entry.type === "message" && entry.message.role === "user" && !isWakePrompt(entry);

// A partial reply still streaming toward the silent token must not flash into view.
const isSilentText = (text: string): boolean =>
  ALWAYS_ON_SILENT_REPLY.startsWith(text.trim().toUpperCase());

const isSilentReply = (entry: ThreadFeedEntry): boolean =>
  entry.type === "message" &&
  entry.message.role === "assistant" &&
  isSilentText(entry.message.text);

const isReasoning = (entry: ThreadFeedEntry): boolean =>
  entry.type === "activity-group" &&
  entry.activities.every((activity) => activity.workEntry.itemType === "reasoning");

type CardEntry = Extract<ThreadFeedEntry, { readonly type: "proactive-card" }>;

/** The sentence the agent wrote right before sharing the card, which introduces it in place of its summary. */
const cardLead = (shown: ReadonlyArray<ThreadFeedEntry>, index: number, card: CardEntry) => {
  let before = index - 1;
  while (before >= 0 && isReasoning(shown[before]!)) before -= 1;
  const entry = shown[before];
  return entry?.type === "message" &&
    entry.message.role === "assistant" &&
    !isSilentReply(entry) &&
    (entry.message.runId ?? null) === card.runId
    ? entry.message.id
    : undefined;
};

// A card whose facts did not change keeps its identity, so its row and the rows before it are reused.
const marked = new WeakMap<CardEntry, CardEntry>();
const markCard = (
  entry: CardEntry,
  facts: Pick<CardEntry, "welcomeCard" | "hasInlineApp" | "leadId">,
): CardEntry => {
  if (!facts.welcomeCard && !facts.hasInlineApp && facts.leadId === undefined) return entry;
  const previous = marked.get(entry);
  if (
    previous !== undefined &&
    previous.welcomeCard === facts.welcomeCard &&
    previous.hasInlineApp === facts.hasInlineApp &&
    previous.leadId === facts.leadId
  )
    return previous;
  const next = { ...entry, ...facts };
  marked.set(entry, next);
  return next;
};

const showsSomething = (entry: ThreadFeedEntry): boolean => {
  switch (entry.type) {
    case "message":
      return entry.message.role !== "assistant" || !isSilentText(entry.message.text);
    case "html-render":
    case "proactive-card":
    case "sent-message":
    case "mcp-app":
    case "action-receipt":
      return true;
    case "work-toggle":
      return entry.hasFailure;
    default:
      return false;
  }
};

/**
 * A scheduled wake is not something the person wrote, so its prompt never shows. A run that found
 * nothing to share leaves no trace in the chat; a run that said something or failed keeps
 * everything but the prompt.
 */
export function hideAlwaysOnWakeNoise(
  feed: ReadonlyArray<ThreadFeedEntry>,
): ReadonlyArray<ThreadFeedEntry> {
  if (!feed.some((entry) => entry.type === "proactive-card" || isWakePrompt(entry))) return feed;
  const cached = filtered.get(feed);
  if (cached !== undefined) return cached;

  const hidden = new Set<ThreadFeedEntry>();
  const welcomeCards = new Set<ThreadFeedEntry>();
  const inlineServersByRun = new Map<string, string[]>();
  for (const entry of feed) {
    if (entry.type !== "mcp-app" || entry.runId === null) continue;
    const servers = inlineServersByRun.get(entry.runId) ?? [];
    servers.push(entry.app.server);
    inlineServersByRun.set(entry.runId, servers);
  }
  for (let index = 0; index < feed.length; index += 1) {
    const prompt = feed[index];
    if (prompt === undefined || !isWakePrompt(prompt)) continue;
    hidden.add(prompt);
    let end = index + 1;
    while (end < feed.length && !isRealUserMessage(feed[end]!) && !isWakePrompt(feed[end]!)) {
      end += 1;
    }
    const run = feed.slice(index + 1, end);
    const weeklyDiscovery =
      prompt.type === "message" &&
      prompt.message.text.startsWith(
        `${ALWAYS_ON_WAKE_MARKER} ${WEEKLY_WORKFLOW_DISCOVERY_TITLE}.`,
      );
    if (weeklyDiscovery) {
      for (const entry of run) {
        if (entry.type !== "proactive-card" || !isWorkflowSuggestion(entry.card.dedupeKey))
          hidden.add(entry);
      }
    } else {
      const silent = !run.some(showsSomething);
      for (const entry of run) if (silent || isSilentReply(entry)) hidden.add(entry);
    }
    if (prompt.type === "message" && isAlwaysOnWelcomePrompt(prompt.message.text)) {
      for (const entry of run) {
        if (
          entry.type === "proactive-card" &&
          entry.card.kind === "note" &&
          !isWorkflowSuggestion(entry.card.dedupeKey)
        )
          welcomeCards.add(entry);
      }
    }
    index = end - 1;
  }
  const shown = feed.filter((entry) => !hidden.has(entry));
  const result = shown.map((entry, index) => {
    if (entry.type !== "proactive-card") return entry;
    const welcomeCard = welcomeCards.has(entry);
    const appId = entry.card.app?.appId;
    const hasInlineApp =
      appId !== undefined &&
      entry.runId !== null &&
      inlineServersByRun
        .get(entry.runId)
        ?.some((server) => alwaysOnInlineAppMatches(appId, server)) === true;
    const leadId = cardLead(shown, index, entry);
    return markCard(entry, {
      welcomeCard,
      hasInlineApp,
      ...(leadId === undefined ? {} : { leadId }),
    });
  });
  filtered.set(feed, result);
  return result;
}
