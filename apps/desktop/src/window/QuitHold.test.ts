import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  isQuitShortcutInput,
  makeQuitShortcutHandler,
  QUIT_DOUBLE_PRESS_MS,
  QUIT_HOLD_DURATION_MS,
} from "./QuitHold.ts";
import type { QuitHoldKeyInput } from "./QuitHold.ts";
import type { QuitConfirmationMode, QuitShortcutHintEvent } from "@t3tools/contracts";

function makeInput(overrides: Partial<QuitHoldKeyInput>): QuitHoldKeyInput {
  return {
    type: "keyDown",
    key: "q",
    code: "KeyQ",
    meta: true,
    control: false,
    alt: false,
    shift: false,
    isAutoRepeat: false,
    ...overrides,
  };
}

function makeHarness(options?: {
  mode?: QuitConfirmationMode;
  platform?: NodeJS.Platform;
  getMode?: () => Promise<QuitConfirmationMode>;
  isBusy?: () => boolean;
}) {
  const notifications: Array<QuitShortcutHintEvent> = [];
  const concealWindow = vi.fn();
  const quit = vi.fn();
  const handler = makeQuitShortcutHandler({
    platform: options?.platform ?? "darwin",
    getMode: options?.getMode ?? (() => Promise.resolve(options?.mode ?? "hold")),
    notify: (event) => notifications.push(event),
    concealWindow,
    quit,
    ...(options?.isBusy ? { isBusy: options.isBusy } : {}),
  });
  const preventDefault = vi.fn();
  const send = async (input: QuitHoldKeyInput) => {
    handler({ preventDefault }, input);
    await Promise.resolve();
    await Promise.resolve();
  };
  const holdFor = async (
    durationMs: number,
    repeatOverrides: Partial<QuitHoldKeyInput> = {},
    intervalMs = 100,
  ) => {
    for (let elapsed = 0; elapsed < durationMs; elapsed += intervalMs) {
      vi.advanceTimersByTime(intervalMs);
      await send(makeInput({ isAutoRepeat: true, ...repeatOverrides }));
    }
  };
  return { notifications, concealWindow, quit, preventDefault, send, holdFor };
}

