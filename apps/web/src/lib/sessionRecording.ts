import type { EnvironmentId, TelemetryRecordingConfig } from "@t3tools/contracts";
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
let queue: Promise<void> = Promise.resolve();

/**
 * Starts, keeps or stops recording to match the server's answer. `null` stops it at once.
 * Calls run one at a time and the newest wins, so overlapping applies never build two recorders.
 */
export function applyRecordingConfig(
  config: TelemetryRecordingConfig | null,
  loader: PosthogLoader = loadPosthog,
): Promise<void> {
  const mine = ++generation;
  if (config === null) stopSessionRecording();
  const run = queue.then(() => reconcile(config, loader, mine));
  queue = run;
  return run;
}

async function reconcile(
  config: TelemetryRecordingConfig | null,
  loader: PosthogLoader,
  mine: number,
): Promise<void> {
  if (mine !== generation) return;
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
    if (mine !== generation) return;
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
      boundProject = project;
    } else {
      // Same project, new local identity: a new distinct id and session, before consent returns.
      posthog.reset({ bootstrap: { distinctID: config.distinctId } });
      posthog.opt_in_capturing();
    }
    activeKey = key;
    client.startSessionRecording();
  } catch {
    // Session recording is best-effort and must never throw into the app.
    stopSessionRecording();
    client = null;
    boundProject = null;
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
  queue = Promise.resolve();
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
    if (environmentId === null) {
      // Without an environment nothing vouches for consent, so stop what an earlier one started.
      await applyRecordingConfig(null);
    } else {
      next = options.intervalMs ?? 60_000;
      try {
        const config = await options.fetchConfig(environmentId);
        if (!stopped && options.getEnvironmentId() === environmentId) {
          await applyRecordingConfig(config, options.loader);
        }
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
    void applyRecordingConfig(null);
  };
}
