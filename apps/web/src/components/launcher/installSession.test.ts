import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { type ServerProvider } from "@t3tools/contracts/server";
import { expect, it, vi } from "vite-plus/test";
import { isProviderConnected } from "~/providerInstances";
import { closeConnectAi, completeConnectAi, readConnectAi } from "~/lib/connectAi";
import { acquireFromChat, claimInstallMod, isInstallThread, startAppInstall } from "./installChat";
import {
  installFailureShown,
  pendingModInstall,
  sessionForThread,
  subscribeInstalls,
} from "./installSession";

const api = vi.hoisted(() => ({
  connected: false,
  wait: vi.fn(async () => true),
  activeTransfer: vi.fn(() => false),
  notice: vi.fn(),
  profileId: "original",
  createThread: vi.fn(),
  sendTurn: vi.fn(),
  acquireById: vi.fn(),
  /** Replaces the default signed-in account. */
  providers: undefined as undefined | ServerProvider[],
  settings: {} as Record<string, unknown>,
}));
vi.mock("~/components/ui/toast", () => ({ toastManager: { add: api.notice } }));
vi.mock("~/appChatStore", () => ({ rememberAppLaunch: vi.fn() }));
vi.mock("./modJobGateway", () => ({ modJobGateway: api }));
vi.mock("./modAppChat", () => ({ openModChat: vi.fn() }));
vi.mock("./library", () => ({
  editors: [],
  acquireById: api.acquireById,
  nativeTransferActive: api.activeTransfer,
}));
vi.mock("./sourceAgent", () => ({
  preferredAppChoice: (_: unknown, { instanceId }: { instanceId?: string } = {}) =>
    // With explicit accounts, only a connected one that setup answered with is usable.
    (
      api.providers
        ? api.providers.some((p) => p.instanceId === instanceId && isProviderConnected(p))
        : api.connected
    )
      ? { selection: { instanceId: "codex", model: "test" }, auth: { profileId: api.profileId } }
      : undefined,
}));
vi.mock("~/lib/appLauncher", () => ({
  exploringWithoutAI: () => false,
  setExploringWithoutAI: vi.fn(),
}));
vi.mock("~/launcherThreadTabs", () => ({ threadSelection: { current: null } }));
vi.mock("~/state/environments", () => ({ readPrimaryEnvironmentId: () => "local" }));
vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: {
    subscribe: () => () => {},
    get: () =>
      new Map([
        [
          "local",
          {
            settings: { providerInstances: api.settings, projectSettingsOverrides: {} },
            providers: api.providers ?? [
              {
                instanceId: "codex",
                driver: "codex",
                enabled: true,
                installed: true,
                status: "ready",
                auth: { status: "authenticated" },
                models: [],
                slashCommands: [],
                skills: [],
              },
            ],
          },
        ],
      ]),
  },
}));
vi.mock("~/state/server", () => ({ environmentServerConfigsAtom: "accounts" }));
vi.mock("~/state/threads", () => ({
  environmentThreadShells: { quietThreadShellAtom: () => "shell" },
  environmentThreadDetails: { quietThreadAtom: () => "detail" },
}));
vi.mock("~/state/waitForAtomValue", () => ({ waitForAtomValue: api.wait }));
vi.mock("./useLocalTab", () => ({ localTabPlaced: vi.fn() }));
vi.mock("./nativeExternalClient", () => ({ isExternalNativeApp: () => false }));

const scope = (id: string) => ({
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make(id),
});
const here = () => true;
const needingAI = (appId: string, modId: string) => {
  const item = pendingModInstall(appId, modId);
  return item?.proceed ? item : undefined;
};

it("withdraws the entire pending selection on dismiss before any tool or thread starts", async () => {
  api.connected = false;
  api.notice.mockClear();
  const resume = vi.fn();
  const first = startAppInstall("art", here);
  const sibling = startAppInstall("art", here, { modId: "color" });
  expect(readConnectAi()).toBeTruthy();
  const running = first.run(resume);
  closeConnectAi();
  expect(await running).toBe(false);
  expect(sibling.signal.aborted).toBe(true);
  expect(resume).not.toHaveBeenCalled();
  expect(api.notice).not.toHaveBeenCalled();
  expect(api.createThread).not.toHaveBeenCalled();
});

