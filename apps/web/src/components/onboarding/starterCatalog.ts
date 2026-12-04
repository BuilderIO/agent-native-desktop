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
    id: "docs-editorial-seo",
    featured: true,
    permissions: {
      data: msg("The open document and its headings"),
      actions: msg("Check the outline and draft social copy in chat"),
      triggers: msg("When you use the editorial tools"),
    },
    appCatalogId: "content-2",
    appName: msg("Docs"),
    appIcon: "file",
    kind: "ui",
    title: msg("Editorial SEO Suite"),
    tagline: msg("Check headings for skipped levels and draft social copy from the open document."),
  },
  {
    id: "mail-triage-lanes",
    permissions: {
      data: msg("Inbox threads and your lane choices"),
      actions: msg("Move threads between private lanes"),
      triggers: msg("When you open Board in Mail"),
    },
    appCatalogId: "mail-2",
    appName: msg("Mail"),
    appIcon: "mail",
    kind: "ui",
    title: msg("3-Lane Triage Board"),
    tagline: msg("Sort inbox threads into Action, Waiting, and Reading."),
  },
  {
    id: "content-undo-one-change",
    permissions: {
      data: msg("The open document and its version history"),
      actions: msg("Revert individual block changes"),
      triggers: msg("When you choose Undo this change"),
    },
    appCatalogId: "content-2",
    appName: msg("Docs"),
    appIcon: "file",
    kind: "ui",
    title: msg("Undo One Change"),
    tagline: msg("Undo one saved edit and keep later changes."),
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
