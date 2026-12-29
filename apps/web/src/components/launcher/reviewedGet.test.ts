import { EnvironmentId, ThreadId, MessageId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it, vi } from "vite-plus/test";
import type { useAdaptationHost } from "./useAdaptationHost";
import type { ReviewedMod } from "./useReviewedMods";

type Run = { id: string; userMessageId: string; status: string; queueHeld?: boolean };

const mocks = vi.hoisted(() => ({
  // Each state the Get's chat passes through, in order. Running out means the wait timed out.
  runs: [] as ((messageId: string) => Run[])[],
  messageId: "",
  pinned: true,
  preferred: vi.fn(() => ({ selection: { instanceId: "codex", model: "gpt" } })),
  follow: vi.fn(async (...args: unknown[]) => {
    mocks.messageId = String(args[5]);
  }),
  requests: [] as { nodeId: string; decision: string }[],
}));

vi.mock("~/state/threads", () => ({
  environmentThreadDetails: { quietThreadAtom: () => "details" },
  environmentThreadShells: { threadShellAtom: () => "shell" },
}));
vi.mock("~/state/waitForAtomValue", () => ({
  waitForAtomValue: async (input: { atom: string; predicate: (value: unknown) => boolean }) =>
    input.atom === "details"
      ? mocks.runs.some((runs) =>
          input.predicate({
            projection: { runs: runs(mocks.messageId), runtimeRequests: mocks.requests },
          }),
        )
      : input.predicate({}),
}));
vi.mock("~/state/entities", () => ({
  readProject: () => ({ workspaceRoot: "/private/tmp/get-copy" }),
  readThreadShell: () => ({
    projectId: "project",
    modelSelection: mocks.pinned ? { instanceId: "codex", model: "gpt" } : undefined,
    runtimeMode: "auto",
  }),
}));
vi.mock("~/state/environments", () => ({ readPrimaryEnvironmentId: () => "local" }));
vi.mock("~/rpc/atomRegistry", () => ({ appAtomRegistry: {} }));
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
vi.mock("./modJobChat", () => ({
  attachModJobChat: async () => ({ environmentId: "local", threadId: "diagnosis" }),
}));
vi.mock("./modJobGateway", () => ({ modJobGateway: {} }));
vi.mock("./sourceAgent", () => ({
  preferredAppChoice: mocks.preferred,
  startBoundSourceTurn: mocks.follow,
  startSourceAgent: async (
    _host: unknown,
    _platform: unknown,
    _choice: unknown,
    _workspace: string,
    _text: string,
    _name: string,
    started: (ref: unknown, mode: string) => void,
    prepared: { messageId: string },
  ) => {
    mocks.messageId = prepared.messageId;
    const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("get") };
    started(ref, "auto");
    return ref;
  },
}));

const item = { id: "t3:fixed-dark-mode", name: "Fixed Dark Mode" } as ReviewedMod;

function makeHost(cancelled = true) {
  const source = vi.fn(async (request: { action: string }) =>
    request.action === "reviewedAdapt"
      ? { workspace: "/private/tmp/get-copy", prompt: "Make dark mode fixed." }
      : request.action === "reviewedInspect"
        ? { patch: "diff" }
        : { applied: true },
  );
  const cancelQueued = vi.fn(async () =>
    cancelled ? { _tag: "Success" as const } : { _tag: "Failure" as const },
  );
  const interrupt = vi.fn(async () => ({ _tag: "Success" as const }));
  const host = {
    interrupt,
    platform: "darwin",
    local: { ready: true },
    localId: "local",
    config: { settings: {} },
    source,
    cancelQueued,
  } as unknown as ReturnType<typeof useAdaptationHost>;
  return { host, source, cancelQueued, interrupt };
}

const actions = (source: ReturnType<typeof makeHost>["source"]) =>
  source.mock.calls.map(([request]) => request.action);

