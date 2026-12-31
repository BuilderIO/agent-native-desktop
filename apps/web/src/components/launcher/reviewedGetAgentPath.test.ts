// Agent-escalation leg of a Get burst: native install always fails recoverably.
// Only the edges are controlled (provider turns, host source actions, thread
// atoms); the queue, turn loop, job store and chat-sidebar store are real.
import type { AnyRouter } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { useAdaptationHost } from "./useAdaptationHost";
import type { ReviewedMod } from "./useReviewedMods";

type Ref = { environmentId: string; threadId: string };
type Turn = { messageId: string; text: string; name: string; status: "running" | "completed" };
type Run = Pick<Turn, "status"> & { id: string; userMessageId: string };

// A provider that records each requested turn and publishes its status.
const registry = AtomRegistry.make();
const detail = Atom.family((_threadId: string) =>
  Atom.make({ projection: { runs: [] as Run[] } }).pipe(Atom.keepAlive),
);
const shell = Atom.make({});
const sim = vi.hoisted(() => {
  const state = {
    n: 0,
    threads: new Map<string, { turns: Turn[]; workspace: string; starts: number }>(),
    choice: true,
    activeEditor: null as string | null,
    connectRequests: [] as { onConnected: (...args: unknown[]) => void }[],
    log: [] as string[],
    // Chats whose name contains one of these start gated: their turns stay
    // open until the test releases them.
    gateNames: [] as string[],
    byName: new Map<string, Ref>(),
    waiters: [] as { match: string; resolve: (ref: Ref) => void }[],
    release(threadId: string) {
      for (const turn of state.threads.get(threadId)?.turns ?? []) turn.status = "completed";
      state.publish(threadId);
    },
    publish(threadId: string) {
      const turns = state.threads.get(threadId)?.turns ?? [];
      registry.set(detail(threadId), {
        projection: {
          runs: turns.map(({ messageId, status }) => ({
            id: `run-${messageId}`,
            userMessageId: messageId,
            status,
          })),
        },
      });
    },
    started(match: string) {
      const found = [...state.byName].find(([name]) => name.includes(match));
      if (found) return Promise.resolve(found[1]);
      return new Promise<Ref>((resolve) => state.waiters.push({ match, resolve }));
    },
    reset() {
      state.gateNames.length = 0;
      state.byName.clear();
      state.waiters.length = 0;
      state.n = 0;
      state.threads.clear();
      registry.reset();
      state.choice = true;
      state.activeEditor = null;
      state.connectRequests.length = 0;
      state.log.length = 0;
    },
    record(threadId: string, messageId: string, text: string, name: string) {
      const status = state.gateNames.some((gated) => name.includes(gated))
        ? "running"
        : "completed";
      state.threads.get(threadId)?.turns.push({ messageId, text, name, status });
      state.publish(threadId);
      state.log.push(`turn ${threadId} ${name}`);
    },
  };
  return state;
});

