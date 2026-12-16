import { beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue(new Uint8Array(80)),
  captureTarget: vi.fn().mockResolvedValue("target"),
  paste: vi.fn().mockResolvedValue(undefined),
  cancelPaste: vi.fn().mockResolvedValue(undefined),
  bind: vi.fn().mockResolvedValue(async () => {}),
  captureRequest: vi.fn(),
  captureStop: vi.fn().mockResolvedValue(undefined),
  helperStop: vi.fn(),
  helperRequest: vi.fn().mockResolvedValue(true),
}));
vi.mock("node:fs/promises", () => ({
  mkdir: mock.mkdir,
  rm: mock.rm,
  readFile: mock.readFile,
  realpath: async (value: string) => value,
}));
vi.mock("./paste.ts", () => ({
  capturePasteTarget: mock.captureTarget,
  pasteTranscript: mock.paste,
  cancelPaste: mock.cancelPaste,
}));
vi.mock("./shortcut.ts", () => ({ bindShortcut: mock.bind }));
vi.mock("./helper-client.ts", () => ({
  NativeExtensionHelper: class {
    state = "ready";
    start() {}
    request(...args: unknown[]) {
      return mock.helperRequest(...args);
    }
    stop() {
      this.state = "stopped";
      mock.helperStop();
    }
  },
}));
vi.mock("../meetings/host.ts", () => ({
  CaptureHelperHost: class {
    request(...args: unknown[]) {
      return mock.captureRequest(...args);
    }
    stop() {
      return mock.captureStop();
    }
  },
}));
import { createVoiceFlow, type VoiceSession } from "./flow.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function fixture(
  mode: "local" | "cloud" = "cloud",
  localTranscriber?: { transcribe(path: string, signal: AbortSignal): Promise<string> },
  preRoll = false,
  transcriptSink?: (text: string, signal: AbortSignal) => Promise<void>,
  onDictation?: (text: string, signal: AbortSignal) => Promise<void>,
  holdShortcut?: () => "fn" | "control+space" | "option+space",
) {
  const states: string[] = [];
  const locks: boolean[] = [];
  const session: VoiceSession = {
    fetch: vi.fn(async (url) =>
      url.includes("auth/session")
        ? Response.json({ email: "a@example.test", orgId: "one" })
        : Response.json({ text: "hello" }),
    ),
  };
  let current = session;
  const flow = createVoiceFlow({
    shortcutHelper: "helper",
    captureHelper: "capture",
    stateDir: "/test",
    preRoll,
    ...(holdShortcut ? { holdShortcut } : {}),
    ...(transcriptSink ? { transcriptSink } : {}),
    ...(onDictation ? { onDictation } : {}),
    ...(mode === "cloud"
      ? {
          preferences: () => ({
            version: 1 as const,
            mode: "cloud" as const,
            modelId: "unified-en" as const,
            allowCloudFallback: false,
            cleanupEnabled: false,
            dictionary: [],
            language: "en",
          }),
        }
      : {}),
    localTranscriber,
    session: () => current,
    origin: "https://example.test",
    onState: (state) => states.push(state),
    onLockedChange: (locked) => locks.push(locked),
  });
  return {
    flow,
    session,
    states,
    locks,
    setSession: (value: VoiceSession) => {
      current = value;
    },
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mock.helperRequest.mockReset().mockResolvedValue(true);
  mock.captureStop.mockReset().mockResolvedValue(undefined);
  mock.captureRequest
    .mockReset()
    .mockImplementation(async (method: string) =>
      method === "capture.audio.start"
        ? undefined
        : { handles: { microphone: `${mock.mkdir.mock.calls.at(-1)?.[0]}/audio.wav` } },
    );
});

