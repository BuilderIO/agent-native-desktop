import { useComposerDraftStore } from "~/composerDraftStore";
import { threadSelection } from "~/launcherThreadTabs";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { fakeTimers, render } from "../../../test/render";
import type { SourceBuild } from "./applySourceDraft";
import { setEditor, showModListing } from "./library";
import type { SourceTurn } from "./requestedSourceEdit";
import {
  preparedSourceCheckout,
  recordTurnSaveReceipt,
  rememberSourceDraft,
  sourceBaseline,
} from "./sourceTurn";
import { settleSourceTurn } from "./sourceSettlement";
import { SourceTurnStatus } from "./SourceTurnStatus";
import "~/index.css";

const source = vi.hoisted(() => vi.fn<() => Promise<{ draftDigest?: string }>>());
vi.mock("./sourceClient", () => ({ hasSource: true, hasT3: true, source }));
const build = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<SourceBuild>>());
vi.mock("./applySourceDraft", async (original) => ({
  ...(await original<typeof import("./applySourceDraft")>()),
  buildSourceEdits: build,
}));
const workspace = "/managed/figcraft";
function open(id = "figcraft", path = workspace) {
  setEditor(id, true, { source: path });
  return {
    [Symbol.dispose]() {
      setEditor(null);
      source.mockReset();
      build.mockReset();
    },
  };
}

function view(
  messageId: string,
  options: {
    pending?: boolean;
    settled?: boolean;
    failed?: boolean;
    completed?: boolean;
    turn?: SourceTurn;
  } = {},
) {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <SourceTurnStatus
        workspace={workspace}
        messageId={messageId}
        pending={false}
        settled
        failed={false}
        {...options}
      />
    </GTProvider>
  );
}

it("leaves document, style and unrelated workspace chats alone", async () => {
  using _editor = open();
  setEditor("figcraft", true);
  await rememberSourceDraft(workspace, "canvas");
  await using screen = await render(view("canvas"));
  setEditor("figcraft", true, workspace);
  await rememberSourceDraft(workspace, "style");
  await screen.rerender(view("style"));
  setEditor("figcraft", true, { source: "/other" });
  await rememberSourceDraft(workspace, "other");
  await screen.rerender(view("other"));
  setEditor("ghostty", true, { source: workspace });
  await rememberSourceDraft(workspace, "native");
  await screen.rerender(view("native"));
  expect(source).not.toHaveBeenCalled();
  expect(screen.getByRole("status").query()).toBeNull();
});

it("waits for settlement and reports an empty diff after approval without invoking Review", async () => {
  using _editor = open();
  source.mockResolvedValue({ draftDigest: "" });
  await rememberSourceDraft(workspace, "read-only");
  await using screen = await render(view("read-only", { settled: false }));
  expect(screen.getByRole("status").query()).toBeNull();
  await screen.rerender(view("read-only", { pending: true }));
  await expect.element(screen.getByText("Waiting for approval")).toBeVisible();
  expect(source).toHaveBeenCalledTimes(1);
  await screen.rerender(view("read-only"));
  await expect.element(screen.getByText("No changes found.")).toBeVisible();
  expect(source).toHaveBeenCalledTimes(2);
  expect(source).toHaveBeenLastCalledWith({ action: "sourceDraft", id: "figcraft", workspace });
});

it.each([
  ["same", "a", "a", "Earlier edits are still here."],
  ["new", "", "b", "Changes to FigCraft are ready."],
  ["updated", "a", "b", "Changes to FigCraft are ready."],
  ["restored", "a", "", "Earlier edits were cleared."],
])(
  "compares the actual %s draft with the submitted message",
  async (message, before, after, result) => {
    using _editor = open();
    source
      .mockResolvedValueOnce({ draftDigest: before })
      .mockResolvedValueOnce({ draftDigest: after });
    await rememberSourceDraft(workspace, message);
    await using screen = await render(view(message));
    await expect.element(screen.getByText(result)).toBeVisible();
  },
);

it("distinguishes a failed turn with partial edits from a failed check and an unknown baseline", async () => {
  using _editor = open("t3");
  source
    .mockResolvedValueOnce({ draftDigest: "" })
    .mockResolvedValueOnce({ draftDigest: "a" })
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValueOnce({ draftDigest: "b" });
  await rememberSourceDraft(workspace, "failed");
  await using screen = await render(view("failed", { failed: true }));
  await expect.element(screen.getByRole("status")).toHaveTextContent("Couldn’t update T3 Code");
  await screen.rerender(view("error"));
  await expect.element(screen.getByText("Couldn’t update T3 Code")).toBeVisible();
  await screen.rerender(view("reopened"));
  await expect.element(screen.getByText("Changes to T3 Code are ready.")).toBeVisible();
});