vi.mock("~/state/threads", () => ({
  environmentThreadDetails: { quietThreadAtom: (ref: Ref) => detail(ref.threadId) },
  environmentThreadShells: { threadShellAtom: () => shell },
}));
vi.mock("~/state/entities", () => ({
  readProject: () => ({ workspaceRoot: "/private/tmp/get-copy" }),
  readThreadShell: (ref: Ref) =>
    sim.threads.has(ref.threadId)
      ? {
          projectId: "project",
          modelSelection: { instanceId: "codex", model: "gpt" },
          runtimeMode: "auto",
        }
      : undefined,
}));
vi.mock("~/state/environments", () => ({ readPrimaryEnvironmentId: () => "local" }));
vi.mock("~/rpc/atomRegistry", () => ({
  get appAtomRegistry() {
    return registry;
  },
}));
vi.mock("~/composerDraftStore", () => ({
  resolveComposerDraftKey: () => undefined,
  useComposerDraftStore: {
    getState: () => ({
      stickyActiveProvider: undefined,
      getDraftSessionByRef: () => undefined,
      draftsByThreadKey: {},
    }),
  },
}));
vi.mock("~/providerInstances", () => ({
  isProviderConnected: () => true,
  isProviderInstanceHealthy: () => true,
  providerInstanceEntriesFor: () => [],
}));
vi.mock("~/lib/connectAi", () => ({
  requestConnectAi: (request: { onConnected: (...args: unknown[]) => void }) => {
    sim.connectRequests.push(request);
  },
}));
vi.mock("./modJobChat", () => ({
  attachModJobChat: async () => ({ environmentId: "local", threadId: "diagnosis" }),
}));
vi.mock("./modJobGateway", () => ({ modJobGateway: {} }));
vi.mock("./modAppChat", () => ({ currentModAppChat: () => null, openModChat: async () => {} }));
vi.mock("./library", () => ({
  acquireForMod: async () => true,
  activeEditor: () => sim.activeEditor,
  consumePrerequisiteError: () => undefined,
  editors: ["excalidraw", "figcraft", "pdfcraft", "t3", "opencode"].map((id) => ({ id })),
  noteModChanges: () => {},
  pendingAppSetup: () => undefined,
  syncInstalledSourceApp: async () => {},
  waitForAppSetup: async () => true,
}));
vi.mock("./sourceAgent", () => ({
  preferredAppChoice: () =>
    sim.choice ? { selection: { instanceId: "codex", model: "gpt" } } : undefined,
  startBoundSourceTurn: async (...args: unknown[]) => {
    const chat = args[1] as { ref: Ref };
    sim.record(chat.ref.threadId, String(args[5]), String(args[4] ?? ""), String(args[2]));
  },
  startSourceAgent: async (...args: unknown[]) => {
    const [, , , workspace, text, name, started, prepared] = args as [
      unknown,
      unknown,
      unknown,
      string,
      string,
      string,
      (ref: Ref, mode: string) => void,
      { messageId: string },
    ];
    const ref = { environmentId: "local", threadId: `get-${++sim.n}` };
    sim.threads.set(ref.threadId, { turns: [], workspace, starts: 1 });
    sim.log.push(`start ${ref.threadId} ${name}`);
    sim.record(ref.threadId, prepared.messageId, text, name);
    sim.byName.set(name, ref);
    started(ref, "auto");
    for (const waiter of sim.waiters.splice(0))
      if (name.includes(waiter.match)) waiter.resolve(ref);
      else sim.waiters.push(waiter);
    return ref;
  },
}));

const APPS = ["excalidraw", "figcraft", "pdfcraft", "t3"] as const;
const IDS = APPS.flatMap((app) => [1, 2, 3, 4, 5].map((n) => `${app}:mod-${n}`));
const router = {} as AnyRouter;

const mod = (id: string): ReviewedMod => {
  const appId = id.split(":")[0] ?? "";
  return {
    id,
    appId,
    name: id,
    description: "",
    installed: false,
    canUndo: false,
    phase: "idle",
    canBatch: appId === "excalidraw" || appId === "pdfcraft",
    selection: IDS.filter((other) => other.startsWith(`${appId}:`)),
  };
};

type Source = {
  action: string;
  id?: string;
  ids?: string[];
  workspace?: string;
  requestId?: string;
  attemptId?: string;
  reviewedPatch?: string;
};

// The catalog the Store reads. Native install always fails recoverably, so the
// row comes back canAdapt with the failed attempt the agent repair must match.
class Host {
  rows = new Map(IDS.map((id) => [id, mod(id)]));
  nativeInstalls: string[] = [];
  sources: Source[] = [];
  discarded: string[] = [];
  confirmed = 0;
  workspaces = new Map<string, string[]>();
  attempts = 0;
  nativeFails = true;
  applyGate?: Promise<void>;
  publish: () => void = () => {};
  // A second renderer over the same backing host.
  share() {
    const next = new Host();
    next.rows = this.rows;
    next.nativeInstalls = this.nativeInstalls;
    next.sources = this.sources;
    next.discarded = this.discarded;
    next.workspaces = this.workspaces;
    next.attempts = this.attempts;
    return next;
  }

