import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";
import "~/index.css";
import { EditorSourceMod } from "./EditorSourceMod";

const mocks = vi.hoisted(() => ({
  source: vi.fn(
    async (_request: Record<string, unknown>, _onPreparing?: () => void) =>
      ({}) as Record<string, unknown>,
  ),
  chat: vi.fn(async (_path: string, _prompt: string) => {}),
  editor: vi.fn(),
  confirm: vi.fn(async (_message: string) => true),
  toastAdd: vi.fn(),
}));

vi.mock("./sourceClient", () => ({ hasSource: true, hasT3: false, source: mocks.source }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => mocks.chat }));
vi.mock("./library", async (original) => ({
  ...(await original<typeof import("./library")>()),
  setEditor: mocks.editor,
}));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: mocks.confirm }));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toastAdd } }));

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

  await button("Make your own mod").click();
  const preparing = page.getByText("Preparing FigCraft source…");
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
  await button("Review changes").click();
  expect(mocks.chat).toHaveBeenCalledTimes(1);
  expect(onEditionChange).not.toHaveBeenCalled();
  await screen.getByText("View code").click();
  await expect.element(screen.getByText(/menus\.rs/)).toBeVisible();
  await expect.element(screen.getByText(/Only build changes you trust/)).toBeVisible();
  await button("Build preview").click();
  await expect.element(button("Keep")).toBeVisible();
  expect(onEditionChange).toHaveBeenCalledTimes(1);

  await button("Keep").click();
  await expect.element(button("Roll back")).toBeVisible();
  expect(onEditionChange).toHaveBeenCalledTimes(2);

  await button("Roll back").click();
  expect(mocks.confirm).toHaveBeenCalledOnce();
  await expect.element(button("Roll back")).not.toBeInTheDocument();
  expect(onEditionChange).toHaveBeenCalledTimes(3);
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

  await button("Review changes").click();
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

  await vi.waitFor(() => expect(mocks.toastAdd).toHaveBeenCalledOnce());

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
    await expect.element(button("Roll back")).toBeEnabled();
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
        "Could not merge saved FigCraft changes with the update. Check for conflicts. Your current edition is still active; update or roll back your edits in Mods, then try again.",
      ),
    )
    .toBeVisible();
  expect(mocks.toastAdd).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "error",
      title: "FigCraft update stopped",
      description:
        "Could not merge saved FigCraft changes with the update. Check for conflicts. Your current edition is still active; update or roll back your edits in Mods, then try again.",
    }),
  );
  expect(mocks.toastAdd).not.toHaveBeenCalledWith(
    expect.objectContaining({ title: "FigCraft preview build failed" }),
  );
});

it("suppresses Roll back and shows backup guidance when the previous saved edition is missing", async () => {
  const reason =
    "The previous saved edition is missing or damaged on disk. Keep your current build or restore the missing edition from backup.";
  mocks.source.mockImplementation(async (request: Record<string, unknown>) => {
    if (request.action === "editorStatus") {
      return {
        prepared: true,
        saved: true,
        canRollback: false,
        rollbackUnavailableReason: reason,
        preview: false,
        previewing: false,
        coldBuild: false,
        activeVersion: "0.20.0",
      };
    }
    return {};
  });

  await using screen = await render(
    <Surface appId="figcraft" name="FigCraft" visible mounted onEditionChange={vi.fn()} />,
  );

  await expect.element(screen.getByText(reason)).toBeVisible();
  expect(screen.getByRole("button", { name: "Roll back" }).query()).toBeNull();
});

it.each([
  ["figcraft", "FigCraft", "Classic UI", "full-width top bar"],
  ["photocraft", "PhotoCraft", "History wipe", "drag a divider"],
  ["excalidraw", "Excalidraw", "Code window", "syntax colors"],
  ["squoosh", "Squoosh", "Batch compression", "distinct filenames"],
  ["pdfcraft", "PdfCraft", "Compare OCR", "embedded text"],
  ["hyperframes", "HyperFrames", "Linked narration", "next cue"],
])("drafts a scoped %s change without applying a patch", async (appId, name, label, content) => {
  vi.clearAllMocks();
  const workspace = "/managed/" + appId;
  mocks.source.mockImplementation(async ({ action }) =>
    action === "editorPrepare" ? { workspace } : { prepared: false, patch: "" },
  );
  await using screen = await render(
    <Surface visible appId={appId} name={name} onEditionChange={vi.fn()} />,
  );
  await expect.element(button(label)).toBeVisible();
  await button(label).click();
  await vi.waitFor(() =>
    expect(mocks.chat).toHaveBeenCalledExactlyOnceWith(workspace, expect.stringContaining(content)),
  );
  expect(mocks.chat.mock.calls[0]?.[1].split("\n", 1)[0]).toBe(`${label} · ${name}`);
  expect(mocks.editor).toHaveBeenCalledWith(appId, true, { source: workspace });
  expect(mocks.source).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: "editorPreview" }),
  );
  await expect.element(screen.getByText("Review changes")).toBeVisible();
});