it("withdraws a Get's turn that its chat holds, and stops instead of waiting on it", async () => {
  const { applyReviewedGet } = await import("./reviewedGet");
  const { host, source, cancelQueued } = makeHost();
  // The ChatGPT chat failed before, so the server holds the new run until someone resumes it.
  mocks.runs = [
    (messageId) => [{ id: "run-1", userMessageId: messageId, status: "queued", queueHeld: true }],
  ];
  await expect(
    applyReviewedGet(host, item, null, new AbortController().signal, vi.fn(), vi.fn()),
  ).rejects.toThrow("The chat is paused");
  expect(cancelQueued).toHaveBeenCalledWith({
    environmentId: "local",
    input: { threadId: "get", runId: "run-1" },
  });
  expect(actions(source)).toEqual(["reviewedAdapt", "reviewedDiscard"]);
});

it("keeps the copy when a held turn cannot be withdrawn", async () => {
  const { applyReviewedGet } = await import("./reviewedGet");
  const { host, source } = makeHost(false);
  mocks.runs = [
    (messageId) => [{ id: "run-1", userMessageId: messageId, status: "queued", queueHeld: true }],
  ];
  await expect(
    applyReviewedGet(host, item, null, new AbortController().signal, vi.fn(), vi.fn()),
  ).rejects.toThrow("The chat is paused");
  expect(actions(source)).toEqual(["reviewedAdapt"]);
});

it("waits through an ordinary queue and applies the finished edit", async () => {
  const { applyReviewedGet } = await import("./reviewedGet");
  const { host, source, cancelQueued } = makeHost();
  mocks.runs = [
    (messageId) => [{ id: "run-1", userMessageId: messageId, status: "queued" }],
    (messageId) => [{ id: "run-1", userMessageId: messageId, status: "completed" }],
  ];
  await applyReviewedGet(host, item, null, new AbortController().signal, vi.fn(), vi.fn());
  expect(cancelQueued).not.toHaveBeenCalled();
  expect(actions(source)).toEqual(["reviewedAdapt", "reviewedInspect", "reviewedApply"]);
});

function repairFixture(patches: string[], failures: string[]) {
  const { host } = makeHost();
  mocks.follow.mockClear();
  mocks.runs = [
    (messageId) => [
      { id: "run", userMessageId: messageId, status: "completed", rootNodeId: "node" },
    ],
  ];
  const source = vi.fn(async ({ action }: { action: string }) => {
    if (action === "reviewedAdapt" || action === "reviewedResume")
      return { workspace: "/private/tmp/get-copy", prompt: "Dark mode" };
    if (action === "reviewedInspect") return { patch: patches.shift() ?? "" };
    if (action === "reviewedApply" && failures.length)
      return { applied: false, repair: failures.shift() };
    return { applied: true };
  });
  const bind = vi.fn();
  const building = vi.fn();
  const run = async (resume = false) => {
    const { applyReviewedGet } = await import("./reviewedGet");
    await applyReviewedGet(
      { ...host, source } as typeof host,
      item,
      null,
      new AbortController().signal,
      bind,
      building,
      resume
        ? {
            ref: { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("get") },
            messageId: MessageId.make("original"),
            requestId: "copy-id",
          }
        : undefined,
    );
  };
  return { source, bind, building, run };
}

it.each(["completed", "cancelled"] as const)(
  "dispatches a setup turn before attempting a private copy (%s)",
  async (status) => {
    const { applyReviewedGet, captureChat } = await import("./reviewedGet");
    const { host, source } = makeHost();
    mocks.follow.mockClear();
    mocks.runs = [(messageId) => [{ id: "setup", userMessageId: messageId, status }]];
    const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("scratch") };
    const selection = [item.id, "t3:tools", "t3:colors"];
    const run = applyReviewedGet(
      host,
      { ...item, selection, needsSetup: true },
      captureChat(ref),
      new AbortController().signal,
      vi.fn(),
      vi.fn(),
    );
    if (status === "cancelled") {
      await expect(run).rejects.toThrow();
      expect(source).not.toHaveBeenCalled();
      expect(mocks.follow).toHaveBeenCalledOnce();
    } else {
      await run;
      expect(mocks.follow).toHaveBeenCalledTimes(2);
      expect(mocks.follow.mock.invocationCallOrder[0]).toBeLessThan(
        source.mock.invocationCallOrder[0]!,
      );
      expect(actions(source)).toEqual(["reviewedAdapt", "reviewedInspect", "reviewedApply"]);
    }
    for (const id of selection)
      expect(JSON.stringify(mocks.follow.mock.calls[0]?.[4])).toContain(id);
  },
);

