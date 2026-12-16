import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createWarmVoiceCapture } from "./warm.ts";

const dirs: string[] = [];
const captures: ReturnType<typeof createWarmVoiceCapture>[] = [];
afterEach(async () => {
  await Promise.all(captures.splice(0).map((capture) => capture.dispose().catch(() => {})));
  await Promise.all(dirs.splice(0).map((dir) => NodeFSP.rm(dir, { recursive: true, force: true })));
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function fixture(onLevel?: (level: number) => void, microphoneId?: () => string | undefined) {
  const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "warm-voice-"));
  dirs.push(stateDir);
  const session = {};
  let currentSession = session;
  let sessionError: Error | undefined;
  const identity = vi.fn(async () => ({ session, key: "user" }));
  const request = vi.fn(
    async (
      _method: string,
      _params: Record<string, unknown>,
      _check?: () => void,
    ): Promise<unknown> => undefined,
  );
  const stop = vi.fn(async () => {});
  const createCapture = vi.fn(() => ({ request, stop }));
  const warm = createWarmVoiceCapture({
    executable: "helper",
    stateDir,
    identity,
    currentSession: () => {
      if (sessionError) throw sessionError;
      return currentSession;
    },
    createCapture,
    onError: vi.fn(),
    ...(onLevel ? { onLevel } : {}),
    ...(microphoneId ? { microphoneId } : {}),
  });
  captures.push(warm);
  return {
    warm,
    failSession: () => {
      sessionError = new Error("Session unavailable");
    },
    identity,
    request,
    stop,
    createCapture,
    stateDir,
    session,
    setSession: (value: object) => {
      currentSession = value;
    },
  };
}

it("reuses the capture host but releases the microphone between recordings", async () => {
  const { warm, request, stop, createCapture, stateDir } = await fixture();
  await warm.enable();
  await warm.enable();
  const root = await NodeFSP.realpath(NodePath.join(stateDir, "voice-recordings"));
  expect(request).toHaveBeenCalledWith("capture.voice.arm", { outputRoot: root });
  for (let i = 0; i < 2; i++) {
    await warm.port.request("capture.audio.start", { outputDir: root });
    await warm.port.request("capture.audio.stop", {});
    await warm.port.stop();
  }
  expect(request.mock.calls.filter(([method]) => method === "capture.voice.arm")).toHaveLength(2);
  expect(request.mock.calls.filter(([method]) => method === "capture.voice.disarm")).toHaveLength(
    2,
  );
  expect(createCapture).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  await warm.dispose();
  expect(stop).toHaveBeenCalledOnce();
});

it("keeps device refresh silent and releases the selected microphone after an interrupted press", async () => {
  let device = "before";
  const { warm, request } = await fixture(undefined, () => device);
  await warm.prepare();
  device = "after";
  await warm.prepare();
  expect(request).not.toHaveBeenCalled();
  const arming = deferred<unknown>();
  request.mockImplementationOnce(() => arming.promise);
  const press = warm.mark();
  expect(request).toHaveBeenCalledWith(
    "capture.voice.arm",
    expect.objectContaining({ microphoneId: "after" }),
  );
  const cancel = warm.unmark();
  arming.resolve(undefined);
  await Promise.all([press, cancel]);
  expect(request).toHaveBeenLastCalledWith("capture.voice.disarm", {});
  await warm.prepare();
  expect(request.mock.calls.filter(([method]) => method === "capture.voice.arm")).toHaveLength(1);
});

it("closes the helper when releasing the microphone fails", async () => {
  const { warm, stop, request } = await fixture();
  await warm.prepare();
  await warm.mark();
  request.mockImplementation(async (method) => {
    if (method === "capture.voice.disarm") throw new Error("disarm failed");
  });
  await expect(warm.unmark()).rejects.toThrow("disarm failed");
  expect(stop).toHaveBeenCalledOnce();
});

it("disarms and closes on failed identity validation", async () => {
  const { warm, identity, request, stop } = await fixture();
  await warm.enable();
  identity.mockRejectedValueOnce(new Error("signed out"));
  await expect(warm.port.request("capture.audio.start", {})).rejects.toThrow("signed out");
  expect(request).toHaveBeenCalledWith("capture.voice.disarm", {});
  expect(stop).toHaveBeenCalledOnce();
});