it("reports a missing model once for a shared sign-in without dispatching or replaying Get", async () => {
  api.connected = false;
  api.notice.mockClear();
  const before = api.createThread.mock.calls.length;
  const app = startAppInstall("whiteboard", here);
  const mod = startAppInstall("video", here, { modId: "grid" });
  const resume = vi.fn();
  const turns = [app.run(resume), mod.run()];
  completeConnectAi("chatgpt", null, readConnectAi(), ProviderInstanceId.make("codex"));
  expect(await Promise.all(turns)).toEqual([false, false]);
  api.connected = true;
  expect(api.notice).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ type: "error", title: "No models are available for this provider." }),
  );
  expect(api.createThread.mock.calls.length).toBe(before);
  expect(resume).not.toHaveBeenCalled();
  expect(app.signal.aborted && mod.signal.aborted).toBe(true);
  expect(readConnectAi()).toBeNull();
});

it("resumes once after connection, serializes exact claims and never transfers an old finish", async () => {
  const thread = scope("new");
  api.createThread.mockResolvedValueOnce(thread);
  api.connected = false;
  const seen = vi.fn();
  const unsubscribe = subscribeInstalls(seen);
  const app = startAppInstall("art", here);
  const mod = startAppInstall("art", here, { modId: "color" });
  const resume = vi.fn(async () => ({ status: "superseded" as const, detail: "Art" }));
  api.sendTurn
    .mockImplementationOnce(async (ref: ScopedThreadRef) => {
      expect(ref).toEqual(thread);
      expect(await acquireFromChat(ref, "other", "get", here)).toMatchObject({
        status: "unavailable",
      });
      expect(await acquireFromChat(ref, "art", "get", here)).toMatchObject({
        status: "superseded",
      });
      expect(await acquireFromChat(ref, "art", "get", here)).toMatchObject({
        status: "unavailable",
      });
    })
    .mockImplementationOnce(async () => {
      expect(claimInstallMod(thread, "art", "other")).toBe(false);
      expect(claimInstallMod(thread, "art", "color")).toBe(true);
      expect(claimInstallMod(thread, "art", "color")).toBe(false);
    });
  const a = app.run(resume);
  const b = mod.run();
  expect(app.thread).toBe(mod.thread);
  expect(api.sendTurn).not.toHaveBeenCalled();
  api.connected = true;
  completeConnectAi("chatgpt", { instanceId: ProviderInstanceId.make("codex"), model: "test" });
  expect(await a).toBe(true);
  app.finish("installed");
  expect(await b).toBe(true);
  expect(isInstallThread(thread)).toBe(true);
  expect(sessionForThread(thread)?.items).toHaveLength(2);
  mod.finish("installed");
  expect(claimInstallMod(thread, "art", "color")).toBe(false);
  expect(api.acquireById).not.toHaveBeenCalled();
  expect(api.sendTurn).toHaveBeenCalledTimes(2);
  expect(resume).toHaveBeenCalledOnce();
  api.createThread.mockResolvedValueOnce(scope("later"));
  const later = startAppInstall("art", here);
  app.finish("cancelled");
  expect(startAppInstall("art", here, { modId: "next" }).thread).toBe(later.thread);
  expect(await later.thread).toEqual(scope("later"));
  for (const item of sessionForThread(scope("later"))!.items) item.cancel();
  expect(seen).toHaveBeenCalled();
  expect(sessionForThread(thread)?.snapshot?.items.map((item) => item.state)).toEqual([
    "installed",
    "installed",
  ]);
  unsubscribe();
});

it("shares a completed sign-in across independent apps without a second picker", async () => {
  api.connected = false;
  const a = startAppInstall("alpha", here);
  const b = startAppInstall("beta", here);
  api.createThread.mockResolvedValueOnce(scope("alpha")).mockResolvedValueOnce(scope("beta"));
  api.connected = true;
  completeConnectAi("chatgpt", { instanceId: ProviderInstanceId.make("codex"), model: "test" });
  expect(await a.thread).toBeTruthy();
  expect(await b.thread).toBeTruthy();
  expect(readConnectAi()).toBeNull();
  a.cancel();
  b.cancel();
});