it("continues an empty edit then a compiler error in the same chat and applies only inspected edits", async () => {
  const f = repairFixture(["", "bad", "fixed"], ["Check the syntax in theme.ts"]);
  await f.run();
  expect(f.bind).toHaveBeenCalledTimes(3);
  expect(mocks.follow).toHaveBeenCalledTimes(2);
  expect(new Set(mocks.follow.mock.calls.map((args) => args[5])).size).toBe(2);
  for (const call of mocks.follow.mock.calls)
    expect(call[1]).toMatchObject({ ref: f.bind.mock.calls[0]?.[0] });
  expect(JSON.stringify(mocks.follow.mock.calls[1]?.[4])).toContain("Check the syntax in theme.ts");
  expect(f.source).toHaveBeenLastCalledWith({
    action: "reviewedApply",
    id: item.id,
    workspace: "/private/tmp/get-copy",
    reviewedPatch: "fixed",
  });
  expect(f.building).toHaveBeenCalledTimes(2);
});

it.each([
  { patches: ["", ""], failures: [], builds: 0 },
  { patches: ["bad", "bad"], failures: ["error"], builds: 1 },
  { patches: ["bad", "changed"], failures: ["error", "error"], builds: 2 },
])("stops with a resumable copy on no progress $patches", async ({ patches, failures, builds }) => {
  const f = repairFixture(patches, failures);
  await expect(f.run()).rejects.toThrow();
  expect(mocks.follow).toHaveBeenCalledTimes(1);
  expect(f.building).toHaveBeenCalledTimes(builds);
  expect(f.source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "reviewedDiscard" }));
});

it("never discards or publishes while a newer user turn owns the copy", async () => {
  const f = repairFixture(["changed"], []);
  mocks.runs = [
    (messageId) => [
      { id: "one", userMessageId: messageId, status: "completed" },
      { id: "two", userMessageId: "user", status: "running" },
    ],
  ];
  await expect(f.run()).rejects.toThrow();
  expect(f.source).toHaveBeenCalledTimes(1);
  expect(mocks.follow).not.toHaveBeenCalled();
});

it("does not publish or continue a completed run with a denied approval", async () => {
  const f = repairFixture(["changed"], []);
  mocks.requests = [{ nodeId: "node", decision: "decline" }];
  try {
    await expect(f.run()).rejects.toThrow();
  } finally {
    mocks.requests = [];
  }
  expect(f.building).not.toHaveBeenCalled();
  expect(mocks.follow).not.toHaveBeenCalled();
});

it("re-inspects a matching owner copy after reload without starting a second chat", async () => {
  const f = repairFixture(["manual fix"], []);
  mocks.runs = [
    () => [
      { id: "run", userMessageId: "original", status: "completed" },
      { id: "later", userMessageId: "user", status: "completed" },
    ],
  ];
  await f.run(true);
  expect(f.source).toHaveBeenNthCalledWith(1, {
    action: "reviewedResume",
    id: item.id,
    requestId: "copy-id",
  });
  expect(f.source.mock.calls.map(([request]) => request.action)).toEqual([
    "reviewedResume",
    "reviewedInspect",
    "reviewedApply",
  ]);
  expect(mocks.follow).not.toHaveBeenCalled();
});

it("leaves a retained copy untouched on a stale job or an active writer", async () => {
  const f = repairFixture(["partial"], []);
  mocks.runs = [() => [{ id: "run", userMessageId: "original", status: "running" }]];
  await expect(f.run(true)).rejects.toThrow();
  expect(f.source).toHaveBeenCalledTimes(1);
  f.source.mockRejectedValueOnce(new Error("This suggestion is no longer available."));
  await expect(f.run(true)).rejects.toThrow();
  expect(f.source).toHaveBeenCalledTimes(2);
  expect(mocks.follow).not.toHaveBeenCalled();
});

it("does not treat a later success as permission after a denied original turn", async () => {
  const f = repairFixture(["denied"], []);
  mocks.runs = [
    () => [
      { id: "run", rootNodeId: "blocked", userMessageId: "original", status: "completed" },
      { id: "later", rootNodeId: "other", userMessageId: "followup", status: "completed" },
    ],
  ];
  mocks.requests = [{ nodeId: "blocked", decision: "decline" }];
  try {
    await expect(f.run(true)).rejects.toThrow();
  } finally {
    mocks.requests = [];
  }
  expect(f.source).toHaveBeenCalledTimes(1);
  expect(mocks.follow).not.toHaveBeenCalled();
});

