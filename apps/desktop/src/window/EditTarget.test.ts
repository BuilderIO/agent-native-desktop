import * as NodeVM from "node:vm";

import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Electron from "electron";
import { beforeEach, vi } from "vite-plus/test";

import { runEditCommand, trackEditTarget } from "./EditTarget.ts";

vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  webContents: { getFocusedWebContents: vi.fn() },
  Menu: { sendActionToFirstResponder: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

function makeAppFrameWindow(onKeyDown: (event: Event & Record<string, unknown>) => void) {
  const target = new EventTarget();
  const win = Object.assign(target, {
    setTimeout,
    clearTimeout,
    queueMicrotask,
    Symbol,
    Promise,
    Boolean,
  }) as unknown as Record<string, unknown> & EventTarget;
  win["window"] = win;
  const context = NodeVM.createContext(win);
  target.addEventListener("keydown", (event) => {
    onKeyDown(event as Event & Record<string, unknown>);
  });

  const executeJavaScript = vi.fn(async (script: string) => NodeVM.runInContext(script, context));
  const frame = {
    detached: false,
    executeJavaScript,
  };
  const dispatchFromInput = (input: Electron.KeyboardInputEvent) => {
    if (input.type !== "rawKeyDown") return;
    const mods = new Set(input.modifiers ?? []);
    const key = mods.has("shift") ? input.keyCode.toUpperCase() : input.keyCode.toLowerCase();
    const event = Object.assign(new Event("keydown", { cancelable: true }), {
      key,
      code: `Key${input.keyCode.toUpperCase()}`,
      metaKey: mods.has("meta"),
      ctrlKey: mods.has("control"),
      shiftKey: mods.has("shift"),
      altKey: mods.has("alt"),
    });
    target.dispatchEvent(event);
  };
  return { frame, executeJavaScript, dispatchFromInput };
}

it.effect(
  "pastes into the focused composer after visiting an app without redirecting guest pastes",
  () =>
    Effect.gen(function* () {
      const mainFrame = {};
      const host = {
        mainFrame,
        focusedFrame: mainFrame,
        isDestroyed: () => false,
        paste: vi.fn(),
        executeJavaScript: vi.fn(async () => false),
        on: vi.fn(),
      };
      const guest = { hostWebContents: host, isDestroyed: () => false, paste: vi.fn() };
      const contents = host as unknown as Electron.WebContents;
      trackEditTarget(contents, contents);
      vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
        guest as unknown as Electron.WebContents,
      );
      host.on.mock.calls[0]![1]({}, { type: "mouseDown" });
      yield* runEditCommand("paste", "darwin");
      assert.equal(host.paste.mock.calls.length, 1);
      assert.equal(guest.paste.mock.calls.length, 0);
      assert.equal(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls.length, 0);

      host.focusedFrame = {};
      yield* runEditCommand("paste", "darwin");
      assert.equal(host.paste.mock.calls.length, 1);
    }),
);

it.effect(
  "keeps native behaviour for dialogs, chat, and Desktop text fields without sending keys",
  () =>
    Effect.gen(function* () {
      // Native macOS dialog: no focused WebContents.
      vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(null);
      yield* runEditCommand("undo", "darwin");
      yield* runEditCommand("redo", "darwin");
      yield* runEditCommand("selectAll", "darwin");
      assert.deepEqual(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls, [
        ["undo:"],
        ["redo:"],
        ["selectAll:"],
      ]);

      vi.clearAllMocks();

      // Host mainFrame (chat composer or Desktop text field).
      const mainFrame = { detached: false, executeJavaScript: vi.fn() };
      const host = {
        mainFrame,
        focusedFrame: mainFrame,
        isDestroyed: () => false,
        getType: () => "window",
        sendInputEvent: vi.fn(),
        undo: vi.fn(),
        redo: vi.fn(),
        selectAll: vi.fn(),
      };
      vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
        host as unknown as Electron.WebContents,
      );

      yield* runEditCommand("undo", "darwin");
      yield* runEditCommand("redo", "darwin");
      yield* runEditCommand("selectAll", "darwin");
      assert.equal(host.sendInputEvent.mock.calls.length, 0);
      assert.equal(mainFrame.executeJavaScript.mock.calls.length, 0);
      assert.deepEqual(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls, [
        ["undo:"],
        ["redo:"],
        ["selectAll:"],
      ]);

      yield* runEditCommand("undo", "linux");
      assert.equal(host.sendInputEvent.mock.calls.length, 0);
      assert.equal(host.undo.mock.calls.length, 1);
    }),
);

it.effect.each([
  { command: "undo" as const, platform: "darwin", keyCode: "z", modifiers: ["meta"] as const },
  {
    command: "redo" as const,
    platform: "darwin",
    keyCode: "z",
    modifiers: ["meta", "shift"] as const,
  },
  { command: "selectAll" as const, platform: "darwin", keyCode: "a", modifiers: ["meta"] as const },
  { command: "undo" as const, platform: "linux", keyCode: "z", modifiers: ["control"] as const },
  {
    command: "redo" as const,
    platform: "linux",
    keyCode: "z",
    modifiers: ["control", "shift"] as const,
  },
  {
    command: "selectAll" as const,
    platform: "win32",
    keyCode: "a",
    modifiers: ["control"] as const,
  },
])(
  "delivers $command once to a canvas app on $platform without running native fallback",
  ({ command, platform, keyCode, modifiers }) =>
    Effect.gen(function* () {
      let canvasSteps = 0;
      const app = makeAppFrameWindow((event) => {
        canvasSteps += 1;
        event.preventDefault();
      });
      const mainFrame = {};
      const sendInputEvent = vi.fn((input: Electron.KeyboardInputEvent) =>
        app.dispatchFromInput(input),
      );
      const host = {
        mainFrame,
        focusedFrame: app.frame,
        isDestroyed: () => false,
        getType: () => "window",
        sendInputEvent,
        undo: vi.fn(),
        redo: vi.fn(),
        selectAll: vi.fn(),
      };
      vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
        host as unknown as Electron.WebContents,
      );

      yield* runEditCommand(command, platform);

      assert.equal(canvasSteps, 1);
      assert.deepEqual(sendInputEvent.mock.calls, [
        [{ type: "rawKeyDown", keyCode, modifiers: [...modifiers] }],
        [{ type: "keyUp", keyCode, modifiers: [...modifiers] }],
      ]);
      assert.equal(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls.length, 0);
      assert.equal(host[command].mock.calls.length, 0);
    }),
);

