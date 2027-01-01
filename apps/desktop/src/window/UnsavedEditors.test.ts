import * as NodeEvents from "node:events";
import * as NodeVM from "node:vm";
import type { BrowserWindow, MessageBoxOptions, WebContents, WebContentsView } from "electron";
import type { QuitShortcutHintEvent } from "@t3tools/contracts/ipc";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { confirmQuit, setQuitConfirmation } from "../app/QuitConfirmation.ts";
import {
  confirmCloseUnsavedViews,
  confirmDiscardUnsavedEditors,
  confirmUnsavedEditorsQuit,
  flushWatchedEditors,
  isConfirmingUnsavedEditors,
  noteWindowInput,
  QUIT_BLUR_INPUT_WINDOW_MS,
  QUIT_SAVING_HINT_DELAY_MS,
  QUIT_SETTLE_AFTER_INPUT_MS,
  QUIT_TOTAL_WAIT_CAP_MS,
  setUnsavedEditorsDeps,
  watchPendingSave,
  watchTextAutosave,
  watchUnsavedEditors,
  watchUnsavedView,
  withdrawQuit,
} from "./UnsavedEditors.ts";
import { protectWorkspaceWindowClose } from "./WorkspaceAppClose.ts";
import { attachAppView } from "./WorkspaceAppShortcuts.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.splice(0).forEach((stop) => stop());
  setUnsavedEditorsDeps(undefined);
  vi.useRealTimers();
});

