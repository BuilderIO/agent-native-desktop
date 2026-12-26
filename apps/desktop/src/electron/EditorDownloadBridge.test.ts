// oxlint-disable effecttsgo/node-builtin-import -- Verifies staged file lifecycle on a temporary directory.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as Electron from "electron";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  confirmDiscardUnsavedEditors,
  flushWatchedEditors,
  setUnsavedEditorsDeps,
  watchUnsavedEditors,
} from "../window/UnsavedEditors.ts";
import {
  attachEditorDownloadBridge,
  formatEditorDownloadDispatchScript,
  parseEditorBlobOriginKey,
  type EditorDownloadFrameLike,
  type EditorDownloadItemLike,
  type EditorDownloadSessionLike,
  type EditorDownloadState,
  type EditorDownloadWebContentsLike,
  type EditorDownloadWindowLike,
} from "./EditorDownloadBridge.ts";

class FakeSession extends NodeEvents.EventEmitter implements EditorDownloadSessionLike {
  readonly storagePath: string | null;
  constructor(storagePath: string | null = null) {
    super();
    this.storagePath = storagePath;
  }
}

class FakeDownloadItem extends NodeEvents.EventEmitter implements EditorDownloadItemLike {
  readonly #url: string;
  readonly #filename: string;
  readonly #payload: string;
  savePath: string | undefined;
  constructor(url: string, filename = "project.ecproj", payload = "old-project-bytes") {
    super();
    this.#url = url;
    this.#filename = filename;
    this.#payload = payload;
  }
  getURL() {
    return this.#url;
  }
  getFilename() {
    return this.#filename;
  }
  getReceivedBytes() {
    return Buffer.byteLength(this.#payload);
  }
  getTotalBytes() {
    return Buffer.byteLength(this.#payload);
  }
  setSavePath(path: string) {
    this.savePath = path;
  }
  readonly cancel = vi.fn(() => this.finish("cancelled"));
  finish(state: EditorDownloadState) {
    if (state === "completed" && this.savePath) {
      NodeFS.writeFileSync(this.savePath, this.#payload);
    }
    this.emit("done", {}, state);
  }
}

class FakeWindow extends NodeEvents.EventEmitter implements EditorDownloadWindowLike {
  focused: boolean;
  destroyed = false;
  visible = true;
  minimized = false;
  focusable = true;
  webContents = {
    executeJavaScript: vi.fn(async () => ({ synced: true, frames: [] })),
  };
  constructor(focused = true) {
    super();
    this.focused = focused;
  }
  isFocusable() {
    return this.focusable;
  }
  isVisible() {
    return this.visible;
  }
  isMinimized() {
    return this.minimized;
  }
  isDestroyed() {
    return this.destroyed;
  }
  isFocused() {
    return this.focused;
  }
  focusNow() {
    this.focused = true;
    this.emit("focus");
  }
  closeNow() {
    this.destroyed = true;
    this.emit("closed");
  }
}

const tempDirs: string[] = [];
const stoppers: (() => void)[] = [];

async function makeTempDir() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "an-save-bridge-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  stoppers.splice(0).forEach((stop) => stop());
  setUnsavedEditorsDeps(undefined);
  vi.useRealTimers();
  for (const dir of tempDirs.splice(0)) {
    await NodeFSP.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe("parseEditorBlobOriginKey", () => {
  it("extracts scheme+host for packaged artcraft editor blob URLs on custom schemes", () => {
    expect(parseEditorBlobOriginKey("blob:t3code://figcraft.artcraft.invalid/1234-5678")).toBe(
      "t3code://figcraft.artcraft.invalid",
    );
    expect(
      parseEditorBlobOriginKey("blob:t3code-dev://photocraft.artcraft.invalid/abcd-efgh"),
    ).toBe("t3code-dev://photocraft.artcraft.invalid");
    expect(parseEditorBlobOriginKey("blob:T3CODE://FigCraft.ArtCraft.Invalid/uuid")).toBe(
      "t3code://figcraft.artcraft.invalid",
    );
  });

  it("ignores non-blob URLs and non-artcraft hosts", () => {
    expect(parseEditorBlobOriginKey("t3code://figcraft.artcraft.invalid/file.fig")).toBeUndefined();
    expect(parseEditorBlobOriginKey("https://figcraft.artcraft.invalid/file.fig")).toBeUndefined();
    expect(parseEditorBlobOriginKey("blob:https://example.com/1234")).toBeUndefined();
    expect(parseEditorBlobOriginKey("blob:t3code://app/1234")).toBeUndefined();
    expect(parseEditorBlobOriginKey("blob:not-a-valid-url")).toBeUndefined();
  });
});

describe("attachEditorDownloadBridge", () => {
  it("stages an ordinary save on a focused window, moves it on confirm, and cleans up the stage", async () => {
    const dir = await makeTempDir();
    const target = NodePath.join(dir, "saved-a.ecproj");
    const session = new FakeSession(dir);
    const owner = new FakeWindow(true);
    const showSaveDialog = vi.fn(async () => ({ canceled: false, filePath: target }));
    const showErrorBox = vi.fn();
    const detach = attachEditorDownloadBridge(session, () => owner, {
      showSaveDialog,
      showErrorBox,
    });
    stoppers.push(detach);

    const effectExec = vi.fn().mockResolvedValue(undefined);
    const otherExec = vi.fn().mockResolvedValue(undefined);
    const webContents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: {
        framesInSubtree: [
          { url: "t3code://effectcraft.artcraft.invalid/", executeJavaScript: effectExec },
          { url: "t3code://photocraft.artcraft.invalid/", executeJavaScript: otherExec },
        ],
      },
    };
    const blobUrl = "blob:t3code://effectcraft.artcraft.invalid/save-1";
    const item = new FakeDownloadItem(blobUrl, "project-a.ecproj", "PROJECT-A-EDITED");
    session.emit("will-download", {}, item, webContents);
    expect(item.savePath).toContain("Editor Saves");
    item.finish("completed");

    await vi.waitFor(() => expect(effectExec).toHaveBeenCalledOnce());
    expect(showSaveDialog).toHaveBeenCalledWith(owner, {
      defaultPath: "project-a.ecproj",
      filters: [{ name: "ECPROJ", extensions: ["ecproj"] }],
    });
    expect(await NodeFSP.readFile(target, "utf8")).toBe("PROJECT-A-EDITED");
    expect(NodeFS.existsSync(item.savePath!)).toBe(false);
    expect(effectExec).toHaveBeenCalledWith(
      formatEditorDownloadDispatchScript({ url: blobUrl, state: "completed" }),
    );
    expect(otherExec).not.toHaveBeenCalled();
    expect(showErrorBox).not.toHaveBeenCalled();
  });

  it("holds bytes while an Open panel keeps the window blurred (even 2 min), counts as unsaved, and opens Save with the old project name once focus returns", async () => {
    vi.useFakeTimers();
    const dir = await makeTempDir();
    const oldTarget = NodePath.join(dir, "old-a-saved.ecproj");
    const newProjectFile = NodePath.join(dir, "project-b.ecproj");
    await NodeFSP.writeFile(newProjectFile, "PROJECT-B-UNTOUCHED");

    const session = new FakeSession(dir);
    const owner = new FakeWindow(false); // Blurred because NSOpenPanel is up.
    stoppers.push(watchUnsavedEditors(owner as unknown as Electron.BrowserWindow));
    const showMessageBox = vi.fn(
      async (_window: Electron.BrowserWindow, _options: Electron.MessageBoxOptions) => ({
        response: 0,
        checkboxChecked: false,
      }),
    );
    setUnsavedEditorsDeps({ showMessageBox });

    const showSaveDialog = vi.fn(
      async (
        _window: EditorDownloadWindowLike | undefined,
        _options: Electron.SaveDialogOptions,
      ) => ({ canceled: false, filePath: oldTarget }),
    );
    const detach = attachEditorDownloadBridge(session, () => owner, { showSaveDialog });
    stoppers.push(detach);

    const effectExec = vi.fn().mockResolvedValue(undefined);
    const webContents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: {
        framesInSubtree: [
          { url: "t3code://effectcraft.artcraft.invalid/", executeJavaScript: effectExec },
        ],
      },
    };
    const blobUrl = "blob:t3code://effectcraft.artcraft.invalid/save-a";
    const item = new FakeDownloadItem(blobUrl, "project-a.ecproj", "PROJECT-A-EDITS");
    session.emit("will-download", {}, item, webContents);
    item.finish("completed");

    // Open panel stays up for 2 minutes: Save sheet waits, never times out, and quit counts as unsaved.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(showSaveDialog).not.toHaveBeenCalled();
    expect(effectExec).not.toHaveBeenCalled();
    expect(NodeFS.existsSync(item.savePath!)).toBe(true);
    expect(await flushWatchedEditors()).toBe(false);
    expect(
      await confirmDiscardUnsavedEditors([owner as unknown as Electron.BrowserWindow], "quit"),
    ).toBe(false);
    expect(showMessageBox).toHaveBeenCalledOnce();
    expect(showMessageBox.mock.calls[0]?.[1].detail).toContain("project-a.ecproj");

    // Open panel closes (file chosen or cancelled) -> window regains focus -> Save sheet opens for old project.
    vi.useRealTimers();
    owner.focusNow();
    await vi.waitFor(() => expect(effectExec).toHaveBeenCalledOnce());
    expect(showSaveDialog).toHaveBeenCalledOnce();
    expect(showSaveDialog.mock.calls[0]?.[1].defaultPath).toBe("project-a.ecproj");
    expect(await NodeFSP.readFile(oldTarget, "utf8")).toBe("PROJECT-A-EDITS");
    expect(await NodeFSP.readFile(newProjectFile, "utf8")).toBe("PROJECT-B-UNTOUCHED");
    expect(NodeFS.existsSync(item.savePath!)).toBe(false);
    expect(await flushWatchedEditors()).toBe(true);
  });

  it("opens queued saves in order after a sheet closes without a focus event", async () => {
    const dir = await makeTempDir();
    const session = new FakeSession(dir);
    const owner = new FakeWindow(false); // An attached question sheet has the keyboard.
    const order: string[] = [];
    const showSaveDialog = vi.fn(async (_window: unknown, options: Electron.SaveDialogOptions) => {
      order.push(options.defaultPath!);
      return { canceled: false, filePath: NodePath.join(dir, options.defaultPath!) };
    });
    stoppers.push(attachEditorDownloadBridge(session, () => owner, { showSaveDialog }));
    const exec = vi.fn().mockResolvedValue(undefined);
    const origin = "t3code://effectcraft.artcraft.invalid/";
    const contents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: { framesInSubtree: [{ url: origin, executeJavaScript: exec }] },
    };
    for (const name of ["first.ecproj", "second.ecproj"]) {
      const item = new FakeDownloadItem(`blob:${origin}${name}`, name, name);
      session.emit("will-download", {}, item, contents);
      item.finish("completed");
    }
    await vi.waitFor(() => expect(owner.listenerCount("focus")).toBe(1));
    expect(showSaveDialog).not.toHaveBeenCalled();

    owner.focused = true; // Cancel on the sheet: focused again, but no event.
    await vi.waitFor(() => expect(exec).toHaveBeenCalledTimes(2));
    expect(order).toEqual(["first.ecproj", "second.ecproj"]);
    for (const name of order) {
      expect(await NodeFSP.readFile(NodePath.join(dir, name), "utf8")).toBe(name);
    }
    expect(owner.listenerCount("focus")).toBe(0);
    expect(owner.listenerCount("closed")).toBe(0);
  });

  it("opens no Save window for a waiting save after its work is discarded", async () => {
    const dir = await makeTempDir();
    const session = new FakeSession(dir);
    const owner = new FakeWindow(false);
    const browserWindow = owner as unknown as Electron.BrowserWindow;
    stoppers.push(watchUnsavedEditors(browserWindow));
    setUnsavedEditorsDeps({
      showMessageBox: async () => {
        // The question closes and the window is focused before the answer is handled.
        owner.focusNow();
        await vi.advanceTimersByTimeAsync(450);
        return { response: 1, checkboxChecked: false };
      },
    });
    const showSaveDialog = vi.fn(async () => ({
      canceled: false,
      filePath: NodePath.join(dir, "later.ecproj"),
    }));
    const showErrorBox = vi.fn();
    stoppers.push(
      attachEditorDownloadBridge(session, () => owner, { showSaveDialog, showErrorBox }),
    );
    const exec = vi.fn().mockResolvedValue(undefined);
    const origin = "t3code://effectcraft.artcraft.invalid/";
    const contents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: { framesInSubtree: [{ url: origin, executeJavaScript: exec }] },
    };
    const save = (name: string) => {
      const item = new FakeDownloadItem(`blob:${origin}${name}`, name, name);
      session.emit("will-download", {}, item, contents);
      item.finish("completed");
      return item;
    };
    vi.useFakeTimers();
    const dropped = save("dropped.ecproj");
    await vi.waitFor(() => expect(owner.listenerCount("focus")).toBe(1));

    expect(await confirmDiscardUnsavedEditors([browserWindow], "reload")).toBe(true);
    expect(owner.listenerCount("focus")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    expect(showSaveDialog).not.toHaveBeenCalled();
    expect(showErrorBox).not.toHaveBeenCalled();
    expect(NodeFS.existsSync(dropped.savePath!)).toBe(true);
    // The window may stay open after all, so the editor hears that nothing was saved.
    await vi.waitFor(() => expect(exec).toHaveBeenCalledOnce());
    expect(exec).toHaveBeenCalledWith(
      formatEditorDownloadDispatchScript({
        url: `blob:${origin}dropped.ecproj`,
        state: "cancelled",
      }),
    );

    // The next save in the same window works.
    save("later.ecproj");
    await vi.waitFor(() => expect(exec).toHaveBeenCalledTimes(2));
    expect(showSaveDialog).toHaveBeenCalledOnce();
    expect(await NodeFSP.readFile(NodePath.join(dir, "later.ecproj"), "utf8")).toBe("later.ecproj");
  });

  it("deletes stage on explicit Cancel only when the guest confirms ownership, and keeps stage after reload or gone frame", async () => {
    const dir = await makeTempDir();
    const session = new FakeSession(dir);
    const owner = new FakeWindow(true);
    const showSaveDialog = vi.fn(
      async (
        _window: EditorDownloadWindowLike | undefined,
        _options: Electron.SaveDialogOptions,
      ) => ({ canceled: true, filePath: "" }),
    );
    const showErrorBox = vi.fn();
    const detach = attachEditorDownloadBridge(session, () => owner, {
      showSaveDialog,
      showErrorBox,
    });
    stoppers.push(detach);

    // Case 1: Live frame recognizes the blob URL (preventDefault -> returns true).
    const liveExec = vi.fn().mockResolvedValue(true);
    const liveContents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: {
        framesInSubtree: [
          { url: "t3code://effectcraft.artcraft.invalid/", executeJavaScript: liveExec },
        ],
      },
    };
    const item1 = new FakeDownloadItem(
      "blob:t3code://effectcraft.artcraft.invalid/cancel-1",
      "project-a.ecproj",
      "BYTES-1",
    );
    session.emit("will-download", {}, item1, liveContents);
    item1.finish("completed");
    await vi.waitFor(() => expect(liveExec).toHaveBeenCalledOnce());
    expect(liveExec).toHaveBeenCalledWith(
      formatEditorDownloadDispatchScript({
        url: "blob:t3code://effectcraft.artcraft.invalid/cancel-1",
        state: "cancelled",
      }),
    );
    expect(NodeFS.existsSync(item1.savePath!)).toBe(false);
    expect(showErrorBox).not.toHaveBeenCalled();

    // Case 2: Same-origin reloaded/replaced tab runs the script but does not recognize the blob URL (returns false).
    // No error box (the person pressed Cancel), but keep the staged file since no guest owns it.
    const reloadedExec = vi.fn().mockResolvedValue(false);
    const reloadedContents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: {
        framesInSubtree: [
          { url: "t3code://effectcraft.artcraft.invalid/", executeJavaScript: reloadedExec },
        ],
      },
    };
    const item2 = new FakeDownloadItem(
      "blob:t3code://effectcraft.artcraft.invalid/cancel-reloaded",
      "project-reloaded.ecproj",
      "BYTES-RELOADED",
    );
    session.emit("will-download", {}, item2, reloadedContents);
    item2.finish("completed");
    await vi.waitFor(() => expect(reloadedExec).toHaveBeenCalledOnce());
    await Promise.resolve();
    expect(showErrorBox).not.toHaveBeenCalled();
    expect(NodeFS.existsSync(item2.savePath!)).toBe(true);
    expect(await NodeFSP.readFile(item2.savePath!, "utf8")).toBe("BYTES-RELOADED");

    // Case 3: Self-managed editors (FigCraft, PhotoCraft, NoteCraft) never cancel the event;
    // normal Cancel shows no error box and removes the staged file.
    for (const editorId of ["figcraft", "photocraft", "notecraft"] as const) {
      const exec = vi.fn().mockResolvedValue(false);
      const contents: EditorDownloadWebContentsLike = {
        isDestroyed: () => false,
        mainFrame: {
          framesInSubtree: [
            { url: `t3code://${editorId}.artcraft.invalid/`, executeJavaScript: exec },
          ],
        },
      };
      const item = new FakeDownloadItem(
        `blob:t3code://${editorId}.artcraft.invalid/cancel-self`,
        `${editorId}.bin`,
        "SELF-MANAGED-BYTES",
      );
      session.emit("will-download", {}, item, contents);
      item.finish("completed");
      await vi.waitFor(() => expect(exec).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(NodeFS.existsSync(item.savePath!)).toBe(false));
      expect(showErrorBox).not.toHaveBeenCalled();
    }

    // Case 4: Frame destroyed before Cancel -> staged file stays on disk and shows "wasn't saved".
    const goneContents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: { framesInSubtree: [] },
    };
    const item3 = new FakeDownloadItem(
      "blob:t3code://effectcraft.artcraft.invalid/cancel-gone",
      "project-orphan.ecproj",
      "BYTES-2",
    );
    session.emit("will-download", {}, item3, goneContents);
    item3.finish("completed");
    await vi.waitFor(() => expect(showErrorBox).toHaveBeenCalledTimes(1));
    expect(showErrorBox).toHaveBeenLastCalledWith(
      "Could not save the file",
      "“project-orphan.ecproj” wasn't saved.",
    );
    expect(NodeFS.existsSync(item3.savePath!)).toBe(true);
    expect(await NodeFSP.readFile(item3.savePath!, "utf8")).toBe("BYTES-2");
  });

  it("preserves will-download order so a newer small save finishes last and wins over an older large save", async () => {
    const dir = await makeTempDir();
    const target = NodePath.join(dir, "same.ecproj");
    const session = new FakeSession(dir);
    const owner = new FakeWindow(true);
    const dialogOrder: string[] = [];
    const showSaveDialog = vi.fn(
      async (
        _window: EditorDownloadWindowLike | undefined,
        options: Electron.SaveDialogOptions,
      ) => {
        dialogOrder.push(options.defaultPath ?? "");
        return { canceled: false, filePath: target };
      },
    );
    const detach = attachEditorDownloadBridge(session, () => owner, { showSaveDialog });
    stoppers.push(detach);

    const exec = vi.fn().mockResolvedValue(true);
    const contents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: {
        framesInSubtree: [
          { url: "t3code://effectcraft.artcraft.invalid/", executeJavaScript: exec },
        ],
      },
    };
    const olderLarge = new FakeDownloadItem(
      "blob:t3code://effectcraft.artcraft.invalid/save-old",
      "same.ecproj",
      "OLDER-LARGE-BYTES",
    );
    const newerSmall = new FakeDownloadItem(
      "blob:t3code://effectcraft.artcraft.invalid/save-new",
      "same.ecproj",
      "NEWER-SMALL-BYTES",
    );

    session.emit("will-download", {}, olderLarge, contents);
    session.emit("will-download", {}, newerSmall, contents);
    // Newer small download finishes writing to disk before the older large download.
    newerSmall.finish("completed");
    await Promise.resolve();
    await Promise.resolve();
    expect(showSaveDialog).not.toHaveBeenCalled();

    olderLarge.finish("completed");
    await vi.waitFor(() => expect(exec).toHaveBeenCalledTimes(2));
    expect(dialogOrder).toEqual(["same.ecproj", "same.ecproj"]);
    expect(exec.mock.calls[0]?.[0]).toContain("save-old");
    expect(exec.mock.calls[1]?.[0]).toContain("save-new");
    expect(await NodeFSP.readFile(target, "utf8")).toBe("NEWER-SMALL-BYTES");
    expect(NodeFS.existsSync(olderLarge.savePath!)).toBe(false);
    expect(NodeFS.existsSync(newerSmall.savePath!)).toBe(false);
  });

  it("keeps the staged file and reports an error on failed move or window close", async () => {
    const dir = await makeTempDir();
    const session = new FakeSession(dir);
    const owner = new FakeWindow(true);
    const showSaveDialog = vi.fn(async () => ({
      canceled: false,
      filePath: NodePath.join(dir, "dest.ecproj"),
    }));
    const showErrorBox = vi.fn();
    const publish = vi.fn(async () => {
      throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    });
    const detach = attachEditorDownloadBridge(session, () => owner, {
      showSaveDialog,
      showErrorBox,
      publish,
    });
    stoppers.push(detach);

    const exec = vi.fn().mockResolvedValue(undefined);
    const contents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: {
        framesInSubtree: [
          { url: "t3code://effectcraft.artcraft.invalid/", executeJavaScript: exec },
        ],
      },
    };
    const item1 = new FakeDownloadItem(
      "blob:t3code://effectcraft.artcraft.invalid/fail-move",
      "full-disk.ecproj",
      "PRECIOUS-BYTES",
    );
    session.emit("will-download", {}, item1, contents);
    item1.finish("completed");
    await vi.waitFor(() => expect(exec).toHaveBeenCalledOnce());
    expect(showErrorBox).toHaveBeenCalledOnce();
    expect(exec).toHaveBeenCalledWith(
      formatEditorDownloadDispatchScript({
        url: "blob:t3code://effectcraft.artcraft.invalid/fail-move",
        state: "interrupted",
      }),
    );
    expect(NodeFS.existsSync(item1.savePath!)).toBe(true);
    expect(await NodeFSP.readFile(item1.savePath!, "utf8")).toBe("PRECIOUS-BYTES");

    // Window closes while a second save is waiting for focus: staged file stays on disk.
    owner.focused = false;
    const item2 = new FakeDownloadItem(
      "blob:t3code://effectcraft.artcraft.invalid/quit-wait",
      "during-quit.ecproj",
      "QUIT-BYTES",
    );
    session.emit("will-download", {}, item2, contents);
    item2.finish("completed");
    await Promise.resolve();
    await Promise.resolve();
    owner.closeNow();
    await Promise.resolve();
    expect(NodeFS.existsSync(item2.savePath!)).toBe(true);
    expect(await NodeFSP.readFile(item2.savePath!, "utf8")).toBe("QUIT-BYTES");
  });

  it("shows no error box when the window goes or its work is discarded behind an open Save dialog", async () => {
    for (const end of ["cancelled", "rejected"] as const) {
      for (const discard of [true, false]) {
        const dir = await makeTempDir();
        const session = new FakeSession(dir);
        const owner = new FakeWindow(true);
        const window = owner as unknown as Electron.BrowserWindow;
        stoppers.push(watchUnsavedEditors(window));
        setUnsavedEditorsDeps({
          showMessageBox: async () => ({ response: 1, checkboxChecked: false }),
        });
        let closeDialog = () => {};
        const dialogClosed = new Promise<void>((resolve) => {
          closeDialog = resolve;
        });
        const showSaveDialog = vi.fn(async () => {
          await dialogClosed;
          if (end === "rejected") throw new Error("Window destroyed");
          return { canceled: true, filePath: "" };
        });
        const showErrorBox = vi.fn();
        stoppers.push(
          attachEditorDownloadBridge(session, () => owner, { showSaveDialog, showErrorBox }),
        );
        let gone = false;
        const isDestroyed = vi.fn(() => gone);
        const contents: EditorDownloadWebContentsLike = {
          isDestroyed,
          mainFrame: { framesInSubtree: [] },
        };
        const item = new FakeDownloadItem(
          "blob:t3code://effectcraft.artcraft.invalid/dialog-open",
          "dialog-open.ecproj",
          "KEPT-BYTES",
        );
        session.emit("will-download", {}, item, contents);
        item.finish("completed");
        await vi.waitFor(() => expect(showSaveDialog).toHaveBeenCalledOnce());

        if (discard) expect(await confirmDiscardUnsavedEditors([window], "reload")).toBe(true);
        else owner.closeNow();
        isDestroyed.mockClear();
        gone = true;
        closeDialog();
        await vi.waitFor(() => expect(isDestroyed).toHaveBeenCalled());
        expect(await NodeFSP.readFile(item.savePath!, "utf8")).toBe("KEPT-BYTES");
        expect(showErrorBox).not.toHaveBeenCalled();
      }
    }
  });

  it("lets a save in one window go on while another window is being asked about unsaved work", async () => {
    const dir = await makeTempDir();
    const session = new FakeSession(dir);
    const asked = new FakeWindow(true);
    const other = new FakeWindow(true);
    let answer: (value: Electron.MessageBoxReturnValue) => void = () => {};
    const showMessageBox = vi.fn(
      () =>
        new Promise<Electron.MessageBoxReturnValue>((resolve) => {
          answer = resolve;
        }),
    );
    setUnsavedEditorsDeps({ showMessageBox });
    const showSaveDialog = vi.fn(async (_window: unknown) => ({ canceled: true, filePath: "" }));
    let current = asked;
    stoppers.push(attachEditorDownloadBridge(session, () => current, { showSaveDialog }));
    const contents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: {
        framesInSubtree: [
          {
            url: "t3code://effectcraft.artcraft.invalid/",
            executeJavaScript: vi.fn().mockResolvedValue(true),
          },
        ],
      },
    };
    const save = (name: string) => {
      const item = new FakeDownloadItem(
        `blob:t3code://effectcraft.artcraft.invalid/${name}`,
        `${name}.ecproj`,
      );
      session.emit("will-download", {}, item, contents);
      item.finish("completed");
    };

    asked.focused = false;
    save("asked");
    const confirmed = confirmDiscardUnsavedEditors(
      [asked as unknown as Electron.BrowserWindow],
      "close",
    );
    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledOnce());
    asked.focusNow();

    current = other;
    save("other");
    await vi.waitFor(() => expect(showSaveDialog).toHaveBeenCalledOnce());
    expect(showSaveDialog.mock.calls[0]?.[0]).toBe(other);

    answer({ response: 0, checkboxChecked: false });
    expect(await confirmed).toBe(false);
    await vi.waitFor(() => expect(showSaveDialog).toHaveBeenCalledTimes(2));
    expect(showSaveDialog.mock.calls[1]?.[0]).toBe(asked);
  });

  it("cancels concealed windows without staging and forwards non-staged legacy items", async () => {
    const session = new FakeSession(null);
    const hidden = new FakeWindow(true);
    hidden.visible = false;
    const detach = attachEditorDownloadBridge(session, () => hidden);
    stoppers.push(detach);

    const exec = vi.fn().mockResolvedValue(undefined);
    const contents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: {
        framesInSubtree: [
          { url: "t3code://vectorcraft.artcraft.invalid/", executeJavaScript: exec },
        ],
      },
    };
    const item = new FakeDownloadItem("blob:t3code://vectorcraft.artcraft.invalid/hidden-1");
    session.emit("will-download", {}, item, contents);
    await vi.waitFor(() => expect(exec).toHaveBeenCalledOnce());
    expect(item.cancel).toHaveBeenCalledOnce();
    expect(item.savePath).toBeUndefined();
    expect(exec).toHaveBeenCalledWith(
      formatEditorDownloadDispatchScript({
        url: "blob:t3code://vectorcraft.artcraft.invalid/hidden-1",
        state: "cancelled",
      }),
    );
  });

  it("ignores non-editor downloads and skips destroyed frames", async () => {
    const session = new FakeSession(null);
    const detach = attachEditorDownloadBridge(session, () => undefined);
    stoppers.push(detach);

    const activeExec = vi.fn().mockResolvedValue(undefined);
    const destroyedExec = vi.fn().mockResolvedValue(undefined);
    const frames: EditorDownloadFrameLike[] = [
      {
        url: "t3code://figcraft.artcraft.invalid/",
        isDestroyed: () => true,
        executeJavaScript: destroyedExec,
      },
      {
        url: "t3code://figcraft.artcraft.invalid/",
        isDestroyed: () => false,
        executeJavaScript: activeExec,
      },
    ];
    const contents: EditorDownloadWebContentsLike = {
      isDestroyed: () => false,
      mainFrame: { framesInSubtree: frames },
    };
    const nonEditor = new FakeDownloadItem("blob:https://example.com/123");
    session.emit("will-download", {}, nonEditor, contents);
    nonEditor.finish("completed");
    await Promise.resolve();
    expect(activeExec).not.toHaveBeenCalled();
    expect(destroyedExec).not.toHaveBeenCalled();
  });
});
