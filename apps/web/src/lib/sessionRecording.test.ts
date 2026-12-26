import type { TelemetryRecordingConfig } from "@t3tools/contracts/telemetry";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  applyRecordingConfig,
  currentReplaySession,
  maskReplayUrl,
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
    reset: vi.fn(),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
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

  it("reduces page addresses to the screen they show", () => {
    const app = "agent-native-desktop://app/";
    expect(maskReplayUrl(`${app}?q=secret#/threads/env-1/thread-9?tab=secret`)).toBe(
      `${app}#/threads`,
    );
    expect(maskReplayUrl(`${app}#/settings/about?x=secret`)).toBe(`${app}#/settings/about`);
    expect(maskReplayUrl(`${app}#/secret-env/thread-9`)).toBe(`${app}#/threads`);
    expect(maskReplayUrl(`${app}#/settings/secret-panel`)).toBe(`${app}#/settings`);
    for (const url of [
      "https://secret.test/private/path?token=secret#frag",
      "file:///Users/secret/file.txt",
      "data:text/plain,secret",
      "blob:https://secret.test/private-id",
    ])
      expect(maskReplayUrl(url)).toBe("");
    expect(maskReplayUrl("not a url")).toBe("");
  });

  it("polls the server and stops recording when it turns the answer to null", async () => {
    vi.useFakeTimers();
    const posthog = fakePosthog();
    const environmentId = EnvironmentId.make("env-recording");
    const answers: Array<TelemetryRecordingConfig | null> = [CONFIG, null];
    const sync = startSessionRecordingSync({
      isOptedIn: () => true,
      getEnvironmentId: () => environmentId,
      fetchConfig: async () => answers.shift() ?? null,
      loader: async () => posthog as never,
      intervalMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(posthog.opt_out_capturing).toHaveBeenCalledTimes(1);
    sync.stop();
  });

  it("asks nothing until an environment is connected", async () => {
    vi.useFakeTimers();
    const fetchConfig = vi.fn(async () => null);
    const sync = startSessionRecordingSync({
      isOptedIn: () => true,
      getEnvironmentId: () => null,
      fetchConfig,
      retryMs: 500,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchConfig).not.toHaveBeenCalled();
    sync.stop();
  });

  it("starts nothing when stopped while the SDK is still loading", async () => {
    const posthog = fakePosthog();
    const gate = deferred<typeof posthog>();
    const applying = applyRecordingConfig(CONFIG, () => gate.promise as never);
    await applyRecordingConfig(null);
    gate.resolve(posthog);
    await applying;
    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.startSessionRecording).not.toHaveBeenCalled();
  });

  it("never stops the recorder only to start it again when stop races a slow load", async () => {
    const posthog = fakePosthog();
    const gate = deferred<typeof posthog>();
    const sync = startSessionRecordingSync({
      isOptedIn: () => true,
      getEnvironmentId: () => EnvironmentId.make("env-recording"),
      fetchConfig: async () => CONFIG,
      loader: () => gate.promise as never,
      intervalMs: 60_000,
    });
    await Promise.resolve();
    sync.stop();
    gate.resolve(posthog);
    await gate.promise;
    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.startSessionRecording).not.toHaveBeenCalled();
  });

  it("creates one recorder when applies overlap", async () => {
    const posthog = fakePosthog();
    const gate = deferred<typeof posthog>();
    const loader = vi.fn(() => gate.promise as never);
    const first = applyRecordingConfig(CONFIG, loader);
    const second = applyRecordingConfig(CONFIG, loader);
    const third = applyRecordingConfig({ ...CONFIG, distinctId: "other-install" }, loader);
    gate.resolve(posthog);
    await Promise.all([first, second, third]);
    expect(posthog.init).toHaveBeenCalledTimes(1);
  });

  it("moves a live recorder to a new local identity instead of keeping the old one", async () => {
    const posthog = fakePosthog();
    await applyRecordingConfig(CONFIG, async () => posthog as never);
    await applyRecordingConfig(
      { ...CONFIG, distinctId: "other-install" },
      async () => posthog as never,
    );
    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.reset).toHaveBeenCalledWith({ bootstrap: { distinctID: "other-install" } });
    expect(posthog.register).toHaveBeenCalledWith(
      expect.objectContaining({
        product: "agent-native-desktop",
        app_surface: "desktop",
        client_platform: "electron",
      }),
    );
    expect(posthog.register.mock.invocationCallOrder.at(-1)).toBeLessThan(
      posthog.opt_in_capturing.mock.invocationCallOrder[0]!,
    );
    expect(posthog.reset.mock.invocationCallOrder[0]).toBeLessThan(
      posthog.opt_in_capturing.mock.invocationCallOrder[0]!,
    );
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(2);
  });

  it("stays stopped rather than sending to the old project when the key or host changes", async () => {
    const posthog = fakePosthog();
    await applyRecordingConfig(CONFIG, async () => posthog as never);
    await applyRecordingConfig(
      { ...CONFIG, apiKey: "other_project_key" },
      async () => posthog as never,
    );
    expect(posthog.opt_out_capturing).toHaveBeenCalledTimes(1);
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(1);
    await applyRecordingConfig(
      { ...CONFIG, host: "https://other.example.test" },
      async () => posthog as never,
    );
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(1);
  });

  it("stops recording when the environment is lost", async () => {
    vi.useFakeTimers();
    const posthog = fakePosthog();
    let environmentId: EnvironmentId | null = EnvironmentId.make("env-recording");
    const sync = startSessionRecordingSync({
      isOptedIn: () => true,
      getEnvironmentId: () => environmentId,
      fetchConfig: async () => CONFIG,
      loader: async () => posthog as never,
      retryMs: 500,
      intervalMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(1);
    environmentId = null;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(posthog.opt_out_capturing).toHaveBeenCalledTimes(1);
    sync.stop();
  });

  it("drops a config fetched for an environment that is no longer current", async () => {
    vi.useFakeTimers();
    const posthog = fakePosthog();
    const gate = deferred<TelemetryRecordingConfig | null>();
    let environmentId: EnvironmentId | null = EnvironmentId.make("env-old");
    const sync = startSessionRecordingSync({
      isOptedIn: () => true,
      getEnvironmentId: () => environmentId,
      fetchConfig: () => gate.promise,
      loader: async () => posthog as never,
    });
    await vi.advanceTimersByTimeAsync(0);
    environmentId = EnvironmentId.make("env-new");
    gate.resolve(CONFIG);
    await vi.advanceTimersByTimeAsync(0);
    expect(posthog.startSessionRecording).not.toHaveBeenCalled();
    sync.stop();
  });

  it("rejects a late SDK load after the current environment changes", async () => {
    vi.useFakeTimers();
    const posthog = fakePosthog();
    const gate = deferred<typeof posthog>();
    let environmentId = EnvironmentId.make("env-old");
    const loader = vi.fn(() => gate.promise as never);
    const sync = startSessionRecordingSync({
      isOptedIn: () => true,
      getEnvironmentId: () => environmentId,
      fetchConfig: async () => CONFIG,
      loader,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(loader).toHaveBeenCalledOnce();
    environmentId = EnvironmentId.make("env-new");
    gate.resolve(posthog);
    await vi.advanceTimersByTimeAsync(0);
    expect(posthog.init).not.toHaveBeenCalled();
    sync.stop();
  });
  it("fetches no config and loads no SDK until the user opts in", async () => {
    vi.useFakeTimers();
    const fetchConfig = vi.fn(async () => CONFIG);
    const loader = vi.fn();
    const sync = startSessionRecordingSync({
      isOptedIn: () => false,
      getEnvironmentId: () => EnvironmentId.make("env-recording"),
      fetchConfig,
      loader,
      intervalMs: 1_000,
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchConfig).not.toHaveBeenCalled();
    expect(loader).not.toHaveBeenCalled();
    sync.stop();
  });

  it("starts on opt-in and stops at once on revoke, without waiting for the next poll", async () => {
    vi.useFakeTimers();
    const posthog = fakePosthog();
    let optedIn = false;
    const sync = startSessionRecordingSync({
      isOptedIn: () => optedIn,
      getEnvironmentId: () => EnvironmentId.make("env-recording"),
      fetchConfig: async () => CONFIG,
      loader: async () => posthog as never,
      intervalMs: 60_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(posthog.init).not.toHaveBeenCalled();

    optedIn = true;
    sync.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(1);

    optedIn = false;
    sync.refresh();
    expect(posthog.stopSessionRecording).toHaveBeenCalledTimes(1);
    expect(posthog.opt_out_capturing).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(posthog.startSessionRecording).toHaveBeenCalledTimes(1);
    sync.stop();
  });

  it("ignores a config that arrives after the user revoked consent", async () => {
    vi.useFakeTimers();
    const posthog = fakePosthog();
    const gate = deferred<TelemetryRecordingConfig | null>();
    let optedIn = true;
    const sync = startSessionRecordingSync({
      isOptedIn: () => optedIn,
      getEnvironmentId: () => EnvironmentId.make("env-recording"),
      fetchConfig: () => gate.promise,
      loader: async () => posthog as never,
    });
    await vi.advanceTimersByTimeAsync(0);
    optedIn = false;
    gate.resolve(CONFIG);
    await vi.advanceTimersByTimeAsync(0);
    expect(posthog.init).not.toHaveBeenCalled();
    sync.stop();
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

  it("only attributes an event to the environment that supplied recording consent", async () => {
    const { posthog } = healthyPosthog();
    const owner = EnvironmentId.make("local-environment");
    const other = EnvironmentId.make("linked-environment");
    vi.useFakeTimers();
    let optedIn = true;
    const sync = startSessionRecordingSync({
      isOptedIn: () => optedIn,
      getEnvironmentId: () => owner,
      fetchConfig: async () => CONFIG,
      loader: async () => posthog,
    });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(currentReplaySession(owner)?.sessionId).toBe(SESSION_A);
      expect(currentReplaySession(other)).toBeNull();
      optedIn = false;
      sync.refresh();
      expect(currentReplaySession(owner)).toBeNull();
    } finally {
      sync.stop();
      vi.useRealTimers();
    }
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