it("names a rejected file in the chat and clears the warning after repair", async () => {
  using _editor = open("excalidraw");
  const file = "packages/excalidraw/tests/__snapshots__/MobileMenu.test.tsx.snap";
  source
    .mockRejectedValueOnce(
      new Error(
        `Error invoking remote method 'desktop:launcher-source': LauncherPackageError: Only regular source files in excalidraw-app/ and packages/excalidraw/ can be edited (${file} is not allowed).`,
      ),
    )
    .mockResolvedValueOnce({ draftDigest: "repaired" });
  await using screen = await render(view("unsupported"));
  await expect.element(screen.getByText(/MobileMenu\.test\.tsx\.snap/)).toBeVisible();
  await screen.rerender(view("repaired"));
  await expect.element(screen.getByText("Changes to Excalidraw are ready.")).toBeVisible();
  expect(screen.getByRole("status").element().textContent).not.toContain(file);
});

it("ignores a late read after switching threads", async () => {
  using _editor = open();
  const old = Promise.withResolvers<{ draftDigest: string }>();
  source.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ draftDigest: "" });
  await using screen = await render(view("first"));
  await expect.element(screen.getByText("Checking changes to FigCraft…")).toBeVisible();
  await screen.rerender(view("second"));
  await expect.element(screen.getByText("No changes found.")).toBeVisible();
  old.resolve({ draftDigest: "old" });
  await old.promise;
  await expect.element(screen.getByText("No changes found.")).toBeVisible();
});

it("does not hold a send behind a long build or attribute a late baseline to the turn", async () => {
  using _editor = open();
  using _clock = fakeTimers();
  const locked = Promise.withResolvers<{ draftDigest: string }>();
  source.mockReturnValueOnce(locked.promise);
  const capture = rememberSourceDraft(workspace, "locked");
  await vi.advanceTimersByTimeAsync(1500);
  await capture;
  locked.resolve({ draftDigest: "too late" });
  await locked.promise;
  // The turn stays as the chat's latest with an unknown baseline, so an earlier clean turn never decides for it.
  expect(sourceBaseline("locked", "figcraft", workspace)).toMatchObject({ digest: null });
});

it("keeps source changes visible with a new or existing Store listing", async () => {
  using _editor = open();
  const earlier = { draftDigest: "", hasProposal: true, proposalStamp: "previous" };
  const both = { ...earlier, draftDigest: "new", proposalStamp: "updated" };
  source.mockResolvedValueOnce(earlier).mockResolvedValueOnce(both);
  await rememberSourceDraft(workspace, "both");
  await using screen = await render(view("both"));
  await expect.element(screen.getByText("Changes to FigCraft are ready.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Review mod listing" }).query()).toBeNull();
  showModListing(workspace);
  await expect.element(screen.getByRole("button", { name: "Review mod listing" })).toBeVisible();

  source.mockResolvedValue(earlier);
  await rememberSourceDraft(workspace, "unchanged");
  await screen.rerender(view("unchanged"));
  await expect.element(screen.getByText("No changes found.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Review mod listing" })).toBeVisible();

  source.mockRejectedValueOnce(new Error("Unavailable"));
  await rememberSourceDraft(workspace, "unknown");
  await screen.rerender(view("unknown"));
  await expect.element(screen.getByText("No changes found.")).toBeVisible();

  await rememberSourceDraft(workspace, "partial");
  source.mockResolvedValue({ ...earlier, draftDigest: "new" });
  await screen.rerender(view("partial", { failed: true }));
  await vi.waitFor(() => {
    expect(screen.getByRole("status").element().textContent).toContain("Couldn’t update FigCraft");
  });
});

it("shows only the prepared message's source status in the original canvas chat", async () => {
  using _editor = open();
  setEditor("figcraft", true);
  source.mockRejectedValueOnce(new Error("Workspace busy"));
  await rememberSourceDraft(workspace, "prepared", "figcraft");
  await using screen = await render(view("prepared", { pending: true }));
  expect(screen.getByRole("status").element().textContent).toContain("Waiting for approval");
  await screen.rerender(view("other", { pending: true }));
  expect(screen.getByRole("status").query()).toBeNull();
  setEditor("excalidraw", true);
  await screen.rerender(view("prepared", { pending: true }));
  expect(screen.getByRole("status").query()).toBeNull();
});

