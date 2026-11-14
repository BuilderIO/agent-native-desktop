/** Apps in the order a person is most likely to open them. Mail, Calendar and Tasks lead. */
export const WARM_ORDER = [
  "mail",
  "calendar",
  "tasks",
  "meeting-notes",
  "content",
  "crm",
  "analytics",
  "voice",
  "clips",
  "slides",
] as const;

export const PRIME_REFRESH_MS = 24 * 60 * 60 * 1000;

const GIB = 1024 ** 3;

/** How many hidden pages may stay alive at once. Each is a full web content process. */
export function liveCapForMemory(totalBytes: number | null | undefined): number {
  if (!totalBytes || totalBytes <= 0) return 1;
  if (totalBytes >= 6 * GIB) return 3;
  if (totalBytes >= 4 * GIB) return 2;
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

export interface WarmState {
  readonly phase: "idle" | "running" | "released";
  /** Hidden pages kept loaded, capped. */
  readonly live: ReadonlyArray<{ readonly baseUrl: string; readonly loaded: boolean }>;
  /** The single page that cycles through the remaining apps to fill the web cache. */
  readonly walking: string | null;
  readonly queue: ReadonlyArray<string>;
}

const idle: WarmState = { phase: "idle", live: [], walking: null, queue: [] };

/**
 * Plans which apps are warmed and in what order. Pure state: the host component turns it into
 * hidden web views, so the cap and the release rules can be tested without a device.
 */
export function createWarmPool(options: { readonly liveCap: number }) {
  let state: WarmState = idle;
  const warmed = new Set<string>();
  const listeners = new Set<() => void>();

  const set = (next: WarmState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  // One page cycling through the rest starts only once the kept pages have settled, so warming
  // never loads more than liveCap + 1 pages at a time.
  const advance = (next: WarmState): WarmState => {
    if (next.phase !== "running" || next.walking !== null) return next;
    if (next.live.some((slot) => !slot.loaded)) return next;
    const [head, ...rest] = next.queue;
    return head === undefined ? next : { ...next, walking: head, queue: rest };
  };
  const settle = (baseUrl: string, success: boolean) => {
    if (success) warmed.add(baseUrl);
    set(
      advance({
        ...state,
        live: state.live.map((slot) =>
          slot.baseUrl === baseUrl ? { ...slot, loaded: true } : slot,
        ),
        walking: state.walking === baseUrl ? null : state.walking,
      }),
    );
  };

  return {
    /** Starts warming `urls` (most likely first). Ignored while running or until reset after a release. */
    start(urls: ReadonlyArray<string>, depth: WarmDepth) {
      if (depth === "none" || state.phase !== "idle" || urls.length === 0) return;
      const live = urls.slice(0, options.liveCap).map((baseUrl) => ({ baseUrl, loaded: false }));
      const queue = depth === "all" ? urls.slice(options.liveCap) : [];
      set(advance({ phase: "running", live, walking: null, queue }));
    },
    loaded: (baseUrl: string) => settle(baseUrl, true),
    failed: (baseUrl: string) => settle(baseUrl, false),
    /** The app now has a page of its own on screen: stop holding a second copy. */
    opened(baseUrl: string) {
      if (state.phase !== "running") return;
      set(
        advance({
          ...state,
          live: state.live.filter((slot) => slot.baseUrl !== baseUrl),
          walking: state.walking === baseUrl ? null : state.walking,
          queue: state.queue.filter((url) => url !== baseUrl),
        }),
      );
    },
    /** Memory warning or backgrounding: drop every hidden page. The web cache stays on disk. */
    release() {
      if (state.phase === "idle" || state.phase === "released") return;
      set({ phase: "released", live: [], walking: null, queue: [] });
    },
    /** Lets warming run again after a release. */
    reset() {
      if (state.phase === "released") set(idle);
    },
    isWarmed: (baseUrl: string) => warmed.has(baseUrl),
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type WarmPool = ReturnType<typeof createWarmPool>;
