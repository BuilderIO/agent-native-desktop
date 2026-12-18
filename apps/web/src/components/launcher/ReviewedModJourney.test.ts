import { EnvironmentId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { modJobStore } from "./modJobs";
import { enqueueGet, hasPendingGets, markGetSubmitted, observeGets } from "./reviewedGetQueue";
import type { useAdaptationHost } from "./useAdaptationHost";
import type { ReviewedMod, ReviewedStatus } from "./useReviewedMods";

const chat = vi.hoisted(() => ({ messageId: "", opened: vi.fn(async () => {}) }));
vi.mock("./library", () => ({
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
vi.mock("./modJobGateway", () => ({ modJobGateway: {} }));
vi.mock("~/lib/connectAi", () => ({ requestConnectAi: vi.fn() }));
vi.mock("~/state/entities", () => ({ readThreadShell: () => ({}) }));
vi.mock("~/state/threads", () => ({
  environmentThreadDetails: { quietThreadAtom: () => "details" },
}));
vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: () => ({
      projection: {
        runs: [{ id: "run", userMessageId: chat.messageId, status: "completed" }],
      },
    }),
  },
}));
vi.mock("~/composerDraftStore", () => ({
  useComposerDraftStore: { getState: () => ({}) },
}));
vi.mock("~/providerInstances", () => ({
  providerInstanceEntriesFor: () => [
    { instanceId: "scripted", displayName: "Scripted", snapshot: { auth: {} } },
  ],
  sourceModModel: () => ({ instanceId: "scripted", model: "local" }),
}));

// Exercise the desktop implementation through the same status boundary as the renderer.
type Item = Pick<ReviewedMod, "id" | "name" | "description" | "appId" | "installed" | "canUndo"> & {
  patch: string;
};
type Native = {
  createReviewedInstaller(driver: {
    catalog(): Promise<Item[]>;
    freeBytes(): Promise<number>;
    prepare(): Promise<void>;
    apply(app: string, change: { patches: readonly { id: string }[] }): Promise<void>;
  }): {
    handle(
      action: "reviewedInstall" | "reviewedList",
      ids?: string[],
    ): Promise<{ reviewedStatus: ReviewedStatus }>;
    idle(app: string): Promise<void>;
    close(): void;
  };
};

it("keeps all warm Gets through a native batch conflict and sends only the blocked mod to chat", async () => {
  const { createReviewedInstaller } = await vi.importActual<Native>(
    "../../../../desktop/src/electron/ReviewedInstaller.ts",
  );
  const { ReviewedConflict } = await vi.importActual<{
    ReviewedConflict: new (fields: { message: string; modId: string; cause: undefined }) => Error;
  }>("../../../../desktop/src/electron/ReviewedTransaction.ts");
  const appId = "excalidraw";
  const items = ["Code window", "Present frames", "Fixed Dark Mode"].map((name, i) => ({
    appId,
    id: appId + ":" + i,
    name,
    description: name,
    patch: name,
    installed: false,
    canUndo: false,
  }));
  const blocked = items[2]!;
  const admitted = Promise.withResolvers<void>();
  const startBuild = Promise.withResolvers<void>();
  const batches: string[][] = [];
  const native = createReviewedInstaller({
    catalog: async () => structuredClone(items),
    freeBytes: async () => 20e9,
    prepare: () => startBuild.promise,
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
    async source(req: { action: string; id: string; requestId?: string; reviewedPatch?: string }) {
      actions.push(req.action);
      expect(req.id).toBe(blocked.id);
      if (req.action === "reviewedAdapt") {
        repairRequestId = req.requestId;
        return { workspace: "/copy", prompt: blocked.name };
      }
      if (req.action === "reviewedInspect") return { patch: "inspected" };
      expect(req.reviewedPatch).toBe("inspected");
      blocked.installed = true;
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
      const { reviewedStatus } = await native.handle("reviewedInstall", [id]);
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
    await refresh();
    await Promise.all(results);
    expect(batches).toEqual([items.map((row) => row.id), items.slice(0, 2).map((row) => row.id)]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(repairRequestId).toBeTruthy();
    expect(actions).toEqual(["reviewedAdapt", "reviewedInspect", "reviewedApply"]);
    expect(status.items.every((row) => row.installed)).toBe(true);
    expect(hasPendingGets(appId)).toBe(false);
    const jobs = modJobStore
      .list()
      .filter((job) => job.items.some((item) => attempts.has(item.id)));
    expect(jobs).toHaveLength(items.length);
    for (const job of jobs) {
      const item = job.items[0]!;
      expect(job.status).toBe("succeeded");
      expect(item.attemptId).toBe(attempts.get(item.id));
      if (item.id === blocked.id) {
        expect(job.thread).toBeDefined();
        expect(chat.opened).toHaveBeenCalledWith(expect.anything(), job.thread);
        expect(job.repairMessageId).toBe(chat.messageId);
        expect(job.repairRequestId).toBe(repairRequestId);
      } else {
        expect(job.thread).toBeUndefined();
      }
    }
    expect(chat.opened).toHaveBeenCalledTimes(1);
  } finally {
    startBuild.resolve();
    native.close();
    vi.unstubAllGlobals();
  }
});
