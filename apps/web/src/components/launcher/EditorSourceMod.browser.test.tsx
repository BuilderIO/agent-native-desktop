import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import "~/index.css";
import { EditorSourceMod } from "./EditorSourceMod";

const mocks = vi.hoisted(() => ({
  source: vi.fn(async (_request: Record<string, unknown>) => ({}) as Record<string, unknown>),
  chat: vi.fn(async (_path: string, _prompt: string) => {}),
  editor: vi.fn(),
  confirm: vi.fn(async (_message: string) => true),
  toastAdd: vi.fn(),
}));

vi.mock("./sourceClient", () => ({ hasSource: true, source: mocks.source }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => mocks.chat }));
vi.mock("./library", () => ({ setEditor: mocks.editor }));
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

  mocks.source.mockImplementation(async (request) => {
    switch (request.action) {
      case "editorStatus":
        return { ...state };
      case "editorStageReviewed":
        currentPatch = samplePatch;
        return { patch: currentPatch };
      case "editorPrepare":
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
  await vi.waitFor(() =>
    expect(mocks.editor).toHaveBeenCalledWith("figcraft", true, {
      source: "/local/editor-source/figcraft/workspace",
    }),
  );
  expect(mocks.chat).toHaveBeenCalledExactlyOnceWith("/local/editor-source/figcraft/workspace", "");

  await button("Load patch for review").click();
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
  ["figcraft", "FigCraft", "Classic tools", "labeled toolbar"],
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

it("shares only the saved edition after consent and stages an imported file for review", async () => {
  vi.clearAllMocks();
  const shared = { patch: samplePatch, base: "rev-0.20.0" };
  mocks.source.mockImplementation(async (request) => {
    switch (request.action) {
      case "editorShare":
        return { share: shared };
      case "editorExport":
        return { saved: true };
      case "editorImport":
        return {
          item: {
            name: "Bigger menu",
            app: "figcraft",
            intent: "Bigger touch targets in the menu.",
            goal: "Make the menu easier to hit on a tablet.",
            acceptanceChecks: ["Menu rows are at least 44px tall."],
          },
          patch: samplePatch,
        };
      default:
        return { prepared: true, saved: true, canRollback: true, coldBuild: false };
    }
  });

  await using screen = await render(<Surface visible onEditionChange={vi.fn()} />);

  await button("Share mod").click();
  await expect.element(page.getByText("Share your FigCraft mod")).toBeVisible();
  const save = button("Save mod file");
  await expect.element(save).toBeDisabled();

  await page.getByPlaceholder("Bigger toolbar").fill("Bigger menu");
  await page.getByLabelText("What does this mod do?").fill("Make the menu label clearer.");
  await expect.element(save).toBeDisabled();
  await page.getByRole("checkbox").click();
  await expect.element(save).toBeEnabled();

  await save.click();
  await vi.waitFor(() =>
    expect(mocks.source).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "editorExport",
        id: "figcraft",
        mod: expect.objectContaining({
          app: "figcraft",
          base: "rev-0.20.0",
          patch: samplePatch,
          name: "Bigger menu",
        }),
      }),
    ),
  );
  await expect
    .element(page.getByText("Mod file saved. Send it to someone you trust."))
    .toBeVisible();
  void screen;
});

