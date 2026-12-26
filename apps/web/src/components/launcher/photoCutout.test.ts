import type { CutoutReply, CutoutRequest } from "@agent-native/shell/photoCutout";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { attachPhotoCutout } from "./photoCutout";

const url = "t3code://photocraft.artcraft.invalid/";
const image = () =>
  ({
    type: "cutout",
    id: "job",
    action: "run",
    width: 2,
    height: 1,
    rgba: new ArrayBuffer(8),
  }) as const;

function setup(handle: (input: CutoutRequest) => Promise<CutoutReply>, origin = url) {
  vi.stubGlobal("window", { location: { protocol: "t3code:" } });
  const { port1, port2 } = new MessageChannel();
  const lifetime = new AbortController();
  const active = vi.fn(() => true);
  const invoke = vi.fn(handle);
  attachPhotoCutout(port1, origin, lifetime.signal, active, invoke);
  port1.start();
  port2.start();
  function send(data: unknown, transfer: Transferable[] = []) {
    const result = new Promise<unknown>((resolve) => {
      port2.addEventListener("message", (event) => resolve(event.data), { once: true });
    });
    port2.postMessage(data, transfer);
    return result;
  }
  function close() {
    lifetime.abort();
    port1.close();
    port2.close();
  }
  return { active, invoke, send, close, port1, port2, lifetime };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("ignores a lookalike editor and rejects extra fields before IPC", async () => {
  const wrong = setup(async () => ({ error: "failed" }), url + "untrusted");
  try {
    const delivered = new Promise<void>((resolve) => {
      wrong.port1.addEventListener("message", () => resolve(), { once: true });
    });
    wrong.port2.postMessage(image());
    await delivered;
    expect(wrong.invoke).not.toHaveBeenCalled();
  } finally {
    wrong.close();
  }
  const tab = setup(async () => ({ error: "failed" }));
  try {
    expect(await tab.send({ ...image(), helper: "custom" })).toMatchObject({
      error: "invalid_image",
    });
    tab.active.mockReturnValue(false);
    expect(await tab.send(image())).toMatchObject({ error: "unavailable" });
    expect(tab.invoke).not.toHaveBeenCalled();
  } finally {
    tab.close();
  }
});

it("transfers a mask with its guest id and rejects the wrong byte count", async () => {
  const tab = setup(async () => ({ mask: Uint8Array.of(20, 128).buffer }));
  try {
    const picture = image();
    const reply = await tab.send(picture, [picture.rgba]);
    expect(picture.rgba.byteLength).toBe(0);
    expect(reply).toEqual({ type: "cutoutResult", id: "job", mask: Uint8Array.of(20, 128).buffer });
    expect(tab.invoke.mock.calls[0]?.[0].id).not.toBe("job");
    tab.invoke.mockResolvedValueOnce({ mask: new ArrayBuffer(3) });
    expect(await tab.send(image())).toMatchObject({ error: "failed" });
  } finally {
    tab.close();
  }
});

it.each(["tab close", "Escape"])("cancels a pending operation on %s", async (reason) => {
  const started = Promise.withResolvers<string>();
  const pending = Promise.withResolvers<CutoutReply>();
  const tab = setup(async (input) => {
    if (input.action === "cancel") return { error: "cancelled" };
    started.resolve(input.id);
    return pending.promise;
  });
  try {
    tab.port2.postMessage(image());
    const id = await started.promise;
    if (reason === "tab close") tab.lifetime.abort();
    else {
      const cancelled = await tab.send({ type: "cutout", action: "cancel", id: "job" });
      expect(cancelled).toMatchObject({ error: "cancelled" });
    }
    expect(tab.invoke).toHaveBeenLastCalledWith({ type: "cutout", action: "cancel", id });
    pending.resolve({ mask: new ArrayBuffer(2) });
    await pending.promise;
    expect(tab.invoke).toHaveBeenCalledTimes(2);
  } finally {
    tab.close();
  }
});

it("returns the original tab's mask after a tab switch", async () => {
  const tab = setup(async () => ({ mask: Uint8Array.of(20, 128).buffer }));
  try {
    tab.active.mockReturnValueOnce(true).mockReturnValue(false);
    expect(await tab.send(image())).toEqual({
      type: "cutoutResult",
      id: "job",
      mask: Uint8Array.of(20, 128).buffer,
    });
  } finally {
    tab.close();
  }
});
