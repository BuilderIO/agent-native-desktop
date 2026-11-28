import { File, Paths } from "expo-file-system";

import { allowsAppViewNavigation } from "./appViewNavigation";
import { isSessionPromoteUrl } from "./oauthCallback";

const LAST_URL_FILE_NAME = "workspace-last-app-urls.json";
const AUTH_PATH_PATTERN = /\/(sign-in|signin|login|oauth|auth\/callback)(\/|\?|$)/i;
const MAX_STORED_URLS = 40;

export interface LastAppUrlStorage {
  load(): Promise<Record<string, string> | null>;
  save(urls: Record<string, string>): Promise<void>;
}

export const diskLastAppUrlStorage: LastAppUrlStorage = {
  async load() {
    try {
      const file = new File(Paths.document, LAST_URL_FILE_NAME);
      if (!file.exists) return null;
      const parsed: unknown = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") out[k] = v;
      }
      return out;
    } catch {
      return null;
    }
  },
  async save(urls) {
    try {
      const file = new File(Paths.document, LAST_URL_FILE_NAME);
      if (!file.exists) file.create({ intermediates: true });
      file.write(JSON.stringify(urls));
    } catch {
      // Best-effort persistence; in-memory state remains authoritative for this session.
    }
  },
};

const normalizeBaseUrl = (url: string) => url.replace(/\/+$/, "");

function isPersistableAppUrl(baseUrl: string, currentUrl: string): boolean {
  if (!currentUrl || isSessionPromoteUrl(currentUrl) || AUTH_PATH_PATTERN.test(currentUrl)) {
    return false;
  }
  if (!allowsAppViewNavigation(currentUrl, baseUrl, true)) return false;
  try {
    const base = new URL(baseUrl);
    const current = new URL(currentUrl);
    if (current.origin !== base.origin) return false;
    const basePath = base.pathname.replace(/\/+$/, "");
    if (!basePath) return true;
    const currentPath = current.pathname.replace(/\/+$/, "");
    return currentPath === basePath || currentPath.startsWith(`${basePath}/`);
  } catch {
    return false;
  }
}

export function createLastAppUrlStore(options: { readonly storage: LastAppUrlStorage }) {
  const urls = new Map<string, string>();
  let hydrated = false;
  let dirtyBeforeHydrate = false;

  const persist = () => {
    const record: Record<string, string> = {};
    for (const [key, value] of urls) record[key] = value;
    void options.storage.save(record);
  };

  return {
    get(baseUrl: string): string | null {
      return urls.get(normalizeBaseUrl(baseUrl)) ?? null;
    },
    resolveInitialUrl(baseUrl: string, requestedUrl: string): string {
      if (normalizeBaseUrl(requestedUrl) !== normalizeBaseUrl(baseUrl)) return requestedUrl;
      const saved = urls.get(normalizeBaseUrl(baseUrl));
      return saved && isPersistableAppUrl(baseUrl, saved) ? saved : requestedUrl;
    },
    record(baseUrl: string, currentUrl: string) {
      if (!isPersistableAppUrl(baseUrl, currentUrl)) return;
      const key = normalizeBaseUrl(baseUrl);
      if (urls.get(key) === currentUrl) return;
      dirtyBeforeHydrate = true;
      urls.delete(key);
      urls.set(key, currentUrl);
      while (urls.size > MAX_STORED_URLS) {
        const oldest = urls.keys().next().value;
        if (oldest === undefined) break;
        urls.delete(oldest);
      }
      persist();
    },
    clear() {
      dirtyBeforeHydrate = true;
      if (urls.size === 0) return;
      urls.clear();
      persist();
    },
    async hydrate() {
      if (hydrated) return;
      hydrated = true;
      const saved = await options.storage.load();
      if (!saved || dirtyBeforeHydrate) return;
      for (const [key, value] of Object.entries(saved)) {
        if (isPersistableAppUrl(key, value)) urls.set(normalizeBaseUrl(key), value);
      }
    },
  };
}

export const lastAppUrlStore = createLastAppUrlStore({ storage: diskLastAppUrlStorage });