it("shows any existing edits before opening another idea", async () => {
  vi.clearAllMocks();
  mocks.source.mockImplementation(async ({ action }) => {
    if (action === "editorPrepare") return { workspace: "/managed/photocraft" };
    if (action === "editorReview") return { patch: samplePatch };
    return { prepared: true };
  });
  await using screen = await render(
    <Surface appId="photocraft" visible onEditionChange={vi.fn()} />,
  );
  await button("History wipe").click();
  await expect.element(screen.getByText("1 file changed")).toBeVisible();
  await expect.element(screen.getByText(/menus\.rs/)).not.toBeVisible();
  await screen.getByText("View code").click();
  await expect.element(screen.getByText(/menus\.rs/)).toBeVisible();
  expect(mocks.chat).not.toHaveBeenCalled();
  await expect.element(button("History wipe")).not.toBeInTheDocument();
});

it("opens the managed source chat with a publish request instead of a form", async () => {
  vi.clearAllMocks();
  mocks.source.mockImplementation(async (request) =>
    request.action === "editorPrepare"
      ? { workspace: "/local/editor-source/figcraft/workspace" }
      : request.action === "editorReview"
        ? { patch: samplePatch }
        : { prepared: true, saved: true, canRollback: true, coldBuild: false },
  );
  await using screen = await render(<Surface visible onEditionChange={vi.fn()} />);

  await button("Share mod").click();
  await vi.waitFor(() =>
    expect(mocks.editor).toHaveBeenCalledWith("figcraft", true, {
      source: "/local/editor-source/figcraft/workspace",
    }),
  );
  expect(mocks.chat).toHaveBeenCalledExactlyOnceWith(
    "/local/editor-source/figcraft/workspace",
    expect.any(String),
  );
  const prompt = mocks.chat.mock.calls[0]?.[1] ?? "";
  expect(prompt.split("\n", 1)[0]).toBe("Publish my change · FigCraft");
  expect(prompt).toContain(".agent-native-mod-guide.md");
  expect(prompt).toContain(".agent-native-proposal/");
  expect(prompt).toMatch(/ask me/i);
  expect(prompt).toMatch(/not any unsaved edits/);
  expect(mocks.source).toHaveBeenCalledWith(
    { action: "editorPrepare", id: "figcraft" },
    expect.any(Function),
  );
  for (const action of ["editorShare", "editorExport", "editorReview"]) {
    expect(mocks.source).not.toHaveBeenCalledWith(expect.objectContaining({ action }));
  }
  await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
  await expect.element(button("Save mod file")).not.toBeInTheDocument();
  void screen;
});

it("imports a mod file into review and shows why a refused file failed", async () => {
  vi.clearAllMocks();
  let refuse = false;
  mocks.source.mockImplementation(async (request) => {
    if (request.action === "editorImport") {
      if (refuse) throw new Error("This mod targets another version of FigCraft.");
      return {
        item: {
          name: "Bigger menu",
          app: "figcraft",
          goal: "Make the menu easier to hit on a tablet.",
          acceptanceChecks: ["Menu rows are at least 44px tall."],
        },
        patch: samplePatch,
      };
    }
    return { prepared: false, saved: false, coldBuild: true };
  });
  await using screen = await render(<Surface visible onEditionChange={vi.fn()} />);

  refuse = true;
  await button("Import mod file").click();
  await expect
    .element(page.getByText("This mod targets another version of FigCraft."))
    .toBeVisible();

  refuse = false;
  await button("Import mod file").click();
  await expect
    .element(page.getByText("Imported from a file. The team has not reviewed it."))
    .toBeVisible();
  await expect.element(page.getByText("Bigger menu")).toBeVisible();
  await page.getByText("Notes for an agent").click();
  await expect.element(page.getByText("Make the menu easier to hit on a tablet.")).toBeVisible();
  await expect.element(page.getByText("Menu rows are at least 44px tall.")).toBeVisible();
  await expect.element(button("Build preview")).toBeVisible();
  await button("Discard").click();
  await expect.element(button("Build preview")).not.toBeInTheDocument();
  void screen;
});

