import {
  REPLAY_SESSION_ID_PATTERN,
  type EnvironmentId,
  type TelemetryRecordingConfig,
  type TelemetryReplaySession,
} from "@t3tools/contracts";
import type { PostHog, PostHogConfig } from "posthog-js";

/**
 * PostHog session recording for the desktop renderer. The server owns the project key, the
 * telemetry opt-out and the install id, and answers `null` while either is missing, so this
 * module records only while the server says it may. Events keep flowing through the server;
 * `posthog-js` here is replay only (no autocapture, pageviews, persistence or profiles).
 */

const PRODUCT = "agent-native-desktop";

type PosthogClient = Pick<
  PostHog,
  "init" | "register" | "startSessionRecording" | "stopSessionRecording" | "opt_out_capturing"
> &
  Pick<PostHog, "opt_in_capturing">;
export type PosthogLoader = () => Promise<PosthogClient>;

// The bundle with the recorder inlined, so no script is fetched from the PostHog host at runtime.
const loadPosthog: PosthogLoader = async () =>
  (await import("posthog-js/full/no-external")).default;

/**
 * Everything on screen except layout and clicks is masked: all text and input values, and
 * frames, images, video and canvas are replaced by placeholders. Prompts, responses, code,
 * file names and paths are DOM text, so they are never recorded.
 */
function sessionRecordingMasking(): NonNullable<PostHogConfig["session_recording"]> {
  return {
    maskAllInputs: true,
    maskTextSelector: "*",
    blockSelector: "iframe, webview, canvas, img, video, object, embed, [data-ph-no-capture]",
    recordHeaders: false,
    recordBody: false,
  };
}

/** The statuses posthog-js reports while it is capturing: `sampled` means sampled in. */
const CAPTURING_STATUSES: ReadonlySet<string> = new Set(["active", "sampled"]);
// The session that was live when recording last stopped; it is never attributed again.
let retiredSessionId: string | null = null;

type ReplaySessionReader = Partial<
  Pick<
    PostHog,
    | "get_session_id"
    | "get_distinct_id"
    | "has_opted_out_capturing"
    | "sessionRecordingStarted"
    | "sessionRecording"
  >
>;

/**
 * The recorder's own session exactly as posthog-js reports it (a UUIDv7 that rotates), for Desktop
 * events to join their replay. `null` unless it is started, sampled in, opted in and not the
 * session that was live when recording last stopped. Nothing is generated or cached here.
 */
export function currentReplaySession(): TelemetryReplaySession | null {
  if (client === null || activeKey === null) return null;
  try {
    const sdk = client as ReplaySessionReader;
    if (sdk.sessionRecordingStarted?.() !== true) return null;
    if (!CAPTURING_STATUSES.has(sdk.sessionRecording?.status ?? "")) return null;
    if (sdk.has_opted_out_capturing?.() !== false) return null;
    const sessionId = sdk.get_session_id?.();
    const distinctId = sdk.get_distinct_id?.();
    if (
      typeof sessionId !== "string" ||
      !REPLAY_SESSION_ID_PATTERN.test(sessionId) ||
      sessionId === retiredSessionId ||
      typeof distinctId !== "string" ||
      distinctId === ""
    ) {
      return null;
    }
    return { sessionId, distinctId };
  } catch {
    return null;
  }
}

function retireReplaySession(): void {
  try {
    const sessionId = (client as ReplaySessionReader | null)?.get_session_id?.();
    if (typeof sessionId === "string" && sessionId !== "") retiredSessionId = sessionId;
  } catch {
    // Best-effort, like stopping.
  }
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
let starting: Promise<void> | null = null;

/** Starts, keeps or stops recording to match the server's answer. `null` stops it at once. */
export async function applyRecordingConfig(
  config: TelemetryRecordingConfig | null,
  loader: PosthogLoader = loadPosthog,
): Promise<void> {
  if (starting !== null) await starting;
  if (config === null) {
    stopSessionRecording();
    return;
  }
  const key = `${config.apiKey}|${config.host}|${config.distinctId}`;
  if (activeKey === key) return;
  stopSessionRecording();
  starting = (async () => {
    try {
      const posthog = client ?? (await loader());
      if (client === null) {
        posthog.init(config.apiKey, {
          ...sessionRecordingInitConfig(config),
          loaded: (instance) => {
            instance.register({
              product: PRODUCT,
              app_name: PRODUCT,
              app_surface: "desktop",
              client_platform: "electron",
            });
          },
        });
        client = posthog;
      } else {
        posthog.opt_in_capturing();
      }
      activeKey = key;
      client.startSessionRecording();
    } catch {
      // Session recording is best-effort and must never throw into the app.
      client = null;
      activeKey = null;
    }
  })();
  try {
    await starting;
  } finally {
    starting = null;
  }
}

function stopSessionRecording(): void {
  activeKey = null;
  if (client === null) return;
  try {
    client.stopSessionRecording();
    client.opt_out_capturing();
  } catch {
    // Best-effort, like starting.
  }
  retireReplaySession();
}

export function resetSessionRecordingForTest(): void {
  retiredSessionId = null;
  client = null;
  activeKey = null;
  starting = null;
}

/**
 * Asks the server for the recording config now and on a timer, since the opt-out can change
 * after launch (the desktop shell's consent arrives late). Returns a function that stops it.
 */
export function startSessionRecordingSync(options: {
  readonly getEnvironmentId: () => EnvironmentId | null;
  readonly fetchConfig: (environmentId: EnvironmentId) => Promise<TelemetryRecordingConfig | null>;
  readonly loader?: PosthogLoader;
  readonly retryMs?: number;
  readonly intervalMs?: number;
}): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = async () => {
    const environmentId = options.getEnvironmentId();
    let next = options.retryMs ?? 2_000;
    if (environmentId !== null) {
      next = options.intervalMs ?? 60_000;
      try {
        const config = await options.fetchConfig(environmentId);
        if (!stopped) await applyRecordingConfig(config, options.loader);
      } catch {
        // Keep the current state; the next tick asks again.
      }
    }
    if (!stopped) timer = setTimeout(() => void tick(), next);
  };
  void tick();
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    stopSessionRecording();
  };
}
