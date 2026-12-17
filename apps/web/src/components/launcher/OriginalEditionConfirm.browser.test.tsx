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
  // Frames of each editor open in other windows, which only the main process can see.
  elsewhere: {} as Record<string, string[]>,
  // While set, editorStatus answers from the moment it was asked, but only once this settles.
  hold: undefined as Promise<void> | undefined,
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
const figcraft = vi.hoisted(() => ({
  saved: false,
  vouched: undefined as (() => void) | undefined,
}));
vi.mock("./FigcraftTabs", async (original) => ({
  ...(await original<typeof import("./FigcraftTabs")>()),
  figcraftSaved: async () => {
    figcraft.vouched?.();
    return figcraft.saved;
  },
}));

const app = (id: string) => editors.find((editor) => editor.id === id)!;
const photo = app("photocraft");
const figma = app("figcraft");
const board = app("excalidraw");
const item = (name: string) => page.getByRole("menuitem", { name });
const switches = () =>
  bridge.source.mock.calls.filter(([request]) => request.action === "editorViewOriginal");

// What launcherPackages does: editorStatus reports every frame of the editor in every window, and
// editorViewOriginal switches nothing when the frames the user agreed to reload have changed.
function scope(id: string) {
  const here = editionTabs(id).map((tab) => `${tab.app.id}:${tab.url}`);
  const there = bridge.elsewhere[id] ?? [];
  return {
    views: here.length + there.length,
    elsewhere: there.length,
    key: JSON.stringify([...here, ...there].sort()),
  };
}
bridge.source.mockImplementation(async ({ action, id, enabled, frames }) => {
  const status = () => ({ canViewOriginal: true, viewingOriginal: bridge.viewing[id] === true });
  if (action === "editorStatus") {
    const reply = { ...status(), frames: scope(id) };
    await bridge.hold;
    return reply;
  }
  // As the main process does: FigCraft and PhotoCraft switch only over the frames agreed to.
  const guarded = id === "figcraft" || id === "photocraft";
  if (
    action === "editorViewOriginal" &&
    ((frames === undefined && !guarded) || frames === scope(id).key)
  )
    bridge.viewing[id] = enabled === true;
  return status();
});