it("keeps team mods lazy until opened and stages a Squoosh team mod with author, version, intent, and checks", async () => {
  vi.clearAllMocks();
  const squooshPatch = [
    "diff --git a/src/client/lazy-app/Compress/index.tsx b/src/client/lazy-app/Compress/index.tsx",
    "--- a/src/client/lazy-app/Compress/index.tsx",
    "+++ b/src/client/lazy-app/Compress/index.tsx",
    "@@ -1 +1 @@",
    '-export const LABEL = "Stock";',
    '+export const LABEL = "Compact";',
    "",
  ].join("\n");
  const entryKey = "a".repeat(64);
  const sharedEntry = {
    key: entryKey,
    id: "compact-squoosh",
    revision: 2,
    app: "squoosh",
    base: "b".repeat(40),
    author: { email: "alice@builder.io", name: "Alice" },
    isAuthor: true,
    listing: {
      title: "Compact Squoosh",
      summary: "Shorter compress label.",
      tags: ["squoosh"],
    },
    packageSummary: { name: "Compact Squoosh", intent: "Shorter compress label." },
    visibleAt: "2026-12-14T22:00:00.000Z",
  };
  let stageRefuse = false;

  mocks.source.mockImplementation(async (request) => {
    switch (request.action) {
      case "editorStatus":
        return { prepared: true, saved: false, canRollback: false, coldBuild: false };
      case "teamList":
        return {
          team: {
            available: true,
            preview: false,
            items: [sharedEntry],
          },
        };
      case "editorStageTeam":
        if (stageRefuse) {
          throw new Error(
            "Discard or keep your Squoosh draft and clear staged changes before continuing.",
          );
        }
        return {
          item: {
            name: "Compact Squoosh",
            app: "squoosh",
            intent: "Shorter compress label.",
            goal: "Fit the compress controls cleanly in narrow panes.",
            acceptanceChecks: ["Compress header shows Compact"],
          },
          patch: squooshPatch,
          source: "team",
        };
      case "editorReview":
        return { patch: squooshPatch };
      default:
        return { prepared: true, saved: false, canRollback: false, coldBuild: false };
    }
  });

  await using screen = await render(
    <Surface appId="squoosh" name="Squoosh" visible onEditionChange={vi.fn()} />,
  );

  // Opening managed-editor Mods must not contact Team until the user expands Team mods.
  await expect.element(button("Team mods")).toBeVisible();
  expect(
    mocks.source.mock.calls.filter(([req]) => String(req.action ?? "").startsWith("team")),
  ).toEqual([]);

  await button("Team mods").click();
  await expect.element(page.getByText("Alice - version 2")).toBeVisible();
  expect(mocks.source).toHaveBeenCalledWith({ action: "teamList", id: "squoosh" });

  // A dirty recipient draft fails closed with inline alert.
  stageRefuse = true;
  await page.getByRole("button", { name: "Open Compact Squoosh" }).click();
  await expect.element(page.getByText(/Discard or keep your Squoosh draft/)).toBeVisible();

  // Clean stage enters review with TeamSourceLine (unreviewed), intent, goal, and acceptance checks.
  stageRefuse = false;
  await page.getByRole("button", { name: "Open Compact Squoosh" }).click();
  await expect
    .element(page.getByText("Shared by Alice, version 2. Not reviewed for the public Mod Store."))
    .toBeVisible();
  await expect.element(page.getByText("Shorter compress label.")).toBeVisible();
  await page.getByText("Notes for an agent").click();
  await expect
    .element(page.getByText("Fit the compress controls cleanly in narrow panes."))
    .toBeVisible();
  await expect.element(page.getByText("Compress header shows Compact")).toBeVisible();
  await expect.element(button("Build preview")).toBeVisible();
  void screen;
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
  await expect.element(button("Review changes")).toBeEnabled();
});

it("can retry a failed rebuild after returning to Mods while it was running", async () => {
  vi.clearAllMocks();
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
  await button("Review changes").click();
  await button("Build preview").click();
  await vi.waitFor(() => expect(status.building).toBe(true));
  await screen.rerender(drawer(false));
  await screen.rerender(drawer(true));
  await expect.element(screen.getByText(/Building PdfCraft preview/)).toBeVisible();
  status.building = false;
  build.reject(new Error("compiler error"));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(onEditionChange).not.toHaveBeenCalled();
  await expect.element(button("Build preview")).toBeEnabled();
  await expect.element(button("Edit with agent")).toBeEnabled();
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
  await button("Review changes").click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.getByRole("alert").element().textContent).toContain(file);
  await expect.element(button("Keep")).toBeVisible();
  await button("Edit with agent").click();
  expect(mocks.chat).toHaveBeenCalledExactlyOnceWith(workspace, "");
  expect(onEditionChange).not.toHaveBeenCalled();
  for (const action of ["editorDiscard", "editorSave", "editorPreview"]) {
    expect(mocks.source).not.toHaveBeenCalledWith(expect.objectContaining({ action }));
  }
});