  status() {
    return { busy: false, canRetry: false, items: [...this.rows.values()] };
  }
  latest = (id: string) => this.rows.get(id);
  install = async (id: string) => {
    this.nativeInstalls.push(id);
    const row = this.rows.get(id);
    if (!row) return;
    const attempt = {
      id: `att-${++this.attempts}`,
      requestedId: id,
      operation: "install" as const,
      phase: "failed" as const,
    };
    this.rows.set(id, {
      ...row,
      phase: "failed",
      canAdapt: true,
      error: "Install failed",
      attempt,
    } as ReviewedMod);
    this.publish();
  };
  undo(id: string) {
    const row = this.rows.get(id);
    if (row) this.rows.set(id, { ...mod(id), phase: "idle" });
    this.publish();
  }
  preinstall(id: string) {
    this.rows.set(id, { ...mod(id), installed: true, canUndo: true, phase: "installed" });
  }
  asHost() {
    return {
      platform: "darwin",
      local: { ready: true },
      localId: "local",
      config: { settings: {} },
      currentConfig: () => ({ providers: [] }),
      interrupt: async () => {},
      cancelQueued: async () => {},
      requestConfirmDialog: async () => {
        this.confirmed += 1;
        return true;
      },
      source: async (request: Source) => {
        this.sources.push(request);
        if (request.action === "reviewedAdapt") {
          const workspace = `/private/tmp/get-copy-${request.requestId}`;
          this.workspaces.set(workspace, request.ids ?? [request.id ?? ""]);
          return { workspace, prompt: "prompt" };
        }
        if (request.action === "reviewedInspect") {
          return { patch: `patch:${request.workspace}`, repair: undefined };
        }
        if (request.action === "reviewedApply") {
          if (this.applyGate) await this.applyGate;
          for (const id of this.workspaces.get(request.workspace ?? "") ?? []) {
            const row = this.rows.get(id);
            if (!row) continue;
            this.rows.set(id, {
              ...row,
              installed: true,
              canUndo: true,
              canAdapt: false,
              phase: "installed",
              attempt: row.attempt && { ...row.attempt, phase: "committed" },
            } as ReviewedMod);
          }
          this.publish();
          return { applied: true };
        }
        if (request.action === "reviewedDiscard") this.discarded.push(request.workspace ?? "");
        return {};
      },
    } as unknown as ReturnType<typeof useAdaptationHost>;
  }
}

async function world(storage?: Storage, reopenOf?: { h: Host }) {
  vi.resetModules();
  if (!reopenOf) sim.reset();
  const kv = storage ?? memoryStorage();
  vi.stubGlobal("localStorage", kv);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: kv }));
  const q = await import("./reviewedGetQueue");
  const jobs = await import("./modJobs");
  const tabs = await import("~/chatSidebarTabs");
  const threadTabs = await import("~/launcherThreadTabs");
  const h = reopenOf ? reopenOf.h.share() : new Host();
  const host = h.asHost();
  h.publish = () => jobs.modJobStore.observe(q.observeGets(h.status() as never));
  const get = (id: string, extra: { appId?: string; provider?: string } = {}) =>
    q.enqueueGet({
      item: h.rows.get(id) ?? mod(id),
      router,
      host,
      catalog: h.status().items,
      install: h.install,
      refresh: async () => h.publish(),
      latest: () => h.latest(id),
      ...extra,
    } as never);
  return { q, jobs, tabs, threadTabs, h, host, get, kv };
}

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, value),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const jobFor = (w: Awaited<ReturnType<typeof world>>, id: string) =>
  w.jobs.modJobStore.list().find((job) => job.items.some((item) => item.id === id));

