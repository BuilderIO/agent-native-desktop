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
