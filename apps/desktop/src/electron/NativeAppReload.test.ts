// oxlint-disable effecttsgo/node-builtin-import -- The reload preference file is real disk state.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createNativeAppReload, type NativeReloadAdapter } from "./NativeAppReload.ts";

let dir: string;
beforeEach(async () => {
  dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-reload-"));
});
afterEach(async () => {
  await NodeFSP.rm(dir, { recursive: true, force: true });
});

function setup(options: { quits?: boolean; exits?: boolean } = {}) {
  const app = { pid: 100 as number | undefined, fingerprint: "a" };
  const adapter: NativeReloadAdapter = {
    runningPid: async () => app.pid,
    fingerprint: async () => app.fingerprint,
    launch: vi.fn(async () => {
      app.pid = 200;
    }),
  };
  const requestQuit = vi.fn(async (pid: number) => {
    if (options.quits === false) return false;
    if (options.exits !== false) app.pid = undefined;
    return pid === 100;
  });
  const reload = createNativeAppReload({
    filePath: NodePath.join(dir, "native-reload.json"),
    adapters: new Map([["zed", adapter]]),
    requestQuit,
    isAlive: (pid) => app.pid === pid,
    quitTimeoutMs: 20,
    pollMs: 5,
  });
  return { app, adapter, requestQuit, reload };
}

it("is not pending for the process it first sees, and pending once its inputs change", async () => {
  const { app, reload } = setup();
  expect(await reload.status("zed")).toMatchObject({ running: true, changesPending: false });
  app.fingerprint = "b";
  expect(await reload.status("zed")).toMatchObject({
    running: true,
    changesPending: true,
    changeToken: "b",
  });
});

it("reports a closed app as neither running nor pending", async () => {
  const { app, reload } = setup();
  app.pid = undefined;
  expect(await reload.status("zed")).toEqual({
    running: false,
    changesPending: false,
    autoReload: false,
    changeToken: null,
    applyMode: "restart",
  });
});

it("asks only the isolated process to quit, relaunches, and clears the pending change", async () => {
  const { app, adapter, requestQuit, reload } = setup();
  await reload.status("zed");
  app.fingerprint = "b";
  const result = await reload.reload("zed");
  expect(requestQuit).toHaveBeenCalledExactlyOnceWith(100);
  expect(adapter.launch).toHaveBeenCalledOnce();
  expect(result).toMatchObject({ reload: "reloaded", running: true, changesPending: false });
});

it("leaves a running app alone when it keeps its save sheet open", async () => {
  const { app, adapter, reload } = setup({ exits: false });
  await reload.status("zed");
  app.fingerprint = "b";
  const result = await reload.reload("zed");
  expect(adapter.launch).not.toHaveBeenCalled();
  expect(app.pid).toBe(100);
  expect(result).toMatchObject({ reload: "blocked", changesPending: true, changeToken: "b" });
});

it("does not quit or relaunch when the process cannot be asked politely", async () => {
  const { adapter, reload } = setup({ quits: false });
  expect(await reload.reload("zed")).toMatchObject({ reload: "blocked" });
  expect(adapter.launch).not.toHaveBeenCalled();
});

it("opens an app that is not running without quitting anything", async () => {
  const { app, adapter, requestQuit, reload } = setup();
  app.pid = undefined;
  expect(await reload.reload("zed")).toMatchObject({ reload: "opened", running: true });
  expect(requestQuit).not.toHaveBeenCalled();
  expect(adapter.launch).toHaveBeenCalledOnce();
});

it("keeps auto-reload per app and off until asked", async () => {
  const { reload } = setup();
  expect((await reload.status("zed")).autoReload).toBe(false);
  expect((await reload.setAutoReload("zed", true)).autoReload).toBe(true);
  expect((await reload.status("zed")).autoReload).toBe(true);
  expect((await reload.setAutoReload("zed", false)).autoReload).toBe(false);
});

it("rejects an app it does not manage", async () => {
  const { reload } = setup();
  await expect(reload.reload("notes")).rejects.toThrow("supported native app");
});

