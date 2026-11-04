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

it("routes supported shortcut events and removes its listener on close", async () => {
  const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    request: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  };
  helper.request = vi.fn().mockResolvedValue(true);
  helper.stop = vi.fn();
  const handsFree = vi.fn();
  const cancel = vi.fn();
  const pasteLast = vi.fn();
  const close = await bindShortcut(
    helper,
    { down: vi.fn(), up: vi.fn(), handsFree, cancel, pasteLast },
    vi.fn(),
  );
  helper.emit("shortcut", { action: "hands-free", phase: "down" });
  helper.emit("shortcut", { action: "dismiss", phase: "down" });
  helper.emit("shortcut", { action: "paste-last", phase: "down" });
  helper.emit("shortcut", { action: "lens", phase: "down" });
  expect(handsFree).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledOnce();
  expect(pasteLast).toHaveBeenCalledOnce();
  await close();
  helper.emit("shortcut", { action: "hands-free", phase: "down" });
  expect(handsFree).toHaveBeenCalledOnce();
  expect(helper.listenerCount("shortcut")).toBe(0);
});

it("ignores shortcuts without a supplied action and reports action errors", async () => {
  const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    request: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  };
  helper.request = vi.fn().mockResolvedValue(true);
  helper.stop = vi.fn();
  const report = vi.fn();
  const close = await bindShortcut(
    helper,
    {
      down: vi.fn(),
      up: vi.fn(),
      handsFree: () => {
        throw new Error("failed");
      },
    },
    report,
  );
  helper.emit("shortcut", { action: "paste-last", phase: "down" });
  helper.emit("shortcut", { action: "hands-free", phase: "down" });
  expect(report).toHaveBeenCalledOnce();
  await close();
});

it("registers the chosen hold chord and ignores another chord", async () => {
  const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    request: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  };
  helper.request = vi.fn().mockResolvedValue(true);
  helper.stop = vi.fn();
  const down = vi.fn();
  const up = vi.fn();
  const close = await bindShortcut(helper, { down, up }, vi.fn(), "control+space");
  expect(helper.request).toHaveBeenCalledWith("setHotkeys", { hotkeys: ["control+space"] });
  helper.emit("hotkeyDown", "fn");
  helper.emit("hotkeyUp", "fn");
  expect(down).not.toHaveBeenCalled();
  expect(up).not.toHaveBeenCalled();
  helper.emit("hotkeyDown", "control+space");
  helper.emit("hotkeyUp", "control+space");
  expect(down).toHaveBeenCalledOnce();
  expect(up).toHaveBeenCalledOnce();
  await close();
});

it("honors a changed shortcut getter and ignores the previous chord", async () => {
  const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    request: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  };
  helper.request = vi.fn(async () => true);
  helper.stop = vi.fn();
  let shortcut: "fn" | "control+space" = "fn";
  const down = vi.fn();
  const close = await bindShortcut(helper, { down, up: vi.fn() }, vi.fn(), () => shortcut);
  helper.emit("hotkeyDown", "fn");
  shortcut = "control+space";
  helper.emit("hotkeyDown", "fn");
  helper.emit("hotkeyDown", "control+space");
  expect(down).toHaveBeenCalledTimes(2);
  await close();
});
