import { GTProvider } from "gt-react";
import { runAdvancedAction, type AdvancedAction } from "./customModAdvanced";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";
import "~/index.css";
import { EditorSourceMod } from "./EditorSourceMod";

const mocks = vi.hoisted(() => ({
  action: vi.fn(),
  shell: vi.fn(),
  connect: vi.fn(async () => true),
  recover: vi.fn<typeof import("./backgroundAction").runBackgroundAction>(),
  open: vi.fn(async () => true),
  source: vi.fn(
    async (_request: Record<string, unknown>, _onPreparing?: () => void) =>
      ({}) as Record<string, unknown>,
  ),
  chat: vi.fn(async (_path: string, _prompt: string) => {}),
  editor: vi.fn(),
  changes: vi.fn(),
  confirm: vi.fn(async (_message: string) => true),
  toastAdd: vi.fn(),
}));

vi.mock("./installSession", async (original) => ({
  ...(await original<typeof import("./installSession")>()),
  connectForCustomization: mocks.connect,
}));
vi.mock("./backgroundAction", async (original) => ({
  ...(await original<typeof import("./backgroundAction")>()),
  runBackgroundAction: (request: Parameters<typeof mocks.recover>[0]) =>
    request.action === "update"
      ? request.execute(new AbortController().signal)
      : mocks.recover(request),
  useBackgroundAction: mocks.action,
  openBackgroundAction: mocks.open,
}));
vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  useQuietThreadShell: mocks.shell,
}));
vi.mock("./modAppChat", async (original) => ({
  ...(await original<typeof import("./modAppChat")>()),
  openModChat: mocks.open,
}));
vi.mock("./sourceClient", () => ({ hasSource: true, hasT3: false, source: mocks.source }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => mocks.chat }));
vi.mock("./library", async (original) => ({
  ...(await original<typeof import("./library")>()),
  setEditor: mocks.editor,
  noteModChanges: mocks.changes,
}));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: mocks.confirm }));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toastAdd } }));

const advanced = (action: AdvancedAction, appId = "figcraft") =>
  vi.waitFor(() => expect(runAdvancedAction(appId, action)).toBe(true));
const button = (name: string) => page.getByRole("button", { name, exact: true });
const samplePatch = [
  "diff --git a/crates/ui-egui/src/menus.rs b/crates/ui-egui/src/menus.rs",
  "--- a/crates/ui-egui/src/menus.rs",
  "+++ b/crates/ui-egui/src/menus.rs",
  "@@ -1 +1 @@",
  '-const LABEL: &str = "Old";',
  '+const LABEL: &str = "New";',
  "",
].join("\n");

function Surface({
  appId = "figcraft",
  name = "FigCraft",
  visible,
  mounted = true,
  onEditionChange,
}: {
  appId?: string;
  name?: string;
  visible: boolean;
  mounted?: boolean;
  onEditionChange: () => void;
}) {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      {mounted ? (
        <EditorSourceMod
          appId={appId}
          name={name}
          version="0.20.0"
          visible={visible}
          onEditionChange={onEditionChange}
        />
      ) : null}
      {visible ? <aside data-style-controls={appId} /> : null}
    </GTProvider>
  );
}

