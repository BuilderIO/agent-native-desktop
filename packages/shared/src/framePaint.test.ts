// @effect-diagnostics nodeBuiltinImport:off -- Exercise the serialized guest script without a browser.
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import { framePaintScript } from "./framePaint.ts";

const origin = "t3code-dev://app";
const channel = "artcraft:paint";

function guest(paintedAtLoad: boolean) {
  const parent = { postMessage: vi.fn() };
  let receive!: (event: object) => void;
  let observe!: (list: { getEntriesByName: (name: string) => unknown[] }) => void;
  const disconnect = vi.fn();
  class PerformanceObserver {
    static supportedEntryTypes = ["paint"];
    constructor(callback: typeof observe) {
      observe = callback;
    }
    observe() {}
    disconnect = disconnect;
  }
  const script = framePaintScript(origin);
  NodeVM.runInNewContext(script.slice("<script>".length, -"</script>".length), {
    PerformanceObserver,
    performance: { getEntriesByName: () => (paintedAtLoad ? [{}] : []) },
    window: {
      parent,
      addEventListener: (name: string, fn: typeof receive) => {
        if (name === "message") receive = fn;
      },
    },
  });
  const hello = (id: string, overrides = {}) =>
    receive({ source: parent, origin, data: { channel, action: "hello", id }, ...overrides });
  const paint = (name: string) => observe({ getEntriesByName: (n) => (n === name ? [{}] : []) });
  return { hello, paint, disconnect, reply: parent.postMessage };
}

it("answers a hello as painted only after the guest's first contentful paint", () => {
  const frame = guest(false);
  frame.hello("a");
  frame.hello("b", { origin: "https://elsewhere.test" });
  frame.hello("c", { source: {} });
  expect(frame.reply.mock.calls).toEqual([[{ channel, action: "pending", id: "a" }, origin]]);
  frame.paint("first-paint");
  expect(frame.reply).toHaveBeenCalledTimes(1);
  frame.paint("first-contentful-paint");
  expect(frame.reply).toHaveBeenLastCalledWith({ channel, action: "painted", id: "a" }, origin);
  expect(frame.disconnect).toHaveBeenCalledOnce();
  frame.hello("d");
  expect(frame.reply).toHaveBeenLastCalledWith({ channel, action: "painted", id: "d" }, origin);
});

it("answers at once when the guest painted before the hello", () => {
  const frame = guest(true);
  frame.hello("a");
  expect(frame.reply.mock.calls).toEqual([[{ channel, action: "painted", id: "a" }, origin]]);
});

function browser() {
  vi.useFakeTimers();
  const listeners = new Set<(event: object) => void>();
  vi.stubGlobal("window", {
    addEventListener: (_: string, fn: (event: object) => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: (event: object) => void) => listeners.delete(fn),
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  // @effect-diagnostics-next-line globalTimers:off -- The browser stub schedules a frame with a fake timer.
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => globalThis.setTimeout(fn, 0));
  vi.stubGlobal("crypto", { randomUUID: () => "id-1" });
  const guest = { postMessage: vi.fn() };
  const frame = { contentWindow: guest } as unknown as HTMLIFrameElement;
  const answer = (action: string) =>
    [...listeners].forEach((fn) =>
      fn({ source: guest, origin, data: { channel, action, id: "id-1" } }),
    );
  return { frame, answer, listeners };
}

it("never reports a silent guest or a null origin as verified", async () => {
  const { onFramePainted } = await import("./framePaint.ts");
  const { frame } = browser();
  try {
    const silent = vi.fn();
    onFramePainted(frame, origin, silent);
    vi.advanceTimersByTime(2100);
    expect(silent).toHaveBeenCalledExactlyOnceWith(false);
    const opaque = vi.fn();
    onFramePainted(frame, "null", opaque);
    vi.advanceTimersByTime(10);
    expect(opaque).toHaveBeenCalledExactlyOnceWith(false);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("reports verified only from the guest's own painted answer, and stops when cancelled", async () => {
  const { onFramePainted } = await import("./framePaint.ts");
  const { frame, answer, listeners } = browser();
  try {
    const painted = vi.fn();
    onFramePainted(frame, origin, painted);
    answer("painted");
    expect(painted).toHaveBeenCalledExactlyOnceWith(true);

    const superseded = vi.fn();
    const cancel = onFramePainted(frame, origin, superseded)!;
    cancel();
    answer("painted");
    vi.advanceTimersByTime(20_000);
    expect(superseded).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
