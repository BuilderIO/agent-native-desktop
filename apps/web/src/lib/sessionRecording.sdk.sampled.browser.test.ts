import { describe, expect, it, vi } from "vite-plus/test";

import {
  applyRecordingConfig,
  currentReplaySession,
  resetSessionRecordingForTest,
} from "./sessionRecording";

// The real posthog-js recorder with the project sampling every session out. Its own file because
// posthog-js is a page-wide singleton that keeps the first config it was given.
describe("replay session when the real recorder samples the session out", () => {
  it("is withheld because nothing is being recorded", async () => {
    await using _cleanup = {
      async [Symbol.asyncDispose]() {
        await applyRecordingConfig(null);
        resetSessionRecordingForTest();
        vi.unstubAllGlobals();
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              config: { enable_collect_everything: false },
              sessionRecording: { endpoint: "/s/", sampleRate: "0" },
            }),
            { status: 200 },
          ),
      ),
    );
    await applyRecordingConfig({
      apiKey: "phc_test_project",
      host: "https://posthog.example.test",
      distinctId: "install-hash",
    });
    const posthog = (await import("posthog-js/full/no-external")).default;
    await vi.waitFor(() => expect(posthog.sessionRecording?.status).not.toBe("lazy_loading"), {
      timeout: 5_000,
    });
    expect(["active", "sampled"]).not.toContain(posthog.sessionRecording?.status);
    expect(posthog.get_session_id()).toMatch(/^[0-9a-f-]{36}$/);
    expect(currentReplaySession()).toBeNull();
  });
});