it("keeps verifying distinct fixes until the compiler accepts the edit", async () => {
  const f = repairFixture(
    ["a", "b", "c", "ok"],
    ["missing import", "type mismatch", "missing export"],
  );
  await f.run();
  expect(mocks.follow).toHaveBeenCalledTimes(3);
  expect(f.building).toHaveBeenCalledTimes(4);
});

it("explains the failed step in the same chat with no source access or raw failure text", async () => {
  const { diagnoseReviewedGet } = await import("./reviewedGet");
  const { host, source } = makeHost();
  const bind = vi.fn();
  mocks.follow.mockClear();
  const selected = { ...item, appId: "t3", error: "private raw log" };
  await diagnoseReviewedGet(
    host,
    selected,
    [
      { ...selected, installed: true, name: "Other mod" },
      { ...selected, appId: "other", installed: true, name: "wrong app" },
    ],
    "job",
    new AbortController().signal,
    bind,
  );
  expect(source).not.toHaveBeenCalled();
  expect(bind).toHaveBeenCalledWith({ environmentId: "local", threadId: "diagnosis" });
  expect(mocks.follow).toHaveBeenCalledTimes(1);
  const args = mocks.follow.mock.calls[0]!;
  expect(args[1]).toMatchObject({
    runtimeMode: "approval-required",
    modelSelection: { instanceId: "codex" },
  });
  expect(args[6]).toBe("plan");
  expect(JSON.stringify(args[4])).toContain("Other mod");
  expect(JSON.stringify(args[4])).not.toMatch(/private raw log|wrong app/);
});

it("explains a failed Update without suggesting the installed version was removed", async () => {
  const { diagnoseReviewedGet } = await import("./reviewedGet");
  const { host, source } = makeHost();
  mocks.follow.mockClear();
  const updated: ReviewedMod = {
    ...item,
    operation: "update",
    installed: true,
    updateAvailable: true,
    phase: "failed",
    failure: { kind: "conflict" },
    error: "private update log",
  };
  await diagnoseReviewedGet(host, updated, [updated], "job", new AbortController().signal, vi.fn());
  expect(source).not.toHaveBeenCalled();
  expect(mocks.follow).toHaveBeenCalledTimes(1);
  const args = mocks.follow.mock.calls[0]!;
  expect(args[1]).toMatchObject({ runtimeMode: "approval-required" });
  expect(args[6]).toBe("plan");
  const context = JSON.stringify(args[4]);
  expect(context).toContain("previous version remains installed");
  expect(context).toContain("conflict");
  expect(context).not.toMatch(/private update log|not installed/);
});

it.each([true, false])(
  "awaits the exact host-owned Update claim before a plan turn (claimed %s)",
  async (claimed) => {
    const { diagnoseReviewedGet } = await import("./reviewedGet");
    const { host, source } = makeHost();
    const updated: ReviewedMod = { ...item, operation: "update", installed: true, phase: "failed" };
    const bind = vi.fn();
    const ready = Promise.withResolvers<void>();
    const ack = Promise.withResolvers<boolean>();
    const claim = vi.fn(async () => {
      ready.resolve();
      return ack.promise;
    });
    mocks.follow.mockClear();
    const pending = diagnoseReviewedGet(
      host,
      updated,
      [updated],
      "job",
      new AbortController().signal,
      bind,
      undefined,
      claim,
    );
    try {
      await Promise.race([ready.promise, pending]);
      expect(claim).toHaveBeenCalledWith({ environmentId: "local", threadId: "diagnosis" });
      expect(mocks.follow).not.toHaveBeenCalled();
    } finally {
      ack.resolve(claimed);
      await pending;
    }
    expect(mocks.follow).toHaveBeenCalledTimes(claimed ? 1 : 0);
    expect(bind).toHaveBeenCalledTimes(claimed ? 1 : 0);
    expect(source).not.toHaveBeenCalled();
  },
);

