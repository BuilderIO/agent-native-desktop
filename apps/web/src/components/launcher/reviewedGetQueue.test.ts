import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { expect, it, vi } from "vite-plus/test";
import { modJobStore } from "./modJobs";
import type { useAdaptationHost } from "./useAdaptationHost";
import type { ReviewedMod, ReviewedStatus } from "./useReviewedMods";

const mocks = vi.hoisted(() => ({
  activeEditor: vi.fn((): string | null => null),
  currentModAppChat: vi.fn(
    (): { ref: { environmentId: EnvironmentId; threadId: ThreadId } } | null => null,
  ),
  openModChat: vi.fn(async () => {}),
  applyReviewedGet: vi.fn(async () => {}),
  captureChat: vi.fn((ref: unknown) => (ref ? { ref } : null)),
  connected: vi.fn(() => true),
}));

vi.mock("./library", () => ({
  acquireForMod: vi.fn(async () => true),
  activeEditor: mocks.activeEditor,
  editors: [{ id: "figcraft" }, { id: "t3" }],
  noteModChanges: vi.fn(),
  pendingAppSetup: () => undefined,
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

it("runs the deterministic installer first in a connected in-app chat and only escalates on conflict", async () => {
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
    status = {
      busy: false,
      canRetry: true,
      items: [{ ...conflicted, phase: "failed", canAdapt: true, error: "conflict" }],
    };
    modJobStore.observe(observeGets(status));
  });

  vi.stubGlobal("window", new EventTarget());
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
    vi.unstubAllGlobals();
  }

  expect(installConflict).toHaveBeenCalledTimes(1);
  expect(mocks.applyReviewedGet).toHaveBeenCalledTimes(1);
  expect(mocks.openModChat).toHaveBeenCalledTimes(1);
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
