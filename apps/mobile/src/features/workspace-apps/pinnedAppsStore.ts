import { useSyncExternalStore } from "react";
import { File, Paths } from "expo-file-system";

import { allApps, type CatalogApp } from "./mobileApps";

export const DEFAULT_PINNED_APP_IDS = ["mail", "calendar", "tasks", "meeting-notes"] as const;

export interface PinnedAppsStorage {
  load(): Promise<ReadonlyArray<string> | null>;
  save(ids: ReadonlyArray<string>): Promise<void>;
}

const PINNED_FILE_NAME = "workspace-pinned-apps.json";

export const diskPinnedAppsStorage: PinnedAppsStorage = {
  async load() {
    try {
      const file = new File(Paths.document, PINNED_FILE_NAME);
      if (!file.exists) return null;
      const parsed: unknown = JSON.parse(await file.text());
      if (!Array.isArray(parsed)) return null;
      return parsed.filter((item): item is string => typeof item === "string");
    } catch {
      return null;
    }
  },
  async save(ids) {
    try {
      const file = new File(Paths.document, PINNED_FILE_NAME);
      if (!file.exists) file.create({ intermediates: true });
      file.write(JSON.stringify(ids));
    } catch {
      // Best-effort persistence; in-memory state remains authoritative for this session.
    }
  },
};

const validAppIds = new Set(allApps.map((app) => app.app));

function normalizePinnedIds(ids: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (validAppIds.has(id) && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

export function createPinnedAppsStore(options: {
  readonly storage: PinnedAppsStorage;
  readonly defaults?: ReadonlyArray<string>;
}) {
  let pinnedIds: ReadonlyArray<string> = normalizePinnedIds(
    options.defaults ?? DEFAULT_PINNED_APP_IDS,
  );
  let mutatedBeforeHydrate = false;
  let hydrated = false;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const commit = (next: ReadonlyArray<string>, persist = true) => {
    const normalized = normalizePinnedIds(next);
    if (
      normalized.length === pinnedIds.length &&
      normalized.every((id, index) => id === pinnedIds[index])
    ) {
      return;
    }
    pinnedIds = normalized;
    emit();
    if (persist) void options.storage.save(pinnedIds);
  };

  return {
    getPinnedIds: (): ReadonlyArray<string> => pinnedIds,
    getPinnedApps: (): ReadonlyArray<CatalogApp> =>
      pinnedIds.flatMap((id) => {
        const app = allApps.find((candidate) => candidate.app === id);
        return app ? [app] : [];
      }),
    isPinned: (appId: string): boolean => pinnedIds.includes(appId),
    setPinnedIds(ids: ReadonlyArray<string>) {
      mutatedBeforeHydrate = true;
      commit(ids);
    },
    togglePin(appId: string) {
      if (!validAppIds.has(appId)) return;
      mutatedBeforeHydrate = true;
      if (pinnedIds.includes(appId)) {
        // Keep at least one pinned app so the pinned bar never becomes empty.
        if (pinnedIds.length <= 1) return;
        commit(pinnedIds.filter((id) => id !== appId));
      } else {
        commit([...pinnedIds, appId]);
      }
    },
    movePin(appId: string, toIndex: number) {
      const fromIndex = pinnedIds.indexOf(appId);
      if (fromIndex < 0) return;
      const clamped = Math.max(0, Math.min(toIndex, pinnedIds.length - 1));
      if (fromIndex === clamped) return;
      mutatedBeforeHydrate = true;
      const next = [...pinnedIds];
      next.splice(fromIndex, 1);
      next.splice(clamped, 0, appId);
      commit(next);
    },
    async hydrate() {
      if (hydrated) return;
      hydrated = true;
      const saved = await options.storage.load();
      if (saved === null || mutatedBeforeHydrate) return;
      const normalized = normalizePinnedIds(saved);
      if (normalized.length > 0) commit(normalized, false);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const pinnedAppsStore = createPinnedAppsStore({ storage: diskPinnedAppsStorage });

export function usePinnedAppIds(): ReadonlyArray<string> {
  return useSyncExternalStore(pinnedAppsStore.subscribe, pinnedAppsStore.getPinnedIds);
}

export function usePinnedApps(): ReadonlyArray<CatalogApp> {
  const ids = usePinnedAppIds();
  return ids.flatMap((id) => {
    const app = allApps.find((candidate) => candidate.app === id);
    return app ? [app] : [];
  });
}

/**
 * Tracks apps opened in the current session so side-swipe on phones cycles between open apps
 * without reloading.
 */
export function createOpenAppsStore() {
  let openIds: ReadonlyArray<string> = [];
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  return {
    getOpenIds: (): ReadonlyArray<string> => openIds,
    recordOpen(appId: string) {
      if (!validAppIds.has(appId) || openIds.includes(appId)) return;
      openIds = [...openIds, appId];
      emit();
    },
    closeOpen(appId: string) {
      if (!openIds.includes(appId)) return;
      openIds = openIds.filter((id) => id !== appId);
      emit();
    },
    adjacentApp(currentAppId: string, delta: -1 | 1): CatalogApp | null {
      if (openIds.length <= 1) return null;
      const index = openIds.indexOf(currentAppId);
      if (index < 0) return null;
      const nextIndex = (index + delta + openIds.length) % openIds.length;
      const nextId = openIds[nextIndex];
      return allApps.find((app) => app.app === nextId) ?? null;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const openAppsStore = createOpenAppsStore();

export function useOpenAppIds(): ReadonlyArray<string> {
  return useSyncExternalStore(openAppsStore.subscribe, openAppsStore.getOpenIds);
}