it("keeps OpenCode's mod pending past 40 minutes and verifies it when the agent finishes", async () => {
  const w = await world();
  vi.useFakeTimers();
  const id = "opencode:tools";
  w.h.rows.set(id, { ...mod(id), selection: [id] });
  sim.gateNames.push(id);
  const build = Promise.withResolvers<void>();
  w.h.applyGate = build.promise;
  const run = w.get(id);
  const chat = await Promise.race([sim.started(id), run.then(() => null)]);
  if (!chat) throw new Error("The OpenCode mod did not start an agent turn.");
  const row = () => w.q.getRow(w.h.rows.get(id)!, w.q.getQueueSnapshot());
  try {
    await vi.advanceTimersByTimeAsync(42 * 60_000);
    expect
      .soft(row())
      .toMatchObject({ phase: "preparing", adaptationChat: chat, installed: false });
    expect.soft(row().error).toBeUndefined();

    await vi.advanceTimersByTimeAsync(4 * 60_000);
    sim.release(chat.threadId);
    await vi.advanceTimersByTimeAsync(0);
    expect.soft(row()).toMatchObject({ phase: "building", applying: true, installed: false });
  } finally {
    build.resolve();
    await run;
  }
  expect(row()).toMatchObject({ phase: "installed", installed: true });
  expect(jobFor(w, id)).toMatchObject({ status: "succeeded", thread: chat });
  expect(sim.threads.get(chat.threadId)?.turns).toHaveLength(1);
});

it("runs one simultaneous 20-Get burst across four apps through real agent escalation", async () => {
  const w = await world();
  // The user sits in chat-1 with figcraft open in its right sidebar.
  w.threadTabs.threadSelection.current = "local:chat-1";
  w.threadTabs.showThreadTab("local:chat-1", "editor:figcraft", true);
  sim.activeEditor = "figcraft";

  // Every Get is enqueued before any native install or turn can advance.
  const done = IDS.map((id) => w.get(id, id.startsWith("figcraft:") ? { appId: "figcraft" } : {}));
  expect(w.h.nativeInstalls).toEqual([]);
  expect(sim.threads.size).toBe(0);
  expect(w.jobs.modJobStore.list().filter((job) => job.status === "running")).toHaveLength(20);

  await Promise.all(done);

  expect([...w.h.rows.values()].every((row) => row.installed)).toBe(true);
  expect(w.h.nativeInstalls.toSorted()).toEqual(IDS.toSorted());
  for (const id of IDS) {
    const job = jobFor(w, id);
    expect(job?.status, id).toBe("succeeded");
    const thread = job?.thread;
    expect(thread, id).toBeDefined();
    const turns = sim.threads.get(thread?.threadId ?? "")?.turns ?? [];
    expect(
      turns.some((turn) => turn.name.includes(id) || turn.text.includes(id)),
      `${id} reached its own chat`,
    ).toBe(true);
    for (const turn of turns) {
      const apps = new Set((turn.name + turn.text).match(/(excalidraw|figcraft|pdfcraft|t3):/g));
      expect(apps.size, `${thread?.threadId} mixes apps`).toBeLessThanOrEqual(1);
    }
  }

  // Appearance in the right chat: the in-app figcraft Gets land beside the
  // chat the user is in, every other thread stays out of the sidebar, and no
  // completion moved the user's focus.
  const figcraft = IDS.filter((id) => id.startsWith("figcraft:")).map(
    (id) => jobFor(w, id)?.thread?.threadId ?? "",
  );
  const group = w.tabs.chatTabsFor(w.tabs.useChatSidebarTabs.getState().groups, "local:chat-1");
  for (const threadId of figcraft) expect(group, threadId).toContain(`local:${threadId}`);
  const others = IDS.filter((id) => !id.startsWith("figcraft:")).map(
    (id) => `local:${jobFor(w, id)?.thread?.threadId}`,
  );
  for (const key of others) expect(group, key).not.toContain(key);
  expect(w.threadTabs.useLauncherThreads.getState().get("local:chat-1")?.active).toBe(
    "editor:figcraft",
  );
  expect(w.threadTabs.threadSelection.current).toBe("local:chat-1");
  w.threadTabs.threadSelection.current = null;
});

