import type { TelemetryRecordingConfig } from "@t3tools/contracts";
import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  applyRecordingConfig,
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
