import "../../../test/storeAgent";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ReviewedCommand } from "@t3tools/contracts/reviewedMods";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { AnyRouter } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { modJobStore } from "./modJobs";
import { enqueueGet, hasPendingGets, markGetSubmitted, observeGets } from "./reviewedGetQueue";
import type { useAdaptationHost } from "./useAdaptationHost";
import type { ReviewedMod, ReviewedStatus } from "./useReviewedMods";

const background = vi.hoisted(() => ({
  registerReviewedModUpdate: vi.fn(),
  runBackgroundAction: vi.fn(
    async (req: Parameters<typeof import("./backgroundAction").runBackgroundAction>[0]) => {
      req.onThread?.({
        environmentId: EnvironmentId.make("local"),
        threadId: ThreadId.make("winner"),
      });
      return req.execute(new AbortController().signal);
    },
  ),
}));
vi.mock("./backgroundAction", () => background);

const chat = vi.hoisted(() => ({
  messageId: "",
  opened: vi.fn(async () => {}),
  active: "",
  next: "",
  shell: () => ({
    projectId: "scratch",
    runtimeMode: "auto",
    modelSelection: { instanceId: "scripted", model: "local" },
    runtime: chat.active ? { status: "running", activeRunId: chat.active } : null,
  }),
}));
vi.mock("./library", () => ({
  useLibrary: () => ({ tabs: [] }),
  editionTabs: () => [],
  activeEditor: () => "excalidraw",
  pendingAppSetup: () => undefined,
  syncInstalledSourceApp: async () => {},
  noteModChanges: () => {},
}));
vi.mock("~/state/environments", () => ({ readPrimaryEnvironmentId: () => "local" }));
vi.mock("~/chatSidebarTabs", () => ({
  captureAgentChatOrigin: () => ({ from: "local:source" }),
  addAgentChatTab: vi.fn(),
}));
vi.mock("./modAppChat", () => ({ openModChat: chat.opened }));
const bridge = vi.hoisted(() => ({
  config: { settings: {} },
  source: vi.fn(),
  createThread: vi.fn(),
  start: vi.fn(async () => ({ _tag: "Success" })),
}));
vi.mock("./sourceClient", () => ({ hasSource: true, source: bridge.source }));
vi.mock("./modJobGateway", () => ({
  modJobGateway: { createThread: bridge.createThread },
  resumeModJobs: vi.fn(),
}));
vi.mock("./useAdaptationHost", () => ({
  useAdaptationHost: () => ({
    localId: "local",
    config: bridge.config,
    currentConfig: () => bridge.config,
    local: { ready: true },
    start: bridge.start,
    source: bridge.source,
  }),
}));
vi.mock("~/lib/analytics", () => ({ trackDesktopEvent: vi.fn(), classifyErrorCategory: vi.fn() }));
vi.mock("./SourceModIdeas", () => ({ editorPatchIdea: vi.fn() }));
vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({}),
}));
// Explicit refreshes drive the controller without a mounted view.
vi.mock("react", async (load) => ({
  ...(await load<typeof import("react")>()),
  useEffect: vi.fn(),
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}));
vi.mock("gt-react", async (load) => ({
  ...(await load<typeof import("gt-react")>()),
  useMessages: () => (text: string) => text,
}));
vi.mock("~/lib/connectAi", () => ({ requestConnectAi: vi.fn() }));
vi.mock("~/state/entities", () => ({ readThreadShell: chat.shell }));
vi.mock("~/state/threads", () => ({
  environmentThreadShells: { threadShellAtom: () => "shell" },
  environmentThreadDetails: { quietThreadAtom: () => "details" },
}));
vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: {
    subscribe: (atom: string, notify: (value: unknown) => void) => {
      expect(atom).toBe("shell");
      chat.active = chat.next;
      notify(chat.shell());
      return () => {};
    },
    get: (atom: string) =>
      atom === "shell"
        ? chat.shell()
        : {
            projection: {
              runs: [{ id: "run", userMessageId: chat.messageId, status: "completed" }],
            },
          },
  },
}));
vi.mock("~/composerDraftStore", () => ({
  resolveComposerDraftKey: () => undefined,
  useComposerDraftStore: {
    getState: () => ({ draftsByThreadKey: {}, getDraftSessionByRef: () => undefined }),
  },
}));
vi.mock("~/providerInstances", () => ({
  isProviderConnected: () => true,
  isProviderInstanceHealthy: () => true,
  providerInstanceEntriesFor: () => [
    {
      instanceId: "scripted",
      displayName: "Scripted",
      installed: true,
      models: [{ slug: "local" }],
      snapshot: { auth: { status: "authenticated" } },
    },
  ],
  sourceModModel: () => ({ instanceId: "scripted", model: "local" }),
}));