it("Undo of an installed sibling during a new add supersedes only the old job", async () => {
  const w = await world();
  await w.get("t3:mod-1");
  const first = jobFor(w, "t3:mod-1");
  expect(first?.status).toBe("succeeded");

  sim.gateNames.push("t3:mod-2");
  const second = w.get("t3:mod-2");
  const chat = await sim.started("t3:mod-2");
  expect(jobFor(w, "t3:mod-2")?.status).toBe("running");

  // The explicit Undo lands while the new add's agent turn is still open.
  w.h.undo("t3:mod-1");
  // Busy is global, so the host cannot record the Undo until the queue is idle.
  expect(jobFor(w, "t3:mod-1")?.superseded).toBeFalsy();
  expect(jobFor(w, "t3:mod-2")).toMatchObject({ status: "running" });
  expect(jobFor(w, "t3:mod-2")?.superseded).toBeFalsy();

  sim.release(chat.threadId);
  await second;
  expect(jobFor(w, "t3:mod-1")).toMatchObject({ status: "succeeded", superseded: true });
  expect(jobFor(w, "t3:mod-2")).toMatchObject({ status: "succeeded" });
  expect(jobFor(w, "t3:mod-2")?.superseded).toBeFalsy();
  expect(w.h.rows.get("t3:mod-1")?.installed).toBe(false);
  expect(w.h.rows.get("t3:mod-2")?.installed).toBe(true);
  // The undone job keeps its own chat and the new add never wrote into it.
  const oldChat = first?.thread?.threadId ?? "";
  expect(oldChat).not.toBe(chat.threadId);
  expect(sim.threads.get(oldChat)?.turns.every((turn) => !turn.name.includes("t3:mod-2"))).toBe(
    true,
  );
});

it("keeps a sidebar thread that took focus mid-run from losing or gaining the new chat", async () => {
  const w = await world();
  w.threadTabs.threadSelection.current = "local:chat-1";
  w.threadTabs.showThreadTab("local:chat-1", "editor:figcraft", true);
  sim.activeEditor = "figcraft";
  sim.gateNames.push("figcraft:mod-1");
  const run = w.get("figcraft:mod-1", { appId: "figcraft" });
  const chat = await sim.started("figcraft:mod-1");

  // Another thread takes the sidebar while the agent is still working.
  w.threadTabs.threadSelection.current = "local:chat-2";
  w.threadTabs.showThreadTab("local:chat-2", "workspace:calendar", true);
  sim.activeEditor = null;
  sim.release(chat.threadId);
  await run;

  const key = `local:${chat.threadId}`;
  const groups = w.tabs.useChatSidebarTabs.getState().groups;
  expect(w.tabs.chatTabsFor(groups, "local:chat-1")).toContain(key);
  expect(w.tabs.chatTabsFor(groups, "local:chat-2")).not.toContain(key);
  expect(w.threadTabs.threadSelection.current).toBe("local:chat-2");
  expect(w.threadTabs.useLauncherThreads.getState().get("local:chat-2")?.active).toBe(
    "workspace:calendar",
  );
  expect(w.threadTabs.useLauncherThreads.getState().get("local:chat-1")?.active).toBe(
    "editor:figcraft",
  );
  expect(jobFor(w, "figcraft:mod-1")?.status).toBe("succeeded");
  w.threadTabs.threadSelection.current = null;
});

