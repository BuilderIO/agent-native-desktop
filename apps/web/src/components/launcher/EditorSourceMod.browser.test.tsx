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
}));

vi.mock("./sourceClient", () => ({ source: mocks.source }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => mocks.chat }));
vi.mock("./library", () => ({ setEditor: mocks.editor }));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: mocks.confirm }));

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

function Surface({ visible, onEditionChange }: { visible: boolean; onEditionChange: () => void }) {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <EditorSourceMod
        appId="figcraft"
        name="FigCraft"
        version="0.20.0"
        visible={visible}
        onEditionChange={onEditionChange}
      />
      {visible ? <aside data-style-controls="figcraft" /> : null}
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
  };
  let currentPatch = "";

  mocks.source.mockImplementation(async (request) => {
    switch (request.action) {
      case "editorStatus":
        return { ...state };
      case "editorPrepare":
        state.prepared = true;
        return { workspace: "/local/editor-source/figcraft/workspace" };
      case "editorReview":
        return { patch: currentPatch };
      case "editorPreview":
        state.preview = true;
        state.previewing = true;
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
    expect(mocks.editor).toHaveBeenCalledWith(
      "figcraft",
      true,
      "/local/editor-source/figcraft/workspace",
    ),
  );
  expect(mocks.chat).toHaveBeenCalledExactlyOnceWith("/local/editor-source/figcraft/workspace", "");

  currentPatch = samplePatch;
  await button("Review changes").click();
  await expect.element(screen.getByText(/menus\.rs/)).toBeVisible();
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