function fresh(): Disposable {
  return {
    [Symbol.dispose]() {
      const open = editionTabs("photocraft").map((tab) => tab.app.id);
      for (const id of [...open, "figcraft", "excalidraw"]) closeEditor(id);
      setEditor(null);
      bridge.viewing = {};
      bridge.elsewhere = {};
      bridge.hold = undefined;
      bridge.source.mockClear();
      figcraft.saved = false;
      figcraft.vouched = undefined;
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
async function asked(warning = "Unsaved changes may be lost") {
  await vi.waitFor(() => expect(readConfirmDialogState().status).toBe("confirming"));
  expect(readConfirmDialogState()).toMatchObject({ message: expect.stringContaining(warning) });
  expect(readConfirmDialogState()).toMatchObject({
    message: expect.stringContaining("Unsaved changes may be lost"),
  });
}
// Holds the next editorStatus reads until the returned release is called.
function holdStatus() {
  let release!: () => void;
  bridge.hold = new Promise((resolve) => (release = resolve));
  const asked = bridge.source.mock.calls.length;
  const pending = () =>
    expect
      .poll(() => bridge.source.mock.calls.slice(asked).some(([r]) => r.action === "editorStatus"))
      .toBe(true);
  return { pending, release: () => release() };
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

it.each([
  ["no view in this window", false],
  ["only a saved view in this window", true],
])("asks for FigCraft open dirty in another window with %s", async (_label, local) => {
  using _state = fresh();
  if (local) await acquire({ ...figma, url: "about:blank" }, "open");
  figcraft.saved = true;
  bridge.elsewhere.figcraft = ["window-2:figcraft"];
  await using _ = await render(<Menu current={figma} />);
  await choose("View original");
  await asked(
    local ? "All 2 open views will reload" : "Its open view in another window will reload",
  );
  await userEvent.keyboard("{Escape}");
  await settled();
  expect(switches()).toHaveLength(0);
  expect(bridge.viewing.figcraft).toBeUndefined();
});

it("asks for PhotoCraft open only in another window, and switches the frames agreed to", async () => {
  using _state = fresh();
  bridge.elsewhere.photocraft = ["window-2:photocraft"];
  await using _ = await render(<Menu current={photo} />);
  await choose("View original");
  await asked("Its open view in another window will reload");
  await page.getByRole("button", { name: "Cancel" }).click();
  await settled();
  expect(switches()).toHaveLength(0);
  await choose("View original");
  await asked();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect.poll(() => bridge.viewing.photocraft).toBe(true);
  expect(switches()[0]![0]).toMatchObject({ frames: scope("photocraft").key });
});

it("counts every PhotoCraft view it will reload, copies and other windows included", async () => {
  using _state = fresh();
  await acquire({ ...photo, url: "about:blank" }, "open");
  bridge.elsewhere.photocraft = ["window-2:photocraft", "window-2:photocraft?photoCopy"];
  await using _ = await render(<Menu current={photo} />);
  await choose("View original");
  await asked("All 3 open views will reload, including copies and views in other windows");
  await userEvent.keyboard("{Escape}");
  await settled();
  bridge.elsewhere.photocraft = [];
  setEditor("figcraft");
  await openPhotoCopy(new File(["selection"], "Selection.png", { type: "image/png" }));
  setEditor(null);
  await choose("View original");
  await asked("All 2 open views in this window will reload, including copies");
  await userEvent.keyboard("{Escape}");
  await settled();
  expect(switches()).toHaveLength(0);
});

it.each([
  ["opens", ["window-2:photocraft", "window-2:photocraft?photoCopy"]],
  ["closes", []],
])(
  "drops a confirmed switch when a view in another window %s while asking",
  async (_label, next) => {
    using _state = fresh();
    bridge.elsewhere.photocraft = ["window-2:photocraft"];
    await using _ = await render(<Menu current={photo} />);
    await choose("View original");
    await asked();
    bridge.elsewhere.photocraft = next;
    await page.getByRole("button", { name: "Confirm" }).click();
    await settled();
    expect(switches()).toHaveLength(0);
  },
);

it("drops a confirmed switch when PhotoCraft closes during the last status read", async () => {
  using _state = fresh();
  await acquire({ ...photo, url: "about:blank" }, "open");
  await using _ = await render(<Menu current={photo} />);
  await choose("View original");
  await asked();
  const read = holdStatus();
  await page.getByRole("button", { name: "Confirm" }).click();
  await read.pending();
  closeEditor("photocraft");
  read.release();
  await settled();
  expect(switches()).toHaveLength(0);
});

it("leaves the edition when a view in another window closes during the last status read", async () => {
  using _state = fresh();
  await acquire({ ...photo, url: "about:blank" }, "open");
  bridge.elsewhere.photocraft = ["window-2:photocraft"];
  await using _ = await render(<Menu current={photo} />);
  const agreed = scope("photocraft").key;
  await choose("View original");
  await asked();
  const read = holdStatus();
  await page.getByRole("button", { name: "Confirm" }).click();
  await read.pending();
  // Only the main process sees this, after the read it answered: it refuses the agreed frames.
  bridge.elsewhere.photocraft = [];
  read.release();
  await expect.poll(() => switches().length).toBe(1);
  expect(switches()[0]![0]).toMatchObject({ frames: agreed });
  expect(bridge.viewing.photocraft).toBeUndefined();
  await page.getByRole("button", { name: "More" }).click();
  await expect.element(item("View original")).toBeVisible();
  await userEvent.keyboard("{Escape}");
});

it.each([
  ["View original", false],
  ["Back to my version", true],
])(
  "asks for FigCraft when an edit lands during the last status read: %s",
  async (from, viewing) => {
    using _state = fresh();
    await acquire({ ...figma, url: "about:blank" }, "open");
    bridge.viewing.figcraft = viewing;
    figcraft.saved = true;
    await using _ = await render(<Menu current={figma} />);
    let read: ReturnType<typeof holdStatus> | undefined;
    figcraft.vouched = () => {
      figcraft.vouched = undefined;
      read = holdStatus();
    };
    await choose(from);
    await expect.poll(() => read).toBeDefined();
    await read!.pending();
    // The drawing changes after FigCraft vouched for it, while the last read is in flight.
    figcraft.saved = false;
    read!.release();
    await asked();
    await userEvent.keyboard("{Escape}");
    await settled();
    expect(switches()).toHaveLength(0);
    expect(bridge.viewing.figcraft).toBe(viewing);
  },
);