it("prepares source workspace, reviews diff, builds preview, keeps, and rolls back", async () => {
  vi.clearAllMocks();
  const state = {
    prepared: false,
    saved: false,
    canRollback: false,
    preview: false,
    previewing: false,
    coldBuild: true,
    hasReviewedPatch: true,
  };
  let currentPatch = "";

  const approval = Promise.withResolvers<void>();
  const checkout = Promise.withResolvers<void>();
  mocks.source.mockImplementation(async (request, onPreparing) => {
    switch (request.action) {
      case "editorStatus":
        return { ...state };
      case "editorPrepare":
        await approval.promise;
        onPreparing?.();
        await checkout.promise;
        state.prepared = true;
        return { workspace: "/local/editor-source/figcraft/workspace" };
      case "editorReview":
        return { patch: currentPatch };
      case "editorPreview":
        state.preview = true;
        state.previewing = true;
        state.coldBuild = false;
        return { ...state, editionId: "edition-abc123" };
      case "editorSave":
        state.saved = true;
        state.canRollback = true;
        state.preview = false;
        state.previewing = false;
        currentPatch = "";
        return { ...state };
      case "editorRollback":
        state.saved = false;
        state.canRollback = false;
        return { ...state };
      default:
        return { ...state };
    }
  });

  const onEditionChange = vi.fn();
  await using screen = await render(<Surface visible onEditionChange={onEditionChange} />);

  await button("Create a mod").click();
  const preparing = page.getByText("Preparing FigCraft…");
  expect(preparing.query()).toBeNull();
  expect(mocks.chat).not.toHaveBeenCalled();
  await act(async () => approval.resolve());
  await expect.element(preparing).toBeVisible();
  expect(mocks.chat).not.toHaveBeenCalled();
  await act(async () => checkout.resolve());
  await vi.waitFor(() =>
    expect(mocks.editor).toHaveBeenCalledWith("figcraft", true, {
      source: "/local/editor-source/figcraft/workspace",
    }),
  );
  expect(mocks.chat).toHaveBeenCalledExactlyOnceWith("/local/editor-source/figcraft/workspace", "");

  currentPatch = samplePatch;
  await advanced("review");
  expect(mocks.chat).toHaveBeenCalledTimes(1);
  expect(onEditionChange).not.toHaveBeenCalled();
  await screen.getByText("View code").click();
  await expect.element(screen.getByText(/menus\.rs/)).toBeVisible();
  await expect.element(screen.getByText(/Only build changes you trust/)).toBeVisible();
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
  expect(onEditionChange).toHaveBeenCalledTimes(1);

  await button("Keep").click();
  expect(onEditionChange).toHaveBeenCalledTimes(2);

  await advanced("restore");
  await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledOnce());
  await vi.waitFor(() =>
    expect(mocks.changes).toHaveBeenCalledWith([
      { appId: "figcraft", id: "source-edition", update: true },
    ]),
  );
  expect(onEditionChange).toHaveBeenCalledTimes(2);
});

it("explains the first build and preserves in-flight build progress and result across navigation", async () => {
  vi.clearAllMocks();
  const buildGate = Promise.withResolvers<Record<string, unknown>>();
  const state = {
    prepared: true,
    saved: false,
    canRollback: false,
    preview: false,
    previewing: false,
    building: false,
    coldBuild: true,
  };

  mocks.source.mockImplementation(async (request) => {
    switch (request.action) {
      case "editorStatus":
        return { ...state };
      case "editorReview":
        return { patch: samplePatch };
      case "editorPreview":
        state.building = true;
        return await buildGate.promise;
      default:
        return { ...state };
    }
  });

  const onEditionChange = vi.fn();
  await using screen = await render(
    <Surface appId="photocraft" name="PhotoCraft" visible onEditionChange={onEditionChange} />,
  );

  await advanced("review", "photocraft");
  await button("Build preview").click();
  await expect.element(screen.getByText(/first build compiles the app from source/)).toBeVisible();
  await expect.element(screen.getByText(/keep working and return here anytime/)).toBeVisible();

  // Simulate closing the drawer and switching away to another tab/chat mid-build.
  await screen.rerender(
    <Surface
      appId="photocraft"
      name="PhotoCraft"
      visible={false}
      mounted={false}
      onEditionChange={onEditionChange}
    />,
  );

  // Returning while still building preserves the live build indicator.
  await screen.rerender(
    <Surface
      appId="photocraft"
      name="PhotoCraft"
      visible
      mounted
      onEditionChange={onEditionChange}
    />,
  );
  await expect.element(screen.getByText(/Building PhotoCraft preview/)).toBeVisible();

  // Navigate away again and finish the build while away.
  await screen.rerender(
    <Surface
      appId="photocraft"
      name="PhotoCraft"
      visible={false}
      mounted={false}
      onEditionChange={onEditionChange}
    />,
  );
  state.building = false;
  state.preview = true;
  state.previewing = true;
  state.coldBuild = false;
  buildGate.resolve({ ...state, editionId: "edition-nav123" });

  // Returning after completion shows Keep/Discard immediately without losing the build.
  await screen.rerender(
    <Surface
      appId="photocraft"
      name="PhotoCraft"
      visible
      mounted
      onEditionChange={onEditionChange}
    />,
  );
  await expect.element(button("Keep")).toBeVisible();
  await expect.element(button("Discard")).toBeVisible();
  expect(mocks.toastAdd).not.toHaveBeenCalled();
});