it("checks the account again between turns and when a stale tool attempts a claim", async () => {
  const thread = scope("expired");
  api.connected = true;
  api.createThread.mockResolvedValueOnce(thread);
  const a = startAppInstall("stencil", here, { modId: "a" });
  const b = startAppInstall("stencil", here, { modId: "b" });
  const wait = Promise.withResolvers<void>();
  const count = api.sendTurn.mock.calls.length;
  api.sendTurn.mockImplementationOnce(async () => {
    expect(claimInstallMod(thread, "stencil", "a")).toBe(true);
    await wait.promise;
  });
  const first = a.run();
  const next = b.run();
  await vi.waitFor(() => expect(api.sendTurn).toHaveBeenCalledTimes(count + 1));
  api.connected = false;
  wait.resolve();
  expect(await first).toBe(true);
  a.finish("installed");
  await vi.waitFor(() => expect(sessionForThread(thread)?.items[1]?.state).toBe("connecting"));
  expect(api.sendTurn).toHaveBeenCalledTimes(count + 1);
  expect(claimInstallMod(thread, "stencil", "b")).toBe(false);
  // The mod's own row offers the same step as the chat.
  expect(needingAI("stencil", "a")).toBeUndefined();
  needingAI("stencil", "b")!.proceed!();
  await vi.waitFor(() => expect(readConnectAi()).toBeTruthy());
  expect(needingAI("stencil", "b")).toBeUndefined();
  api.connected = true;
  api.sendTurn.mockImplementationOnce(async () => {
    api.connected = false;
    expect(claimInstallMod(thread, "stencil", "b")).toBe(false);
    api.connected = true;
    expect(claimInstallMod(thread, "stencil", "b")).toBe(true);
  });
  completeConnectAi("chatgpt", { instanceId: ProviderInstanceId.make("codex"), model: "test" });
  expect(await next).toBe(true);
  b.finish("installed");
  expect(api.sendTurn).toHaveBeenCalledTimes(count + 2);
});

