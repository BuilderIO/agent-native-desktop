import "../../../test/storeAgent";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { modJobStore } from "./modJobs";
import type { ReviewedMod } from "./useReviewedMods";
// Load the queue dependencies up front. The hook itself must read job history after the relaunch fixture is seeded.
import { getQueueSnapshot, subscribeToGets } from "./reviewedGetQueue";

const background = vi.hoisted(() => ({
  registerReviewedModUpdate: vi.fn(),
  openBackgroundAction: vi.fn(),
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

const pendingAppSetup = vi.hoisted(() => vi.fn(() => undefined));
const diagnose = vi.hoisted(() => vi.fn());
vi.mock("./reviewedGet", () => ({ connected: () => false, diagnoseReviewedGet: diagnose }));
const source = vi.hoisted(() => vi.fn());
const trackDesktopEvent = vi.hoisted(() => vi.fn());
vi.mock("../../lib/analytics", () => ({ trackDesktopEvent, classifyErrorCategory: vi.fn() }));
vi.mock("./sourceClient", () => ({ hasSource: true, source }));
vi.mock("./library", () => ({
  noteModChanges: vi.fn(),
  useLibrary: () => ({ tabs: [] }),
  editionTabs: vi.fn(() => []),
  waitForModLoaded: vi.fn(),
  pendingAppSetup,
  activeEditor: () => null,
  editors: [
    { id: "t3" },
    { id: "excalidraw" },
    { id: "hyperframes" },
    { id: "squoosh" },
    { id: "pdfcraft" },
  ],
  acquireForMod: async () => true,
  consumePrerequisiteError: () => undefined,
  syncInstalledSourceApp: async () => {},
}));
vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({}),
}));
vi.mock("./useAdaptationHost", () => ({
  useAdaptationHost: () => ({
    localId: "local",
    config: {},
    currentConfig: () => ({}),
    local: { ready: true },
  }),
}));
vi.mock("./modAppChat", () => ({ currentModAppChat: () => null, openModChat: vi.fn() }));
vi.mock("./SourceModIdeas", () => ({ editorPatchIdea: vi.fn() }));
vi.mock("./modJobGateway", () => ({ modJobGateway: {}, resumeModJobs: vi.fn() }));
const attachChat = vi.hoisted(() => vi.fn());
vi.mock("./modJobChat", () => ({ attachModJobChat: attachChat }));
vi.mock("~/state/environments", () => ({ readPrimaryEnvironmentId: () => "local" }));
vi.mock("react", async (load) => ({
  ...(await load<typeof import("react")>()),
  useEffect: vi.fn(),
  useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
}));
vi.mock("gt-react", async (load) => ({
  ...(await load<typeof import("gt-react")>()),
  useMessages: () => (value: string) => value,
}));