it("keeps an enabled dictation shortcut silent until pressed and releases the mic before transcribing", async () => {
  const started = deferred<void>();
  const text = deferred<string>();
  const f = fixture(
    "local",
    {
      transcribe: async () => {
        started.resolve();
        return text.promise;
      },
    },
    true,
  );
  const methods = () => mock.captureRequest.mock.calls.map(([method]) => method);
  try {
    await f.flow.enable();
    await f.flow.refreshPreferences();
    expect(methods()).not.toContain("capture.voice.arm");
    await f.flow.down();
    expect(methods()).toEqual(["capture.voice.arm", "capture.voice.mark", "capture.voice.start"]);
    const released = f.flow.up();
    await started.promise;
    expect(methods().slice(-2)).toEqual(["capture.voice.stop", "capture.voice.disarm"]);
    text.resolve("hello");
    await released;
    await f.flow.down();
    await f.flow.cancel();
    expect(methods().slice(-5)).toEqual([
      "capture.voice.arm",
      "capture.voice.mark",
      "capture.voice.start",
      "capture.voice.stop",
      "capture.voice.disarm",
    ]);
    expect(mock.paste).toHaveBeenCalledTimes(1);
  } finally {
    text.resolve("hello");
    await f.flow.dispose();
  }
});

it("release during capture startup stops and transcribes once", async () => {
  const start = deferred<void>();
  const requested = deferred<void>();
  mock.captureRequest.mockImplementationOnce(() => {
    requested.resolve();
    return start.promise;
  });
  const { flow } = fixture();
  await flow.enable();
  const down = flow.down();
  await requested.promise;
  const up = flow.up();
  start.resolve();
  await Promise.all([down, up]);
  expect(
    mock.captureRequest.mock.calls.filter(([method]) => method === "capture.audio.stop"),
  ).toHaveLength(1);
  expect(mock.paste).toHaveBeenCalledTimes(1);
  expect(mock.rm).toHaveBeenCalledTimes(1);
  await flow.dispose();
});

it("does not paste if the selected session changes while final identity check is in flight", async () => {
  const pending = deferred<Response>();
  const checking = deferred<void>();
  let checks = 0;
  const f = fixture();
  vi.mocked(f.session.fetch).mockImplementation(async (url) => {
    if (!url.includes("auth/session")) return Response.json({ text: "hello" });
    checks++;
    if (checks === 6) {
      checking.resolve();
      return pending.promise;
    }
    return Response.json({ email: "a@example.test", orgId: "one" });
  });
  await f.flow.enable();
  await f.flow.down();
  const up = f.flow.up();
  await checking.promise;
  f.setSession({ fetch: async () => Response.json({ email: "b@example.test", orgId: "two" }) });
  pending.resolve(Response.json({ email: "a@example.test", orgId: "one" }));
  await up;
  expect(mock.paste).not.toHaveBeenCalled();
  await f.flow.dispose();
});

it("retains output and retries helper shutdown when cleanup fails", async () => {
  const f = fixture();
  await f.flow.enable();
  await f.flow.down();
  mock.captureStop.mockRejectedValueOnce(new Error("stop failed"));
  await f.flow.up();
  expect(f.states).toContain("error");
  expect(mock.rm).not.toHaveBeenCalled();
  await f.flow.down();
  expect(
    mock.captureRequest.mock.calls.filter(([method]) => method === "capture.audio.start"),
  ).toHaveLength(1);
  await f.flow.cancel();
  expect(mock.captureStop).toHaveBeenCalledTimes(2);
  expect(mock.rm).toHaveBeenCalledTimes(1);
  await f.flow.dispose();
});

it("does not transcribe or paste if the capture stop request fails", async () => {
  const f = fixture();
  await f.flow.enable();
  await f.flow.down();
  mock.captureRequest.mockRejectedValueOnce(new Error("stop request failed"));
  await f.flow.up();
  expect(f.states).toContain("error");
  expect(mock.paste).not.toHaveBeenCalled();
  expect(
    vi.mocked(f.session.fetch).mock.calls.filter(([url]) => url.includes("transcribe-voice")),
  ).toHaveLength(0);
  expect(mock.rm).toHaveBeenCalledTimes(1);
  await f.flow.dispose();
});

