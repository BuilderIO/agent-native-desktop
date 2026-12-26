import * as NodeEvents from "node:events";
import * as NodeVM from "node:vm";
import type { BrowserWindow, MessageBoxOptions, WebContents } from "electron";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { confirmQuit, setQuitConfirmation } from "../app/QuitConfirmation.ts";
import {
  confirmDiscardUnsavedEditors,
  confirmUnsavedEditorsQuit,
  flushWatchedEditors,
  setUnsavedEditorsDeps,
  watchUnsavedEditors,
  watchUnsavedView,
  withdrawQuit,
} from "./UnsavedEditors.ts";
import { protectWorkspaceWindowClose } from "./WorkspaceAppClose.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.splice(0).forEach((stop) => stop());
  setUnsavedEditorsDeps(undefined);
  vi.useRealTimers();
});

type Frame = { id: string; title: string; unsaved: string | null };
type Reply =
  | Frame[]
  | { synced: boolean; frames: Frame[]; unsavedChatImages?: boolean; installs?: string[] }
  | "reject"
  | "hang"
  | "malformed";
const figcraft = (unsaved: string | null = "false"): Frame => ({
  id: "figcraft",
  title: "FigCraft",
  unsaved,
});
const photocraft = (unsaved: string | null = null): Frame => ({
  id: "photocraft",
  title: "PhotoCraft",
  unsaved,
});
const copy = (unsaved: string | null = null): Frame => ({
  id: "photo-copy-3",
  title: "Selection.png",
  unsaved,
});

const craft = (id: string, unsaved: string | null = null): Frame => ({ id, title: id, unsaved });

