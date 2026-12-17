import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { readConfirmDialogState } from "~/confirmDialog";
import { render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { TooltipProvider } from "../ui/tooltip";
import { AppHistory, AppMoreMenu } from "./CheckpointPopover";
import {
  acquire,
  activeEditor,
  closeEditor,
  editionTabs,
  editors,
  liveTab,
  openPhotoCopy,
  setEditor,
} from "./library";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";

const bridge = vi.hoisted(() => ({
  viewing: {} as Record<string, boolean>,
  source: vi.fn(),
}));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasSource: true,
  source: bridge.source,
}));
vi.hoisted(() => {
  vi.stubGlobal("launcherPackages", {
    ensure: async (id: string) => ({
      url: location.protocol + "//" + id + ".artcraft.invalid/",
      version: "0.24.6",
      checkedAt: 1,
    }),
  });
});
const figcraft = vi.hoisted(() => ({ saved: false }));
vi.mock("./FigcraftTabs", async (original) => ({
  ...(await original<typeof import("./FigcraftTabs")>()),
  figcraftSaved: async () => figcraft.saved,
}));

const app = (id: string) => editors.find((editor) => editor.id === id)!;
const photo = app("photocraft");
const figma = app("figcraft");
const board = app("excalidraw");
const item = (name: string) => page.getByRole("menuitem", { name });
const switches = () =>
  bridge.source.mock.calls.filter(([request]) => request.action === "editorViewOriginal");

bridge.source.mockImplementation(async ({ action, id, enabled }) => {
  if (action === "editorViewOriginal") bridge.viewing[id] = enabled === true;
  return { canViewOriginal: true, viewingOriginal: bridge.viewing[id] === true };
});

function fresh(): Disposable {
  return {
    [Symbol.dispose]() {
      const open = editionTabs("photocraft").map((tab) => tab.app.id);
      for (const id of [...open, "figcraft", "excalidraw"]) closeEditor(id);
      setEditor(null);
      bridge.viewing = {};
      bridge.source.mockClear();
      figcraft.saved = false;
    },
  };
}

function Menu({ current }: { readonly current: ArtcraftApp }) {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <AppHistory current={current} selected={null} enabled>
          {(slot) => slot && <AppMoreMenu slot={slot} />}
        </AppHistory>
        <ConfirmDialogHost />
      </TooltipProvider>
    </GTProvider>
  );
}

async function choose(name: string) {
  await page.getByRole("button", { name: "More" }).click();
  await item(name).click();
}
async function asked() {
  await vi.waitFor(() => expect(readConfirmDialogState().status).toBe("confirming"));
  expect(readConfirmDialogState()).toMatchObject({
    message: expect.stringContaining("Unsaved changes may be lost"),
  });
}
async function settled() {
  await vi.waitFor(() => expect(readConfirmDialogState().status).toBe("idle"));
  await expect.poll(() => bridge.source.mock.calls.at(-1)?.[0].action).toBe("editorStatus");
}

it("asks before either PhotoCraft switch, and Cancel or Escape keeps the frames and edition", async () => {
  using _state = fresh();
  await acquire({ ...photo, url: "about:blank" }, "open");
  const live = liveTab("photocraft");
  await using _ = await render(<Menu current={photo} />);
  for (const [from, to] of [
    ["View original", "Back to my version"],
    ["Back to my version", "View original"],
  ]) {
    await choose(from!);
    await asked();
    await page.getByRole("button", { name: "Cancel" }).click();
    await settled();
    await choose(from!);
    await asked();
    await userEvent.keyboard("{Escape}");
    await settled();
    expect(switches()).toHaveLength(0);
    expect(liveTab("photocraft")).toBe(live);
    await choose(from!);
    await asked();
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect.poll(() => switches().length).toBe(1);
    await expect.element(page.getByRole("button", { name: "More" })).toBeVisible();
    await page.getByRole("button", { name: "More" }).click();
    await expect.element(item(to!)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    bridge.source.mockClear();
  }
});

it("asks for a photo copy left open behind FigCraft, the only PhotoCraft frame", async () => {
  using _state = fresh();
  setEditor("figcraft");
  await openPhotoCopy(new File(["selection"], "Selection.png", { type: "image/png" }));
  expect(activeEditor()).toMatch(/^photo-copy-/);
  setEditor(null);
  expect(liveTab("photocraft")).toBeUndefined();
  await using _ = await render(<Menu current={photo} />);
  await choose("View original");
  await asked();
  await userEvent.keyboard("{Escape}");
  await settled();
  expect(switches()).toHaveLength(0);
});

it("switches PhotoCraft without asking when only other editors are open", async () => {
  using _state = fresh();
  await acquire({ ...board, url: "about:blank" }, "open");
  await using _ = await render(<Menu current={photo} />);
  await choose("View original");
  await expect.poll(() => switches().length).toBe(1);
  expect(readConfirmDialogState().status).toBe("idle");
  expect(liveTab("excalidraw")).toBeDefined();
});

it("asks for FigCraft unless it vouches for every document saved", async () => {
  using _state = fresh();
  await acquire({ ...figma, url: "about:blank" }, "open");
  await using _ = await render(<Menu current={figma} />);
  // Dirty, hidden or slow to answer: FigCraft cannot vouch, so the user decides.
  await choose("View original");
  await asked();
  await page.getByRole("button", { name: "Cancel" }).click();
  await settled();
  expect(switches()).toHaveLength(0);
  figcraft.saved = true;
  await choose("View original");
  await expect.poll(() => switches().length).toBe(1);
  expect(readConfirmDialogState().status).toBe("idle");
});

it.each([
  ["a tab closes", () => closeEditor("photocraft")],
  ["the edition already switched", () => (bridge.viewing.photocraft = true)],
])("drops a confirmed switch when %s while asking", async (_label, change) => {
  using _state = fresh();
  await acquire({ ...photo, url: "about:blank" }, "open");
  await using _ = await render(<Menu current={photo} />);
  await choose("View original");
  await asked();
  change();
  await page.getByRole("button", { name: "Confirm" }).click();
  await settled();
  expect(switches()).toHaveLength(0);
});

it("drops a confirmed switch when a photo copy opens while asking", async () => {
  using _state = fresh();
  await acquire({ ...photo, url: "about:blank" }, "open");
  await using _ = await render(<Menu current={photo} />);
  await choose("View original");
  await asked();
  setEditor("figcraft");
  await openPhotoCopy(new File(["selection"], "Selection.png", { type: "image/png" }));
  await page.getByRole("button", { name: "Confirm" }).click();
  await settled();
  expect(switches()).toHaveLength(0);
});

it("drops a confirmed switch once its menu is gone", async () => {
  using _state = fresh();
  await acquire({ ...photo, url: "about:blank" }, "open");
  await using screen = await render(<Menu current={photo} />);
  await choose("View original");
  await asked();
  await screen.rerender(<Menu current={board} />);
  await page.getByRole("button", { name: "Confirm" }).click();
  await vi.waitFor(() => expect(readConfirmDialogState().status).toBe("idle"));
  expect(switches()).toHaveLength(0);
});
