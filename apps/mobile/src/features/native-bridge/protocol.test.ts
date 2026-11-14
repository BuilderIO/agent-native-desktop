import { describe, expect, it, vi } from "vite-plus/test";
import type { NativeCapabilities, NativeResponse } from "@t3tools/contracts/nativeBridge";

import { BridgeError, createNativeBridge, isHostedAppUrl } from "./protocol";

const baseUrl = "https://labs.agent-native.com/meeting-notes";
const caps: NativeCapabilities = {
  version: 1,
  platform: "ios",
  methods: [
    "getCapabilities",
    "haptics.impact",
    "device.status",
    "events.subscribe",
    "events.unsubscribe",
  ],
  capabilities: {
    audio: { supported: false, permission: "unavailable" },
    liveActivity: { supported: false, permission: "unavailable" },
    notifications: { supported: true, permission: "prompt" },
    haptics: { supported: true, permission: "granted" },
    device: { supported: true, permission: "granted" },
    lifecycle: { supported: true, permission: "granted" },
    share: { supported: false, permission: "unavailable" },
    files: { supported: false, permission: "unavailable" },
    storage: { supported: false, permission: "unavailable" },
  },
};
const message = (method = "getCapabilities", params: unknown = {}, extra = {}) =>
  JSON.stringify({
    t: "an-native",
    version: 1,
    id: "1",
    session: "secret",
    method,
    params,
    ...extra,
  });
const setup = () => {
  const send = vi.fn();
  const execute = vi.fn().mockResolvedValue({ ok: true });
  const bridge = createNativeBridge({
    baseUrl,
    session: "secret",
    adapter: { capabilities: async () => caps, execute },
    send,
  });
  return { bridge, send, execute };
};

describe("hosted native bridge", () => {
  it.each([
    [baseUrl, true],
    [baseUrl + "/session", true],
    [baseUrl + "?x=1", true],
    ["https://labs.agent-native.com/meeting-notes-evil", false],
    ["https://labs.agent-native.com/mail", false],
    ["https://labs.agent-native.com/meeting-notes%2fsecret", false],
    ["https://labs.agent-native.com.evil.test/meeting-notes", false],
    ["https://evil.test/meeting-notes", false],
    ["http://labs.agent-native.com/meeting-notes", false],
    ["https://labs.agent-native.com:444/meeting-notes", false],
    ["file:///meeting-notes", false],
    ["https://user:password@labs.agent-native.com/meeting-notes", false],
    ["nonsense", false],
  ])("gates native URL %s", (url, allowed) => expect(isHostedAppUrl(url, baseUrl)).toBe(allowed));

  it("negotiates actual build capabilities and rejects unavailable methods before native execution", async () => {
    const { bridge, send, execute } = setup();
    await bridge.handleMessage(message(), baseUrl);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "1", ok: true, value: caps }),
    );
    await bridge.handleMessage(
      message("audio.start", { sampleRate: 16000, channels: 1, chunkSeconds: 2 }, { id: "2" }),
      baseUrl,
    );
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: "UNSUPPORTED" }),
      }),
    );
    expect(execute).not.toHaveBeenCalled();
    await bridge.handleMessage(message("notifications.registerPush", {}, { id: "3" }), baseUrl);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({
        ok: false,
        error: expect.objectContaining({ code: "UNSUPPORTED" }),
      }),
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it("drops untrusted origins, stale tokens and unrelated transport messages", async () => {
    const { bridge, send, execute } = setup();
    await bridge.handleMessage(message(), "https://evil.test/meeting-notes");
    await bridge.handleMessage(message("getCapabilities", {}, { session: "forged" }), baseUrl);
    expect(await bridge.handleMessage('{"t":"an-eval","id":1}', baseUrl)).toBe(false);
    expect(await bridge.handleMessage("x".repeat(16385), baseUrl)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it("returns typed version, validation and unknown-method failures", async () => {
    const { bridge, send, execute } = setup();
    for (const [input, code] of [
      [message("getCapabilities", {}, { version: 2 }), "UNSUPPORTED_VERSION"],
      [message("haptics.impact", { style: "invalid" }), "INVALID_REQUEST"],
      [message("constructor"), "UNSUPPORTED"],
    ] as const) {
      await bridge.handleMessage(input, baseUrl);
      expect(send).toHaveBeenLastCalledWith(
        expect.objectContaining({ ok: false, error: expect.objectContaining({ code }) }),
      );
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it("deduplicates side effects and validates adapter results and errors", async () => {
    const { bridge, send, execute } = setup();
    await bridge.handleMessage(message("haptics.impact", { style: "light" }), baseUrl);
    await bridge.handleMessage(message("haptics.impact", { style: "light" }), baseUrl);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ ok: false, error: expect.objectContaining({ code: "BUSY" }) }),
    );
    execute.mockResolvedValueOnce({ wrong: true });
    await bridge.handleMessage(message("haptics.impact", { style: "light" }, { id: "2" }), baseUrl);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({ ok: false, error: expect.objectContaining({ code: "IO_ERROR" }) }),
    );
    execute.mockRejectedValueOnce(new BridgeError("PERMISSION_DENIED", "Denied"));
    await bridge.handleMessage(message("haptics.impact", { style: "light" }, { id: "3" }), baseUrl);
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({
        ok: false,
        error: { code: "PERMISSION_DENIED", message: "Denied" },
      }),
    );
  });

  it("clears subscriptions and drops responses from a document that navigated away", async () => {
    const { bridge, send, execute } = setup();
    await bridge.handleMessage(message("events.subscribe", { capability: "lifecycle" }), baseUrl);
    bridge.emit({ capability: "lifecycle", value: { appState: "background" } });
    expect(send).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: { capability: "lifecycle", value: { appState: "background" } },
      }),
    );
    const deferred = Promise.withResolvers<NativeResponse>();
    execute.mockReturnValueOnce(deferred.promise);
    const pending = bridge.handleMessage(
      message("haptics.impact", { style: "light" }, { id: "2" }),
      baseUrl,
    );
    bridge.reset();
    send.mockClear();
    deferred.resolve({ t: "an-native", version: 1, id: "2", ok: true, value: {} });
    await pending;
    bridge.emit({ capability: "lifecycle", value: { appState: "active" } });
    expect(send).not.toHaveBeenCalled();
    bridge.dispose();
    expect(await bridge.handleMessage(message(), baseUrl)).toBe(false);
    bridge.activate();
    await bridge.handleMessage(message(), baseUrl);
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ ok: true, value: caps }));
  });
});