it("cancelling transcription aborts the request and prevents insertion", async () => {
  const f = fixture();
  const requested = deferred<void>();
  vi.mocked(f.session.fetch).mockImplementation(async (url, init) => {
    if (url.includes("auth/session"))
      return Response.json({ email: "a@example.test", orgId: "one" });
    return new Promise<Response>((_resolve, reject) => {
      requested.resolve();
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  });
  await f.flow.enable();
  await f.flow.down();
  const up = f.flow.up();
  await requested.promise;
  await f.flow.cancel();
  await up;
  expect(mock.paste).not.toHaveBeenCalled();
  expect(f.states).toContain("error");
  await f.flow.dispose();
});

it("serializes concurrent enable calls and binds the shortcut once", async () => {
  const binding = deferred<() => Promise<void>>();
  mock.bind.mockReturnValueOnce(binding.promise);
  const f = fixture();
  const first = f.flow.enable();
  const second = f.flow.enable();
  const count = mock.bind.mock.calls.length;
  binding.resolve(async () => {});
  await Promise.all([first, second]);
  await f.flow.dispose();
  expect(count).toBe(1);
});

it("cancels a pending paste before its keystroke on explicit cancel", async () => {
  const pending = deferred<void>();
  const requested = deferred<void>();
  mock.paste.mockImplementationOnce(() => {
    requested.resolve();
    return pending.promise;
  });
  const f = fixture();
  await f.flow.enable();
  await f.flow.down();
  const up = f.flow.up();
  await requested.promise;
  const pasteId = mock.paste.mock.calls[0]?.[1]?.pasteId;
  await f.flow.cancel();
  const cancelled = mock.cancelPaste.mock.calls.some((call) => call[1] === pasteId);
  pending.resolve();
  await up;
  await f.flow.dispose();
  expect(cancelled).toBe(true);
});

it("disposal during pending shortcut binding releases the binding and stays disabled", async () => {
  const binding = deferred<() => Promise<void>>();
  const unbind = vi.fn().mockResolvedValue(undefined);
  mock.bind.mockReturnValueOnce(binding.promise);
  const f = fixture();
  const enabling = f.flow.enable();
  const disposing = f.flow.dispose();
  binding.resolve(unbind);
  await Promise.allSettled([enabling, disposing]);
  await f.flow.down();
  expect(unbind).toHaveBeenCalledTimes(1);
  expect(f.states.at(-1)).toBe("disabled");
  expect(mock.captureRequest).not.toHaveBeenCalled();
});

it("normal disposal unregisters the shortcut before stopping its helper", async () => {
  mock.bind.mockImplementationOnce(async (helper: { state: string }) => async () => {
    if (helper.state !== "ready") throw new Error("helper was stopped before shortcut cleanup");
  });
  const f = fixture();
  await f.flow.enable();
  await f.flow.dispose();
  expect(f.states).not.toContain("error");
  expect(f.states.at(-1)).toBe("disabled");
});

it("defaults to local and never uploads audio when no local engine is installed", async () => {
  const f = fixture("local");
  await f.flow.enable();
  await f.flow.down();
  await f.flow.up();
  expect(
    vi.mocked(f.session.fetch).mock.calls.filter(([url]) => url.includes("transcribe-voice")),
  ).toHaveLength(0);
  expect(mock.paste).not.toHaveBeenCalled();
  expect(f.states).toContain("error");
  await f.flow.dispose();
});

it("uses local output without uploading audio and keeps identity checks before paste", async () => {
  const transcribe = vi.fn().mockResolvedValue("local words");
  const f = fixture("local", { transcribe });
  await f.flow.enable();
  await f.flow.down();
  await f.flow.up();
  expect(transcribe).toHaveBeenCalledTimes(1);
  expect(
    vi.mocked(f.session.fetch).mock.calls.filter(([url]) => url.includes("transcribe-voice")),
  ).toHaveLength(0);
  expect(mock.paste.mock.calls[0]?.[1]?.text).toBe("local words");
  await f.flow.dispose();
});

it("hands-free survives Fn release and stops on the next press", async () => {
  const f = fixture();
  await f.flow.enable();
  await f.flow.down();
  await f.flow.handsFree();
  await f.flow.up();
  expect(mock.paste).not.toHaveBeenCalled();
  await f.flow.down();
  expect(mock.paste).toHaveBeenCalledTimes(1);
  await f.flow.dispose();
});

it("cancel during initial session lookup prevents late microphone startup", async () => {
  const f = fixture();
  const requested = deferred<void>();
  const pending = deferred<Response>();
  vi.mocked(f.session.fetch).mockImplementationOnce(() => {
    requested.resolve();
    return pending.promise;
  });
  await f.flow.enable();
  const down = f.flow.down();
  await requested.promise;
  await f.flow.cancel();
  pending.resolve(Response.json({ email: "a@example.test", orgId: "one" }));
  await down;
  expect(mock.captureRequest).not.toHaveBeenCalled();
  await f.flow.dispose();
});

it("marks immediately and unmarks when cancelled during the subsequent identity lookup", async () => {
  const f = fixture("cloud", undefined, true);
  await f.flow.enable();
  const pending = deferred<Response>();
  const checking = deferred<void>();
  vi.mocked(f.session.fetch).mockImplementationOnce(() => {
    checking.resolve();
    return pending.promise;
  });
  const down = f.flow.down();
  expect(mock.captureRequest).toHaveBeenCalledWith("capture.voice.arm", expect.any(Object));
  await checking.promise;
  expect(mock.captureRequest).toHaveBeenCalledWith("capture.voice.mark", {});
  await f.flow.cancel();
  pending.resolve(Response.json({ email: "a@example.test", orgId: "one" }));
  await down;
  expect(mock.captureRequest).toHaveBeenCalledWith("capture.voice.unmark", {});
  expect(mock.captureRequest).toHaveBeenLastCalledWith("capture.voice.disarm", {});
  expect(mock.captureRequest.mock.calls.some(([method]) => method === "capture.voice.start")).toBe(
    false,
  );
  await f.flow.dispose();
});

it("handles mark rejection immediately while another start is queued", async () => {
  const f = fixture("cloud", undefined, true);
  await f.flow.enable();
  const pending = deferred<Response>();
  const checking = deferred<void>();
  vi.mocked(f.session.fetch).mockImplementationOnce(() => {
    checking.resolve();
    return pending.promise;
  });
  const first = f.flow.down();
  await checking.promise;
  mock.captureRequest.mockImplementation(async (method: string) => {
    if (method === "capture.voice.mark") throw new Error("mark failed");
  });
  const second = f.flow.down();
  await Promise.resolve();
  await f.flow.cancel();
  pending.resolve(Response.json({ email: "a@example.test", orgId: "one" }));
  await Promise.all([first, second]);
  expect(f.states).toContain("error");
  expect(mock.captureRequest.mock.calls.some(([method]) => method === "capture.voice.start")).toBe(
    false,
  );
  await f.flow.dispose();
});

it("guided practice delivers local text without capturing a target or pasting", async () => {
  const sink = vi.fn(async () => {});
  const f = fixture("local", { transcribe: async () => "Practice words" }, false, sink);
  await f.flow.enable();
  await f.flow.down();
  await f.flow.up();
  expect(sink).toHaveBeenCalledWith("Practice words", expect.any(AbortSignal));
  expect(mock.captureTarget).not.toHaveBeenCalled();
  expect(mock.paste).not.toHaveBeenCalled();
  expect(mock.rm).toHaveBeenCalledOnce();
  await f.flow.dispose();
});
it("guided practice refuses delivery after account changes during recognition", async () => {
  const recognized = deferred<string>();
  const recognizing = deferred<void>();
  const sink = vi.fn(async () => {});
  const f = fixture(
    "local",
    {
      transcribe: async () => {
        recognizing.resolve();
        return recognized.promise;
      },
    },
    false,
    sink,
  );
  await f.flow.enable();
  await f.flow.down();
  const released = f.flow.up();
  await recognizing.promise;
  f.setSession({ fetch: async () => Response.json({ email: "b@example.test", orgId: "two" }) });
  recognized.resolve("Private words");
  await released;
  expect(sink).not.toHaveBeenCalled();
  expect(mock.paste).not.toHaveBeenCalled();
  await f.flow.dispose();
});

it("retains dictations whose paste failed, except Secure Input refusals, and keeps practice out of history", async () => {
  const retain = vi.fn(async () => {});
  const normal = fixture("cloud", undefined, false, undefined, retain);
  await normal.flow.enable();
  await normal.flow.down();
  await normal.flow.up();
  expect(retain).toHaveBeenCalledWith("hello", expect.any(AbortSignal));
  retain.mockClear();
  mock.paste.mockRejectedValueOnce(new Error("Accessibility permission is required"));
  await normal.flow.down();
  await normal.flow.up();
  expect(retain).toHaveBeenCalledWith("hello", expect.any(AbortSignal));
  retain.mockClear();
  mock.paste.mockRejectedValueOnce(new Error("Paste was blocked"));
  await normal.flow.down();
  await normal.flow.up();
  expect(retain).not.toHaveBeenCalled();
  await normal.flow.dispose();
  retain.mockClear();
  const practice = fixture("cloud", undefined, false, async () => {}, retain);
  await practice.flow.enable();
  await practice.flow.down();
  await practice.flow.up();
  expect(retain).not.toHaveBeenCalled();
  await practice.flow.dispose();
});

it("paste-last re-inserts a dictation whose paste failed instead of the one before it", async () => {
  const { flow, session } = fixture();
  let spoken = "first";
  vi.mocked(session.fetch).mockImplementation(async (url) =>
    url.includes("auth/session")
      ? Response.json({ email: "a@example.test", orgId: "one" })
      : Response.json({ text: spoken }),
  );
  await flow.enable();
  await flow.down();
  await flow.up();
  spoken = "second";
  mock.paste.mockRejectedValueOnce(new Error("Accessibility permission is required"));
  await flow.down();
  await flow.up();
  mock.paste.mockClear();
  await flow.pasteLast();
  expect(mock.paste).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ text: "second" }),
  );
  await flow.dispose();
});
it("keeps the last successfully registered chord after a settings registration failure", async () => {
  let chord: "fn" | "control+space" = "fn";
  const { flow } = fixture("cloud", undefined, false, undefined, undefined, () => chord);
  await flow.enable();
  const selected = mock.bind.mock.calls.at(-1)![3] as unknown as () => string;
  expect(selected()).toBe("fn");
  chord = "control+space";
  mock.helperRequest.mockResolvedValueOnce(false);
  await expect(flow.refreshPreferences()).rejects.toThrow("Shortcut registration failed");
  expect(selected()).toBe("fn");
  await flow.refreshPreferences();
  expect(selected()).toBe("control+space");
  await flow.dispose();
});

it("finishes hands-free once without another shortcut press or starting again", async () => {
  const f = fixture();
  await f.flow.enable();
  await f.flow.handsFree();
  await f.flow.up();
  expect(mock.paste).not.toHaveBeenCalled();
  await Promise.all([f.flow.finish(), f.flow.finish()]);
  expect(mock.paste).toHaveBeenCalledTimes(1);
  expect(f.states.at(-1)).toBe("ready");
  await f.flow.up();
  await f.flow.finish();
  expect(mock.paste).toHaveBeenCalledTimes(1);
  await f.flow.dispose();
});

it("finish clears a hands-free lock when startup failed before creating a run", async () => {
  const f = fixture();
  await f.flow.enable();
  vi.mocked(f.session.fetch).mockRejectedValueOnce(new Error("offline"));
  await f.flow.handsFree();
  expect(f.locks.at(-1)).toBe(true);
  await f.flow.finish();
  expect(f.locks.at(-1)).toBe(false);
  expect(mock.paste).not.toHaveBeenCalled();
  await f.flow.dispose();
});
