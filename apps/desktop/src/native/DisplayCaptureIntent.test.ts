import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const { fromFrame } = vi.hoisted(() => ({ fromFrame: vi.fn() }));
vi.mock("electron", () => ({ webContents: { fromFrame } }));

import {
  consumeDisplayCaptureIntent,
  prepareDisplayCaptureIntent,
} from "./DisplayCaptureIntent.ts";

describe("display capture intent", () => {
  afterEach(() => {
    vi.useRealTimers();
    fromFrame.mockReset();
  });

  it("is single use and expires without turning an explicit monitor request into a chooser", () => {
    vi.useFakeTimers();
    const contents = {
      mainFrame: null as unknown,
      isDestroyed: () => false,
      on: vi.fn(),
      off: vi.fn(),
    };
    const frame = {
      isDestroyed: () => false,
      get top() {
        return frame;
      },
    };
    contents.mainFrame = frame;
    fromFrame.mockReturnValue(contents);
    const intent = {
      surface: "monitor" as const,
      expiresAt: Number.MAX_SAFE_INTEGER,
      displayId: "1",
    };
    prepareDisplayCaptureIntent(frame as never, intent);
    vi.advanceTimersByTime(2_001);
    expect(consumeDisplayCaptureIntent(frame as never)?.expired).toBe(true);
    expect(consumeDisplayCaptureIntent(frame as never)).toBeUndefined();
  });

  it("clears a pending intent on a same-URL main-frame navigation", () => {
    const contents = {
      mainFrame: null as unknown,
      isDestroyed: () => false,
      on: vi.fn(),
      off: vi.fn(),
    };
    const frame = {
      isDestroyed: () => false,
      get top() {
        return frame;
      },
    };
    contents.mainFrame = frame;
    fromFrame.mockReturnValue(contents);
    prepareDisplayCaptureIntent(frame as never, {
      surface: "monitor",
      expiresAt: Number.MAX_SAFE_INTEGER,
    });
    const listener = contents.on.mock.calls[0]?.[1] as ((...args: unknown[]) => void) | undefined;
    listener?.({}, "https://labs.agent-native.com/clips/record", false, true);
    expect(consumeDisplayCaptureIntent(frame as never)).toBeUndefined();
    expect(contents.off).toHaveBeenCalled();
  });
});