it("withdraws two mods and another app together when the shared picker is dismissed", async () => {
  api.connected = false;
  const count = api.createThread.mock.calls.length;
  const a = startAppInstall("art", here, { modId: "grid" });
  const b = startAppInstall("art", here, { modId: "color" });
  const c = startAppInstall("video", here);
  const picker = readConnectAi();
  const turns = [a.run(), b.run(), c.run(vi.fn())];
  closeConnectAi();
  api.connected = true;
  completeConnectAi(
    "chatgpt",
    { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    picker,
  );
  expect(await Promise.all(turns)).toEqual([false, false, false]);
  expect([a, b, c].every((h) => h.signal.aborted)).toBe(true);
  expect(api.createThread.mock.calls.length).toBe(count);
  expect(readConnectAi()).toBeNull();
});

it("keeps a shared picker open for a second app when the first selection is cancelled", async () => {
  api.connected = false;
  const a = startAppInstall("art", here, { modId: "grid" });
  const b = startAppInstall("video", here);
  const picker = readConnectAi();
  a.cancel();
  expect(readConnectAi()).toBe(picker);
  api.connected = true;
  api.createThread.mockResolvedValueOnce(scope("video"));
  completeConnectAi(
    "chatgpt",
    { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    picker,
  );
  expect(await a.thread).toBeNull();
  expect(await b.thread).toEqual(scope("video"));
  b.cancel();
});

it.each(["cancelled", "unverified"] as const)(
  "withdraws dependent mods when setup is %s, while a second app runs independently",
  async (outcome) => {
    api.connected = true;
    const parent = scope("parent-" + outcome);
    const other = scope("other-" + outcome);
    api.createThread.mockResolvedValueOnce(parent).mockResolvedValueOnce(other);
    const app = startAppInstall("draw", here);
    const first = startAppInstall("draw", here, { modId: "grid" });
    const duplicate = startAppInstall("draw", here, { modId: "grid" });
    const second = startAppInstall("draw", here, { modId: "guide" });
    const player = startAppInstall("music", here, { modId: "notes" });
    const gate = Promise.withResolvers<void>();
    const turns: ScopedThreadRef[] = [];
    api.sendTurn.mockImplementation(async (ref: ScopedThreadRef) => {
      turns.push(ref);
      if (ref === parent) await gate.promise;
      else claimInstallMod(ref, "music", "notes");
    });
    const started = app.run(vi.fn());
    const pending = [first.run(), duplicate.run(), second.run()];
    try {
      expect(await player.run()).toBe(true);
      expect(await first.thread).toBe(parent);
      expect(sessionForThread(parent)?.items.map((i) => i.modId)).toEqual([
        undefined,
        "grid",
        "guide",
      ]);
      expect(duplicate.signal.aborted).toBe(true);
      gate.resolve();
      await started;
      app.finish(outcome);
      expect(await Promise.all(pending)).toEqual([false, false, false]);
      expect(first.signal.aborted && second.signal.aborted).toBe(true);
      expect(turns).toEqual([parent, other]);
    } finally {
      gate.resolve();
      for (const handle of [app, first, duplicate, second, player]) handle.cancel();
      api.sendTurn.mockReset();
    }
  },
);

it("releases a failed thread creation and lets a new click start cleanly", async () => {
  api.connected = true;
  api.createThread
    .mockRejectedValueOnce(new Error("interrupted"))
    .mockResolvedValueOnce(scope("restart"));
  const failed = startAppInstall("paint", here, { modId: "color" });
  expect(await failed.thread).toBeNull();
  expect(failed.signal.aborted).toBe(true);
  expect(api.notice).toHaveBeenLastCalledWith(
    expect.objectContaining({ title: "Could not open the chat.", description: "paint" }),
  );
  const retry = startAppInstall("paint", here, { modId: "color" });
  expect(await retry.thread).toEqual(scope("restart"));
  failed.cancel();
  expect(retry.signal.aborted).toBe(false);
  retry.cancel();
});

it.each(["connect", "dismiss"])(
  "keeps a second selection independent when cancelling during reconnect (%s)",
  async (outcome) => {
    api.connected = true;
    const thread = scope("picker-" + outcome);
    api.createThread.mockResolvedValueOnce(thread);
    const a = startAppInstall("brush", here, { modId: "a" });
    const b = startAppInstall("brush", here, { modId: "b" });
    await a.thread;
    api.connected = false;
    const first = a.run();
    const next = b.run();
    const item = sessionForThread(thread)!.items[0]!;
    await vi.waitFor(() => expect(item.state).toBe("connecting"));
    item.proceed!();
    await vi.waitFor(() => expect(readConnectAi()).toBeTruthy());
    a.cancel();
    expect(b.signal.aborted).toBe(false);
    const claim = vi.fn(() => claimInstallMod(thread, "brush", "b"));
    api.sendTurn.mockImplementation(async () => claim());
    try {
      if (outcome === "connect") {
        api.connected = true;
        completeConnectAi("chatgpt", {
          instanceId: ProviderInstanceId.make("codex"),
          model: "test",
        });
      } else closeConnectAi();
      expect(await first).toBe(false);
      expect(await next).toBe(outcome === "connect");
      expect(b.signal.aborted).toBe(outcome === "dismiss");
      expect(claim).toHaveBeenCalledTimes(outcome === "connect" ? 1 : 0);
    } finally {
      b.cancel();
      api.sendTurn.mockReset();
      closeConnectAi();
    }
  },
);

it("asks for AI in the chat when the account changes while it opens, instead of ending silently", async () => {
  api.connected = true;
  const opening = Promise.withResolvers<ScopedThreadRef>();
  api.createThread.mockReturnValueOnce(opening.promise);
  const handle = startAppInstall("board", here, { modId: "grid" });
  const turn = handle.run();
  const ref = scope("switched");
  const sent = api.sendTurn.mock.calls.length;
  api.profileId = "replacement";
  try {
    opening.resolve(ref);
    expect(await handle.thread).toEqual(ref);
    await vi.waitFor(() => expect(needingAI("board", "grid")).toBeTruthy());
    expect(claimInstallMod(ref, "board", "grid")).toBe(false);
    handle.cancel();
    expect(await turn).toBe(false);
    expect(api.sendTurn).toHaveBeenCalledTimes(sent);
  } finally {
    api.profileId = "original";
    handle.cancel();
  }
});

it("still asks for the account when the continued Get that waited for it is cancelled", async () => {
  const now = Date.UTC(2026, 0, 1);
  vi.setSystemTime(now);
  api.connected = true;
  const sent = api.sendTurn.mock.calls.length;
  const record = {
    ...scope("continued"),
    id: "continued",
    appId: "easel",
    modId: "a",
    name: "a",
    createdAt: now,
    resumes: 1,
    needsAI: true,
  };
  const a = startAppInstall("easel", here, { modId: "a", resume: { record, release() {} } });
  const b = startAppInstall("easel", here, { modId: "b" });
  const turns = [a.run(), b.run()];
  try {
    await vi.waitFor(() => expect(needingAI("easel", "a")).toBeTruthy());
    a.cancel();
    await vi.waitFor(() => expect(needingAI("easel", "b")).toBeTruthy());
    expect(api.sendTurn).toHaveBeenCalledTimes(sent);
  } finally {
    a.cancel();
    b.cancel();
    vi.useRealTimers();
  }
  expect(await Promise.all(turns)).toEqual([false, false]);
});

it.each(["installed", "cancelled", "unverified"] as const)(
  "keeps the chat free for source repair until the first mod finishes (%s)",
  async (outcome) => {
    api.connected = true;
    const thread = scope("source-" + outcome);
    const unrelated = scope("other-" + outcome);
    api.createThread.mockResolvedValueOnce(thread).mockResolvedValueOnce(unrelated);
    const first = startAppInstall("squoosh", here, { modId: "batch", sourceMod: true });
    const second = startAppInstall("squoosh", here, { modId: "crop", sourceMod: true });
    await first.thread;
    const other = startAppInstall("reader", here, { modId: "links", sourceMod: true });
    const claims: string[] = [];
    api.sendTurn.mockImplementation(async (ref: ScopedThreadRef) => {
      const reader = ref.threadId === unrelated.threadId;
      const id = reader ? "links" : claims.includes("batch") ? "crop" : "batch";
      if (claimInstallMod(ref, reader ? "reader" : "squoosh", id)) claims.push(id);
    });
    const started = first.run();
    const queued = second.run();
    try {
      expect(await started).toBe(true);
      // The tool turn ended, but the same chat is about to diagnose or repair it.
      expect(await other.run()).toBe(true);
      other.finish("installed");
      expect(claims).toEqual(["batch", "links"]);
      first.finish(outcome);
      expect(await queued).toBe(true);
      expect(claims).toEqual(["batch", "links", "crop"]);
    } finally {
      first.cancel();
      second.cancel();
      other.cancel();
      api.sendTurn.mockReset();
    }
  },
);

it("re-arms one repair turn from the repairable field while keeping storage and cancel rules", async () => {
  api.connected = true;
  const repairThread = scope("repair-field");
  api.createThread.mockResolvedValueOnce(repairThread);
  const repairable = startAppInstall("dbeaver", here);
  const resume = vi
    .fn()
    .mockResolvedValueOnce({
      status: "failed" as const,
      detail: "The automatic install did not finish. Check the app’s current state first.",
      repairable: true,
    })
    .mockResolvedValueOnce({ status: "superseded" as const, detail: "DBeaver" });
  const returned: unknown[] = [];
  api.sendTurn.mockImplementation(async (ref: ScopedThreadRef) => {
    returned.push(await acquireFromChat(ref, "dbeaver", "get", here));
  });
  try {
    expect(await repairable.run(resume)).toBe(true);
    expect(resume).toHaveBeenCalledTimes(2);
    expect(returned[0]).toEqual({
      status: "failed",
      detail: "The automatic install did not finish. Check the app’s current state first.",
    });

    const spaceThread = scope("repair-space");
    api.createThread.mockResolvedValueOnce(spaceThread);
    const lowSpace = startAppInstall("excalidraw", here);
    const spaceResume = vi.fn().mockResolvedValueOnce({
      status: "failed" as const,
      detail: "There is insufficient storage. Do not delete personal files.",
      repairable: true,
    });
    api.sendTurn.mockImplementationOnce(async (ref: ScopedThreadRef) => {
      await acquireFromChat(ref, "excalidraw", "get", here);
    });
    const spaceRun = lowSpace.run(spaceResume);
    await vi.waitFor(() => expect(sessionForThread(spaceThread)?.items[0]?.state).toBe("storage"));
    expect(spaceResume).toHaveBeenCalledOnce();
    lowSpace.cancel();
    expect(await spaceRun).toBe(false);
    lowSpace.finish("cancelled");

    const cancelThread = scope("repair-cancel");
    api.createThread.mockResolvedValueOnce(cancelThread);
    const cancelled = startAppInstall("ghostty", here);
    const cancelResume = vi.fn(async () => {
      cancelled.cancel();
      return {
        status: "failed" as const,
        detail: "The automatic install did not finish. Check the app’s current state first.",
        repairable: true,
      };
    });
    api.sendTurn.mockImplementationOnce(async (ref: ScopedThreadRef) => {
      await acquireFromChat(ref, "ghostty", "get", here);
    });
    expect(await cancelled.run(cancelResume)).toBe(false);
    expect(cancelResume).toHaveBeenCalledOnce();
    cancelled.finish("cancelled");
  } finally {
    repairable.finish("installed");
    api.sendTurn.mockReset();
  }
});

it("keeps a claimed transfer alive across a turn timeout without dispatching twice", async () => {
  api.connected = true;
  const thread = scope("active-transfer");
  api.createThread.mockResolvedValueOnce(thread);
  const app = startAppInstall("meetily", here);
  const resume = vi.fn(async () => ({ status: "superseded" as const, detail: "Meetily" }));
  api.sendTurn.mockImplementationOnce(async (ref: ScopedThreadRef) => {
    await acquireFromChat(ref, "meetily", "get", here);
    api.wait.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    api.activeTransfer.mockReturnValueOnce(true);
  });
  try {
    expect(await app.run(resume)).toBe(true);
    expect(api.activeTransfer).toHaveBeenCalledWith(app.signal);
    expect(resume).toHaveBeenCalledOnce();
  } finally {
    app.finish("installed");
  }
});

const keyless = { status: "ready", auth: { status: "unknown", notRequired: true } } as const;
const checking = { status: "warning", auth: { status: "unknown" } } as const;
const failed = { status: "error", auth: { status: "unknown" } } as const;
it.each([
  { name: "continues with a ready account that needs no sign-in", after: keyless, resumed: true },
  {
    name: "continues once the check of a new account finishes",
    after: checking,
    checked: keyless,
    resumed: true,
  },
  {
    name: "continues once the check of a corrected account finishes",
    before: failed,
    after: checking,
    configured: true,
    checked: keyless,
    resumed: true,
  },
  {
    name: "says why when the check of a new account fails",
    after: checking,
    checked: failed,
    notice: "Provider setup failed. Try again.",
  },
  {
    name: "continues when the corrected account still shows its old status",
    before: failed,
    after: failed,
    configured: true,
    checked: keyless,
    resumed: true,
  },
  {
    name: "continues with a corrected account that was already connected",
    before: keyless,
    after: keyless,
    configured: true,
    resumed: true,
  },
  { name: "stops for an account nobody touched", before: checking, after: checking },
  {
    name: "stops for a CLI that only might be signed in",
    after: { status: "ready", auth: { status: "unknown" } } as const,
  },
  {
    name: "stops for a signed-out account",
    after: { status: "error", auth: { status: "unauthenticated" } } as const,
  },
])(
  "$name after a visit to provider settings",
  async ({ before, after, configured, checked, resumed, notice }) => {
    using _accounts = {
      [Symbol.dispose]() {
        api.providers = undefined;
        api.settings = {};
      },
    };
    const accounts = (state: Pick<ServerProvider, "status" | "auth"> | undefined) => {
      api.providers = state
        ? [
            {
              instanceId: "codex",
              driver: "codex",
              enabled: true,
              installed: true,
              models: [{ slug: "own-model", name: "Own model", isCustom: true, capabilities: {} }],
              slashCommands: [],
              skills: [],
              ...state,
            } as never,
          ]
        : [];
    };
    accounts(before);
    api.notice.mockClear();
    const install = startAppInstall("endpoint", here);
    const running = install.run(vi.fn());
    let back = (_: unknown) => {};
    const location = { href: "/store", pathname: "/store" };
    readConnectAi()!.onMoreProviders!({
      state: { location },
      subscribe: (_: string, listener: typeof back) => {
        back = listener;
        return () => {};
      },
      navigate: async () => {},
    } as never);
    accounts(after);
    if (configured) api.settings = { codex: { driver: "codex", config: { homePath: "/new" } } };
    api.wait.mockImplementationOnce(async () => {
      if (checked) accounts(checked);
      return true;
    });
    api.createThread.mockClear();
    api.createThread.mockRejectedValueOnce(new Error("stop after dispatch"));
    back({ toLocation: location });
    await running.catch(() => {});
    expect(api.createThread).toHaveBeenCalledTimes(resumed ? 1 : 0);
    if (notice)
      expect(api.notice).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ title: notice }),
      );
    else if (!resumed) expect(api.notice).not.toHaveBeenCalled();
    api.wait.mockReset().mockResolvedValue(true);
    api.createThread.mockReset();
  },
);

