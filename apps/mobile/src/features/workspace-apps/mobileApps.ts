import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  resolveWorkspaceApps,
} from "@agent-native/shell/appProfile";

/** Every workspace app opens in the phone's app panel. */
const PHONE_APP_IDS = [
  "mail",
  "calendar",
  "content",
  "tasks",
  "crm",
  "analytics",
  "meeting-notes",
  "voice",
  "clips",
  "slides",
  "team-chat",
] as const;

const catalog = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;

export interface PhoneApp {
  readonly app: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly icon?: string;
}

const toPhoneApp = (entry: (typeof catalog)[number]): PhoneApp => ({
  app: entry.appId,
  name: entry.displayName,
  baseUrl: entry.url,
  ...(entry.icon ? { icon: entry.icon } : {}),
});

export const phoneApps: ReadonlyArray<PhoneApp> = catalog
  .filter((entry) => (PHONE_APP_IDS as ReadonlyArray<string>).includes(entry.appId))
  .map(toPhoneApp);

/** Only an app the catalog knows may be shown, whatever address a request carries. */
export const findCatalogApp = (baseUrl: string): PhoneApp | undefined => {
  const entry = catalog.find((candidate) => candidate.url === baseUrl);
  return entry === undefined ? undefined : toPhoneApp(entry);
};

export interface CatalogApp extends PhoneApp {
  /** False for apps not yet verified on a phone: shown in the grid, not openable. */
  readonly ready: boolean;
}

export const allApps: ReadonlyArray<CatalogApp> = catalog.map((entry) => ({
  ...toPhoneApp(entry),
  ready: (PHONE_APP_IDS as ReadonlyArray<string>).includes(entry.appId),
}));

const PINNED_APP_IDS = ["mail", "calendar", "tasks", "meeting-notes"];

export const pinnedApps: ReadonlyArray<CatalogApp> = PINNED_APP_IDS.flatMap((id) => {
  const app = allApps.find((candidate) => candidate.app === id);
  return app ? [app] : [];
});
