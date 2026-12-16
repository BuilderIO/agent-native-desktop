import {
  ALWAYS_ON_SILENT_REPLY,
  ALWAYS_ON_WAKE_MARKER,
  isAlwaysOnWelcomePrompt,
  readAlwaysOnMentionPrompt,
  alwaysOnInlineAppMatches,
} from "@t3tools/shared/alwaysOnPolicy";

import {
  WEEKLY_WORKFLOW_DISCOVERY_TITLE,
  isWorkflowSuggestion,
} from "@t3tools/shared/workflowDiscovery";

import type { TimelineEntry } from "../../session-logic";

const filtered = new WeakMap<TimelineEntry[], TimelineEntry[]>();

const isWakePrompt = (entry: TimelineEntry): boolean =>
  entry.kind === "message" &&
  entry.message.role === "user" &&
  entry.message.text.startsWith(ALWAYS_ON_WAKE_MARKER);

const isRealUserMessage = (entry: TimelineEntry): boolean =>
  entry.kind === "message" && entry.message.role === "user" && !isWakePrompt(entry);

// A partial reply still streaming toward the silent token must not flash into view.
const isSilentText = (text: string): boolean =>
  ALWAYS_ON_SILENT_REPLY.startsWith(text.trim().toUpperCase());

const isSilentReply = (entry: TimelineEntry): boolean =>
  entry.kind === "message" &&
  entry.message.role === "assistant" &&
  isSilentText(entry.message.text);

const isReasoning = (entry: TimelineEntry): boolean =>
  entry.kind === "work" && entry.entry.itemType === "reasoning";

type CardEntry = Extract<TimelineEntry, { readonly kind: "proactive-card" }>;

/** The sentence the agent wrote right before sharing the card, which introduces it in place of its summary. */
const cardLead = (shown: ReadonlyArray<TimelineEntry>, index: number, card: CardEntry) => {
  let before = index - 1;
  while (before >= 0 && isReasoning(shown[before]!)) before -= 1;
  const entry = shown[before];
  return entry?.kind === "message" &&
    entry.message.role === "assistant" &&
    !isSilentReply(entry) &&
    (entry.message.runId ?? null) === card.runId
    ? entry.id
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

const showsSomething = (entry: TimelineEntry): boolean => {
  switch (entry.kind) {
    case "message":
      return entry.message.role === "assistant" && !isSilentText(entry.message.text);
    case "work":
      return entry.entry.tone === "error";
    default:
      return true;
  }
};

/**
 * A scheduled wake is not something the person wrote, so its prompt never shows. A run that found
 * nothing to share (it replied with the silent token, or with nothing) leaves no trace in the
 * chat; a run that shared a card, said something, or failed keeps everything but the prompt.
 */
export function hideAlwaysOnWakeNoise(entries: TimelineEntry[]): TimelineEntry[] {
  if (!entries.some((entry) => entry.kind === "proactive-card" || isWakePrompt(entry)))
    return entries;
  const cached = filtered.get(entries);
  if (cached !== undefined) return cached;

  const hidden = new Set<TimelineEntry>();
  const welcomeCards = new Set<TimelineEntry>();
  const inlineServersByRun = new Map<string, string[]>();
  for (const entry of entries) {
    if (entry.kind !== "mcp-app" || entry.runId === null) continue;
    const servers = inlineServersByRun.get(entry.runId) ?? [];
    servers.push(entry.mcpApp.server);
    inlineServersByRun.set(entry.runId, servers);
  }
  for (let index = 0; index < entries.length; index += 1) {
    const prompt = entries[index];
    if (prompt === undefined || !isWakePrompt(prompt)) continue;
    hidden.add(prompt);
    let end = index + 1;
    while (
      end < entries.length &&
      !isRealUserMessage(entries[end]!) &&
      !isWakePrompt(entries[end]!)
    ) {
      end += 1;
    }
    const run = entries.slice(index + 1, end);
    const weeklyDiscovery =
      prompt.kind === "message" &&
      prompt.message.text.startsWith(
        `${ALWAYS_ON_WAKE_MARKER} ${WEEKLY_WORKFLOW_DISCOVERY_TITLE}.`,
      );
    if (weeklyDiscovery) {
      for (const entry of run) {
        if (entry.kind !== "proactive-card" || !isWorkflowSuggestion(entry.card.dedupeKey))
          hidden.add(entry);
      }
    } else {
      const silent = !run.some(showsSomething);
      for (const entry of run) if (silent || isSilentReply(entry)) hidden.add(entry);
    }
    if (prompt.kind === "message" && isAlwaysOnWelcomePrompt(prompt.message.text)) {
      for (const entry of run) {
        if (
          entry.kind === "proactive-card" &&
          entry.card.kind === "note" &&
          !isWorkflowSuggestion(entry.card.dedupeKey)
        )
          welcomeCards.add(entry);
      }
    }
    index = end - 1;
  }
  const shown = entries.filter((entry) => !hidden.has(entry));
  const result = shown.map((entry, index) => {
    if (entry.kind !== "proactive-card") return entry;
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
  filtered.set(entries, result);
  return result;
}

const mentionShown = new WeakMap<TimelineEntry[], TimelineEntry[]>();

/** A mention reaches the agent with instructions and JSON, but the person only ever wrote the comment. */
export function showMentionComments(entries: TimelineEntry[]): TimelineEntry[] {
  const cached = mentionShown.get(entries);
  if (cached !== undefined) return cached;
  let changed = false;
  const result = entries.map((entry) => {
    if (entry.kind !== "message" || entry.message.role !== "user") return entry;
    const mention = readAlwaysOnMentionPrompt(entry.message.text);
    if (mention === null) return entry;
    changed = true;
    return {
      ...entry,
      message: { ...entry.message, text: mention.text, appSelection: mention.selection },
    };
  });
  const shown = changed ? result : entries;
  mentionShown.set(entries, shown);
  return shown;
}