it.each([
  { name: "asks for AI", auth: { status: "unauthenticated" }, status: "error", sent: false },
  {
    name: "sends for an account that needs no sign-in",
    auth: { status: "unknown", notRequired: true },
    status: "ready",
    sent: true,
  },
  { name: "sends when the check takes too long", sent: true },
])(
  "waits for the first sign-in check after a start, then $name",
  async ({ name, auth, status, sent }) => {
    using _accounts = {
      [Symbol.dispose]() {
        api.providers = undefined;
        api.wait.mockReset().mockResolvedValue(true);
        api.sendTurn.mockReset();
      },
    };
    const remembered = {
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      status: "ready",
      auth: { status: "authenticated" },
      awaitingFirstCheck: true,
      models: [],
      slashCommands: [],
      skills: [],
    };
    api.connected = true;
    const thread = scope("first-check-" + name);
    api.createThread.mockResolvedValueOnce(thread);
    api.sendTurn.mockReset();
    const answer = Promise.withResolvers<boolean>();
    api.wait.mockClear();
    api.wait.mockImplementationOnce(() => answer.promise);
    const install = startAppInstall("first-check", here);
    using _install = { [Symbol.dispose]: () => install.cancel() };
    expect(await install.thread).toEqual(thread);
    api.providers = [remembered as never];
    const running = install.run(vi.fn());
    await vi.waitFor(() => expect(api.wait).toHaveBeenCalledOnce());
    expect(api.sendTurn).not.toHaveBeenCalled();
    if (auth)
      api.providers = [{ ...remembered, awaitingFirstCheck: undefined, auth, status } as never];
    answer.resolve(!!auth);
    if (sent) await vi.waitFor(() => expect(api.sendTurn).toHaveBeenCalled());
    else {
      await vi.waitFor(() => expect(sessionForThread(thread)?.items[0]?.state).toBe("connecting"));
      expect(api.sendTurn).not.toHaveBeenCalled();
    }
    install.cancel();
    await running.catch(() => {});
  },
);

