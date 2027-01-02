import { afterAll, beforeEach } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    /** Defined in vite.config.ts. Moves Playwright's mouse off the page. */
    resetPointer: () => Promise<void>;
    /** Defined in vite.config.ts. Presses the primary button where the mouse is, without releasing. */
    pointerDown: () => Promise<void>;
    /** Defined in vite.config.ts. Releases the primary button. */
    pointerUp: () => Promise<void>;
    /** Defined in vite.config.ts. Fulfills a cross-site iframe URL with HTML in Playwright. */
    routeCrossSiteHtml: (url: string, html: string) => Promise<void>;
    /** Defined in vite.config.ts. Holds a cross-site iframe response until releaseCrossSiteHtml runs. */
    holdCrossSiteHtml: (url: string, html: string) => Promise<void>;
    /** Defined in vite.config.ts. Releases a held cross-site iframe response. */
    releaseCrossSiteHtml: (url: string) => Promise<void>;
    /** Defined in vite.config.ts. Removes a cross-site iframe route registered by routeCrossSiteHtml. */
    unrouteCrossSiteHtml: (url: string) => Promise<void>;
    /** Defined in vite.config.ts. Turns the wheel where the mouse is. */
    pointerWheel: (deltaY: number) => Promise<void>;
  }
}

// Files in one browser session share an origin, so storage a previous file persisted (a collapsed
// sidebar folder, say, or a cached server config) would seed this file's stores when they load.
// Setup runs before those imports.
localStorage.clear();
sessionStorage.clear();
await Promise.all(
  (await indexedDB.databases()).map(
    ({ name }) =>
      new Promise<void>((resolve, reject) => {
        if (name === undefined) return resolve();
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      }),
  ),
);

// Playwright's mouse outlives each test and each file, so whatever the next test mounts
// under its last position starts hovered. Registered here rather than in render() so tests
// that mount without it are covered too. Before each test, not after: a timed-out test keeps
// running and can move the mouse after its own afterEach.
beforeEach(async () => {
  await commands.resetPointer();
});

// The app initializes GT at startup; components using its hooks need the same here.
await import("../src/i18n/initializeI18n");

// Vitest runs test files in parallel iframes of one origin, so they share localStorage: one file's
// saved launcher library leaked into another and flipped Get to Open or hid the Featured row. The
// composer draft also remembers the last provider picked in ChatView. Scope both to the file over
// real storage so Storage.prototype spies still apply. Cross-window tests share the remaining keys.
const namespace = `vitest:${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}:`;
const shared = window.localStorage;
const isScoped = (name: string) =>
  name.startsWith("agent-native:") || name === "t3code:composer-drafts:v1";
const scoped = (name: string) => (isScoped(name) ? namespace + name : name);
let disposed = false;
const visible = () =>
  Object.keys(shared).flatMap((name) =>
    name.startsWith(namespace)
      ? [name.slice(namespace.length)]
      : name.startsWith("vitest:") || isScoped(name)
        ? []
        : [name],
  );
const isolated = {
  get length() {
    return visible().length;
  },
  key: (index: number) => visible()[index] ?? null,
  getItem: (name: string) => shared.getItem(scoped(name)),
  setItem: (name: string, value: string) => {
    // The composer flushes deferred writes on pagehide, even after the file's cleanup.
    if (!disposed || !isScoped(name)) shared.setItem(scoped(name), value);
  },
  removeItem: (name: string) => shared.removeItem(scoped(name)),
  clear: () => {
    for (const name of visible()) shared.removeItem(scoped(name));
  },
};
Object.defineProperty(window, "localStorage", { configurable: true, value: isolated });
afterAll(() => {
  disposed = true;
  for (const name of Object.keys(shared)) if (name.startsWith(namespace)) shared.removeItem(name);
});
