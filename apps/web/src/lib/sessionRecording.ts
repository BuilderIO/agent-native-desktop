import type { EnvironmentId, TelemetryRecordingConfig } from "@t3tools/contracts";
import type { PostHog, PostHogConfig } from "posthog-js";

/**
 * Desktop PostHog session replay, off until the user turns on `sessionReplayOptIn`. The server
 * answers `null` unless that setting and every telemetry and policy opt-out allow it.
 * `posthog-js` here is replay only: no autocapture, pageviews, persistence or profiles.
 */

const PRODUCT = "agent-native-desktop";

type PosthogClient = Pick<
  PostHog,
  | "init"
  | "register"
  | "reset"
  | "startSessionRecording"
  | "stopSessionRecording"
  | "opt_out_capturing"
> &
  Pick<PostHog, "opt_in_capturing">;
export type PosthogLoader = () => Promise<PosthogClient>;

// The bundle with the recorder inlined, so no script is fetched from the PostHog host at runtime.
const loadPosthog: PosthogLoader = async () =>
  (await import("posthog-js/full/no-external")).default;

/**
 * Attributes that only carry layout or widget state. Every other attribute (titles, labels,
 * placeholders, links, data-*, ids) can hold user content, so it is recorded empty.
 */
const KEPT_ATTRIBUTES = new Set([
  "class",
  "style",
  "role",
  "type",
  "dir",
  "width",
  "height",
  "hidden",
  "disabled",
  "colspan",
  "rowspan",
  "tabindex",
  "rel",
  "viewbox",
  "d",
  "fill",
  "stroke",
  "stroke-width",
  "transform",
  "aria-hidden",
  "aria-expanded",
  "aria-selected",
  "aria-checked",
  "aria-pressed",
  "aria-disabled",
  "data-state",
  "data-side",
  "data-orientation",
]);

function maskReplayAttribute(name: string, value: string, element?: Element): string {
  const key = name.toLowerCase();
  if (KEPT_ATTRIBUTES.has(key)) return value;
  // Stylesheet links are app assets; keep them so the replay is styled, without any query.
  if (key === "href" && element?.tagName === "LINK") return maskReplayUrl(value);
  return "";
}

/**
 * Reduces a page address to the screen it shows: the origin and path, plus the first segment of
 * a hash route (`#/threads`, or `#/settings/<panel>`). Ids, queries and search text are dropped.
 */
