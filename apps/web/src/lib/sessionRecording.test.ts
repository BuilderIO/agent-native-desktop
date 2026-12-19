import type { TelemetryRecordingConfig } from "@t3tools/contracts";
import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  applyRecordingConfig,
  currentReplaySession,
  resetSessionRecordingForTest,
  sessionRecordingInitConfig,
  startSessionRecordingSync,
} from "./sessionRecording";

const CONFIG: TelemetryRecordingConfig = {
  apiKey: "test_project_key",
  host: "https://posthog.example.test",
  distinctId: "install-hash",
};

function fakePosthog() {
  return {
    init: vi.fn(),
    register: vi.fn(),
    startSessionRecording: vi.fn(),
    stopSessionRecording: vi.fn(),
    opt_out_capturing: vi.fn(),
    opt_in_capturing: vi.fn(),
  };
}

describe("desktop session recording", () => {
  afterEach(() => {
    resetSessionRecordingForTest();
    vi.useRealTimers();
  });

  it("loads nothing and makes no call while the server withholds the config", async () => {
    const loader = vi.fn();
    await applyRecordingConfig(null, loader);
    expect(loader).not.toHaveBeenCalled();
  });

  it("initializes with the install id, the product tag and strict masking", async () => {
    const posthog = fakePosthog();
    await applyRecordingConfig(CONFIG, async () => posthog as never);

    expect(posthog.init).toHaveBeenCalledTimes(1);
    const [key, options] = posthog.init.mock.calls[0]!;
    expect(key).toBe("test_project_key");
    expect(options.api_host).toBe("https://posthog.example.test");
    expect(options.bootstrap).toEqual({ distinctID: "install-hash" });
    expect(options.session_recording).toMatchObject({
      maskAllInputs: true,
      maskTextSelector: "*",
      recordHeaders: false,
      recordBody: false,
    });
    expect(options).toMatchObject({
      autocapture: false,
      capture_pageview: false,
      person_profiles: "never",
      persistence: "memory",
      disable_external_dependency_loading: true,
      enable_recording_console_log: false,
    });
    options.loaded(posthog);
    expect(posthog.register).toHaveBeenCalledWith(
      expect.objectContaining({
        product: "agent-native-desktop",
        app_name: "agent-native-desktop",
      }),
    );
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(1);
  });

  it("does not initialize twice for the same config", async () => {
    const posthog = fakePosthog();
    await applyRecordingConfig(CONFIG, async () => posthog as never);
    await applyRecordingConfig(CONFIG, async () => posthog as never);
    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(1);
  });

  it("stops recording and opts out when telemetry turns off, and resumes when it returns", async () => {
    const posthog = fakePosthog();
    await applyRecordingConfig(CONFIG, async () => posthog as never);
    await applyRecordingConfig(null, async () => posthog as never);
    expect(posthog.stopSessionRecording).toHaveBeenCalledTimes(1);
    expect(posthog.opt_out_capturing).toHaveBeenCalledTimes(1);

    await applyRecordingConfig(CONFIG, async () => posthog as never);
    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.opt_in_capturing).toHaveBeenCalledTimes(1);
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(2);
  });

  it("never lets a load failure reach the app", async () => {
    await expect(
      applyRecordingConfig(CONFIG, async () => {
        throw new Error("chunk failed");
      }),
    ).resolves.toBeUndefined();
  });

  it("masks inputs in the init config itself", () => {
    expect(sessionRecordingInitConfig(CONFIG).session_recording?.maskAllInputs).toBe(true);
  });

  it("polls the server and stops recording when it turns the answer to null", async () => {
    vi.useFakeTimers();
    const posthog = fakePosthog();
    const environmentId = EnvironmentId.make("env-recording");
    const answers: Array<TelemetryRecordingConfig | null> = [CONFIG, null];
    const stop = startSessionRecordingSync({
      getEnvironmentId: () => environmentId,
      fetchConfig: async () => answers.shift() ?? null,
      loader: async () => posthog as never,
      intervalMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(posthog.opt_out_capturing).toHaveBeenCalledTimes(1);
    stop();
  });

  it("asks nothing until an environment is connected", async () => {
    vi.useFakeTimers();
    const fetchConfig = vi.fn(async () => null);
    const stop = startSessionRecordingSync({
      getEnvironmentId: () => null,
      fetchConfig,
      retryMs: 500,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchConfig).not.toHaveBeenCalled();
    stop();
  });
});

const SESSION_A = "019a0000-0000-7000-8000-00000000000a";
const SESSION_B = "019a0000-0000-7000-8000-00000000000b";

/** A recorder double that answers like posthog-js's public session API. */
function healthyPosthog(overrides: Record<string, unknown> = {}) {
  const state = { sessionId: SESSION_A, status: "active", started: true, optedOut: false };
  const posthog = {
    ...fakePosthog(),
    get_session_id: () => state.sessionId,
    get_distinct_id: () => "install-hash",
    has_opted_out_capturing: () => state.optedOut,
    sessionRecordingStarted: () => state.started,
    get sessionRecording() {
      return { status: state.status };
    },
    ...overrides,
  };
  return { posthog, state };
}

describe("replay session attribution", () => {
  afterEach(() => {
    resetSessionRecordingForTest();
  });

  it("gives nothing before the recorder exists or while the server withholds the config", async () => {
    expect(currentReplaySession()).toBeNull();
    await applyRecordingConfig(null, async () => healthyPosthog().posthog as never);
    expect(currentReplaySession()).toBeNull();
  });

  it("returns the SDK's own session and distinct id while recording is healthy", async () => {
    const { posthog, state } = healthyPosthog();
    await applyRecordingConfig(CONFIG, async () => posthog as never);
    expect(currentReplaySession()).toEqual({ sessionId: SESSION_A, distinctId: "install-hash" });

    // A rotation is picked up as the SDK reports it, never cached or invented here.
    state.sessionId = SESSION_B;
    expect(currentReplaySession()?.sessionId).toBe(SESSION_B);

    state.status = "sampled";
    expect(currentReplaySession()?.sessionId).toBe(SESSION_B);
  });

  it.each(["buffering", "paused", "disabled", "lazy_loading", "awaiting_config", "missing_config"])(
    "gives nothing while the SDK reports %s",
    async (status) => {
      const { posthog, state } = healthyPosthog();
      await applyRecordingConfig(CONFIG, async () => posthog as never);
      state.status = status;
      expect(currentReplaySession()).toBeNull();
    },
  );

  it("gives nothing when the SDK has not started, is opted out, or reports an odd id", async () => {
    const { posthog, state } = healthyPosthog();
    await applyRecordingConfig(CONFIG, async () => posthog as never);

    state.started = false;
    expect(currentReplaySession()).toBeNull();
    state.started = true;

    state.optedOut = true;
    expect(currentReplaySession()).toBeNull();
    state.optedOut = false;

    for (const bad of [
      "",
      "not-a-uuid",
      "0b1c2d3e-0000-4000-8000-00000000000a", // UUIDv4, the server's own kind
      SESSION_A.toUpperCase(),
      `${SESSION_A} `,
    ]) {
      state.sessionId = bad;
      expect(currentReplaySession()).toBeNull();
    }
  });

  it("gives nothing when the SDK throws or lacks the session API", async () => {
    const { posthog } = healthyPosthog({
      get_session_id: () => {
        throw new Error("boom");
      },
    });
    await applyRecordingConfig(CONFIG, async () => posthog as never);
    expect(currentReplaySession()).toBeNull();

    resetSessionRecordingForTest();
    await applyRecordingConfig(CONFIG, async () => fakePosthog() as never);
    expect(currentReplaySession()).toBeNull();
  });

  it("never reuses the session that was live when recording stopped", async () => {
    const { posthog, state } = healthyPosthog();
    await applyRecordingConfig(CONFIG, async () => posthog as never);
    expect(currentReplaySession()?.sessionId).toBe(SESSION_A);

    // Server withdraws consent: stopped and opted out.
    await applyRecordingConfig(null);
    expect(currentReplaySession()).toBeNull();

    // Consent returns and the SDK still holds the old session: it stays unattributed...
    await applyRecordingConfig(CONFIG, async () => posthog as never);
    expect(currentReplaySession()).toBeNull();

    // ...until the SDK starts a new one.
    state.sessionId = SESSION_B;
    expect(currentReplaySession()?.sessionId).toBe(SESSION_B);
  });
});
