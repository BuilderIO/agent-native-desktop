import * as NodeEvents from "node:events";
import type { BrowserWindow, MessageBoxOptions } from "electron";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { confirmQuit } from "../app/QuitConfirmation.ts";
import {
  confirmUnsavedEditorsQuit,
  setUnsavedEditorsDeps,
  unsavedEditorNames,
  watchUnsavedEditors,
} from "./UnsavedEditors.ts";
import { protectWorkspaceWindowClose } from "./WorkspaceAppClose.ts";
import { confirmDiscardUnsavedEditors } from "./UnsavedEditors.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.splice(0).forEach((stop) => stop());
  setUnsavedEditorsDeps(undefined);
});

function host(unsaved: string[] | "hang" = []) {
  const window = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: () => false,
    webContents: {
      executeJavaScript: vi.fn(() =>
        unsaved === "hang" ? new Promise<never>(() => {}) : Promise.resolve(unsaved),
      ),
    },
    close: vi.fn(),
  });
  cleanup.push(watchUnsavedEditors(window as unknown as BrowserWindow));
  return window;
}
const choose = (response: number) => {
  const showMessageBox = vi.fn(async (_window: BrowserWindow, _options: MessageBoxOptions) => ({
    response,
    checkboxChecked: false,
  }));
  setUnsavedEditorsDeps({ showMessageBox });
  return showMessageBox;
};

describe("unsaved editors", () => {
  it("quits at once, without a dialog, when no editor has unsaved changes", async () => {
    host([]);
    const showMessageBox = choose(1);
    expect(await confirmQuit()).toBe(true);
    expect(showMessageBox).not.toHaveBeenCalled();
  });

  it("does not delay a quit when no window is open", () => {
    expect(confirmUnsavedEditorsQuit()).toBeNull();
    expect(confirmQuit()).toBeNull();
  });

  it("asks before quitting with a dirty photo copy and keeps everything on Cancel", async () => {
    const window = host(["Selection.png"]);
    const showMessageBox = choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(showMessageBox).toHaveBeenCalledOnce();
    expect(showMessageBox.mock.calls[0]![1]).toMatchObject({
      buttons: ["Cancel", "Discard and Quit"],
      defaultId: 0,
      cancelId: 0,
      detail: expect.stringContaining("Selection.png"),
    });
    expect(window.close).not.toHaveBeenCalled();
  });

  it("lets Discard and Quit proceed", async () => {
    host(["Selection.png", "FigCraft"]);
    const showMessageBox = choose(1);
    expect(await confirmQuit()).toBe(true);
    expect(showMessageBox.mock.calls[0]![1]).toMatchObject({
      detail: expect.stringContaining("Selection.png, FigCraft"),
    });
  });

  it("treats an unresponsive page as nothing to protect", async () => {
    vi.useFakeTimers();
    try {
      const window = host("hang");
      const names = unsavedEditorNames(window as unknown as BrowserWindow);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await names).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a window with unsaved edits open on Cancel and closes it after Discard", async () => {
    const window = host(["Selection.png"]);
    protectWorkspaceWindowClose(window as unknown as BrowserWindow, (target) =>
      confirmDiscardUnsavedEditors([target], "close"),
    );
    const showMessageBox = choose(0);
    const first = vi.fn();
    window.emit("close", { preventDefault: first });
    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(first).toHaveBeenCalledOnce());
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    expect(first).toHaveBeenCalledOnce();
    expect(window.close).not.toHaveBeenCalled();

    choose(1);
    window.emit("close", { preventDefault: vi.fn() });
    await vi.waitFor(() => expect(window.close).toHaveBeenCalledOnce());
  });
});