it("leaves out a mod cancelled during the first sign-in check", async () => {
  using _accounts = {
    [Symbol.dispose]() {
      api.providers = undefined;
      api.wait.mockReset().mockResolvedValue(true);
      api.sendTurn.mockReset();
    },
  };
  api.connected = true;
  api.createThread.mockResolvedValueOnce(scope("first-check-batch"));
  api.sendTurn.mockReset();
  const kept = startAppInstall("first-check-batch", here, { modId: "kept", batchable: true });
  const dropped = startAppInstall("first-check-batch", here, { modId: "dropped", batchable: true });
  using _installs = {
    [Symbol.dispose]() {
      kept.cancel();
      dropped.cancel();
    },
  };
  await kept.thread;
  api.providers = [
    {
      instanceId: "codex",
      status: "ready",
      auth: { status: "authenticated" },
      awaitingFirstCheck: true,
    } as never,
  ];
  // The mocked wait skips the queue, so only the sign-in check waits here.
  const answer = Promise.withResolvers<boolean>();
  const entered = Promise.withResolvers<void>();
  api.wait.mockImplementation((async (input: { timeoutMs: number }) => {
    if (input.timeoutMs !== 10_000) return true;
    entered.resolve();
    return answer.promise;
  }) as never);
  const running = [kept.run(), dropped.run()];
  await entered.promise;
  dropped.cancel();
  answer.resolve(false);
  await vi.waitFor(() => expect(api.sendTurn).toHaveBeenCalled());
  const context = JSON.stringify(api.sendTurn.mock.calls[0]![2]);
  expect(context).toContain("kept");
  expect(context).not.toContain("dropped");
  kept.cancel();
  await Promise.all(running.map((run) => run.catch(() => {})));
});

