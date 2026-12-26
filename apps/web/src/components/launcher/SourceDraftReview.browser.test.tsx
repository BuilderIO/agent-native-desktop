import {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RuntimeRequestId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as Hex from "effect/encoding/Hex";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  launchFakeThread,
  threadWithHistory,
} from "../../../test/fakeEnvironment";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { acquire, closeEditor, editors, noteModChanges, setEditor, setTabEdition } from "./library";
import { applySourceDraft } from "./applySourceDraft";
import { SourceDraftReview } from "./SourceDraftReview";
import { settleSourceTurn } from "./sourceSettlement";
import { rememberSourceDraft } from "./sourceTurn";
import { SourceTurnStatus } from "./SourceTurnStatus";
import "~/index.css";

const source = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock("../ui/toast", () => ({ toastManager: { add: toast } }));
const detail = vi.hoisted(() => vi.fn());
vi.mock("~/state/queries", () => ({
  useTurnItemDetail: (target: unknown) => (target ? detail(target) : { isSuccess: false }),
}));
vi.mock("./sourceClient", () => ({ hasSource: true, hasT3: true, source }));
it("reviews an unowned draft after restart only on completion, rechecks the patch and applies after leaving chat", async () => {
  const workspace = "/managed/figcraft";
  const id = "figcraft";
  const patch =
    "diff --git a/web.ts b/web.ts\n--- a/web.ts\n+++ b/web.ts\n@@ -1 +1 @@\n-old\n+new\n";
  const digest = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(patch))),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
  const building = Promise.withResolvers<{ applied: boolean }>();
  const file = "web/__snapshots__/Menu.test.tsx.snap";
  const updated = vi.fn();
  window.addEventListener("launcher-source-updated", updated);
  setEditor(id, true, { source: workspace });
  try {
    source
      .mockResolvedValueOnce({ draftDigest: digest })
      .mockRejectedValueOnce(
        new Error(`Only regular source files in web/ can be edited (${file} is not allowed).`),
      )
      .mockResolvedValueOnce({ patch: "stale" })
      .mockResolvedValueOnce({ patch })
      .mockReturnValueOnce(building.promise)
      .mockResolvedValue({ draftDigest: "" });
    const view = (completed: boolean, pending = false) => (
      <GTProvider translations={{ en: {} }} locale="en">
        <SourceTurnStatus
          workspace={workspace}
          messageId="turn"
          pending={pending}
          settled
          completed={completed}
          failed={false}
        />
      </GTProvider>
    );
    await using screen = await render(view(false, true));
    const review = screen.getByRole("button", { name: "Review changes" });
    expect(review.query()).toBeNull();
    await screen.rerender(view(false));
    await expect.element(screen.getByText("Changes to FigCraft are ready.")).toBeVisible();
    expect(review.query()).toBeNull();
    await screen.rerender(view(true));
    await expect.element(review).toBeEnabled();
    expect(source).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Changes to FigCraft are ready.").query()).toBeNull();
    await review.click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(screen.getByRole("alert").element().textContent).toContain(file);
    expect(page.getByRole("dialog").query()).toBeNull();
    await review.click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Your edits changed. Review them again before applying.");
    expect(page.getByRole("dialog").query()).toBeNull();
    await review.click();
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    expect(source).toHaveBeenLastCalledWith({
      action: "editorApplyDraft",
      id,
      workspace,
      reviewedPatch: patch,
    });
    setEditor(null);
    expect(updated).not.toHaveBeenCalled();
    building.resolve({ applied: true });
    await vi.waitFor(() => expect(updated).toHaveBeenCalledOnce());
  } finally {
    window.removeEventListener("launcher-source-updated", updated);
    setEditor(null);
    building.resolve({ applied: false });
  }
});

