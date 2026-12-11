import { describe, expect, it, vi } from "vite-plus/test";

import { nativeLabsOff, readNativeLabs } from "./NativeLabs.ts";

const sessionAnswering = (response: Response | Error) => ({
  fetch: vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  }),
});

describe("readNativeLabs", () => {
  it("keeps meeting notes and dictation off when the labs only carry their defaults", async () => {
    const session = sessionAnswering(
      Response.json({
        "clips.meetings": { enabled: false, source: "default", mixed: false },
        "clips.wisprflow": { enabled: true, source: "default", mixed: false },
      }),
    );
    await expect(readNativeLabs(session, "https://labs.example/clips/")).resolves.toEqual(
      nativeLabsOff,
    );
    expect(session.fetch).toHaveBeenCalledWith(
      "https://labs.example/clips/_agent-native/actions/get-lab-states",
      { credentials: "include", redirect: "error" },
    );
  });

  it("turns each feature on only for an explicit choice", async () => {
    const session = sessionAnswering(
      Response.json({
        "clips.meetings": { enabled: true, source: "choice", mixed: false },
        "clips.wisprflow": { enabled: false, source: "choice", mixed: false },
      }),
    );
    await expect(readNativeLabs(session, "https://labs.example")).resolves.toEqual({
      meetings: true,
      voice: false,
    });
    const all = sessionAnswering(
      Response.json({
        result: {
          "clips.meetings": { enabled: true, source: "all" },
          "clips.wisprflow": { enabled: true, source: "choice" },
        },
      }),
    );
    await expect(readNativeLabs(all, "https://labs.example")).resolves.toEqual({
      meetings: true,
      voice: true,
    });
  });

  it.each([
    ["signed out", new Response(null, { status: 401 })],
    ["an unreadable answer", new Response("nope", { status: 200 })],
    ["a lab error", Response.json({ "clips.meetings": { error: "legacy-unavailable" } })],
    ["a network failure", new Error("offline")],
  ])("fails closed on %s", async (_name, response) => {
    await expect(
      readNativeLabs(sessionAnswering(response), "https://labs.example"),
    ).resolves.toEqual(nativeLabsOff);
  });
});
