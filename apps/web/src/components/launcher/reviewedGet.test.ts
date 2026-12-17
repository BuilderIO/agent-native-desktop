import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import type { useAdaptationHost } from "./useAdaptationHost";
import type { ReviewedMod } from "./useReviewedMods";

type Run = { id: string; userMessageId: string; status: string; queueHeld?: boolean };

const mocks = vi.hoisted(() => ({
  // Each state the Get's chat passes through, in order. Running out means the wait timed out.
  runs: [] as ((messageId: string) => Run[])[],
  messageId: "",
}));

vi.mock("~/state/threads", () => ({
  environmentThreadDetails: { quietThreadAtom: () => "details" },
  environmentThreadShells: { threadShellAtom: () => "shell" },
}));
vi.mock("~/state/waitForAtomValue", () => ({
  waitForAtomValue: async (input: { atom: string; predicate: (value: unknown) => boolean }) =>
    input.atom === "details"
      ? mocks.runs.some((runs) => input.predicate({ projection: { runs: runs(mocks.messageId) } }))
      : input.predicate(undefined),
}));
vi.mock("~/state/entities", () => ({ readThreadShell: () => ({}) }));
vi.mock("~/rpc/atomRegistry", () => ({ appAtomRegistry: {} }));
vi.mock("~/composerDraftStore", () => ({
  resolveComposerDraftKey: () => undefined,
  useComposerDraftStore: { getState: () => ({ stickyActiveProvider: undefined }) },
}));
vi.mock("~/providerInstances", () => ({
  isProviderInstanceHealthy: () => true,
  providerInstanceEntriesFor: () => [],
}));
vi.mock("./sourceAgent", () => ({
  choices: () => [{ selection: { instanceId: "codex", model: "gpt" }, name: "ChatGPT" }],
  startBoundSourceTurn: vi.fn(),
  startSourceAgent: async (
    _host: unknown,
    _platform: unknown,
    _choice: unknown,
    _workspace: string,
    _text: string,
    _name: string,
    started: (ref: unknown) => void,
    prepared: { messageId: string },
  ) => {
    mocks.messageId = prepared.messageId;
    const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("get") };
    started(ref);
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
  const host = {
    platform: "darwin",
    local: { ready: true },
    localId: "local",
    config: { settings: {} },
    source,
    cancelQueued,
  } as unknown as ReturnType<typeof useAdaptationHost>;
  return { host, source, cancelQueued };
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