it.each([false, true])(
  "rechecks both Update controls when a mod activates with updatePending=%s",
  async (updatePending) => {
    vi.clearAllMocks();
    const saved = { prepared: true, saved: true, updatePending: true, canRollback: false };
    const fresh = Promise.withResolvers<Record<string, unknown>>();
    mocks.source.mockImplementation(async () => ({ ...saved }));
    const onEditionChange = vi.fn();
    const view = (pending: boolean) => (
      <GTProvider translations={{ en: {} }} locale="en">
        <EditorSourceMod
          appId="excalidraw"
          name="Excalidraw"
          version="1"
          visible
          needsReopen={pending}
          onEditionChange={onEditionChange}
        />
        <aside>
          <div data-editor-update />
          <div data-style-controls="excalidraw" />
        </aside>
      </GTProvider>
    );
    await using screen = await render(view(false));
    const update = button("Update Excalidraw");
    const replay = button("Update and replay");
    await expect.element(update).toBeEnabled();
    await expect.element(replay).toBeEnabled();
    await screen.rerender(view(true));
    expect(update.query()).toBeNull();
    expect(replay.query()).toBeNull();

    // The release version stays the same when a reviewed mod replaces the saved build.
    mocks.source.mockClear().mockImplementation(() => fresh.promise);
    await screen.rerender(view(false));
    expect(update.query()).toBeNull();
    expect(replay.query()).toBeNull();
    await act(async () => {
      fresh.resolve({ ...saved, updatePending, canRollback: true });
      await fresh.promise;
    });
    if (updatePending) {
      await expect.element(update).toBeEnabled();
      await expect.element(replay).toBeEnabled();
    } else {
      expect(update.query()).toBeNull();
      expect(replay.query()).toBeNull();
    }
    expect(mocks.source.mock.calls).toEqual([[{ action: "editorStatus", id: "excalidraw" }]]);
    expect(onEditionChange).not.toHaveBeenCalled();
    expect(mocks.chat).not.toHaveBeenCalled();
  },
);

it("shows actionable conflict advice instead of preview build failure when Update and replay conflicts", async () => {
  mocks.source.mockImplementation(async (request: Record<string, unknown>) => {
    if (request.action === "editorStatus") {
      return {
        prepared: true,
        saved: true,
        canRollback: true,
        preview: false,
        previewing: false,
        coldBuild: false,
        updatePending: true,
      };
    }
    if (request.action === "editorCheckpoints") return { dirty: false };
    if (request.action === "editorUpgrade") {
      throw new Error(
        "Error invoking remote method 'desktop:launcher-source': Error: Could not merge saved FigCraft changes with the update. Check for conflicts. Your current edition is still active; update or roll back your edits in Mods, then try again.",
      );
    }
    return {};
  });

  await using screen = await render(
    <Surface appId="figcraft" name="FigCraft" visible mounted onEditionChange={vi.fn()} />,
  );

  await screen.getByRole("button", { name: "Update and replay" }).click();
  await expect
    .element(
      screen.getByText(
        "Could not merge saved edits. Inspect the conflicting changes and preserve the working edition.",
      ),
    )
    .toBeVisible();
  expect(mocks.toastAdd).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "error",
      title: "FigCraft update stopped",
      description:
        "Could not merge saved edits. Inspect the conflicting changes and preserve the working edition.",
    }),
  );
  expect(mocks.toastAdd).not.toHaveBeenCalledWith(
    expect.objectContaining({ title: "FigCraft preview build failed" }),
  );
});

it("unlocks review when a build started outside the drawer finishes", async () => {
  using _clock = fakeTimers();
  const status = { prepared: true, building: true, previewing: false };
  mocks.source.mockImplementation(async () => ({ ...status }));
  await using screen = await render(
    <Surface appId="hyperframes" name="HyperFrames" visible onEditionChange={vi.fn()} />,
  );
  await expect.element(screen.getByText(/Building HyperFrames preview/)).toBeVisible();
  status.building = false;
  status.previewing = true;
  await vi.advanceTimersByTimeAsync(2000);
  await expect.element(button("Keep")).toBeEnabled();
});

