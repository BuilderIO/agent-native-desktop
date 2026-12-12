import { WORKFLOW_DISCOVERY_REQUEST } from "@t3tools/shared/workflowDiscovery";
import { msg } from "gt-react-native";

import { LOCAL_BROWSER_APP_ID, type CatalogApp } from "../workspace-apps/mobileApps";

export const NEW_CHAT_STARTERS = [
  {
    id: "workflow-discovery",
    icon: "checklist",
    title: msg("Find workflows to automate"),
    subtitle: msg("Find repeated work from the last 30 days"),
    prompt: WORKFLOW_DISCOVERY_REQUEST,
    sendImmediately: true,
  },
  {
    id: "triage-mail",
    icon: "mail",
    title: msg("Triage priority emails"),
    subtitle: msg("Unread messages and draft replies"),
    prompt: "Summarize my unread emails and flag anything urgent.",
    sendImmediately: true,
  },
  {
    id: "prep-schedule",
    icon: "calendar",
    title: msg("Prep today's schedule"),
    subtitle: msg("Upcoming meetings and action items"),
    prompt: "What's on my calendar today and what should I prepare?",
    sendImmediately: true,
  },
  {
    id: "capture-task",
    icon: "checklist",
    title: msg("Capture a task"),
    subtitle: msg("Start a quick draft in the composer"),
    prompt: "Draft a task: ",
    sendImmediately: false,
  },
  {
    id: "morning-rollup",
    icon: "brain",
    title: msg("Morning rollup"),
    subtitle: msg("Priority mail, Slack mentions, and meetings"),
    prompt:
      "Give me a crisp morning rollup of high-priority emails, Slack mentions, and today's key meetings.",
    sendImmediately: true,
  },
  {
    id: "slack-catchup",
    icon: "hash",
    title: msg("Catch up on Slack"),
    subtitle: msg("Decisions and threads waiting on you"),
    prompt: "Summarize unread Slack threads and anything waiting on my reply.",
    sendImmediately: true,
  },
  {
    id: "clear-noise",
    icon: "mail",
    title: msg("Clear inbox noise"),
    subtitle: msg("Review low-priority mail ready to archive"),
    prompt: "Find low-priority and promotional emails in my inbox that are safe to archive.",
    sendImmediately: true,
  },
  {
    id: "free-time",
    icon: "calendar-time",
    title: msg("Find focus time"),
    subtitle: msg("Open blocks on your calendar this week"),
    prompt: "Find my best open focus blocks on the calendar over the next two days.",
    sendImmediately: true,
  },
  {
    id: "quick-note",
    icon: "notes",
    title: msg("Jot down a note"),
    subtitle: msg("Save an idea or meeting takeaway"),
    prompt: "Create a quick note: ",
    sendImmediately: false,
  },
  {
    id: "follow-ups",
    icon: "messages",
    title: msg("Check open follow-ups"),
    subtitle: msg("Threads where someone hasn't replied yet"),
    prompt: "Which sent emails or threads still need a follow-up from me?",
    sendImmediately: true,
  },
] as const;

export const VISIBLE_STARTER_COUNT = 3;

export function selectRotatingStarters(offset: number, discoveryAvailable = true) {
  const starters = discoveryAvailable
    ? NEW_CHAT_STARTERS
    : NEW_CHAT_STARTERS.filter(({ id }) => id !== "workflow-discovery");
  const start = ((offset % starters.length) + starters.length) % starters.length;
  return Array.from(
    { length: VISIBLE_STARTER_COUNT },
    (_, index) => starters[(start + index) % starters.length]!,
  );
}

export function orderAppsWithPinnedFirst(
  pinned: readonly CatalogApp[],
  ready: readonly CatalogApp[],
  browserEnabled: boolean,
): CatalogApp[] {
  const seen = new Set<string>();
  const ordered: CatalogApp[] = [];
  for (const app of [...pinned, ...ready]) {
    if (!browserEnabled && app.app === LOCAL_BROWSER_APP_ID) continue;
    if (seen.has(app.app)) continue;
    seen.add(app.app);
    ordered.push(app);
  }
  return ordered;
}