type Frame = { id: string; title: string; unsaved: string | null; synced?: boolean };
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
        if (/agent-native:(quitting|discard-editors)/.test(script)) return Promise.resolve();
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
const asked = (box: ReturnType<typeof choose>, index = 0) => box.mock.calls[index]![1];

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
    expect(asked(box).detail).toContain("openDAW, SVG-Edit have changes that are not saved.");
    expect(asked(box).detail).toContain("Desktop couldn't check Stuck for unsaved changes.");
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

  it("tells editors to drop their copies only once the person chose to discard", async () => {
    const window = host([craft("deckcraft", "true")]);
    const discards = () =>
      window.webContents.executeJavaScript.mock.calls.flatMap(
        ([script]) =>
          /"agent-native:discard-editors".*discard: (true|false)/.exec(script)?.[1] ?? [],
      );
    choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(discards()).toEqual([]);
    choose(1);
    expect(await confirmQuit()).toBe(true);
    expect(discards()).toEqual(["true"]);
    withdrawQuit();
    expect(discards()).toEqual(["true", "false"]);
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
      detail: expect.stringMatching(/Desktop couldn't check .+ for unsaved changes\./),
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
        "FigCraft has changes that are not saved. Desktop couldn't check Selection.png for unsaved changes.",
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
      detail: expect.stringContaining("Desktop couldn't check FigCraft for unsaved changes."),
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
      detail: expect.stringContaining(
        "Desktop couldn't check Your open editors for unsaved changes.",
      ),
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

describe("shared quit settle, focus restore, and per-frame checks", () => {
  const key = (overrides: Partial<Parameters<typeof noteWindowInput>[1]> = {}) => ({
    type: "keyDown" as const,
    key: "a",
    code: "KeyA",
    meta: false,
    control: false,
    alt: false,
    shift: false,
    isAutoRepeat: false,
    ...overrides,
  });

  function makeScriptedWindow(options: {
    frames?: () => Frame[];
    installs?: string[];
    synced?: () => boolean;
    blurResult?: () => boolean | Promise<boolean>;
    hangHost?: boolean;
  }) {
    const children: unknown[] = [];
    const scripts: string[] = [];
    const hostContents = Object.assign(new NodeEvents.EventEmitter(), {
      focus: vi.fn(),
      isFocused: vi.fn(() => false),
      send: vi.fn(),
      executeJavaScript: vi.fn((script: string) => {
        scripts.push(script);
        if (options.hangHost) return new Promise<never>(() => {});
        if (script.includes("active.blur")) return Promise.resolve(options.blurResult?.() ?? false);
        if (script.includes("target.focus")) return Promise.resolve(true);
        return Promise.resolve({
          synced: options.synced?.() ?? true,
          frames: options.frames?.() ?? [],
          installs: options.installs,
        });
      }),
    });
    const window = Object.assign(new NodeEvents.EventEmitter(), {
      isDestroyed: () => false,
      setOpacity: vi.fn(),
      webContents: hostContents,
      contentView: {
        children,
        addChildView: (view: unknown) => {
          if (!children.includes(view)) children.push(view);
        },
      },
      close: vi.fn(),
    });
    cleanup.push(watchUnsavedEditors(window as unknown as BrowserWindow));
    return { window, hostContents, children, scripts };
  }

  it.each(["frame", "view"])(
    "settles only recent text edits in a background %s without a keydown",
    async (kind) => {
      vi.useFakeTimers();
      vi.setSystemTime(10_000);
      const { window, hostContents } = makeScriptedWindow({});
      const events = new NodeEvents.EventEmitter();
      const context = NodeVM.createContext({
        window: { addEventListener: events.on.bind(events) },
        Date,
      });
      const frame = {
        executeJavaScript: async (script: string) => NodeVM.runInContext(script, context),
      } as Electron.WebFrameMain;
      if (kind === "frame") {
        Object.assign(hostContents, { mainFrame: { frames: [frame] } });
      } else {
        const guest = Object.assign(new NodeEvents.EventEmitter(), {
          mainFrame: frame,
          isFocused: () => false,
          executeJavaScript: async () => false,
        });
        cleanup.push(() => void guest.emit("destroyed"));
        watchUnsavedView(
          window as unknown as BrowserWindow,
          guest as unknown as WebContents,
          "StackEdit",
        );
      }
      watchTextAutosave(frame, "textarea");
      const edit = (isTrusted: boolean, field: string) =>
        events.emit("input", {
          isTrusted,
          target: { matches: (selector: string) => selector === field },
        });
      edit(false, "textarea");
      edit(true, "input");
      expect(await confirmQuit()).toBe(true);
      edit(true, "textarea");
      await vi.advanceTimersByTimeAsync(300);
      const quit = confirmQuit()!;
      await vi.advanceTimersByTimeAsync(QUIT_SETTLE_AFTER_INPUT_MS - 301);
      expect(isConfirmingUnsavedEditors()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(await quit).toBe(true);
      expect(await confirmQuit()).toBe(true);
    },
  );

  it("waits after recent typing so a 500 ms debounced save finishes before quitting", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const hints: QuitShortcutHintEvent[] = [];
    const { window } = makeScriptedWindow({ frames: () => [] });
    setUnsavedEditorsDeps({
      showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false })),
      notifySaving: (_win, hint) => hints.push(hint),
    });

    let saved = false;
    noteWindowInput(window as unknown as BrowserWindow, key(), "darwin");
    // App schedules a 500 ms debounced save on typing.
    // oxlint-disable-next-line effecttsgo/global-timers -- Simulates a debounced app save under fake timers.
    setTimeout(() => {
      saved = true;
    }, 500);

    // Person quits 300 ms after typing (before the 500 ms debounce fires).
    await vi.advanceTimersByTimeAsync(300);
    expect(saved).toBe(false);

    let done = false;
    const result = confirmQuit()!.then((ok) => {
      done = true;
      return ok;
    });
    expect(isConfirmingUnsavedEditors()).toBe(true);

    // A second quit call while waiting coalesces instead of restarting or skipping.
    expect(confirmQuit()).toBe(confirmUnsavedEditorsQuit());

    await vi.advanceTimersByTimeAsync(QUIT_SAVING_HINT_DELAY_MS + 50);
    expect(saved).toBe(true);
    expect(done).toBe(false);
    expect(hints).toEqual([{ state: "saving" }]);

    await vi.advanceTimersByTimeAsync(QUIT_SETTLE_AFTER_INPUT_MS);
    expect(await result).toBe(true);
    expect(isConfirmingUnsavedEditors()).toBe(false);
    expect(hints).toEqual([{ state: "saving" }, { state: "up" }]);
  });

  it("blurs a focused app view and waits for a blur-triggered save even 10 s after typing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(20_000);
    const { window } = makeScriptedWindow({ frames: () => [] });
    let savedOnBlur = false;
    const guestContents = Object.assign(new NodeEvents.EventEmitter(), {
      isDestroyed: () => false,
      focus: vi.fn(),
      executeJavaScript: vi.fn((script: string) => {
        if (script.includes("active.blur")) {
          // oxlint-disable-next-line effecttsgo/global-timers -- Simulates a blur-triggered app save under fake timers.
          setTimeout(() => {
            savedOnBlur = true;
          }, 500);
          return Promise.resolve(true);
        }
        return Promise.resolve(false);
      }),
    });
    const appView = { webContents: guestContents } as unknown as WebContentsView;
    attachAppView(window as unknown as BrowserWindow, appView);
    guestContents.emit("focus");

    noteWindowInput(window as unknown as BrowserWindow, key(), "darwin");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(savedOnBlur).toBe(false);

    const result = confirmQuit()!;
    await vi.advanceTimersByTimeAsync(QUIT_SETTLE_AFTER_INPUT_MS + 100);
    expect(savedOnBlur).toBe(true);
    expect(await result).toBe(true);
  });

  it("does not count Cmd, Q, or a second Cmd+Q as editing input", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(30_000);
    const hints: QuitShortcutHintEvent[] = [];
    const { window } = makeScriptedWindow({ frames: () => [] });
    setUnsavedEditorsDeps({
      showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false })),
      notifySaving: (_win, hint) => hints.push(hint),
    });

    noteWindowInput(
      window as unknown as BrowserWindow,
      key({ key: "Meta", code: "MetaLeft", meta: true }),
      "darwin",
    );
    noteWindowInput(
      window as unknown as BrowserWindow,
      key({ key: "q", code: "KeyQ", meta: true }),
      "darwin",
    );
    noteWindowInput(
      window as unknown as BrowserWindow,
      key({ key: "q", code: "KeyQ", meta: true }),
      "darwin",
    );

    expect(await confirmQuit()).toBe(true);
    expect(hints).toEqual([]);
  });

  it("expires old keystrokes for host fields so typing long ago in chat does not wait 2.5 s on quit", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(35_000);
    const hints: QuitShortcutHintEvent[] = [];
    const { window, hostContents } = makeScriptedWindow({
      frames: () => [],
      blurResult: () => true,
    });
    hostContents.isFocused.mockReturnValue(true);
    setUnsavedEditorsDeps({
      showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false })),
      notifySaving: (_win, hint) => hints.push(hint),
    });

    noteWindowInput(window as unknown as BrowserWindow, key(), "darwin");
    await vi.advanceTimersByTimeAsync(QUIT_BLUR_INPUT_WINDOW_MS + 60_000);

    expect(await confirmQuit()).toBe(true);
    expect(hints).toEqual([]);
  });

  it("still waits 2.5 s when blurring a field inside an app view even two minutes after typing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(38_000);
    const { window } = makeScriptedWindow({ frames: () => [] });
    let savedOnBlur = false;
    const guestContents = Object.assign(new NodeEvents.EventEmitter(), {
      isDestroyed: () => false,
      focus: vi.fn(),
      executeJavaScript: vi.fn((script: string) => {
        if (script.includes("active.blur")) {
          // oxlint-disable-next-line effecttsgo/global-timers -- Simulates a blur-triggered app save under fake timers.
          setTimeout(() => {
            savedOnBlur = true;
          }, 500);
          return Promise.resolve("field");
        }
        return Promise.resolve(false);
      }),
    });
    const appView = { webContents: guestContents } as unknown as WebContentsView;
    attachAppView(window as unknown as BrowserWindow, appView);
    guestContents.emit("focus");

    noteWindowInput(window as unknown as BrowserWindow, key(), "darwin");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(savedOnBlur).toBe(false);

    const result = confirmQuit()!;
    await vi.advanceTimersByTimeAsync(QUIT_SETTLE_AFTER_INPUT_MS + 100);
    expect(savedOnBlur).toBe(true);
    expect(await result).toBe(true);
  });

  it("caps a hung app so Discard and Quit still works and clears the saving hint", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(40_000);
    const hints: QuitShortcutHintEvent[] = [];
    const { window } = makeScriptedWindow({ hangHost: true });
    const hungView = Object.assign(new NodeEvents.EventEmitter(), {
      executeJavaScript: () => new Promise<never>(() => {}),
    });
    cleanup.push(() => void hungView.emit("destroyed"));
    watchUnsavedView(
      window as unknown as BrowserWindow,
      hungView as unknown as WebContents,
      "HungApp",
    );
    const showMessageBox = vi.fn(async () => ({ response: 1, checkboxChecked: false }));
    setUnsavedEditorsDeps({
      showMessageBox,
      notifySaving: (_win, hint) => hints.push(hint),
    });

    const result = confirmQuit()!;
    await vi.advanceTimersByTimeAsync(QUIT_TOTAL_WAIT_CAP_MS + 100);
    expect(await result).toBe(true);
    expect(showMessageBox).toHaveBeenCalledOnce();
    expect(hints).toEqual([{ state: "saving" }, { state: "up" }]);
  });

  it("restores focus to the focused app view and reveals a concealed window when quit is cancelled", async () => {
    const { window, children } = makeScriptedWindow({ frames: () => [figcraft("true")] });
    const guestScripts: string[] = [];
    const guestContents = Object.assign(new NodeEvents.EventEmitter(), {
      isDestroyed: () => false,
      focus: vi.fn(),
      executeJavaScript: vi.fn((script: string) => {
        guestScripts.push(script);
        return Promise.resolve(true);
      }),
    });
    const appView = { webContents: guestContents } as unknown as WebContentsView;
    attachAppView(window as unknown as BrowserWindow, appView);
    guestContents.emit("focus");
    choose(0);

    expect(await confirmQuit()).toBe(false);
    expect(window.setOpacity).toHaveBeenCalledWith(1);
    expect(guestContents.focus).toHaveBeenCalledOnce();
    expect(guestScripts.some((script) => script.includes("target.focus"))).toBe(true);

    // Also restore focus on re-attach if the quit overlay temporarily detached the view.
    guestContents.focus.mockClear();
    guestScripts.length = 0;
    children.length = 0;
    guestContents.emit("focus");
    attachAppView(window as unknown as BrowserWindow, appView);
    guestContents.emit("focus");
    // Simulate detach before cancel resolves.
    const box = vi.fn(async () => {
      children.length = 0;
      return { response: 0, checkboxChecked: false };
    });
    setUnsavedEditorsDeps({ showMessageBox: box });
    expect(await confirmQuit()).toBe(false);
    expect(guestContents.focus).not.toHaveBeenCalled();

    attachAppView(window as unknown as BrowserWindow, appView);
    expect(guestContents.focus).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(guestScripts.some((script) => script.includes("target.focus"))).toBe(true);
  });

  it("names only the editor Desktop could not check when another editor confirmed clean", async () => {
    host({
      synced: false,
      frames: [
        { id: "figcraft", title: "FigCraft", unsaved: "false", synced: true },
        { id: "photocraft", title: "PhotoCraft", unsaved: "false", synced: false },
      ],
    });
    const box = choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(asked(box).detail).toContain("Desktop couldn't check PhotoCraft for unsaved changes.");
    expect(asked(box).detail).not.toContain("FigCraft");
  });

  it("asks again when an editor is drawn in after it answered clean", async () => {
    const dirty = ["false", "true"];
    const { hostContents } = makeScriptedWindow({
      frames: () => {
        if (dirty.length === 2) hostContents.emit("before-mouse-event", {}, { type: "mouseDown" });
        return [photocraft(dirty.shift())];
      },
    });
    const box = choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(asked(box).detail).toContain("PhotoCraft has changes that are not saved.");
  });

  it("asks again after a drawing even when something else already needs the dialog", async () => {
    const passes = [
      [figcraft("true"), photocraft("false")],
      [figcraft("false"), photocraft("true")],
    ];
    const { hostContents } = makeScriptedWindow({
      installs: ["Darkroom Layout"],
      frames: () => {
        if (passes.length === 2) hostContents.emit("before-mouse-event", {}, { type: "mouseDown" });
        return passes.shift()!;
      },
    });
    const box = choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(box).toHaveBeenCalledOnce();
    expect(asked(box)).toMatchObject({
      message: "Quit with unsaved changes?",
      detail: expect.stringMatching(
        /^PhotoCraft has changes that are not saved\..*Still installing: Darkroom Layout\.$/,
      ),
    });
  });

  it.each([
    ["asks about", "true", 2],
    ["does not repeat itself after", "false", 1],
  ] as const)("%s input in another window behind the dialog", async (_name, dirty, questions) => {
    let photo = "false";
    makeScriptedWindow({ frames: () => [figcraft("true")] });
    const other = makeScriptedWindow({ frames: () => [photocraft(photo)] });
    const box = vi.fn(async (_window: BrowserWindow, _options: MessageBoxOptions) => {
      if (box.mock.calls.length === 1) {
        other.hostContents.emit("before-mouse-event", {}, { type: "mouseDown" });
        photo = dirty;
      }
      return { response: 1, checkboxChecked: false };
    });
    setUnsavedEditorsDeps({ showMessageBox: box });
    expect(await confirmQuit()).toBe(true);
    expect(box).toHaveBeenCalledTimes(questions);
    if (questions === 2)
      expect(asked(box, 1).detail).toContain("FigCraft, PhotoCraft have changes");
  });

  it("warns instead of asking forever while the person keeps drawing", async () => {
    let now = 50_000;
    const frames = [photocraft("false")];
    const { hostContents } = makeScriptedWindow({
      frames: () => {
        now += 500;
        hostContents.emit(
          "before-mouse-event",
          {},
          { type: "mouseMove", modifiers: ["leftbuttondown"] },
        );
        return frames;
      },
    });
    const box = vi.fn(async (_window: BrowserWindow, _options: MessageBoxOptions) => ({
      response: 0,
      checkboxChecked: false,
    }));
    setUnsavedEditorsDeps({ showMessageBox: box, now: () => now });
    expect(await confirmQuit()).toBe(false);
    expect(asked(box)).toMatchObject({ message: "Quit with possibly unsaved changes?" });

    // Running out of time must not drop work that is known to be unsaved.
    frames.push(figcraft("true"));
    expect(await confirmQuit()).toBe(false);
    expect(asked(box, 1)).toMatchObject({
      message: "Quit with unsaved changes?",
      detail: expect.stringContaining("FigCraft has changes that are not saved."),
    });
  });

  it("still warns about an editor modified without keyboard input when it reports dirty", async () => {
    host({
      synced: true,
      frames: [{ id: "figcraft", title: "FigCraft", unsaved: "true", synced: true }],
    });
    const box = choose(0);
    expect(await confirmQuit()).toBe(false);
    expect(asked(box).detail).toContain("FigCraft has changes that are not saved.");
  });
});