it("can retry a failed rebuild after returning to Mods while it was running", async () => {
  vi.clearAllMocks();
  mocks.recover.mockImplementationOnce(({ execute }) => execute(new AbortController().signal));
  const build = Promise.withResolvers<Record<string, unknown>>();
  let attempt = 0;
  const onEditionChange = vi.fn();
  const status = { prepared: true, saved: true, previewing: true, building: false };
  mocks.source.mockImplementation(async ({ action }) => {
    if (action === "editorReview") return { patch: samplePatch };
    if (action === "editorPreview" && ++attempt === 1) {
      status.building = true;
      return build.promise;
    }
    if (action === "editorPreview") return { ...status, editionId: "built" };
    return { ...status };
  });
  const drawer = (visible: boolean) => (
    <Surface
      appId="pdfcraft"
      name="PdfCraft"
      visible={visible}
      mounted={visible}
      onEditionChange={onEditionChange}
    />
  );
  await using screen = await render(drawer(true));
  await advanced("review", "pdfcraft");
  await button("Build preview").click();
  await vi.waitFor(() => expect(status.building).toBe(true));
  await screen.rerender(drawer(false));
  await screen.rerender(drawer(true));
  await expect.element(screen.getByText(/Building PdfCraft preview/)).toBeVisible();
  status.building = false;
  build.reject(new Error("compiler error"));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(onEditionChange).not.toHaveBeenCalled();
  expect(attempt).toBe(1);
  expect(mocks.recover).toHaveBeenCalledOnce();
  expect(mocks.toastAdd).not.toHaveBeenCalled();
  await expect.element(button("Build preview")).toBeEnabled();
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeEnabled();
  expect(onEditionChange).toHaveBeenCalledOnce();
});

it("identifies the unsupported snapshot and keeps an existing preview available during repair", async () => {
  vi.clearAllMocks();
  const file = "excalidraw-app/tests/__snapshots__/MobileMenu.test.tsx.snap";
  const onEditionChange = vi.fn();
  const workspace = "/local/editor-source/excalidraw/workspace";
  mocks.source.mockImplementation(async ({ action }) => {
    if (action === "editorPrepare") return { workspace };
    if (action === "editorReview") {
      throw new Error(
        `Only regular source files in excalidraw-app/ and packages/excalidraw/ can be edited (${file} is not allowed).`,
      );
    }
    return { saved: true, previewing: true, prepared: true };
  });
  await using screen = await render(
    <Surface appId="excalidraw" name="Excalidraw" visible onEditionChange={onEditionChange} />,
  );
  await expect.element(button("Keep")).toBeVisible();
  await advanced("review", "excalidraw");
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByRole("alert").element().textContent).toContain(file);
  await expect.element(button("Keep")).toBeVisible();
  expect(onEditionChange).not.toHaveBeenCalled();
  for (const action of ["editorDiscard", "editorSave", "editorPreview"]) {
    expect(mocks.source).not.toHaveBeenCalledWith(expect.objectContaining({ action }));
  }
});

it("rebuilds once in the background if preparation finished during a failed build", async () => {
  vi.clearAllMocks();
  const appId = "editor-cold";
  const onEditionChange = vi.fn();
  let attempts = 0;
  mocks.source.mockImplementation(async ({ action, background }) => {
    if (action === "editorReview") return { patch: samplePatch };
    if (action === "editorPreview") {
      if (++attempts === 1) throw new Error("Build interrupted");
      expect(background).toBe(true);
      return { previewing: true, editionId: "new" };
    }
    return { prepared: true, coldBuild: attempts === 0 };
  });
  mocks.recover.mockImplementationOnce(({ execute }) => execute(new AbortController().signal));
  await using screen = await render(
    <Surface appId={appId} visible onEditionChange={onEditionChange} />,
  );
  await advanced("review", appId);
  await button("Build preview").click();
  await expect.element(screen.getByRole("button", { name: "Keep", exact: true })).toBeEnabled();
  expect(attempts).toBe(2);
  expect(onEditionChange).toHaveBeenCalledOnce();
  expect(mocks.recover).toHaveBeenCalledWith(expect.objectContaining({ retryable: false }));
});