it("keeps a saved change pending until the open FigCraft tab activates it", async () => {
  const id = "figcraft";
  const app = editors.find((entry) => entry.id === id)!;
  const patch =
    "diff --git a/web.ts b/web.ts\n--- a/web.ts\n+++ b/web.ts\n@@ -1 +1 @@\n-old\n+new\n";
  const digest = Hex.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(patch))),
  );
  await acquire({ ...app, url: "about:blank" }, "open");
  try {
    toast.mockClear();
    source.mockReset().mockResolvedValueOnce({ patch }).mockResolvedValueOnce({ applied: true });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <SourceDraftReview id={id} workspace="/managed/figcraft" digest={digest} />
      </GTProvider>,
    );
    await screen.getByRole("button", { name: "Review changes" }).click();
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect.element(screen.getByRole("button", { name: "Open FigCraft" })).toBeVisible();
    expect(toast).not.toHaveBeenCalled();
    await expect.element(screen.getByRole("button", { name: "Publish mod" })).toBeVisible();
    expect(screen.container.textContent).not.toContain("Installed");
    expect(source).toHaveBeenCalledTimes(2);
    await act(() => {
      setTabEdition(id, "about:blank");
      noteModChanges([{ appId: id, id: "another-change" }]);
    });
    await expect.element(screen.getByRole("button", { name: "Open FigCraft" })).toBeVisible();
    expect(screen.container.textContent).not.toContain("reopen");
  } finally {
    closeEditor(id);
    source.mockReset();
  }
});

