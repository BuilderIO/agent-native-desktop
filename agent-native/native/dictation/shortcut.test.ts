import * as NodeEvents from "node:events";
import { expect, it, vi } from "vitest";
import { bindShortcut } from "./shortcut.ts";

it("registers hold events once and unregisters without leaving listeners", async () => {
  const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    request: ReturnType<typeof vi.fn>;
  };
  helper.stop = vi.fn();
  helper.request = vi.fn().mockResolvedValue(true);
  const down = vi.fn();
  const up = vi.fn();
  const report = vi.fn();
  const close = await bindShortcut(helper, { down, up }, report);
  helper.emit("hotkeyDown", "fn");
  helper.emit("hotkeyUp", "fn");
  expect(down).toHaveBeenCalledOnce();
  expect(up).toHaveBeenCalledOnce();
  await close();
  helper.emit("hotkeyDown", "fn");
  expect(down).toHaveBeenCalledOnce();
  expect(helper.request.mock.calls).toEqual([
    ["setHotkeys", { hotkeys: ["fn"] }],
    ["setHotkeys", { hotkeys: [] }],
  ]);
});

it("removes listeners if registration fails", async () => {
  const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    request: ReturnType<typeof vi.fn>;
  };
  helper.stop = vi.fn();
  helper.request = vi.fn().mockRejectedValue(new Error("denied"));
  await expect(bindShortcut(helper, { down: vi.fn(), up: vi.fn() }, vi.fn())).rejects.toThrow(
    "denied",
  );
  expect(helper.listenerCount("hotkeyDown")).toBe(0);
});

it("stops the helper if unregister cannot complete", async () => {
  const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    request: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  };
  helper.request = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error("disconnected"));
  helper.stop = vi.fn();
  const close = await bindShortcut(helper, { down: vi.fn(), up: vi.fn() }, vi.fn());
  await expect(close()).rejects.toThrow("disconnected");
  expect(helper.stop).toHaveBeenCalledOnce();
});