it("continues every mod in a chat, in click order, once any of them got an account", async () => {
  api.connected = true;
  api.sendTurn.mockReset();
  api.createThread.mockResolvedValueOnce(scope("shared-choice"));
  const mods = ["etch-one", "etch-two"].map((modId) =>
    startAppInstall("etch", here, { modId, nativeMod: true }),
  );
  const turns = mods.map((mod) => mod.run());
  api.connected = false;
  try {
    await vi.waitFor(() =>
      expect(needingAI("etch", "etch-one") && needingAI("etch", "etch-two")).toBeTruthy(),
    );
    needingAI("etch", "etch-two")!.proceed!();
    await vi.waitFor(() => expect(readConnectAi()).toBeTruthy());
    api.connected = true;
    completeConnectAi("chatgpt", { instanceId: ProviderInstanceId.make("codex"), model: "test" });
    await vi.waitFor(() => expect(api.sendTurn).toHaveBeenCalledTimes(2));
    expect(readConnectAi()).toBeNull();
    const [first, second] = api.sendTurn.mock.calls.map((call) => JSON.stringify(call[2]));
    expect(first).toContain("etch-one");
    expect(second).toContain("etch-two");
  } finally {
    for (const mod of mods) mod.cancel();
    closeConnectAi();
    await Promise.all(turns);
    api.sendTurn.mockReset();
  }
});

