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

export interface StarterModOption {
  readonly id: string;
  readonly appCatalogId: string;
  readonly appName: MsgText;
  readonly appIcon: string;
  readonly title: MsgText;
  readonly tagline: MsgText;
  readonly previewKind:
    | "mail-priority-inbox"
    | "slack-priority-feed"
    | "mail-compose-dock"
    | "docs-inline-agent";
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
    catalogId: "slack-2",
    appId: "team-chat",
    name: msg("Team Chat"),
    subtitle: msg("Slack alternative"),
    icon: "hash",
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
    catalogId: "crm-2",
    appId: "crm",
    name: msg("CRM"),
    subtitle: msg("Attio alternative"),
    icon: "users",
    tier: "alpha",
  },
  {
    catalogId: "analytics-2",
    appId: "analytics",
    name: msg("Analytics"),
    subtitle: msg("Hex alternative"),
    icon: "chart-bar",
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
    appCatalogId: "mail-2",
    appName: msg("Mail"),
    appIcon: "mail",
    title: msg("Priority Inbox"),
    tagline: msg("Sort threads by AI importance with your own priority rules."),
    previewKind: "mail-priority-inbox",
    defaultSelected: true,
  },
  {
    id: "slack-priority-feed",
    appCatalogId: "slack-2",
    appName: msg("Team Chat"),
    appIcon: "hash",
    title: msg("Priority Feed"),
    tagline: msg("Surface urgent mentions, blockers, and decisions first."),
    previewKind: "slack-priority-feed",
    defaultSelected: true,
  },
  {
    id: "mail-compose-dock",
    appCatalogId: "mail-2",
    appName: msg("Mail"),
    appIcon: "mail",
    title: msg("Docked Compose"),
    tagline: msg("Open new drafts in a compact popout over your inbox."),
    previewKind: "mail-compose-dock",
  },
  {
    id: "docs-inline-agent",
    appCatalogId: "content-2",
    appName: msg("Docs"),
    appIcon: "file",
    title: msg("Inline Comment Agent"),
    tagline: msg("Comment in a doc to get inline research and edit replies."),
    previewKind: "docs-inline-agent",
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
