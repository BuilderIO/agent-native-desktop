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
    pending = "";
    read() {
      const value = this.pending;
      this.pending = "";
      return value || null;
    }
    write(data: string) {
      this.pending += data;
      this.emit("readable");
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
  const isDestroyed = vi.fn(() => false);
  const contents = {
    mainFrame,
    ipc,
    send,
    isDestroyed,
  } as unknown as Electron.WebContents;
  const result = startOpenDawMidi(
    contents,
    page.signal,
    current,
    disconnected,
    child as unknown as Parameters<typeof startOpenDawMidi>[4],
  );
  const connect = () => ipc.emit("opendaw-midi-connected", { senderFrame: mainFrame });
  const consume = () => ipc.emit("opendaw-midi-consumed", { senderFrame: mainFrame });
  return {
    child,
    stdout,
    page,
    current,
    disconnected,
    ipc,
    mainFrame,
    send,
    result,
    isDestroyed,
    connect,
    consume,
  };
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
  stdout.write("ready\n144 60 127\n");
  child.emit("exit", 1);
  expect(await result).toBe(true);
  stdout.end();
  expect(disconnected).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledExactlyOnceWith("opendaw-midi-disconnected");
  expect(ipc.listenerCount("opendaw-midi-connected")).toBe(0);
  expect(ipc.listenerCount("opendaw-midi-consumed")).toBe(0);
});

it.each(["144 123 1234", "144 123 1234\n", "240 1 2\n"])(
  "stops on invalid or oversized input %j",
  async (line) => {
    const { stdout, result, child, disconnected, connect } = start();
    stdout.write("ready\n");
    expect(await result).toBe(true);
    connect();
    stdout.write(line.slice(0, 4));
    stdout.write(line.slice(4));
    expect(child.kill).toHaveBeenCalledTimes(1);
    expect(disconnected).toHaveBeenCalledTimes(1);
  },
);

it("bounds each batch and preserves the final note-off until the main frame acknowledges", async () => {
  const { stdout, ipc, mainFrame, page, send, result, child, connect } = start();
  stdout.write("ready\n" + "144 61 127\n".repeat(128) + "128 61 0\n");
  expect(await result).toBe(true);
  connect();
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

it("holds same-chunk notes until the page connects and allows just one in-flight batch", async () => {
  const { stdout, result, ipc, connect, consume, send, page } = start();
  stdout.write("ready\n144 60 97\n");
  expect(await result).toBe(true);
  consume();
  ipc.emit("opendaw-midi-connected", { senderFrame: {} });
  expect(send).not.toHaveBeenCalled();
  connect();
  expect(send).toHaveBeenCalledExactlyOnceWith("opendaw-midi-message", [[144, 60, 97]]);
  stdout.write("128 60 0\n");
  connect();
  expect(send).toHaveBeenCalledTimes(1);
  consume();
  expect(send).toHaveBeenLastCalledWith("opendaw-midi-message", [[128, 60, 0]]);
  page.abort();
});

it.each(["connected", "consumed"])("disconnects if the page never confirms %s", async (reply) => {
  vi.useFakeTimers();
  const { stdout, result, child, connect, consume, disconnected, send } = start();
  stdout.write("ready\n144 60 127\n");
  expect(await result).toBe(true);
  if (reply === "consumed") connect();
  vi.advanceTimersByTime(1500);
  expect(child.kill).toHaveBeenCalledTimes(1);
  expect(disconnected).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenLastCalledWith("opendaw-midi-disconnected");
  connect();
  consume();
  expect(send).toHaveBeenCalledTimes(reply === "consumed" ? 2 : 1);
});

it("uses one deadline across a backlog, even when individual batches are acknowledged", async () => {
  vi.useFakeTimers();
  const { stdout, result, connect, consume, disconnected } = start();
  stdout.write("ready\n" + "144 61 127\n".repeat(300));
  expect(await result).toBe(true);
  connect();
  vi.advanceTimersByTime(900);
  consume();
  vi.advanceTimersByTime(600);
  expect(disconnected).toHaveBeenCalledTimes(1);
});

it("never sends a batch to a destroyed guest", async () => {
  const { stdout, result, connect, isDestroyed, send, child } = start();
  stdout.write("ready\n");
  expect(await result).toBe(true);
  connect();
  isDestroyed.mockReturnValue(true);
  stdout.write("144 60 127\n");
  expect(child.kill).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});

it("coalesces separately written pitch bends while a busy page acknowledges every 15 ms", async () => {
  vi.useFakeTimers();
  const { stdout, result, connect, consume, send, disconnected, page } = start();
  stdout.write("ready\n");
  expect(await result).toBe(true);
  connect();
  for (let i = 1; i <= 10000; i++) {
    stdout.write(i === 1 ? "144 60 94\n" : i === 10000 ? "128 60 0\n" : "224 1 64\n");
    vi.advanceTimersByTime(1);
    if (i % 15 === 0) consume();
  }
  consume();
  consume();
  expect(disconnected).not.toHaveBeenCalled();
  const notes = send.mock.calls.flatMap(([, batch]) => batch);
  expect(notes).toHaveLength(10000);
  expect(notes[0]).toEqual([144, 60, 94]);
  expect(notes.at(-1)).toEqual([128, 60, 0]);
  page.abort();
});