it("offers Apply only for this Auto turn’s exact edit and rechecks the target before building", async () => {
  using _environment = installFakeEnvironment([]);
  const workspace = "/managed/excalidraw";
  const id = "excalidraw";
  const name = "excalidraw-app/App.tsx";
  const hunks = "@@ -1 +1 @@\n-light\n+dark\n";
  const patch = `diff --git a/${name} b/${name}\nindex ${"1".repeat(40)}..${"2".repeat(40)} 100644\n--- a/${name}\n+++ b/${name}\n${hunks}`;
  const digest = Hex.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(patch))),
  );
  const thread = threadWithHistory("requested", 1);
  const providerThreadId = ProviderThreadId.make("provider");
  const providerTurnId = ProviderTurnId.make("turn");
  const activeAttemptId = RunAttemptId.make("attempt");
  const run = { ...thread.runs[0]!, activeAttemptId, providerThreadId };
  const item = {
    ...thread.items[1]!,
    type: "file_change" as const,
    providerThreadId,
    providerTurnId,
    fileName: `${workspace}/${name}`,
  };
  const { projection } = launchFakeThread({ ...thread, runs: [run], items: [item] });
  const attempt = {
    id: activeAttemptId,
    runId: run.id,
    providerThreadId,
    providerTurnId,
    providerInstanceId: run.providerInstanceId,
    rootNodeId: NodeId.make("root"),
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    reason: "initial" as const,
    status: "completed" as const,
    attemptOrdinal: 1,
    startedModes: { runtimeMode: "auto" as const, interactionMode: "default" as const },
  };
  const turn = {
    environmentId: ENVIRONMENT_ID,
    run,
    projection: {
      ...projection,
      thread: { ...projection.thread, runtimeMode: "auto" as const },
      attempts: [attempt],
      messages: [
        {
          id: run.userMessageId,
          threadId: run.threadId,
          runId: run.id,
          nodeId: null,
          role: "user" as const,
          text: "Switch to dark mode",
          attachments: [],
          streaming: false,
          createdAt: run.requestedAt,
          updatedAt: run.requestedAt,
          createdBy: "user" as const,
          creationSource: "web" as const,
        },
      ],
    },
  };
  detail.mockReset().mockReturnValue({ isSuccess: false });
  const apply = vi.fn();
  const delayed = Promise.withResolvers<{ draftDigest: string }>();
  const read = vi.fn(async () => ({ draftDigest: digest }));
  source.mockReset().mockImplementation(({ action, reviewedPatch }) => {
    if (action === "sourceDraft") return read();
    if (action === "editorReview") return review();
    if (action === "editorApplyDraft") apply(reviewedPatch);
    return Promise.resolve({ applied: true });
  });
  const review = vi.fn(async () => ({ patch }));
  setEditor(id, true);
  try {
    read.mockResolvedValueOnce({ draftDigest: "" });
    await rememberSourceDraft(workspace, run.userMessageId, id);
    const view = (overrides: Partial<OrchestrationV2ThreadProjection> = {}) => (
      <GTProvider translations={{ en: {} }} locale="en">
        <SourceTurnStatus
          workspace="/scratch"
          messageId={run.userMessageId}
          pending={false}
          settled
          completed
          failed={false}
          turn={{ ...turn, projection: { ...turn.projection, ...overrides } }}
        />
      </GTProvider>
    );
    const strict = {
      attempts: [
        {
          ...attempt,
          startedModes: {
            runtimeMode: "approval-required" as const,
            interactionMode: "default" as const,
          },
        },
      ],
    };
    await settleSourceTurn(
      { ...turn, projection: { ...turn.projection, ...strict } },
      run.userMessageId,
    );
    await using screen = await render(view(strict));
    const button = screen.getByRole("status").getByRole("button", { name: "Apply", exact: true });
    await expect.element(screen.getByRole("button", { name: "Review changes" })).toBeEnabled();
    expect(button.query()).toBeNull();
    expect(detail).not.toHaveBeenCalled();
    // The Auto turn builds on its own. A stale review falls back to the exact-edit Apply.
    review.mockResolvedValueOnce({ patch: `${patch}\n` });
    await screen.rerender(<div />);
    read.mockResolvedValueOnce({ draftDigest: "" });
    await rememberSourceDraft(workspace, run.userMessageId, id);
    await settleSourceTurn(turn, run.userMessageId);
    expect(review).toHaveBeenCalledOnce();
    await screen.rerender(view());
    await vi.waitFor(() => expect(detail).toHaveBeenCalled());
    expect(apply).not.toHaveBeenCalled();
    expect(detail).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: thread.id, itemId: item.id }),
    );
    expect(button.query()).toBeNull();
    detail.mockReturnValue({ isSuccess: true, data: { item: { ...item, diffStr: hunks } } });
    await screen.rerender(view({ turnItems: [{ ...item }] }));
    await expect.element(button).toBeEnabled();
    await screen.rerender(
      view({
        runtimeRequests: [
          {
            id: RuntimeRequestId.make("approval"),
            nodeId: attempt.rootNodeId,
            providerTurnId,
            nativeRequestRef: null,
            kind: "file-change",
            status: "resolved",
            responseCapability: { type: "message" },
            createdAt: run.requestedAt,
            resolvedAt: run.completedAt,
          },
        ],
      }),
    );
    expect(button.query()).toBeNull();
    await screen.rerender(view({ turnItems: [item, item] }));
    expect(button.query()).toBeNull();
    await screen.rerender(view());
    await expect.element(button).toBeEnabled();
    await screen.getByRole("button", { name: "View code" }).click();
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    read.mockResolvedValueOnce({ draftDigest: "changed" });
    await button.click();
    await expect
      .element(screen.getByRole("alert"))
      .toHaveTextContent("Your edits changed. Review them again before applying.");
    expect(apply).not.toHaveBeenCalled();
    expect(button.query()).toBeNull();
    await screen.rerender(<div />);
    await screen.rerender(view());
    await expect.element(button).toBeEnabled();
    read.mockReturnValueOnce(delayed.promise);
    await button.click();
    expect(source).toHaveBeenLastCalledWith({ action: "sourceDraft", id, workspace });
    setEditor("figcraft", true);
    await vi.waitFor(() => expect(button.query()).toBeNull());
    delayed.resolve({ draftDigest: digest });
    await delayed.promise;
    expect(apply).not.toHaveBeenCalled();
    setEditor(id, true);
    await expect.element(button).toBeEnabled();
    await button.click();
    await expect.element(screen.getByText("Installed")).toBeVisible();
    expect(apply.mock.calls).toEqual([[patch]]);
  } finally {
    delayed.resolve({ draftDigest: digest });
    setEditor(null);
    source.mockReset();
  }
});