it.effect.each([
  { command: "undo" as const, platform: "darwin", selector: "undo:" },
  { command: "redo" as const, platform: "darwin", selector: "redo:" },
  { command: "selectAll" as const, platform: "darwin", selector: "selectAll:" },
  { command: "undo" as const, platform: "linux", selector: null },
])(
  "runs native $command once for a text field inside an app when keydown is not prevented ($platform)",
  ({ command, platform, selector }) =>
    Effect.gen(function* () {
      let sawKeydown = 0;
      const app = makeAppFrameWindow(() => {
        // An ordinary <input> inside the app does not preventDefault() the shortcut keydown.
        sawKeydown += 1;
      });
      const mainFrame = {};
      const sendInputEvent = vi.fn((input: Electron.KeyboardInputEvent) =>
        app.dispatchFromInput(input),
      );
      const host = {
        mainFrame,
        focusedFrame: app.frame,
        isDestroyed: () => false,
        getType: () => "window",
        sendInputEvent,
        undo: vi.fn(),
        redo: vi.fn(),
        selectAll: vi.fn(),
      };
      vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
        host as unknown as Electron.WebContents,
      );

      yield* runEditCommand(command, platform);

      assert.equal(sawKeydown, 1);
      if (selector) {
        assert.deepEqual(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls, [
          [selector],
        ]);
        assert.equal(host[command].mock.calls.length, 0);
      } else {
        assert.equal(host[command].mock.calls.length, 1);
        assert.equal(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls.length, 0);
      }
    }),
);

it.effect("never sends a synthetic key when triggered by a real keyboard accelerator", () =>
  Effect.gen(function* () {
    const app = makeAppFrameWindow((event) => event.preventDefault());
    const mainFrame = {};
    const host = {
      mainFrame,
      focusedFrame: app.frame,
      isDestroyed: () => false,
      getType: () => "window",
      sendInputEvent: vi.fn(),
    };
    vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
      host as unknown as Electron.WebContents,
    );

    yield* runEditCommand("undo", "darwin", { triggeredByAccelerator: true });
    yield* runEditCommand("redo", "darwin", { triggeredByAccelerator: true });
    yield* runEditCommand("selectAll", "darwin", { triggeredByAccelerator: true });

    assert.equal(host.sendInputEvent.mock.calls.length, 0);
    assert.equal(app.executeJavaScript.mock.calls.length, 0);
    assert.deepEqual(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls, [
      ["undo:"],
      ["redo:"],
      ["selectAll:"],
    ]);
  }),
);

it.effect("leaves Cut, Copy, and Paste unchanged even when an app frame has focus", () =>
  Effect.gen(function* () {
    const app = makeAppFrameWindow((event) => event.preventDefault());
    const mainFrame = {};
    const host = {
      mainFrame,
      focusedFrame: app.frame,
      isDestroyed: () => false,
      getType: () => "window",
      sendInputEvent: vi.fn(),
    };
    vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
      host as unknown as Electron.WebContents,
    );

    yield* runEditCommand("cut", "darwin");
    yield* runEditCommand("copy", "darwin");
    yield* runEditCommand("paste", "darwin");

    assert.equal(host.sendInputEvent.mock.calls.length, 0);
    assert.equal(app.executeJavaScript.mock.calls.length, 0);
    assert.deepEqual(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls, [
      ["cut:"],
      ["copy:"],
      ["paste:"],
    ]);
  }),
);

it.effect("supports <webview> and WebContentsView apps and serializes rapid clicks", () =>
  Effect.gen(function* () {
    let canvasSteps = 0;
    const app = makeAppFrameWindow((event) => {
      canvasSteps += 1;
      event.preventDefault();
    });
    const guest = {
      hostWebContents: { isDestroyed: () => false },
      mainFrame: app.frame,
      focusedFrame: app.frame,
      isDestroyed: () => false,
      getType: () => "webview",
      sendInputEvent: vi.fn((input: Electron.KeyboardInputEvent) => app.dispatchFromInput(input)),
    };
    vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
      guest as unknown as Electron.WebContents,
    );

    yield* Effect.all([runEditCommand("undo", "darwin"), runEditCommand("undo", "darwin")], {
      concurrency: "unbounded",
    });

    assert.equal(canvasSteps, 2);
    assert.equal(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls.length, 0);
  }),
);

it.effect("falls back to native once if an app frame rejects script execution", () =>
  Effect.gen(function* () {
    const sandboxedFrame = {
      detached: false,
      executeJavaScript: vi.fn(async () => {
        throw new Error("Scripts disabled");
      }),
    };
    const host = {
      mainFrame: {},
      focusedFrame: sandboxedFrame,
      isDestroyed: () => false,
      getType: () => "window",
      sendInputEvent: vi.fn(),
    };
    vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
      host as unknown as Electron.WebContents,
    );

    yield* runEditCommand("undo", "darwin");

    assert.equal(host.sendInputEvent.mock.calls.length, 0);
    assert.deepEqual(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls, [["undo:"]]);
  }),
);