describe("makeQuitShortcutHandler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("honors direct mode when the key is released before its mode read settles", async () => {
    let resolveMode: ((mode: QuitConfirmationMode) => void) | undefined;
    const harness = makeHarness({
      getMode: () =>
        new Promise((resolve) => {
          resolveMode = resolve;
        }),
    });
    await harness.send(makeInput({}));
    await harness.send(makeInput({ type: "keyUp" }));

    resolveMode?.("direct");
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.quit).toHaveBeenCalledTimes(1);
    expect(harness.notifications).toEqual([]);
  });

  it("does not arm hold mode after a released key's mode read settles", async () => {
    let resolveMode: ((mode: QuitConfirmationMode) => void) | undefined;
    const harness = makeHarness({
      getMode: () =>
        new Promise((resolve) => {
          resolveMode = resolve;
        }),
    });
    await harness.send(makeInput({}));
    await harness.send(makeInput({ type: "keyUp" }));

    resolveMode?.("hold");
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.quit).not.toHaveBeenCalled();
    expect(harness.notifications).toEqual([]);
  });

  it.each(["direct"] as const)(
    "quits on a quick second press without waiting for a pending %s mode read",
    async (mode) => {
      const resolvers: Array<(mode: QuitConfirmationMode) => void> = [];
      const harness = makeHarness({
        getMode: () => new Promise((resolve) => resolvers.push(resolve)),
      });
      await harness.send(makeInput({}));
      await harness.send(makeInput({ type: "keyUp" }));
      vi.advanceTimersByTime(QUIT_DOUBLE_PRESS_MS - 100);
      await harness.send(makeInput({}));

      expect(harness.quit).toHaveBeenCalledTimes(1);
      expect(harness.notifications).toEqual([]);

      await harness.send(makeInput({ type: "keyUp" }));

      resolvers[0]?.(mode);
      await Promise.resolve();
      await Promise.resolve();

      expect(harness.quit).toHaveBeenCalledTimes(1);
      expect(harness.notifications).toEqual([]);
    },
  );

  it("discards a stale mode resolution from a superseded press", async () => {
    const resolvers: Array<(mode: QuitConfirmationMode) => void> = [];
    const harness = makeHarness({
      getMode: () => new Promise((resolve) => resolvers.push(resolve)),
    });
    await harness.send(makeInput({}));
    await harness.send(makeInput({ type: "keyUp" }));
    vi.advanceTimersByTime(QUIT_DOUBLE_PRESS_MS + 100);
    await harness.send(makeInput({}));
    expect(resolvers).toHaveLength(2);

    resolvers[0]?.("direct");
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.quit).not.toHaveBeenCalled();

    resolvers[1]?.("hold");
    await harness.holdFor(QUIT_HOLD_DURATION_MS + 200);
    await harness.send(makeInput({ type: "keyUp" }));
    expect(harness.quit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["й", "KeyQ", true],
    ["q", "KeyA", true],
    ["a", "KeyQ", false],
    ["'", "KeyQ", false],
  ] as const)(
    "holds Ctrl+%s (%s) by its layout letter, then its physical key",
    async (key, code, holds) => {
      const harness = makeHarness({ platform: "linux" });
      await harness.send(makeInput({ key, code, meta: false, control: true }));

      expect(harness.preventDefault).toHaveBeenCalledTimes(holds ? 1 : 0);
      expect(harness.notifications).toEqual(holds ? [{ state: "down", mode: "hold" }] : []);
    },
  );

  it.each(["darwin", "linux"] as const)(
    "ignores %s quit chords when the other primary modifier is held",
    async (platform) => {
      const harness = makeHarness({ platform, mode: "direct" });
      await harness.send(makeInput({ meta: true, control: true }));

      expect(harness.preventDefault).not.toHaveBeenCalled();
      expect(harness.quit).not.toHaveBeenCalled();
      expect(harness.notifications).toEqual([]);
    },
  );

  it("ignores extra Cmd+Q presses while a quit save wait is already in progress", async () => {
    let busy = true;
    const harness = makeHarness({ mode: "hold", isBusy: () => busy });
    await harness.send(makeInput({}));
    await harness.send(makeInput({ type: "keyUp" }));
    await harness.send(makeInput({}));

    expect(harness.preventDefault).toHaveBeenCalledTimes(2);
    expect(harness.quit).not.toHaveBeenCalled();
    expect(harness.concealWindow).not.toHaveBeenCalled();
    expect(harness.notifications).toEqual([]);

    busy = false;
    await harness.send(makeInput({}));
    expect(harness.notifications).toEqual([{ state: "down", mode: "hold" }]);
  });

  it("identifies quit shortcut keys so they do not count as editing input", () => {
    expect(
      isQuitShortcutInput(makeInput({ key: "Meta", code: "MetaLeft", meta: true }), "darwin"),
    ).toBe(true);
    expect(isQuitShortcutInput(makeInput({ key: "q", code: "KeyQ", meta: true }), "darwin")).toBe(
      true,
    );
    expect(isQuitShortcutInput(makeInput({ key: "q", code: "KeyQ", meta: false }), "darwin")).toBe(
      false,
    );
    expect(
      isQuitShortcutInput(makeInput({ key: "q", code: "KeyQ", meta: true, shift: true }), "darwin"),
    ).toBe(false);
    expect(
      isQuitShortcutInput(
        makeInput({ key: "Control", code: "ControlLeft", meta: false, control: true }),
        "linux",
      ),
    ).toBe(true);
    expect(
      isQuitShortcutInput(
        makeInput({ key: "q", code: "KeyQ", meta: false, control: true }),
        "linux",
      ),
    ).toBe(true);
    expect(
      isQuitShortcutInput(
        makeInput({ key: "Meta", code: "MetaLeft", meta: true, control: false }),
        "linux",
      ),
    ).toBe(false);
  });
});
