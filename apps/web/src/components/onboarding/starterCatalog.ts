import { msg } from "gt-react";

type MsgText = string;

export type OnboardingAppTier = "beta" | "alpha";

export interface OnboardingAppOption {
  readonly catalogId: string;
  readonly appId: string;
  readonly name: MsgText;
  readonly subtitle: MsgText;
  readonly icon: string;
  readonly tier: OnboardingAppTier;
}

export type StarterModKind = "ai" | "ui";

export type StarterModPreviewKind =
  | "mail-priority-inbox"
  | "mail-split-pane"
  | "calendar-focus-blocks"
  | "calendar-meeting-briefs"
  | "meetings-to-tasks"
  | "mail-compose-dock"
  | "slack-priority-feed"
  | "brain-clips";

export const MOD_PUBLISHER = "Agent-Native";
export const MOD_COMPATIBILITY = msg("Agent-Native app generation 2");

export interface StarterModOption {
  readonly featured?: boolean;
  readonly isNew?: boolean;
  readonly permissions: {
    readonly data: MsgText;
    readonly actions: MsgText;
    readonly triggers: MsgText;
  };
  readonly id: string;
  readonly appCatalogId: string;
  readonly appName: MsgText;
  readonly appIcon: string;
  readonly kind: StarterModKind;
  readonly title: MsgText;
  readonly tagline: MsgText;
  readonly previewKind: StarterModPreviewKind;
  readonly defaultSelected?: boolean;
}

export const ONBOARDING_APPS: ReadonlyArray<OnboardingAppOption> = [
  {
    catalogId: "mail-2",
    appId: "mail",
    name: msg("Mail"),
    subtitle: msg("Superhuman alternative"),
    icon: "mail",
    tier: "beta",
  },
  {
    catalogId: "calendar-2",
    appId: "calendar",
    name: msg("Calendar"),
    subtitle: msg("Google Calendar alternative"),
    icon: "calendar",
    tier: "beta",
  },
  {
    catalogId: "content-2",
    appId: "content",
    name: msg("Docs"),
    subtitle: msg("Notion alternative"),
    icon: "file",
    tier: "beta",
  },
  {
    catalogId: "tasks-2",
    appId: "tasks",
    name: msg("Tasks"),
    subtitle: msg("Linear alternative"),
    icon: "checklist",
    tier: "beta",
  },
  {
    catalogId: "analytics-2",
    appId: "analytics",
    name: msg("Analytics"),
    subtitle: msg("Hex alternative"),
    icon: "chart-bar",
    tier: "beta",
  },
  {
    catalogId: "meeting-notes-2",
    appId: "meeting-notes",
    name: msg("Meetings"),
    subtitle: msg("Granola alternative"),
    icon: "notes",
    tier: "beta",
  },
  {
    catalogId: "slack-2",
    appId: "team-chat",
    name: msg("Team Chat"),
    subtitle: msg("Slack alternative"),
    icon: "hash",
    tier: "alpha",
  },
  {
    catalogId: "crm-2",
    appId: "crm",
    name: msg("CRM"),
    subtitle: msg("Attio alternative"),
    icon: "users",
    tier: "alpha",
  },
  {
    catalogId: "automations-2",
    appId: "automations",
    name: msg("Automations"),
    subtitle: msg("Zapier alternative"),
    icon: "bolt",
    tier: "alpha",
  },
  {
    catalogId: "forms-2",
    appId: "forms",
    name: msg("Forms"),
    subtitle: msg("Typeform alternative"),
    icon: "forms",
    tier: "alpha",
  },
  {
    catalogId: "scheduling-2",
    appId: "scheduling",
    name: msg("Scheduling"),
    subtitle: msg("Calendly alternative"),
    icon: "calendar-time",
    tier: "alpha",
  },
  {
    catalogId: "gtm-2",
    appId: "gtm",
    name: msg("GTM"),
    subtitle: msg("Clay alternative"),
    icon: "table",
    tier: "alpha",
  },
];

export const DEFAULT_SELECTED_APP_IDS: ReadonlyArray<string> = ONBOARDING_APPS.filter(
  (app) => app.tier === "beta",
).map((app) => app.catalogId);

