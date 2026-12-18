import { expect, it, vi } from "vite-plus/test";
import type { ScopedThreadRef } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import {
  hasBackgroundAction,
  manageInstalledApp,
  openBackgroundAction,
  registerReviewedModUpdate,
  runBackgroundAction,
} from "./backgroundAction";

const fake = vi.hoisted(() => ({
  environment: "local",
  model: true,
  counter: 0,
  send: vi.fn(),
  open: vi.fn(),
  deleted: false,
  runs: new Map<string, { userMessageId: string; status: string }>(),
}));
vi.mock("~/state/environments", () => ({ readPrimaryEnvironmentId: () => fake.environment }));
vi.mock("~/state/entities", () => ({
  readThreadShell: () => ({ source: {}, deletedAt: fake.deleted ? "now" : null }),
}));
vi.mock("~/state/server", () => ({ environmentServerConfigsAtom: "server" }));
vi.mock("~/state/threads", () => ({
  environmentThreadDetails: { quietThreadAtom: (ref: ScopedThreadRef) => ref.threadId },
}));
vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: (atom: string) =>
      atom === "server"
        ? new Map([[fake.environment, { settings: {} }]])
        : { projection: { runs: [fake.runs.get(atom)] } },
  },
}));
vi.mock("~/state/waitForAtomValue", () => ({ waitForAtomValue: async () => true }));
vi.mock("./modJobGateway", () => ({
  modJobGateway: {
    createThread: async (_title: string, origin: unknown) => {
      expect(origin).toBeNull();
      return { environmentId: fake.environment, threadId: "job-" + ++fake.counter };
    },
    sendTurn: async (
      ref: ScopedThreadRef,
      text: string,
      _context: unknown,
      options: { messageId: string } | undefined,
    ) => {
      if (options)
        fake.runs.set(ref.threadId, { userMessageId: options.messageId, status: "running" });
      await fake.send(ref, text);
    },
  },
}));
vi.mock("./sourceAgent", () => ({
  choices: () => (fake.model ? [{ selection: { instanceId: "local", model: "test" } }] : []),
}));
vi.mock("./modAppChat", () => ({ openModChat: fake.open }));
const router = {} as AnyRouter;
const update = (ref: ScopedThreadRef, app: string) =>
  manageInstalledApp(
    ref,
    { operation: "manageApp", target: "installed", app, action: "update" },
    false,
  );
const ok = { status: "ok", message: "Verified." } as const;
it("isolates simultaneous app actions and retains only a locator after the initiating run", async () => {
  const photo = { appId: "photocraft", action: "update" as const };
  const fig = { appId: "figcraft", action: "update" as const };
  const first = Promise.withResolvers<ScopedThreadRef>();
  const release = Promise.withResolvers<void>();
  fake.send
    .mockImplementationOnce(async (ref: ScopedThreadRef) => {
      first.resolve(ref);
      await release.promise;
      await update(ref, photo.appId);
    })
    .mockImplementationOnce((ref: ScopedThreadRef) => update(ref, fig.appId));
  const execute = vi.fn(async () => ok);
  const task = runBackgroundAction({ ...photo, title: "Photo", execute });
  const ref = await first.promise;
  expect((await update(ref, fig.appId)).status).toBe("unavailable");
  expect(
    (await update({ ...ref, environmentId: "remote" } as ScopedThreadRef, photo.appId)).status,
  ).toBe("unavailable");
  expect(execute).not.toHaveBeenCalled();
  expect(await runBackgroundAction({ ...fig, title: "Fig", execute: async () => ok })).toEqual(ok);
  expect(fake.open).not.toHaveBeenCalled();
  release.resolve();
  expect(await task).toEqual(ok);
  expect((await update(ref, photo.appId)).status).toBe("unavailable");
  expect(execute).toHaveBeenCalledTimes(1);
  fake.environment = "remote";
  expect(hasBackgroundAction(photo)).toBe(false);
  fake.environment = "local";
  expect(await openBackgroundAction(photo, router)).toBe(true);
  expect(fake.open).toHaveBeenCalledWith(router, ref);
});

