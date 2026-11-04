import { expect, it, vi } from "vite-plus/test";

const state = { appSelected: false, mode: "fullPage" as "fullPage" | "panel" };
const setMode = vi.fn((mode: "fullPage" | "panel") => {
  state.mode = mode;
});

vi.mock("@agent-native/shell", () => ({
  revealWorkspaceAppChat: () => {
    if (!state.appSelected || state.mode !== "fullPage") return false;
    setMode("panel");
    return true;
  },
}));

const focusEvents: string[] = [];
vi.mock("./desktopSnapShot", () => ({
  dispatchSnapShotComposerFocus: () => focusEvents.push("focus"),
}));

const { revealChatPaneForNewThread } = await import("./revealChatPane");

// The helper defers focus to the next frame; drain the queue synchronously in the unit env.
function flushFrames() {
  const frames: FrameRequestCallback[] = [];
  const frameHost = globalThis as {
    window?: { requestAnimationFrame: typeof requestAnimationFrame };
  };
  frameHost.window = {
    requestAnimationFrame: ((callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    }) as typeof requestAnimationFrame,
  };
  try {
    revealChatPaneForNewThread();
    while (frames.length > 0) frames.shift()!(0);
  } finally {
    delete frameHost.window;
  }
}

it("switches a full-width app to the split layout for a new thread", () => {
  state.appSelected = true;
  state.mode = "fullPage";
  setMode.mockClear();
  focusEvents.length = 0;
  flushFrames();
  expect(setMode).toHaveBeenCalledWith("panel");
  expect(focusEvents).toEqual(["focus"]);
});

it("leaves plain chat and an already-split layout alone", () => {
  state.appSelected = false;
  state.mode = "fullPage";
  setMode.mockClear();
  focusEvents.length = 0;
  flushFrames();
  expect(setMode).not.toHaveBeenCalled();
  expect(focusEvents).toEqual([]);

  state.appSelected = true;
  state.mode = "panel";
  setMode.mockClear();
  flushFrames();
  expect(setMode).not.toHaveBeenCalled();
});