it.each(["changed", "recovered", "cancelled"] as const)(
  "checks the same approved patch after a failed read (%s)",
  async (outcome) => {
    vi.clearAllMocks();
    const appId = "editor-" + outcome;
    const onEditionChange = vi.fn();
    let reads = 0;
    let builds = 0;
    mocks.source.mockImplementation(async ({ action, reviewedPatch }) => {
      if (action === "editorReview") {
        if (++reads === 2) throw new Error("Temporary checkout lock");
        return {
          patch:
            reads > 2 && outcome === "changed" ? samplePatch.replace("New", "Other") : samplePatch,
        };
      }
      if (action === "editorPreview") {
        expect(reviewedPatch).toBe(samplePatch);
        builds++;
        return { previewing: true, editionId: "new" };
      }
      return { prepared: true };
    });
    mocks.recover.mockImplementationOnce(({ execute }) => {
      const controller = new AbortController();
      if (outcome === "cancelled") controller.abort();
      return execute(controller.signal);
    });
    await using screen = await render(
      <Surface appId={appId} visible onEditionChange={onEditionChange} />,
    );
    await advanced("review", appId);
    await button("Build preview").click();
    if (outcome === "recovered") {
      await expect.element(button("Keep")).toBeEnabled();
      expect(onEditionChange).toHaveBeenCalledOnce();
      expect(builds).toBe(1);
    } else {
      await expect.element(button("Build preview")).toBeEnabled();
      if (outcome === "changed")
        await expect.element(screen.getByText(/Your edits changed/)).toBeVisible();
      expect(onEditionChange).not.toHaveBeenCalled();
      expect(builds).toBe(0);
    }
    expect(mocks.recover).toHaveBeenCalledOnce();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.chat).not.toHaveBeenCalled();
  },
);

it("keeps edits made before the upgrade tool runs and refuses a stale saved build", async () => {
  const { applyEditorUpdate } = await import("./installedAction");
  const signal = new AbortController().signal;
  const current = {
    prepared: true,
    saved: true,
    updatePending: true,
    version: "2",
    activeVersion: "1",
  };
  mocks.source.mockReset().mockResolvedValueOnce(current).mockResolvedValueOnce({ dirty: true });
  expect(await applyEditorUpdate("figcraft", signal)).toMatchObject({ status: "busy" });
  expect(mocks.source).not.toHaveBeenCalledWith({ action: "editorUpgrade", id: "figcraft" });
  for (const version of ["1", "2"]) {
    mocks.source
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce({ dirty: false })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ ...current, updatePending: false, activeVersion: version });
    expect(await applyEditorUpdate("figcraft", signal)).toMatchObject(
      version === "2" ? { status: "ok", version } : { status: "failed" },
    );
  }
});

it("reports a running MailCraft when Advanced restores outside the drawer", async () => {
  vi.clearAllMocks();
  const title = "Quit MailCraft first so it can save your work.";
  mocks.source.mockImplementation(async ({ action }) => {
    if (action === "editorRollback") throw new Error(title);
    return { prepared: true, saved: true, canRollback: true };
  });
  await using view = await render(
    <Surface visible appId="mailcraft" name="MailCraft" onEditionChange={vi.fn()} />,
  );
  await vi.waitFor(() => expect(mocks.source).toHaveBeenCalled());
  await view.rerender(
    <Surface visible={false} appId="mailcraft" name="MailCraft" onEditionChange={vi.fn()} />,
  );
  await advanced("restore", "mailcraft");
  await vi.waitFor(() =>
    expect(mocks.source).toHaveBeenCalledWith({ action: "editorRollback", id: "mailcraft" }),
  );
  expect(mocks.toastAdd).toHaveBeenCalledWith(expect.objectContaining({ title }));
});

it("shows the MailCraft quit request when Update cannot start", async () => {
  vi.clearAllMocks();
  const message = "Quit MailCraft first so it can save your work.";
  mocks.source.mockImplementation(async ({ action }) => {
    if (action === "editorStatus") return { prepared: true, saved: true, updatePending: true };
    if (action === "editorCheckpoints") return { dirty: false };
    return { setupIssue: "failed", setupError: message };
  });
  await using screen = await render(
    <Surface visible appId="mailcraft" name="MailCraft" onEditionChange={vi.fn()} />,
  );
  await screen.getByRole("button", { name: "Update and replay" }).click();
  await expect.element(screen.getByText(message, { exact: false })).toBeVisible();
});

it("can discard an inactive preview after restart without offering Keep or clearing a draft", async () => {
  vi.clearAllMocks();
  const onEditionChange = vi.fn();
  mocks.source.mockImplementation(async ({ action }) =>
    action === "editorStatus"
      ? {
          prepared: false,
          saved: true,
          preview: true,
          previewing: false,
          inactivePreviewId: "old-build",
        }
      : { saved: true, preview: false, previewing: false },
  );
  await using screen = await render(
    <Surface appId="excalidraw" name="Excalidraw" visible onEditionChange={onEditionChange} />,
  );
  await expect.element(button("Discard")).toBeEnabled();
  await expect.element(screen.getByRole("button", { name: "Keep" })).not.toBeInTheDocument();
  await button("Discard").click();
  await vi.waitFor(() =>
    expect(mocks.source).toHaveBeenCalledWith({
      action: "editorDiscard",
      id: "excalidraw",
      inactivePreviewId: "old-build",
    }),
  );
  await expect.element(button("Discard")).not.toBeInTheDocument();
  expect(onEditionChange).toHaveBeenCalledOnce();
});

