import { LABS_ORIGIN } from "./appProfile";

export const LAYOUT_PREFERENCES_KEY = "agent-native:layout-preferences";

const LEGACY_LAYOUT_KEYS = [
  "agent-native:workspace-preferences:v1",
  "chat_thread_sidebar_open",
  "chat_thread_sidebar_width",
  "agent-native.workspace-app",
  "agent-native:workspace-app-mode",
  "agent-native:app-chats:v1",
  "agent-native.chat-width:main",
  "t3code:ui-state:v1",
  "t3code:right-panel-state:v2",
  "t3code:terminal-state:v1",
  "t3code:sidebar:settled-expanded",
  "t3code:sidebar:snoozed-expanded",
  "t3code:sidebar:working-expanded",
  "t3code:pull-request-panel-width",
  "t3code.diffFileTreeOpen",
  "t3code:preview-panel-width",
];

type LayoutStorage = Pick<Storage, "getItem" | "setItem" | "removeItem"> &
  Partial<Pick<Storage, "length" | "key">>;

function isLayoutKey(key: string) {
  return (
    LEGACY_LAYOUT_KEYS.includes(key) ||
    key.startsWith("agent-native.chat-width:") ||
    key.startsWith("agent-native.app-page:") ||
    key.startsWith("agent-native.app-settings:") ||
    key.startsWith("t3code:preview-panel-width:")
  );
}

const cachedLayouts = new WeakMap<
  LayoutStorage,
  { raw: string; entries: Record<string, string> }
>();

export function createLayoutStorage(storage: LayoutStorage) {
  const read = (): Record<string, string> => {
    const raw = storage.getItem(LAYOUT_PREFERENCES_KEY);
    if (raw !== null) {
      const cached = cachedLayouts.get(storage);
      if (cached?.raw === raw) return cached.entries;
      try {
        const saved = JSON.parse(raw);
        if (saved?.version === 1 && saved.entries && typeof saved.entries === "object") {
          const entries = Object.fromEntries(
            Object.entries(saved.entries).filter(
              (entry): entry is [string, string] =>
                isLayoutKey(entry[0]) && typeof entry[1] === "string",
            ),
          );
          cachedLayouts.set(storage, { raw, entries });
          return entries;
        }
      } catch {
        /* Corrupt preferences fall back to the caller's defaults. */
      }
      return {};
    }
    const keys = new Set(LEGACY_LAYOUT_KEYS);
    for (let index = 0; index < (storage.length ?? 0); index++) {
      const key = storage.key?.(index);
      if (key && isLayoutKey(key)) keys.add(key);
    }
    const entries = Object.fromEntries(
      [...keys].flatMap((key) => {
        const value = storage.getItem(key);
        return value === null ? [] : [[key, value]];
      }),
    );
    try {
      write(entries);
    } catch {
      // Read-only storage can still restore legacy preferences.
    }
    return entries;
  };
  const write = (entries: Record<string, string>) => {
    const raw = JSON.stringify({ version: 1, entries });
    storage.setItem(LAYOUT_PREFERENCES_KEY, raw);
    cachedLayouts.set(storage, { raw, entries });
  };
  return {
    getItem: (key: string) => (isLayoutKey(key) ? (read()[key] ?? null) : storage.getItem(key)),
    setItem: (key: string, value: string) => {
      if (!isLayoutKey(key)) return storage.setItem(key, value);
      const entries = { ...read() };
      if (entries[key] === value) return;
      entries[key] = value;
      write(entries);
    },
    removeItem: (key: string) => {
      if (!isLayoutKey(key)) return storage.removeItem(key);
      const entries = { ...read() };
      delete entries[key];
      write(entries);
    },
  };
}

const memoryItems = new Map<string, string>();
const memoryStorage = {
  getItem: (key: string) => memoryItems.get(key) ?? null,
  setItem: (key: string, value: string) => {
    memoryItems.set(key, value);
  },
  removeItem: (key: string) => {
    memoryItems.delete(key);
  },
};
function currentStorage() {
  return createLayoutStorage(typeof window === "undefined" ? memoryStorage : window.localStorage);
}
export const layoutStorage = {
  getItem: (key: string) => currentStorage().getItem(key),
  setItem: (key: string, value: string) => currentStorage().setItem(key, value),
  removeItem: (key: string) => currentStorage().removeItem(key),
};

export function appPageKey(appKey: string) {
  return `agent-native.app-page:${appKey}`;
}

export function savedAppPage(saved: string | null, entryUrl: string): string | null {
  if (!saved) return null;
  try {
    const page = new URL(saved);
    const target = new URL(entryUrl);
    const base = target.pathname.replace(/\/$/, "");
    if (
      !["http:", "https:"].includes(page.protocol) ||
      (page.pathname !== base && !page.pathname.startsWith(`${base}/`)) ||
      /\/(?:oauth|auth|sign-in|signin|login|callback)(?:\/|$)/i.test(page.pathname) ||
      ["code", "user_code", "token", "access_token", "id_token"].some((key) =>
        page.searchParams.has(key),
      )
    )
      return null;
    // Only an explicit Desktop signup link should reopen the temporary Dispatch resume screen.
    if (
      target.origin === LABS_ORIGIN &&
      base === "/dispatch" &&
      page.pathname === "/dispatch/connect-agent" &&
      page.searchParams.get("step") === "resume"
    )
      return null;
    // Layout is shared across sign-ins. Let Mail choose its current mailbox
    // before applying any account-specific route, including old saved URLs.
    if (
      base === "/mail-2" &&
      (page.searchParams.has("account") || /^\/mail-2\/[^/]+(?:@|%40)/i.test(page.pathname))
    ) {
      return `${target.origin}/mail-2/home`;
    }
    return `${target.origin}${page.pathname}${page.search}${page.hash}`;
  } catch {
    return null;
  }
}