it("preserves the recovery error when stopping a recording fails, even after disposal", async () => {
  const { warm, request } = await fixture();
  await warm.port.request("capture.audio.start", {});
  request.mockImplementation(async (method) => {
    if (method === "capture.voice.stop") throw new Error("disk failure");
  });
  await expect(warm.port.request("capture.audio.stop", {})).rejects.toThrow(
    "retained for recovery",
  );
  expect(request).toHaveBeenLastCalledWith("capture.voice.disarm", {});
  await expect(warm.port.stop()).rejects.toThrow("retained for recovery");
  await warm.dispose();
  await expect(warm.port.stop()).rejects.toThrow("retained for recovery");
});

it("stops a recording when cancelled while start is in flight", async () => {
  const { warm, request } = await fixture();
  const started = deferred<void>();
  const pending = deferred<unknown>();
  request.mockImplementation(async (method) => {
    if (method === "capture.voice.start") {
      started.resolve();
      return pending.promise;
    }
  });
  const start = warm.port.request("capture.audio.start", {});
  await started.promise;
  await warm.port.stop();
  expect(request).toHaveBeenCalledWith("capture.voice.stop", {});
  pending.resolve(undefined);
  await start;
});

it("does not arm after disposal during initial identity", async () => {
  const { warm, identity, createCapture } = await fixture();
  const pending = deferred<{ session: object; key: string }>();
  identity.mockReturnValueOnce(pending.promise);
  const enabling = warm.enable();
  await warm.dispose();
  pending.resolve({ session: {}, key: "user" });
  await expect(enabling).rejects.toThrow();
  expect(createCapture).not.toHaveBeenCalled();
});

it("closes a host disposed while arm is in flight", async () => {
  const { warm, request, stop } = await fixture();
  const armed = deferred<void>();
  const pending = deferred<unknown>();
  request.mockImplementation(async (method) => {
    if (method === "capture.voice.arm") {
      armed.resolve();
      return pending.promise;
    }
  });
  const enabling = warm.enable();
  await armed.promise;
  await warm.dispose();
  pending.resolve(undefined);
  await expect(enabling).rejects.toThrow();
  expect(stop).toHaveBeenCalledOnce();
});

it("does not close a replacement host when an old identity check finishes late", async () => {
  const { warm, identity, stop, session } = await fixture();
  await warm.enable();
  const stale = deferred<{ session: object; key: string }>();
  const failed = deferred<{ session: object; key: string }>();
  identity.mockReturnValueOnce(stale.promise).mockReturnValueOnce(failed.promise);
  const first = warm.enable();
  const second = warm.enable();
  const secondOutcome = second.catch(() => {});
  failed.reject(new Error("signed out"));
  await secondOutcome;
  await warm.enable();
  expect(stop).toHaveBeenCalledTimes(1);
  const firstOutcome = first.catch(() => {});
  stale.resolve({ session, key: "user" });
  await firstOutcome;
  expect(stop).toHaveBeenCalledTimes(1);
});

it("marks on the authenticated host without another identity lookup", async () => {
  const { warm, identity, request } = await fixture();
  await warm.enable();
  identity.mockClear();
  const marking = warm.mark();
  expect(request).toHaveBeenCalledWith("capture.voice.mark", {});
  expect(identity).not.toHaveBeenCalled();
  await marking;
  await warm.unmark();
  expect(request).toHaveBeenCalledWith("capture.voice.unmark", {});
});

it("refuses a mark from a changed session and closes the old host", async () => {
  const { warm, setSession, request, stop } = await fixture();
  await warm.enable();
  setSession({});
  await expect(warm.mark()).rejects.toThrow("Voice session changed");
  expect(request).not.toHaveBeenCalledWith("capture.voice.mark", {});
  expect(request).toHaveBeenCalledWith("capture.voice.disarm", {});
  expect(stop).toHaveBeenCalledOnce();
});

it("preserves the microphone permission error when disarming after a failed arm also fails", async () => {
  const { warm, request, stop } = await fixture();
  request.mockImplementation(async (method) => {
    if (method === "capture.voice.arm") throw new Error("microphone permission denied");
    if (method === "capture.voice.disarm") throw new Error("voice not armed");
  });
  await expect(warm.enable()).rejects.toThrow("microphone permission denied");
  expect(stop).toHaveBeenCalledOnce();
});

