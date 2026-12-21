import type { EditorTarget } from "./editorCompanion";
/** Apps in the order a person is most likely to open them. The four launch apps lead. */
export const WARM_ORDER = [
  "mail-2",
  "mail",
  "calendar-2",
  "calendar",
  "content-2",
  "content",
  "team-chat",
  "slack-2",
  "tasks-2",
  "tasks",
  "meeting-notes-2",
  "meeting-notes",
  "crm",
  "analytics-2",
  "analytics",
  "voice",
  "clips",
  "slides",
  "decks-2",
] as const;

export const PRIME_REFRESH_MS = 24 * 60 * 60 * 1000;

const GIB = 1024 ** 3;

/** How many live pages may stay mounted at once. Each is a full web content process. */
export function liveCapForMemory(totalBytes: number | null | undefined): number {
  if (!totalBytes || totalBytes <= 0) return 2;
  if (totalBytes >= 8 * GIB) return 8;
  if (totalBytes >= 6 * GIB) return 6;
  if (totalBytes >= 4 * GIB) return 3;
  return 1;
}

export type WarmDepth = "none" | "top" | "all";

/**
 * How much to warm now. Everything is loaded once on a cheap connection and refreshed daily;
 * on a metered one only the apps most likely to open are kept hot.
 */
export function warmDepth(input: {
  readonly connected: boolean;
  readonly cheap: boolean;
  readonly primedAt: number | null;
  readonly now: number;
}): WarmDepth {
  if (!input.connected) return "none";
  const stale = input.primedAt === null || input.now - input.primedAt > PRIME_REFRESH_MS;
  return input.cheap && stale ? "all" : "top";
}

/** One live page kept mounted by the app view host. */
export interface HostedApp {
  readonly editor?: EditorTarget;
  readonly baseUrl: string;
  /** The address the page was last asked to load. */
  readonly url: string;
  /** Bumps whenever the page is asked to load again; the host remounts its web view on it. */
  readonly loadId: number;
  readonly loadedId: number;
  readonly failedId: number;
  /** Recency, for least-recently-used eviction. */
  readonly usedAt: number;
}

export interface PoolState {
  readonly phase: "idle" | "running" | "released";
  /** Pages kept mounted, at most the live cap. The shown one is never evicted. */
  readonly apps: ReadonlyArray<HostedApp>;
  /** The app on screen right now, if any. */
  readonly active: string | null;
  /** The single cache-only page that cycles through the apps that do not fit, once the kept pages settle. */
  readonly walking: string | null;
  readonly queue: ReadonlyArray<string>;
}

const idle: PoolState = { phase: "idle", apps: [], active: null, walking: null, queue: [] };

export const isLoaded = (app: HostedApp) => app.loadedId >= app.loadId;
const isSettled = (app: HostedApp) => isLoaded(app) || app.failedId >= app.loadId;

export interface OpenRequest {
  readonly editor?: EditorTarget;
  readonly url: string;
  /** Load the page again even though it is already hosted. */
  readonly reload: boolean;
  /** Names the ask, so the same one applied twice (a panel remounting) loads only once. */
  readonly requestId: number;
}

const isNativeSurfaceUrl = (url: string) => url.startsWith("agent-native://");

const STARTUP_WARM_CAP = 4;

export function workspaceAppWarmOrder(
  apps: ReadonlyArray<{ app: string; baseUrl: string; preview?: boolean }>,
  pinnedIds: ReadonlyArray<string>,
  liveCap: number,
) {
  const byId = new Map(apps.map((app) => [app.app, app]));
  const urlsFor = (ids: ReadonlyArray<string>, includePreview = true) =>
    ids.flatMap((id) => {
      const entry = byId.get(id);
      if (!entry || isNativeSurfaceUrl(entry.baseUrl)) return [];
      if (!includePreview && entry.preview === true) return [];
      return [entry.baseUrl];
    });
  const cap = Math.min(liveCap, STARTUP_WARM_CAP);
  const visiblePins = urlsFor(pinnedIds, false);
  const visibleFallback = urlsFor(WARM_ORDER, false);
  const pins = [...new Set([...visiblePins, ...visibleFallback])].slice(0, cap);
  const effectivePins =
    pins.length > 0 ? pins : [...new Set(urlsFor(pinnedIds, true))].slice(0, cap);
  return {
    pins: effectivePins,
    urls: [
      ...new Set([
        ...effectivePins,
        ...urlsFor(WARM_ORDER, true),
        ...urlsFor(
          apps.map((app) => app.app),
          true,
        ),
      ]),
    ],
  };
}

