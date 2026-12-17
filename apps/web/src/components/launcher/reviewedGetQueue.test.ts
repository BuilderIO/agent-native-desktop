import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { chatTabsFor, useChatSidebarTabs } from "~/chatSidebarTabs";
import { showThreadTab, threadSelection, useLauncherThreads } from "~/launcherThreadTabs";
import { modJobStore } from "./modJobs";
import type { useAdaptationHost } from "./useAdaptationHost";
import type { ReviewedMod, ReviewedStatus } from "./useReviewedMods";

const mocks = vi.hoisted(() => ({
  acquireForMod: vi.fn(async () => true),
  activeEditor: vi.fn((): string | null => null),
  consumePrerequisiteError: vi.fn((): string | undefined => undefined),
  syncInstalledSourceApp: vi.fn(async () => {}),
  currentModAppChat: vi.fn(
    (): { ref: { environmentId: EnvironmentId; threadId: ThreadId } } | null => null,
  ),
  openModChat: vi.fn(async () => {}),
  applyReviewedGet: vi.fn(async () => {}),
  captureChat: vi.fn((ref: unknown) => (ref ? { ref } : null)),
  connected: vi.fn(() => true),
  primary: vi.fn(() => "local"),
  createThread: vi.fn(
    async (): Promise<{ environmentId: string; threadId: string } | null> => null,
  ),
  sendTurn: vi.fn(),
}));

vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: mocks.primary,
}));
vi.mock("./modJobGateway", () => ({
  modJobGateway: { createThread: mocks.createThread, sendTurn: mocks.sendTurn },
}));
vi.mock("./library", () => ({
  acquireForMod: mocks.acquireForMod,
  activeEditor: mocks.activeEditor,
  consumePrerequisiteError: mocks.consumePrerequisiteError,
  editors: [{ id: "figcraft" }, { id: "t3" }],
  noteModChanges: vi.fn(),
  pendingAppSetup: () => undefined,
  syncInstalledSourceApp: mocks.syncInstalledSourceApp,
}));
vi.mock("./modAppChat", () => ({
  currentModAppChat: mocks.currentModAppChat,
  openModChat: mocks.openModChat,
}));
vi.mock("./reviewedGet", () => ({
  applyReviewedGet: mocks.applyReviewedGet,
  captureChat: mocks.captureChat,
  connected: mocks.connected,
}));

const router = {} as AnyRouter;
const host = {} as ReturnType<typeof useAdaptationHost>;

it("runs the deterministic installer first and escalates a conflict in its own chat, never the user's", async () => {
  const { enqueueGet, observeGets } = await import("./reviewedGetQueue");
  const ref = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("chat-1"),
  };
  mocks.activeEditor.mockReturnValue("figcraft");
  mocks.currentModAppChat.mockReturnValue({ ref });
  mocks.connected.mockReturnValue(true);
  mocks.openModChat.mockClear();
  mocks.applyReviewedGet.mockClear();

  const clean: ReviewedMod = {
    id: "figcraft:clean",
    appId: "figcraft",
    name: "Clean mod",
    description: "Clean",
    installed: false,
    canUndo: false,
    phase: "idle",
  };
  let status: ReviewedStatus = { busy: false, canRetry: false, items: [clean] };
  const install = vi.fn(async (id: string) => {
    // A pure patch has no agent turn, so the card has no chat to show.
    expect(observeGets(status).items[0]?.adaptationChat).toBeUndefined();
    status = {
      busy: false,
      canRetry: false,
      items: [{ ...clean, id, installed: true, phase: "installed" }],
    };
    modJobStore.observe(observeGets(status));
  });

  await enqueueGet({
    item: clean,
    appId: "figcraft",
    router,
    host,
    catalog: status.items,
    install,
    refresh: async () => {},
    latest: () => status.items[0],
  });

  expect(install).toHaveBeenCalledTimes(1);
  expect(mocks.applyReviewedGet).not.toHaveBeenCalled();
  expect(mocks.openModChat).not.toHaveBeenCalled();

  const conflicted: ReviewedMod = {
    id: "figcraft:conflict",
    appId: "figcraft",
    name: "Conflict mod",
    description: "Conflict",
    installed: false,
    canUndo: false,
    phase: "idle",
  };
  status = { busy: false, canRetry: false, items: [conflicted] };
  const installConflict = vi.fn(async () => {
    showThreadTab("local:chat-1", "workspace:calendar", true);
    status = {
      busy: false,
      canRetry: true,
      items: [{ ...conflicted, phase: "failed", canAdapt: true, error: "conflict" }],
    };
    modJobStore.observe(observeGets(status));
  });

  const created = {
    environmentId: EnvironmentId.make("local"),
    threadId: ThreadId.make("recovery"),
  };
  mocks.applyReviewedGet.mockImplementationOnce(async (...args: unknown[]) => {
    const bind = args[4] as (thread: typeof created) => void;
    expect(observeGets(status).items[0]?.adaptationChat).toBeUndefined();
    // The chat the user is in (currentModAppChat) is not the job's chat.
    const job = modJobStore.list().find((entry) => entry.items[0]?.id === conflicted.id);
    expect(job?.thread).toBeUndefined();
    bind(created);
    expect(observeGets(status).items[0]?.adaptationChat).toEqual(created);
  });
  vi.stubGlobal("window", new EventTarget());
  threadSelection.current = "local:chat-1";
  showThreadTab("local:chat-1", "editor:figcraft", true);
  try {
    await enqueueGet({
      item: conflicted,
      appId: "figcraft",
      router,
      host,
      catalog: status.items,
      install: installConflict,
      refresh: async () => {},
      latest: () => status.items[0],
    });
  } finally {
    threadSelection.current = null;
    vi.unstubAllGlobals();
  }

  expect(chatTabsFor(useChatSidebarTabs.getState().groups, "local:recovery")).toEqual([
    "local:chat-1",
    "local:recovery",
  ]);
  expect(useLauncherThreads.getState().get("local:recovery")?.active).toBe("editor:figcraft");
  expect(useLauncherThreads.getState().get("local:chat-1")?.active).toBe("workspace:calendar");
  expect(installConflict).toHaveBeenCalledTimes(1);
  expect(mocks.applyReviewedGet).toHaveBeenCalledTimes(1);
  expect(mocks.openModChat).not.toHaveBeenCalled();
});

