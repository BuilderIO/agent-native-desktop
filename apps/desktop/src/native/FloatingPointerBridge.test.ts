import { assert, describe, it } from "@effect/vitest";

import {
  FLOATING_POINTER_HOVER_CHANNEL,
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
    const window = windowFor(11, calls);
    type Listener = (event: { sender: { id: number } }, inside: unknown) => void;
    let listener: Listener | null = null;
    const bridge = installFloatingPointerBridge({
      ipcMain: {
        on: (channel, next) => {
          assert.equal(channel, FLOATING_POINTER_HOVER_CHANNEL);
          listener = next;
        },
      },
      windowForWebContents: () => window,
    });
    assert.isNotNull(listener);
    const deliver = listener as unknown as Listener;
    bridge.register(window);

    deliver({ sender: { id: 4 } }, true);
    deliver({ sender: { id: 4 } }, "not a boolean");
    deliver({ sender: { id: 4 } }, false);

    assert.deepEqual(calls, [
      [false, { forward: true }],
      [true, { forward: true }],
    ]);
  });
});