export const STARTER_MODS: ReadonlyArray<StarterModOption> = [
  {
    id: "mail-priority-inbox",
    featured: true,
    permissions: {
      data: msg("Inbox messages and sender details"),
      actions: msg("Rank threads and group newsletters"),
      triggers: msg("When the inbox refreshes"),
    },
    appCatalogId: "mail-2",
    appName: msg("Mail"),
    appIcon: "mail",
    kind: "ai",
    title: msg("Priority Inbox"),
    tagline: msg("AI ranks urgent human threads first and bundles newsletters out of the way."),
    previewKind: "mail-priority-inbox",
    defaultSelected: true,
  },
  {
    id: "mail-split-pane",
    permissions: {
      data: msg("The open message and inbox list"),
      actions: msg("Change the inbox layout"),
      triggers: msg("When you open a message"),
    },
    appCatalogId: "mail-2",
    appName: msg("Mail"),
    appIcon: "mail",
    kind: "ui",
    title: msg("Split Reading Pane"),
    tagline: msg("Keep your inbox list open on the left while reading an email."),
    previewKind: "mail-split-pane",
  },
  {
    id: "calendar-focus-blocks",
    featured: true,
    permissions: {
      data: msg("Calendar availability and event times"),
      actions: msg("Create and move focus blocks"),
      triggers: msg("When meetings change"),
    },
    appCatalogId: "calendar-2",
    appName: msg("Calendar"),
    appIcon: "calendar",
    kind: "ai",
    title: msg("Auto Focus Blocks"),
    tagline: msg("Defends daily deep-work hours and auto-shifts blocks when meetings move."),
    previewKind: "calendar-focus-blocks",
    defaultSelected: true,
  },
  {
    id: "calendar-meeting-briefs",
    permissions: {
      data: msg("Upcoming events, recent emails, notes, and tasks"),
      actions: msg("Add a brief to an event"),
      triggers: msg("Before an upcoming meeting"),
    },
    appCatalogId: "calendar-2",
    appName: msg("Calendar"),
    appIcon: "calendar",
    kind: "ai",
    title: msg("Pre-Meeting Briefs"),
    tagline: msg("Attaches recent emails, past notes, and open tasks right onto upcoming events."),
    previewKind: "calendar-meeting-briefs",
  },
  {
    id: "meetings-to-tasks",
    featured: true,
    permissions: {
      data: msg("Meeting notes and identified action items"),
      actions: msg("Prepare task drafts for approval"),
      triggers: msg("When you finish a meeting note"),
    },
    appCatalogId: "meeting-notes-2",
    appName: msg("Meetings"),
    appIcon: "notes",
    kind: "ai",
    title: msg("Meetings → Tasks"),
    tagline: msg("Turns meeting action items into ready-to-approve tasks with owners and dates."),
    previewKind: "meetings-to-tasks",
  },
  {
    id: "mail-compose-dock",
    permissions: {
      data: msg("The draft currently being edited"),
      actions: msg("Change the compose layout"),
      triggers: msg("When you start a draft"),
    },
    appCatalogId: "mail-2",
    appName: msg("Mail"),
    appIcon: "mail",
    kind: "ui",
    title: msg("Docked Compose"),
    tagline: msg("Open new drafts in a compact bottom-right popout over your inbox."),
    previewKind: "mail-compose-dock",
  },
  {
    id: "slack-priority-feed",
    permissions: {
      data: msg("Recent messages and mentions"),
      actions: msg("Rank messages in the feed"),
      triggers: msg("When the feed refreshes"),
    },
    appCatalogId: "slack-2",
    appName: msg("Team Chat"),
    appIcon: "hash",
    kind: "ai",
    title: msg("Priority Feed"),
    tagline: msg("Surface urgent mentions, blockers, and decisions first."),
    previewKind: "slack-priority-feed",
    defaultSelected: true,
  },
  {
    id: "brain-clips",
    appCatalogId: "brain-2",
    appName: msg("Brain"),
    appIcon: "brain",
    kind: "ui",
    title: msg("Clips in Brain"),
    tagline: msg("Save selected text to Brain so you can find it again later."),
    previewKind: "brain-clips",
    isNew: true,
    permissions: {
      data: msg("Text and source links you choose to clip"),
      actions: msg("Create a saved clip in Brain"),
      triggers: msg("When you save a clip"),
    },
  },
  {
    id: "mail-vip-senders",
    appCatalogId: "mail-2",
    appName: msg("Mail"),
    appIcon: "mail",
    kind: "ai",
    title: msg("VIP Senders First"),
    tagline: msg("Bring messages from the people you choose to the top of your inbox."),
    previewKind: "mail-priority-inbox",
    isNew: true,
    permissions: {
      data: msg("Your VIP list and sender details"),
      actions: msg("Rank inbox messages from VIPs first"),
      triggers: msg("When the inbox refreshes"),
    },
  },
  {
    id: "calendar-focus-autopilot",
    appCatalogId: "calendar-2",
    appName: msg("Calendar"),
    appIcon: "calendar",
    kind: "ai",
    title: msg("Focus-Time Autopilot"),
    tagline: msg("Find longer stretches of free time and protect them with focus blocks."),
    previewKind: "calendar-focus-blocks",
    isNew: true,
    permissions: {
      data: msg("Calendar availability and focus preferences"),
      actions: msg("Create focus blocks in open calendar slots"),
      triggers: msg("When your availability changes"),
    },
  },
];

export const DEFAULT_SELECTED_MOD_IDS: ReadonlyArray<string> = STARTER_MODS.filter(
  (mod) => mod.defaultSelected,
).map((mod) => mod.id);

export function filterStarterModsForApps(
  selectedAppCatalogIds: ReadonlySet<string>,
): ReadonlyArray<StarterModOption> {
  if (selectedAppCatalogIds.size === 0) return STARTER_MODS;
  const matching = STARTER_MODS.filter((mod) => selectedAppCatalogIds.has(mod.appCatalogId));
  return matching.length > 0 ? matching : STARTER_MODS;
}

export function hasSelectedAlphaApp(selectedAppCatalogIds: ReadonlySet<string>): boolean {
  return ONBOARDING_APPS.some(
    (app) => app.tier === "alpha" && selectedAppCatalogIds.has(app.catalogId),
  );
}
