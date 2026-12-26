import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PhoneApp } from "@t3tools/contracts/desktopHandoff";

import type { Preferences } from "../../persistence/mobile-preferences";
import { webApps } from "./launcherEditors";

export type MacLibrary = NonNullable<Preferences["macLibrary"]>;
type LegacyChoices = NonNullable<Preferences["macAppChoices"]>;
type WebAdditions = NonNullable<Preferences["launcherApps"]>;

/** The `picked` value for the website copy; every other value is a Mac's environment id. */
export const WEB_COPY = "web";

/** Only remove files after the paired catalog has loaded, or on explicit revocation. */
export function retainedMacs(
  catalog: { readonly isReady: boolean; readonly entries: ReadonlyMap<EnvironmentId, unknown> },
  failure: (id: EnvironmentId) => string | undefined,
) {
  if (!catalog.isReady) return null;
  return [...catalog.entries.keys()].filter((id) => failure(id) !== "session_revoked");
}

/** Recheck previously opened apps on each connection even when the version is unchanged. */
export function fileApps(connected: boolean, apps: readonly PhoneApp[] | undefined) {
  return connected ? apps?.filter((app) => app.needsMac === false) : undefined;
}

/** An absent list says nothing. Preserve unreadable entries even on a fresh desktop launch. */
export function retainedFileIds(
  apps: readonly PhoneApp[] | undefined,
  unreadable: readonly string[] = [],
) {
  if (!apps) return undefined;
  const ids = new Set(unreadable);
  for (const app of apps) {
    if (app.needsMac === false) ids.add(app.id);
    else if (app.needsMac === true) ids.delete(app.id);
  }
  return [...ids];
}

export interface MacCopy {
  readonly environmentId: EnvironmentId;
  readonly macName: string;
  readonly app: PhoneApp;
}

/** Which copy a tap opens. A sleeping Mac changes what works, never this. */
export type AppSource =
  | ({ readonly kind: "mac" } & MacCopy)
  | { readonly kind: "choose" }
  | { readonly kind: "web" }
  | { readonly kind: "needs-mac" };

export interface LibraryApp {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly copies: ReadonlyArray<MacCopy>;
  readonly web: (typeof webApps)[number] | undefined;
  /** Installed on a Mac and never customized there, so there is nothing to open yet. */
  readonly customizable?: { readonly environmentId: EnvironmentId; readonly macName: string };
  readonly source: AppSource;
  readonly onHome: boolean;
}

interface MacReport {
  readonly name: string;
  readonly phoneApps?: ReadonlyArray<PhoneApp> | undefined;
  readonly unreadablePhoneAppIds?: ReadonlyArray<string> | undefined;
  readonly customizableApps?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}

/**
 * Keeps each Mac's last complete list. A Mac that could not list its apps, or withheld them,
 * sends none and changes nothing. Returns `library` itself when nothing is new.
 */
export function recordMac(
  library: MacLibrary,
  environmentId: string,
  report: MacReport,
): MacLibrary {
  const previous = library.macs?.[environmentId];
  if (!report.phoneApps && !previous) return library;
  const customizable = report.phoneApps ? report.customizableApps : previous?.customizable;
  const apps = [...(report.phoneApps ?? previous?.apps ?? [])];
  if (report.phoneApps && report.unreadablePhoneAppIds?.length) {
    const unreadable = new Set(report.unreadablePhoneAppIds);
    for (const app of apps) unreadable.delete(app.id);
    previous?.apps.forEach((app, index) => {
      if (unreadable.has(app.id)) apps.splice(index, 0, app);
    });
  }
  const next = {
    name: report.name,
    apps,
    ...(customizable?.length ? { customizable } : {}),
  };
  if (JSON.stringify(previous) === JSON.stringify(next)) return library;
  return { ...library, macs: { ...library.macs, [environmentId]: next } };
}

export function libraryApps(input: {
  readonly library: MacLibrary;
  /** Every paired environment, connected or not. */
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly additions: WebAdditions;
  readonly legacy: LegacyChoices;
  /** Whether this device can open apps from a Mac at all. */
  readonly macApps: boolean;
}): ReadonlyArray<LibraryApp> {
  const copies = new Map<string, MacCopy[]>();
  const customizable = new Map<string, NonNullable<LibraryApp["customizable"]>>();
  const names = new Map<string, string>();
  for (const { environmentId, label: macName } of input.macApps ? input.environments : []) {
    const mac = input.library.macs?.[environmentId];
    if (!mac) continue;
    for (const app of mac.apps) {
      names.set(app.id, names.get(app.id) ?? app.name);
      const list = copies.get(app.id) ?? [];
      list.push({ environmentId, macName, app });
      copies.set(app.id, list);
    }
    for (const app of mac.customizable ?? []) {
      names.set(app.id, names.get(app.id) ?? app.name);
      if (!customizable.has(app.id)) customizable.set(app.id, { environmentId, macName });
    }
  }
  const ids = new Set([...copies.keys(), ...customizable.keys(), ...webApps.map((app) => app.id)]);
  return Array.from(ids, (id): LibraryApp => {
    const web = webApps.find((app) => app.id === id);
    const list = copies.get(id) ?? [];
    const choice = input.legacy[id];
    const picked =
      input.library.picked?.[id] ?? (choice && (choice.website ? WEB_COPY : choice.environmentId));
    const chosen =
      list.find((copy) => copy.environmentId === picked) ??
      (list.length === 1 ? list[0] : undefined);
    const source: AppSource =
      picked === WEB_COPY && web
        ? { kind: "web" }
        : chosen
          ? { kind: "mac", ...chosen }
          : list.length
            ? { kind: "choose" }
            : web && !(web.macFirst && input.macApps)
              ? { kind: "web" }
              : { kind: "needs-mac" };
    const saved = customizable.get(id);
    return {
      id,
      name: names.get(id) ?? web?.name ?? id,
      icon: web?.icon ?? "square.grid.2x2",
      copies: list,
      web,
      ...(!list.length && saved ? { customizable: saved } : {}),
      source,
      onHome:
        !input.library.hidden?.includes(id) &&
        (list.length > 0 || input.additions[id] !== undefined),
    };
  });
}

export const storeKey = (environmentId: string, appId: string) =>
  JSON.stringify([environmentId, appId]);

/**
 * The seed of the web store holding a Mac app's data. It was once the pairing session, so an
 * upgrade keeps the session this phone last opened the app with, and it never changes after.
 */
export function storeSeed(input: {
  readonly library: MacLibrary;
  readonly legacy: LegacyChoices;
  readonly environmentId: string;
  readonly appId: string;
  readonly session: string;
}): string {
  const choice = input.legacy[input.appId];
  return (
    input.library.stores?.[storeKey(input.environmentId, input.appId)] ||
    (choice?.environmentId === input.environmentId ? choice.sessionId : input.session)
  );
}

export function rememberStore(
  library: MacLibrary,
  environmentId: string,
  appId: string,
  seed: string,
): MacLibrary {
  const key = storeKey(environmentId, appId);
  if (!seed || library.stores?.[key]) return library;
  return { ...library, stores: { ...library.stores, [key]: seed } };
}