it.each(["app", "fresh", "store", "left", "environment"])(
  "opens the repair once only on the initiating surface (%s)",
  async (surface) => {
    const store = surface === "store" || surface === "left";
    const { enqueueGet, getQueueSnapshot, getRow } = await import("./reviewedGetQueue");
    const item: ReviewedMod = {
      id: "figcraft:repair-" + surface,
      appId: "figcraft",
      name: "Code window",
      description: "",
      installed: false,
      canUndo: false,
      phase: "failed",
      canAdapt: true,
    };
    const ref = {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("repair-" + surface),
    };
    mocks.activeEditor.mockReturnValue(store ? null : item.appId);
    mocks.openModChat.mockClear();
    mocks.applyReviewedGet.mockImplementationOnce(async (...args: unknown[]) => {
      const bind = args[4] as (thread: typeof ref) => void;
      if (surface === "left") threadSelection.current = "local:unrelated";
      if (surface === "environment") mocks.primary.mockReturnValue("elsewhere");
      bind(ref);
      (args[5] as () => void)();
      bind(ref);
      throw new Error("The requested edit did not finish.");
    });
    if (surface === "app") {
      threadSelection.current = "local:unchanged";
      showThreadTab("local:unchanged", "editor:figcraft", false);
    }
    try {
      await enqueueGet({
        item,
        appId: store ? undefined : item.appId,
        router,
        host,
        catalog: [item],
        install: vi.fn(),
        refresh: vi.fn(),
        latest: () => item,
      });
      if (surface === "left" || surface === "environment")
        expect(mocks.openModChat).not.toHaveBeenCalled();
      else expect(mocks.openModChat).toHaveBeenCalledExactlyOnceWith(router, ref);
      if (surface === "fresh")
        expect(useLauncherThreads.getState().get("local:repair-fresh")).toMatchObject({
          active: "editor:figcraft",
          chat: true,
        });
      expect(getRow(item, getQueueSnapshot())).toMatchObject({
        phase: "failed",
        adaptationChat: ref,
      });
      expect(modJobStore.forThread(ref.environmentId, ref.threadId)).toMatchObject({
        status: "failed",
        asked: true,
        thread: ref,
      });
    } finally {
      threadSelection.current = null;
      mocks.primary.mockReturnValue("local");
      mocks.activeEditor.mockReturnValue(null);
    }
  },
);

it("shows a missing provider beside the initiating app without dispatching a turn", async () => {
  const { enqueueGet, getQueueSnapshot, getRow } = await import("./reviewedGetQueue");
  const item: ReviewedMod = {
    id: "figcraft:offline",
    appId: "figcraft",
    name: "Fixed Dark Mode",
    canAdapt: true,
    description: "",
    installed: false,
    canUndo: false,
    phase: "failed",
  };
  const thread = { environmentId: "local", threadId: "blocked-chat" };
  mocks.activeEditor.mockReturnValue(item.appId);
  mocks.connected.mockReturnValueOnce(false);
  mocks.createThread.mockResolvedValueOnce(thread);
  mocks.openModChat.mockClear();
  threadSelection.current = "local:blocked-owner";
  showThreadTab("local:blocked-owner", "editor:figcraft", false);
  try {
    await enqueueGet({
      item,
      appId: item.appId,
      router,
      host,
      catalog: [item],
      install: vi.fn(),
      refresh: vi.fn(),
      latest: () => item,
    });
    await vi.waitFor(() =>
      expect(mocks.openModChat).toHaveBeenCalledExactlyOnceWith(router, thread),
    );
    expect(getRow(item, getQueueSnapshot())).toMatchObject({
      phase: "failed",
      connectAI: true,
      adaptationChat: thread,
    });
    expect(mocks.createThread).toHaveBeenCalledExactlyOnceWith("Mods · Fixed Dark Mode", null);
    expect(mocks.sendTurn).not.toHaveBeenCalled();
  } finally {
    threadSelection.current = null;
    mocks.activeEditor.mockReturnValue(null);
  }
});

