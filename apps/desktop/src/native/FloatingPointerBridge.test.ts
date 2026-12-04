import { assert, describe, it } from "@effect/vitest";

import {
  FLOATING_POINTER_HOVER_CHANNEL,
  FLOATING_SURFACE_DRAG_CHANNEL,
  createFloatingPointerBridge,
  installFloatingPointerBridge,
} from "./FloatingPointerBridge.ts";

const windowFor = (
  id: number,
  calls: Array<[boolean, { forward: boolean }]>,
  destroyed = false,
) => ({
  id,
  isDestroyed: () => destroyed,
  setIgnoreMouseEvents: (ignore: boolean, options: { forward: boolean }) => {
    calls.push([ignore, options]);
  },
});

describe("floating pointer bridge", () => {
  // A transparent overlay must stop being click-through the instant the pointer is over its card,
  // instead of up to one poll tick later (Steve: X / Join / Take notes could not be clicked).
  it("makes a registered overlay clickable on enter and click-through on leave", () => {
    const calls: Array<[boolean, { forward: boolean }]> = [];
    const window = windowFor(7, calls);
    const bridge = createFloatingPointerBridge({ windowForWebContents: () => window });
    bridge.register(window);

    assert.isTrue(bridge.report(1, true));
    assert.isTrue(bridge.report(1, false));
    assert.deepEqual(calls, [
      [false, { forward: true }],
      [true, { forward: true }],
    ]);
  });

  it("refuses a window that never registered, so a renderer cannot make itself click-through", () => {
    const calls: Array<[boolean, { forward: boolean }]> = [];
    const window = windowFor(9, calls);
    const bridge = createFloatingPointerBridge({ windowForWebContents: () => window });
    assert.isFalse(bridge.report(1, true));
    assert.deepEqual(calls, []);
  });

  it("stops applying once the overlay unregisters, and ignores destroyed windows", () => {
    const calls: Array<[boolean, { forward: boolean }]> = [];
    const window = windowFor(3, calls);
    const bridge = createFloatingPointerBridge({ windowForWebContents: () => window });
    const unregister = bridge.register(window);
    unregister();
    assert.isFalse(bridge.report(1, true));

    const destroyedCalls: Array<[boolean, { forward: boolean }]> = [];
    const destroyed = windowFor(4, destroyedCalls, true);
    const second = createFloatingPointerBridge({ windowForWebContents: () => destroyed });
    second.register(destroyed);
    assert.isFalse(second.report(1, true));
    assert.deepEqual(destroyedCalls, []);
  });

  it("ignores a sender with no window at all", () => {
    const bridge = createFloatingPointerBridge({ windowForWebContents: () => null });
    assert.isFalse(bridge.report(42, true));
  });
});

describe("installFloatingPointerBridge", () => {
  it("applies a boolean report from a registered overlay and ignores anything else", () => {
    const calls: Array<[boolean, { forward: boolean }]> = [];
    const emitted: Array<[string, unknown]> = [];
    const window = {
      ...windowFor(11, calls),
      emit: (event: string, ...args: unknown[]) => {
        emitted.push([event, args[0]]);
        return true;
      },
    };
    type Listener = (event: { sender: { id: number } }, payload: unknown) => void;
    const listeners = new Map<string, Listener>();
    const bridge = installFloatingPointerBridge({
      ipcMain: {
        on: (channel, next) => {
          listeners.set(channel, next);
        },
      },
      windowForWebContents: () => window,
    });
    const deliver = listeners.get(FLOATING_POINTER_HOVER_CHANNEL)!;
    const deliverDrag = listeners.get(FLOATING_SURFACE_DRAG_CHANNEL)!;
    assert.isFunction(deliver);
    assert.isFunction(deliverDrag);
    bridge.register(window);

    deliver({ sender: { id: 4 } }, true);
    deliver({ sender: { id: 4 } }, "not a boolean");
    deliver({ sender: { id: 4 } }, false);
    deliverDrag({ sender: { id: 4 } }, { phase: "start", dx: 5, dy: -3 });
    deliverDrag({ sender: { id: 4 } }, { phase: "bogus", dx: 1, dy: 2 });
    deliverDrag({ sender: { id: 4 } }, { phase: "move", dx: Number.NaN, dy: 2 });
    deliverDrag({ sender: { id: 4 } }, { phase: "end", dx: 0, dy: 0 });

    assert.deepEqual(calls, [
      [false, { forward: true }],
      [true, { forward: true }],
    ]);
    assert.deepEqual(emitted, [
      ["floating-hover", true],
      ["floating-hover", false],
      ["floating-drag", { phase: "start", dx: 5, dy: -3 }],
      ["floating-drag", { phase: "end", dx: 0, dy: 0 }],
    ]);
  });

  it("ignores hover-leave click-through flips from press until release", () => {
    const calls: Array<[boolean, { forward: boolean }]> = [];
    const emitted: Array<[string, unknown]> = [];
    const window = {
      ...windowFor(19, calls),
      emit: (event: string, ...args: unknown[]) => {
        emitted.push([event, args[0]]);
        return true;
      },
    };
    const bridge = createFloatingPointerBridge({ windowForWebContents: () => window });
    bridge.register(window);

    assert.isTrue(bridge.report(1, true));
    assert.isTrue(bridge.reportDrag(1, { phase: "press", dx: 0, dy: 0 }));
    assert.isTrue(bridge.report(1, false));
    assert.isTrue(bridge.reportDrag(1, { phase: "end", dx: 0, dy: 0 }));
    assert.isTrue(bridge.report(1, false));

    assert.deepEqual(calls, [
      [false, { forward: true }],
      [true, { forward: true }],
    ]);
    assert.deepEqual(emitted, [
      ["floating-hover", true],
      ["floating-drag", { phase: "press", dx: 0, dy: 0 }],
      ["floating-drag", { phase: "end", dx: 0, dy: 0 }],
      ["floating-hover", false],
    ]);
  });
});
