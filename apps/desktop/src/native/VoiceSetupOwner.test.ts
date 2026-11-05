import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { createVoiceRuntime, createVoiceSetupHost } from "@agent-native/native/voice";
import { createVoiceSetupOwner } from "./VoiceSetupOwner.ts";

type SetupHostOptions = Parameters<typeof createVoiceSetupHost>[0];
type RuntimeOptions = Parameters<typeof createVoiceRuntime>[0];
type Scope = { workspaceId: string; accountId: string };
type Completion = { version: 1; shortcut: "fn" | "control+space" | "option+space" };
type Progress = {
  version: 1;
  step: "welcome" | "microphone" | "accessibility" | "shortcut" | "practice" | "complete";
  shortcut: "fn" | "control+space" | "option+space";
};

type TestRuntime = {
  options: RuntimeOptions;
  warm: ReturnType<typeof vi.fn>;
  enable: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  down: ReturnType<typeof vi.fn>;
  up: ReturnType<typeof vi.fn>;
};
type TestStore = {
  directory: string;
  scope: Scope;
  loadState: ReturnType<typeof vi.fn>;
  load: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
  loadProgress: ReturnType<typeof vi.fn>;
  saveProgress: ReturnType<typeof vi.fn>;
  flush: ReturnType<typeof vi.fn>;
};
type TestHost = { options: SetupHostOptions; dispose: ReturnType<typeof vi.fn> };

const state = vi.hoisted(() => ({
  hosts: [] as TestHost[],
  stores: [] as TestStore[],
  runtimes: [] as TestRuntime[],
  store: {} as {
    loadState?: () => Promise<{ completion: Completion | null; progress: Progress | null }>;
    load?: () => Promise<Completion | null>;
    save?: (value: Completion, signal: AbortSignal) => Promise<void>;
    loadProgress?: () => Promise<Progress | null>;
    saveProgress?: (value: Progress, signal: AbortSignal) => Promise<void>;
    flush?: () => Promise<void>;
  },
  runtime: {} as { warm?: () => Promise<void>; enable?: () => Promise<void> },
}));

