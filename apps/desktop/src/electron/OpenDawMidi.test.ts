import * as NodeEvents from "node:events";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { startOpenDawMidi } from "./OpenDawMidi.ts";

afterEach(() => {
  vi.useRealTimers();
});

function start() {
  const stdout = new (class extends NodeEvents.EventEmitter {
    setEncoding() {
      return this;
    }
    pause() {}
    resume() {}
    write(data: string) {
      this.emit("data", data);
    }
    end() {
      this.emit("end");
    }
  })();
  const child = Object.assign(new NodeEvents.EventEmitter(), {
    stdout,
    kill: vi.fn(),
    exitCode: null,
  });
  const page = new AbortController();
  const disconnected = vi.fn();
  const current = vi.fn(() => true);
  const ipc = new NodeEvents.EventEmitter();
  const mainFrame = {};
  const send = vi.fn();
  const contents = {
    mainFrame,
    ipc,
    send,
    isDestroyed: () => false,
  } as unknown as Electron.WebContents;
  const result = startOpenDawMidi(
    contents,
    page.signal,
    current,
    disconnected,
    child as unknown as Parameters<typeof startOpenDawMidi>[4],
  );
  return { child, stdout, page, current, disconnected, ipc, mainFrame, send, result };
}

it("terminates a helper if the tab is hidden at ready", async () => {
  const { current, stdout, result, child, send } = start();
  current.mockReturnValue(false);
  stdout.write("ready\n144 60 127\n");
  expect(await result).toBe(false);
  expect(child.kill).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});

it("disconnects exactly once when a ready helper exits", async () => {
  const { stdout, result, child, send, disconnected, ipc } = start();
  stdout.write("ready\n");
  expect(await result).toBe(true);
  child.emit("exit", 1);
  stdout.end();
  expect(disconnected).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledExactlyOnceWith("opendaw-midi-disconnected");
  expect(ipc.listenerCount("opendaw-midi-consumed")).toBe(0);
});

it.each(["144 123 1234", "144 123 1234\n", "240 1 2\n"])(
  "stops on invalid or oversized input %j",
  async (line) => {
    const { stdout, result, child, disconnected } = start();
    stdout.write("ready\n");
    expect(await result).toBe(true);
    stdout.write(line.slice(0, 4));
    stdout.write(line.slice(4));
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(disconnected).toHaveBeenCalledTimes(1);
  },
);

it("bounds each batch and preserves the final note-off until the main frame acknowledges", async () => {
  const { stdout, ipc, mainFrame, page, send, result, child } = start();
  stdout.write("ready\n" + "144 61 127\n".repeat(128) + "128 61 0\n");
  expect(await result).toBe(true);
  ipc.emit("opendaw-midi-consumed", { senderFrame: {} });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![1]).toHaveLength(128);
  ipc.emit("opendaw-midi-consumed", { senderFrame: mainFrame });
  expect(send).toHaveBeenLastCalledWith("opendaw-midi-message", [[128, 61, 0]]);
  page.abort();
  expect(send).toHaveBeenCalledTimes(2);
  expect(child.kill).toHaveBeenCalledTimes(1);
});

it("times out a stalled helper", async () => {
  vi.useFakeTimers();
  const { child, result } = start();
  vi.advanceTimersByTime(5000);
  expect(await result).toBe(false);
  expect(child.kill).toHaveBeenCalledTimes(1);
});