it("preserves the identity error if disarm fails during validation", async () => {
  const { warm, identity, request, stop } = await fixture();
  await warm.enable();
  identity.mockRejectedValueOnce(new Error("identity unavailable"));
  request.mockImplementation(async (method) => {
    if (method === "capture.voice.disarm") throw new Error("disarm failed");
  });
  await expect(warm.port.request("capture.audio.start", {})).rejects.toThrow(
    "identity unavailable",
  );
  expect(stop).toHaveBeenCalledOnce();
});

it("publishes real capture levels only while recording and drops late levels on stop", async () => {
  const level = vi.fn();
  const f = await fixture(level);
  f.request.mockImplementation(async (method) =>
    method === "capture.voice.level" ? { level: 0.5 } : undefined,
  );
  await f.warm.enable();
  vi.useFakeTimers();
  try {
    await f.warm.port.request("capture.audio.start", {});
    await vi.advanceTimersByTimeAsync(100);
    expect(level).toHaveBeenCalledWith(0.5);
    await f.warm.port.request("capture.audio.stop", {});
    expect(level).toHaveBeenLastCalledWith(0);
    const calls = level.mock.calls.length;
    await vi.advanceTimersByTimeAsync(250);
    expect(level).toHaveBeenCalledTimes(calls);
  } finally {
    vi.useRealTimers();
  }
});

it("rearms with the persisted microphone when the device choice changes", async () => {
  let device = "qa-first";
  const f = await fixture(undefined, () => device);
  await f.warm.enable();
  expect(f.request).toHaveBeenCalledWith(
    "capture.voice.arm",
    expect.objectContaining({ microphoneId: "qa-first" }),
  );
  device = "qa-second";
  await f.warm.enable();
  expect(f.request).toHaveBeenCalledWith("capture.voice.disarm", {});
  expect(f.request).toHaveBeenLastCalledWith(
    "capture.voice.arm",
    expect.objectContaining({ microphoneId: "qa-second" }),
  );
});

it("contains a throwing session accessor during level polling and disarms the microphone", async () => {
  const f = await fixture(vi.fn());
  await f.warm.enable();
  vi.useFakeTimers();
  try {
    await f.warm.port.request("capture.audio.start", {});
    f.failSession();
    await expect(vi.advanceTimersByTimeAsync(100)).resolves.toBe(vi);
    expect(f.request).toHaveBeenCalledWith("capture.voice.disarm", {});
    expect(f.stop).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("retries the selected device on the next press after a failed refresh, without default fallback", async () => {
  let device = "qa-first";
  const f = await fixture(undefined, () => device);
  await f.warm.enable();
  device = "qa-second";
  f.request.mockImplementationOnce(async (method) => {
    if (method === "capture.voice.disarm") return undefined;
  });
  f.request.mockImplementationOnce(async (method) => {
    if (method === "capture.voice.arm") throw new Error("selected microphone unavailable");
  });
  await expect(f.warm.enable()).rejects.toThrow("selected microphone unavailable");
  f.request.mockResolvedValue(undefined);
  await f.warm.mark();
  expect(f.request).toHaveBeenCalledWith(
    "capture.voice.arm",
    expect.objectContaining({ microphoneId: "qa-second" }),
  );
  expect(f.request).toHaveBeenLastCalledWith("capture.voice.mark", {});
  expect(
    f.request.mock.calls.filter(
      ([method, params]) => method === "capture.voice.arm" && params.microphoneId === "qa-second",
    ),
  ).toHaveLength(2);
});

it("does not arm a stale session after an in-flight identity check", async () => {
  const f = await fixture();
  const pending = deferred<{ session: object; key: string }>();
  f.identity.mockReturnValueOnce(pending.promise);
  const enabling = f.warm.enable();
  f.setSession({});
  pending.resolve({ session: f.session, key: "user" });
  await expect(enabling).rejects.toThrow("Voice session changed");
  expect(f.createCapture).not.toHaveBeenCalled();
});

it("disarms when the session accessor throws during a press", async () => {
  const f = await fixture();
  await f.warm.enable();
  f.failSession();
  await expect(f.warm.mark()).rejects.toThrow("Session unavailable");
  expect(f.request).toHaveBeenCalledWith("capture.voice.disarm", {});
  expect(f.stop).toHaveBeenCalledOnce();
});