function terminal(apply?: NativeReloadAdapter["apply"]) {
  const app = { pid: 100 as number | undefined, fingerprint: "a" };
  const adapter: NativeReloadAdapter = {
    runningPid: async () => app.pid,
    fingerprint: async () => app.fingerprint,
    launch: vi.fn(async () => {
      app.pid = 200;
    }),
    canQuit: false,
    ...(apply ? { apply } : {}),
  };
  const requestQuit = vi.fn(async () => true);
  const reload = createNativeAppReload({
    filePath: NodePath.join(dir, "native-reload.json"),
    adapters: new Map([["ghostty", adapter]]),
    requestQuit,
    isAlive: (pid) => app.pid === pid,
    quitTimeoutMs: 20,
    pollMs: 5,
  });
  return { app, adapter, requestQuit, reload };
}

it("never quits or relaunches an app that cannot be quit, and leaves the change pending", async () => {
  const { app, adapter, requestQuit, reload } = terminal();
  expect((await reload.status("ghostty")).applyMode).toBe("manual");
  app.fingerprint = "b";
  const result = await reload.reload("ghostty");
  expect(requestQuit).not.toHaveBeenCalled();
  expect(adapter.launch).not.toHaveBeenCalled();
  expect(app.pid).toBe(100);
  expect(result).toMatchObject({ reload: "pending", changesPending: true, changeToken: "b" });
});

it("applies in place without quitting, and keeps a change made while it applied pending", async () => {
  const apply = vi.fn(async () => {
    app.fingerprint = "c";
    return "applied" as const;
  });
  const { app, adapter, requestQuit, reload } = terminal(apply);
  await reload.status("ghostty");
  app.fingerprint = "b";
  const result = await reload.reload("ghostty");
  expect(apply).toHaveBeenCalledExactlyOnceWith(100, { background: false });
  expect(requestQuit).not.toHaveBeenCalled();
  expect(adapter.launch).not.toHaveBeenCalled();
  expect(result).toMatchObject({ reload: "applied", changesPending: true, changeToken: "c" });
});

it("clears the pending change after an in-place apply nothing raced", async () => {
  const { app, reload } = terminal(async () => "applied");
  await reload.status("ghostty");
  app.fingerprint = "b";
  expect(await reload.reload("ghostty")).toMatchObject({
    reload: "applied",
    changesPending: false,
    applyMode: "in-place",
  });
});

it("reports pending, not applied, when the in-place apply cannot be verified", async () => {
  const { app, requestQuit, reload } = terminal(async () => "unverified");
  await reload.status("ghostty");
  app.fingerprint = "b";
  const result = await reload.reload("ghostty", undefined, { background: true });
  expect(requestQuit).not.toHaveBeenCalled();
  expect(result).toMatchObject({ reload: "pending", changesPending: true });
});

it("tells the adapter when nobody asked, so it can stay silent", async () => {
  const apply = vi.fn(async () => "unverified" as const);
  const { reload } = terminal(apply);
  await reload.reload("ghostty", undefined, { background: true });
  expect(apply).toHaveBeenCalledWith(100, { background: true });
});

it("does not report an app as opened when launching left nothing running", async () => {
  const { app, adapter, reload } = setup();
  app.pid = undefined;
  vi.mocked(adapter.launch).mockImplementation(async () => {});
  expect(await reload.reload("zed")).toMatchObject({ reload: "blocked", running: false });
});

it("keeps one app's baseline when another app writes at the same time", async () => {
  const a = { pid: 1, fingerprint: "a1" };
  const b = { pid: 2, fingerprint: "b1" };
  const adapter = (app: typeof a): NativeReloadAdapter => ({
    runningPid: async () => app.pid,
    fingerprint: async () => app.fingerprint,
    launch: async () => {},
  });
  const reload = createNativeAppReload({
    filePath: NodePath.join(dir, "native-reload.json"),
    adapters: new Map([
      ["zed", adapter(a)],
      ["ghostty", adapter(b)],
    ]),
  });
  await Promise.all([reload.status("zed"), reload.status("ghostty")]);
  a.fingerprint = "a2";
  b.fingerprint = "b2";
  expect(await reload.status("zed")).toMatchObject({ changesPending: true, changeToken: "a2" });
  expect(await reload.status("ghostty")).toMatchObject({ changesPending: true, changeToken: "b2" });
});
