import { expect, it, vi } from "vite-plus/test";
import { modJobStore } from "./modJobs";
import type { ReviewedMod } from "./useReviewedMods";

const source = vi.hoisted(() => vi.fn());
const trackDesktopEvent = vi.hoisted(() => vi.fn());
vi.mock("../../lib/analytics", () => ({ trackDesktopEvent, classifyErrorCategory: vi.fn() }));
vi.mock("./sourceClient", () => ({ hasSource: true, source }));
vi.mock("./library", () => ({
  noteModChanges: vi.fn(),
  useLibrary: () => ({ tabs: [] }),
  pendingAppSetup: () => undefined,
  activeEditor: () => null,
  editors: [{ id: "t3" }],
  acquireForMod: async () => true,
}));
vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({}),
}));
vi.mock("./useAdaptationHost", () => ({ useAdaptationHost: () => ({ local: { ready: false } }) }));
vi.mock("./modAppChat", () => ({ currentModAppChat: () => null, openModChat: vi.fn() }));
vi.mock("./SourceModIdeas", () => ({ editorPatchIdea: vi.fn() }));
vi.mock("./modJobGateway", () => ({ modJobGateway: {}, resumeModJobs: vi.fn() }));
vi.mock("./modJobChat", () => ({ attachModJobChat: vi.fn() }));
vi.mock("react", async (load) => ({
  ...(await load<typeof import("react")>()),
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
  const interrupted = modJobStore.begin([first!.id], rows)!;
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
  saved!.installed = true;
  source.mockImplementation(async ({ action, ids }) => {
    if (action === "reviewedInstall") rows.find((row) => row.id === ids[0])!.installed = true;
    return { reviewedStatus: { items: structuredClone(rows), busy: false, canRetry: false } };
  });
  vi.stubGlobal("window", new EventTarget());
  try {
    const { useReviewedMods: snapshot } = await import("./useReviewedMods");
    await snapshot().refresh();
    expect(snapshot().items.map((row) => row.phase)).toEqual(["failed", "idle", "idle", "idle"]);
    expect(snapshot().canRetry).toBe(true);
    expect(source).toHaveBeenCalledExactlyOnceWith({ action: "reviewedList", ids: [] });
    await snapshot().install([second!.id]);
    expect(snapshot().items[0]?.phase).toBe("failed");
    await snapshot().retry(first!.id);
    expect(source.mock.calls.map(([request]) => request)).toEqual([
      { action: "reviewedList", ids: [] },
      { action: "reviewedInstall", ids: [second!.id] },
      { action: "reviewedInstall", ids: [first!.id] },
    ]);
    expect(modJobStore.get(interrupted.id)?.status).toBe("succeeded");
    expect(snapshot().canRetry).toBe(false);
    first!.installed = false;
    await snapshot().refresh();
    expect(snapshot().items[0]?.phase).toBe("idle");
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
