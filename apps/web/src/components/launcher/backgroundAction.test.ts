import { expect, it, vi } from "vite-plus/test";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import {
  hasBackgroundAction,
  manageInstalledApp,
  permitsBackgroundTool,
  openBackgroundAction,
  openWaitingInstall,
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
  disconnected: false,
  /** Set to keep the agent's run going until it resolves. */
  runEnds: undefined as PromiseWithResolvers<void> | undefined,
  installs: new Map<string, { ref: ScopedThreadRef; hasPendingApprovals: boolean }>(),
  stops: new Map<string, (shell: unknown) => void>(),
  runs: new Map<string, { userMessageId: string; status: string }>(),
}));
vi.mock("~/state/environments", () => ({ readPrimaryEnvironmentId: () => fake.environment }));
vi.mock("~/state/entities", () => ({
  readThreadShell: (ref: ScopedThreadRef) => ({
    source: {},
    archivedAt: null,
    deletedAt: fake.deleted ? "now" : null,
    hasPendingApprovals: [...fake.installs.values()].some(
      (install) => install.ref === ref && install.hasPendingApprovals,
    ),
  }),
  resolveAppChatThread: async () =>
    fake.disconnected ? undefined : fake.deleted ? null : { archivedAt: null, deletedAt: null },
}));
vi.mock("~/state/server", () => ({ environmentServerConfigsAtom: "server" }));
vi.mock("~/state/threads", () => ({
  environmentThreadShells: { quietThreadShellAtom: (ref: ScopedThreadRef) => ref.threadId },
  environmentThreadDetails: { quietThreadAtom: (ref: ScopedThreadRef) => ref.threadId },
}));
vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: {
    subscribe: (id: string, callback: (shell: unknown) => void) => {
      fake.stops.set(id, callback);
      return () => fake.stops.delete(id);
    },
    get: (atom: string) =>
      atom === "server"
        ? new Map([[fake.environment, { settings: {} }]])
        : { projection: { runs: [fake.runs.get(atom)] } },
  },
}));
vi.mock("~/state/waitForAtomValue", () => ({
  waitForAtomValue: () => fake.runEnds?.promise ?? Promise.resolve(true),
}));
vi.mock("./modJobGateway", () => ({
  modJobGateway: {
    createThread: async (_title: string, origin: unknown, options: { modelSelection: unknown }) => {
      expect(origin).toBeNull();
      expect(options.modelSelection).toEqual({ instanceId: "local", model: "test" });
      return { environmentId: fake.environment, threadId: "job-" + ++fake.counter };
    },
    sendTurn: async (
      ref: ScopedThreadRef,
      text: string,
      _context: unknown,
      options: { messageId: string; modelSelection: unknown },
    ) => {
      expect(options.modelSelection).toEqual({ instanceId: "local", model: "test" });
      fake.runs.set(ref.threadId, { userMessageId: options.messageId, status: "running" });
      await fake.send(ref, text);
    },
  },
}));
vi.mock("./sourceAgent", () => ({
  preferredAppChoice: () =>
    fake.model ? { selection: { instanceId: "local", model: "test" } } : undefined,
}));
vi.mock("./modAppChat", () => ({ openModChat: fake.open }));
vi.mock("./installSession", () => ({
  pendingInstallThread: (app: string) => fake.installs.get(app)?.ref,
}));
const router = {} as AnyRouter;
const update = (ref: ScopedThreadRef, app: string) =>
  manageInstalledApp(
    ref,
    { operation: "manageApp", target: "installed", app, action: "update" },
    () => false,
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
  const state = { operation: "appControl", app: photo.appId, action: "state" };
  expect(permitsBackgroundTool(ref, state)).toBe(true);
  expect(permitsBackgroundTool(ref, { ...state, app: fig.appId })).toBe(false);
  expect(permitsBackgroundTool(ref, { ...state, action: "publish" })).toBe(false);
  expect(permitsBackgroundTool(ref, { operation: "manageApp", target: "desktop" })).toBe(false);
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

it("stops an app update at an install waiting for approval and opens that chat", async () => {
  const ref = { environmentId: "local", threadId: "install-notes" } as unknown as ScopedThreadRef;
  const install = { ref, hasPendingApprovals: false };
  fake.installs.set("notes", install);
  const execute = vi.fn(async () => ok);
  const request = { appId: "notes", title: "Notes", action: "update" as const, execute };
  const chats = fake.counter;

  // An install that is only running doesn't hold the update. The approval can also arrive later.
  const runEnds = Promise.withResolvers<void>();
  fake.runEnds = runEnds;
  const other = { operation: "appControl", app: "photocraft", action: "state" };
  let updating: ScopedThreadRef | undefined;
  fake.send.mockImplementationOnce(async (chat: ScopedThreadRef) => {
    updating = chat;
    install.hasPendingApprovals = true;
    await update(chat, "notes");
  });
  expect((await runBackgroundAction(request)).status).toBe("busy");
  // The chat is still limited to this app until its own run ends.
  expect(permitsBackgroundTool(updating!, other)).toBe(false);
  fake.runEnds = undefined;
  runEnds.resolve();
  await vi.waitFor(() => expect(permitsBackgroundTool(updating!, other)).toBe(true));
  expect(fake.counter).toBe(chats + 1);

  for (const modId of [undefined, "source-edition"])
    expect((await runBackgroundAction({ ...request, modId })).status).toBe("busy");
  expect(fake.counter).toBe(chats + 1);
  expect(execute).not.toHaveBeenCalled();

  fake.open.mockClear();
  const agent = await manageInstalledApp(
    { environmentId: "local", threadId: "chat" } as unknown as ScopedThreadRef,
    { operation: "manageApp", target: "installed", app: "notes", action: "update" },
    () => true,
    router,
  );
  expect(agent).toMatchObject({ status: "busy", message: expect.stringContaining("waiting") });
  expect(fake.open).toHaveBeenCalledWith(router, ref);

  expect(await openWaitingInstall(router, "notes")).toBe(true);
  expect(await openWaitingInstall(router, "photocraft")).toBe(false);
  fake.installs.clear();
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
  expect((await manageInstalledApp(ref, input, () => false)).status).toBe("unavailable");
  expect(await manageInstalledApp(ref, input, () => true)).toEqual(ok);
  expect(handler).toHaveBeenCalledTimes(1);
});

it("does not grant a stopped, offline, or superseded action and retains a verified receipt across disconnect", async () => {
  const execute = vi.fn(async () => ok);
  const request = { appId: "draw", action: "update" as const, title: "Draw", execute };
  const controller = new AbortController();
  const count = fake.counter;
  vi.stubGlobal("navigator", { onLine: false });
  try {
    expect((await runBackgroundAction(request)).status).toBe("unavailable");
    expect(fake.counter).toBe(count);
  } finally {
    vi.unstubAllGlobals();
  }
  fake.send.mockImplementationOnce(async (ref: ScopedThreadRef) => {
    vi.stubGlobal("navigator", { onLine: false });
    try {
      expect((await update(ref, "draw")).status).toBe("unavailable");
    } finally {
      vi.unstubAllGlobals();
    }
  });
  expect((await runBackgroundAction(request)).status).toBe("failed");
  fake.send.mockImplementationOnce(async (ref: ScopedThreadRef) => {
    controller.abort();
    expect((await update(ref, "draw")).status).toBe("unavailable");
  });
  expect((await runBackgroundAction({ ...request, signal: controller.signal })).status).toBe(
    "failed",
  );
  fake.send.mockImplementationOnce(async (ref: ScopedThreadRef) => {
    fake.runs.get(ref.threadId)!.userMessageId = "new-request";
    expect((await update(ref, "draw")).status).toBe("unavailable");
  });
  expect((await runBackgroundAction(request)).status).toBe("failed");
  expect(execute).not.toHaveBeenCalled();
  fake.send.mockImplementationOnce(async (ref: ScopedThreadRef) => {
    await update(ref, "draw");
    throw new Error("Disconnected");
  });
  expect(await runBackgroundAction(request)).toEqual(ok);
  expect(execute).toHaveBeenCalledOnce();
});

it.each([
  { action: "restore", modId: undefined },
  { action: "restore", modId: "native-profile" },
  { action: "uninstall", modId: undefined },
] as const)(
  "reopens the same interrupted conversation after restart and only replaces a closed conversation once ($action, $modId)",
  async ({ action, modId }) => {
    const storage = new Map<string, string>();
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        localStorage: {
          getItem: (key: string) => storage.get(key) ?? null,
          setItem: (key: string, value: string) => storage.set(key, value),
          removeItem: (key: string) => storage.delete(key),
        },
      }),
    );
    try {
      const request = {
        appId: "photo",
        ...(modId ? { modId } : {}),
        action,
        title: "Photo",
        execute: vi.fn(async () => ({ status: "failed" as const, message: "/private/local/path" })),
        retryable: false,
      };
      const input = {
        operation: "manageApp",
        target: "installed",
        app: "photo",
        ...(modId ? { modId } : {}),
        action,
      } as const;
      let first!: ScopedThreadRef;
      fake.send.mockImplementationOnce(async (ref: ScopedThreadRef) => {
        first = ref;
        const wrong = await manageInstalledApp(
          ref,
          { ...input, modId: "checkpoint-history" },
          () => false,
        );
        expect(wrong.status).toBe("unavailable");
        expect(request.execute).not.toHaveBeenCalled();
        await manageInstalledApp(ref, input, () => false);
        await manageInstalledApp(ref, input, () => false);
        fake.runs.get(ref.threadId)!.status = "interrupted";
      });
      expect((await runBackgroundAction(request)).status).toBe("failed");
      expect(request.execute).toHaveBeenCalledOnce();
      expect([...storage.values()].join("")).not.toContain("/private");
      vi.resetModules();
      const restarted = await import("./backgroundAction");
      expect(restarted.hasBackgroundAction({ ...request, modId: "checkpoint-history" })).toBe(
        false,
      );
      expect(await restarted.openBackgroundAction(request, router)).toBe(true);
      expect(fake.open).toHaveBeenLastCalledWith(router, first);
      expect((await restarted.manageInstalledApp(first, input, () => true)).status).toBe(
        "unavailable",
      );
      const count = fake.counter;
      fake.disconnected = true;
      expect(await restarted.openBackgroundAction(request, router)).toBe(false);
      expect(fake.counter).toBe(count);
      fake.disconnected = false;
      expect(await restarted.openBackgroundAction(request, router)).toBe(true);
      expect(fake.open).toHaveBeenLastCalledWith(router, first);
      fake.deleted = true;
      const opening = restarted.openBackgroundAction(request, router);
      expect(restarted.openBackgroundAction(request, router)).toBe(opening);
      expect(await opening).toBe(true);
      expect(fake.counter).toBe(count + 1);
      const prompt = fake.send.mock.calls.at(-1)![1];
      expect(prompt).toContain("Do not repeat");
      expect(prompt).not.toContain("/private");
    } finally {
      fake.deleted = false;
      vi.unstubAllGlobals();
    }
  },
);

it("revokes permission when Stop arrives during the scoped preflight", async () => {
  const write = vi.fn();
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  fake.send.mockImplementationOnce(async (ref: ScopedThreadRef) => {
    const task = update(ref, "music");
    await started.promise;
    fake.stops.get(ref.threadId)!({ archivedAt: null, source: { latestRunStopRequested: true } });
    resume.resolve();
    await task;
  });
  const result = await runBackgroundAction({
    appId: "music",
    action: "update",
    title: "Music",
    async execute(signal) {
      started.resolve();
      await resume.promise;
      signal.throwIfAborted();
      write();
      return ok;
    },
  });
  expect(result.status).toBe("failed");
  expect(write).not.toHaveBeenCalled();
  expect(fake.stops.size).toBe(0);
});
