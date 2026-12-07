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
    } else if (!run.some(showsSomething)) {
      for (const entry of run) hidden.add(entry);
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
  const result = entries
    .filter((entry) => !hidden.has(entry))
    .map((entry) => {
      if (entry.kind !== "proactive-card") return entry;
      const welcomeCard = welcomeCards.has(entry);
      const appId = entry.card.app?.appId;
      const hasInlineApp =
        appId !== undefined &&
        entry.runId !== null &&
        inlineServersByRun
          .get(entry.runId)
          ?.some((server) => alwaysOnInlineAppMatches(appId, server)) === true;
      return welcomeCard || hasInlineApp ? { ...entry, welcomeCard, hasInlineApp } : entry;
    });
  filtered.set(entries, result);
  return result;
}