it("resumes one needs-account Get once after connect and never after a dismissed request", async () => {
  const w = await world();
  sim.choice = false;
  await w.get("t3:mod-1");
  await w.get("t3:mod-2");
  expect(sim.connectRequests).toHaveLength(2);
  expect(sim.threads.size).toBe(0);
  const waiting = jobFor(w, "t3:mod-1");
  expect(waiting).toMatchObject({ status: "failed", repair: { phase: "needs-account" } });

  // Request 2 is dismissed: signing in later must not start it.
  sim.choice = true;
  sim.connectRequests[0]?.onConnected("chatgpt", { instanceId: "codex", model: "gpt" });
  sim.connectRequests[0]?.onConnected("chatgpt", { instanceId: "codex", model: "gpt" });
  await w.get("t3:mod-1");
  w.h.publish();

  const resumed = w.jobs.modJobStore
    .list()
    .filter((job) => job.items.some((i) => i.id === "t3:mod-1"));
  expect(resumed.map((job) => job.id)).toEqual([waiting?.id]);
  expect(resumed[0]).toMatchObject({ status: "succeeded", thread: { threadId: "get-1" } });
  expect(w.h.nativeInstalls.filter((id) => id === "t3:mod-1")).toHaveLength(1);
  expect(sim.threads.size).toBe(1);
  expect(jobFor(w, "t3:mod-2")).toMatchObject({
    status: "failed",
    repair: { phase: "needs-account" },
  });
  expect(w.h.rows.get("t3:mod-2")?.installed).toBe(false);
});

it("cancels a running agent Get without installing and lets the next click start clean", async () => {
  const w = await world();
  sim.gateNames.push("t3:mod-1");
  const run = w.get("t3:mod-1");
  const chat = await sim.started("t3:mod-1");
  expect(w.q.cancelGet("t3:mod-1")).toBe(true);
  sim.release(chat.threadId);
  await run;
  expect(jobFor(w, "t3:mod-1")).toMatchObject({ status: "cancelled" });
  expect(w.h.rows.get("t3:mod-1")?.installed).toBe(false);
  expect(w.h.sources.map((s) => s.action)).not.toContain("reviewedApply");
  expect(w.h.discarded).toHaveLength(1);

  sim.gateNames.length = 0;
  await w.get("t3:mod-1");
  expect(w.h.rows.get("t3:mod-1")?.installed).toBe(true);
  expect(w.q.cancelGet("t3:mod-1")).toBe(false);
});

it("re-opens over a persisted running job and keeps one job when the old run completes late", async () => {
  const first = await world();
  sim.gateNames.push("t3:mod-1");
  const oldRun = first.get("t3:mod-1");
  const oldChat = await sim.started("t3:mod-1");
  const jobId = jobFor(first, "t3:mod-1")?.id;

  // A new instance over the same storage and host sees the same running job.
  const second = await world(first.kv, first);
  expect(jobFor(second, "t3:mod-1")).toMatchObject({ id: jobId, status: "running" });
  sim.byName.delete("t3:mod-1");
  const newRun = second.get("t3:mod-1");
  const newChat = await sim.started("t3:mod-1");
  expect(newChat.threadId).not.toBe(oldChat.threadId);

  // The old instance's turn finishes after the new one started.
  sim.release(oldChat.threadId);
  await oldRun;
  expect(
    second.jobs.modJobStore.list().filter((job) => job.items.some((i) => i.id === "t3:mod-1")),
  ).toHaveLength(1);
  expect(first.jobs.modJobStore.list().find((job) => job.id === jobId)?.status).toBe("succeeded");

  sim.release(newChat.threadId);
  await newRun;
  const listed = (w: typeof first) =>
    w.jobs.modJobStore.list().filter((job) => job.items.some((i) => i.id === "t3:mod-1"));
  expect(listed(second)).toHaveLength(1);
  expect(listed(second)[0]).toMatchObject({
    id: jobId,
    status: "succeeded",
    thread: { threadId: newChat.threadId },
  });
  expect(second.h.rows.get("t3:mod-1")?.installed).toBe(true);
  expect(second.h.nativeInstalls).toEqual(["t3:mod-1"]);
});
