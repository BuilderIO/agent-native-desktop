import { editorApp, type EditorTarget } from "./editorCompanion";
import { useSyncExternalStore } from "react";
import { File, Paths } from "expo-file-system";

import { connectedWorkspacesStore } from "./connectedWorkspacesStore";
import { findCatalogAppById, isKnownAppId, useAllApps, type CatalogApp } from "./mobileApps";

export const DEFAULT_PINNED_APP_IDS = ["mail", "calendar", "content", "team-chat"] as const;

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

function normalizeIds(
  ids: ReadonlyArray<string>,
  isValidId: (id: string) => boolean,
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (isValidId(id) && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

export function createPinnedAppsStore(options: {
  readonly storage: PinnedAppsStorage;
  readonly defaults?: ReadonlyArray<string>;
  readonly isValidId?: (id: string) => boolean;
}) {
  const isValidId = options.isValidId ?? isKnownAppId;
  let pinnedIds: ReadonlyArray<string> = normalizeIds(
    options.defaults ?? DEFAULT_PINNED_APP_IDS,
    isValidId,
  );
  let mutatedBeforeHydrate = false;
  let hydrated = false;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  const commit = (next: ReadonlyArray<string>, persist = true) => {
    const normalized = normalizeIds(next, isValidId);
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
        const app = findCatalogAppById(id);
        return app ? [app] : [];
      }),
    isPinned: (appId: string): boolean => pinnedIds.includes(appId),
    setPinnedIds(ids: ReadonlyArray<string>) {
      mutatedBeforeHydrate = true;
      commit(ids);
    },
    togglePin(appId: string) {
      if (!isValidId(appId)) return;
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
    pruneUnknown() {
      const remaining = pinnedIds.filter((id) => isValidId(id));
      if (remaining.length === pinnedIds.length) return;
      commit(remaining.length > 0 ? remaining : (options.defaults ?? DEFAULT_PINNED_APP_IDS));
    },
    async hydrate() {
      if (hydrated) return;
      hydrated = true;
      const saved = await options.storage.load();
      if (saved === null || mutatedBeforeHydrate) return;
      const normalized = normalizeIds(saved, isValidId);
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
  const apps = useAllApps();
  return ids.flatMap((id) => {
    const app = apps.find((candidate) => candidate.app === id);
    return app ? [app] : [];
  });
}

/**
 * Tracks apps opened in the current session so side-swipe on phones cycles between open apps
 * without reloading.
 */
export function createOpenAppsStore(options?: { readonly isValidId?: (id: string) => boolean }) {
  const isValidId = options?.isValidId ?? isKnownAppId;
  const editors = new Map<string, CatalogApp>();
  let openIds: ReadonlyArray<string> = [];
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of listeners) listener();
  };

  return {
    getOpenIds: (): ReadonlyArray<string> => openIds,
    getEditor: (id: string) => editors.get(id),
    recordOpen(appId: string, target?: EditorTarget) {
      if (target) editors.set(appId, editorApp(target));
      if ((!target && !isValidId(appId)) || openIds.includes(appId)) return;
      openIds = [...openIds, appId];
      emit();
    },
    closeOpen(appId: string) {
      if (!openIds.includes(appId)) return;
      editors.delete(appId);
      openIds = openIds.filter((id) => id !== appId);
      emit();
    },
    pruneUnknown() {
      const remaining = openIds.filter((id) => editors.has(id) || isValidId(id));
      if (remaining.length === openIds.length) return;
      openIds = remaining;
      emit();
    },
    adjacentApp(currentAppId: string, delta: -1 | 1): CatalogApp | null {
      if (openIds.length <= 1) return null;
      const index = openIds.indexOf(currentAppId);
      if (index < 0) return null;
      const nextIndex = (index + delta + openIds.length) % openIds.length;
      const nextId = openIds[nextIndex];
      return nextId ? (editors.get(nextId) ?? findCatalogAppById(nextId) ?? null) : null;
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

connectedWorkspacesStore.subscribe(() => {
  pinnedAppsStore.pruneUnknown();
  openAppsStore.pruneUnknown();
});

export function useOpenAppIds(): ReadonlyArray<string> {
  return useSyncExternalStore(openAppsStore.subscribe, openAppsStore.getOpenIds);
}
