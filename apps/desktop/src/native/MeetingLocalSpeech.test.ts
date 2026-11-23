import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const connected = vi.hoisted(() => [] as string[]);
vi.mock("@agent-native/native/meeting-desktop-electron", () => ({
  connectLocalSpeech: async (url: string) => {
    connected.push(url);
    return { close() {} };
  },
}));

import { createMeetingLocalSpeech } from "./MeetingLocalSpeech.ts";

const streamingModel = {
  id: "handy-computer/parakeet-unified-en-0.6b-gguf",
  name: "Parakeet",
  description: "",
  size: 1,
  languages: ["en"],
  accuracy: 1,
  speed: 1,
  recommended: true,
  supportsStreaming: true,
  supportsLanguageDetection: false,
  supportsTranslation: false,
  active: true,
  state: "installed",
};

afterEach(() => {
  connected.length = 0;
  vi.unstubAllGlobals();
});

describe("createMeetingLocalSpeech", () => {
  it("connects with a media ticket whose expiry arrives as a JSON string", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: URL) =>
        Response.json(
          url.pathname === "/api/voice/models"
            ? { models: [streamingModel] }
            : { ticket: "media-ticket", expiresAt: "2026-11-24T00:05:00.000Z" },
        ),
      ),
    );
    const open = createMeetingLocalSpeech(async () => ({
      httpBaseUrl: new URL("http://127.0.0.1:3773"),
      token: "bearer",
    }));
    await expect(open({} as never)).resolves.toBeDefined();
    expect(connected).toHaveLength(1);
    expect(new URL(connected[0]!).searchParams.get("wsTicket")).toBe("media-ticket");
  });
});