it("does not ask again for a mod cancelled while its group waited for AI", async () => {
  api.connected = true;
  api.sendTurn.mockReset();
  api.sendTurn.mockImplementationOnce(async () => {
    api.connected = false;
  });
  const thread = scope("smaller-group");
  api.createThread.mockResolvedValueOnce(thread);
  const errorShown = () =>
    installFailureShown(
      sessionForThread(thread)!.snapshot,
      [],
      { type: "user_message", messageId: api.sendTurn.mock.calls[0]![3].messageId } as Parameters<
        typeof installFailureShown
      >[2],
      () => true,
    );
  const [kept, dropped] = ["kept", "dropped"].map((modId) =>
    startAppInstall("mural", here, { modId, batchable: true }),
  );
  const turns = [kept!.run(), dropped!.run()];
  try {
    await vi.waitFor(() => expect(needingAI("mural", "kept")).toBeTruthy());
    dropped!.cancel();
    expect(errorShown()).toBe(false);
    needingAI("mural", "kept")!.proceed!();
    await vi.waitFor(() => expect(readConnectAi()).toBeTruthy());
    api.connected = true;
    completeConnectAi("chatgpt", { instanceId: ProviderInstanceId.make("codex"), model: "test" });
    await vi.waitFor(() => expect(api.sendTurn).toHaveBeenCalledTimes(2));
    const [first, second] = api.sendTurn.mock.calls.map((call) => JSON.stringify(call[2]));
    expect(first).toContain("dropped");
    expect(second).toContain("kept");
    expect(second).not.toContain("dropped");
    expect(errorShown()).toBe(false);
  } finally {
    kept!.cancel();
    dropped!.cancel();
    closeConnectAi();
    await Promise.all(turns);
    api.sendTurn.mockReset();
  }
});

it("asks again when a chosen account signs out while its mod waits for the chat", async () => {
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    closeConnectAi();
    api.wait.mockReset().mockResolvedValue(true);
    api.sendTurn.mockReset();
  });
  api.connected = true;
  const thread = scope("signed-out-in-queue");
  api.createThread.mockResolvedValueOnce(thread);
  api.sendTurn.mockReset();
  const install = startAppInstall("signed-out-in-queue", here, { modId: "grid" });
  cleanup.defer(() => install.cancel());
  await install.thread;
  api.connected = false;
  const running = install.run();
  const item = sessionForThread(thread)!.items[0]!;
  await vi.waitFor(() => expect(item.proceed).toBeDefined());
  item.proceed!();
  await vi.waitFor(() => expect(readConnectAi()).toBeTruthy());
  let queued = false;
  api.wait.mockImplementation((async (input: { timeoutMs: number }) => {
    // Only the wait for earlier work in the chat lasts this long before a turn is sent.
    if (input.timeoutMs === 30 * 60_000) {
      queued = true;
      api.connected = false;
    }
    return true;
  }) as never);
  api.connected = true;
  completeConnectAi("chatgpt", { instanceId: ProviderInstanceId.make("codex"), model: "test" });
  await vi.waitFor(() => expect(queued && item.proceed).toBeTruthy());
  expect(item.state).toBe("connecting");
  expect(api.sendTurn).not.toHaveBeenCalled();
  install.cancel();
  expect(await running).toBe(false);
});
