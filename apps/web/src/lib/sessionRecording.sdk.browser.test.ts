import { describe, expect, it, vi } from "vite-plus/test";

/**
 * The real posthog-js recorder in a real browser, with the network replaced by a mock transport:
 * the session id sent for attribution must be the one the SDK itself generated and rotates.
 */
const CONFIG = {
  apiKey: "phc_test_project",
  host: "https://posthog.example.test",
  distinctId: "install-hash",
};
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// posthog-js is a page-wide singleton that ignores a second `init`: one flow per file.
let recording: typeof import("./sessionRecording");
const applyRecordingConfig = (...args: Parameters<typeof recording.applyRecordingConfig>) =>
  recording.applyRecordingConfig(...args);
const currentReplaySession = () => recording.currentReplaySession();

async function sdk() {
  return (await import("posthog-js/full/no-external")).default;
}

function mockRemoteConfig(sessionRecording: Record<string, unknown> | false) {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      requests.push(String(url));
      return new Response(
        JSON.stringify({
          config: { enable_collect_everything: false },
          sessionRecording,
        }),
        { status: 200 },
      );
    }),
  );
  return requests;
}

/** Loads the module and undoes everything the test did when the test ends. */
async function startRecorder() {
  recording = await import("./sessionRecording");
  return {
    async [Symbol.asyncDispose]() {
      await applyRecordingConfig(null);
      recording.resetSessionRecordingForTest();
      vi.unstubAllGlobals();
    },
  };
}

async function settle() {
  await vi.waitFor(
    async () => expect((await sdk()).sessionRecording?.status).not.toBe("lazy_loading"),
    {
      timeout: 5_000,
    },
  );
}

describe("replay session from the real posthog-js recorder", () => {
  it("is the SDK's own UUIDv7 session while capturing, and never the one that was stopped", async () => {
    await using _recorder = await startRecorder();
    const requests = mockRemoteConfig({ endpoint: "/s/" });
    await applyRecordingConfig(CONFIG);
    await settle();

    const posthog = await sdk();
    expect(posthog.sessionRecording?.status).toBe("active");
    const session = currentReplaySession();
    expect(session).toEqual({ sessionId: posthog.get_session_id(), distinctId: "install-hash" });
    expect(session?.sessionId).toMatch(UUID_V7);
    // Only the mock transport was ever used.
    expect(requests.every((url) => url.startsWith("https://posthog.example.test/"))).toBe(true);

    const before = session;
    expect(before).not.toBeNull();

    await applyRecordingConfig(null);
    expect(currentReplaySession()).toBeNull();
    expect((await sdk()).has_opted_out_capturing()).toBe(true);

    await applyRecordingConfig(CONFIG);
    await settle().catch(() => undefined);
    const after = currentReplaySession();
    // Either the SDK began a new session, or nothing is attributed; never the stopped one.
    expect(after?.sessionId).not.toBe(before?.sessionId);
  });
});
