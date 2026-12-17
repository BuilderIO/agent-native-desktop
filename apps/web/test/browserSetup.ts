import { afterAll, beforeEach } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";

import { initializeI18n } from "../src/i18n/initializeI18n";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    /** Defined in vite.config.ts. Moves Playwright's mouse off the page. */
    resetPointer: () => Promise<void>;
    /** Defined in vite.config.ts. Presses the primary button where the mouse is, without releasing. */
    pointerDown: () => Promise<void>;
    /** Defined in vite.config.ts. Releases the primary button. */
    pointerUp: () => Promise<void>;
  }
}

// Playwright's mouse outlives each test and each file, so whatever the next test mounts
// under its last position starts hovered. Registered here rather than in render() so tests
// that mount without it are covered too. Before each test, not after: a timed-out test keeps
// running and can move the mouse after its own afterEach.
beforeEach(async () => {
  await commands.resetPointer();
});

// The app initializes GT at startup; components using its hooks need the same here.
initializeI18n(() => {});

// Vitest runs test files in parallel iframes of one origin, so they share localStorage: one file's
// saved launcher library leaked into another and flipped Get to Open or hid the Featured row. The
// app's own `agent-native:` keys get a per-file namespace over the real storage, so Storage.prototype
// spies still apply. Other keys stay shared on purpose: cross-window tests read them from a second frame.
const namespace = `vitest:${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}:`;
const shared = window.localStorage;
const scoped = (name: string) => (name.startsWith("agent-native:") ? namespace + name : name);
const visible = () =>
  Object.keys(shared).flatMap((name) =>
    name.startsWith(namespace)
      ? [name.slice(namespace.length)]
      : name.startsWith("vitest:") || name.startsWith("agent-native:")
        ? []
        : [name],
  );
const isolated = {
  get length() {
    return visible().length;
  },
  key: (index: number) => visible()[index] ?? null,
  getItem: (name: string) => shared.getItem(scoped(name)),
  setItem: (name: string, value: string) => shared.setItem(scoped(name), value),
  removeItem: (name: string) => shared.removeItem(scoped(name)),
  clear: () => {
    for (const name of visible()) shared.removeItem(scoped(name));
  },
};
Object.defineProperty(window, "localStorage", { configurable: true, value: isolated });
afterAll(() => {
  for (const name of Object.keys(shared)) if (name.startsWith(namespace)) shared.removeItem(name);
});