// Exercise the desktop implementation through the same status boundary as the renderer.
type Item = Pick<ReviewedMod, "id" | "name" | "description" | "appId" | "installed" | "canUndo"> & {
  patch: string;
  replacement?: { id: string; patch: string };
};
type Native = {
  createReviewedInstaller(driver: {
    jobs?: { read(): Promise<unknown>; save(rows: unknown): Promise<void>; drain(): Promise<void> };
    catalog(): Promise<Item[]>;
    freeBytes(): Promise<number>;
    prepare(): Promise<void>;
    apply(
      app: string,
      change: { patches: readonly { id: string }[]; signal: AbortSignal },
    ): Promise<void>;
  }): {
    handle(
      action: ReviewedCommand,
      ids?: readonly string[],
      attemptId?: string,
      agent?: boolean,
    ): Promise<{ reviewedStatus: ReviewedStatus }>;
    idle(app: string): Promise<void>;
    claimDiagnosis(id: string, attemptId: string, thread: ScopedThreadRef): Promise<boolean>;
    close(): Promise<void> | undefined;
  };
};

async function desktopInstaller() {
  const { createReviewedInstaller } = await vi.importActual<Native>(
    "../../../../desktop/src/electron/ReviewedInstaller.ts",
  );
  const { ReviewedConflict } = await vi.importActual<{
    ReviewedConflict: new (fields: { message: string; modId: string; cause: undefined }) => Error;
  }>("../../../../desktop/src/electron/ReviewedTransaction.ts");
  return { createReviewedInstaller, ReviewedConflict };
}