/** Each query takes the next reply; the last one repeats. */
function host(...replies: Reply[]) {
  let calls = 0;
  const window = Object.assign(new NodeEvents.EventEmitter(), {
    isDestroyed: (): boolean => false,
    webContents: {
      executeJavaScript: vi.fn((script: string) => {
        if (script.includes("agent-native:quitting")) return Promise.resolve();
        const reply = replies[Math.min(calls++, replies.length - 1)]!;
        if (reply === "reject") return Promise.reject(new Error("busy"));
        if (reply === "hang") return new Promise<never>(() => {});
        if (reply === "malformed") return Promise.resolve({ frames: 1 });
        return Promise.resolve(Array.isArray(reply) ? { synced: true, frames: reply } : reply);
      }),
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
const asked = (box: ReturnType<typeof choose>) => box.mock.calls[0]![1];

it.each(["reload", "close", "restart", "quit"] as const)(
  "keeps unsaved chat images on cancel and checks again before %s",
  async (action) => {
    const pending = { synced: true, frames: [], unsavedChatImages: true };
    const window = host(pending, pending, [], { ...pending, frames: [figcraft("true")] });
    const confirm = () =>
      confirmDiscardUnsavedEditors([window as unknown as BrowserWindow], action);
    const cancel = choose(0);
    expect(await flushWatchedEditors()).toBe(false);
    expect(cancel).not.toHaveBeenCalled();
    expect(await confirm()).toBe(false);
    expect(asked(cancel)).toMatchObject({
      defaultId: 0,
      cancelId: 0,
      detail: expect.stringMatching(/chat images/i),
    });
    expect(await confirm()).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    const discard = choose(1);
    expect(await confirm()).toBe(true);
    expect(asked(discard).detail).toContain("FigCraft");
    expect(asked(discard).detail).toMatch(/chat images/i);
  },
);

/** An app in its own view whose page handles beforeunload like this. */
function view(window: object, title: string, leave: (event: { returnValue: string }) => void) {
  const event = {
    returnValue: "",
    defaultPrevented: false,
    initEvent: () => undefined,
    preventDefault: () => void (event.defaultPrevented = true),
  };
  const contents = Object.assign(new NodeEvents.EventEmitter(), {
    executeJavaScript: async (script: string) => {
      Object.assign(event, { returnValue: "", defaultPrevented: false });
      return NodeVM.runInNewContext(script, {
        document: { createEvent: () => event },
        window: { dispatchEvent: () => leave(event) },
      });
    },
  });
  cleanup.push(() => void contents.emit("destroyed"));
  watchUnsavedView(window as BrowserWindow, contents as unknown as WebContents, title);
  return contents;
}

describe("quit with unsaved work in an app's own view", () => {
  it("asks for every way a page can object, and not for a page that lets go", async () => {
    const window = host([]);
    view(window, "openDAW", (event) => (event as unknown as Event).preventDefault());
    view(window, "SVG-Edit", (event) => void (event.returnValue = "Unsaved changes"));
    view(window, "JSON Crack", () => undefined);
    view(window, "Stuck", () => {
      throw new Error("busy");
    });
    const box = choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(asked(box).detail).toContain("openDAW, SVG-Edit, Stuck may have changes");
  });

  it("forgets a closed view", async () => {
    const contents = view(host([]), "openDAW", (event) => void (event.returnValue = "Unsaved"));
    contents.emit("destroyed");
    const box = choose(0);
    expect(await confirmQuit()).toBe(true);
    expect(box).not.toHaveBeenCalled();
  });
});

describe("quit during an install", () => {
  const installing = (frames: Frame[] = []) => ({
    synced: true,
    frames,
    installs: ["Darkroom Layout", "openDAW"],
  });

  it.each(["quit", "restart"] as const)("names the running installs before %s", async (action) => {
    const window = host(installing());
    const confirm = () =>
      confirmDiscardUnsavedEditors([window as unknown as BrowserWindow], action);
    const box = choose(0);
    expect(await confirm()).toBe(false);
    expect(asked(box)).toMatchObject({
      buttons: ["Cancel", action === "quit" ? "Quit" : "Restart"],
      message: expect.stringContaining("during an install?"),
      detail: "Still installing: Darkroom Layout, openDAW.",
    });
    choose(1);
    expect(await confirm()).toBe(true);
  });

  it.each(["close", "reload"] as const)("does not ask before %s", async (action) => {
    const window = host(installing());
    const box = choose(0);
    expect(await confirmDiscardUnsavedEditors([window as unknown as BrowserWindow], action)).toBe(
      true,
    );
    expect(box).not.toHaveBeenCalled();
  });

  const told = (window: ReturnType<typeof host>) =>
    window.webContents.executeJavaScript.mock.calls.flatMap(
      ([script]) => /"agent-native:quitting".*quitting: (true|false)/.exec(script)?.[1] ?? [],
    );

  it("tells the page it is quitting only once the person accepted", async () => {
    const window = host(installing());
    choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(told(window)).toEqual([]);
    choose(1);
    expect(await confirmQuit()).toBe(true);
    expect(told(window)).toEqual(["true"]);
    withdrawQuit();
    expect(told(window)).toEqual(["true", "false"]);
  });

  it("does not call a close, a reload or an update check a quit", async () => {
    const window = host(installing());
    choose(1);
    for (const action of ["close", "reload"] as const)
      await confirmDiscardUnsavedEditors([window as unknown as BrowserWindow], action);
    await flushWatchedEditors();
    expect(told(window)).toEqual([]);
  });

  it("asks once about unsaved work and an install", async () => {
    host(installing([figcraft("true")]));
    const box = choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(box).toHaveBeenCalledOnce();
    expect(asked(box)).toMatchObject({
      buttons: ["Cancel", "Discard and Quit"],
      message: "Quit with unsaved changes?",
      detail: expect.stringMatching(/FigCraft has changes.*Still installing: Darkroom Layout/),
    });
  });
});

describe("quit with unsaved editors", () => {
  it("quits at once with no dialog when FigCraft reports clean and no PhotoCraft tab is open", async () => {
    host([figcraft()]);
    const box = choose(1);
    expect(await confirmQuit()).toBe(true);
    expect(box).not.toHaveBeenCalled();
  });

  it("does not wait when no window is open", () => {
    expect(confirmUnsavedEditorsQuit()).toBeNull();
    expect(confirmQuit()).toBeNull();
  });

  it("asks about a dirty FigCraft document with the known wording, once", async () => {
    host([figcraft("true")]);
    const box = choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(box).toHaveBeenCalledOnce();
    expect(asked(box)).toMatchObject({
      message: "Quit with unsaved changes?",
      buttons: ["Cancel", "Discard and Quit"],
      defaultId: 0,
      cancelId: 0,
      detail: expect.stringContaining("FigCraft has changes that are not saved."),
    });
    choose(1);
    expect(await confirmQuit()).toBe(true);
  });

  it.each([
    ["an active PhotoCraft tab", [photocraft()]],
    ["a background PhotoCraft tab", [figcraft(), photocraft()]],
    ["stock FigCraft that reports nothing", [figcraft(null)]],
    ["an active photo copy", [copy()]],
    ["a background photo copy", [figcraft(), photocraft("false"), copy()]],
    ["a WordCraft document that reports nothing", [craft("wordcraft")]],
    ["a background PdfCraft document that reports nothing", [figcraft(), craft("pdfcraft")]],
    ["a GridCraft workbook that reports nothing", [craft("gridcraft")]],
    ["a DeckCraft deck that reports nothing", [craft("deckcraft")]],
    ["a FilmCraft project that reports nothing", [craft("filmcraft")]],
    ["an OpenPencil design that reports nothing", [craft("openpencil")]],
    ["a background Open Slide deck that reports nothing", [figcraft(), craft("openslide")]],
  ] as const)("warns that %s may have unsaved changes", async (_name, frames) => {
    host([...frames]);
    const cancel = choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(cancel).toHaveBeenCalledOnce();
    expect(asked(cancel)).toMatchObject({
      message: "Quit with possibly unsaved changes?",
      defaultId: 0,
      cancelId: 0,
      detail: expect.stringMatching(/may have changes that are not saved\./),
    });
    expect(asked(cancel).detail).not.toMatch(/\bhas changes|(?<!may )have changes/);
    const discard = choose(1);
    expect(await confirmQuit()).toBe(true);
    expect(discard).toHaveBeenCalledOnce();
  });

  it("keeps the known wording for a reporting editor and hedges only for the rest", async () => {
    host([figcraft("true"), copy()]);
    const box = choose(0);
    await confirmQuit();
    expect(asked(box)).toMatchObject({
      message: "Quit with unsaved changes?",
      detail: expect.stringContaining(
        "FigCraft has changes that are not saved. Selection.png may also have changes",
      ),
    });
  });

  it("trusts the other crafts once they report their own state", async () => {
    host([craft("wordcraft", "false"), craft("gridcraft", "false"), craft("deckcraft", "false")]);
    const box = choose(0);
    expect(await confirmQuit()).toBe(true);
    expect(box).not.toHaveBeenCalled();
    host([craft("deckcraft", "true")]);
    expect(await confirmQuit()).toBe(false);
    expect(asked(box)).toMatchObject({ message: "Quit with unsaved changes?" });
  });

  it("trusts a PhotoCraft frame that starts reporting its own state", async () => {
    host([photocraft("false"), copy("false")]);
    const box = choose(0);
    expect(await confirmQuit()).toBe(true);
    expect(box).not.toHaveBeenCalled();
    host([photocraft("true")]);
    expect(await confirmQuit()).toBe(false);
    expect(asked(box)).toMatchObject({ message: "Quit with unsaved changes?" });
  });
});

describe("a frame that has not reported yet", () => {
  it("prompts when a clean report could not be confirmed against the guest", async () => {
    host({ synced: false, frames: [figcraft("false")] });
    const box = choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(asked(box)).toMatchObject({
      message: "Quit with possibly unsaved changes?",
      detail: expect.stringContaining("FigCraft may have changes"),
    });
  });

  it("still quits at once when the clean report was confirmed", async () => {
    host({ synced: true, frames: [figcraft("false")] });
    const box = choose(0);
    expect(await confirmQuit()).toBe(true);
    expect(box).not.toHaveBeenCalled();
  });

  it("asks the page to refresh the editors before it reads them", async () => {
    const window = host([figcraft("false")]);
    choose(0);
    await confirmQuit();
    expect(window.webContents.executeJavaScript).toHaveBeenCalledWith(
      expect.stringContaining("agent-native:flush-editors"),
    );
  });
});

describe("quit owners", () => {
  const withOwner = (answer: boolean) => {
    const confirm = vi.fn(() => Promise.resolve(answer));
    cleanup.push(setQuitConfirmation({ confirm, hold: () => null }));
    return confirm;
  };

  it("does not ask about editors after the owner vetoes the quit", async () => {
    const window = host([photocraft()]);
    const owner = withOwner(false);
    const box = choose(1);
    expect(await confirmQuit()).toBe(false);
    expect(owner).toHaveBeenCalledOnce();
    expect(window.webContents.executeJavaScript).not.toHaveBeenCalled();
    expect(box).not.toHaveBeenCalled();
  });

  it("asks about editors once after the owner approves", async () => {
    host([copy()]);
    withOwner(true);
    const box = choose(1);
    expect(await confirmQuit()).toBe(true);
    expect(box).toHaveBeenCalledOnce();
  });

  it("follows the owner alone when no window is open", async () => {
    withOwner(true);
    expect(await confirmQuit()).toBe(true);
  });
});

describe("an unreadable window", () => {
  it.each([
    ["a rejected query", ["reject"]],
    ["a malformed answer", ["malformed"]],
  ] as const)("needs confirmation after %s", async (_name, replies) => {
    host(...replies);
    const box = choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(box).toHaveBeenCalledOnce();
    expect(asked(box)).toMatchObject({
      message: "Quit with possibly unsaved changes?",
      detail: expect.stringContaining("Your open editors may have changes"),
    });
  });

  it("needs confirmation when the page never answers", async () => {
    vi.useFakeTimers();
    host("hang");
    const box = choose(0);
    const result = confirmQuit();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await result).toBe(false);
    expect(box).toHaveBeenCalledOnce();
  });

  it("retries once, so a busy first answer that then reads clean does not prompt", async () => {
    host("reject", [figcraft()]);
    const box = choose(0);
    expect(await confirmQuit()).toBe(true);
    expect(box).not.toHaveBeenCalled();
  });

  it("skips a window that is already gone", async () => {
    const window = host("reject");
    window.isDestroyed = () => true;
    const box = choose(0);
    expect(await confirmDiscardUnsavedEditors([window as unknown as BrowserWindow], "quit")).toBe(
      true,
    );
    expect(box).not.toHaveBeenCalled();
  });
});

describe("flushWatchedEditors", () => {
  it("returns true without prompting when all watched editors report clean", async () => {
    host([figcraft("false")]);
    const box = choose(0);
    expect(await flushWatchedEditors()).toBe(true);
    expect(box).not.toHaveBeenCalled();
  });

  it("returns false without prompting when a watched editor reports unsaved changes", async () => {
    host([figcraft("true")]);
    const box = choose(0);
    expect(await flushWatchedEditors()).toBe(false);
    expect(box).not.toHaveBeenCalled();
  });
});

describe("window close with unsaved editors", () => {
  const guarded = (window: ReturnType<typeof host>) =>
    protectWorkspaceWindowClose(window as unknown as BrowserWindow, (target) =>
      confirmDiscardUnsavedEditors([target], "close"),
    );

  it.each([
    ["an active PhotoCraft tab", [photocraft()]],
    ["a background photo copy", [figcraft(), copy()]],
    ["stock FigCraft that reports nothing", [figcraft(null)]],
    ["a dirty FigCraft document", [figcraft("true")]],
    ["an OpenPencil design that reports nothing", [craft("openpencil")]],
    ["an Open Slide deck that reports nothing", [craft("openslide")]],
  ] as const)(
    "keeps the window with %s on Cancel and closes it after Discard",
    async (_name, frames) => {
      const window = host([...frames]);
      guarded(window);
      const cancel = choose(0);
      const prevented = vi.fn();
      window.emit("close", { preventDefault: prevented });
      await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
      for (let turn = 0; turn < 10; turn++) await Promise.resolve();
      expect(prevented).toHaveBeenCalledOnce();
      expect(window.close).not.toHaveBeenCalled();

      const discard = choose(1);
      window.emit("close", { preventDefault: vi.fn() });
      await vi.waitFor(() => expect(window.close).toHaveBeenCalledOnce());
      expect(discard).toHaveBeenCalledOnce();
    },
  );

  it("closes a clean window without a dialog", async () => {
    const window = host([figcraft()]);
    guarded(window);
    const box = choose(0);
    window.emit("close", { preventDefault: vi.fn() });
    await vi.waitFor(() => expect(window.close).toHaveBeenCalledOnce());
    expect(box).not.toHaveBeenCalled();
  });
});
