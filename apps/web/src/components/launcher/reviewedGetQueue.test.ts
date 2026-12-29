import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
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
  waitForModAccount: vi.fn(async () => true),
  visitProviderSettings: vi.fn((_: { answer: (id: string) => void }) => () => {}),
  reportUnusableAccount: vi.fn(),
  diagnoseReviewedGet: vi.fn(async () => {}),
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
  diagnoseReviewedGet: mocks.diagnoseReviewedGet,
  captureChat: mocks.captureChat,
  connected: mocks.connected,
  waitForModAccount: mocks.waitForModAccount,
  modAccount: () => undefined,
}));
vi.mock("./providerSettingsReturn", () => ({
  visitProviderSettings: mocks.visitProviderSettings,
  reportUnusableAccount: mocks.reportUnusableAccount,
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

it.each(["app", "fresh", "store", "tool", "left", "environment"])(
  "keeps a repair available without changing the initiating surface (%s)",
  async (surface) => {
    const store = surface === "store" || surface === "tool" || surface === "left";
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
        background: surface === "tool",
        router,
        host,
        catalog: [item],
        install: vi.fn(),
        refresh: vi.fn(),
        latest: () => item,
      });
      expect(mocks.openModChat).not.toHaveBeenCalled();
      if (surface === "fresh" || surface === "store")
        expect(useLauncherThreads.getState().has("local:repair-" + surface)).toBe(false);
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
  mocks.createThread.mockClear();
  mocks.activeEditor.mockReturnValue(item.appId);
  mocks.connected.mockReturnValueOnce(false);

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
    expect(mocks.openModChat).not.toHaveBeenCalled();
    expect(getRow(item, getQueueSnapshot())).toMatchObject({
      phase: "failed",
      connectAI: true,
    });
    expect(mocks.createThread).not.toHaveBeenCalled();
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

  modJobStore.observe(
    observeGets({
      snapshot: { sessionId: "other", sequence: 1 },
      busy: false,
      canRetry: false,
      items: [{ ...first, phase: "installed", installed: true }, second],
    }),
  );
  expect(modJobStore.latestInstall(first)?.status).toBe("running");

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

function burst(label: string, canBatch = true) {
  const rows = Array.from({ length: 5 }, (_, i): ReviewedMod => ({
    id: "t3:" + label + i,
    appId: "t3",
    name: label + i,
    description: label,
    installed: false,
    phase: "idle",
    canUndo: false,
    canBatch,
  }));
  const sent: string[] = [];
  const submit = async (id: string) => {
    sent.push(id);
  };
  return {
    rows,
    sent,
    options: (item: ReviewedMod) => ({
      item,
      router,
      host,
      catalog: rows,
      install: submit,
      latest: () => rows.find((row) => row.id === item.id),
      refresh: async () => {},
    }),
  };
}

it.each([true, false])(
  "overlaps five warm stock requests only on a capable host (%s)",
  async (canBatch) => {
    const { enqueueGet, observeGets, cancelGet } = await import("./reviewedGetQueue");
    const { rows, sent, options } = burst("warm" + canBatch, canBatch);
    const submitted = rows.map(() => Promise.withResolvers<void>());
    const jobs = rows.map((row, index) => {
      const input = options(row);
      return enqueueGet({
        ...input,
        install: async (id) => {
          await input.install(id);
          submitted[index]!.resolve();
        },
      });
    });
    await submitted[canBatch ? rows.length - 1 : 0]!.promise;
    const firstBurst = [...sent];
    const cancellations = cancelGet(rows[1]!.id);
    const items = rows.map((row, i): ReviewedMod =>
      i === 0
        ? { ...row, phase: "failed", error: "Not enough free space" }
        : i === 1
          ? { ...row, phase: "cancelled" }
          : { ...row, phase: "installed", installed: true },
    );
    for (let i = 0; i < rows.length; i++) {
      if (i !== 1 || !cancellations) await submitted[i]!.promise;
      modJobStore.observe(observeGets({ busy: false, canRetry: true, items }));
      await jobs[i];
    }
    expect(firstBurst).toEqual(rows.slice(0, canBatch ? 5 : 1).map((row) => row.id));
    expect(cancellations).toBe(!canBatch);
    const outcomes = rows.map(
      (row) => modJobStore.list().find((job) => job.items[0]?.id === row.id)?.status,
    );
    expect(outcomes).toEqual(["failed", "cancelled", "succeeded", "succeeded", "succeeded"]);
  },
);

it("reconciles an acknowledged idle reply once and never starts an agent for a different app", async () => {
  const { enqueueGet, observeGets, markGetSubmitted } = await import("./reviewedGetQueue");
  for (const scenario of ["wrong-app", "unattributed", "matching"]) {
    const { rows, options } = burst("gap" + scenario);
    const row = rows[0]!;
    mocks.applyReviewedGet.mockClear();
    const refresh = vi.fn(async () => {
      rows[0] = {
        ...row,
        appId: scenario === "wrong-app" ? "figcraft" : "t3",
        canAdapt: true,
        phase: "failed",
        ...(scenario !== "unattributed" && {
          attempt: {
            id: "attempt",
            requestedId: row.id,
            operation: "install" as const,
            phase: "failed" as const,
          },
        }),
      };
    });
    vi.stubGlobal("window", new EventTarget());
    try {
      await enqueueGet({
        ...options(row),
        refresh,
        install: async () => {
          markGetSubmitted(row.id, scenario === "unattributed" ? undefined : "attempt");
          observeGets({ items: [row], busy: false, canRetry: false });
        },
      });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(refresh).toHaveBeenCalledTimes(scenario === "matching" ? 2 : 1);
    expect(mocks.applyReviewedGet).toHaveBeenCalledTimes(scenario === "matching" ? 1 : 0);
  }
});

it.each(["confirmed", "superseded", "cancelled", "disk", "ambiguous", "committed"])(
  "adapts only an attributed prepublication failure (%s)",
  async (outcome) => {
    const { enqueueGet, observeGets, markGetSubmitted } = await import("./reviewedGetQueue");
    const { rows, options } = burst("diagnosis-" + outcome);
    const item = rows[0]!;
    mocks.applyReviewedGet.mockClear();
    mocks.diagnoseReviewedGet.mockClear();
    const attempt = {
      id: "attempt",
      requestedId: item.id,
      operation: "install" as const,
      phase: "failed" as const,
    };
    const failed: ReviewedMod = { ...item, attempt, phase: "failed", failure: { kind: "unknown" } };
    const install = vi.fn(async () => {
      markGetSubmitted(item.id, attempt.id);
      rows[0] = failed;
      observeGets({ busy: false, canRetry: true, items: [failed] });
    });
    const refresh = vi.fn(async () => {
      rows[0] = {
        ...failed,
        canDiagnose: outcome !== "ambiguous",
        attempt: { ...attempt, id: outcome === "superseded" ? "other" : attempt.id },
        phase:
          outcome === "cancelled" ? "cancelled" : outcome === "committed" ? "installed" : "failed",
        installed: outcome === "committed",
        failure: { kind: outcome === "disk" ? "disk-space" : "unknown" },
      };
    });
    await enqueueGet({ ...options(item), install, refresh });
    expect(install).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(outcome === "confirmed" ? 2 : 1);
    expect(mocks.diagnoseReviewedGet).not.toHaveBeenCalled();
    expect(mocks.applyReviewedGet).toHaveBeenCalledTimes(outcome === "confirmed" ? 1 : 0);
    expect(modJobStore.list().find((j) => j.items[0]?.id === item.id)?.status).toBe(
      outcome === "committed" ? "succeeded" : "failed",
    );
  },
);

it.each([
  [{ kind: "unknown", stage: "build", cause: "timeout" } as const],
  [{ kind: "disk-space", stage: "dependencies", cause: "exit" } as const],
  [{ kind: "unknown" } as const],
])("keeps the host's failed step with its reason on the job item (%j)", async (failure) => {
  const { enqueueGet, observeGets, markGetSubmitted } = await import("./reviewedGetQueue");
  const { rows, options } = burst(
    "evidence-" + (failure.kind + ("stage" in failure ? failure.stage : "")),
  );
  const item = rows[0]!;
  const attempt = {
    id: "attempt",
    requestedId: item.id,
    operation: "install" as const,
    phase: "failed" as const,
  };
  const failed: ReviewedMod = { ...item, attempt, phase: "failed", failure, canAdapt: false };
  const install = vi.fn(async () => {
    markGetSubmitted(item.id, attempt.id);
    rows[0] = failed;
    observeGets({ busy: false, canRetry: true, items: [failed] });
  });
  const refresh = vi.fn(async () => {
    rows[0] = failed;
  });
  await enqueueGet({ ...options(item), install, refresh });
  const job = modJobStore.list().find((j) => j.items[0]?.id === item.id);
  expect(job?.status).toBe("failed");
  expect(job?.items[0]).toMatchObject({
    failure: failure.kind,
    ...("stage" in failure && { failureEvidence: { stage: failure.stage, cause: failure.cause } }),
  });
  if (!("stage" in failure))
    expect(job?.items[0]).not.toHaveProperty("failureEvidence", expect.anything());
});

it("tracks per-app batch progress and outcomes while keeping item-level cancellation", async () => {
  const { cancelGet, clearModBatch, enqueueGet, getModBatch, markGetSubmitted, observeGets } =
    await import("./reviewedGetQueue");
  const rows: ReviewedMod[] = ["First", "Second", "Third"].map((name, i) => ({
    id: `figcraft:batch-${i}`,
    appId: "figcraft",
    name,
    description: name,
    installed: false,
    canUndo: false,
    phase: "idle",
  }));
  const gates = rows.map(() => Promise.withResolvers<void>());
  const started = rows.map(() => Promise.withResolvers<void>());
  const liveItems = rows.map((r) => ({ ...r }));
  const jobs = rows.map((row, index) =>
    enqueueGet({
      item: row,
      router,
      host,
      catalog: rows,
      install: async () => {
        started[index]!.resolve();
        await gates[index]!.promise;
        markGetSubmitted(row.id);
        if (index === 0) {
          liveItems[0] = { ...row, installed: true, phase: "installed" };
        } else {
          liveItems[index] = {
            ...row,
            phase: "failed",
            failure: { kind: "disk-space" },
            error: "Not enough free space",
          };
        }
        observeGets({ busy: false, canRetry: false, items: liveItems });
      },
      refresh: async () => {},
      latest: () => liveItems[index],
    }),
  );
  try {
    await started[0]!.promise;
    expect(getModBatch("figcraft")?.items.map((entry) => entry.state)).toEqual([
      "installing",
      "pending",
      "pending",
    ]);
    // Cancel the third queued item independently without stopping the first two.
    expect(cancelGet(rows[2]!.id)).toBe(true);
    expect(getModBatch("figcraft")?.items.map((entry) => entry.state)).toEqual([
      "installing",
      "pending",
      "cancelled",
    ]);
    gates[0]!.resolve();
    await started[1]!.promise;
    expect(getModBatch("figcraft")?.items.map((entry) => entry.state)).toEqual([
      "installed",
      "installing",
      "cancelled",
    ]);
    gates[1]!.resolve();
    await Promise.all(jobs);
    expect(getModBatch("figcraft")?.items.map((entry) => entry.state)).toEqual([
      "installed",
      "attention",
      "cancelled",
    ]);
  } finally {
    for (const gate of gates) gate.resolve();
    clearModBatch("figcraft");
  }
});

it("resumes after a connection without an explicit model using fresh settings, once", async () => {
  const { enqueueGet } = await import("./reviewedGetQueue");
  const { completeConnectAi, readConnectAi } = await import("~/lib/connectAi");
  const { rows, options } = burst("connect");
  const item = { ...rows[0]!, canAdapt: true };
  rows[0] = item;
  mocks.connected.mockReturnValueOnce(false);
  mocks.applyReviewedGet.mockClear();
  const config = {
    settings: {},
    providers: [
      {
        driver: "claudeAgent",
        instanceId: "wrong",
        auth: { status: "authenticated" },
        enabled: true,
      },
      { driver: "codex", instanceId: "right", auth: { status: "authenticated" }, enabled: true },
    ],
  };
  const input = {
    ...options(item),
    host: { currentConfig: () => config } as unknown as typeof host,
  };
  await enqueueGet(input);
  const request = readConnectAi();
  expect(request).toBeTruthy();
  vi.stubGlobal("window", new EventTarget());
  try {
    completeConnectAi("chatgpt", null, request);
    completeConnectAi("chatgpt", null, request);
    await enqueueGet(input);
    expect(mocks.applyReviewedGet).toHaveBeenCalledTimes(1);
    expect(mocks.applyReviewedGet.mock.calls[0]?.at(0)).toMatchObject({ config });
    expect(mocks.applyReviewedGet.mock.calls[0]?.at(7)).toBe("right");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("admits a sibling Get while an agent owns a private copy", async () => {
  const { enqueueGet, observeGets } = await import("./reviewedGetQueue");
  const { rows, options } = burst("late");
  const first = rows[0]!;
  const second = rows[1]!;
  const ack = Promise.withResolvers<void>();
  const acquired = Promise.withResolvers<boolean>();
  const acquiring = Promise.withResolvers<void>();
  const repairing = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const sent = vi.fn(async () => {
    observeGets({
      busy: false,
      canRetry: false,
      items: [{ ...second, installed: true, phase: "installed" }],
    });
  });
  mocks.applyReviewedGet.mockImplementationOnce(async () => {
    repairing.resolve();
    await finish.promise;
  });
  vi.stubGlobal("window", new EventTarget());
  try {
    const a = enqueueGet({ ...options(first), install: async () => ack.resolve() });
    await ack.promise;
    mocks.acquireForMod.mockImplementationOnce(() => {
      acquiring.resolve();
      return acquired.promise;
    });
    const b = enqueueGet({ ...options(second), install: sent });
    await acquiring.promise;
    rows[0] = { ...first, canAdapt: true, phase: "failed" };
    observeGets({ busy: false, canRetry: true, items: rows });
    await repairing.promise;
    acquired.resolve(true);
    await b;
    expect(sent).toHaveBeenCalledTimes(1);
    finish.resolve();
    await Promise.all([a, b]);
    expect(sent).toHaveBeenCalledTimes(1);
  } finally {
    finish.resolve();
    vi.unstubAllGlobals();
  }
});

it("keeps an explicit account that is still loading its models and ignores a stale completion", async () => {
  const { enqueueGet, getQueueSnapshot } = await import("./reviewedGetQueue");
  const { readConnectAi, completeConnectAi } = await import("~/lib/connectAi");
  const { ProviderInstanceId } = await import("@t3tools/contracts/providerInstance");
  const { rows, options } = burst("pinned");
  const item = { ...rows[0]!, canAdapt: true };
  rows[0] = item;
  mocks.connected.mockReturnValueOnce(false).mockReturnValueOnce(false);
  mocks.applyReviewedGet.mockClear();
  const ready = Promise.withResolvers<boolean>();
  mocks.waitForModAccount.mockImplementationOnce(() => ready.promise);
  const input = {
    ...options(item),
    host: {
      currentConfig: () => ({
        providers: [
          {
            driver: "codex",
            instanceId: "other",
            auth: { status: "authenticated" },
            enabled: true,
          },
        ],
      }),
    } as unknown as typeof host,
  };
  await enqueueGet(input);
  completeConnectAi("chatgpt", null, readConnectAi(), ProviderInstanceId.make("selected"));
  expect(mocks.waitForModAccount).toHaveBeenCalledWith(
    input.host,
    "selected",
    expect.any(AbortSignal),
  );
  expect(mocks.applyReviewedGet).not.toHaveBeenCalled();
  vi.stubGlobal("window", new EventTarget());
  try {
    const blocked = getQueueSnapshot().get(item.id);
    blocked?.connectAI?.();
    expect(readConnectAi()).toBeTruthy();
    ready.resolve(true);
    await ready.promise;
    expect(mocks.applyReviewedGet).not.toHaveBeenCalled();
    expect(getQueueSnapshot().get(item.id)?.phase).toBe("failed");
    completeConnectAi("chatgpt", null, readConnectAi(), ProviderInstanceId.make("chosen"));
    await enqueueGet(input);
    expect(mocks.applyReviewedGet).toHaveBeenCalledTimes(1);
    expect(mocks.applyReviewedGet.mock.calls[0]?.at(7)).toBe("chosen");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("routes an explicit Retry after reload to the retained job without submitting another install", async () => {
  const { enqueueGet, hasGet } = await import("./reviewedGetQueue");
  const { rows, options } = burst("resuming");
  const item = rows[0]!;
  const job = modJobStore.begin([item.id], [item])!;
  const thread = { environmentId: "local", threadId: "source-repair" };
  modJobStore.patch(job.id, (j) => ({
    ...j,
    status: "failed",
    asked: true,
    thread,
    chat: "ready",
    repairRequestId: "copy-id",
    repairMessageId: "turn-id",
    items: j.items.map((row) => ({ ...row, phase: "failed", attemptId: "original" })),
  }));
  rows[0] = {
    ...item,
    phase: "failed",
    operation: "install",
    failure: { kind: "conflict" },
    canAdapt: true,
    attempt: { operation: "install", requestedId: item.id, id: "original", phase: "failed" },
  };
  expect(hasGet(item.id)).toBe(true);
  const install = vi.fn(async () => {});
  mocks.applyReviewedGet.mockClear();
  vi.stubGlobal("window", new EventTarget());
  try {
    await enqueueGet({ ...options(item), install });
  } finally {
    vi.unstubAllGlobals();
  }
  expect(install).not.toHaveBeenCalled();
  expect(mocks.applyReviewedGet).toHaveBeenCalledTimes(1);
  expect(mocks.applyReviewedGet.mock.calls[0]?.at(6)).toMatchObject({
    ref: thread,
    messageId: "turn-id",
    requestId: "copy-id",
  });
  expect(modJobStore.get(job.id)?.items[0]?.attemptId).toBe("original");
  expect(modJobStore.get(job.id)?.status).toBe("succeeded");
});

it("never opens empty conversations for unattributed edit races", async () => {
  const { enqueueGet, observeGets } = await import("./reviewedGetQueue");
  const { rows, options, sent } = burst("draft-race");
  mocks.createThread.mockClear();
  mocks.sendTurn.mockClear();
  const failBatch = async (items: ReviewedMod[]) => {
    const sentAll = Promise.withResolvers<void>();
    const jobs = items.map((item) => {
      const input = options(item);
      return enqueueGet({
        ...input,
        install: async (id) => {
          await input.install(id);
          if (sent.length === items.length) sentAll.resolve();
        },
      });
    });
    await sentAll.promise;
    expect(sent.splice(0)).toEqual(items.map((item) => item.id));
    observeGets({
      busy: false,
      canRetry: true,
      items: items.map((item) => ({
        ...item,
        phase: "failed",
        failure: { kind: "draft-changed" },
      })),
    });
    await Promise.all(jobs);
    for (const item of items) expect(modJobStore.latestInstall(item)?.status).toBe("failed");
  };
  await failBatch(rows.slice(0, 3));
  await failBatch(rows.slice(3, 4));
  expect(mocks.createThread).not.toHaveBeenCalled();
  expect(mocks.sendTurn).not.toHaveBeenCalled();
});

it("stops an active repair when another window replaces the exact failed attempt", async () => {
  const { enqueueGet, observeGets } = await import("./reviewedGetQueue");
  const { rows, options } = burst("newer-attempt");
  const first = rows[0]!;
  const item: ReviewedMod = {
    ...first,
    canAdapt: true,
    phase: "failed",
    operation: "install",
    failure: { kind: "conflict" },
    attempt: { id: "old", requestedId: first.id, operation: "install", phase: "failed" },
  };
  rows[0] = item;
  const ready = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  mocks.applyReviewedGet.mockImplementationOnce(async (...args: unknown[]) => {
    const signal = args[3] as AbortSignal;
    ready.resolve(signal);
    await release.promise;
    signal.throwIfAborted();
  });
  const done = enqueueGet(options(item));
  const signal = await ready.promise;
  try {
    observeGets({ busy: false, canRetry: true, items: [item] });
    expect(signal.aborted).toBe(false);
    observeGets({
      busy: false,
      canRetry: true,
      items: [{ ...item, attempt: { ...item.attempt!, id: "new" } }],
    });
    expect(signal.aborted).toBe(true);
  } finally {
    release.resolve();
    await done;
  }
  expect(modJobStore.latestInstall(item)?.status).toBe("cancelled");
});

it("cancels a waiting ticket without letting its callback claim a replacement", async () => {
  const { enqueueUpdate, cancelUpdate } = await import("./reviewedGetQueue");
  const build = Promise.withResolvers<void>();
  const idle = async () => {};
  const first = enqueueUpdate("A", idle, () => build.promise);
  const original = vi.fn(async () => {});
  const replacement = vi.fn(async () => {});
  const cancelled = enqueueUpdate("B", idle, original);
  expect(cancelUpdate("B")).toBe(true);
  const next = enqueueUpdate("B", idle, replacement);
  const duplicate = enqueueUpdate("B", idle, original);
  build.resolve();
  await Promise.all([first, cancelled, next, duplicate]);
  expect(original).not.toHaveBeenCalled();
  expect(replacement).toHaveBeenCalledTimes(1);
  expect(duplicate).toBe(next);
});

it("can cancel the first update while an unrelated host operation is busy", async () => {
  const { enqueueUpdate, cancelUpdate } = await import("./reviewedGetQueue");
  const busy = Promise.withResolvers<void>();
  const run = vi.fn(async () => {});
  const first = enqueueUpdate("first", () => busy.promise, run);
  const cancelled = cancelUpdate("first");
  busy.resolve();
  await first;
  expect(cancelled).toBe(true);
  expect(run).not.toHaveBeenCalled();
});

it("offers account recovery when the provider disconnects before turn creation", async () => {
  const { enqueueGet, getQueueSnapshot, getRow } = await import("./reviewedGetQueue");
  const item: ReviewedMod = {
    id: "t3:disconnected",
    appId: "t3",
    name: "Sidebar",
    canAdapt: true,
    description: "",
    installed: false,
    canUndo: false,
    phase: "failed",
  };
  mocks.connected.mockReturnValueOnce(true);
  mocks.applyReviewedGet.mockRejectedValueOnce(
    new Error("The connected model changed. Choose the account again."),
  );
  await enqueueGet({
    item,
    router,
    host,
    catalog: [item],
    install: vi.fn(),
    refresh: vi.fn(),
    latest: () => item,
  });
  expect(getRow(item, getQueueSnapshot())).toMatchObject({ phase: "failed", connectAI: true });
  expect(modJobStore.latestInstall(item)?.repair).toEqual({ phase: "needs-account" });
});

it("stops covering a card with its finished Get once the card shows a Roll back", async () => {
  const { enqueueGet, getQueueSnapshot, getRow, hasGet, observeGets } =
    await import("./reviewedGetQueue");
  const item: ReviewedMod = {
    id: "t3:new",
    appId: "t3",
    name: "New",
    canAdapt: true,
    description: "",
    installed: false,
    canUndo: true,
    undoReplaced: true,
    phase: "failed",
  };
  mocks.connected.mockReturnValueOnce(true);
  mocks.applyReviewedGet.mockRejectedValueOnce(
    new Error("The connected model changed. Choose the account again."),
  );
  await enqueueGet({
    item,
    router,
    host,
    catalog: [item],
    install: vi.fn(),
    refresh: vi.fn(),
    latest: () => item,
  });
  const status = (row: ReviewedMod) => ({
    items: [row],
    busy: false,
    canRetry: true,
    loading: false,
    snapshot: { sessionId: "host", sequence: 1 },
  });
  observeGets(status(item));
  expect(getRow(item, getQueueSnapshot())).toMatchObject({ connectAI: true });
  const undo: ReviewedMod = { ...item, operation: "undo", phase: "preparing", canAdapt: false };
  expect(observeGets(status(undo)).items).toEqual([undo]);
  expect(hasGet(item.id)).toBe(false);
});

it("clears a failed PDFCraft Retry when its parent is uninstalled and keeps other apps intact", async () => {
  const queue = await import("./reviewedGetQueue");
  const item: ReviewedMod = {
    id: "pdfcraft:ocr",
    appId: "pdfcraft",
    name: "OCR",
    description: "",
    installed: false,
    canUndo: false,
    phase: "idle",
  };
  mocks.activeEditor.mockReturnValue(item.appId);
  await queue.enqueueGet({
    item,
    appId: item.appId,
    host,
    router,
    catalog: [item],
    latest: () => item,
    refresh: async () => {},
    install: async (id) => queue.rejectGetSubmission(id, "Build failed"),
  });
  const failed = modJobStore.latestInstall(item)!;
  expect(queue.getRow(item, queue.getQueueSnapshot()).phase).toBe("failed");
  queue.forgetAppGets("photocraft");
  expect(queue.hasGet(item.id)).toBe(true);
  queue.forgetAppGets(item.appId);
  expect(queue.hasGet(item.id)).toBe(false);
  expect(queue.getRow(item, queue.getQueueSnapshot())).toEqual(item);
  expect(queue.getModBatch(item.appId)).toBeUndefined();
  expect(modJobStore.get(failed.id)?.superseded).toBe(true);
  expect(modJobStore.resume([item.id], failed.id)).toBeUndefined();
});

it("keeps sidebar cancellation in Stopping until a chat-directed recovery settles", async () => {
  const { enqueueGet, getRow, getQueueSnapshot, cancelGet } = await import("./reviewedGetQueue");
  const { rows, options } = burst("cancel-recovery");
  const item = { ...rows[0]!, canAdapt: true };
  rows[0] = item;
  const started = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  mocks.applyReviewedGet.mockImplementationOnce(async () => {
    started.resolve();
    await stopped.promise;
  });
  const run = enqueueGet({ ...options(item), background: true });
  try {
    await started.promise;
    expect(cancelGet(item.id)).toBe(true);
    expect(getRow(item, getQueueSnapshot())).toMatchObject({ phase: "preparing", stopping: true });
    expect(modJobStore.latestInstall(item)?.status).toBe("running");
  } finally {
    stopped.resolve();
    await run;
  }
  expect(getRow(item, getQueueSnapshot()).phase).toBe("cancelled");
  expect(modJobStore.latestInstall(item)?.status).toBe("cancelled");
});

it("submits a fresh Get after an unknown failure was offered to repair", async () => {
  const { enqueueGet, observeGets, markGetSubmitted } = await import("./reviewedGetQueue");
  const { rows, options } = burst("retry-unknown");
  const first = rows[0]!;
  const failed: ReviewedMod = {
    ...first,
    phase: "failed",
    canAdapt: true,
    needsSetup: true,
    selection: [first.id],
    failure: { kind: "unknown" },
    attempt: { id: "old", requestedId: first.id, operation: "install", phase: "failed" },
  };
  rows[0] = failed;
  const install = vi.fn(async () => {
    markGetSubmitted(first.id, "new");
    rows[0] = {
      ...first,
      installed: true,
      phase: "installed",
      attempt: { id: "new", requestedId: first.id, operation: "install", phase: "committed" },
    };
    observeGets({ busy: false, canRetry: false, items: rows });
  });
  await enqueueGet({ ...options(failed), install });
  expect(install).toHaveBeenCalledOnce();
  expect(rows[0]?.attempt?.id).toBe("new");
});

it("continues a waiting change only with the current answer, and says why an account cannot be used", async () => {
  const { enqueueGet, getQueueSnapshot } = await import("./reviewedGetQueue");
  const { readConnectAi } = await import("~/lib/connectAi");
  const item: ReviewedMod = {
    id: "figcraft:endpoint",
    appId: "figcraft",
    name: "Endpoint",
    canAdapt: true,
    description: "",
    installed: false,
    canUndo: false,
    phase: "idle",
  };
  mocks.connected.mockReturnValue(false);
  await enqueueGet({
    item,
    router,
    host: { localId: "local", currentConfig: () => undefined } as never,
    catalog: [item],
    install: vi.fn(),
    refresh: vi.fn(),
    latest: () => item,
  });
  const visit = () => {
    readConnectAi()!.onMoreProviders!(router);
    expect(readConnectAi()).toBeNull();
    return mocks.visitProviderSettings.mock.lastCall![0].answer;
  };
  mocks.applyReviewedGet.mockClear();
  mocks.waitForModAccount.mockResolvedValueOnce(false);
  const superseded = visit();
  superseded("no-models");
  await vi.waitFor(() =>
    expect(mocks.reportUnusableAccount).toHaveBeenCalledExactlyOnceWith(
      "local",
      "no-models",
      router,
    ),
  );
  getQueueSnapshot().get(item.id)!.connectAI!();
  const answer = visit();
  mocks.connected.mockReturnValue(true);
  superseded("old");
  await new Promise(setImmediate);
  expect(mocks.applyReviewedGet).not.toHaveBeenCalled();
  answer("added");
  await vi.waitFor(() => expect(mocks.applyReviewedGet).toHaveBeenCalledOnce());
});