export function maskReplayUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  // Custom schemes have an origin of "null" in browsers, so build it from its parts.
  const base = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  if (!parsed.hash.startsWith("#/")) return base;
  const [first, second] = (parsed.hash.slice(1).split(/[?#]/)[0] ?? "").split("/").filter(Boolean);
  if (!first) return `${base}#/`;
  return first === "settings" && second ? `${base}#/settings/${second}` : `${base}#/${first}`;
}

/**
 * Only layout and clicks are recorded. All text (chats, code, file names, paths), input values and
 * content-bearing attributes are masked; frames, embedded apps, images, video and canvas are
 * replaced by placeholders; page addresses are reduced by `maskReplayUrl`; no network or console
 * data is recorded.
 */
function sessionRecordingMasking(): NonNullable<PostHogConfig["session_recording"]> {
  return {
    maskAllInputs: true,
    maskTextSelector: "*",
    blockSelector: "iframe, webview, canvas, img, video, object, embed, [data-ph-no-capture]",
    maskAttributeFn: maskReplayAttribute,
    maskCapturedNetworkRequestFn: (request) => ({
      ...request,
      name: maskReplayUrl(request.name ?? ""),
    }),
    recordHeaders: false,
    recordBody: false,
  };
}

export function sessionRecordingInitConfig(
  config: TelemetryRecordingConfig,
): Partial<PostHogConfig> {
  return {
    api_host: config.host,
    autocapture: false,
    rageclick: false,
    capture_pageview: false,
    capture_pageleave: false,
    capture_dead_clicks: false,
    capture_heatmaps: false,
    capture_exceptions: false,
    capture_performance: false,
    disable_surveys: true,
    disable_product_tours: true,
    disable_conversations: true,
    disable_web_experiments: true,
    disable_external_dependency_loading: true,
    enable_recording_console_log: false,
    person_profiles: "never",
    persistence: "memory",
    // The server's install id, so a recording joins the same person as every server event.
    bootstrap: { distinctID: config.distinctId },
    session_recording: sessionRecordingMasking(),
  };
}

let client: PosthogClient | null = null;
let activeKey: string | null = null;
// posthog-js ignores a second `init`, so one client can only ever serve one project and host.
let boundProject: string | null = null;
// Bumped by every apply and stop; work that finds it changed after an await is stale and quits.
let generation = 0;
function registerDesktop(instance: Pick<PosthogClient, "register">) {
  instance.register({
    product: PRODUCT,
    app_name: PRODUCT,
    app_surface: "desktop",
    client_platform: "electron",
  });
}

/** Stop immediately. A slow import must still belong to the latest environment on completion. */
export async function applyRecordingConfig(
  config: TelemetryRecordingConfig | null,
  loader: PosthogLoader = loadPosthog,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  const mine = ++generation;
  if (config === null) {
    stopSessionRecording();
    return;
  }
  const key = `${config.apiKey}|${config.host}|${config.distinctId}`;
  if (activeKey === key) return;
  stopSessionRecording();
  const project = `${config.apiKey}|${config.host}`;
  if (boundProject !== null && boundProject !== project) return;
  try {
    const posthog = client ?? (await loader());
    if (mine !== generation || !isCurrent()) return;
    if (client === null) {
      posthog.init(config.apiKey, {
        ...sessionRecordingInitConfig(config),
        loaded: registerDesktop,
      });
      client = posthog;
      boundProject = project;
    } else {
      // Same project, new local identity: a new distinct id and session, before consent returns.
      posthog.reset({ bootstrap: { distinctID: config.distinctId } });
      // reset clears all registered properties, including the Desktop product filter.
      registerDesktop(posthog);
      posthog.opt_in_capturing();
    }
    activeKey = key;
    client.startSessionRecording();
  } catch {
    // An older rejected import must not shut down a newer recording.
    if (mine === generation) stopSessionRecording();
  }
}

function stopSessionRecording(): void {
  const wasActive = activeKey !== null;
  activeKey = null;
  if (client === null || !wasActive) return;
  try {
    client.stopSessionRecording();
    client.opt_out_capturing();
  } catch {
    // Best-effort, like starting.
  }
}

export function resetSessionRecordingForTest(): void {
  client = null;
  activeKey = null;
  boundProject = null;
  generation = 0;
}

export interface SessionRecordingSync {
  /** Re-checks now, for example when the opt-in changes. Turning it off stops before returning. */
  readonly refresh: () => void;
  readonly stop: () => void;
}

/**
 * Asks the server for the recording config now and on a timer, since the opt-out can change
 * after launch (the desktop shell's consent arrives late). Until `isOptedIn` holds, nothing is
 * fetched or loaded, and a refresh after it stops holding stops recording synchronously.
 */
export function startSessionRecordingSync(options: {
  readonly getEnvironmentId: () => EnvironmentId | null;
  readonly isOptedIn: () => boolean;
  readonly fetchConfig: (environmentId: EnvironmentId) => Promise<TelemetryRecordingConfig | null>;
  readonly loader?: PosthogLoader;
  readonly retryMs?: number;
  readonly intervalMs?: number;
}): SessionRecordingSync {
  let stopped = false;
  let run = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = async () => {
    const mine = ++run;
    if (timer !== undefined) clearTimeout(timer);
    const environmentId = options.getEnvironmentId();
    let next = options.retryMs ?? 2_000;
    const current = () =>
      !stopped &&
      mine === run &&
      options.isOptedIn() &&
      environmentId !== null &&
      options.getEnvironmentId() === environmentId;
    if (environmentId === null || !options.isOptedIn()) {
      // Without an environment nothing vouches for consent, so stop what an earlier one started.
      await applyRecordingConfig(null);
    } else {
      next = options.intervalMs ?? 60_000;
      try {
        const config = await options.fetchConfig(environmentId);
        if (mine !== run || stopped) return;
        await applyRecordingConfig(current() ? config : null, options.loader, current);
      } catch {
        if (mine === run && !stopped) await applyRecordingConfig(null);
      }
    }
    if (!stopped && mine === run) timer = setTimeout(() => void tick(), next);
  };
  void tick();
  return {
    refresh: () => {
      if (!stopped) void tick();
    },
    stop: () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      void applyRecordingConfig(null);
    },
  };
}