/**
 * Plans which apps stay loaded and mounted. Pure state: the host component turns it into live
 * web views, so the cap, the eviction and the release rules can be tested without a device.
 * Opening an app that is already hosted never reloads it, so it keeps its exact state.
 */
export function createAppViewPool(options: {
  readonly liveCap: number;
  readonly resolveInitialUrl?: (baseUrl: string, requestedUrl: string) => string;
}) {
  const resolveUrl = options.resolveInitialUrl ?? ((_baseUrl: string, url: string) => url);
  let state: PoolState = idle;
  let loadCounter = 0;
  let tick = 0;
  let pinned = new Set<string>();
  const handled = new Set<number>();
  const listeners = new Set<() => void>();

  const set = (next: PoolState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const find = (baseUrl: string) => state.apps.find((app) => app.baseUrl === baseUrl);
  const update = (baseUrl: string, change: (app: HostedApp) => HostedApp) =>
    state.apps.map((app) => (app.baseUrl === baseUrl ? change(app) : app));
  const evict = (apps: ReadonlyArray<HostedApp>, keep: string | null, active: string | null) => {
    let kept = apps;
    while (kept.length > options.liveCap) {
      const victim = kept
        .filter((app) => app.baseUrl !== keep && app.baseUrl !== active)
        .reduce<HostedApp | null>((a, b) => {
          if (a === null) return b;
          const priority = Number(pinned.has(b.baseUrl)) - Number(pinned.has(a.baseUrl));
          return priority < 0 || (priority === 0 && b.usedAt < a.usedAt) ? b : a;
        }, null);
      if (victim === null) break;
      kept = kept.filter((app) => app !== victim);
    }
    return kept;
  };
  // The cache page starts only once the kept pages have settled, so warming never loads more
  // than liveCap + 1 pages at a time.
  const advance = (next: PoolState): PoolState => {
    if (next.phase !== "running" || next.walking !== null) return next;
    if (next.apps.some((app) => !isSettled(app))) return next;
    const [head, ...rest] = next.queue;
    return head === undefined ? next : { ...next, walking: head, queue: rest };
  };
  const fresh = (baseUrl: string, url: string): HostedApp => ({
    baseUrl,
    url,
    loadId: ++loadCounter,
    loadedId: 0,
    failedId: 0,
    usedAt: ++tick,
  });

  return {
    /** Starts warming `urls` (most likely first) into hosted pages. Ignored while running or until reset after a release. */
    start(urls: ReadonlyArray<string>, depth: WarmDepth, pins: ReadonlyArray<string> = []) {
      if (depth === "none" || state.phase !== "idle" || urls.length === 0) return false;
      pinned = new Set(pins);
      const missing = urls.filter((url) => !isNativeSurfaceUrl(url) && find(url) === undefined);
      const missingPins = missing.filter((url) => pinned.has(url)).length;
      const protectedCount = state.apps.filter(
        (app) => app.baseUrl === state.active || pinned.has(app.baseUrl),
      ).length;
      const reserved = Math.min(Math.max(0, options.liveCap - protectedCount), missingPins);
      const room = Math.max(reserved, options.liveCap - state.apps.length);
      const warm = missing.slice(0, room).map((url) => fresh(url, resolveUrl(url, url)));
      // The most likely apps count as most recently used, so they are the last to be evicted.
      const apps = warm.map((app, index) => ({ ...app, usedAt: app.usedAt + warm.length - index }));
      tick += warm.length;
      const queue = depth === "all" ? missing.slice(room) : [];
      set(
        advance({
          ...state,
          phase: "running",
          apps: evict([...state.apps, ...apps], null, state.active),
          queue,
        }),
      );
      return true;
    },
    /**
     * Makes sure `baseUrl` has a hosted page for this ask and returns the id of the load it
     * belongs to. A page that is already hosted is reused as it is unless the ask is a reload or
     * a deeper address.
     */
    open(baseUrl: string, request: OpenRequest): number {
      if (isNativeSurfaceUrl(baseUrl) !== !!request.editor) return 0;
      const existing = find(baseUrl);
      const first = !handled.has(request.requestId);
      handled.add(request.requestId);
      let apps: ReadonlyArray<HostedApp>;
      if (request.editor && (!existing || (first && request.reload))) {
        const page = fresh(baseUrl, baseUrl);
        apps = [
          ...state.apps.filter((app) => app !== existing),
          { ...page, editor: request.editor, loadedId: page.loadId },
        ];
      } else if (first && request.editor && existing) {
        // Apply new launch options (such as a reference photo) without reloading a drawing.
        const editor = request.editor;
        apps = update(baseUrl, (app) => ({ ...app, editor, usedAt: ++tick }));
      } else if (existing === undefined)
        apps = [...state.apps, fresh(baseUrl, resolveUrl(baseUrl, request.url))];
      else if (first && (request.reload || request.url !== baseUrl))
        apps = update(baseUrl, (app) => ({
          ...app,
          url: request.url,
          loadId: ++loadCounter,
          usedAt: ++tick,
        }));
      else apps = update(baseUrl, (app) => ({ ...app, usedAt: ++tick }));
      set(
        advance({
          ...state,
          apps: evict(apps, baseUrl, state.active),
          queue: state.queue.filter((url) => url !== baseUrl),
          walking: state.walking === baseUrl ? null : state.walking,
        }),
      );
      return find(baseUrl)?.loadId ?? 0;
    },
    /** The person chose this app: start loading it now, before the screen that shows it exists. */
    prepare(baseUrl: string) {
      if (isNativeSurfaceUrl(baseUrl)) return;
      if (find(baseUrl) !== undefined) {
        set({ ...state, apps: update(baseUrl, (app) => ({ ...app, usedAt: ++tick })) });
        return;
      }
      set(
        advance({
          ...state,
          apps: evict(
            [...state.apps, fresh(baseUrl, resolveUrl(baseUrl, baseUrl))],
            baseUrl,
            state.active,
          ),
          queue: state.queue.filter((url) => url !== baseUrl),
          walking: state.walking === baseUrl ? null : state.walking,
        }),
      );
    },
    /** Loads the page at a new address (a finished sign-in, a promoted session) without a new ask. */
    reload(baseUrl: string, url: string) {
      if (isNativeSurfaceUrl(baseUrl) || find(baseUrl) === undefined) return;
      set({
        ...state,
        apps: update(baseUrl, (app) => ({ ...app, url, loadId: ++loadCounter })),
      });
    },
    /** The app on screen; its page is protected from eviction and counts as just used. */
    setActive(baseUrl: string | null) {
      const normalized =
        baseUrl && isNativeSurfaceUrl(baseUrl) && !find(baseUrl)?.editor ? null : baseUrl;
      if (state.active === normalized) return;
      set({
        ...state,
        active: normalized,
        apps: evict(
          normalized === null
            ? state.apps
            : update(normalized, (app) => ({ ...app, usedAt: ++tick })),
          null,
          normalized,
        ),
      });
    },
    loaded(baseUrl: string, loadId: number) {
      if (find(baseUrl)?.loadId !== loadId) return;
      set(
        advance({
          ...state,
          apps: update(baseUrl, (app) => ({ ...app, loadedId: Math.max(app.loadedId, loadId) })),
        }),
      );
    },
    failed(baseUrl: string, loadId: number) {
      if (find(baseUrl)?.loadId !== loadId) return;
      set(
        advance({
          ...state,
          apps: update(baseUrl, (app) => ({ ...app, failedId: Math.max(app.failedId, loadId) })),
        }),
      );
    },
    /** The cache page finished (or gave up on) the address it was walking. */
    walked(baseUrl: string) {
      set(advance({ ...state, walking: state.walking === baseUrl ? null : state.walking }));
    },
    /** Memory warning or backgrounding: drop every page that is not on screen. The web cache stays on disk. */
    release() {
      if (state.phase === "idle" || state.phase === "released") return;
      set({
        ...state,
        phase: "released",
        apps: state.apps.filter((app) => app.baseUrl === state.active),
        walking: null,
        queue: [],
      });
    },
    /** A different account (or none): no page, shown or not, may keep the old session. */
    clear() {
      set({ ...idle, phase: state.phase === "idle" ? "idle" : "released", active: state.active });
    },
    /** Lets warming run again after a release. */
    reset() {
      if (state.phase === "released") set({ ...state, phase: "idle" });
    },
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type AppViewPool = ReturnType<typeof createAppViewPool>;
