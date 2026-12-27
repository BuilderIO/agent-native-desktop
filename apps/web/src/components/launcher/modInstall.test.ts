import { EnvironmentId, ThreadId, type AppControlRequest } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { claimModTool, runModInstall, startModInstall } from "./modInstall";

vi.mock("~/launcherThreadTabs", () => ({ threadSelection: { current: null } }));
const chat = vi.hoisted(() => ({
  isInstallThread: () => true,
  sessionForThread: vi.fn(),
  startAppInstall: vi.fn(),
  claimInstallMod: vi.fn(),
}));
vi.mock("./installSession", () => chat);
const router = {} as AnyRouter;
const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("chat") };
function request(id: string): AppControlRequest {
  return { operation: "appControl", action: "installMod", app: "t3", mods: [id] };
}

function session() {
  const controller = new AbortController();
  const turn = Promise.withResolvers<boolean>();
  const handle = {
    thread: Promise.resolve(thread),
    run: vi.fn(() => turn.promise),
    finish: vi.fn(),
    signal: controller.signal,
  };
  chat.startAppInstall.mockReturnValueOnce(handle);
  return { ...handle, controller, turn };
}

it("waits for a real scoped tool call after reconnect and consumes only the selected item once", async () => {
  const first = session();
  const second = session();
  const write = vi.fn(async () => true);
  const a = runModInstall("t3", "a", "A", router, write);
  const b = runModInstall("t3", "b", "B", router, write);
  await second.thread;
  expect(first.run).toHaveBeenCalledOnce();
  expect(second.run).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
  chat.claimInstallMod.mockReturnValue(false);
  await claimModTool(thread, request("a"));
  first.controller.abort();
  first.turn.resolve(false);
  expect(await a).toBe(false);
  expect(first.finish).toHaveBeenCalledWith("cancelled");
  chat.claimInstallMod.mockReturnValue(true);
  await claimModTool(thread, request("a"));
  await claimModTool({ ...thread, environmentId: EnvironmentId.make("other") }, request("b"));
  await claimModTool({ ...thread, threadId: ThreadId.make("other") }, request("b"));
  await claimModTool(thread, { ...request("b"), app: "other" });
  await claimModTool(thread, { ...request("b"), mods: ["b", "a"] });
  expect(write).not.toHaveBeenCalled();
  expect(await claimModTool(thread, request("b"))).toMatchObject({ status: "ok" });
  await claimModTool(thread, request("b"));
  second.turn.resolve(true);
  expect(await b).toBe(true);
  expect(second.finish).toHaveBeenCalledWith("installed");
  await claimModTool(thread, request("b"));
  expect(write).toHaveBeenCalledOnce();
});

it("keeps a claimed build alive when the tool times out and chat finishes first", async () => {
  const item = session();
  const started = Promise.withResolvers<void>();
  const built = Promise.withResolvers<"reload">();
  const work = runModInstall("t3", "slow", "Slow", router, async () => {
    started.resolve();
    return built.promise;
  });
  await item.thread;
  chat.claimInstallMod.mockReturnValue(true);
  const tool = claimModTool(thread, request("slow"));
  await started.promise;
  item.turn.resolve(true);
  await item.turn.promise;
  expect(item.signal.aborted).toBe(false);
  expect(item.finish).not.toHaveBeenCalled();
  built.resolve("reload");
  expect(await work).toBe(true);
  expect(await tool).toMatchObject({ status: "ok" });
  expect(item.finish).toHaveBeenCalledWith("reload");
});
it("does not treat a successful turn as an installation receipt", async () => {
  const item = session();
  const apply = vi.fn(async () => true);
  const work = runModInstall("t3", "c", "C", router, apply);
  item.turn.resolve(true);
  expect(await work).toBe(false);
  expect(item.finish).toHaveBeenCalledWith("unverified");
  await claimModTool(thread, request("c"));
  expect(apply).not.toHaveBeenCalled();
});

it("withdraws a queued selection on external cancellation before the tool can claim it", async () => {
  const item = session();
  const cancel = new AbortController();
  const selection = startModInstall("t3", "d", "D", router, { signal: cancel.signal });
  await selection.thread;
  cancel.abort();
  expect(await selection.claimed).toBeUndefined();
  expect(await claimModTool(thread, request("d"))).toMatchObject({ status: "unavailable" });
  selection.finish("cancelled");
  item.turn.resolve(false);
  expect(item.finish).toHaveBeenCalledWith("cancelled");
});

it("withdraws a claimed tool on Stop without allowing a delayed write or a second claim", async () => {
  const item = session();
  chat.claimInstallMod.mockReturnValue(true);
  const entered = Promise.withResolvers<void>();
  const permission = Promise.withResolvers<void>();
  const save = vi.fn();
  const work = runModInstall("t3", "held", "Held", router, async (signal) => {
    entered.resolve();
    await permission.promise;
    signal.throwIfAborted();
    save();
    return true;
  });
  await item.thread;
  const response = claimModTool(thread, request("held"));
  await entered.promise;
  item.controller.abort();
  expect(await response).toMatchObject({ status: "unavailable" });
  expect(await claimModTool(thread, request("held"))).toMatchObject({ status: "unavailable" });
  permission.resolve();
  item.turn.resolve(false);
  expect(await work).toBe(false);
  expect(save).not.toHaveBeenCalled();
  expect(item.finish).toHaveBeenCalledWith("cancelled");
});

