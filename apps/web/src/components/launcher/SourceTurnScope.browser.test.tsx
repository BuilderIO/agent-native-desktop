import { registerAppCaptureTarget } from "@agent-native/shell";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "~/state/threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { DateTime } from "effect";
import { Atom, AsyncResult } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render, stubGlobal } from "../../../test/render";
import { WorkspaceAppAutomation } from "../preview/WorkspaceAppAutomation";
import { startEditorFeature } from "./editorFeatureRequest";
import { acquire, closeEditor, posthogApp, setEditor, useLibrary } from "./library";
import type { SourceTurn } from "./requestedSourceEdit";
import { rememberSourceDraft, settledSourceTurns, sourceBaseline } from "./sourceTurn";
import { buildSourceEdits, type SourceBuild } from "./applySourceDraft";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { observeSourceTurn, settleSourceTurn, stopPhoneTurn } from "./sourceSettlement";
import { SourceTurnStatus } from "./SourceTurnStatus";
import "~/index.css";

const source = vi.hoisted(() => vi.fn());
vi.mock("./library", async (original) => {
  const library = await original<typeof import("./library")>();
  return {
    ...library,
    liveTab: (id: string) =>
      library.liveTab(id) ??
      (library.visibleChatEditor() === id ? { url: "about:blank" } : undefined),
  };
});
vi.mock("./sourceTurn", async (original) => {
  const module = await original<typeof import("./sourceTurn")>();
  return { ...module, settledSourceTurns: vi.fn(module.settledSourceTurns) };
});
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasSource: true,
  hasT3: true,
  source,
}));
vi.mock("../ui/toast", async (original) => ({
  ...(await original<typeof import("../ui/toast")>()),
  toastManager: { add: vi.fn() },
}));
vi.mock("~/state/queries", async (original) => ({
  ...(await original<typeof import("~/state/queries")>()),
  useTurnItemDetail: () => ({ isSuccess: false }),
}));
const pending = vi.hoisted(() => ({ requests: undefined as unknown }));
const commands = vi.hoisted(() => vi.fn(async () => ({ _tag: "Success", value: undefined })));
vi.mock("@t3tools/client-runtime/state/runtime", async (original) => ({
  ...(await original<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: commands,
}));
vi.mock("~/state/preview", () => ({
  previewEnvironment: {
    workspaceAppRequests: () => pending.requests,
    workspaceAppRespond: "respond",
  },
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));

const environmentId = EnvironmentId.make("local");
const app = "excalidraw";
const checkout = "/managed/excalidraw";
const patch = (file: string, line: string) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+${line}\n`;
const earlier = patch("earlier.ts", "earlier edit");
const added = patch("view.ts", "Share file");
const sameLine = patch("earlier.ts", "later edit");
const rejected = "Your newer changes were kept.";

async function sha(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function finished(messageId: string, threadId: string) {
  const run = { id: messageId, status: "completed", userMessageId: messageId, threadId };
  return {
    environmentId,
    run,
    projection: {
      thread: { id: threadId, runtimeMode: "auto", interactionMode: "default" },
      attempts: [{ runId: messageId, startedModes: { runtimeMode: "auto" } }],
      runs: [run],
      messages: [{ id: messageId, role: "user", runId: messageId }],
      nodes: [],
      runtimeRequests: [],
      turnItems: [],
    },
  } as unknown as SourceTurn;
}

const status = (messageId: string, threadId: string) => (
  <GTProvider translations={{ en: {} }} locale="en">
    <SourceTurnStatus
      workspace="/chat"
      messageId={messageId}
      completed
      settled
      pending={false}
      failed={false}
      turn={finished(messageId, threadId)}
    />
  </GTProvider>
);

// A managed checkout whose first editing chat was prepared clean. Saving clears its edits.
async function preparedChat() {
  const digests = new Map([["", ""]]);
  for (const text of [earlier, added, earlier + added, sameLine])
    digests.set(text, await sha(text));
  const host = {
    dirty: "",
    patches: [] as string[],
    hold: undefined as Promise<void> | undefined,
    lock: undefined as Promise<void> | undefined,
    // When set, a save checks the checkout again after its build, like the real build does.
    recheck: false,
  };
  source.mockReset().mockImplementation(async (input: Record<string, string>) => {
    if (input.action === "editorPrepare") return { workspace: checkout };
    if (input.workspace !== checkout) throw new Error("Unexpected workspace");
    if (input.action === "sourceDraft") {
      await host.lock;
      return { draftDigest: digests.get(host.dirty) };
    }
    if (input.action === "editorReview") return { patch: host.dirty };
    if (input.action === "editorApplyDraft") {
      if (input.reviewedPatch !== host.dirty) throw new Error("Stale patch");
      if (host.recheck) {
        await host.hold;
        if (input.reviewedPatch !== host.dirty)
          throw new Error("The draft changed during the build.");
      }
      host.patches.push(input.reviewedPatch);
      host.dirty = "";
      if (!host.recheck) await host.hold;
      return { applied: true };
    }
    throw new Error(`Unexpected ${input.action}`);
  });
  setEditor(app, true);
  const started = await startEditorFeature(
    { appId: app, prompt: "Change the Share button to read Share file" } as never,
    () => true,
    async (request) => {
      await rememberSourceDraft(request.workspace, "prepare", request.appId, request.baseline);
      return null as never;
    },
  );
  expect(started).toBe("started");
  return host;
}

async function applySource(
  visibleThreadId: string,
  threadId: string,
  requestId: string,
  appId = app,
  originalId?: string,
) {
  const runId = "run:" + (originalId ?? requestId);
  const projectId = "project";
  const shell = Atom.make({
    projectId,
    runtime: { activeRunId: runId },
    interactionMode: "default",
    runtimeMode: "auto",
  });
  const detail = Atom.make({
    projection: originalId
      ? steeredTurn(originalId, requestId, threadId).projection
      : { messages: [{ id: requestId, runId, role: "user" }] },
  });
  using _shell = vi
    .spyOn(environmentThreadShells, "threadShellAtom")
    .mockReturnValue(shell as never);
  using _detail = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(detail as never);
  using _target = {
    [Symbol.dispose]: registerAppCaptureTarget({
      key: "editor:" + appId,
      appId,
      appName: appId,
      kind: "editor-frame",
      token: requestId,
    }),
  };
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  commands.mockClear();
  pending.requests = Atom.make(
    AsyncResult.success({
      type: "request",
      connectionId: "connection",
      request: {
        requestId,
        threadId,
        input: { operation: "applySource", projectId, appId, runId, messageId: requestId },
      },
    }),
  );
  await using _view = await render(
    <WorkspaceAppAutomation environmentId={environmentId} visibleThreadId={visibleThreadId} />,
  );
  // Keep the automation mounted until it answers: a save can wait for the open app to reload.
  return await vi.waitFor(
    () => {
      const calls = commands.mock.calls as unknown as unknown[][];
      const response = calls
        .map((call) => (call[2] as { input?: { requestId: string; result: unknown } })?.input)
        .find((input) => input?.requestId === requestId)?.result;
      if (!response) throw new Error("No response yet");
      return response as { applied: boolean };
    },
    { timeout: 5_000 },
  );
}

it("saves an interrupted patch once through the original chat without rebuilding it on completion", async () => {
  const host = await preparedChat();
  try {
    host.dirty = earlier;
    const message = "finish";
    await rememberSourceDraft(
      checkout,
      message,
      app,
      { digest: await sha(earlier), stamp: undefined, interruptedSave: true },
      "chat",
    );
    expect(await applySource("chat", "chat", message)).toMatchObject({ applied: true });
    expect(source).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "editorApplyDraft",
        reviewedPatch: earlier,
        chatSave: {
          thread: scopedThreadKey({ environmentId, threadId: ThreadId.make("chat") }),
          resume: true,
        },
      }),
    );
    await using screen = await render(status(message, "chat"));
    await expect.element(screen.getByText("Saved")).toBeVisible();
    expect(host.patches).toEqual([earlier]);
  } finally {
    setEditor(null);
  }
});

it.each(["tool", "steer", "completion"])(
  "keeps Review when the %s turn started on earlier unsaved edits",
  async (flow) => {
    const host = await preparedChat();
    try {
      host.dirty = earlier;
      await rememberSourceDraft("/chat", flow);
      expect(sourceBaseline(flow, app, checkout)?.digest).toBe(await sha(earlier));
      host.dirty = earlier + added;
      if (flow !== "completion") {
        const reply =
          flow === "steer"
            ? await applySource("chat", "chat", "dirty-steer", app, flow)
            : await applySource("chat", "chat", flow);
        expect(reply).toEqual({
          applied: false,
          reason: "baseline",
        });
      } else {
        await settleSourceTurn(finished(flow, "chat"), flow);
        await using screen = await render(status(flow, "chat"));
        await expect.element(screen.getByRole("button", { name: "Review changes" })).toBeVisible();
      }
      expect(host.patches).toEqual([]);
      expect(host.dirty).toBe(earlier + added);
    } finally {
      setEditor(null);
    }
  },
);

it.each(["tool", "completion"])(
  "does not reuse a prepared checkout in a second conversation (%s)",
  async (flow) => {
    const messageId = `second-${flow}`;
    const host = await preparedChat();
    try {
      setEditor(null);
      setEditor(app, true);
      await rememberSourceDraft("/other-chat", messageId);
      expect(sourceBaseline(messageId, app, checkout)).toBeNull();
      host.dirty = earlier;
      if (flow === "tool") {
        expect((await applySource("second", "second", messageId)).applied).toBe(false);
      } else {
        using _timers = fakeTimers();
        await using screen = await render(status(messageId, "second"));
        await act(() => vi.advanceTimersByTimeAsync(300));
        expect(screen.container.textContent).toBe("");
      }
      expect(host.patches).toEqual([]);
    } finally {
      setEditor(null);
    }
  },
);

it("builds a distinct follow-up edit after the running build instead of joining it", async () => {
  const host = await preparedChat();
  const saved = Promise.withResolvers<void>();
  try {
    const chatSave = {
      thread: scopedThreadKey({ environmentId, threadId: ThreadId.make("chat") }),
    };
    host.hold = saved.promise;
    host.dirty = earlier;
    const firstSave = buildSourceEdits(app, checkout, undefined, "prepare", chatSave, () => true);
    await vi.waitFor(() => expect(host.patches).toEqual([earlier]));
    expect(source).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "editorApplyDraft",
        chatSave,
      }),
    );
    await rememberSourceDraft("/chat", "follow");
    expect(sourceBaseline("follow", app, checkout)?.digest).toBe("");
    host.dirty = added;
    const secondSave: Promise<SourceBuild> = buildSourceEdits(
      app,
      checkout,
      undefined,
      "follow",
      chatSave,
      () => true,
    );
    host.hold = undefined;
    saved.resolve();
    expect(await firstSave).toMatchObject({ applied: true, owner: "prepare" });
    expect(await secondSave).toMatchObject({ applied: true, owner: "follow" });
    await using screen = await render(status("follow", "chat"));
    await expect.element(screen.getByText("Saved")).toBeVisible();
    expect(host.patches).toEqual([earlier, added]);
  } finally {
    saved.resolve();
    setEditor(null);
  }
});

// On desktop, sourceDraft waits behind a running build of the same app, so a follow-up sent
// during that build cannot read its baseline within 1.5 s.
it("builds a follow-up sent while the checkout is locked by a running build", async () => {
  const host = await preparedChat();
  const saved = Promise.withResolvers<void>();
  try {
    const chatSave = {
      thread: scopedThreadKey({ environmentId, threadId: ThreadId.make("chat") }),
    };
    host.recheck = true;
    host.hold = saved.promise;
    host.dirty = earlier;
    const firstSave = buildSourceEdits(app, checkout, undefined, "prepare", chatSave, () => true);
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith(expect.objectContaining({ action: "editorApplyDraft" })),
    );
    host.lock = saved.promise;
    await rememberSourceDraft("/chat", "locked-follow");
    expect(sourceBaseline("locked-follow", app, checkout)?.digest).toBeNull();
    host.lock = undefined;
    host.hold = undefined;
    saved.resolve();
    expect(await firstSave).toMatchObject({ applied: true });
    expect(host.patches).toEqual([earlier]);
    host.dirty = added;
    expect(await applySource("chat", "chat", "locked-follow")).toMatchObject({ applied: true });
    await using screen = await render(status("locked-follow", "chat"));
    await expect.element(screen.getByText("Saved")).toBeVisible();
    expect(host.patches).toEqual([earlier, added]);
    expect(host.dirty).toBe("");
  } finally {
    saved.resolve();
    setEditor(null);
  }
});

// Edits made while the earlier build runs change its snapshot, so that build is not saved and
// the follow-up keeps Review for both edits.
it("keeps Review when the follow-up edits while the earlier build still runs", async () => {
  const host = await preparedChat();
  const saved = Promise.withResolvers<void>();
  try {
    host.recheck = true;
    host.hold = saved.promise;
    host.dirty = earlier;
    const firstSave = applySource("chat", "chat", "prepare");
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith(expect.objectContaining({ action: "editorApplyDraft" })),
    );
    host.lock = saved.promise;
    await rememberSourceDraft("/chat", "during");
    host.dirty = earlier + added;
    host.lock = undefined;
    host.hold = undefined;
    saved.resolve();
    expect(await firstSave).toEqual({ applied: false, reason: "rejected" });
    await settleSourceTurn(finished("during", "chat"), "during");
    await using screen = await render(status("during", "chat"));
    await expect.element(screen.getByRole("button", { name: "Review changes" })).toBeVisible();
    expect(host.patches).toEqual([]);
    expect(host.dirty).toBe(earlier + added);
  } finally {
    saved.resolve();
    setEditor(null);
  }
});

// A source chat turn whose baseline read outlives the send stays the chat's latest turn, so its
// late dirty read keeps Review instead of building under the earlier clean turn.
it("keeps Review for a source chat turn whose late baseline read finds edits", async () => {
  const host = await preparedChat();
  const released = Promise.withResolvers<void>();
  try {
    setEditor(app, true, { source: checkout });
    await rememberSourceDraft(checkout, "clean");
    expect(sourceBaseline("clean", app, checkout)?.digest).toBe("");
    host.lock = released.promise;
    await rememberSourceDraft(checkout, "late");
    host.dirty = added;
    host.lock = undefined;
    released.resolve();
    expect(await applySource("chat", "chat", "late")).toEqual({
      applied: false,
      reason: "baseline",
    });
    expect(host.patches).toEqual([]);
    expect(host.dirty).toBe(added);
    expect(sourceBaseline("late", app, checkout)?.digest).toBeNull();
  } finally {
    released.resolve();
    setEditor(null);
  }
});

// Closing the chat's tab while a build waits on a late baseline read leaves nothing to build.
it("builds nothing when the tab closes while the build waits on a late baseline read", async () => {
  const host = await preparedChat();
  const released = Promise.withResolvers<void>();
  try {
    host.lock = released.promise;
    await rememberSourceDraft("/chat", "late");
    vi.mocked(settledSourceTurns).mockClear();
    const reply = applySource("chat", "chat", "late");
    await vi.waitFor(() => expect(settledSourceTurns).toHaveBeenCalled());
    setEditor(null);
    host.lock = undefined;
    released.resolve();
    expect(await reply).toEqual({ applied: false, reason: "stale" });
    expect(sourceBaseline("late", app, checkout)?.digest).toBe("");
    expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "editorReview" }));
    expect(host.patches).toEqual([]);
  } finally {
    released.resolve();
    setEditor(null);
  }
});

// Every turn of one chat, rendered together as the thread shows them.
const chat = (...ids: string[]) => (
  <>
    {ids.map((id) => (
      <div key={id} data-testid={id}>
        {status(id, "chat")}
      </div>
    ))}
  </>
);

it("gives a no-op turn no receipt for a slow save, then queues its same-line edit after it", async () => {
  const host = await preparedChat();
  const saved = Promise.withResolvers<void>();
  const unlocked = Promise.withResolvers<void>();
  try {
    host.hold = saved.promise;
    host.dirty = earlier;
    const firstSave = applySource("chat", "chat", "prepare");
    await vi.waitFor(() => expect(host.patches).toEqual([earlier]));
    // The checkout stays busy past the 1.5 s baseline read, so the no-op turn's baseline is unknown.
    host.lock = unlocked.promise;
    await rememberSourceDraft("/chat", "noop");
    expect(sourceBaseline("noop", app, checkout)?.digest).toBeNull();
    host.lock = undefined;
    unlocked.resolve();
    host.hold = undefined;
    saved.resolve();
    expect(await firstSave).toMatchObject({ applied: true });
    await using screen = await render(chat("prepare", "noop"));
    await expect.element(screen.getByTestId("prepare").getByText("Saved")).toBeVisible();
    await expect.element(screen.getByTestId("noop").getByText("No changes found.")).toBeVisible();
    expect(screen.getByTestId("noop").element().textContent).not.toMatch(/Installed|Saved/);

    await rememberSourceDraft("/chat", "edit");
    expect(sourceBaseline("edit", app, checkout)?.digest).toBe("");
    host.dirty = sameLine;
    expect(await applySource("chat", "chat", "edit")).toMatchObject({ applied: true });
    await screen.rerender(chat("prepare", "noop", "edit"));
    await expect.element(screen.getByTestId("edit").getByText("Saved")).toBeVisible();
    expect(host.patches).toEqual([earlier, sameLine]);
    expect(host.dirty).toBe("");
    expect(screen.getByTestId("noop").element().textContent).not.toMatch(/Installed|Saved/);
    await expect.element(screen.getByTestId("prepare").getByText("Saved")).toBeVisible();
  } finally {
    unlocked.resolve();
    saved.resolve();
    setEditor(null);
  }
});

// Two chats on one checkout, each opened on a clean checkout, rendered side by side.
const chats = (...turns: [string, string][]) => (
  <>
    {turns.map(([id, thread]) => (
      <div key={id} data-testid={id}>
        {status(id, thread)}
      </div>
    ))}
  </>
);

it.each(["no-op", "same-line"])(
  "credits only the chat whose own edits saved when another chat's save is slow (%s)",
  async (mode) => {
    const host = await preparedChat();
    const saved = Promise.withResolvers<void>();
    const [first, second] = [`first-${mode}`, `second-${mode}`];
    try {
      host.recheck = true;
      for (const [id, thread] of [
        [first, "chat-a"],
        [second, "chat-b"],
      ] as const) {
        await rememberSourceDraft(checkout, id, app, { digest: "", stamp: undefined }, thread);
        expect(sourceBaseline(id, app, checkout)?.digest).toBe("");
      }
      host.hold = saved.promise;
      host.dirty = earlier;
      const firstSave = applySource("chat-a", "chat-a", first);
      await vi.waitFor(() =>
        expect(source).toHaveBeenCalledWith(
          expect.objectContaining({ action: "editorApplyDraft" }),
        ),
      );
      // The second chat rewrites the line the first chat's held save is building.
      if (mode === "same-line") host.dirty = sameLine;
      const secondSave = applySource("chat-b", "chat-b", second);
      host.hold = undefined;
      saved.resolve();
      const [r1, r2] = await Promise.all([firstSave, secondSave]);
      await using screen = await render(chats([first, "chat-a"], [second, "chat-b"]));
      if (mode === "no-op") {
        expect(r1).toMatchObject({ applied: true });
        expect(r2).toEqual({ applied: false, reason: "clean" });
        await expect.element(screen.getByTestId(first).getByText("Saved")).toBeVisible();
        await expect
          .element(screen.getByTestId(second).getByText("No changes found."))
          .toBeVisible();
        expect(screen.getByTestId(second).element().textContent).not.toMatch(/Installed|Saved/);
        expect(host.patches).toEqual([earlier]);
      } else {
        expect(r1).toEqual({ applied: false, reason: "rejected" });
        expect(r2).toMatchObject({ applied: true });
        await expect.element(screen.getByTestId(second).getByText("Saved")).toBeVisible();
        expect(host.patches).toEqual([sameLine]);
        // The first chat's save lost to the newer line: it says so instead of claiming a no-op.
        await expect.element(screen.getByTestId(first).getByText(rejected)).toBeVisible();
        expect(screen.getByTestId(first).element().textContent).not.toMatch(
          /Installed|Saved|No changes found/,
        );
      }
      // Remounting either turn, as a thread switch does, keeps each receipt with its own chat.
      await screen.rerender(chats());
      await screen.rerender(chats([first, "chat-a"], [second, "chat-b"]));
      const [credited, other] = mode === "no-op" ? [first, second] : [second, first];
      await vi.waitFor(() =>
        expect(screen.getByTestId(credited).element().textContent).toMatch(/Installed|Saved/),
      );
      expect(screen.getByTestId(other).element().textContent).not.toMatch(/Installed|Saved/);
      if (mode === "same-line")
        await expect.element(screen.getByTestId(other).getByText(rejected)).toBeVisible();
      expect(host.patches).toHaveLength(1);
    } finally {
      saved.resolve();
      setEditor(null);
    }
  },
);

function PendingTab() {
  const tab = useLibrary().tabs.find((item) => item.app.id === posthogApp.id);
  return <output data-pending={tab?.pendingMods?.size ?? 0} />;
}

it("reports a save as not yet loaded while the open app still shows the old build", async () => {
  const workspace = "/managed/posthog";
  let dirty = "";
  let saves = 0;
  const digest = await sha(added);
  source.mockReset().mockImplementation(async (input: Record<string, string>) => {
    if (input.action === "editorPrepare") return { workspace };
    if (input.action === "editorStatus")
      return { editionUrl: "https://posthog.invalid/", saved: true, activeVersion: "old" };
    if (input.action === "sourceDraft") return { draftDigest: dirty ? digest : "" };
    if (input.action === "editorReview") return { patch: dirty };
    if (input.action === "editorApplyDraft" && dirty && input.reviewedPatch === dirty) {
      saves += 1;
      dirty = "";
      return { applied: true };
    }
    return {};
  });
  try {
    await acquire(posthogApp, "open");
    setEditor(posthogApp.id, true);
    await rememberSourceDraft(
      workspace,
      "save",
      posthogApp.id,
      { digest: "", stamp: undefined },
      "qa",
    );
    await using tab = await render(<PendingTab />);
    dirty = added;
    using _timers = fakeTimers();
    const reply = applySource("qa", "qa", "save", posthogApp.id);
    await vi.waitFor(() => expect(saves).toBe(1));
    await vi.waitFor(() =>
      expect(tab.container.querySelector("output")?.dataset.pending).toBe("1"),
    );
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(await reply).toEqual({ applied: true, loaded: false });
    expect(saves).toBe(1);
  } finally {
    closeEditor(posthogApp.id);
    setEditor(null);
  }
});

function steeredTurn(originalId: string, steerId: string, threadId: string) {
  const runId = `run:${originalId}`;
  const run = { id: runId, status: "completed", userMessageId: originalId, threadId };
  const t0 = DateTime.makeUnsafe("2026-12-17T10:00:00Z");
  return {
    environmentId,
    run,
    projection: {
      thread: { id: threadId, runtimeMode: "auto", interactionMode: "default" },
      attempts: [{ runId, startedModes: { runtimeMode: "auto" } }],
      runs: [run],
      messages: [
        { id: originalId, runId, role: "user", createdAt: t0 },
        { id: steerId, runId, role: "user", createdAt: DateTime.add(t0, { seconds: 5 }) },
      ],
      nodes: [],
      runtimeRequests: [],
      turnItems: [],
    },
  } as unknown as SourceTurn;
}

const steeredStatus = (originalId: string, steerId: string, threadId: string, withTurn = true) => (
  <GTProvider translations={{ en: {} }} locale="en">
    <SourceTurnStatus
      workspace="/chat"
      messageId={originalId}
      messageIds={[originalId, steerId]}
      completed
      settled
      pending={false}
      failed={false}
      turn={withTurn ? steeredTurn(originalId, steerId, threadId) : undefined}
    />
  </GTProvider>
);

it("renders Saved once with no second build when a steered refinement prepares and applies source", async () => {
  const host = await preparedChat();
  try {
    // Original turn did not prepare source; the steered message prepared and saved via applySource.
    await rememberSourceDraft(
      checkout,
      "steer-save",
      app,
      { digest: "", stamp: undefined },
      "steered-chat",
    );
    host.dirty = added;
    expect(await applySource("steered-chat", "steered-chat", "steer-save")).toMatchObject({
      applied: true,
    });
    expect(host.patches).toEqual([added]);
    expect(host.dirty).toBe("");

    await using screen = await render(steeredStatus("orig-save", "steer-save", "steered-chat"));
    await expect.element(screen.getByText("Saved")).toBeVisible();
    expect(host.patches).toEqual([added]);
  } finally {
    setEditor(null);
  }
});

it("gives no stale Saved credit when a steer prepares a fresh baseline and makes no edits", async () => {
  const host = await preparedChat();
  try {
    await rememberSourceDraft(
      checkout,
      "orig-saved",
      app,
      { digest: "", stamp: undefined },
      "stale-credit",
    );
    host.dirty = earlier;
    expect(await applySource("stale-credit", "stale-credit", "orig-saved")).toMatchObject({
      applied: true,
    });
    expect(host.patches).toEqual([earlier]);

    // A later steer prepares a fresh baseline on the clean checkout and makes no changes.
    await rememberSourceDraft(
      checkout,
      "steer-noop",
      app,
      { digest: "", stamp: undefined },
      "stale-credit",
    );
    await using screen = await render(steeredStatus("orig-saved", "steer-noop", "stale-credit"));
    await expect.element(screen.getByText("No changes found.")).toBeVisible();
    expect(screen.container.textContent).not.toMatch(/Saved|Installed/);
    expect(host.patches).toEqual([earlier]);
  } finally {
    setEditor(null);
  }
});

it("never starts a build on mount when a steered refinement edits without calling applySource", async () => {
  const host = await preparedChat();
  try {
    await rememberSourceDraft(
      checkout,
      "steer-auto",
      app,
      { digest: "", stamp: undefined },
      "steer-auto-chat",
    );
    host.dirty = added;
    await using screen = await render(
      steeredStatus("orig-unprepared", "steer-auto", "steer-auto-chat"),
    );
    await expect.element(screen.getByText("Changes to Excalidraw are ready.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Review changes" }).query()).toBeNull();
    expect(host.patches).toEqual([]);
  } finally {
    setEditor(null);
  }
});

it("applies a steer once when setup finished under the original message in the same run", async () => {
  const host = await preparedChat();
  try {
    await rememberSourceDraft(
      checkout,
      "orig-only",
      app,
      { digest: "", stamp: undefined },
      "orig-only-chat",
    );
    host.dirty = added;
    const applySteer = (original: string) =>
      applySource("orig-only-chat", "orig-only-chat", "steer-no-prepare", app, original);
    expect(await applySteer("another-run")).toEqual({ applied: false, reason: "stale" });
    expect(host.patches).toEqual([]);
    expect(await applySteer("orig-only")).toMatchObject({ applied: true });
    await using screen = await render(
      steeredStatus("orig-only", "steer-no-prepare", "orig-only-chat", false),
    );
    await expect.element(screen.getByText("Saved")).toBeVisible();
    expect(host.patches).toEqual([added]);
  } finally {
    setEditor(null);
  }
});

it.each(["completed", "failed", "interrupted"])(
  "leaves an installation to settle after the chat %s",
  async (status) => {
    const ref = { environmentId, threadId: ThreadId.make("install") };
    const atom = Atom.make({
      projection: {
        messages: [],
        runtimeRequests: [],
        runs: [{ id: "install", status, userMessageId: "mod" }],
      },
    });
    using _detail = vi
      .spyOn(environmentThreadDetails, "quietThreadAtom")
      .mockReturnValue(atom as never);
    source.mockReset().mockResolvedValue({ applied: true });
    const close = observeSourceTurn(ref, "mod", "install");
    await Promise.resolve();
    close();
    expect(source).not.toHaveBeenCalled();
  },
);

it.each(["queued", "running", "question", "waiting"])(
  "stops only the phone's %s run, leaving other work alone",
  async (status) => {
    const ref = { environmentId, threadId: ThreadId.make("mobile") };
    const atom = Atom.make({
      projection: {
        messages: [],
        providerTurns: [{ runAttemptId: "mine", status: "running" }],
        runtimeRequests:
          status === "waiting" || status === "question"
            ? [{ kind: "user_input", status: "pending", nodeId: "root" }]
            : [],
        runs: [
          { id: "mac", status: "running", userMessageId: "other" },
          {
            id: "mine",
            status: status === "question" ? "running" : status,
            userMessageId: "phone",
            rootNodeId: "root",
            activeAttemptId: "mine",
          },
        ],
      },
    });
    using _detail = vi
      .spyOn(environmentThreadDetails, "quietThreadAtom")
      .mockReturnValue(atom as never);
    commands.mockClear();
    source.mockReset().mockResolvedValue({ applied: false });
    const close = observeSourceTurn(ref, "phone", "phone");
    try {
      await vi.waitFor(() =>
        expect(commands).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          status === "queued" ? threadEnvironment.cancelQueuedRun : threadEnvironment.interruptTurn,
          {
            environmentId,
            input: {
              threadId: ref.threadId,
              runId: "mine",
              ...(status !== "queued" && { holdQueue: false }),
            },
          },
          { reportFailure: false },
        ),
      );
      await vi.waitFor(() =>
        expect(source).toHaveBeenCalledWith(
          expect.objectContaining({
            ownerMessageId: "phone",
            progress: expect.objectContaining({
              runId: "mine",
              state:
                status === "queued"
                  ? "busy"
                  : status === "waiting" || status === "question"
                    ? "question"
                    : "working",
            }),
          }),
        ),
      );
    } finally {
      close();
      source.mockReset();
    }
  },
);

it("waits for the phone turn when Stop arrives before the reloaded chat", async () => {
  const ref = { environmentId, threadId: ThreadId.make("reloading") };
  const mac = { id: "mac", status: "running", userMessageId: "other" };
  const atom = Atom.make({ projection: { runs: [mac] } });
  using _detail = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(atom as never);
  commands.mockClear();
  const stopped = stopPhoneTurn(ref, "phone", 1000);
  expect(commands).not.toHaveBeenCalled();
  appAtomRegistry.set(atom, {
    projection: { runs: [mac, { id: "mine", status: "running", userMessageId: "phone" }] },
  });
  expect(await stopped).toBe(true);
  expect(commands).toHaveBeenCalledExactlyOnceWith(
    expect.anything(),
    threadEnvironment.interruptTurn,
    { environmentId, input: { threadId: ref.threadId, runId: "mine", holdQueue: false } },
    { reportFailure: false },
  );
});