it.each([
  ["codex", "sol"],
  ["claude", "sonnet"],
  ["claude", "saved-model"],
])(
  "dispatches an unbound diagnosis with the selected %s project choice %s",
  async (instance, model) => {
    const { diagnoseReviewedGet } = await import("./reviewedGet");
    const { host } = makeHost();
    const instanceId = ProviderInstanceId.make(instance);
    mocks.pinned = false;
    mocks.preferred.mockReturnValueOnce({ selection: { instanceId, model } });
    mocks.follow.mockClear();
    try {
      await diagnoseReviewedGet(
        host,
        { ...item, appId: "t3" },
        [],
        "job",
        new AbortController().signal,
        vi.fn(),
        instanceId,
      );
      expect(mocks.preferred).toHaveBeenCalledWith(host.config, {
        instanceId,
        projectId: "project",
      });
      expect(mocks.follow.mock.calls[0]?.[1]).toMatchObject({
        modelSelection: { instanceId, model },
      });
    } finally {
      mocks.pinned = true;
    }
  },
);

it("does not switch a pinned diagnostic thread to a reconnected account", async () => {
  const { diagnoseReviewedGet } = await import("./reviewedGet");
  const { host } = makeHost();
  mocks.follow.mockClear();
  await expect(
    diagnoseReviewedGet(
      host,
      { ...item, appId: "t3" },
      [],
      "job",
      new AbortController().signal,
      vi.fn(),
      ProviderInstanceId.make("other"),
    ),
  ).rejects.toMatchObject({ kind: "needs-account" });
  expect(mocks.follow).not.toHaveBeenCalled();
});

it.each(["running", "queued", "waiting"])(
  "interrupts only the %s recovery on sidebar cancellation even before projection",
  async (status) => {
    const { applyReviewedGet } = await import("./reviewedGet");
    const { host, source, interrupt, cancelQueued } = makeHost();
    const cancel = new AbortController();
    const own = (userMessageId: string, status: string) => ({
      id: "repair",
      userMessageId,
      status,
    });
    mocks.runs = [
      (id) => [own(id, status)],
      (id) => [own(id, "running")],
      (id) => [own(id, "waiting")],
      (id) => [own(id, "interrupted")],
    ];
    await expect(
      applyReviewedGet(host, item, null, cancel.signal, () => cancel.abort(), vi.fn()),
    ).rejects.toThrow();
    const command = { environmentId: "local", input: { threadId: "get", runId: "repair" } };
    if (status === "queued") expect(cancelQueued).toHaveBeenCalledExactlyOnceWith(command);
    else expect(cancelQueued).not.toHaveBeenCalled();
    expect(interrupt).toHaveBeenCalledExactlyOnceWith(command);
    expect(actions(source)).toEqual(["reviewedAdapt", "reviewedDiscard"]);
  },
);

it("interrupts the running writer on abort and never publishes a racing completion", async () => {
  const { applyReviewedGet } = await import("./reviewedGet");
  const { host, source, interrupt } = makeHost();
  const cancel = new AbortController();
  mocks.runs = [
    (userMessageId) => [{ id: "writer", userMessageId, status: "running" }],
    (userMessageId) => {
      cancel.abort();
      expect(interrupt).toHaveBeenCalledExactlyOnceWith({
        environmentId: "local",
        input: { threadId: "get", runId: "writer" },
      });
      return [{ id: "writer", userMessageId, status: "completed" }];
    },
  ];
  await expect(
    applyReviewedGet(host, item, null, cancel.signal, vi.fn(), vi.fn()),
  ).rejects.toThrow();
  expect(actions(source)).toEqual(["reviewedAdapt", "reviewedDiscard"]);
});

it("leaves a subsequent ordinary turn and its work alone on late cancellation", async () => {
  const { applyReviewedGet } = await import("./reviewedGet");
  const { host, source, interrupt, cancelQueued } = makeHost();
  const cancel = new AbortController();
  mocks.runs = [
    (userMessageId) => [
      { id: "old", userMessageId, status: "completed" },
      { id: "user", userMessageId: "ordinary", status: "running" },
    ],
  ];
  await expect(
    applyReviewedGet(host, item, null, cancel.signal, () => cancel.abort(), vi.fn()),
  ).rejects.toThrow();
  expect(interrupt).not.toHaveBeenCalled();
  expect(cancelQueued).not.toHaveBeenCalled();
  expect(actions(source)).toEqual(["reviewedAdapt"]);
});
