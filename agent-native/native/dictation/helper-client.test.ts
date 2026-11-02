import type * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";

import { expect, it, vi } from "vitest";

import { NativeExtensionHelper } from "./helper-client.ts";

class FakeChild extends NodeEvents.EventEmitter {
  stdin = new NodeStream.PassThrough();
  stdout = new NodeStream.PassThrough();
  stderr = new NodeStream.PassThrough();
  requests: Array<Record<string, unknown>> = [];
  constructor() {
    super();
    this.stdin.on("data", (chunk: Buffer) => this.requests.push(JSON.parse(chunk.toString())));
  }
  kill = vi.fn(() => {
    this.emit("exit", 1);
    return true;
  });
  respond(index: number, result: unknown) {
    const request = this.requests[index];
    this.stdout.write(JSON.stringify({ uuid: request?.uuid, result }) + "\n");
  }
  asChild(): NodeChildProcess.ChildProcessWithoutNullStreams {
    return this as unknown as NodeChildProcess.ChildProcessWithoutNullStreams;
  }
}

it("frames fragmented responses and events, times out and restarts the helper", async () => {
  const children: FakeChild[] = [];
  const helper = new NativeExtensionHelper("unused", {
    timeoutMs: 30,
    backoffMs: 5,
    spawn: () => {
      const child = new FakeChild();
      children.push(child);
      return child.asChild();
    },
  });
  const events = vi.fn();
  const shortcut = vi.fn();
  helper.on("hotkeyDown", events);
  helper.on("shortcut", shortcut);
  helper.start();
  const first = children[0];
  expect(first?.requests[0]?.command).toBe("isReady");
  const ready = NodeEvents.once(helper, "state");
  first?.respond(0, true);
  await ready;
  expect(helper.state).toBe("ready");
  const pending = helper.request("paste", { text: "hello\nworld" });
  expect(first?.requests[1]).toMatchObject({
    command: "paste",
    text: "hello\nworld",
  });
  const response = Buffer.from(
    JSON.stringify({ uuid: first?.requests[1]?.uuid, result: "é" }) + "\n",
  );
  first?.stdout.write(response.subarray(0, response.length - 2));
  first?.stdout.write(response.subarray(response.length - 2));
  await expect(pending).resolves.toBe("é");
  first?.stdout.write(JSON.stringify({ event: "hotkeyDown", hotkey: "fn" }) + "\n");
  expect(events).toHaveBeenCalledWith("fn");
  first?.stdout.write(
    JSON.stringify({ event: "shortcut", action: "hands-free", phase: "down" }) + "\n",
  );
  first?.stdout.write(JSON.stringify({ event: "shortcut", action: "other", phase: "down" }) + "\n");
  expect(shortcut).toHaveBeenCalledExactlyOnceWith({
    action: "hands-free",
    phase: "down",
  });
  const timed = helper.request("isReady");
  await expect(timed).rejects.toThrow("timed out");
  expect(helper.state).toBe("unavailable");
  await NodeEvents.once(helper, "state");
  expect(children).toHaveLength(2);
  const second = children[1];
  const readyAgain = NodeEvents.once(helper, "state");
  second?.respond(0, true);
  await readyAgain;
  expect(helper.state).toBe("ready");
  helper.stop();
  expect(helper.state).toBe("stopped");
  await expect(helper.request("isReady")).rejects.toThrow("unavailable");
});

it("allows the screen permission prompt to outlive ordinary helper requests", async () => {
  vi.useFakeTimers();
  try {
    const child = new FakeChild();
    const helper = new NativeExtensionHelper("unused", {
      spawn: () => child.asChild(),
      timeoutMs: 30,
    });
    helper.start();
    const ready = NodeEvents.once(helper, "state");
    child.respond(0, true);
    await ready;
    const pending = helper.request("requestScreenCapture");
    await vi.advanceTimersByTimeAsync(31);
    expect(helper.state).toBe("ready");
    child.respond(1, false);
    await expect(pending).resolves.toBe(false);
    helper.stop();
  } finally {
    vi.useRealTimers();
  }
});

it("rejects pending requests on process exit", async () => {
  const child = new FakeChild();
  const helper = new NativeExtensionHelper("unused", {
    spawn: () => child.asChild(),
    backoffMs: 1000,
  });
  helper.start();
  const ready = NodeEvents.once(helper, "state");
  child.respond(0, true);
  await ready;
  const pending = helper.request("getAccessibilityStatus");
  child.emit("exit", 1);
  await expect(pending).rejects.toThrow("disconnected");
  helper.stop();
});

it("forwards the supported hold chords and rejects unknown native key names", async () => {
  const child = new FakeChild();
  const helper = new NativeExtensionHelper("unused", { spawn: () => child.asChild() });
  helper.start();
  const ready = NodeEvents.once(helper, "state");
  child.respond(0, true);
  await ready;
  const down = vi.fn();
  helper.on("hotkeyDown", down);
  for (const hotkey of ["fn", "control+space", "option+space", "command+q"])
    child.stdout.write(JSON.stringify({ event: "hotkeyDown", hotkey }) + "\n");
  expect(down.mock.calls).toEqual([["fn"], ["control+space"], ["option+space"]]);
  helper.stop();
});