it.each(["installed", "missing", "partial", "dependencies", "superseded"])(
  "dispatches all three selected mods in one turn and checks %s receipts",
  async (outcome) => {
    chat.opened.mockClear();
    bridge.createThread.mockClear();
    const { createReviewedInstaller, ReviewedConflict } = await desktopInstaller();
    const appId = "excalidraw";
    const items = ["Code window", "Present frames", "Fixed Dark Mode"].map((name, i) => ({
      appId,
      id: appId + ":" + outcome + i,
      name,
      description: name,
      patch: name,
      installed: false,
      canUndo: false,
    }));
    const blocked = items[2]!;
    const needsSetup = outcome === "dependencies" || outcome === "superseded";

    const admitted = Promise.withResolvers<void>();
    const startBuild = Promise.withResolvers<void>();
    const batches: string[][] = [];
    const native = createReviewedInstaller({
      catalog: async () => structuredClone(items),
      freeBytes: async () => 20e9,
      prepare: async () => {
        await startBuild.promise;
        if (needsSetup) throw new Error("Missing build dependency");
      },
      async apply(_, { patches }) {
        const ids = patches.map((patch) => patch.id);
        batches.push(ids);
        if (ids.includes(blocked.id)) {
          throw new ReviewedConflict({ modId: blocked.id, message: "overlap", cause: undefined });
        }
        for (const item of items) if (ids.includes(item.id)) item.installed = true;
      },
    });
    const config = { settings: {} };
    const start = vi.fn(async ({ input }: { input: { message: { messageId: string } } }) => {
      expect(chat.opened).not.toHaveBeenCalled();
      chat.messageId = input.message.messageId;
      return { _tag: "Success" };
    });
    const actions: string[] = [];
    let repairRequestId: string | undefined;
    const host = {
      localId: EnvironmentId.make("local"),
      platform: "darwin",
      config,
      currentConfig: () => config,
      local: {
        ready: true,
        open: async (_: unknown, create: (project: unknown) => Promise<unknown>) => {
          await create({ environmentId: "local", projectId: "copy" });
          return { ok: true };
        },
      },
      start,
      async source(req: {
        action: string;
        id: string;
        requestId?: string;
        reviewedPatch?: string;
      }) {
        actions.push(req.action);
        expect(req.id).toBe(items[0]!.id);
        if (req.action === "reviewedAdapt") {
          repairRequestId = req.requestId;
          expect(req).toMatchObject({ ids: items.map((i) => i.id) });
          return { workspace: "/copy", prompt: items.map((i) => i.name).join(" + ") };
        }
        if (req.action === "reviewedInspect") return { patch: "inspected" };
        expect(req.reviewedPatch).toBe("inspected");
        for (const item of items)
          item.installed =
            outcome === "installed" ||
            outcome === "dependencies" ||
            (outcome === "partial" && item !== blocked);
        return { applied: true };
      },
    } as unknown as ReturnType<typeof useAdaptationHost>;
    vi.stubGlobal("window", new EventTarget());
    try {
      let status = (await native.handle("reviewedList")).reviewedStatus;
      const publish = (next: ReviewedStatus) => {
        status = next;
        modJobStore.observe(observeGets(next));
      };
      const refresh = async () => publish((await native.handle("reviewedList")).reviewedStatus);
      const attempts = new Map<string, string | undefined>();
      const install = async (id: string) => {
        const { reviewedStatus } = await native.handle("reviewedInstall", [id], undefined, true);
        const row = reviewedStatus.items.find((item) => item.id === id)!;
        markGetSubmitted(id, row.attempt?.id);
        publish(reviewedStatus);
        attempts.set(id, row.attempt?.id);
        if (attempts.size === items.length) admitted.resolve();
      };
      const click = (item: ReviewedMod) =>
        enqueueGet({
          item,
          appId,
          catalog: status.items,
          cancelNative: vi.fn(),
          install,
          refresh,
          host,
          router: { state: {} } as AnyRouter,
          latest: () => status.items.find((row) => row.id === item.id),
        });
      expect(status.items.every((item) => item.canBatch)).toBe(true);
      const results = status.items.map(click);
      expect(click(status.items[0]!)).toBe(results[0]);
      // No request may wait for the previous build to finish before it reaches the host.
      await admitted.promise;
      expect([...attempts.values()]).not.toContain(undefined);
      expect(new Set(attempts.values()).size).toBe(items.length);
      startBuild.resolve();
      await native.idle(appId);
      // The tool turn has completed in thread detail, but its shell update arrives later.
      chat.active = needsSetup ? "run" : "";
      chat.next = outcome === "superseded" ? "user" : "";
      await refresh();
      await Promise.all(results);
      expect(batches).toEqual(needsSetup ? [] : [items.map((row) => row.id)]);
      if (outcome === "superseded") {
        expect(start).not.toHaveBeenCalled();
        expect(actions).toEqual([]);
        for (const item of items) {
          const job = modJobStore.list().find((job) => job.items[0]?.id === item.id);
          expect(job).toMatchObject({
            status: "failed",
            repair: { phase: "failed", kind: "stopped" },
          });
        }
        return;
      }
      expect(start).toHaveBeenCalledTimes(outcome === "installed" ? 1 : 2);
      for (const item of items) expect(JSON.stringify(start.mock.calls[0])).toContain(item.name);
      if (outcome === "partial" || outcome === "missing") {
        expect(start.mock.calls[1]?.[0].input).toMatchObject({
          threadId: "install",
          runtimeMode: "approval-required",
        });
        expect(JSON.stringify(start.mock.calls[1])).toContain("Do not use tools");
      }
      expect(start.mock.calls[0]?.[0].input).toMatchObject({
        threadId: "install",
        runtimeMode: "auto",
      });
      expect(bridge.createThread).not.toHaveBeenCalled();
      expect(repairRequestId).toBeTruthy();
      expect(actions).toEqual(["reviewedAdapt", "reviewedInspect", "reviewedApply"]);
      expect(status.items.filter((row) => row.installed)).toHaveLength(
        outcome === "partial" ? 2 : outcome === "missing" ? 0 : 3,
      );
      expect(hasPendingGets(appId)).toBe(false);
      const jobs = modJobStore
        .list()
        .filter((job) => job.items.some((item) => attempts.has(item.id)));
      expect(jobs).toHaveLength(items.length);
      for (const job of jobs) {
        const item = job.items[0]!;
        expect(job.status).toBe(
          items.find((row) => row.id === item.id)?.installed ? "succeeded" : "failed",
        );
        expect(item.attemptId).toBe(attempts.get(item.id));
        expect(job.thread).toBeDefined();
        expect(job.thread?.threadId).toBe("install");
        expect(job.repairMessageId).toBe(
          start.mock.calls[outcome === "dependencies" ? 1 : 0]?.[0].input.message.messageId,
        );
        expect(job.repairRequestId).toBe(repairRequestId);
      }
      expect(chat.opened).not.toHaveBeenCalled();
    } finally {
      chat.active = "";
      chat.next = "";
      startBuild.resolve();
      await native.close();
      vi.unstubAllGlobals();
    }
  },
);