it("offers an interrupted Get again after relaunch, without restarting saved or cancelled mods", async () => {
  const rows = ["first", "second", "saved", "cancelled"].map((name): ReviewedMod => ({
    id: "t3:" + name,
    appId: "t3",
    name,
    phase: "idle",
    installed: false,
    description: name,
    canUndo: false,
  }));
  const [first, second, saved, cancelled] = rows;
  const stale = { ...first!, id: "t3:stale" };
  modJobStore.begin([stale.id], [stale]);
  const interrupted = modJobStore.begin([first!.id], rows)!;
  const thread = { environmentId: "local", threadId: "original" };
  modJobStore.patch(interrupted.id, (job) => ({ ...job, chat: "ready", thread }));
  modJobStore.begin([saved!.id], rows);
  modJobStore.begin([cancelled!.id], rows);
  modJobStore.observe({
    busy: true,
    items: [
      { ...first!, phase: "preparing" },
      { ...saved!, phase: "building" },
      { ...cancelled!, phase: "cancelled" },
    ],
  });
  first!.disabledReason = "Keep or discard your T3 preview first.";
  saved!.installed = true;
  source.mockImplementation(async ({ action, ids }) => {
    if (action === "reviewedInstall") rows.find((row) => row.id === ids[0])!.installed = true;
    return { reviewedStatus: { items: structuredClone(rows), busy: false, canRetry: false } };
  });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    expect(snapshot().items[0]).toMatchObject({
      phase: "idle",
      disabledReason: first!.disabledReason,
    });
    expect(snapshot().canRetry).toBe(false);
    expect(modJobStore.get(interrupted.id)?.status).toBe("failed");
    delete first!.disabledReason;
    await snapshot().refresh();
    expect(snapshot().items.map((row) => row.phase)).toEqual(["failed", "idle", "idle", "idle"]);
    expect(snapshot().canRetry).toBe(true);
    expect(source).toHaveBeenCalledTimes(2);
    await snapshot().install([second!.id]);
    expect(snapshot().items[0]?.phase).toBe("failed");
    const old = 4 * 24 * 60 * 60_000;
    modJobStore.patch(interrupted.id, (job) => ({ ...job, createdAt: job.createdAt - old }));
    await Promise.all([snapshot().retry(first!.id), snapshot().retry(first!.id)]);
    const retried = trackDesktopEvent.mock.calls.findLast(
      ([event, data]) => event === "desktop.mod.install_finished" && data.modId === first!.id,
    );
    expect(retried?.[1].durationMs).toBeLessThan(old);
    expect(source.mock.calls.map(([request]) => request)).toEqual([
      { action: "reviewedList", ids: [] },
      { action: "reviewedList", ids: [] },
      { action: "reviewedInstall", ids: [second!.id], authorized: true },
      { action: "reviewedInstall", ids: [first!.id], authorized: true },
    ]);
    expect(modJobStore.get(interrupted.id)).toMatchObject({
      status: "succeeded",
      thread: { threadId: "install" },
    });
    expect(snapshot().canRetry).toBe(false);
    first!.installed = false;
    await snapshot().refresh();
    expect(snapshot().items[0]?.phase).toBe("idle");
    source.mockResolvedValueOnce({
      reviewedStatus: { hostRecovery: true, items: [stale], busy: false, canRetry: false },
    });
    await snapshot().refresh();
    expect(snapshot().items[0]?.phase).toBe("idle");
    expect(snapshot().canRetry).toBe(false);
    expect(
      trackDesktopEvent.mock.calls
        .filter(([, data]) => data.modId === first!.id)
        .map(([event, data]) => [event, data.action ?? data.outcome]),
    ).toEqual([
      ["desktop.mod.install_finished", "failed"],
      ["desktop.mod.install_started", "retry"],
      ["desktop.mod.install_finished", "succeeded"],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([true, false])(
  "keeps one job per selection and shares only a cold Excalidraw build (cold=%s)",
  async (cold) => {
    const rows = ["code", "dark"].map((name): ReviewedMod => ({
      id: "excalidraw:" + name + String(cold),
      appId: "excalidraw",
      name,
      description: name,
      phase: "idle",
      installed: false,
      canUndo: false,
      ...(cold && { setupGB: 4 }),
    }));
    const dispatched: string[] = [];
    source.mockImplementation(async ({ action, ids }) => {
      if (action === "reviewedInstall") {
        dispatched.push(ids[0]);
        const item = rows.find((row) => row.id === ids[0])!;
        item.phase = "preparing";
      }
      return {
        reviewedStatus: {
          items: structuredClone(rows),
          busy: rows.some((row) => row.phase === "preparing"),
          canRetry: false,
        },
      };
    });
    vi.stubGlobal("window", new EventTarget());
    try {
      const { useReviewedMods: snapshot } = await import("./useReviewedMods");
      await snapshot().refresh();
      const ids = rows.map((row) => row.id);
      const jobs = () =>
        modJobStore
          .list()
          .filter((job) => job.items.some((item) => ids.includes(item.id)))
          .map((job) => job.id)
          .toSorted();
      pendingAppSetup.mockClear();
      const work = snapshot(true, "excalidraw").install([...ids, ids[0]!]);
      const original = jobs();
      expect(original).toHaveLength(2);
      expect(pendingAppSetup).toHaveBeenCalledTimes(2);
      for (const id of original) expect(pendingAppSetup).toHaveBeenCalledWith("excalidraw", id);
      await vi.waitFor(() => expect(dispatched).toEqual(cold ? ids : [ids[0]]));
      Object.assign(rows[0]!, { installed: true, phase: "installed" });
      await snapshot().refresh();
      await vi.waitFor(() => expect(dispatched).toEqual(ids));
      Object.assign(rows[1]!, { installed: true, phase: "installed" });
      await snapshot().refresh();
      await work;
      expect(jobs()).toEqual(original);
      for (const id of original)
        expect(modJobStore.get(id)).toMatchObject({
          status: "succeeded",
          chat: "ready",
          installChat: true,
        });
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it.each([true, false])(
  "retries a failed setup choice in its first chat (bound=%s)",
  async (bound) => {
    const row: ReviewedMod = {
      id: "hyperframes:retry-" + String(bound),
      appId: "hyperframes",
      name: "Narration",
      description: "Narration",
      phase: "idle",
      installed: false,
      canUndo: false,
    };
    let calls = 0;
    source.mockImplementation(async ({ action }) => {
      if (action === "reviewedInstall") {
        row.installed = ++calls === 2;
        row.phase = row.installed ? "installed" : "failed";
      }
      return { reviewedStatus: { items: [{ ...row }], busy: false, canRetry: !row.installed } };
    });
    vi.stubGlobal("window", new EventTarget());
    try {
      const { useReviewedMods: snapshot } = await import("./useReviewedMods");
      await snapshot().refresh();
      await snapshot(true, row.appId).install([row.id]);
      const jobs = () => modJobStore.list().filter((job) => job.items[0]?.id === row.id);
      const original = jobs()[0]!;
      expect(original.status).toBe("failed");
      const thread = { environmentId: "env", threadId: row.id };
      const bind = () =>
        modJobStore.patch(original.id, (job) => ({ ...job, thread, chat: "ready" }));
      if (bound) bind();
      await snapshot().retry(row.id);
      if (!bound) bind();
      expect(calls).toBe(2);
      expect(
        trackDesktopEvent.mock.calls
          .filter(([, data]) => data.modId === row.id)
          .map(([event, data]) => [event, data.action ?? data.outcome]),
      ).toEqual([
        ["desktop.mod.install_started", "install"],
        ["desktop.mod.install_finished", "failed"],
        ["desktop.mod.install_started", "retry"],
        ["desktop.mod.install_finished", "succeeded"],
      ]);
      expect(jobs()).toEqual([
        expect.objectContaining({
          id: original.id,
          status: "succeeded",
          thread: bound ? { environmentId: "local", threadId: "install" } : thread,
        }),
      ]);
      expect(
        modJobStore.forThread(bound ? "local" : "env", bound ? "install" : row.id)?.status,
      ).toBe("succeeded");
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("notes an updated mod as a change for the open app, since it stays installed", async () => {
  const row: ReviewedMod = {
    id: "excalidraw:code",
    appId: "excalidraw",
    name: "Code window",
    description: "Code window",
    phase: "installed",
    installed: true,
    updateAvailable: true,
    canUndo: false,
  };
  source.mockReset().mockImplementation(async ({ action }) => ({
    reviewedStatus: {
      items: [{ ...row, ...(action === "reviewedUpdate" ? { updateAvailable: false } : {}) }],
      busy: false,
      canRetry: false,
    },
  }));
  const { noteModChanges } = await import("./library");
  vi.mocked(noteModChanges).mockClear();
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    await snapshot().update(row.id);
    expect(noteModChanges).toHaveBeenLastCalledWith([
      expect.objectContaining({ id: row.id, appId: "excalidraw" }),
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps an in-flight reviewedInstall authoritative across a concurrent idle poll and isolates sibling IPC rejections", async () => {
  const squoosh: ReviewedMod = {
    id: "squoosh:batch-race",
    appId: "squoosh",
    name: "Compress multiple images",
    description: "Compress multiple images",
    phase: "idle",
    installed: false,
    canUndo: false,
  };
  const pdf: ReviewedMod = {
    id: "pdfcraft:ocr-reject",
    appId: "pdfcraft",
    name: "Compare OCR",
    description: "Compare OCR",
    phase: "idle",
    installed: false,
    canUndo: false,
  };
  const squooshGate = Promise.withResolvers<void>();
  let squooshInstalled = false;
  source
    .mockReset()
    .mockImplementation(async ({ action, ids }: { action: string; ids?: string[] }) => {
      if (action === "reviewedInstall" && ids?.[0] === pdf.id) {
        throw new Error("Check your connection and try again.");
      }
      if (action === "reviewedInstall" && ids?.[0] === squoosh.id) {
        await squooshGate.promise;
        squooshInstalled = true;
      }
      return {
        reviewedStatus: {
          items: [
            {
              ...squoosh,
              installed: squooshInstalled,
              phase: squooshInstalled ? "installed" : "idle",
            },
            pdf,
          ],
          busy: false,
          canRetry: false,
        },
      };
    });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    const { jobSummary } = await import("./modJobs");
    await snapshot().refresh();
    const squooshRun = snapshot().install([squoosh.id]);
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith(
        expect.objectContaining({ action: "reviewedInstall", ids: [squoosh.id] }),
      ),
    );
    // A concurrent idle poll AND a sibling IPC rejection must not fail squoosh.
    await snapshot().refresh();
    await snapshot().install([pdf.id]);
    squooshGate.resolve();
    await squooshRun;

    const squooshRow = snapshot().items.find((r) => r.id === squoosh.id);
    const pdfRow = snapshot().items.find((r) => r.id === pdf.id);
    expect(squooshRow?.installed).toBe(true);
    expect(squooshRow?.phase).toBe("installed");
    expect(pdfRow?.phase).toBe("failed");
    const pdfJob = modJobStore.list().find((j) => j.items.some((i) => i.id === pdf.id));
    expect(pdfJob?.status).toBe("failed");
    expect(pdfJob?.failure).toBe("network");
    const outcomes = trackDesktopEvent.mock.calls
      .filter(
        ([event, data]) =>
          event === "desktop.mod.install_finished" && [squoosh.id, pdf.id].includes(data.modId),
      )
      .map(([, data]) => [data.modId, data.outcome, data.errorCategory]);
    expect(outcomes).toEqual([
      [pdf.id, "failed", "network"],
      [squoosh.id, "succeeded", undefined],
    ]);
    expect(jobSummary(pdfJob!)).toContain("Check your connection and try again.");
  } finally {
    vi.unstubAllGlobals();
  }
});

const row = (appId: string, name: string): ReviewedMod => ({
  id: `${appId}:${name}`,
  appId,
  name,
  description: name,
  phase: "idle",
  installed: false,
  canUndo: false,
});

it("keeps sibling cards usable when one mod's change throws, and reserves the list error for a failed load", async () => {
  const [first, second] = [row("squoosh", "sibling-first"), row("pdfcraft", "sibling-second")];
  let listFails = false;
  source
    .mockReset()
    .mockImplementation(async ({ action, ids }: { action: string; ids?: string[] }) => {
      if (action === "reviewedInstall" && ids?.[0] === first!.id) throw new Error("ipc closed");
      if (action === "reviewedList" && listFails) throw new Error("catalog unavailable");
      return { reviewedStatus: { items: [first, second], busy: false, canRetry: false } };
    });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    await snapshot().install([first!.id]);
    expect(snapshot().error).toBeUndefined();
    expect(snapshot().items.find((item) => item.id === first!.id)?.phase).toBe("failed");
    expect(snapshot().items.find((item) => item.id === second!.id)).toMatchObject({
      phase: "idle",
      installed: false,
    });
    expect(snapshot().loading).toBeFalsy();
    listFails = true;
    await snapshot().refresh();
    expect(snapshot().error).toContain("catalog unavailable");
    listFails = false;
    await snapshot().refresh();
    expect(snapshot().error).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("lets the last Get release the drawing before waiting for its exact change to load", async () => {
  const mod = row("excalidraw", "on-board");
  const library = await import("./library");
  const { hasPendingGets } = await import("./reviewedGetQueue");
  const waiting = Promise.withResolvers<boolean>();
  const paint = vi.mocked(library.waitForModLoaded).mockReturnValueOnce(waiting.promise);
  const tabs = vi.mocked(library.editionTabs).mockReturnValue([
    {
      app: library.editors.find((app) => app.id === mod.appId)!,
      version: "1",
      url: "t3code://excalidraw.artcraft.invalid/",
      pendingMods: new Set([mod.id]),
    },
  ]);
  source.mockReset().mockImplementation(async ({ action }) => ({
    reviewedStatus: {
      items: [action === "reviewedList" ? mod : { ...mod, installed: true, phase: "installed" }],
      busy: false,
      canRetry: false,
    },
  }));
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    const done = snapshot().install([mod.id]);
    await vi.waitFor(() => expect(paint).toHaveBeenCalledWith(mod.id, 8000));
    expect(hasPendingGets(mod.appId, "writes")).toBe(false);
    expect(hasPendingGets(mod.appId)).toBe(true);
    waiting.resolve(true);
    await done;
    expect(getQueueSnapshot().has(mod.id)).toBe(false);
  } finally {
    waiting.resolve(false);
    tabs.mockReturnValue([]);
    vi.unstubAllGlobals();
  }
});

it("withdraws a superseded Get while the guest finishes loading", async () => {
  const mod = row("squoosh", "removed-during-load");
  const loading = Promise.withResolvers<void>();
  const loaded = Promise.withResolvers<"installed">();
  const load = await import("./modLoad");
  using _load = vi.spyOn(load, "modLoadOutcome").mockImplementationOnce(() => {
    loading.resolve();
    return loaded.promise;
  });
  source.mockReset().mockImplementation(async ({ action }) => ({
    reviewedStatus: {
      items: [action === "reviewedList" ? mod : { ...mod, installed: true, phase: "installed" }],
      busy: false,
      canRetry: false,
    },
  }));
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    const { getModBatch } = await import("./reviewedGetQueue");
    await snapshot().refresh();
    const done = snapshot().install([mod.id]);
    await loading.promise;
    const job = modJobStore.latestInstall(mod)!;
    modJobStore.patch(job.id, (current) => ({ ...current, superseded: true }));
    loaded.resolve("installed");
    await done;
    expect(getModBatch(mod.appId)?.items.find((item) => item.id === mod.id)?.state).toBe(
      "cancelled",
    );
  } finally {
    loaded.resolve("installed");
    vi.unstubAllGlobals();
  }
});

it("cancels a Get on the host when Cancel was clicked before the host had registered it", async () => {
  const mod = row("squoosh", "cancel-in-flight");
  const sent = Promise.withResolvers<void>();
  const registered = Promise.withResolvers<void>();
  let sequence = 0;
  const calls: string[] = [];
  source
    .mockReset()
    .mockImplementation(async ({ action, ids }: { action: string; ids?: string[] }) => {
      calls.push(action);
      if (action === "reviewedInstall") {
        sent.resolve();
        await registered.promise;
      }
      return {
        reviewedStatus: {
          snapshot: { sessionId: "cancel", sequence: ++sequence },
          items: [
            action === "reviewedCancel"
              ? { ...mod, phase: "cancelled", operation: "install" }
              : {
                  ...mod,
                  phase: "preparing",
                  operation: "install",
                  ...(action === "reviewedInstall" && {
                    attempt: {
                      id: "accepted",
                      requestedId: mod.id,
                      operation: "install",
                      phase: "pending",
                    },
                  }),
                },
          ],
          busy: action !== "reviewedCancel",
          canRetry: false,
          ...(ids ? {} : {}),
        },
      };
    });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    const get = snapshot().install([mod.id]);
    await sent.promise;
    calls.length = 0;
    await snapshot().cancel(mod.id);
    expect(calls).toEqual([]);
    registered.resolve();
    await get;
    expect(calls).toEqual(["reviewedCancel"]);
    expect(source).toHaveBeenLastCalledWith({
      action: "reviewedCancel",
      ids: [mod.id],
      attemptId: "accepted",
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([true, false])(
  "reports a cancelled Get once when submission rejects (cancel replied first=%s)",
  async (cancelFirst) => {
    const mod = row("squoosh", "cancel-rejected-" + String(cancelFirst));
    const sent = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<void>();
    const cancellation = Promise.withResolvers<void>();
    source.mockReset().mockImplementation(async ({ action }) => {
      if (action === "reviewedInstall") {
        sent.resolve();
        await reply.promise;
      }
      if (action === "reviewedCancel") await cancellation.promise;
      return { reviewedStatus: { items: [mod], busy: false, canRetry: false } };
    });
    vi.stubGlobal("window", new EventTarget());
    try {
      const { useReviewedMods: snapshot } = await import("./useReviewedMods");
      await snapshot().refresh();
      const get = snapshot().install([mod.id]);
      await sent.promise;
      const cancel = snapshot().cancel(mod.id);
      if (cancelFirst) {
        cancellation.resolve();
        await cancel;
      }
      reply.reject(new Error("network failure"));
      await get;
      cancellation.resolve();
      await cancel;
      await snapshot().refresh();
      expect(snapshot().items[0]?.phase).toBe("cancelled");
      expect(
        trackDesktopEvent.mock.calls
          .filter(
            ([event, data]) => event === "desktop.mod.install_finished" && data.modId === mod.id,
          )
          .map(([, data]) => data.outcome),
      ).toEqual(["cancelled"]);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it.each([true, false])(
  "reconciles a stale Get once without silently changing revisions (published %s)",
  async (published) => {
    const mod = row("squoosh", "stale-" + published);
    const attempt = { id: "original", requestedId: mod.id, operation: "install" };
    const failed = {
      ...mod,
      phase: "failed",
      attempt: { ...attempt, phase: "failed" },
      failure: { kind: "stale-revision" },
    };
    const reply = (item: unknown) => ({
      reviewedStatus: { items: [item], busy: false, canRetry: false },
    });
    diagnose.mockClear();
    source
      .mockReset()
      .mockResolvedValueOnce(reply(mod))
      .mockResolvedValueOnce(reply(failed))
      .mockResolvedValueOnce(
        reply(
          published
            ? {
                ...mod,
                installed: true,
                phase: "installed",
                attempt: { ...attempt, phase: "committed" },
              }
            : failed,
        ),
      );
    vi.stubGlobal("window", new EventTarget());
    try {
      const { useReviewedMods: snapshot } = await import("./useReviewedMods");
      await snapshot().refresh();
      await snapshot().install([mod.id]);
      expect(source.mock.calls.map(([req]) => req.action)).toEqual([
        "reviewedList",
        "reviewedInstall",
        "reviewedList",
      ]);
      expect(diagnose).toHaveBeenCalledTimes(published ? 0 : 1);
      const job = modJobStore.latestInstall(mod);
      expect(job?.thread?.threadId).toBe("install");
      expect(job?.status).toBe(published ? "succeeded" : "failed");
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("does not cancel a Get that nobody cancelled", async () => {
  const mod = row("squoosh", "no-cancel");
  const calls: string[] = [];
  source.mockReset().mockImplementation(async ({ action }: { action: string }) => {
    calls.push(action);
    return {
      reviewedStatus: {
        items: [{ ...mod, installed: action === "reviewedInstall", phase: "idle" }],
        busy: false,
        canRetry: false,
      },
    };
  });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    await snapshot().install([mod.id]);
    expect(calls).not.toContain("reviewedCancel");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("marks a failed Undo on that app's mods only, keeps them installed, and clears it on the next attempt", async () => {
  const mine = [row("squoosh", "undo-a"), row("squoosh", "undo-b")].map((item) => ({
    ...item,
    installed: true,
    canUndo: true,
  }));
  const other = { ...row("pdfcraft", "undo-other"), installed: true, canUndo: true };
  let fail = true;
  source.mockReset().mockImplementation(async ({ action }: { action: string }) => {
    if (action === "reviewedUndo" && fail) throw new Error("ipc closed");
    return {
      reviewedStatus: {
        items: [...mine, other].map((item) => ({
          ...item,
          canUndo: action === "reviewedUndo" ? item.appId !== "squoosh" : true,
        })),
        busy: false,
        canRetry: false,
      },
    };
  });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    await snapshot().undo("squoosh");
    const rows = snapshot().items;
    expect(snapshot().error).toBeUndefined();
    expect(rows.filter((item) => item.undoError).map((item) => item.id)).toEqual(
      mine.map((item) => item.id),
    );
    expect(rows.every((item) => item.installed && item.phase === "idle")).toBe(true);
    expect(rows.find((item) => item.id === other.id)?.undoError).toBeUndefined();
    fail = false;
    await snapshot().undo("squoosh");
    expect(snapshot().items.some((item) => item.undoError)).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("uses the host ordering for reversed replies and ignores late snapshots from a restarted host", async () => {
  const mod = row("squoosh", "ordered");
  const reply = (sessionId: string, sequence: number, installed: boolean) => ({
    reviewedStatus: {
      snapshot: { sessionId, sequence },
      items: [{ ...mod, installed, phase: installed ? "installed" : "idle" }],
      busy: false,
      canRetry: false,
    },
  });
  const pending = Promise.withResolvers<ReturnType<typeof reply>>();
  const old = Promise.withResolvers<ReturnType<typeof reply>>();
  source
    .mockReset()
    .mockResolvedValueOnce(reply("one", 1, false))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(reply("one", 2, false))
    .mockResolvedValueOnce(reply("one", 2, false))
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(reply("two", 1, false));
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    const first = snapshot().refresh();
    await snapshot().refresh();
    pending.resolve(reply("one", 3, true));
    await first;
    expect(snapshot().items[0]?.installed).toBe(true);
    await snapshot().refresh();
    expect(snapshot().items[0]?.installed).toBe(true);
    const beforeRestart = snapshot().refresh();
    await snapshot().refresh();
    old.resolve(reply("one", 4, true));
    await beforeRestart;
    expect(snapshot().items[0]?.installed).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("preserves a newer sibling install when an older removal request rejects", async () => {
  const removing = { ...row("squoosh", "remove"), installed: true, phase: "installed" as const };
  const sibling = row("pdfcraft", "other-window");
  const removal = Promise.withResolvers<never>();
  const reply = (sequence: number) => ({
    reviewedStatus: {
      snapshot: { sessionId: "siblings", sequence },
      items: [
        removing,
        sequence === 1 ? sibling : { ...sibling, installed: true, phase: "installed" },
      ],
      busy: false,
      canRetry: false,
    },
  });
  source
    .mockReset()
    .mockResolvedValueOnce(reply(1))
    .mockReturnValueOnce(removal.promise)
    .mockResolvedValueOnce(reply(2));
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    const pending = snapshot().remove(removing.id);
    await snapshot().refresh();
    removal.reject(new Error("connection lost"));
    await pending;
    expect(snapshot().items[0]).toMatchObject({
      id: removing.id,
      phase: "failed",
      installed: true,
    });
    expect(snapshot().items[1]).toMatchObject({
      id: sibling.id,
      phase: "installed",
      installed: true,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("shows another window's retry without reusing this window's failed Get", async () => {
  const mod = row("squoosh", "other-retry");
  const attempt = { id: "first", requestedId: mod.id, operation: "install" } as const;
  const reply = (sequence: number, item: ReviewedMod) => ({
    reviewedStatus: {
      snapshot: { sessionId: "retry", sequence },
      items: [item],
      busy: item.phase === "building",
      canRetry: item.phase === "failed",
    },
  });
  source
    .mockReset()
    .mockResolvedValueOnce(reply(1, mod))
    .mockResolvedValueOnce(
      reply(2, { ...mod, phase: "failed", attempt: { ...attempt, phase: "failed" } }),
    )
    .mockResolvedValueOnce(
      reply(3, {
        ...mod,
        phase: "building",
        attempt: { ...attempt, id: "other", phase: "pending" },
      }),
    )
    .mockResolvedValueOnce(
      reply(4, {
        ...mod,
        installed: true,
        phase: "installed",
        attempt: { ...attempt, id: "other", phase: "committed" },
      }),
    );
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    await snapshot().install([mod.id]);
    expect(snapshot().items[0]?.phase).toBe("failed");
    await snapshot().refresh();
    expect(snapshot().items[0]).toMatchObject({ phase: "building", attempt: { id: "other" } });
    await snapshot().refresh();
    expect(snapshot().items[0]?.installed).toBe(true);
    expect(
      modJobStore.list().find((job) => job.items.some((item) => item.id === mod.id))?.status,
    ).toBe("failed");
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  "conflict",
  "unknown",
  "changed",
  "removed",
  "replacement",
  "cancelled",
  "disk-space",
  "wrong-id",
  "no-ack",
  "refresh-error",
  "blocked",
] as const)(
  "diagnoses only a confirmed failed Update and leaves the installed revision intact (%s)",
  async (scenario) => {
    const id = "excalidraw:update-" + scenario;
    const saved: ReviewedMod = {
      id,
      appId: "excalidraw",
      name: "Dark mode",
      description: "Dark mode",
      installed: true,
      updateAvailable: true,
      phase: "installed",
      canUndo: false,
    };
    const failure: ReviewedMod = {
      ...saved,
      phase: "failed",
      operation: "update",
      failure: {
        kind:
          scenario === "conflict"
            ? "conflict"
            : scenario === "disk-space"
              ? "disk-space"
              : "unknown",
      },
      attempt: {
        operation: "update",
        id: "current-" + scenario,
        phase: "failed",
        requestedId: scenario === "wrong-id" ? "different" : id,
      },
    };
    const fresh: ReviewedMod = {
      ...failure,
      canDiagnose: scenario !== "blocked",
      installed: scenario !== "removed",
      updateAvailable: scenario !== "replacement",
      phase: scenario === "cancelled" ? "cancelled" : "failed",
      attempt: { ...failure.attempt!, id: scenario === "changed" ? "other" : failure.attempt!.id },
    };
    const thread = { environmentId: "local", threadId: id + "-chat" };
    let requested = 0;
    source.mockReset().mockImplementation(async ({ action }) => {
      let row = saved;
      if (action === "reviewedUpdate") {
        requested++;
        if (scenario === "no-ack") return {};
        row = requested === 1 ? failure : { ...saved, updateAvailable: false };
      } else if (requested === 1) {
        if (scenario === "refresh-error") throw new Error("fixture unavailable");
        row = fresh;
      }
      return { reviewedStatus: { items: [row], busy: false, canRetry: true } };
    });
    diagnose.mockClear().mockImplementation(async (_host, _item, _items, _jobId, _signal, bind) => {
      bind(thread);
    });
    trackDesktopEvent.mockClear();
    vi.stubGlobal("window", new EventTarget());
    try {
      const { useReviewedMods: snapshot } = await import("./useReviewedMods");
      await snapshot().refresh();
      expect(diagnose).not.toHaveBeenCalled();
      await snapshot().update(id);
      const eligible = scenario === "conflict" || scenario === "unknown";
      expect(diagnose).toHaveBeenCalledTimes(eligible ? 1 : 0);
      if (eligible) {
        expect(snapshot().items[0]).toMatchObject({
          installed: true,
          updateAvailable: true,
          phase: "failed",
          adaptationChat: thread,
        });
        const job = modJobStore.list().find((job) => job.items[0]?.id === id);
        expect(modJobStore.resume([id], job?.id)).toBeUndefined();
        expect(job).toMatchObject({
          kind: "update",
          status: "failed",
          thread,
          asked: true,
          items: [{ attemptId: failure.attempt!.id }],
        });
        await snapshot().refresh();
        expect(diagnose).toHaveBeenCalledTimes(1);
        await snapshot().retry(id);
        expect(requested).toBe(2);
        expect(snapshot().items[0]?.adaptationChat).toBeUndefined();
      }
      expect(
        source.mock.calls
          .map(([input]) => input.action)
          .every((action) => ["reviewedUpdate", "reviewedList"].includes(action)),
      ).toBe(true);
      expect(trackDesktopEvent).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("withdraws a pending explanation if another update takes ownership while chat is opening", async () => {
  const id = "excalidraw:held-update";
  const saved: ReviewedMod = {
    id,
    appId: "excalidraw",
    name: "Code",
    description: "Code",
    installed: true,
    updateAvailable: true,
    phase: "installed",
    canUndo: false,
  };
  let current = saved;
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "reviewedUpdate")
      current = {
        ...saved,
        operation: "update",
        phase: "failed",
        attempt: { id: "first", requestedId: id, operation: "update", phase: "failed" },
        failure: { kind: "conflict" },
        canDiagnose: true,
      };
    return { reviewedStatus: { items: [structuredClone(current)], busy: false, canRetry: true } };
  });
  const opening = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  diagnose.mockImplementationOnce(async (_host, _row, _items, _job, signal: AbortSignal) => {
    opening.resolve(signal);
    await release.promise;
    signal.throwIfAborted();
  });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    const pending = snapshot().update(id);
    try {
      const signal = await opening.promise;
      current = { ...current, attempt: { ...current.attempt!, id: "other" } };
      await snapshot().refresh();
      expect(signal.aborted).toBe(true);
      expect(snapshot().items[0]?.adaptationChat).toBeUndefined();
    } finally {
      release.resolve();
      await pending;
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it("holds a queued update through five lost polls and records one late commit after cancel", async () => {
  const mod = row("t3", "lost-contact");
  const next = { ...row("t3", "queued"), installed: true, updateAvailable: true };
  const attempt = { id: "building", requestedId: mod.id, operation: "install" } as const;
  const started = Promise.withResolvers<void>();
  let sequence = 0;
  let building = false;
  let disconnected = false;
  let committed = false;
  const submissions: boolean[] = [];
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "reviewedInstall") {
      building = true;
      started.resolve();
    }
    if (action === "reviewedUpdate") submissions.push(committed);
    if (disconnected) throw new Error("offline");
    return {
      reviewedStatus: {
        snapshot: { sessionId: "lost-contact", sequence: ++sequence },
        items: [
          building || committed
            ? {
                ...mod,
                installed: committed,
                phase: committed ? "installed" : "building",
                attempt: { ...attempt, phase: committed ? "committed" : "pending" },
              }
            : mod,
          next,
        ],
        busy: building,
        canRetry: false,
      },
    };
  });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    const work = snapshot().install([mod.id]);
    await started.promise;
    await snapshot().cancel(mod.id);
    const queued = snapshot().update(next.id);
    disconnected = true;
    for (let i = 0; i < 5; i++) await snapshot().refresh();
    const busy = snapshot().busy;
    disconnected = building = false;
    committed = true;
    await snapshot().refresh();
    await Promise.all([work, queued]);
    expect(busy).toBe(true);
    expect(submissions).toEqual([true]);
    expect(modJobStore.latestInstall(mod)?.status).toBe("succeeded");
    expect(
      trackDesktopEvent.mock.calls
        .filter(
          ([event, data]) => event === "desktop.mod.install_finished" && data.modId === mod.id,
        )
        .map(([, data]) => data.outcome),
    ).toEqual(["succeeded"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

function installedMod(appId: string, name: string): ReviewedMod {
  return { ...row(appId, name), installed: true, updateAvailable: true, phase: "installed" };
}

it("submits the first host-owned Update during another app's build and cancels its exact attempt", async () => {
  const active = { ...installedMod("t3", "active"), phase: "building" as const };
  const first = installedMod("excalidraw", "first");
  const next = installedMod("t3", "next");
  let items = [active, first, next];
  let busy = true;
  let sequence = 0;
  source.mockReset().mockImplementation(async ({ action, ids }) => {
    if (action === "reviewedUpdate") {
      items = items.map((row): ReviewedMod =>
        row.id !== ids[0]
          ? row
          : {
              ...row,
              phase: "waiting",
              operation: "update",
              attempt: {
                id: "pending-" + row.id,
                requestedId: row.id,
                phase: "pending",
                operation: "update",
              },
            },
      );
    }
    if (action === "reviewedCancel")
      items = items.map((row): ReviewedMod =>
        row.id !== ids[0] ? row : { ...row, phase: "cancelled" },
      );
    return {
      reviewedStatus: {
        items,
        busy,
        hostUpdates: true,
        snapshot: { sessionId: "busy", sequence: ++sequence },
      },
    };
  });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    const pending = [
      snapshot().update(first.id),
      snapshot().update(first.id),
      snapshot().update(next.id),
    ];
    try {
      expect(source.mock.calls.slice(1).map(([request]) => request)).toEqual([
        { action: "reviewedUpdate", ids: [first.id] },
        { action: "reviewedUpdate", ids: [next.id] },
      ]);
      await Promise.all(pending);
      expect(snapshot().items[1]).toMatchObject({ installed: true, phase: "waiting" });
      await snapshot().update(first.id);
      const shown = snapshot();
      await shown.cancel(first.id);
      expect(source.mock.calls.slice(3).map(([request]) => request)).toEqual([
        { action: "reviewedCancel", ids: [first.id], attemptId: "pending-" + first.id },
      ]);
      expect(snapshot().items[1]).toMatchObject({ installed: true, phase: "cancelled" });
      expect(snapshot().items[2]?.phase).toBe("waiting");
      items = items.map((item) =>
        item.id === first.id
          ? {
              ...item,
              phase: "waiting",
              attempt: { ...item.attempt!, id: "newer" },
            }
          : item,
      );
      await snapshot().refresh();
      await shown.cancel(first.id);
      expect(source).toHaveBeenLastCalledWith({ action: "reviewedList", ids: [] });
    } finally {
      busy = false;
      items = [];
      await snapshot().refresh();
      await Promise.allSettled(pending);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["winner", "lost", "missing", "error", "other-chat", "superseded", "cancelled"] as const)(
  "reconciles a fresh host-owned Update only on an exact diagnosis claim (%s)",
  async (scenario) => {
    const saved = installedMod("excalidraw", scenario);
    const attempt = {
      id: "claim-" + scenario,
      requestedId: saved.id,
      operation: "update",
      phase: "failed",
    } as const;
    const thread = {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("winner"),
    };
    const failed: ReviewedMod = {
      ...saved,
      phase: "failed",
      operation: "update",
      attempt,
      failure: { kind: scenario === "winner" ? "unknown" : "conflict" },
      canDiagnose: true,
    };
    let current: ReviewedMod = saved;
    let sequence = 0;
    const started = Promise.withResolvers<void>();
    const ack = Promise.withResolvers<{ claimed?: boolean }>();
    const sent = vi.fn();
    const claims: unknown[] = [];
    source.mockReset().mockImplementation(async (input) => {
      if (input.action === "reviewedUpdate") {
        current = {
          ...saved,
          phase: "waiting",
          operation: "update",
          attempt: { ...attempt, phase: "pending" },
        };
      }
      if (input.action === "reviewedClaimDiagnosis") {
        claims.push(input);
        started.resolve();
        await ack.promise;
        if (scenario === "error") throw new Error("Claim unavailable");
        return ack.promise;
      }
      return {
        reviewedStatus: {
          items: [current],
          hostUpdates: true,
          busy: false,
          snapshot: { sessionId: scenario, sequence: ++sequence },
        },
      };
    });
    diagnose
      .mockReset()
      .mockImplementation(async (_host, _row, _items, _job, signal, bind, _provider, claim) => {
        if (await claim(thread)) {
          signal.throwIfAborted();
          sent();
          bind(thread);
        }
      });
    vi.stubGlobal("window", new EventTarget());
    try {
      const { useReviewedMods: snapshot } = await import("./useReviewedMods");
      await snapshot().refresh();
      await snapshot().update(saved.id);
      expect(source).toHaveBeenLastCalledWith({ action: "reviewedUpdate", ids: [saved.id] });
      source.mockClear();
      current = failed;
      const replay = snapshot().refresh();
      try {
        await Promise.race([started.promise, replay]);
        expect(claims).toEqual([
          {
            action: "reviewedClaimDiagnosis",
            ids: [saved.id],
            attemptId: attempt.id,
            diagnosisThread: thread,
          },
        ]);
        await snapshot().refresh();
        const winning =
          scenario === "other-chat" || scenario === "lost"
            ? { ...thread, environmentId: EnvironmentId.make("elsewhere") }
            : thread;
        current = {
          ...failed,
          canDiagnose: false,
          ...(scenario !== "superseded" && { diagnosisThread: winning }),
          ...(scenario === "superseded" && { attempt: { ...attempt, id: "newer" } }),
          ...(scenario === "cancelled" && { phase: "cancelled" as const }),
        };
        await snapshot().refresh();
        source.mockResolvedValueOnce({
          reviewedStatus: {
            items: [{ ...failed, attempt: { ...attempt, id: "older" } }],
            hostUpdates: true,
            busy: false,
            snapshot: { sessionId: scenario, sequence: 1 },
          },
        });
        await snapshot().refresh();
        expect(sent).not.toHaveBeenCalled();
        expect(snapshot().items[0]?.adaptationChat).toEqual(
          scenario === "cancelled" || scenario === "superseded" ? undefined : winning,
        );
      } finally {
        ack.resolve(scenario === "missing" ? {} : { claimed: scenario !== "lost" });
        await replay;
      }
      await snapshot().refresh();
      expect(sent).toHaveBeenCalledTimes(scenario === "winner" ? 1 : 0);
      expect(claims).toHaveLength(1);
      expect(snapshot().items[0]?.installed).toBe(true);
      expect(
        source.mock.calls.every(([input]) =>
          ["reviewedList", "reviewedClaimDiagnosis"].includes(input.action),
        ),
      ).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("reopens the exact legacy explanation without claiming or sending it again on a host-owned Update", async () => {
  const item = installedMod("excalidraw", "legacy-explanation");
  const failed: ReviewedMod = {
    ...item,
    phase: "failed",
    operation: "update",
    canDiagnose: true,
    attempt: { id: "legacy-update", requestedId: item.id, operation: "update", phase: "failed" },
    failure: { kind: "conflict" },
  };
  const thread = { environmentId: "local", threadId: "original-explanation" };
  const job = modJobStore.recordFailedUpdate(failed)!;
  modJobStore.patch(job.id, (current) => ({ ...current, thread, chat: "ready", asked: true }));
  source
    .mockReset()
    .mockResolvedValue({ reviewedStatus: { items: [failed], hostUpdates: true, busy: false } });
  diagnose.mockClear();
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    await snapshot().refresh();
    expect(snapshot().items[0]).toMatchObject({ installed: true, adaptationChat: thread });
    expect(diagnose).not.toHaveBeenCalled();
    expect(source.mock.calls.map(([input]) => input.action)).toEqual([
      "reviewedList",
      "reviewedList",
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("keeps a restored host-owned Update with missing history available for manual help only", async () => {
  const item = installedMod("excalidraw", "missing-history");
  const failed: ReviewedMod = {
    ...item,
    phase: "failed",
    operation: "update",
    canDiagnose: true,
    attempt: { id: "unclaimed-update", requestedId: item.id, operation: "update", phase: "failed" },
    failure: { kind: "unknown" },
  };
  const thread = { environmentId: "local", threadId: "manual-help" };
  attachChat.mockReset().mockImplementation(async (_store, jobId) => {
    modJobStore.patch(jobId, (job) => ({ ...job, thread, chat: "ready" }));
    return thread;
  });
  source
    .mockReset()
    .mockResolvedValue({ reviewedStatus: { items: [failed], hostUpdates: true, busy: false } });
  diagnose.mockClear();
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    await snapshot().refresh();
    expect(snapshot().items[0]).toMatchObject({
      installed: true,
      phase: "failed",
      attempt: failed.attempt,
      adaptationChat: thread,
    });
    expect(modJobStore.forThread(thread.environmentId, thread.threadId)).toMatchObject({
      kind: "update",
      status: "failed",
      asked: false,
    });
    expect(attachChat).toHaveBeenCalledTimes(1);
    expect(diagnose).not.toHaveBeenCalled();
    expect(source.mock.calls.map(([input]) => input.action)).toEqual([
      "reviewedList",
      "reviewedList",
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["final", "publishing", "unconfirmed", "wrong-target", "activated"] as const)(
  "tracks Get cancellation by attempt while a sibling builds (%s)",
  async (outcome) => {
    const mod = { ...row("excalidraw", "slides-" + outcome), canBatch: true };
    const sibling = row("excalidraw", "code");
    const accepted = Promise.withResolvers<void>();
    const retried = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let current: ReviewedMod = mod;
    let busy = true;
    let sequence = 0;
    let installs = 0;
    const reply = () => ({
      reviewedStatus: {
        snapshot: { sessionId: mod.id, sequence: ++sequence },
        busy,
        canRetry: false,
        items: [current, { ...sibling, phase: busy ? "building" : "installed", installed: !busy }],
      },
    });
    source.mockReset().mockImplementation(async ({ action }) => {
      if (action === "reviewedInstall") {
        installs++;
        current = {
          ...mod,
          phase: "preparing",
          operation: "install",
          attempt: {
            id: mod.id + installs,
            requestedId: mod.id,
            operation: "install",
            phase: "pending",
          },
        };
      }
      if (action === "reviewedCancel") {
        current =
          outcome === "publishing"
            ? { ...current, phase: "building" }
            : {
                ...current,
                phase: "cancelled",
                attempt: {
                  ...current.attempt!,
                  phase: "cancelled",
                  ...(outcome === "wrong-target" && { requestedId: sibling.id }),
                },
                ...((outcome === "final" || outcome === "wrong-target") && {
                  finalCancellation: true,
                }),
              };
        const delayed = reply();
        await release.promise;
        return delayed;
      }
      return reply();
    });
    const unsubscribe = subscribeToGets(() => {
      const attempt = getQueueSnapshot().get(mod.id)?.attempt;
      if (attempt?.phase === "accepted") {
        if (attempt.attemptId === mod.id + "1") accepted.resolve();
        if (attempt.attemptId === mod.id + "2") retried.resolve();
      }
    });
    trackDesktopEvent.mockClear();
    vi.stubGlobal("window", new EventTarget());
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    const work: Promise<void>[] = [];
    try {
      await snapshot().refresh();
      work.push(snapshot().install([mod.id]));
      await accepted.promise;
      const shown = snapshot();
      const cancelling = shown.cancel(mod.id);
      work.push(cancelling);
      expect(snapshot().items[0]?.stopping).toBe(true);
      expect(source).toHaveBeenLastCalledWith({
        action: "reviewedCancel",
        ids: [mod.id],
        attemptId: mod.id + "1",
      });
      work.push(shown.cancel(mod.id));
      await snapshot().refresh();
      expect(snapshot().items[1]?.phase).toBe("building");
      if (outcome === "final") {
        // A newer list can prove cancellation before the original Cancel reply returns.
        expect(snapshot().items[0]?.phase).toBe("cancelled");
        await work[0];
        expect(modJobStore.latestInstall(mod)?.status).toBe("cancelled");
        work.push(snapshot().retry(mod.id));
        await retried.promise;
        work.push(shown.cancel(mod.id));
      } else {
        expect(snapshot().items[0]?.phase).not.toBe("cancelled");
        expect(modJobStore.latestInstall(mod)?.status).toBe("running");
      }
      release.resolve();
      await cancelling;
      expect(source.mock.calls.filter(([input]) => input.action === "reviewedCancel")).toHaveLength(
        1,
      );
      expect(snapshot().items[0]?.attempt?.id).toBe(mod.id + (outcome === "final" ? "2" : "1"));
      if (outcome === "publishing") {
        expect(snapshot().items[0]).toMatchObject({ phase: "building", applying: true });
        expect(snapshot().items[0]?.stopping).not.toBe(true);
      }
      current = {
        ...mod,
        installed: true,
        phase: "installed",
        attempt: {
          ...current.attempt!,
          requestedId: mod.id,
          phase: outcome === "activated" ? "activated" : "committed",
        },
      };
      await snapshot().refresh();
      await Promise.all(work);
      expect(modJobStore.latestInstall(mod)?.status).toBe("succeeded");
      expect(
        trackDesktopEvent.mock.calls
          .filter(
            ([event, data]) => event === "desktop.mod.install_finished" && data.modId === mod.id,
          )
          .map(([, data]) => data.outcome),
      ).toEqual(outcome === "final" ? ["cancelled", "succeeded"] : ["succeeded"]);
    } finally {
      release.resolve();
      busy = false;
      current = { ...current, installed: true, phase: "installed" };
      await snapshot().refresh();
      await Promise.allSettled(work);
      unsubscribe();
      vi.unstubAllGlobals();
    }
  },
);

it("does not submit Update until an agent claims the exact selection, then waits for its own committed receipt", async () => {
  const item = installedMod("excalidraw", "held");
  const submitted = Promise.withResolvers<void>();
  const claim = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<string>();
  const attempt = { id: "update", requestedId: item.id, operation: "update" };
  let current: unknown = item;
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "reviewedUpdate") {
      current = {
        ...item,
        operation: "update",
        phase: "waiting",
        attempt: { ...attempt, phase: "pending" },
      };
      submitted.resolve();
    }
    return {
      reviewedStatus: { items: [current], hostUpdates: true, busy: false, canRetry: false },
    };
  });
  background.runBackgroundAction.mockImplementationOnce(async (req) => {
    expect(req).toMatchObject({
      appId: item.appId,
      modId: item.id,
      action: "update",
      retryable: false,
    });
    await claim.promise;
    req.onThread?.({
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("background"),
    });
    const result = await req.execute(new AbortController().signal);
    receipt.resolve(result.status);
    return result;
  });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    const run = snapshot().update(item.id);
    expect(source.mock.calls.map(([req]) => req.action)).toEqual(["reviewedList"]);
    claim.resolve();
    await submitted.promise;
    await run;
    current = { ...item, updateAvailable: false, attempt: { ...attempt, phase: "committed" } };
    await snapshot().refresh();
    expect(await receipt.promise).toBe("ok");
    expect(source.mock.calls.filter(([req]) => req.action === "reviewedUpdate")).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["cancelled", "wrong-thread", "changed", "no-claim", "superseded"])(
  "does not credit an unauthorized or replaced update (%s)",
  async (scenario) => {
    const item = installedMod("excalidraw", "guard-" + scenario);
    const attempt = { operation: "update", requestedId: item.id, id: "before", phase: "failed" };
    let current: unknown = item;
    const receipt = Promise.withResolvers<string>();
    const claim = Promise.withResolvers<void>();
    source.mockReset().mockImplementation(async ({ action }) => {
      if (action === "reviewedUpdate") {
        current = {
          ...item,
          operation: "update",
          phase: "waiting",
          attempt: { ...attempt, id: "mine", phase: "pending" },
        };
      }
      return {
        reviewedStatus: { items: [current], hostUpdates: true, busy: false, canRetry: false },
      };
    });
    background.runBackgroundAction.mockImplementationOnce(async (req) => {
      await claim.promise;
      if (scenario === "no-claim") {
        receipt.resolve("unavailable");
        return { status: "unavailable", message: "No provider" };
      }
      req.onThread?.({
        environmentId: EnvironmentId.make(scenario === "wrong-thread" ? "other" : "local"),
        threadId: ThreadId.make("update"),
      });
      const controller = new AbortController();
      if (scenario === "cancelled") controller.abort();
      const result = await req.execute(controller.signal);
      receipt.resolve(result.status);
      return result;
    });
    vi.stubGlobal("window", new EventTarget());
    try {
      const { useReviewedMods: snapshot } = await import("./useReviewedMods");
      await snapshot().refresh();
      const run = snapshot().update(item.id);
      if (scenario === "changed") {
        current = { ...item, attempt };
        await snapshot().refresh();
      }
      claim.resolve();
      await run;
      if (scenario === "superseded") {
        current = {
          ...item,
          updateAvailable: false,
          attempt: { ...attempt, id: "other", phase: "committed" },
        };
        await snapshot().refresh();
      }
      expect(await receipt.promise).not.toBe("ok");
      expect(source.mock.calls.filter(([req]) => req.action === "reviewedUpdate")).toHaveLength(
        scenario === "superseded" ? 1 : 0,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it.each(["recovered", "cancelled", "chat"] as const)(
  "verifies only the requested removal against a fresh catalog (%s)",
  async (outcome) => {
    vi.stubGlobal("window", new EventTarget());
    const target = { ...row("squoosh", "crop"), installed: true, phase: "installed" as const };
    const other = { ...row("squoosh", "resize"), installed: true, phase: "installed" as const };
    let removes = 0;
    background.runBackgroundAction.mockClear();
    source.mockReset().mockImplementation(async ({ action, ids }) => {
      if (action === "reviewedRemove") {
        expect(ids).toEqual([target.id]);
        removes++;
      }
      const item =
        removes === 0
          ? target
          : removes === 1
            ? {
                ...target,
                operation: "remove",
                phase: outcome === "cancelled" ? "cancelled" : "failed",
              }
            : { ...target, installed: false, phase: "idle" };
      return { reviewedStatus: { items: [item, other], busy: false, canRetry: false } };
    });
    try {
      const { useReviewedMods: snapshot, reviewedModsForAgent } = await import("./useReviewedMods");
      await snapshot().refresh();
      if (outcome === "chat") {
        await expect(reviewedModsForAgent.remove(target.id)).rejects.toThrow(/verified/);
      } else await snapshot().remove(target.id);
      await snapshot().refresh();
      expect(background.runBackgroundAction).toHaveBeenCalledTimes(outcome === "recovered" ? 1 : 0);
      expect(removes).toBe(outcome === "recovered" ? 2 : 1);
      expect(snapshot().items.find((item) => item.id === target.id)?.installed).toBe(
        outcome !== "recovered",
      );
      expect(snapshot().items.find((item) => item.id === other.id)?.installed).toBe(true);
      expect(
        source.mock.calls.every(
          ([request]) => request.action === "reviewedList" || request.action === "reviewedRemove",
        ),
      ).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it.each(["legacy", "committed", "superseded"])(
  "waits for the host to finish removing a mod after a queue acknowledgement (%s)",
  async (scenario) => {
    vi.stubGlobal("window", new EventTarget());
    const target = { ...row("squoosh", "crop"), installed: true, phase: "installed" as const };
    const seen = Promise.withResolvers<void>();
    let busy = false;
    let removed = false;
    background.runBackgroundAction.mockClear();
    source.mockReset().mockImplementation(async ({ action }) => {
      if (action === "reviewedRemove") busy = true;
      else if (busy) seen.resolve();
      const attempt =
        scenario === "legacy"
          ? undefined
          : {
              id: removed && scenario === "superseded" ? "another" : "mine",
              operation: "remove",
              requestedId: target.id,
              phase: removed ? "committed" : "pending",
            };
      const item = busy
        ? { ...target, phase: "building", operation: "remove", attempt }
        : removed
          ? { ...target, installed: false, phase: "idle", attempt }
          : target;
      return { reviewedStatus: { items: [item], busy, canRetry: false } };
    });
    const { useReviewedMods: snapshot, reviewedModsForAgent } = await import("./useReviewedMods");
    try {
      await snapshot().refresh();
      const done = vi.fn();
      const removal = reviewedModsForAgent.remove(target.id).then(done);
      await seen.promise;
      expect(done).not.toHaveBeenCalled();
      removed = true;
      busy = false;
      await snapshot().refresh();
      if (scenario === "superseded") {
        await expect(removal).rejects.toThrow(/verified/);
        expect(done).not.toHaveBeenCalled();
      } else {
        await removal;
        expect(done).toHaveBeenCalledOnce();
      }
      expect(snapshot().items[0]?.installed).toBe(false);
      expect(background.runBackgroundAction).not.toHaveBeenCalled();
    } finally {
      busy = false;
      await snapshot().refresh();
      vi.unstubAllGlobals();
    }
  },
);

it.each(["install", "remove"] as const)(
  "keeps an open guest informed when an idle list races a pending %s",
  async (operation) => {
    const removing = operation === "remove";
    const mod = row("squoosh", "interleaved-" + operation);
    const reply = (sequence: number, installed: boolean) => ({
      reviewedStatus: {
        snapshot: { sessionId: mod.id, sequence },
        items: [{ ...mod, installed, phase: installed ? "installed" : "idle" }],
        busy: false,
        canRetry: false,
      },
    });
    const started = Promise.withResolvers<void>();
    const result = Promise.withResolvers<ReturnType<typeof reply>>();
    source
      .mockReset()
      .mockResolvedValueOnce(reply(1, removing))
      .mockImplementationOnce(() => {
        started.resolve();
        return result.promise;
      })
      .mockResolvedValueOnce(reply(2, removing));
    vi.stubGlobal("window", new EventTarget());
    try {
      const { useReviewedMods: snapshot } = await import("./useReviewedMods");
      const { noteModChanges } = await import("./library");
      await snapshot().refresh();
      vi.mocked(noteModChanges).mockClear();
      const request = removing ? snapshot().remove(mod.id) : snapshot().install([mod.id]);
      await started.promise;
      await snapshot().refresh();
      result.resolve(reply(3, !removing));
      await request;
      expect(noteModChanges).toHaveBeenCalledWith([
        expect.objectContaining({ appId: mod.appId, id: mod.id }),
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

const finished = (...ids: string[]) =>
  trackDesktopEvent.mock.calls
    .filter(([event, data]) => event === "desktop.mod.install_finished" && ids.includes(data.modId))
    .map(([, data]) => data);

it("reports the host's failed step and cause, only for the item that failed, and not again on retry", async () => {
  const [installed, failed, cancelled, waiting] = ["ok", "boom", "stopped", "queued"].map((name) =>
    row("excalidraw", "tracked-" + name),
  ) as [ReviewedMod, ReviewedMod, ReviewedMod, ReviewedMod];
  const rows = [installed, failed, cancelled, waiting];
  const ids = rows.map((mod) => mod.id);
  modJobStore.begin(ids, rows);
  const failure = { kind: "unknown", stage: "dependencies", cause: "timeout" } as const;
  source.mockReset().mockImplementation(async ({ action }: { action: string }) => {
    if (action === "reviewedRetry") throw new Error("ipc closed");
    return {
      reviewedStatus: {
        busy: false,
        canRetry: false,
        items: [
          { ...installed, installed: true, phase: "installed" },
          { ...failed, phase: "failed", failure, error: "private /Users/someone" },
          { ...cancelled, phase: "cancelled" },
          { ...waiting, phase: "cancelled" },
        ],
      },
    };
  });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    expect(finished(...ids).map((data) => [data.modId, data.outcome, data.errorCategory])).toEqual([
      [installed.id, "succeeded", undefined],
      [failed.id, "failed", "unknown"],
      [cancelled.id, "cancelled", undefined],
      [waiting.id, "cancelled", undefined],
    ]);
    expect(finished(failed.id)[0]).toMatchObject({ stage: "dependencies", errorName: "timeout" });
    for (const data of finished(installed.id, cancelled.id, waiting.id)) {
      expect(data).not.toHaveProperty("stage");
      expect(data).not.toHaveProperty("errorName");
    }
    expect(JSON.stringify(finished(...ids))).not.toContain("someone");

    // A rejected retry has no host reason, so it must not inherit the first attempt's step.
    await snapshot().retry();
    const retries = trackDesktopEvent.mock.calls
      .filter(([event, data]) => event === "desktop.mod.install_started" && data.action === "retry")
      .map(([, data]) => data.modId);
    expect(retries).toEqual([failed.id]);
    const [first, second] = finished(failed.id);
    expect(first).toMatchObject({ errorCategory: "unknown", stage: "dependencies" });
    expect(second).toMatchObject({ outcome: "failed", errorCategory: "unknown" });
    expect(second).not.toHaveProperty("stage");
    expect(second).not.toHaveProperty("errorName");
    // Finished siblings are not counted again when another item is retried.
    expect(finished(installed.id, cancelled.id, waiting.id)).toHaveLength(3);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("does not copy a finished sibling's reason to an item that never settled", async () => {
  const [ok, offline, queued] = ["ok", "offline", "queued"].map((name) =>
    row("excalidraw", "mixed-" + name),
  ) as [ReviewedMod, ReviewedMod, ReviewedMod];
  const ids = [ok.id, offline.id, queued.id];
  modJobStore.begin(ids, [ok, offline, queued]);
  source.mockReset().mockImplementation(async () => ({
    reviewedStatus: {
      busy: false,
      canRetry: false,
      // The host no longer lists the queued mod, so only the other two settle.
      items: [
        { ...ok, installed: true, phase: "installed" },
        { ...offline, phase: "failed", failure: { kind: "network", stage: "download" } },
      ],
    },
  }));
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    expect(
      finished(...ids).map((data) => [
        data.modId,
        data.outcome,
        data.errorCategory,
        data.stage,
        data.errorName,
      ]),
    ).toEqual([
      [ok.id, "succeeded", undefined, undefined, undefined],
      [offline.id, "failed", "network", "download", undefined],
      [queued.id, "failed", undefined, undefined, undefined],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("repeats a failed Roll back instead of the Get whose repair failed before it", async () => {
  const mod = row("squoosh", "undo-after-repair");
  const job = modJobStore.begin([mod.id], [mod])!;
  modJobStore.patch(job.id, (saved) => ({
    ...saved,
    status: "failed",
    items: saved.items.map((item) => ({ ...item, phase: "failed" })),
    thread: { environmentId: "local", threadId: "repair" },
    repairMessageId: "message",
    repairRequestId: "request",
  }));
  let reject = true;
  source.mockReset().mockImplementation(async ({ action }: { action: string }) => {
    if (action === "reviewedRetry" && reject) throw new Error("ipc closed");
    return {
      reviewedStatus: {
        busy: false,
        canRetry: true,
        items: [{ ...mod, phase: "failed", operation: "undo", failure: { kind: "unknown" } }],
      },
    };
  });
  attachChat.mockClear();
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    const { hasGet } = await import("./reviewedGetQueue");
    await snapshot().refresh();
    expect(hasGet(mod.id)).toBe(true);
    await snapshot().retry(mod.id);
    reject = false;
    await snapshot().retry(mod.id);
    const sent = source.mock.calls.map(([call]) => call).filter((c) => c.action !== "reviewedList");
    expect(sent).toEqual([
      expect.objectContaining({ action: "reviewedRetry", ids: [mod.id] }),
      expect.objectContaining({ action: "reviewedRetry", ids: [mod.id] }),
    ]);
    expect(modJobStore.get(job.id)?.status).toBe("failed");
    expect(attachChat).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reports a rejected single-mod request as unknown once the host gave no reason", async () => {
  const mod = row("excalidraw", "ipc-alone");
  modJobStore.begin([mod.id], [mod]);
  source.mockReset().mockImplementation(async ({ action }: { action: string }) => {
    if (action === "reviewedRetry") throw new Error("ipc closed");
    return {
      reviewedStatus: {
        busy: false,
        canRetry: false,
        items: [{ ...mod, phase: "failed", failure: { kind: "unknown" } }],
      },
    };
  });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    await snapshot().retry();
    await snapshot().retry();
    expect(finished(mod.id).map((data) => [data.outcome, data.errorCategory, data.stage])).toEqual([
      ["failed", "unknown", undefined],
      ["failed", "unknown", undefined],
      ["failed", "unknown", undefined],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("resumes a five-mod batch after a status read hangs without replaying the first Get", async () => {
  const mods = Array.from({ length: 5 }, (_, i) => row("pdfcraft", "scan-" + i));
  const ids = mods.map((mod) => mod.id);
  const submitted: string[] = [];
  const stalled = Promise.withResolvers<unknown>();
  let reads = 0;
  source.mockReset().mockImplementation(async ({ action, ids }) => {
    if (action === "reviewedInstall") submitted.push(ids[0]);
    if (action === "reviewedList" && submitted.length && ++reads <= 2) return stalled.promise;
    const busy = submitted.length === 1 && !reads;
    return {
      reviewedStatus: {
        items: mods.map((mod) =>
          submitted.includes(mod.id)
            ? { ...mod, installed: !busy, phase: busy ? "building" : "installed" }
            : mod,
        ),
        busy,
        canRetry: false,
      },
    };
  });
  vi.stubGlobal("window", new EventTarget());
  vi.useFakeTimers();
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    const work = snapshot().install(ids);
    await vi.advanceTimersByTimeAsync(600);
    expect(submitted).toEqual(ids.slice(0, 1));
    expect(reads).toBe(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(reads).toBe(2);
    expect(snapshot().error).toBeTruthy();
    await vi.advanceTimersByTimeAsync(600);
    expect(submitted).toEqual(ids);
    await work;
    stalled.resolve({ reviewedStatus: { items: mods, busy: true, canRetry: false } });
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshot().error).toBeUndefined();
    expect(snapshot().busy).toBe(false);
    expect(snapshot().items.every((item) => item.installed)).toBe(true);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("recovers a dropped agent catalog read before the state tool expires", async () => {
  const stalled = Promise.withResolvers<unknown>();
  const mod = row("t3", "sidebar");
  const reply = { reviewedStatus: { items: [mod], busy: false, canRetry: false } };
  source.mockReset().mockReturnValueOnce(stalled.promise).mockResolvedValue(reply);
  vi.stubGlobal("window", new EventTarget());
  vi.useFakeTimers();
  try {
    const { reviewedModsForAgent, useReviewedMods } = await import("./useReviewedMods");
    const done = vi.fn();
    const read = reviewedModsForAgent.read().then(done);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(done).toHaveBeenCalledWith(
      expect.objectContaining({ items: [expect.objectContaining({ id: mod.id })] }),
    );
    await read;
    expect(source.mock.calls.map(([input]) => input.action)).toEqual([
      "reviewedList",
      "reviewedList",
    ]);
    stalled.resolve({ reviewedStatus: { ...reply.reviewedStatus, items: [] } });
    await vi.advanceTimersByTimeAsync(0);
    expect(useReviewedMods().items[0]?.id).toBe(mod.id);
    await reviewedModsForAgent.read();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(source).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("keeps a slow original catalog reply when its extra read fails", async () => {
  const slow = Promise.withResolvers<unknown>();
  source.mockReset().mockReturnValueOnce(slow.promise).mockRejectedValueOnce(new Error("offline"));
  vi.stubGlobal("window", new EventTarget());
  vi.useFakeTimers();
  try {
    const { reviewedModsForAgent } = await import("./useReviewedMods");
    const read = reviewedModsForAgent.read();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(source).toHaveBeenCalledTimes(2);
    const mod = row("pdfcraft", "scan");
    slow.resolve({ reviewedStatus: { items: [mod], busy: false, canRetry: false } });
    expect((await read).items[0]?.id).toBe(mod.id);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