vi.mock("@agent-native/native/voice", () => ({
  saveVoiceSetupShortcut: vi.fn(async () => {}),
  createVoiceSetupHost: (options: SetupHostOptions) => {
    const host: TestHost = { options, dispose: vi.fn(async () => {}) };
    state.hosts.push(host);
    return host;
  },
  createVoiceSetupStore: (directory: string, scope: Scope) => {
    let progress: unknown = null;
    let writes: Promise<void> = Promise.resolve();

    const defaultSaveProgress = async (value: unknown) => {
      const pending = writes.then(async () => {
        progress = value;
      });
      writes = pending.catch(() => {});
      await pending;
    };

    const saveProgress = vi.fn(state.store.saveProgress ?? defaultSaveProgress);

    const load = vi.fn(state.store.load ?? (async () => null));
    const loadProgress = vi.fn(state.store.loadProgress ?? (async () => progress));
    const save = vi.fn(state.store.save ?? (async () => {}));

    const defaultLoadState = async () => ({
      completion: await load(),
      progress: await loadProgress(),
    });

    const defaultFlush = async () => {
      await writes;
    };

    const loadState = vi.fn(state.store.loadState ?? defaultLoadState);
    const flush = vi.fn(state.store.flush ?? defaultFlush);

    const store: TestStore = {
      directory,
      scope,
      loadState,
      load,
      save,
      loadProgress,
      saveProgress,
      flush,
    };
    state.stores.push(store);
    return store;
  },
  createVoiceRuntime: async (options: RuntimeOptions) => {
    const runtime: TestRuntime = {
      options,
      warm: vi.fn(state.runtime.warm ?? (async () => {})),
      enable: vi.fn(state.runtime.enable ?? (async () => {})),
      dispose: vi.fn(async () => {}),
      down: vi.fn(async () => {}),
      up: vi.fn(async () => {}),
    };
    state.runtimes.push(runtime);
    return runtime;
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function setup(overrides: Partial<Parameters<typeof createVoiceSetupOwner>[0]> = {}) {
  let key = "key-a";
  let scope: Scope = { workspaceId: "workspace", accountId: "account-a" };
  const onState = vi.fn();
  const authorize = vi.fn(async () => ({ key, scope }));
  const suspendNormal = vi.fn(async () => {});
  const owner = createVoiceSetupOwner({
    stateDir: "/setup-store",
    shortcutHelper: "/shortcut-helper",
    permissions: {
      state: async () => "granted" as const,
      openGrantHelp: async () => {},
    },
    authorize,
    runtimeOptions: {
      stateDir: "/runtime-state",
      shortcutHelper: "/shortcut-helper",
      captureHelper: "/capture-helper",
      localHelper: "/local-helper",
      origin: "https://voice.test",
      session: () => ({ fetch: async () => new Response() }),
      onState,
    },
    suspendNormal,
    ...overrides,
  });
  return {
    owner,
    onState,
    suspendNormal,
    authorize,
    setKey(next: string) {
      key = next;
    },
    setScope(next: Scope) {
      scope = next;
    },
  };
}

function hostOf(result: { host: unknown }): TestHost {
  return result.host as TestHost;
}

beforeEach(() => {
  state.hosts.length = 0;
  state.stores.length = 0;
  state.runtimes.length = 0;
  state.store = {};
  state.runtime = {};
});

it("rejects a changed key during a deferred open and discards the partial owner", async () => {
  const loaded = deferred<null>();
  const loadStarted = deferred<void>();
  state.store.load = () => {
    loadStarted.resolve();
    return loaded.promise;
  };
  const fixture = setup();
  const pending = fixture.owner.open(new AbortController().signal);
  await loadStarted.promise;
  expect(state.stores[0]!.scope).toEqual({ workspaceId: "workspace", accountId: "account-a" });
  fixture.setKey("key-b");
  fixture.setScope({ workspaceId: "workspace", accountId: "account-b" });
  loaded.resolve(null);
  await expect(pending).rejects.toThrow("Voice account changed");
  expect(state.hosts[0]!.dispose).toHaveBeenCalledOnce();
  const reopened = await fixture.owner.open(new AbortController().signal);
  expect(reopened.completion).toBeNull();
  expect(state.stores[1]!.scope).toEqual({ workspaceId: "workspace", accountId: "account-b" });
  await fixture.owner.dispose();
});

it("reuses the active owner only while its captured key is unchanged", async () => {
  const fixture = setup();
  const first = await fixture.owner.open(new AbortController().signal);
  const second = await fixture.owner.open(new AbortController().signal);
  expect(second.host).toBe(first.host);
  expect(state.hosts).toHaveLength(1);
  expect(state.stores).toHaveLength(1);
  fixture.setKey("key-b");
  fixture.setScope({ workspaceId: "workspace", accountId: "account-b" });
  const third = await fixture.owner.open(new AbortController().signal);
  expect(third.host).not.toBe(first.host);
  expect(state.hosts).toHaveLength(2);
  await fixture.owner.dispose();
});

it("disposes the prepared runtime and rejects when the owner key changes during warm", async () => {
  const warmStarted = deferred<void>();
  const warmGate = deferred<void>();
  state.runtime.warm = () => {
    warmStarted.resolve();
    return warmGate.promise;
  };
  const fixture = setup();
  const result = await fixture.owner.open(new AbortController().signal);
  const host = hostOf(result);
  const preparation = host.options
    .preparePractice("fn", new AbortController().signal, () => {})
    .catch((error: unknown) => error);
  await warmStarted.promise;
  const runtime = state.runtimes[0]!;
  expect(runtime.options.holdShortcut).toBe("fn");
  expect(runtime.options.bindGlobalShortcut).toBe(false);
  expect(runtime.options.transcriptSink).toBeTypeOf("function");
  fixture.setKey("key-b");
  warmGate.resolve();
  expect(await preparation).toBeInstanceOf(Error);
  expect(runtime.dispose).toHaveBeenCalledOnce();
  await fixture.owner.dispose();
});

it("closes with a pending warm without enabling the microphone", async () => {
  const warmStarted = deferred<void>();
  state.runtime.warm = () => {
    warmStarted.resolve();
    return new Promise<never>(() => {});
  };
  const fixture = setup();
  const result = await fixture.owner.open(new AbortController().signal);
  const host = hostOf(result);
  const preparation = host.options
    .preparePractice("fn", new AbortController().signal, () => {})
    .catch((error: unknown) => error);
  await warmStarted.promise;
  const runtime = state.runtimes[0]!;
  await fixture.owner.close();
  expect(await preparation).toBeInstanceOf(Error);
  expect(runtime.enable).not.toHaveBeenCalled();
  expect(runtime.dispose).toHaveBeenCalledOnce();
  expect(host.dispose).toHaveBeenCalledOnce();
});

it("disposes the runtime when enabling practice fails", async () => {
  state.runtime.enable = async () => {
    throw new Error("enable failed");
  };
  const fixture = setup();
  const result = await fixture.owner.open(new AbortController().signal);
  const host = hostOf(result);
  await host.options.preparePractice("fn", new AbortController().signal, () => {});
  const runtime = state.runtimes[0]!;
  await expect(
    host.options.createPractice(
      "fn",
      async () => {},
      new AbortController().signal,
      () => {},
    ),
  ).rejects.toThrow("enable failed");
  expect(runtime.dispose).toHaveBeenCalledOnce();
  await fixture.owner.close();
  expect(runtime.dispose).toHaveBeenCalledOnce();
  expect(host.dispose).toHaveBeenCalledOnce();
});

it("delivers practice transcripts only through the transcript sink and current callback", async () => {
  const fixture = setup();
  const result = await fixture.owner.open(new AbortController().signal);
  const host = hostOf(result);
  const signal = new AbortController().signal;
  await host.options.preparePractice("fn", signal, () => {});
  const runtime = state.runtimes[0]!;
  const deliver = vi.fn(async () => {});
  const report = vi.fn();
  const practice = await host.options.createPractice("fn", deliver, signal, report);
  expect(runtime.options.transcriptSink).toBeTypeOf("function");
  expect(runtime.options.holdShortcut).toBe("fn");
  expect(runtime.options.bindGlobalShortcut).toBe(false);
  await runtime.options.transcriptSink!("Practice transcript", signal);
  expect(deliver).toHaveBeenCalledWith("Practice transcript", expect.any(AbortSignal));
  runtime.options.onState("error", "Cloud fallback is uploading");
  expect(report).toHaveBeenCalledWith("Cloud fallback is uploading");
  expect(fixture.onState).toHaveBeenCalledWith("error", "Cloud fallback is uploading");
  const staleSink = runtime.options.transcriptSink!;
  await practice.dispose();
  await staleSink("Late transcript", signal);
  expect(deliver).toHaveBeenCalledOnce();
  expect(runtime.dispose).toHaveBeenCalledOnce();
  const secondDeliver = vi.fn(async () => {});
  await host.options.createPractice("fn", secondDeliver, signal, report);
  expect(state.runtimes).toHaveLength(2);
  expect(state.runtimes[1]!.dispose).not.toHaveBeenCalled();
  await fixture.owner.close();
  expect(runtime.dispose).toHaveBeenCalledOnce();
  expect(state.runtimes[1]!.dispose).toHaveBeenCalledOnce();
});

it("keeps completion scoped to the captured account and checks live auth and abort", async () => {
  const fixture = setup();
  const result = await fixture.owner.open(new AbortController().signal);
  expect(result.completion).toBeNull();
  const host = hostOf(result);
  const store = state.stores[0]!;
  const signal = new AbortController().signal;
  fixture.setKey("key-b");
  await expect(host.options.saveCompletion({ version: 1, shortcut: "fn" }, signal)).rejects.toThrow(
    "Voice account changed",
  );
  expect(store.save).not.toHaveBeenCalled();
  fixture.setKey("key-a");
  const aborted = new AbortController();
  aborted.abort();
  await expect(
    host.options.saveCompletion({ version: 1, shortcut: "fn" }, aborted.signal),
  ).rejects.toThrow();
  expect(store.save).not.toHaveBeenCalled();
  await host.options.saveCompletion({ version: 1, shortcut: "fn" }, signal);
  expect(store.save).toHaveBeenCalledOnce();
  expect(store.save.mock.calls[0]![0]).toEqual({ version: 1, shortcut: "fn" });
  expect(store.save.mock.calls[0]![1]).toBeInstanceOf(AbortSignal);
  expect(store.scope).toEqual({ workspaceId: "workspace", accountId: "account-a" });
  await fixture.owner.close();
  fixture.setKey("key-b");
  fixture.setScope({ workspaceId: "workspace", accountId: "account-b" });
  const next = await fixture.owner.open(new AbortController().signal);
  expect(next.completion).toBeNull();
  expect(state.stores[1]!.scope).toEqual({ workspaceId: "workspace", accountId: "account-b" });
  await fixture.owner.dispose();
});

it("ignores a late failed open after close", async () => {
  const loadStarted = deferred<void>();
  const loaded = deferred<null>();
  state.store.load = () => {
    loadStarted.resolve();
    return loaded.promise;
  };
  const fixture = setup();
  const pending = fixture.owner.open(new AbortController().signal);
  await loadStarted.promise;
  const closing = fixture.owner.close();
  loaded.reject(new Error("late load failure"));
  await expect(pending).rejects.toThrow();
  await expect(closing).resolves.toBeUndefined();
  expect(state.hosts[0]!.dispose).toHaveBeenCalledOnce();
});

it("forwards model preparation bytes and drops late progress after close", async () => {
  const gate = deferred<void>();
  const started = deferred<void>();
  state.runtime.warm = () => {
    started.resolve();
    return gate.promise;
  };
  const fixture = setup();
  const host = hostOf(await fixture.owner.open(new AbortController().signal));
  const report = vi.fn();
  const pending = host.options
    .preparePractice("fn", new AbortController().signal, report)
    .catch((error: unknown) => error);
  await started.promise;
  const runtime = state.runtimes[0]!;
  runtime.options.onModelProgress?.("cohere", "downloading", {
    downloadedBytes: 50,
    totalBytes: 100,
  });
  expect(report).toHaveBeenCalledWith({
    type: "modelProgress",
    modelId: "cohere",
    state: "downloading",
    downloadedBytes: 50,
    totalBytes: 100,
  });
  await fixture.owner.close();
  runtime.options.onModelProgress?.("cohere", "ready");
  expect(report).toHaveBeenCalledOnce();
  gate.resolve();
  expect(await pending).toBeInstanceOf(Error);
  await fixture.owner.dispose();
});

type ProgressWriter = {
  saveProgress?: (value: Progress, signal: AbortSignal) => Promise<void>;
};

function progressWriter(
  fixture: { owner: unknown },
  result: { host: unknown },
): (value: Progress, signal: AbortSignal) => Promise<void> {
  const owner = fixture.owner as ProgressWriter;
  if (typeof owner.saveProgress === "function") return owner.saveProgress.bind(owner);
  const host = hostOf(result);
  const options = host.options as SetupHostOptions & ProgressWriter;
  if (typeof options.saveProgress === "function") return options.saveProgress.bind(options);
  const method = host as unknown as ProgressWriter;
  if (typeof method.saveProgress === "function") return method.saveProgress.bind(method);
  throw new Error("saveProgress is not implemented");
}

function writeProgress(
  fixture: { owner: unknown },
  result: { host: unknown },
  value: Progress,
  signal = new AbortController().signal,
): Promise<void> {
  return progressWriter(fixture, result)(value, signal);
}

it("opens with the persisted progress and an unchanged completion", async () => {
  state.store.load = async () => ({ version: 1, shortcut: "fn" });
  state.store.loadProgress = async () => ({ version: 1, step: "complete", shortcut: "fn" });
  const fixture = setup();
  const result = await fixture.owner.open(new AbortController().signal);
  expect(result.completion).toEqual({ version: 1, shortcut: "fn" });
  expect(result.progress).toEqual({ version: 1, step: "complete", shortcut: "fn" });
  await fixture.owner.dispose();
});

it("saves progress through the active owner and refreshes the cached progress", async () => {
  const fixture = setup();
  const result = await fixture.owner.open(new AbortController().signal);
  expect(result.progress).toBeNull();
  const store = state.stores[0]!;
  await writeProgress(fixture, result, { version: 1, step: "microphone", shortcut: "fn" });
  expect(store.saveProgress).toHaveBeenCalledOnce();
  expect(store.saveProgress.mock.calls[0]![0]).toEqual({
    version: 1,
    step: "microphone",
    shortcut: "fn",
  });
  expect(store.saveProgress.mock.calls[0]![1]).toBeInstanceOf(AbortSignal);
  const writeOrder = store.saveProgress.mock.invocationCallOrder[0]!;
  const authOrders = fixture.authorize.mock.invocationCallOrder;
  expect(authOrders.some((order) => order < writeOrder)).toBe(true);
  expect(authOrders.some((order) => order > writeOrder)).toBe(true);
  const reopened = await fixture.owner.open(new AbortController().signal);
  expect(reopened.host).toBe(result.host);
  expect(reopened.progress).toEqual({ version: 1, step: "microphone", shortcut: "fn" });
  await fixture.owner.dispose();
});

it("restores saved progress after close and reopen for the same account", async () => {
  let persisted: Progress | null = null;
  state.store.loadProgress = async () => persisted;
  state.store.saveProgress = async (value: Progress) => {
    persisted = value;
  };
  const fixture = setup();
  const first = await fixture.owner.open(new AbortController().signal);
  expect(first.progress).toBeNull();
  await writeProgress(fixture, first, { version: 1, step: "shortcut", shortcut: "option+space" });
  await fixture.owner.close();
  const second = await fixture.owner.open(new AbortController().signal);
  expect(second.completion).toBeNull();
  expect(second.progress).toEqual({ version: 1, step: "shortcut", shortcut: "option+space" });
  await fixture.owner.dispose();
});

it("rejects progress writes once the owner is closed", async () => {
  const fixture = setup();
  const result = await fixture.owner.open(new AbortController().signal);
  const store = state.stores[0]!;
  await fixture.owner.close();
  await expect(
    writeProgress(fixture, result, { version: 1, step: "welcome", shortcut: "fn" }),
  ).rejects.toThrow();
  expect(store.saveProgress).not.toHaveBeenCalled();
  await fixture.owner.dispose();
});

it("rejects and does not cache progress when the account changes during the write", async () => {
  const writeStarted = deferred<void>();
  const gate = deferred<void>();
  state.store.saveProgress = () => {
    writeStarted.resolve();
    return gate.promise;
  };
  const fixture = setup();
  const result = await fixture.owner.open(new AbortController().signal);
  const pending = writeProgress(fixture, result, {
    version: 1,
    step: "accessibility",
    shortcut: "fn",
  });
  await writeStarted.promise;
  fixture.setKey("key-b");
  gate.resolve();
  await expect(pending).rejects.toThrow("Voice account changed");
  const reopened = await fixture.owner.open(new AbortController().signal);
  expect(reopened.progress).toBeNull();
  await fixture.owner.dispose();
});

it("refuses to write progress when authorization fails before the store write", async () => {
  const fixture = setup();
  const result = await fixture.owner.open(new AbortController().signal);
  const store = state.stores[0]!;
  fixture.setKey("key-b");
  await expect(
    writeProgress(fixture, result, { version: 1, step: "welcome", shortcut: "fn" }),
  ).rejects.toThrow("Voice account changed");
  expect(store.saveProgress).not.toHaveBeenCalled();
  await fixture.owner.dispose();
});

it("does not write progress for an already aborted signal", async () => {
  const fixture = setup();
  const result = await fixture.owner.open(new AbortController().signal);
  const store = state.stores[0]!;
  const aborted = new AbortController();
  aborted.abort();
  await expect(
    writeProgress(fixture, result, { version: 1, step: "welcome", shortcut: "fn" }, aborted.signal),
  ).rejects.toThrow();
  expect(store.saveProgress).not.toHaveBeenCalled();
  await fixture.owner.dispose();
});

it("reopens with committed completion after a save is aborted", async () => {
  let committed: Completion | null = null;
  let savedProgress: Progress | null = null;

  state.store.loadState = async () => ({
    completion: committed,
    progress: savedProgress,
  });

  state.store.save = async (value: Completion, _signal: AbortSignal) => {
    // Simulate commit followed by a failure (e.g. rename failure or abort).
    committed = value;
    savedProgress = { ...value, step: "complete" };
    throw new Error("write aborted after commit");
  };

  const fixture = setup();
  const first = await fixture.owner.open(new AbortController().signal);
  expect(first.completion).toBeNull();
  expect(first.progress).toBeNull();

  const host = hostOf(first);
  const signal = new AbortController().signal;
  await expect(host.options.saveCompletion({ version: 1, shortcut: "fn" }, signal)).rejects.toThrow(
    "write aborted after commit",
  );

  // Reopen without close; committed completion and complete progress are returned.
  const second = await fixture.owner.open(new AbortController().signal);
  expect(second.completion).toEqual({ version: 1, shortcut: "fn" });
  expect(second.progress).toEqual({ version: 1, step: "complete", shortcut: "fn" });
  expect(second.host).toBe(first.host);
  await fixture.owner.dispose();
});

it("waits for store flush during close", async () => {
  const flushStarted = deferred<void>();
  const flushGate = deferred<void>();
  state.store.flush = () => {
    flushStarted.resolve();
    return flushGate.promise;
  };

  const fixture = setup();
  await fixture.owner.open(new AbortController().signal);

  const closing = fixture.owner.close();
  await flushStarted.promise;

  let closed = false;
  void closing.then(() => {
    closed = true;
  });
  await Promise.resolve();
  expect(closed).toBe(false);

  flushGate.resolve();
  await closing;
  expect(closed).toBe(true);

  await fixture.owner.dispose();
});

it("holds an overlapping reopen behind the old owner's flush", async () => {
  const gate = deferred<void>();
  const flushing = deferred<void>();
  const events: string[] = [];
  state.store.loadState = async () => {
    events.push("load");
    return { completion: null, progress: null };
  };
  state.store.flush = async () => {
    flushing.resolve();
    await gate.promise;
    events.push("flushed");
  };
  const f = setup();
  await f.owner.open(new AbortController().signal);
  vi.useFakeTimers();
  try {
    const close = f.owner.close();
    await flushing.promise;
    const reopen = f.owner.open(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(["load"]);
    gate.resolve();
    await close;
    await reopen;
    expect(events).toEqual(["load", "flushed", "load"]);
  } finally {
    gate.resolve();
    vi.useRealTimers();
    await f.owner.dispose();
  }
});