// A finished turn in the given runtime mode, as the chat timeline passes it.
function finished(messageId: string, runtimeMode = "auto") {
  const turn = {
    environmentId: "local",
    run: { id: "run", threadId: "thread", userMessageId: messageId, status: "completed" },
    projection: {
      thread: { id: "thread", runtimeMode, interactionMode: "default" },
      attempts: [{ runId: "run", startedModes: { runtimeMode } }],
      messages: [{ id: messageId, role: "user", runId: "run" }],
      nodes: [],
      runtimeRequests: [],
      turnItems: [],
    },
  };
  return { completed: true, turn: turn as unknown as SourceTurn };
}

it.each(["t3", "excalidraw"])(
  "displays an in-flight %s turn receipt without initiating a new build on mount",
  async (id) => {
    using _editor = open(id);
    const done = Promise.withResolvers<SourceBuild>();
    source.mockResolvedValueOnce({ draftDigest: "" }).mockResolvedValue({ draftDigest: "edited" });
    await rememberSourceDraft(workspace, "edit");
    recordTurnSaveReceipt("edit", { status: "building", promise: done.promise, digest: "edited" });
    await using screen = await render(view("edit", finished("edit")));
    await expect
      .element(screen.getByText(id === "t3" ? "Applying to T3 Code…" : "Applying to Excalidraw…"))
      .toBeVisible();
    expect(build).not.toHaveBeenCalled();
    done.resolve({ applied: true, changeId: "change", owner: "edit" });
    await expect.element(screen.getByText("Installed")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Publish mod" })).toBeVisible();
    recordTurnSaveReceipt("edit", {
      status: "saved",
      changeId: "change",
      digest: "edited",
      owner: "edit",
    });
    await screen.rerender(view("other", finished("other")));
    await screen.rerender(view("edit", finished("edit")));
    await expect.element(screen.getByText("Saved")).toBeVisible();
    expect(build).not.toHaveBeenCalled();
  },
);

it("keeps a prepared chat on opening its editor, including the follow-up", async () => {
  setEditor(null);
  const clean = { digest: "", stamp: undefined };
  await rememberSourceDraft(workspace, "open", "figcraft", clean, "thread");
  setEditor("figcraft", true);
  try {
    expect(preparedSourceCheckout("figcraft", "thread")).toBe(workspace);
    await rememberSourceDraft("/chat", "later", undefined, clean, "thread");
    expect(sourceBaseline("later", "figcraft", workspace)?.prepared).toBe(true);
  } finally {
    setEditor(null);
  }
  expect(preparedSourceCheckout("figcraft", "thread")).toBeNull();
});
it("offers the final patch after a stale apply, then hides Review on discard", async () => {
  using _editor = open();
  source.mockResolvedValueOnce({ draftDigest: "" }).mockResolvedValue({ draftDigest: "patch" });
  await rememberSourceDraft(workspace, "stale");
  recordTurnSaveReceipt("stale", { status: "refused", reason: "stale" });
  const result = finished("stale");
  await settleSourceTurn(result.turn, "stale");
  await using screen = await render(view("stale", result));
  const review = screen.getByRole("button", { name: "Review changes" });
  await expect.element(review).toBeVisible();
  source.mockResolvedValue({ draftDigest: "" });
  window.dispatchEvent(new Event("launcher-mods-changed"));
  await expect.element(screen.getByText("No changes found.")).toBeVisible();
  expect(review.query()).toBeNull();
  expect(build).not.toHaveBeenCalled();
});
it.each(["broken", "fixed"])("only builds the repaired files at turn end (%s)", async (digest) => {
  using _editor = open();
  source.mockResolvedValueOnce({ draftDigest: "" }).mockResolvedValue({ draftDigest: digest });
  await rememberSourceDraft(workspace, "repair");
  recordTurnSaveReceipt("repair", { status: "refused", reason: "failed", digest: "broken" });
  const result = finished("repair");
  await settleSourceTurn(result.turn, "repair");
  expect(build).toHaveBeenCalledTimes(digest === "fixed" ? 1 : 0);
});
it("settles a clean Auto turn without Apply and never builds from history", async () => {
  using _editor = open();
  source.mockResolvedValueOnce({ draftDigest: "" }).mockResolvedValue({ draftDigest: "edited" });
  await rememberSourceDraft(workspace, "change");
  const { turn } = finished("change");
  build.mockResolvedValue({ applied: true, changeId: "saved", owner: "change" });
  await settleSourceTurn(turn, "change");
  expect(build).toHaveBeenCalledTimes(1);
  await using screen = await render(view("change", finished("change")));
  await screen.rerender(view("unknown", finished("unknown")));
  expect(screen.getByRole("button", { name: "Review changes" }).query()).toBeNull();
  expect(build).toHaveBeenCalledTimes(1);
});
it("offers Review for a recorded patch when Auto is off", async () => {
  using _editor = open();
  source.mockResolvedValueOnce({ draftDigest: "" }).mockResolvedValue({ draftDigest: "edited" });
  await rememberSourceDraft(workspace, "strict");
  const result = finished("strict", "approval-required");
  await settleSourceTurn(result.turn, "strict");
  await using screen = await render(view("strict", result));
  await expect.element(screen.getByRole("button", { name: "Review changes" })).toBeVisible();
  expect(build).not.toHaveBeenCalled();
});

it("credits only the saving turn when another turn joined its receipt", async () => {
  using _editor = open();
  const done = Promise.withResolvers<SourceBuild>();
  source.mockResolvedValueOnce({ draftDigest: "" }).mockResolvedValue({ draftDigest: "edited" });
  await rememberSourceDraft(workspace, "first");
  recordTurnSaveReceipt("first", { status: "building", promise: done.promise, digest: "edited" });
  await using screen = await render(view("first", finished("first")));
  await expect.element(screen.getByText("Applying to FigCraft…")).toBeVisible();

  await rememberSourceDraft(workspace, "follow");
  recordTurnSaveReceipt("follow", { status: "building", promise: done.promise, digest: "edited" });
  await screen.rerender(view("follow", finished("follow")));
  await expect.element(screen.getByText("Applying to FigCraft…")).toBeVisible();
  done.resolve({ applied: true, changeId: "change", owner: "first" });
  // The follow-up saved nothing of its own, so it gets no receipt for the first turn's save.
  await expect.element(screen.getByText("No changes found.")).toBeVisible();
  expect(screen.getByText(/Installed|Saved/).query()).toBeNull();
  expect(screen.getByText("Earlier edits remain", { exact: false }).query()).toBeNull();
  await screen.rerender(view("first", finished("first")));
  await expect.element(screen.getByText("Installed")).toBeVisible();
  expect(build).not.toHaveBeenCalled();
});

it("offers an unsent fix only in the failed build’s own chat, preserving typing", async () => {
  using _editor = open();
  const { turn } = finished("repair");
  const ref = { environmentId: turn.environmentId, threadId: turn.run.threadId };
  const store = useComposerDraftStore.getState();
  const previous = threadSelection.current;
  try {
    threadSelection.current = "local:thread";
    store.setPrompt(ref, "Keep the shortcuts");
    source.mockResolvedValueOnce({ draftDigest: "" }).mockResolvedValue({ draftDigest: "edit" });
    await rememberSourceDraft(workspace, "repair");
    recordTurnSaveReceipt("repair", {
      status: "refused",
      reason: "failed",
      detail: "Missing icon",
      digest: "edit",
    });
    await using screen = await render(view("repair", { turn, completed: true }));
    const review = screen.getByRole("button", { name: "Review fix request" });
    await expect.element(review).toBeVisible();
    threadSelection.current = "local:other";
    await review.click();
    expect(store.getComposerDraft(ref)?.prompt).toBe("Keep the shortcuts");
    expect(threadSelection.current).toBe("local:other");
    threadSelection.current = "local:thread";
    await review.click();
    await vi.waitFor(() =>
      expect(JSON.stringify(store.getComposerDraft(ref)?.appViewContexts)).toContain(
        "Missing icon",
      ),
    );
    expect(store.getComposerDraft(ref)?.prompt).toMatch(
      /^Keep the shortcuts\n\nFix the last change to FigCraft/,
    );
    await review.click();
    expect(store.getComposerDraft(ref)?.appViewContexts).toHaveLength(1);
    expect(build).not.toHaveBeenCalled();
  } finally {
    threadSelection.current = previous;
    store.setPrompt(ref, "");
  }
});

it("never auto-builds on mount after an explicit apply refused the turn (F12 single save receipt)", async () => {
  using _editor = open("excalidraw");
  const { turn } = finished("refused-f12");
  source.mockResolvedValueOnce({ draftDigest: "" }).mockResolvedValue({ draftDigest: "edited" });
  await rememberSourceDraft(workspace, "refused-f12");
  recordTurnSaveReceipt("refused-f12", { status: "refused", reason: "stale", digest: "edited" });
  await using screen = await render(view("refused-f12", { turn, completed: true }));
  await expect.element(screen.getByRole("button", { name: "Review changes" })).toBeVisible();
  expect(build).not.toHaveBeenCalled();
});
