import { assert, describe, it } from "@effect/vitest";

import { createFloatingPointerBridge } from "./FloatingPointerBridge.ts";
import { openFloatingSurfaceWindow } from "./FloatingSurfaceWindow.ts";

/**
 * The meetings package hands the host a config with no preload, and the floating renderer needs one
 * to report pointer entry. These cases hold the two halves that make the report work: the preload
 * reaches only the composed window, and registration ends with the window.
 */
const meetingOptions = () =>
  ({
    width: 320,
    height: 44,
    show: false as const,
    webPreferences: {
      devTools: false as const,
      nodeIntegration: false as const,
      contextIsolation: true as const,
      sandbox: true as const,
      webSecurity: true as const,
      focusOnNavigation: false as const,
    },
  }) as const;

const overlay = (id: number) => {
  const state = { destroyed: false, closed: undefined as (() => void) | undefined };
  const calls: Array<[boolean, { forward: boolean }]> = [];
  return {
    state,
    calls,
    window: {
      id,
      isDestroyed: () => state.destroyed,
      setIgnoreMouseEvents: (ignore: boolean, options: { forward: boolean }) => {
        calls.push([ignore, options]);
      },
      once: (_event: "closed", listener: () => void) => {
        state.closed = listener;
      },
    },
  };
};

describe("floating surface window", () => {
  it("adds only the pointer preload and keeps the meetings window options intact", () => {
    let seen: unknown;
    const target = overlay(3);
    openFloatingSurfaceWindow(
      {
        preload: "/bundle/floating-pointer-preload.cjs",
        pointer: createFloatingPointerBridge({ windowForWebContents: () => target.window }),
        createWindow: (config: ReturnType<typeof meetingOptions>) => {
          seen = config;
          return target.window;
        },
      },
      meetingOptions(),
    );

    assert.deepEqual(seen, {
      ...meetingOptions(),
      webPreferences: {
        ...meetingOptions().webPreferences,
        preload: "/bundle/floating-pointer-preload.cjs",
      },
    });
  });

  it("stops treating the window as an overlay once it closes", () => {
    const target = overlay(11);
    const bridge = createFloatingPointerBridge({ windowForWebContents: () => target.window });
    openFloatingSurfaceWindow(
      {
        preload: "/bundle/floating-pointer-preload.cjs",
        pointer: bridge,
        createWindow: () => target.window,
      },
      meetingOptions(),
    );

    assert.isTrue(bridge.report(1, true), "an open window is an overlay");
    target.state.closed?.();
    assert.isFalse(bridge.report(1, false), "a closed window is no longer an overlay");
    // Only the call made while it existed: after close the bridge refuses instead of flipping a
    // window it no longer owns.
    assert.deepEqual(target.calls, [[false, { forward: true }]]);
  });

  it("does not leave a window registered when it closed before the preload loaded", () => {
    const target = overlay(12);
    target.state.destroyed = true;
    const bridge = createFloatingPointerBridge({ windowForWebContents: () => target.window });
    openFloatingSurfaceWindow(
      {
        preload: "/bundle/floating-pointer-preload.cjs",
        pointer: bridge,
        createWindow: () => target.window,
      },
      meetingOptions(),
    );

    assert.isFalse(bridge.report(1, true));
    target.state.destroyed = false;
    // A later window can reuse the id; it must not inherit this one's registration.
    assert.isFalse(bridge.report(1, true));
  });
});