it("keeps a successful OpenCode review receipt when the same conversation reopens", async () => {
  using _environment = installFakeEnvironment([]);
  const id = "opencode";
  const workspace = "/managed/opencode";
  const app = editors.find((entry) => entry.id === id)!;
  const patch = ["web.ts", "tips.ts"]
    .map(
      (name) =>
        `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n-old\n+new\n`,
    )
    .join("");
  const digest = Hex.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(patch))),
  );
  const view = (messageId: string) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <SourceTurnStatus
        workspace={workspace}
        messageId={messageId}
        pending={false}
        settled
        completed
        failed={false}
      />
    </GTProvider>
  );
  let draftDigest = "";
  source.mockReset().mockImplementation(async ({ action, reviewedPatch }) => {
    if (action === "open") return { version: "1" };
    if (action === "sourceDraft") return { draftDigest };
    if (action === "editorReview") return { patch };
    if (action === "editorApplyDraft" && reviewedPatch === patch) {
      draftDigest = "";
      return { applied: true };
    }
    return {};
  });
  try {
    await acquire(app, "open");
    setEditor(id, true);
    const thread = threadWithHistory("tips", 1);
    const run = thread.runs[0]!;
    const { projection } = launchFakeThread(thread);
    await rememberSourceDraft(workspace, run.userMessageId, id);
    draftDigest = digest;
    await settleSourceTurn({ environmentId: ENVIRONMENT_ID, run, projection }, run.userMessageId);
    await using screen = await render(view(run.userMessageId));
    await screen.getByRole("button", { name: "Review changes" }).click();
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect.element(screen.getByRole("button", { name: "Open OpenCode" })).toBeVisible();
    await screen.rerender(<></>);
    closeEditor(id);
    await acquire(app, "open");
    setEditor(id, true);
    await screen.rerender(view(run.userMessageId));
    await expect.element(screen.getByRole("button", { name: "Open OpenCode" })).toBeVisible();
    expect(screen.container.textContent).not.toContain("No changes found");
    await rememberSourceDraft(workspace, "next", id);
    await screen.rerender(view("next"));
    await expect.element(screen.getByText("No changes found.")).toBeVisible();
    expect(source.mock.calls.filter(([r]) => r.action === "editorApplyDraft")).toHaveLength(1);
    expect(source.mock.calls.filter(([r]) => r.action === "open")).toHaveLength(2);
  } finally {
    closeEditor(id);
    source.mockReset();
  }
});

it("records a lost same-line race as rejected without preparing a build-failure recovery", async () => {
  const onFailure = vi.fn();
  const lost = vi.fn(async () => {
    throw new Error("The draft changed during the build.");
  });
  const broken = vi.fn(async () => {
    throw new Error("vite build failed");
  });
  await expect(
    applySourceDraft("figcraft", "/managed/figcraft", "patch", "digest", "turn", lost, onFailure),
  ).resolves.toBeUndefined();
  expect(onFailure).not.toHaveBeenCalled();
  await expect(
    applySourceDraft("figcraft", "/managed/figcraft", "patch", "digest", "turn", broken, onFailure),
  ).resolves.toBeUndefined();
  expect(onFailure).toHaveBeenCalledExactlyOnceWith(new Error("vite build failed"));
});

it("leads supervised review with the request and proposed behavior and keeps code behind View code", async () => {
  const id = "figcraft";
  const patch =
    "diff --git a/web.ts b/web.ts\n--- a/web.ts\n+++ b/web.ts\n@@ -1 +1 @@\n-old\n+new\n";
  const digest = Hex.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(patch))),
  );
  source.mockReset().mockResolvedValueOnce({ patch });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <SourceDraftReview
        id={id}
        workspace="/managed/figcraft"
        digest={digest}
        request="Add a keyboard shortcut to toggle the ruler overlay"
        summary="Adds Cmd+R to toggle the canvas ruler overlay in FigCraft."
      />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Review changes" }).click();
  const dialog = page.getByRole("dialog", { name: "Apply changes to FigCraft?" });
  await expect.element(dialog).toBeVisible();
  await expect
    .element(dialog.getByText(/Add a keyboard shortcut to toggle the ruler overlay/))
    .toBeVisible();
  await expect
    .element(dialog.getByText(/Adds Cmd\+R to toggle the canvas ruler overlay in FigCraft\./))
    .toBeVisible();
  await expect.element(dialog.getByText(/Proposed change \(as requested\):/)).toBeVisible();
  expect(dialog.getByText(/This package contains runnable code/).query()).toBeNull();
  expect(dialog.getByText("1 file changed").query()).toBeNull();
  await dialog.getByRole("button", { name: "View code" }).click();
  await expect.element(dialog.getByText(/This package contains runnable code/)).toBeVisible();
  await expect.element(dialog.getByText("1 file changed")).toBeVisible();
  await expect.element(dialog.getByText("web.ts")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
});