it("keeps a late-cancelled install as succeeded when the installer finishes committing", async () => {
  const { cancelGet, enqueueGet, observeGets } = await import("./reviewedGetQueue");
  mocks.activeEditor.mockReturnValue(null);
  mocks.currentModAppChat.mockReturnValue(null);

  const row: ReviewedMod = {
    id: "t3:late-cancel",
    appId: "t3",
    name: "Late Cancel Example",
    description: "Example",
    installed: false,
    canUndo: false,
    phase: "idle",
  };
  let status: ReviewedStatus = { busy: false, canRetry: false, items: [row] };
  const started = Promise.withResolvers<void>();
  const publish = (next: ReviewedStatus) => {
    status = next;
    modJobStore.observe(observeGets(status));
  };

  const done = enqueueGet({
    item: row,
    router,
    host,
    catalog: status.items,
    install: async () => {
      publish({ busy: true, canRetry: false, items: [{ ...row, phase: "building" }] });
      started.resolve();
    },
    refresh: async () => {},
    latest: () => status.items[0],
  });

  await started.promise;
  expect(cancelGet(row.id)).toBe(false);
  // Simulate Electron returning busy=true, phase="cancelled" while the commit is still unwinding.
  publish({ busy: true, canRetry: true, items: [{ ...row, phase: "cancelled" }] });
  const job = modJobStore.list().find((entry) => entry.items[0]?.id === row.id)!;
  expect(job.status).toBe("running");

  // Once the installer finishes committing and goes idle, the job must settle as succeeded.
  publish({
    busy: false,
    canRetry: false,
    items: [{ ...row, installed: true, phase: "installed" }],
  });
  await done;
  expect(modJobStore.get(job.id)?.status).toBe("succeeded");
});

it("settles an early-cancelled install as cancelled once the installer goes idle", async () => {
  const { cancelGet, enqueueGet, observeGets } = await import("./reviewedGetQueue");
  mocks.activeEditor.mockReturnValue(null);
  mocks.currentModAppChat.mockReturnValue(null);

  const row: ReviewedMod = {
    id: "t3:early-cancel",
    appId: "t3",
    name: "Early Cancel Example",
    description: "Example",
    installed: false,
    canUndo: false,
    phase: "idle",
  };
  let status: ReviewedStatus = { busy: false, canRetry: false, items: [row] };
  const started = Promise.withResolvers<void>();
  const publish = (next: ReviewedStatus) => {
    status = next;
    modJobStore.observe(observeGets(status));
  };

  const done = enqueueGet({
    item: row,
    router,
    host,
    catalog: status.items,
    install: async () => {
      publish({ busy: true, canRetry: false, items: [{ ...row, phase: "preparing" }] });
      started.resolve();
    },
    refresh: async () => {},
    latest: () => status.items[0],
  });

  await started.promise;
  expect(cancelGet(row.id)).toBe(false);
  publish({ busy: true, canRetry: true, items: [{ ...row, phase: "cancelled" }] });
  const job = modJobStore.list().find((entry) => entry.items[0]?.id === row.id)!;
  expect(job.status).toBe("running");

  publish({
    busy: false,
    canRetry: true,
    items: [{ ...row, installed: false, phase: "cancelled" }],
  });
  await done;
  expect(modJobStore.get(job.id)?.status).toBe("cancelled");
});

