import { AppOptionsMenu } from "./AppOptionsMenu";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { confirmDialogsFor } from "~/confirmDialog";

const readConfirmDialogState = () => confirmDialogsFor(window).read();
const respondToConfirmDialog = (confirmed: boolean) => {
  const queue = confirmDialogsFor(window);
  queue.respond(queue.read(), confirmed);
};
import { fakeTimers, render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { TooltipProvider } from "../ui/tooltip";
import { AppHistory } from "./CheckpointPopover";
import { SWITCH_LIMIT_MS } from "./editionFreeze";
import { FREEZE_LIMIT_MS, switchEdition } from "./editionSwitch";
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
  // While set, editorViewOriginal waits in the queue, then checks and switches once this settles.
  queued: undefined as Promise<void> | undefined,
  fail: false,
  // Switches the renderer told the main process to drop, and whether its views were inert then.
  cancelled: [] as { switchId: string; inert: boolean[] }[],
  // Switches whose views the other windows hold still, and how those windows answer a hold.
  held: new Set<string>(),
  answer: "held" as "held" | "refused" | "silent",
  // While set, the other windows answer a hold only once this settles.
  holding: undefined as Promise<void> | undefined,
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
  bridge.source.mock.calls.filter(
    ([request]) =>
      request.action === "editorViewOriginal" && request.cancel !== true && request.hold !== true,
  );
const holds = () =>
  bridge.source.mock.calls.filter(
    ([request]) => request.action === "editorViewOriginal" && request.hold === true,
  );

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
const frozen = (id: string) => [
  ...document.querySelectorAll<HTMLIFrameElement>(
    id === "photocraft"
      ? `iframe[data-editor-id="photocraft"], iframe[data-editor-id^="photo-copy-"]`
      : `iframe[data-editor-id="${id}"]`,
  ),
];
bridge.source.mockImplementation(async (request) => {
  const { action, id, enabled, frames, consented, switchId, expiresAt } = request;
  const status = () => ({ canViewOriginal: true, viewingOriginal: bridge.viewing[id] === true });
  if (action === "editorStatus") {
    const reply = { ...status(), frames: scope(id) };
    await bridge.hold;
    return reply;
  }
  if (action !== "editorViewOriginal") return status();
  // As the main process does: every other window must answer that it holds the views still.
  if (request.hold === true) {
    await bridge.holding;
    if ((bridge.elsewhere[id] ?? []).length > 0 && bridge.answer !== "held")
      return bridge.answer === "refused" ? { held: false } : {};
    bridge.held.add(switchId);
    return { held: true };
  }
  if (request.cancel === true) {
    bridge.cancelled.push({ switchId, inert: frozen(id).map((frame) => frame.inert) });
    bridge.held.delete(switchId);
    return { cancelled: true };
  }
  await bridge.queued;
  if (bridge.fail) throw new Error("Could not switch versions.");
  // As the main process does, at the head of the queue: FigCraft switches unconfirmed only while
  // it still answers saved, and FigCraft and PhotoCraft only over the frames agreed to.
  if (id === "figcraft" && consented !== true && scope(id).views > 0 && !figcraft.saved)
    return { ...status(), unsaved: true };
  // Fail closed, as the main process does: a dropped or late switch flips and reloads nothing.
  const late = expiresAt !== undefined && !(new Date().getTime() < expiresAt);
  if (bridge.cancelled.some((drop) => drop.switchId === switchId) || late)
    return { ...status(), expired: true };
  const guarded = id === "figcraft" || id === "photocraft";
  // A switch whose views some window never held expires, as in the main process.
  if (guarded && !bridge.held.has(switchId)) return { ...status(), expired: true };
  bridge.held.delete(switchId);
  if ((frames === undefined && !guarded) || frames === scope(id).key) {
    bridge.viewing[id] = enabled === true;
    for (const frame of frozen(id)) frame.dispatchEvent(new Event("load"));
  }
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
      bridge.queued = undefined;
      bridge.fail = false;
      bridge.cancelled = [];
      bridge.held = new Set();
      bridge.answer = "held";
      bridge.holding = undefined;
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
          {(slot) =>
            slot && (
              <AppOptionsMenu label="More" history={slot}>
                {slot.compare}
                {slot.item}
              </AppOptionsMenu>
            )
          }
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
// Holds the next editorViewOriginal in the queue until the returned release is called.
function queueSwitch() {
  let release!: () => void;
  bridge.queued = new Promise((resolve) => (release = resolve));
  return release;
}
// A view in this window, FigCraft by default; React keeps a hidden candidate inert itself.
function view(inert = false, editorId = "figcraft") {
  const frame = document.createElement("iframe");
  frame.setAttribute("data-launcher-app-frame", "");
  frame.setAttribute("data-editor-id", editorId);
  frame.inert = inert;
  let loads = 0;
  frame.addEventListener("load", () => loads++);
  document.body.append(frame);
  return Object.assign(frame, { loads: () => loads, [Symbol.dispose]: () => frame.remove() });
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

it("asks the launcher to reopen an app tab, which the main process cannot reload", async () => {
  using _state = fresh();
  const reopened: string[] = [];
  const listen = (event: Event) => reopened.push((event as CustomEvent<string>).detail);
  window.addEventListener("launcher-edition-switched", listen);
  try {
    await using _ = await render(<Menu current={app("actual-budget")} />);
    await choose("View original");
    await expect.poll(() => reopened).toEqual(["actual-budget"]);
  } finally {
    window.removeEventListener("launcher-edition-switched", listen);
  }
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

it.each([
  ["View original", false],
  ["Back to my version", true],
])(
  "asks for FigCraft when an edit lands while its switch waits in the queue: %s",
  async (from, viewing) => {
    using _state = fresh();
    await acquire({ ...figma, url: "about:blank" }, "open");
    using frame = view();
    bridge.viewing.figcraft = viewing;
    figcraft.saved = true;
    await using _ = await render(<Menu current={figma} />);
    const release = queueSwitch();
    await choose(from);
    await expect.poll(() => switches().length).toBe(1);
    expect(frame.inert).toBe(true);
    // The main process finds the edit at the head of the queue: nothing switches, so ask.
    figcraft.saved = false;
    release();
    await asked();
    // The first switch let go of its views; asking again holds them still before the question.
    expect(bridge.cancelled).toEqual([{ switchId: switches()[0]![0].switchId, inert: [true] }]);
    expect(frame.inert).toBe(true);
    expect(bridge.viewing.figcraft).toBe(viewing);
    await page.getByRole("button", { name: "Confirm" }).click();
    await expect.poll(() => bridge.viewing.figcraft).toBe(!viewing);
    expect(switches()).toHaveLength(2);
    expect(switches()[1]![0]).toMatchObject({ consented: true });
    await expect.poll(() => frame.inert).toBe(false);
  },
);

it.each([
  ["Escape", () => userEvent.keyboard("{Escape}")],
  ["Cancel", () => page.getByRole("button", { name: "Cancel" }).click()],
])("lets FigCraft take input again when its second ask ends in %s", async (_label, decline) => {
  using _state = fresh();
  await acquire({ ...figma, url: "about:blank" }, "open");
  using frame = view();
  figcraft.saved = true;
  await using _ = await render(<Menu current={figma} />);
  const release = queueSwitch();
  await choose("View original");
  await expect.poll(() => frame.inert).toBe(true);
  figcraft.saved = false;
  release();
  await asked();
  await decline();
  await settled();
  expect(frame.inert).toBe(false);
  expect(switches()).toHaveLength(1);
  expect(bridge.viewing.figcraft).toBeUndefined();
});

it("lets FigCraft take input again when the switch fails", async () => {
  using _state = fresh();
  await acquire({ ...figma, url: "about:blank" }, "open");
  using frame = view();
  figcraft.saved = true;
  bridge.fail = true;
  await using _ = await render(<Menu current={figma} />);
  const release = queueSwitch();
  await choose("View original");
  await expect.poll(() => frame.inert).toBe(true);
  release();
  await expect.poll(() => frame.inert).toBe(false);
  expect(bridge.viewing.figcraft).toBeUndefined();
});

it("lets FigCraft take input again when the switch never answers", async () => {
  using _state = fresh();
  await acquire({ ...figma, url: "about:blank" }, "open");
  using frame = view();
  figcraft.saved = true;
  const release = queueSwitch();
  using _timers = fakeTimers();
  const start = vi.getMockedSystemTime()!.valueOf();
  void switchEdition("figcraft", "FigCraft", true, () => true);
  // vi.waitFor advances the fake clock while it polls: the freeze began within that time.
  await vi.waitFor(() => expect(switches()).toHaveLength(1));
  const polled = vi.getMockedSystemTime()!.valueOf() - start;
  expect(frame.inert).toBe(true);
  await vi.advanceTimersByTimeAsync(FREEZE_LIMIT_MS - 1 - polled);
  expect(frame.inert).toBe(true);
  expect(bridge.cancelled).toEqual([]);
  await vi.advanceTimersByTimeAsync(polled + 1);
  await vi.waitFor(() => expect(frame.inert).toBe(false));
  expect(bridge.cancelled).toEqual([{ switchId: expect.any(String), inert: [true] }]);
  release();
});

it.each([
  ["View original", false],
  ["Back to my version", true],
])(
  "drops a confirmed FigCraft switch still queued when its views take input again: %s",
  async (_label, viewing) => {
    using _state = fresh();
    await acquire({ ...figma, url: "about:blank" }, "open");
    using frame = view();
    bridge.viewing.figcraft = viewing;
    await using _ = await render(<Menu current={figma} />);
    const release = queueSwitch();
    using _timers = fakeTimers();
    const switched = switchEdition("figcraft", "FigCraft", !viewing, () => true);
    // The drawing is dirty, so the user is asked and agrees to lose it.
    await vi.waitFor(() => expect(readConfirmDialogState().status).toBe("confirming"));
    respondToConfirmDialog(true);
    await vi.waitFor(() => expect(switches()).toHaveLength(1));
    expect(switches()[0]![0]).toMatchObject({ consented: true });
    expect(frame.inert).toBe(true);
    const loads = frame.loads();
    await vi.advanceTimersByTimeAsync(FREEZE_LIMIT_MS);
    await vi.waitFor(() => expect(frame.inert).toBe(false));
    // The renderer withdrew the consent while the view still took no input.
    expect(bridge.cancelled).toEqual([{ switchId: switches()[0]![0].switchId, inert: [true] }]);
    // The user draws again, then the queue reaches the switch: it flips and reloads nothing.
    release();
    expect(await switched).toMatchObject({ viewingOriginal: viewing, expired: true });
    expect(bridge.viewing.figcraft).toBe(viewing);
    expect(frame.loads()).toBe(loads);
    expect(frame.inert).toBe(false);
  },
);

it("sends no confirmed switch once the last status read outlasts its deadline", async () => {
  using _state = fresh();
  await acquire({ ...figma, url: "about:blank" }, "open");
  using frame = view();
  await using _ = await render(<Menu current={figma} />);
  using _timers = fakeTimers();
  const switched = switchEdition("figcraft", "FigCraft", true, () => true);
  await vi.waitFor(() => expect(readConfirmDialogState().status).toBe("confirming"));
  const read = holdStatus();
  respondToConfirmDialog(true);
  await read.pending();
  expect(frame.inert).toBe(true);
  await vi.advanceTimersByTimeAsync(SWITCH_LIMIT_MS);
  read.release();
  expect(await switched).toBeNull();
  expect(switches()).toHaveLength(0);
  expect(frame.inert).toBe(false);
  expect(bridge.viewing.figcraft).toBeUndefined();
});

it("keeps photo copies from taking input while PhotoCraft switches", async () => {
  using _state = fresh();
  using copy = view(false, "photo-copy-1");
  await using _ = await render(<Menu current={photo} />);
  const release = queueSwitch();
  await choose("View original");
  await expect.poll(() => switches().length).toBe(1);
  expect(copy.inert).toBe(true);
  release();
  await expect.poll(() => bridge.viewing.photocraft).toBe(true);
  await expect.poll(() => copy.inert).toBe(false);
});

it("keeps FigCraft from taking input while another window switches it", async () => {
  using _state = fresh();
  using frame = view();
  const tell = (event: string, detail: object) =>
    window.dispatchEvent(new CustomEvent(`agent-native:edition-${event}`, { detail }));
  const freeze: { id: string; switchId: string; held?: boolean } = {
    id: "figcraft",
    switchId: "remote-1",
  };
  tell("freeze", freeze);
  // The answer the main process waits for before the other window may ask.
  expect(freeze.held).toBe(true);
  expect(frame.inert).toBe(true);
  tell("thaw", { id: "figcraft", switchId: "remote-1", switched: false });
  await expect.poll(() => frame.inert).toBe(false);
});

const other = (id: string) => (id === "figcraft" ? figma : photo);

it.each(["figcraft", "photocraft"])(
  "holds %s still in another window before asking, so a slow last read lets no input in",
  async (id) => {
    using _state = fresh();
    bridge.elsewhere[id] = [`window-2:${id}`];
    await using _ = await render(<Menu current={other(id)} />);
    await choose("View original");
    await asked("Its open view in another window will reload");
    // Window B answered that it holds its view before the question appeared.
    const switchId = holds()[0]![0].switchId;
    expect(bridge.held).toEqual(new Set([switchId]));
    const read = holdStatus();
    await page.getByRole("button", { name: "Confirm" }).click();
    await read.pending();
    // The final status read is slow: window B still takes no input.
    expect(bridge.held).toEqual(new Set([switchId]));
    read.release();
    await expect.poll(() => bridge.viewing[id]).toBe(true);
    expect(switches()).toHaveLength(1);
    expect(switches()[0]![0]).toMatchObject({ switchId, consented: true });
    expect(bridge.held.size).toBe(0);
  },
);

it.each(["figcraft", "photocraft"])(
  "asks nothing until another window holds %s still",
  async (id) => {
    using _state = fresh();
    using frame = view(false, id);
    bridge.elsewhere[id] = [`window-2:${id}`];
    let answer!: () => void;
    bridge.holding = new Promise((resolve) => (answer = resolve));
    await using _ = await render(<Menu current={other(id)} />);
    await choose("View original");
    await expect.poll(() => holds().length).toBe(1);
    expect(frame.inert).toBe(true);
    expect(readConfirmDialogState().status).toBe("idle");
    answer();
    await asked();
    await userEvent.keyboard("{Escape}");
    await settled();
    // Escape lets every window's views go.
    expect(bridge.held.size).toBe(0);
    expect(bridge.cancelled).toEqual([{ switchId: holds()[0]![0].switchId, inert: [true] }]);
    expect(frame.inert).toBe(false);
    expect(switches()).toHaveLength(0);
  },
);

it.each([
  ["figcraft", "refused"],
  ["figcraft", "silent"],
  ["photocraft", "refused"],
  ["photocraft", "silent"],
] as const)(
  "asks and switches nothing when another window has not held %s still: %s",
  async (id, answer) => {
    using _state = fresh();
    using frame = view(false, id);
    bridge.elsewhere[id] = [`window-2:${id}`];
    bridge.answer = answer;
    await using _ = await render(<Menu current={other(id)} />);
    await choose("View original");
    await settled();
    expect(holds()).toHaveLength(1);
    expect(readConfirmDialogState().status).toBe("idle");
    expect(switches()).toHaveLength(0);
    expect(bridge.viewing[id]).toBeUndefined();
    expect(bridge.cancelled).toEqual([{ switchId: holds()[0]![0].switchId, inert: [true] }]);
    expect(frame.inert).toBe(false);
  },
);

it("keeps FigCraft from taking input until the other version loads", async () => {
  using _state = fresh();
  await acquire({ ...figma, url: "about:blank" }, "open");
  using frame = view();
  using hidden = view(true);
  figcraft.saved = true;
  await using _ = await render(<Menu current={figma} />);
  const release = queueSwitch();
  await choose("View original");
  await expect.poll(() => frame.inert).toBe(true);
  release();
  await expect.poll(() => bridge.viewing.figcraft).toBe(true);
  await expect.poll(() => frame.inert).toBe(false);
  expect(hidden.inert).toBe(true);
  expect(switches()[0]![0]).not.toHaveProperty("consented");
});