it("joins duplicates, retries one failed tool call, and never repeats a decline", async () => {
  for (const status of ["failed", "declined"] as const) {
    fake.send.mockImplementationOnce(async (ref: ScopedThreadRef) => {
      await Promise.all([update(ref, "test"), update(ref, "test")]);
      await update(ref, "test");
      await update(ref, "test");
    });
    const execute = vi.fn(async () => ({ status, message: "Stopped" }));
    const request = { appId: "test", title: "Test", action: "update" as const, execute };
    const task = runBackgroundAction(request);
    expect(runBackgroundAction(request)).toBe(task);
    expect((await task).status).toBe(status);
    expect(execute).toHaveBeenCalledTimes(status === "failed" ? 2 : 1);
  }
});
it("requires a receipt, rejects offline starts, and preserves interrupted history", async () => {
  const execute = vi.fn(async () => ok);
  const request = { appId: "music", title: "Music", action: "update" as const, execute };
  fake.model = false;
  expect((await runBackgroundAction(request)).status).toBe("unavailable");
  fake.model = true;
  fake.send.mockImplementationOnce(async (ref: ScopedThreadRef) => {
    fake.runs.get(ref.threadId)!.status = "interrupted";
    await update(ref, request.appId);
  });
  expect((await runBackgroundAction(request)).status).toBe("failed");
  expect(hasBackgroundAction(request)).toBe(true);
  expect(execute).not.toHaveBeenCalled();
});
it("requires foreground intent for a mod outside an active handoff", async () => {
  const handler = vi.fn(async () => ok);
  registerReviewedModUpdate(handler);
  const ref = { environmentId: "local", threadId: "plain" } as ScopedThreadRef;
  const input = {
    target: "installed",
    operation: "manageApp",
    action: "update",
    app: "music",
    modId: "meter",
  } as const;
  expect((await manageInstalledApp(ref, input, false)).status).toBe("unavailable");
  expect(await manageInstalledApp(ref, input, true)).toEqual(ok);
  expect(handler).toHaveBeenCalledTimes(1);
});

it("reopens interrupted restore history after restart without reviving its authorization", async () => {
  const data = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  };
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage }));
  try {
    const target = { appId: "zed", action: "restore", modId: "native-profile" } as const;
    const input = {
      operation: "manageApp",
      target: "installed",
      action: "restore",
      app: target.appId,
      modId: target.modId,
    } as const;
    const execute = vi.fn(async () => ({ status: "failed" as const, message: "Backup retained." }));
    fake.open.mockClear();
    fake.send.mockClear().mockImplementationOnce(async (ref: ScopedThreadRef) => {
      const wrong = await manageInstalledApp(ref, { ...input, modId: "checkpoint-history" }, false);
      expect(wrong.status).toBe("unavailable");
      expect(execute).not.toHaveBeenCalled();
      await manageInstalledApp(ref, input, false);
      await manageInstalledApp(ref, input, false);
      fake.runs.get(ref.threadId)!.status = "interrupted";
    });
    const result = await runBackgroundAction({
      ...target,
      title: "Check a profile restore",
      retryable: false,
      execute,
    });
    expect(result.status).toBe("failed");
    expect(execute).toHaveBeenCalledOnce();
    expect(fake.open).not.toHaveBeenCalled();
    const ref = fake.send.mock.calls[0]![0] as ScopedThreadRef;
    vi.resetModules();
    const cold = await import("./backgroundAction");
    expect(cold.hasBackgroundAction({ ...target, modId: "checkpoint-history" })).toBe(false);
    expect(await cold.openBackgroundAction(target, router)).toBe(true);
    expect(fake.open).toHaveBeenCalledWith(router, ref);
    expect(fake.send).toHaveBeenCalledOnce();
    expect((await cold.manageInstalledApp(ref, input, true)).status).toBe("unavailable");
    expect(execute).toHaveBeenCalledOnce();
    expect([...data.values()].join("")).not.toContain("Backup retained.");
  } finally {
    vi.unstubAllGlobals();
  }
});