it("lets a person review and rebuild their own changes after a restart", async () => {
  vi.clearAllMocks();
  const status = {
    prepared: true,
    preview: true,
    previewing: false,
    inactivePreviewId: "my-build",
  };
  mocks.source.mockImplementation(async ({ action }) =>
    action === "editorReview"
      ? { patch: samplePatch }
      : action === "editorPreview"
        ? { prepared: true, preview: true, previewing: true, editionId: "rebuilt" }
        : status,
  );
  await using screen = await render(
    <Surface appId="figcraft" name="FigCraft" visible onEditionChange={vi.fn()} />,
  );
  await screen.getByRole("button", { name: "Review changes" }).click();
  await expect.element(button("Build preview")).toBeEnabled();
  expect(mocks.source).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: "editorDiscard" }),
  );
});

it("retires only the withdrawn community build in Custom mods on focus", async () => {
  vi.clearAllMocks();
  const id = "figcraft";
  const trialId = "edition-bbb333";
  const status = { prepared: true, previewing: false, preview: false, saved: true };
  mocks.source.mockImplementation(async (request) => {
    if (request.action === "editorReview") return { patch: samplePatch };
    if (request.action === "editorPreview")
      return { ...status, editionId: trialId, trialId, preview: true, previewing: true };
    if (request.action === "modTrialBlocked") return { blocked: true };
    return status;
  });
  await using screen = await render(<Surface visible onEditionChange={vi.fn()} />);
  await advanced("review");
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() =>
    expect(mocks.source).toHaveBeenCalledWith({
      action: "editorDiscard",
      id,
      trialId,
      reviewedPatch: samplePatch,
    }),
  );
  await expect
    .element(screen.getByText("This mod was blocked and can’t be installed."))
    .toBeVisible();
});

it("pauses an Excalidraw update for requests in its own chat and skips sleep on resume", async () => {
  vi.clearAllMocks();
  using _clock = fakeTimers();
  const thread = { environmentId: "local", threadId: "update-excalidraw" };
  const shell = { hasPendingApprovals: false, hasPendingUserInput: false };
  mocks.action.mockImplementation(({ modId }) =>
    modId === "source-edition" ? { activeThread: thread, running: true } : null,
  );
  mocks.shell.mockImplementation((ref) => (ref?.threadId === thread.threadId ? shell : null));
  const build = Promise.withResolvers<Record<string, unknown>>();
  mocks.source.mockImplementation(async ({ action }) => {
    if (action === "editorUpgrade") return build.promise;
    if (action === "editorCheckpoints") return { dirty: false };
    return { prepared: true, saved: true, updatePending: true, coldBuild: false };
  });
  const view = () => (
    <Surface appId="excalidraw" name="Excalidraw" visible onEditionChange={vi.fn()} />
  );
  await using screen = await render(view());
  await button("Update and replay").click();
  await act(() => vi.advanceTimersByTime(12_000));
  const status = screen.getByRole("status");
  expect(status.element().textContent).toContain("12s");
  shell.hasPendingApprovals = true;
  await screen.rerender(view());
  vi.setSystemTime(Date.now() + 58_990_000);
  await act(() => vi.advanceTimersByTime(1000));
  expect(status.element().textContent).toContain("Waiting for approval");
  expect(status.element().textContent).not.toMatch(/Rebuilding|Updating|\ds/);
  await button("Review").click();
  expect(mocks.open).toHaveBeenCalledWith(expect.anything(), thread);
  shell.hasPendingApprovals = false;
  shell.hasPendingUserInput = true;
  await screen.rerender(view());
  expect(status.element().textContent).toContain("Waiting for your answer");
  await act(() => vi.advanceTimersByTime(30_000));
  shell.hasPendingUserInput = false;
  await screen.rerender(view());
  vi.setSystemTime(Date.now() + 3_600_000);
  await act(() => vi.advanceTimersByTime(2_000));
  expect(status.element().textContent).toContain("14s");
  expect(status.element().textContent).toContain("Rebuilding from your local cache");
  await act(async () => build.resolve({ setupIssue: "cancelled" }));
  mocks.action.mockReset();
  mocks.shell.mockReset();
});
