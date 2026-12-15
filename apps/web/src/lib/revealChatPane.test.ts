import { expect, it, vi } from "vite-plus/test";

const state = { appSelected: false, mode: "fullPage" as "fullPage" | "panel" };
const focusDispatches: string[] = [];

vi.mock("@agent-native/shell", () => ({
  hideWorkspaceApp: () => {
    state.appSelected = false;
  },
  revealWorkspaceAppChat: () => {
    if (!state.appSelected || state.mode !== "fullPage") return false;
    state.mode = "panel";
    return true;
  },
}));

vi.mock("./desktopSnapShot", () => ({
  dispatchSnapShotComposerFocus: () => focusDispatches.push("focus"),
}));

const { focusComposerOnceVisible } = await import("./focusComposerOnceVisible");
const { revealChatPaneForNewThread, revealPlainChat } = await import("./revealChatPane");

type FakeTimers = { frames: (() => void)[] };

const pristinePush = Array.prototype.push;

function installWindow(composerFocusAfterDispatch: number | null): FakeTimers {
  const frames: (() => void)[] = [];
  const host = globalThis as unknown as {
    window?: { setTimeout: (callback: () => void, ms?: number) => number };
    document?: { activeElement: unknown };
    Element?: { prototype: object };
    __composer: { closest: (selector: string) => object | null };
  };
  host.window = {
    setTimeout: ((callback: () => void) => {
      frames.push(callback);
      return frames.length;
    }) as unknown as typeof setTimeout,
  };
  // A minimal stand-in for the DOM element the helper checks with `instanceof`.
  const FakeElement = function FakeElement() {
    return undefined;
  } as unknown as { prototype: object };
  host.Element = FakeElement as unknown as { prototype: object };
  const composer = {
    closest: (selector: string) => (selector === ".chat-composer-lane" ? {} : null),
  };
  Object.setPrototypeOf(composer, FakeElement.prototype);
  host.__composer = composer;
  host.document = { activeElement: null };
  focusDispatches.length = 0;
  let dispatches = 0;
  focusDispatches.push = (...items: string[]) => {
    dispatches += 1;
    if (composerFocusAfterDispatch !== null && dispatches >= composerFocusAfterDispatch) {
      host.document!.activeElement = composer;
    }
    return pristinePush.apply(focusDispatches, items);
  };
  return { frames };
}

function drain(timers: FakeTimers) {
  while (timers.frames.length > 0) timers.frames.shift()!();
}

it("reveals the pane and keeps asking for composer focus until it takes it", () => {
  state.appSelected = true;
  state.mode = "fullPage";
  // Focus only lands on the third dispatch, as on the real build where the first ones are dropped.
  const timers = installWindow(3);
  revealChatPaneForNewThread();
  drain(timers);
  expect(state.mode).toBe("panel");
  expect(focusDispatches.length).toBe(3);
});

it("stops retrying when the user leaves the drawing chat", () => {
  const timers = installWindow(null);
  let visible = true;
  focusComposerOnceVisible(() => visible);
  timers.frames.shift()!();
  visible = false;
  drain(timers);
  expect(focusDispatches).toHaveLength(1);
});

it("stops asking once the composer has focus", () => {
  state.appSelected = true;
  state.mode = "fullPage";
  const timers = installWindow(1);
  revealChatPaneForNewThread();
  drain(timers);
  expect(focusDispatches.length).toBe(1);
});

it("does nothing when no app is open, leaving plain chat to its own focus handling", () => {
  state.appSelected = false;
  state.mode = "fullPage";
  const timers = installWindow(1);
  revealChatPaneForNewThread();
  drain(timers);
  expect(focusDispatches.length).toBe(0);
});

it.each(["fullPage", "panel", "plain"] as const)(
  "focuses a full-width plain chat from %s",
  (mode) => {
    state.appSelected = mode !== "plain";
    state.mode = mode === "panel" ? "panel" : "fullPage";
    const timers = installWindow(2);
    revealPlainChat();
    expect(state.appSelected).toBe(false);
    drain(timers);
    expect(focusDispatches).toHaveLength(2);
  },
);
