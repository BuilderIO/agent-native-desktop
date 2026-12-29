import type { AppCardSpec } from "@t3tools/contracts/appCard";

export function appCardPayloadText(card: AppCardSpec, key: "draft" | "context" | "avatarUrl") {
  if (typeof card.draftPayload !== "object" || card.draftPayload === null) return "";
  const value = (card.draftPayload as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

export function slackCardAvatarUrl(card: AppCardSpec): string | null {
  if (card.cardKind !== "slack_reply") return null;
  try {
    const url = new URL(appCardPayloadText(card, "avatarUrl"));
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** Synthetic cards used by the first-run feed and replaceable by a live feed adapter. */
// oxlint-disable t3code/no-untranslated-copy -- synthetic message contents are authored as user content, not app chrome.
export const DEMO_APP_CARDS: ReadonlyArray<AppCardSpec> = [
  {
    id: "mail-reply-1",
    app: "Mail",
    cardKind: "mail_reply",
    title: "Reply to Maya about the launch notes",
    subtitle: "Maya Chen · Re: Thursday launch review",
    status: "pending",
    snoozedUntil: null,
    draftPayload: {
      context: "Maya asked whether the revised launch notes are ready for Thursday’s review.",
      draft:
        "Hi Maya,\n\nThe revised launch notes are ready. I added the onboarding changes and the updated rollout timeline. Thursday works for a review.\n\nThanks,\nSam",
      recipient: "Maya Chen <maya@example.com>",
    },
    primaryAction: { label: "Send", kind: "send" },
    expandPath: "/mail/thread/launch-notes",
  },
  {
    id: "slack-reply-1",
    app: "Slack",
    cardKind: "slack_reply",
    title: "Answer the #design question",
    subtitle: "Jordan Lee · #design · 18 minutes ago",
    status: "pending",
    snoozedUntil: null,
    draftPayload: {
      context: "Jordan asked which empty state should ship with the next build.",
      draft:
        "Let’s ship the compact version. It keeps the next step visible without pushing the list down.",
      channel: "#design",
    },
    primaryAction: { label: "Post reply", kind: "post_reply" },
    expandPath: "/slack/channel/design",
  },
  {
    id: "meeting-prep-1",
    app: "Calendar",
    cardKind: "meeting_prep",
    title: "Prepare for the 1:1 with Alex",
    subtitle: "Today at 3:30 PM · 30 minutes",
    status: "pending",
    snoozedUntil: null,
    draftPayload: {
      context:
        "Weekly 1:1 with Alex Rivera. Last week you discussed hiring and the mobile release.",
      draft:
        "\u2022 Mobile release: confirm the review build\n\u2022 Hiring: agree on the next interview panel\n\u2022 Ask what support would make this week easier",
      attendee: "Alex Rivera",
    },
    primaryAction: { label: "Mark ready", kind: "apply" },
    expandPath: "/calendar/event/alex-1-1",
  },
  {
    id: "task-diff-1",
    app: "Tasks",
    cardKind: "task_diff",
    title: "Update the release checklist",
    subtitle: "3 changes suggested · Project Atlas",
    status: "pending",
    snoozedUntil: null,
    draftPayload: {
      context: "The checklist is missing the accessibility pass and staged rollout sign-off.",
      draft:
        "+ Add accessibility review before release candidate\n+ Add staged rollout sign-off\n~ Move release notes review before final approval",
    },
    primaryAction: { label: "Apply", kind: "apply" },
    expandPath: "/tasks/project-atlas/release-checklist",
  },
  {
    id: "automation-1",
    app: "Automations",
    cardKind: "automation_suggestion",
    title: "Collect weekly customer themes",
    subtitle: "A 10 minute workflow · Suggested from your Friday review",
    status: "pending",
    snoozedUntil: null,
    draftPayload: {
      context: "A weekly summary can group feedback from support and product channels.",
      draft:
        "Every Friday, gather new support themes, group duplicates, and draft a short review for the product channel.",
    },
    primaryAction: { label: "Create automation", kind: "apply" },
    expandPath: "/automations/new/customer-themes",
  },
];
// oxlint-enable t3code/no-untranslated-copy

export type AppCardFeedAction =
  | { readonly type: "done"; readonly id: string }
  | { readonly type: "applied"; readonly id: string }
  | { readonly type: "snooze"; readonly id: string; readonly until: string }
  | { readonly type: "draft"; readonly id: string; readonly value: string };

/** Pure update boundary for the local store and the future Hermes feed adapter. */
export function updateAppCardFeed(
  cards: ReadonlyArray<AppCardSpec>,
  action: AppCardFeedAction,
): ReadonlyArray<AppCardSpec> {
  return cards.map((card) => {
    if (card.id !== action.id) return card;
    switch (action.type) {
      case "done":
        return { ...card, status: "done", snoozedUntil: null };
      case "applied":
        return { ...card, status: "applied", snoozedUntil: null };
      case "snooze":
        return { ...card, status: "snoozed", snoozedUntil: action.until };
      case "draft":
        return {
          ...card,
          draftPayload:
            typeof card.draftPayload === "object" && card.draftPayload !== null
              ? { ...card.draftPayload, draft: action.value }
              : { draft: action.value },
        };
    }
  });
}

export function createAppCardFeedStore(initial: ReadonlyArray<AppCardSpec>) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispatch(action: AppCardFeedAction) {
      const next = updateAppCardFeed(snapshot, action);
      if (next.every((card, index) => card === snapshot[index])) return;
      snapshot = next;
      for (const listener of listeners) listener();
    },
    replace(cards: ReadonlyArray<AppCardSpec>) {
      if (cards === snapshot) return;
      snapshot = cards;
      for (const listener of listeners) listener();
    },
  };
}

export const demoAppCardFeedStore = createAppCardFeedStore(DEMO_APP_CARDS);