it.each([
  "explains only the winning attempt across reloads",
  "starts no agent after a conflict until a new click",
])("cancels an independent Update and %s", async (outcome) => {
  const conflict = outcome.includes("conflict");
  vi.clearAllMocks();
  const { createReviewedInstaller, ReviewedConflict } = await desktopInstaller();
  const { useReviewedMods: snapshot } = await import("./useReviewedMods");
  const installed = (appId: string, name: string) => ({
    appId,
    name,
    id: appId + ":" + name,
    description: name,
    installed: true,
    canUndo: false,
    patch: "original",
    replacement: { id: appId + ":" + name + "-new", patch: "replacement" },
  });
  const first = installed("excalidraw", "code");
  const next = installed("excalidraw", "slides");
  const other = installed("figcraft", "layers");
  const catalog: Item[] = [first, next, other];
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const parallel = Promise.withResolvers<AbortSignal>();
  const failUpdate = Promise.withResolvers<void>();
  const claimed = Promise.withResolvers<ScopedThreadRef>();
  const acknowledge = Promise.withResolvers<void>();
  const applies: string[] = [];
  let holdFailure = false;
  let journal: unknown = [];
  const open = () =>
    createReviewedInstaller({
      jobs: {
        save: async (rows) => {
          journal = structuredClone(rows);
        },
        read: async () => structuredClone(journal),
        drain: async () => {},
      },
      catalog: async () => structuredClone(catalog),
      freeBytes: async () => 20e9,
      prepare: async () => {},
      async apply(_, { patches, signal }) {
        const id = patches[0]!.id;
        applies.push(id);
        if (id === first.id) {
          entered.resolve();
          await release.promise;
          const { replacement, ...original } = first;
          catalog[0] = { ...original, ...replacement };
          return;
        }
        if (id === other.id && applies.length === 2) {
          parallel.resolve(signal);
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          );
          signal.throwIfAborted();
        }
        if (holdFailure) await failUpdate.promise;
        if (!conflict) throw new Error("The change stopped.");
        throw new ReviewedConflict({ modId: id, message: "overlap", cause: undefined });
      },
    });
  let native = open();
  const manual = { environmentId: "local", threadId: "manual" };
  const winner = { environmentId: "local", threadId: "winner" };
  bridge.createThread.mockResolvedValueOnce(manual).mockResolvedValueOnce(winner);
  bridge.source.mockImplementation(
    async (
      req:
        | {
            action: ReviewedCommand;
            ids: string[];
            attemptId?: string;
          }
        | {
            action: "reviewedClaimDiagnosis";
            ids: string[];
            attemptId: string;
            diagnosisThread: ScopedThreadRef;
          },
    ) => {
      if (req.action !== "reviewedClaimDiagnosis")
        return native.handle(req.action, req.ids, req.attemptId);
      const accepted = await native.claimDiagnosis(req.ids[0]!, req.attemptId, req.diagnosisThread);
      if (accepted) {
        claimed.resolve(req.diagnosisThread);
        await acknowledge.promise;
      }
      return { claimed: accepted };
    },
  );
  const row = (item: Item) => snapshot().items.find((candidate) => candidate.id === item.id)!;
  const mutations = () =>
    bridge.source.mock.calls
      .map(([input]) => input)
      .filter((input) => input.action !== "reviewedList");
  vi.stubGlobal("window", new EventTarget());
  try {
    await snapshot().refresh();
    await snapshot().update(first.id);
    await entered.promise;
    await Promise.all([snapshot().update(other.id), snapshot().update(other.id)]);
    const running = await parallel.promise;
    const before = snapshot();
    expect(row(other)).toMatchObject({
      installed: true,
      operation: "update",
      attempt: { phase: "pending" },
    });
    const cancelled = row(other).attempt!.id;
    await before.cancel(other.id);
    expect(running.aborted).toBe(true);
    expect(row(other).phase).toBe("cancelled");
    await snapshot().update(next.id);
    expect(row(next).phase).toBe("waiting");
    next.replacement.patch = "changed without changing the id";
    release.resolve();
    await Promise.all([native.idle(first.appId), native.idle(other.appId)]);
    await snapshot().refresh();
    expect(applies).toEqual([first.id, other.id]);
    expect(row(next)).toMatchObject({ installed: true, updateAvailable: true });
    expect(mutations().map(({ action }) => action)).toEqual([
      "reviewedUpdate",
      "reviewedUpdate",
      "reviewedCancel",
      "reviewedUpdate",
    ]);
    expect(mutations()[2]).toMatchObject({ ids: [other.id], attemptId: cancelled });
    bridge.source.mockClear();

    // The old renderer could send a plan without claiming it. No receipt survives here.
    await native.handle("reviewedUpdate", [other.id]);
    await native.idle(other.appId);
    await native.close();
    native = open();
    await snapshot().refresh();
    await snapshot().refresh();
    expect(row(other)).toMatchObject({ installed: true, phase: "failed" });
    expect(row(other).adaptationChat).toEqual(conflict ? undefined : manual);
    expect(mutations()).toEqual([]);
    expect(bridge.start).not.toHaveBeenCalled();

    // A new public Update in this renderer provides the missing acknowledgement.
    // The click itself is the only thing that hands the update to a chat.
    holdFailure = true;
    background.runBackgroundAction.mockClear();
    await snapshot().retry(other.id);
    expect(background.runBackgroundAction).toHaveBeenCalledTimes(1);
    expect(row(other).attempt?.phase).toBe("pending");
    const attemptId = row(other).attempt!.id;
    expect(attemptId).not.toBe(cancelled);
    await before.cancel(other.id);
    expect(row(other).attempt?.id).toBe(attemptId);
    failUpdate.resolve();
    await native.idle(other.appId);
    if (conflict) {
      const kept = () => {
        expect(row(other)).toMatchObject({
          installed: true,
          updateAvailable: true,
          canDiagnose: false,
          phase: "failed",
          failure: { kind: "conflict" },
        });
        expect(row(other).diagnosisThread).toBeUndefined();
        expect(other.patch).toBe("original");
        expect(mutations()).toEqual([{ action: "reviewedUpdate", ids: [other.id] }]);
        expect(background.runBackgroundAction).toHaveBeenCalledTimes(1);
        expect(bridge.createThread).not.toHaveBeenCalled();
        expect(bridge.start).not.toHaveBeenCalled();
      };
      await snapshot().refresh();
      await snapshot().refresh();
      kept();
      await native.close();
      native = open();
      await snapshot().refresh();
      await snapshot().refresh();
      kept();

      // Only another click hands it to a chat again, and only once.
      await Promise.all([snapshot().retry(other.id), snapshot().retry(other.id)]);
      await native.idle(other.appId);
      await snapshot().refresh();
      await snapshot().refresh();
      expect(background.runBackgroundAction).toHaveBeenCalledTimes(2);
      expect(mutations()).toHaveLength(2);
      expect(bridge.createThread).not.toHaveBeenCalled();
      expect(bridge.start).not.toHaveBeenCalled();
      expect(row(other)).toMatchObject({ installed: true, failure: { kind: "conflict" } });
      expect(other.patch).toBe("original");
      return;
    }
    const explaining = snapshot().refresh();
    try {
      await Promise.race([claimed.promise, explaining]);
      expect(mutations()).toEqual([
        { action: "reviewedUpdate", ids: [other.id] },
        { action: "reviewedClaimDiagnosis", ids: [other.id], attemptId, diagnosisThread: winner },
      ]);
      await snapshot().refresh();
      expect(row(other)).toMatchObject({
        diagnosisThread: winner,
        canDiagnose: false,
        attempt: { id: attemptId },
      });
      expect(bridge.start).not.toHaveBeenCalled();
    } finally {
      acknowledge.resolve();
      await explaining;
    }
    expect(bridge.start).toHaveBeenCalledTimes(1);
    await native.close();
    native = open();
    await snapshot().refresh();
    await snapshot().refresh();
    expect(row(other)).toMatchObject({
      installed: true,
      updateAvailable: true,
      adaptationChat: winner,
    });
    expect(bridge.start).toHaveBeenCalledTimes(1);
    expect(bridge.start).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: "local",
        input: expect.objectContaining({
          threadId: winner.threadId,
          interactionMode: "plan",
          runtimeMode: "approval-required",
        }),
      }),
    );
    expect(mutations()).toHaveLength(2);
    expect(applies).toEqual([first.id, other.id, other.id, other.id]);
    expect(other.patch).toBe("original");
  } finally {
    release.resolve();
    failUpdate.resolve();
    acknowledge.resolve();
    await native.close();
    bridge.createThread.mockReset();
    vi.unstubAllGlobals();
  }
});
