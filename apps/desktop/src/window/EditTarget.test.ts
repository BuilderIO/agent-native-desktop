import * as NodeEvents from "node:events";
import * as NodeVM from "node:vm";

import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Electron from "electron";
import { beforeEach, vi } from "vite-plus/test";

import { runEditCommand, trackEditTarget } from "./EditTarget.ts";

vi.mock("electron", () => ({
  app: { on: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  webContents: { getAllWebContents: vi.fn(() => []), getFocusedWebContents: vi.fn() },
  Menu: { sendActionToFirstResponder: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

interface FakeKeyboardEvent extends Event {
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly which: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

function makeAppFrameWindow(onKeyDown: (event: FakeKeyboardEvent) => void) {
  const activeElement = new EventTarget();
  const seenEvents: Array<{
    type: string;
    key: string;
    code: string;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
  }> = [];

  class FakeKeyboardEventCtor extends Event {
    readonly key: string;
    readonly code: string;
    readonly keyCode: number;
    readonly which: number;
    readonly metaKey: boolean;
    readonly ctrlKey: boolean;
    readonly shiftKey: boolean;
    readonly altKey: boolean;
    constructor(type: string, init: Record<string, unknown> = {}) {
      super(type, {
        bubbles: Boolean(init["bubbles"]),
        cancelable: Boolean(init["cancelable"]),
        composed: Boolean(init["composed"]),
      });
      this.key = String(init["key"] ?? "");
      this.code = String(init["code"] ?? "");
      this.keyCode = Number(init["keyCode"] ?? 0);
      this.which = Number(init["which"] ?? 0);
      this.metaKey = Boolean(init["metaKey"]);
      this.ctrlKey = Boolean(init["ctrlKey"]);
      this.shiftKey = Boolean(init["shiftKey"]);
      this.altKey = Boolean(init["altKey"]);
    }
  }

  activeElement.addEventListener("keydown", (event) => {
    const keyEvent = event as FakeKeyboardEvent;
    seenEvents.push({
      type: keyEvent.type,
      key: keyEvent.key,
      code: keyEvent.code,
      metaKey: keyEvent.metaKey,
      ctrlKey: keyEvent.ctrlKey,
      shiftKey: keyEvent.shiftKey,
    });
    onKeyDown(keyEvent);
  });
  activeElement.addEventListener("keyup", (event) => {
    const keyEvent = event as FakeKeyboardEvent;
    seenEvents.push({
      type: keyEvent.type,
      key: keyEvent.key,
      code: keyEvent.code,
      metaKey: keyEvent.metaKey,
      ctrlKey: keyEvent.ctrlKey,
      shiftKey: keyEvent.shiftKey,
    });
  });

  const win = {
    document: { activeElement, body: activeElement },
    KeyboardEvent: FakeKeyboardEventCtor,
  } as Record<string, unknown>;
  win["window"] = win;
  const context = NodeVM.createContext(win);

  const executeJavaScript = vi.fn(async (script: string) => NodeVM.runInContext(script, context));
  return {
    frame: { detached: false, executeJavaScript },
    executeJavaScript,
    seenEvents,
  };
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
      const mouseCall = host.on.mock.calls.find(([event]) => event === "before-mouse-event");
      mouseCall![1]({}, { type: "mouseDown" });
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
  "keeps native behaviour for dialogs, chat, and Desktop text fields without dispatching app keys",
  () =>
    Effect.gen(function* () {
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

      const mainFrame = { detached: false, executeJavaScript: vi.fn() };
      const host = {
        mainFrame,
        focusedFrame: mainFrame,
        isDestroyed: () => false,
        getType: () => "window",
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
      assert.equal(mainFrame.executeJavaScript.mock.calls.length, 0);
      assert.deepEqual(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls, [
        ["undo:"],
        ["redo:"],
        ["selectAll:"],
      ]);

      yield* runEditCommand("undo", "linux");
      assert.equal(host.undo.mock.calls.length, 1);
    }),
);

it.effect.each([
  {
    command: "undo" as const,
    platform: "darwin",
    key: "z",
    code: "KeyZ",
    metaKey: true,
    ctrlKey: false,
    shiftKey: false,
  },
  {
    command: "redo" as const,
    platform: "darwin",
    key: "z",
    code: "KeyZ",
    metaKey: true,
    ctrlKey: false,
    shiftKey: true,
  },
  {
    command: "selectAll" as const,
    platform: "darwin",
    key: "a",
    code: "KeyA",
    metaKey: true,
    ctrlKey: false,
    shiftKey: false,
  },
  {
    command: "undo" as const,
    platform: "linux",
    key: "z",
    code: "KeyZ",
    metaKey: false,
    ctrlKey: true,
    shiftKey: false,
  },
  {
    command: "redo" as const,
    platform: "linux",
    key: "Z",
    code: "KeyZ",
    metaKey: false,
    ctrlKey: true,
    shiftKey: true,
  },
  {
    command: "selectAll" as const,
    platform: "win32",
    key: "a",
    code: "KeyA",
    metaKey: false,
    ctrlKey: true,
    shiftKey: false,
  },
])(
  "delivers $command once to a canvas app on $platform without running native fallback",
  ({ command, platform, key, code, metaKey, ctrlKey, shiftKey }) =>
    Effect.gen(function* () {
      let canvasSteps = 0;
      const app = makeAppFrameWindow((event) => {
        canvasSteps += 1;
        event.preventDefault();
      });
      const host = {
        mainFrame: {},
        focusedFrame: app.frame,
        isDestroyed: () => false,
        getType: () => "window",
        undo: vi.fn(),
        redo: vi.fn(),
        selectAll: vi.fn(),
      };
      vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
        host as unknown as Electron.WebContents,
      );

      yield* runEditCommand(command, platform);

      assert.equal(canvasSteps, 1);
      assert.deepEqual(app.seenEvents, [
        { type: "keydown", key, code, metaKey, ctrlKey, shiftKey },
        { type: "keyup", key, code, metaKey, ctrlKey, shiftKey },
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
        sawKeydown += 1;
      });
      const host = {
        mainFrame: {},
        focusedFrame: app.frame,
        isDestroyed: () => false,
        getType: () => "window",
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

it.effect(
  "distinguishes keyboard menu Return and AXPress from real Cmd+Z using before-input-event",
  () =>
    Effect.gen(function* () {
      let canvasSteps = 0;
      const app = makeAppFrameWindow((event) => {
        canvasSteps += 1;
        event.preventDefault();
      });
      const host = Object.assign(new NodeEvents.EventEmitter(), {
        mainFrame: {},
        focusedFrame: app.frame,
        isDestroyed: () => false,
        getType: () => "window",
      });
      const contents = host as unknown as Electron.WebContents;
      trackEditTarget(contents, contents);
      vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(contents);

      // macOS keyboard menu Return / VoiceOver AXPress reports triggeredByAccelerator=true
      // without a matching before-input-event -> must still dispatch to the canvas app.
      yield* runEditCommand("undo", "darwin", { triggeredByAccelerator: true });
      assert.equal(canvasSteps, 1);
      assert.equal(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls.length, 0);

      // Real Cmd+Z with a 600 ms pause before the menu fallback still counts as a real key -> native only.
      let nowMs = 10_000;
      using _now = vi.spyOn(performance, "now").mockImplementation(() => nowMs);
      const emitCmdZ = () =>
        host.emit(
          "before-input-event",
          {},
          {
            type: "keyDown",
            key: "z",
            code: "KeyZ",
            meta: true,
            control: false,
            shift: false,
            alt: false,
            isComposing: false,
          },
        );

      emitCmdZ();
      nowMs += 600;
      yield* runEditCommand("undo", "darwin", { triggeredByAccelerator: true });
      assert.equal(canvasSteps, 1);
      assert.deepEqual(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls, [["undo:"]]);

      // Two keydowns (e.g. held Cmd+Z key repeat) followed by two menu calls -> native only twice.
      vi.mocked(Electron.Menu.sendActionToFirstResponder).mockClear();
      emitCmdZ();
      nowMs += 30;
      emitCmdZ();
      nowMs += 30;
      yield* runEditCommand("undo", "darwin", { triggeredByAccelerator: true });
      yield* runEditCommand("undo", "darwin", { triggeredByAccelerator: true });
      assert.equal(canvasSteps, 1);
      assert.deepEqual(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls, [
        ["undo:"],
        ["undo:"],
      ]);

      // Once both recorded keys are consumed, the next keyboard menu call dispatches to the app.
      yield* runEditCommand("undo", "darwin", { triggeredByAccelerator: true });
      assert.equal(canvasSteps, 2);

      // A mouse click right after a handled real Cmd+Z still reaches the app.
      emitCmdZ();
      yield* runEditCommand("undo", "darwin", { triggeredByAccelerator: false });
      assert.equal(canvasSteps, 3);

      // An unconsumed key older than 1,000 ms expires and does not swallow a later keyboard menu call.
      nowMs += 1_100;
      yield* runEditCommand("undo", "darwin", { triggeredByAccelerator: true });
      assert.equal(canvasSteps, 4);
    }),
);

it.effect(
  "walks open shadowRoot.activeElement so a field inside a web component gets the key",
  () =>
    Effect.gen(function* () {
      const outerHost = new EventTarget();
      const innerHost = new EventTarget();
      const innerField = new EventTarget();
      Object.assign(outerHost, { shadowRoot: { activeElement: innerHost } });
      Object.assign(innerHost, { shadowRoot: { activeElement: innerField } });

      const hits: string[] = [];
      outerHost.addEventListener("keydown", () => hits.push("outer"));
      innerHost.addEventListener("keydown", () => hits.push("inner-host"));
      let preventNext = true;
      innerField.addEventListener("keydown", (event) => {
        hits.push("inner-field");
        if (preventNext) event.preventDefault();
      });

      class FakeKeyboardEventCtor extends Event {
        readonly key: string;
        readonly code: string;
        readonly metaKey: boolean;
        constructor(type: string, init: Record<string, unknown> = {}) {
          super(type, {
            bubbles: Boolean(init["bubbles"]),
            cancelable: Boolean(init["cancelable"]),
            composed: Boolean(init["composed"]),
          });
          this.key = String(init["key"] ?? "");
          this.code = String(init["code"] ?? "");
          this.metaKey = Boolean(init["metaKey"]);
        }
      }

      const win = {
        document: { activeElement: outerHost, body: outerHost },
        KeyboardEvent: FakeKeyboardEventCtor,
      } as Record<string, unknown>;
      win["window"] = win;
      const context = NodeVM.createContext(win);
      const frame = {
        detached: false,
        executeJavaScript: vi.fn(async (script: string) => NodeVM.runInContext(script, context)),
      };
      const host = {
        mainFrame: {},
        focusedFrame: frame,
        isDestroyed: () => false,
        getType: () => "window",
      };
      vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
        host as unknown as Electron.WebContents,
      );

      yield* runEditCommand("undo", "darwin");
      assert.deepEqual(hits, ["inner-field"]);
      assert.equal(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls.length, 0);

      preventNext = false;
      yield* runEditCommand("undo", "darwin");
      assert.deepEqual(hits, ["inner-field", "inner-field"]);
      assert.deepEqual(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls, [["undo:"]]);
    }),
);

it.effect("leaves Cut, Copy, and Paste unchanged even when an app frame has focus", () =>
  Effect.gen(function* () {
    const app = makeAppFrameWindow((event) => event.preventDefault());
    const host = {
      mainFrame: {},
      focusedFrame: app.frame,
      isDestroyed: () => false,
      getType: () => "window",
    };
    vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
      host as unknown as Electron.WebContents,
    );

    yield* runEditCommand("cut", "darwin");
    yield* runEditCommand("copy", "darwin");
    yield* runEditCommand("paste", "darwin");

    assert.equal(app.executeJavaScript.mock.calls.length, 0);
    assert.deepEqual(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls, [
      ["cut:"],
      ["copy:"],
      ["paste:"],
    ]);
  }),
);

it.effect("supports <webview> apps and serializes rapid clicks", () =>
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
    };
    vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
      guest as unknown as Electron.WebContents,
    );

    yield* Effect.all(
      [
        runEditCommand("undo", "darwin"),
        runEditCommand("undo", "darwin"),
        runEditCommand("undo", "darwin"),
      ],
      { concurrency: "unbounded" },
    );

    assert.equal(canvasSteps, 3);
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
    };
    vi.mocked(Electron.webContents.getFocusedWebContents).mockReturnValue(
      host as unknown as Electron.WebContents,
    );

    yield* runEditCommand("undo", "darwin");

    assert.deepEqual(vi.mocked(Electron.Menu.sendActionToFirstResponder).mock.calls, [["undo:"]]);
  }),
);
