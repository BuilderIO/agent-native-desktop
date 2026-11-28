import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo-file-system", () => ({
  File: vi.fn(),
  Paths: { document: "" },
}));

import { createLastAppUrlStore, type LastAppUrlStorage } from "./lastAppUrlStore";

function memoryStorage(initial: Record<string, string> | null = null): {
  storage: LastAppUrlStorage;
  saved: Record<string, string> | null;
} {
  const box: { storage: LastAppUrlStorage; saved: Record<string, string> | null } = {
    saved: initial,
    storage: {
      async load() {
        return box.saved;
      },
      async save(urls) {
        box.saved = { ...urls };
      },
    },
  };
  return box;
}

describe("lastAppUrlStore", () => {
  const DOCS_BASE = "https://labs.agent-native.com/content-2";
  const DOC_PAGE = "https://labs.agent-native.com/content-2/p/roadmap-123";

  it("remembers and restores the last opened document URL when reopening the app at its root", async () => {
    const mem = memoryStorage();
    const store = createLastAppUrlStore({ storage: mem.storage });
    expect(store.resolveInitialUrl(DOCS_BASE, DOCS_BASE)).toBe(DOCS_BASE);

    store.record(DOCS_BASE, DOC_PAGE);
    expect(store.get(DOCS_BASE)).toBe(DOC_PAGE);
    expect(store.resolveInitialUrl(DOCS_BASE, DOCS_BASE)).toBe(DOC_PAGE);

    const reopened = createLastAppUrlStore({ storage: mem.storage });
    await reopened.hydrate();
    expect(reopened.resolveInitialUrl(DOCS_BASE, DOCS_BASE)).toBe(DOC_PAGE);
  });

  it("preserves explicit deep links instead of overriding them with the saved URL", () => {
    const mem = memoryStorage();
    const store = createLastAppUrlStore({ storage: mem.storage });
    store.record(DOCS_BASE, DOC_PAGE);
    const explicit = "https://labs.agent-native.com/content-2/p/other-456";
    expect(store.resolveInitialUrl(DOCS_BASE, explicit)).toBe(explicit);
  });

  it("ignores sign-in, session-promote, and cross-app URLs and clears on sign-out", () => {
    const mem = memoryStorage();
    const store = createLastAppUrlStore({ storage: mem.storage });
    store.record(DOCS_BASE, "https://labs.agent-native.com/content-2/sign-in");
    store.record(DOCS_BASE, "https://labs.agent-native.com/mail-2/inbox");
    expect(store.get(DOCS_BASE)).toBeNull();

    store.record(DOCS_BASE, DOC_PAGE);
    store.clear();
    expect(store.get(DOCS_BASE)).toBeNull();
  });
});
