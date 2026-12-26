import * as NodeEvents from "node:events";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createPhotoCutout, photoCutoutExecutable } from "./PhotoCutout.ts";

const request = {
  type: "cutout",
  action: "run",
  id: "frame-1",
  width: 2,
  height: 1,
  rgba: new ArrayBuffer(8),
} as const;

function fixture() {
  const owner = Object.assign(new NodeEvents.EventEmitter(), { id: 1, isDestroyed: () => false });
  const child = Object.assign(new NodeEvents.EventEmitter(), {
    pid: 123,
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
    stdin: Object.assign(new NodeEvents.EventEmitter(), { end: vi.fn(), destroy: vi.fn() }),
    stdout: Object.assign(new NodeEvents.EventEmitter(), { destroy: vi.fn() }),
  });
  type Start = NonNullable<Parameters<typeof createPhotoCutout>[1]>;
  const start = vi.fn(() => child as unknown as ReturnType<Start>);
  const host = createPhotoCutout("/bundle/native/agent-native-cutout", start);
  const handle = (data: unknown) => host.handle(data, owner as unknown as Electron.WebContents);
  return { handle, host, start, child, owner };
}

afterEach(() => {
  vi.useRealTimers();
});

it("accepts only the bundled operation and a tightly packed, bounded RGBA image", async () => {
  const { handle, start } = fixture();
  for (const change of [
    { type: "run" },
    { action: "exec" },
    { command: "test" },
    { path: "untrusted" },
    { id: "a/b" },
    { id: "a".repeat(65) },
    { width: NaN },
    { width: 1.5 },
    { width: 0 },
    { width: -1 },
    { width: 8193, rgba: new ArrayBuffer(8193 * 4) },
    { width: 8192, height: 8192 },
    { rgba: new ArrayBuffer(7) },
    { rgba: new ArrayBuffer(9) },
    { rgba: new Uint8Array(8) },
  ])
    expect(await handle({ ...request, ...change })).toEqual({ error: "invalid_image" });
  expect(start).not.toHaveBeenCalled();
});

it("reports unsupported platforms, development builds and missing helpers as unavailable", async () => {
  const mac = { platform: "darwin", isPackaged: true, resourcesPath: "/absent" } as const;
  expect(photoCutoutExecutable(mac, "22.6.0")).toBeUndefined();
  expect(photoCutoutExecutable({ ...mac, platform: "win32" }, "23")).toBeUndefined();
  expect(photoCutoutExecutable({ ...mac, isPackaged: false }, "23")).toBeUndefined();
  expect(photoCutoutExecutable(mac, "23")).toBeUndefined();
  const host = createPhotoCutout(undefined);
  const owner = {} as Electron.WebContents;
  expect(await host.handle({ type: "cutout", action: "status", id: "s" }, owner)).toMatchObject({
    available: false,
  });
  expect(await host.handle(request, owner)).toEqual({ error: "unavailable" });
});

it("limits concurrency and returns only an exact successful mask", async () => {
  const { handle, child, owner, start, host } = fixture();
  const result = handle(request);
  expect(start).toHaveBeenCalledWith("/bundle/native/agent-native-cutout", 2, 1);
  expect(child.stdin.end).toHaveBeenCalledWith(new Uint8Array(request.rgba));
  expect(await handle({ ...request, id: "second" })).toEqual({ error: "busy" });
  const cancel = { type: "cutout", action: "cancel", id: request.id };
  await host.handle(cancel, {} as Electron.WebContents);
  await handle({ ...cancel, id: "other" });
  expect(child.kill).not.toHaveBeenCalled();
  child.stdout.emit("data", Uint8Array.of(0));
  child.stdout.emit("data", Uint8Array.of(192));
  child.emit("close", 0);
  expect(await result).toEqual({ mask: Uint8Array.of(0, 192).buffer });
  expect(owner.eventNames()).toEqual([]);
});

it.each(["cancel", "destroyed", "render-process-gone", "did-start-navigation", "timeout", "close"])(
  "ends the helper on %s and drops late output",
  async (reason) => {
    vi.useFakeTimers();
    const { handle, child, owner, host } = fixture();
    const result = handle(request);
    if (reason === "cancel") await handle({ type: "cutout", action: "cancel", id: request.id });
    else if (reason === "timeout") vi.advanceTimersByTime(20_000);
    else if (reason === "close") host.close();
    else owner.emit(reason, { isMainFrame: true, isSameDocument: false });
    expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
    child.stdout.emit("data", Uint8Array.of(10, 20));
    child.emit("close", 0);
    expect(await result).toEqual({ error: reason === "timeout" ? "timeout" : "cancelled" });
    expect(owner.eventNames()).toEqual([]);
  },
);

it("stops reading excess data immediately, rejects truncation and rejects failed exits", async () => {
  for (const [length, code] of [
    [3, 0],
    [1, 0],
    [2, 1],
  ] as const) {
    const { handle, child } = fixture();
    const result = handle(request);
    child.stdout.emit("data", new Uint8Array(length));
    if (length > 2) {
      expect(child.kill).toHaveBeenCalledWith("SIGKILL");
      expect(child.stdout.destroy).toHaveBeenCalledOnce();
    }
    child.emit("close", code);
    expect(await result).toEqual({ error: "failed" });
  }
});

it("ignores subframes and same-document navigation until the main document leaves", async () => {
  const { handle, owner, child } = fixture();
  const result = handle(request);
  owner.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
  owner.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  expect(child.kill).not.toHaveBeenCalled();
  owner.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  expect(await result).toEqual({ error: "cancelled" });
  expect(owner.eventNames()).toEqual([]);
});

it.each(["error", "cancel"])(
  "allows retry before close after %s and ignores late close",
  async (reason) => {
    const { handle, owner, child, start } = fixture();
    const next = fixture().child;
    const first = handle(request);
    if (reason === "error") {
      Object.assign(child, { pid: undefined });
      child.emit("error", new Error("missing executable"));
      expect(child.kill).not.toHaveBeenCalled();
    } else await handle({ type: "cutout", action: "cancel", id: request.id });
    expect(await first).toEqual({ error: reason === "error" ? "failed" : "cancelled" });
    expect(owner.eventNames()).toEqual([]);
    start.mockReturnValueOnce(next as unknown as ReturnType<typeof start>);
    const retry = handle(request);
    child.emit("close", 1);
    expect(await handle(request)).toEqual({ error: "busy" });
    next.stdout.emit("data", Uint8Array.of(5, 10));
    next.emit("close", 0);
    expect(await retry).toEqual({ mask: Uint8Array.of(5, 10).buffer });
    expect(owner.eventNames()).toEqual([]);
  },
);