it("refuses to share a patch with a secret in it", async () => {
  vi.clearAllMocks();
  const leaky = samplePatch.replace(
    '+const LABEL: &str = "New";',
    '+const KEY: &str = "-----BEGIN PRIVATE KEY-----";',
  );
  mocks.source.mockImplementation(async (request) =>
    request.action === "editorShare"
      ? { share: { patch: leaky, base: "rev" } }
      : { prepared: true, saved: true, canRollback: true, coldBuild: false },
  );
  await using screen = await render(<Surface visible onEditionChange={vi.fn()} />);
  await button("Share mod").click();
  await page.getByPlaceholder("Bigger toolbar").fill("Menu");
  await page.getByLabelText("What does this mod do?").fill("Clearer label.");
  await expect.element(page.getByRole("checkbox")).toHaveAttribute("data-disabled");
  await expect.element(button("Save mod file")).toBeDisabled();
  void screen;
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

  await button("Publish").click();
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
  expect(mocks.source).toHaveBeenCalledWith({ action: "editorPrepare", id: "figcraft" });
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

it("preserves written share details and does not claim saved when the Save dialog is cancelled", async () => {
  vi.clearAllMocks();
  const shared = { patch: samplePatch, base: "rev-0.20.0" };
  mocks.source.mockImplementation(async (request) => {
    if (request.action === "editorShare") return { share: shared };
    if (request.action === "editorExport") return { saved: false };
    return { prepared: true, saved: true, canRollback: true, coldBuild: false };
  });

  await using screen = await render(<Surface visible onEditionChange={vi.fn()} />);

  await button("Share mod").click();
  await page.getByPlaceholder("Bigger toolbar").fill("Bigger menu");
  await page.getByLabelText("What does this mod do?").fill("Make the menu label clearer.");
  await page.getByRole("checkbox").click();
  await button("Save mod file").click();

  await expect
    .element(page.getByText("Mod file saved. Send it to someone you trust."))
    .not.toBeInTheDocument();
  await expect.element(page.getByPlaceholder("Bigger toolbar")).toHaveValue("Bigger menu");
  await expect
    .element(page.getByLabelText("What does this mod do?"))
    .toHaveValue("Make the menu label clearer.");
  void screen;
});

it("shares a saved Squoosh edition with the team and stages a team mod with author, version, intent, and checks", async () => {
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
  let sharedEntry: Record<string, unknown> | null = null;
  let stageRefuse = false;

  mocks.source.mockImplementation(async (request) => {
    switch (request.action) {
      case "editorStatus":
        return { prepared: true, saved: true, canRollback: true, coldBuild: false };
      case "editorShare":
        return { share: { patch: squooshPatch, base: "b".repeat(40) } };
      case "teamSubmit":
        sharedEntry = {
          key: entryKey,
          id: "compact-squoosh",
          revision: 2,
          app: "squoosh",
          base: "b".repeat(40),
          author: { email: "alice@builder.io", name: "Alice" },
          isAuthor: true,
          listing: request.listing,
          packageSummary: { name: "Compact Squoosh", intent: "Shorter compress label." },
          visibleAt: "2026-12-14T22:00:00.000Z",
        };
        return {
          team: {
            available: true,
            preview: false,
            submitted: {
              key: entryKey,
              id: "compact-squoosh",
              revision: 2,
              visibleAt: "now",
              warnings: [],
            },
          },
        };
      case "teamList":
        return {
          team: {
            available: true,
            preview: false,
            items: sharedEntry ? [sharedEntry] : [],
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
        return { prepared: true, saved: true, canRollback: true, coldBuild: false };
    }
  });

  await using screen = await render(
    <Surface appId="squoosh" name="Squoosh" visible onEditionChange={vi.fn()} />,
  );

  // Author shares saved Squoosh mod with the team.
  await button("Share mod").click();
  await page.getByPlaceholder("Bigger toolbar").fill("Compact Squoosh");
  await page.getByLabelText("What does this mod do?").fill("Shorter compress label.");
  await button("Share with team").click();
  await page.getByRole("checkbox").click();
  await button("Share with team").click();

  await vi.waitFor(() =>
    expect(mocks.source).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "teamSubmit",
        id: "squoosh",
        mod: expect.objectContaining({
          app: "squoosh",
          base: "b".repeat(40),
          patch: squooshPatch,
          name: "Compact Squoosh",
        }),
      }),
    ),
  );
  await expect.element(page.getByText("Shared version 2 with the team")).toBeVisible();

  // Team list shows the shared Squoosh card; a dirty recipient draft fails closed with inline alert.
  await expect.element(page.getByText("Alice - version 2")).toBeVisible();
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