it("runs back-to-back updates one at a time and shows the second as queued", async () => {
  const { enqueueUpdate, getRow } = await import("./reviewedGetQueue");
  const row = (id: string): ReviewedMod => ({
    id,
    appId: "t3",
    name: id,
    description: "",
    installed: true,
    canUndo: false,
    phase: "installed",
  });
  let busy = false;
  const idleWaiters: Array<() => void> = [];
  const idle = () =>
    busy ? new Promise<void>((resolve) => idleWaiters.push(resolve)) : Promise.resolve();
  const order: string[] = [];
  const run = (id: string) => async () => {
    order.push(id);
    busy = true;
  };
  const first = enqueueUpdate("t3:sidebar", idle, run("t3:sidebar"));
  await vi.waitFor(() => expect(order).toEqual(["t3:sidebar"]));
  // The first update is still building in the host.
  const second = enqueueUpdate("t3:picker", idle, run("t3:picker"));
  expect(getRow(row("t3:picker"), new Map())).toMatchObject({
    phase: "waiting",
    operation: "update",
  });
  expect(getRow(row("t3:sidebar"), new Map()).phase).toBe("installed");
  expect(order).toEqual(["t3:sidebar"]);
  busy = false;
  idleWaiters.splice(0).forEach((resolve) => resolve());
  await vi.waitFor(() => expect(order).toEqual(["t3:sidebar", "t3:picker"]));
  expect(getRow(row("t3:picker"), new Map()).phase).toBe("installed");
  busy = false;
  idleWaiters.splice(0).forEach((resolve) => resolve());
  await Promise.all([first, second]);
});

it("does not reject an unsubmitted Get on a stale idle poll, and isolates submission failures with classified toast reasons", async () => {
  const { enqueueGet, markGetSubmitted, observeGets, rejectGetSubmission } =
    await import("./reviewedGetQueue");
  const { jobSummary } = await import("./modJobs");
  mocks.activeEditor.mockReturnValue(null);
  mocks.currentModAppChat.mockReturnValue(null);

  const first: ReviewedMod = {
    id: "figcraft:first",
    appId: "figcraft",
    name: "First mod",
    description: "First",
    installed: false,
    canUndo: false,
    phase: "idle",
  };
  const second: ReviewedMod = {
    id: "t3:second",
    appId: "t3",
    name: "Second mod",
    description: "Second",
    installed: false,
    canUndo: false,
    phase: "idle",
  };
  let status: ReviewedStatus = { busy: false, canRetry: false, items: [first, second] };
  const firstStarted = Promise.withResolvers<void>();
  const firstGate = Promise.withResolvers<void>();
  const secondStarted = Promise.withResolvers<void>();
  const secondGate = Promise.withResolvers<void>();

  const doneFirst = enqueueGet({
    item: first,
    router,
    host,
    catalog: status.items,
    install: async () => {
      firstStarted.resolve();
      await firstGate.promise;
      markGetSubmitted(first.id);
      status = {
        busy: false,
        canRetry: false,
        items: [{ ...first, installed: true, phase: "installed" }, second],
      };
      modJobStore.observe(observeGets(status));
    },
    refresh: async () => {},
    latest: () => status.items.find((r) => r.id === first.id),
  });
  const doneSecond = enqueueGet({
    item: second,
    router,
    host,
    catalog: status.items,
    install: async () => {
      secondStarted.resolve();
      await secondGate.promise;
    },
    refresh: async () => {},
    latest: () => status.items.find((r) => r.id === second.id),
  });

  await Promise.all([firstStarted.promise, secondStarted.promise]);
  // A stale idle poll arriving BEFORE either reviewedInstall registers on the host must not fail either Get.
  const observed = observeGets({ busy: false, canRetry: false, items: [first, second] });
  expect(observed.items.every((item) => item.phase !== "failed")).toBe(true);

  // Failing the second submission must reject ONLY the second mod with its classified disk-space reason.
  rejectGetSubmission(second.id, "Not enough free space. Free space and retry this install.");
  secondGate.resolve();
  await doneSecond;

  const failedJob = modJobStore.list().find((j) => j.items.some((i) => i.id === second.id));
  expect(failedJob?.status).toBe("failed");
  expect(failedJob?.failure).toBe("disk-space");
  expect(jobSummary(failedJob!)).toMatch(/freeing space/i);
  expect(jobSummary(failedJob!)).not.toContain("The install did not finish.");

  // Meanwhile the first mod finishes cleanly once its reviewedInstall returns.
  firstGate.resolve();
  await doneFirst;
  const succeededJob = modJobStore.list().find((j) => j.items.some((i) => i.id === first.id));
  expect(succeededJob?.status).toBe("succeeded");
  expect(mocks.syncInstalledSourceApp).toHaveBeenCalledWith("figcraft");

  // Prerequisite failures read the error directly from ./library without a separate state module.
  mocks.acquireForMod.mockResolvedValueOnce(false);
  mocks.consumePrerequisiteError.mockReturnValueOnce("Could not download FigCraft");
  const blocked: ReviewedMod = {
    ...first,
    id: "figcraft:blocked",
    name: "Blocked mod",
  };
  await enqueueGet({
    item: blocked,
    router,
    host,
    catalog: [blocked],
    install: async () => {},
    refresh: async () => {},
    latest: () => blocked,
  });
  const blockedJob = modJobStore.list().find((j) => j.items.some((i) => i.id === blocked.id));
  expect(blockedJob?.status).toBe("failed");
  expect(blockedJob?.detail).toContain("Could not download FigCraft");
});