it("never credits a late success to a stopped tool", async () => {
  const item = session();
  chat.claimInstallMod.mockReturnValue(true);
  const started = Promise.withResolvers<void>();
  const late = Promise.withResolvers<boolean>();
  const work = runModInstall("t3", "late", "Late", router, async () => {
    started.resolve();
    return late.promise;
  });
  await item.thread;
  const result = claimModTool(thread, request("late"));
  await started.promise;
  item.controller.abort();
  late.resolve(true);
  item.turn.resolve(false);
  expect(await result).toMatchObject({ status: "unavailable" });
  expect(await work).toBe(false);
  expect(item.finish).toHaveBeenCalledWith("cancelled");
});

it("returns a saved-only receipt and finishes with Reopen when the live guest stayed on its old edition", async () => {
  const item = session();
  chat.claimInstallMod.mockReturnValue(true);
  const apply = vi.fn(async () => "reload" as const);
  const work = runModInstall("t3", "pending", "Pending", router, apply);
  await item.thread;
  expect(await claimModTool(thread, request("pending"))).toMatchObject({
    status: "ok",
    message: expect.stringMatching(/not active.*Reopen/),
  });
  item.turn.resolve(true);
  expect(await work).toBe(true);
  expect(item.finish).toHaveBeenCalledExactlyOnceWith("reload");
  expect(await claimModTool(thread, request("pending"))).toMatchObject({ status: "unavailable" });
  expect(apply).toHaveBeenCalledOnce();
});

it("keeps a cancelled target out of a grouped claim even when it has been selected again", async () => {
  const a = session();
  const b = session();
  const retry = session();
  const original = startModInstall("t3", "first", "First", router);
  const sibling = startModInstall("t3", "second", "Second", router);
  await sibling.thread;
  a.controller.abort();
  const repeated = startModInstall("t3", "first", "First", router);
  await repeated.thread;
  const members = [a, b];
  chat.sessionForThread.mockReturnValue({ active: { members } });
  chat.claimInstallMod.mockReturnValue(true);
  const input = { ...request("first"), mods: ["first", "second"] };
  const claim = claimModTool(thread, input);
  (await sibling.claimed)!("ok", "Second verified");
  expect(await claim).toEqual({
    status: "unavailable",
    message: "first: This installation is no longer pending.\nsecond: Second verified",
  });
  expect(await original.claimed).toBeUndefined();
  expect(await claimModTool(thread, input)).toMatchObject({ status: "unavailable" });
  chat.sessionForThread.mockReset();
  const next = claimModTool(thread, request("first"));
  (await repeated.claimed)!("ok", "Retry verified");
  expect(await next).toMatchObject({ status: "ok", message: "Retry verified" });
  a.turn.resolve(false);
  b.turn.resolve(true);
  retry.turn.resolve(true);
  original.finish("cancelled");
  sibling.finish("installed");
  repeated.finish("installed");
});

it("drains a grouped tool for a repair while another receipt is still outstanding", async () => {
  const a = session();
  const b = session();
  const first = startModInstall("t3", "x", "X", router);
  const next = startModInstall("t3", "y", "Y", router);
  await next.thread;
  chat.sessionForThread.mockReturnValue({ active: { members: [a, b] } });
  chat.claimInstallMod.mockReturnValue(true);
  const input = { ...request("x"), mods: ["x", "y"] };
  expect(await claimModTool(thread, { ...input, mods: ["y", "x"] })).toMatchObject({
    status: "unavailable",
  });
  const claim = claimModTool(thread, input);
  (await first.claimed)!("busy", "Repair needed");
  expect(await claim).toEqual({ status: "busy", message: "Repair needed" });
  (await next.claimed)!("ok", "Y verified");
  a.turn.resolve(true);
  b.turn.resolve(true);
  first.finish("unverified");
  next.finish("installed");
  chat.sessionForThread.mockReset();
});

it("releases the claimed tool before a same-chat repair without reporting an install", async () => {
  const item = session();
  chat.claimInstallMod.mockReturnValue(true);
  const mod = startModInstall("t3", "fix", "Fix", router, { sourceMod: true });
  await mod.thread;
  const response = claimModTool(thread, request("fix"));
  await mod.claimed;
  const drained = mod.continueInChat();
  expect(await response).toMatchObject({
    status: "busy",
    message: expect.stringMatching(/End this turn.*Do not poll/),
  });
  expect(item.finish).not.toHaveBeenCalled();
  item.turn.resolve(true);
  expect(await drained).toBe(true);
  mod.finish("unverified");
  expect(item.finish).toHaveBeenCalledExactlyOnceWith("unverified");
  expect(await claimModTool(thread, request("fix"))).toMatchObject({ status: "unavailable" });
});