describe("isolated view unload across quit, tab close, reload, and automatic update", () => {
  function makeView(mode: "clean" | "veto" | "silent" | "destroyed", onBeforeUnload?: () => void) {
    let destroyed = mode === "destroyed";
    const scripts: string[] = [];
    const contents = Object.assign(new NodeEvents.EventEmitter(), {
      isDestroyed: () => destroyed,
      focus: vi.fn(),
      executeJavaScript: vi.fn((script: string) => {
        scripts.push(script);
        if (script.includes("BeforeUnloadEvent")) {
          onBeforeUnload?.();
          if (mode === "silent") return new Promise<never>(() => {});
          return Promise.resolve(mode === "veto");
        }
        if (script.includes("active.blur")) {
          if (mode === "silent") return new Promise<never>(() => {});
          return Promise.resolve("field");
        }
        return Promise.resolve(true);
      }),
      destroyNow() {
        destroyed = true;
        contents.emit("destroyed");
      },
    });
    cleanup.push(() => {
      if (!destroyed) contents.destroyNow();
    });
    return { contents: contents as unknown as WebContents, raw: contents, scripts };
  }

  it.each(["quit", "reload"] as const)(
    "handles clean, destroyed, vetoing, and silent views on %s",
    async (action) => {
      vi.useFakeTimers();
      vi.setSystemTime(10_000);
      const window = host([]);
      const clean = makeView("clean");
      const destroyed = makeView("destroyed");
      watchUnsavedView(window as unknown as BrowserWindow, clean.contents, "Pireel");
      watchUnsavedView(window as unknown as BrowserWindow, destroyed.contents, "ClosedApp");
      const cleanBox = choose(0);
      expect(await confirmDiscardUnsavedEditors([window as unknown as BrowserWindow], action)).toBe(
        true,
      );
      expect(cleanBox).not.toHaveBeenCalled();

      const veto = makeView("veto");
      const silent = makeView("silent");
      watchUnsavedView(window as unknown as BrowserWindow, veto.contents, "Graphviz Online");
      watchUnsavedView(window as unknown as BrowserWindow, silent.contents, "HungApp");
      const verb = action === "quit" ? "Quit" : "Reload";
      const cancelBox = choose(0);
      const cancelled = confirmDiscardUnsavedEditors([window as unknown as BrowserWindow], action);
      await vi.advanceTimersByTimeAsync(QUIT_TOTAL_WAIT_CAP_MS + 100);
      expect(await cancelled).toBe(false);
      expect(cancelBox).toHaveBeenCalledOnce();
      expect(asked(cancelBox)).toMatchObject({
        message: `${verb} with unsaved changes?`,
        buttons: ["Cancel", `Discard and ${verb}`],
        detail: expect.stringContaining("Graphviz Online has changes that are not saved."),
      });
      expect(asked(cancelBox).detail).toContain(
        "Desktop couldn't check HungApp for unsaved changes.",
      );

      const discardBox = choose(1);
      const discarded = confirmDiscardUnsavedEditors([window as unknown as BrowserWindow], action);
      await vi.advanceTimersByTimeAsync(QUIT_TOTAL_WAIT_CAP_MS + 100);
      expect(await discarded).toBe(true);
      expect(discardBox).toHaveBeenCalledOnce();
    },
  );

  it.each(["close", "reload"] as const)(
    "handles clean, destroyed, vetoing, silent, and batched views on tab %s with one dialog",
    async (action) => {
      vi.useFakeTimers();
      vi.setSystemTime(20_000);
      const window = host([]);
      const flushed = vi.fn();
      const clean = makeView("clean", flushed);
      const destroyed = makeView("destroyed");
      const box = choose(0);
      expect(
        await confirmCloseUnsavedViews(
          window as unknown as BrowserWindow,
          [
            { contents: clean.contents, title: "Pireel" },
            { contents: destroyed.contents, title: "ClosedApp" },
          ],
          action,
        ),
      ).toBe(true);
      expect(flushed).toHaveBeenCalledOnce();
      expect(box).not.toHaveBeenCalled();

      const veto = makeView("veto");
      const silent = makeView("silent");
      const verb = action === "close" ? "Close" : "Reload";
      const cancelBox = choose(0);
      const cancelled = confirmCloseUnsavedViews(
        window as unknown as BrowserWindow,
        [
          { contents: veto.contents, title: "Pireel" },
          { contents: silent.contents, title: "HungApp" },
        ],
        action,
      );
      await vi.advanceTimersByTimeAsync(QUIT_TOTAL_WAIT_CAP_MS + 100);
      expect(await cancelled).toBe(false);
      expect(cancelBox).toHaveBeenCalledOnce();
      expect(asked(cancelBox)).toMatchObject({
        message: `${verb} with unsaved changes?`,
        buttons: ["Cancel", `Discard and ${verb}`],
        detail: expect.stringContaining("Pireel has changes that are not saved."),
      });
      expect(asked(cancelBox).detail).toContain(
        "Desktop couldn't check HungApp for unsaved changes.",
      );
      expect(veto.raw.focus).toHaveBeenCalledOnce();
      expect(veto.scripts.some((script) => script.includes("target.focus"))).toBe(true);

      const discardBox = choose(1);
      const discarded = confirmCloseUnsavedViews(
        window as unknown as BrowserWindow,
        [{ contents: silent.contents, title: "HungApp" }],
        action,
      );
      await vi.advanceTimersByTimeAsync(QUIT_TOTAL_WAIT_CAP_MS + 100);
      expect(await discarded).toBe(true);
      expect(discardBox).toHaveBeenCalledOnce();
      expect(asked(discardBox)).toMatchObject({
        message: `${verb} with possibly unsaved changes?`,
        buttons: ["Cancel", `Discard and ${verb}`],
      });
    },
  );

  it("keeps deferring automatic updates for both vetoing and unresponsive views", async () => {
    vi.useFakeTimers();
    let now = 100_000;
    const window = host([]);
    const clean = makeView("clean");
    const destroyed = makeView("destroyed");
    watchUnsavedView(window as unknown as BrowserWindow, clean.contents, "Pireel");
    watchUnsavedView(window as unknown as BrowserWindow, destroyed.contents, "ClosedApp");
    const box = vi.fn(async () => ({ response: 0, checkboxChecked: false }));
    setUnsavedEditorsDeps({ showMessageBox: box, now: () => now });
    expect(await flushWatchedEditors()).toBe(true);
    expect(box).not.toHaveBeenCalled();

    const silent = makeView("silent");
    watchUnsavedView(window as unknown as BrowserWindow, silent.contents, "HungApp");
    const firstTry = flushWatchedEditors();
    await vi.advanceTimersByTimeAsync(QUIT_TOTAL_WAIT_CAP_MS + 100);
    expect(await firstTry).toBe(false);

    // Even after 15 minutes, a silent view never triggers a silent restart over unsaved work.
    now += 15 * 60_000;
    const laterTry = flushWatchedEditors();
    await vi.advanceTimersByTimeAsync(QUIT_TOTAL_WAIT_CAP_MS + 100);
    expect(await laterTry).toBe(false);

    const veto = makeView("veto");
    watchUnsavedView(window as unknown as BrowserWindow, veto.contents, "Pireel");
    const vetoTry = flushWatchedEditors();
    await vi.advanceTimersByTimeAsync(QUIT_TOTAL_WAIT_CAP_MS + 100);
    expect(await vetoTry).toBe(false);
    expect(box).not.toHaveBeenCalled();
  });

  it("never inherits Discard from tab A's close dialog for a waiting quit with dirty editor B", async () => {
    const window = host([{ id: "vectorcraft", title: "VectorCraft", unsaved: "true" }]);
    const viewA = makeView("veto");
    const dialogs: Array<PromiseWithResolvers<{ response: number; checkboxChecked: boolean }>> = [];
    const showMessageBox = vi.fn((_window: BrowserWindow, _options: MessageBoxOptions) => {
      const resolver = Promise.withResolvers<{ response: number; checkboxChecked: boolean }>();
      dialogs.push(resolver);
      return resolver.promise;
    });
    setUnsavedEditorsDeps({ showMessageBox });

    const closeA = confirmCloseUnsavedViews(
      window as unknown as BrowserWindow,
      [{ contents: viewA.contents, title: "Pireel" }],
      "close",
    );
    const quit = confirmDiscardUnsavedEditors([window as unknown as BrowserWindow], "quit");

    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(1));
    expect(asked(showMessageBox, 0).detail).toContain("Pireel");

    // Discard on A must NOT let quit bypass VectorCraft (editor B).
    dialogs[0]!.resolve({ response: 1, checkboxChecked: false });
    expect(await closeA).toBe(true);

    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(2));
    expect(asked(showMessageBox, 1)).toMatchObject({
      message: "Quit with unsaved changes?",
      detail: expect.stringContaining("VectorCraft"),
    });
    dialogs[1]!.resolve({ response: 0, checkboxChecked: false });
    expect(await quit).toBe(false);

    // Cancel on A's close dialog drops a waiting quit without popping a second dialog.
    const closeA2 = confirmCloseUnsavedViews(
      window as unknown as BrowserWindow,
      [{ contents: viewA.contents, title: "Pireel" }],
      "close",
    );
    const quit2 = confirmDiscardUnsavedEditors([window as unknown as BrowserWindow], "quit");
    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(3));
    dialogs[2]!.resolve({ response: 0, checkboxChecked: false });
    expect(await Promise.all([closeA2, quit2])).toEqual([false, false]);
    expect(showMessageBox).toHaveBeenCalledTimes(3);
  });

  it("queues a different tab's close question behind tab A and asks about tab B fresh", async () => {
    const window = host([]);
    const viewA = makeView("veto");
    const viewB = makeView("veto");
    const dialogs: Array<PromiseWithResolvers<{ response: number; checkboxChecked: boolean }>> = [];
    const showMessageBox = vi.fn((_window: BrowserWindow, _options: MessageBoxOptions) => {
      const resolver = Promise.withResolvers<{ response: number; checkboxChecked: boolean }>();
      dialogs.push(resolver);
      return resolver.promise;
    });
    setUnsavedEditorsDeps({ showMessageBox });

    const closeA = confirmCloseUnsavedViews(
      window as unknown as BrowserWindow,
      [{ contents: viewA.contents, title: "Pireel" }],
      "close",
    );
    const closeB = confirmCloseUnsavedViews(
      window as unknown as BrowserWindow,
      [{ contents: viewB.contents, title: "Graphviz Online" }],
      "close",
    );

    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(1));
    expect(asked(showMessageBox, 0).detail).toContain("Pireel");

    dialogs[0]!.resolve({ response: 1, checkboxChecked: false });
    expect(await closeA).toBe(true);

    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledTimes(2));
    expect(asked(showMessageBox, 1).detail).toContain("Graphviz Online");
    dialogs[1]!.resolve({ response: 0, checkboxChecked: false });
    expect(await closeB).toBe(false);
  });

  it("cancels a restart when the window hosting its sheet disappears", async () => {
    const window = host([figcraft("true")]);
    const owner = window as unknown as BrowserWindow;
    const discard = vi.fn();
    cleanup.push(watchPendingSave(owner, "Notes", discard));
    const shown = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<{ response: number; checkboxChecked: boolean }>();
    setUnsavedEditorsDeps({
      showMessageBox: () => {
        shown.resolve();
        return answer.promise;
      },
    });
    const restart = confirmDiscardUnsavedEditors([owner], "restart");
    await shown.promise;
    window.emit("closed");
    answer.resolve({ response: 1, checkboxChecked: false });
    expect(await restart).toBe(false);
    expect(discard).not.toHaveBeenCalled();
    expect(isConfirmingUnsavedEditors()).toBe(false);
    expect(window.listenerCount("closed")).toBe(0);
  });

  it("joins duplicate Cmd+Q requests into a single dialog", async () => {
    const window = host([{ id: "vectorcraft", title: "VectorCraft", unsaved: "true" }]);
    cleanup.push(watchPendingSave(window as unknown as BrowserWindow, "Budget.xlsx"));
    view(window, "SVG-Edit", (event) => void (event.returnValue = "Unsaved"));
    const pendingDialog = Promise.withResolvers<{ response: number; checkboxChecked: boolean }>();
    const showMessageBox = vi.fn(
      (_window: BrowserWindow, _options: MessageBoxOptions) => pendingDialog.promise,
    );
    setUnsavedEditorsDeps({ showMessageBox });

    const first = confirmDiscardUnsavedEditors([window as unknown as BrowserWindow], "quit");
    const second = confirmDiscardUnsavedEditors([window as unknown as BrowserWindow], "quit");

    await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledOnce());
    const detail = asked(showMessageBox).detail;
    expect(detail).toContain("Budget.xlsx");
    expect(detail).toContain("VectorCraft");
    expect(detail).toContain("SVG-Edit");
    pendingDialog.resolve({ response: 0, checkboxChecked: false });
    expect(await Promise.all([first, second])).toEqual([false, false]);
    expect(showMessageBox).toHaveBeenCalledOnce();
  });
});
