import {
  createVoiceRuntime,
  createVoiceSetupHost,
  createVoiceSetupStore,
  saveVoiceSetupShortcut,
} from "@agent-native/native/voice";

type Shortcut = "fn" | "control+space" | "option+space";
type Scope = { workspaceId: string; accountId: string };
type Authorization = { key: string; scope: Scope };
type Host = ReturnType<typeof createVoiceSetupHost>;
type Store = ReturnType<typeof createVoiceSetupStore>;
type Runtime = Awaited<ReturnType<typeof createVoiceRuntime>>;
type Completion = Awaited<ReturnType<Store["load"]>>;
type RuntimeOptions = Omit<
  Parameters<typeof createVoiceRuntime>[0],
  "scope" | "holdShortcut" | "bindGlobalShortcut" | "transcriptSink"
>;

type RuntimeSlot = {
  token: object;
  runtime: Runtime;
  shortcut: Shortcut;
  disposal?: Promise<void>;
};

type Practice = {
  deliver: (text: string, signal: AbortSignal) => Promise<void>;
  report: (message: string) => void;
};

type Owner = {
  key: string;
  scope: Scope;
  host: Host;
  store: Store;
  abort: AbortController;
  runtime: RuntimeSlot | undefined;
  runtimeQueue: Promise<void>;
  practice: Practice | undefined;
  disposing?: Promise<void>;
};

type OpenResult = {
  host: Host;
  completion: Completion;
  progress: Awaited<ReturnType<Store["loadProgress"]>>;
};

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("Voice setup closed");
}

function raceAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  late?: (value: T) => void,
): Promise<T> {
  const attachLate = () => {
    if (late) void promise.then(late, () => {}).catch(() => {});
  };
  if (signal.aborted) {
    attachLate();
    return Promise.reject(abortReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      attachLate();
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

export function createVoiceSetupOwner(options: {
  stateDir: string;
  shortcutHelper: string;
  permissions: Parameters<typeof createVoiceSetupHost>[0]["permissions"];
  authorize(signal: AbortSignal): Promise<{ key: string; scope: Scope }>;
  runtimeOptions: RuntimeOptions;
  suspendNormal(): Promise<void>;
}) {
  const lifetime = new AbortController();
  const opens = new Set<AbortController>();
  const pendingOpens = new Set<Promise<unknown>>();
  let disposed = false;
  let generation = 0;
  let active: Owner | undefined;
  let openQueue: Promise<void> = Promise.resolve();
  let closing: Promise<void> = Promise.resolve();
  let disposing: Promise<void> | undefined;

  const failure = (message = "Voice setup closed") => new Error(message);

  const combine = (owner: Owner, input: AbortSignal) =>
    AbortSignal.any([input, owner.abort.signal, lifetime.signal]);

  const validate = (value: Authorization) => {
    if (
      !value ||
      typeof value.key !== "string" ||
      value.key.length === 0 ||
      !value.scope ||
      typeof value.scope.workspaceId !== "string" ||
      value.scope.workspaceId.length === 0 ||
      typeof value.scope.accountId !== "string" ||
      value.scope.accountId.length === 0
    )
      throw failure("Voice setup authorization failed");
  };

  const verify = async (owner: Owner, signal: AbortSignal) => {
    signal.throwIfAborted();
    if (disposed || owner.abort.signal.aborted) throw failure();
    const value = await raceAbort(options.authorize(signal), signal);
    validate(value);
    signal.throwIfAborted();
    if (disposed || owner.abort.signal.aborted) throw failure();
    if (value.key !== owner.key) throw failure("Voice account changed");
  };

  const disposeSlot = (slot: RuntimeSlot): Promise<void> => {
    if (!slot.disposal) slot.disposal = Promise.resolve().then(() => slot.runtime.dispose());
    return slot.disposal;
  };

  const disposeOwner = (owner: Owner): Promise<void> => {
    if (owner.disposing) return owner.disposing;
    owner.abort.abort(failure());
    owner.practice = undefined;
    const slot = owner.runtime;
    owner.runtime = undefined;
    owner.disposing = (async () => {
      if (slot) await disposeSlot(slot).catch(() => {});
      await owner.host.dispose().catch(() => {});
      await owner.store.flush();
      await owner.runtimeQueue.catch(() => {});
      const late = owner.runtime;
      owner.runtime = undefined;
      if (late) await disposeSlot(late).catch(() => {});
    })();
    return owner.disposing;
  };

  const createOwner = (value: Authorization): Owner => {
    let owner: Owner;
    const host = createVoiceSetupHost({
      shortcutHelper: options.shortcutHelper,
      permissions: options.permissions,
      authorize: async (signal) => {
        await verify(owner, AbortSignal.any([signal, owner.abort.signal, lifetime.signal]));
      },
      suspendNormal: async (signal) => {
        await verify(owner, signal);
        await options.suspendNormal();
        await verify(owner, signal);
      },
      preparePractice: async (shortcut, signal, report) => {
        await prepareRuntime(owner, shortcut, signal, report);
      },
      createPractice: (shortcut, deliver, signal, report) =>
        beginPractice(owner, shortcut, deliver, signal, report),
      saveCompletion: (completion, signal) => saveCompletion(owner, completion, signal),
      saveProgress: (progress, signal) => persistProgress(owner, progress, signal),
    });
    owner = {
      key: value.key,
      scope: value.scope,
      host,
      store: createVoiceSetupStore(options.stateDir, value.scope),
      abort: new AbortController(),
      runtimeQueue: Promise.resolve(),
      runtime: undefined,
      practice: undefined,
    };
    return owner;
  };

  const deliver = async (
    owner: Owner,
    token: object,
    text: string,
    input: AbortSignal,
  ): Promise<void> => {
    if (disposed || owner.abort.signal.aborted) return;
    const practice = owner.practice;
    if (!practice || owner.runtime?.token !== token) return;
    const signal = AbortSignal.any([input, owner.abort.signal, lifetime.signal]);
    await practice.deliver(text, signal);
  };

  const prepareRuntime = async (
    owner: Owner,
    shortcut: Shortcut,
    input: AbortSignal,
    report?: Parameters<Parameters<typeof createVoiceSetupHost>[0]["preparePractice"]>[2],
  ): Promise<Runtime> => {
    const signal = combine(owner, input);
    const work = owner.runtimeQueue.then(async () => {
      signal.throwIfAborted();
      if (disposed || owner.abort.signal.aborted) throw failure();
      const existing = owner.runtime;
      if (existing && existing.shortcut === shortcut) {
        await verify(owner, signal);
        return existing.runtime;
      }
      if (existing) {
        owner.runtime = undefined;
        await disposeSlot(existing).catch(() => {});
        await verify(owner, signal);
      }
      const token = {};
      const created = createVoiceRuntime({
        ...options.runtimeOptions,
        scope: owner.scope,
        onModelProgress: (modelId, state, progress) => {
          if (signal.aborted || owner.abort.signal.aborted || disposed) return;
          options.runtimeOptions.onModelProgress?.(modelId, state, progress);
          report?.({ type: "modelProgress", modelId, state, ...progress });
        },
        holdShortcut: shortcut,
        bindGlobalShortcut: false,
        transcriptSink: (text, sinkSignal) => deliver(owner, token, text, sinkSignal),
        onState: (state, message) => {
          options.runtimeOptions.onState(state, message);
          if (state === "error") owner.practice?.report(message ?? "Voice dictation failed");
        },
      });
      const runtime = await raceAbort(created, signal, (late) => {
        void late.dispose().catch(() => {});
      });
      const slot: RuntimeSlot = { token, runtime, shortcut };
      if (disposed || owner.abort.signal.aborted) {
        await disposeSlot(slot).catch(() => {});
        throw failure();
      }
      owner.runtime = slot;
      try {
        await verify(owner, signal);
        await raceAbort(runtime.warm(signal), signal);
        await verify(owner, signal);
        return runtime;
      } catch (error) {
        if (owner.runtime === slot) owner.runtime = undefined;
        await disposeSlot(slot).catch(() => {});
        throw error;
      }
    });
    owner.runtimeQueue = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  };

  const beginPractice = async (
    owner: Owner,
    shortcut: Shortcut,
    practiceDeliver: Practice["deliver"],
    input: AbortSignal,
    report: Practice["report"],
  ) => {
    const signal = combine(owner, input);
    await verify(owner, signal);
    const runtime = await prepareRuntime(owner, shortcut, signal);
    const slot = owner.runtime;
    if (!slot || slot.runtime !== runtime) throw failure();
    await verify(owner, signal);
    const practice: Practice = { deliver: practiceDeliver, report };
    owner.practice = practice;
    const practiceSignal = AbortSignal.any([owner.abort.signal, lifetime.signal]);
    try {
      await raceAbort(runtime.enable(), signal);
      await verify(owner, signal);
      if (owner.practice !== practice || owner.runtime !== slot) throw failure();
      return {
        down: () => raceAbort(runtime.down(), practiceSignal),
        up: () => raceAbort(runtime.up(), practiceSignal),
        dispose: async () => {
          if (owner.practice === practice) owner.practice = undefined;
          if (owner.runtime === slot) owner.runtime = undefined;
          await disposeSlot(slot);
        },
      };
    } catch (error) {
      if (owner.practice === practice) owner.practice = undefined;
      if (owner.runtime === slot) owner.runtime = undefined;
      await disposeSlot(slot).catch(() => {});
      throw error;
    }
  };

  const persistProgress = async (owner: Owner, value: unknown, input: AbortSignal) => {
    const signal = combine(owner, input);
    await verify(owner, signal);
    await owner.store.saveProgress(value, signal);
    await verify(owner, signal);
  };
  const saveCompletion = async (
    owner: Owner,
    value: { version: 1; shortcut: Shortcut },
    input: AbortSignal,
  ) => {
    const signal = combine(owner, input);
    await verify(owner, signal);
    await saveVoiceSetupShortcut(
      options.runtimeOptions.stateDir,
      owner.scope,
      value.shortcut,
      signal,
    );
    await verify(owner, signal);
    await owner.store.save(value, signal);
    await verify(owner, signal);
  };

  const open = (input: AbortSignal): Promise<OpenResult> => {
    if (disposed) return Promise.reject(failure());
    const controller = new AbortController();
    const signal = AbortSignal.any([input, controller.signal, lifetime.signal]);
    const start = generation;
    const predecessorClose = closing;
    opens.add(controller);
    const run = async (): Promise<OpenResult> => {
      try {
        signal.throwIfAborted();
        await raceAbort(predecessorClose, signal);
        signal.throwIfAborted();
        await raceAbort(options.suspendNormal(), signal);
        signal.throwIfAborted();
        if (disposed || generation !== start) throw failure();
        const value = await raceAbort(options.authorize(signal), signal);
        validate(value);
        signal.throwIfAborted();
        if (disposed || generation !== start) throw failure();
        if (active && active.key === value.key) {
          const owner = active;
          await verify(owner, signal);
          if (disposed || generation !== start) throw failure();
          const saved = await raceAbort(owner.store.loadState(), signal);
          await verify(owner, signal);
          return { host: owner.host, ...saved };
        }
        if (active) {
          const previous = active;
          active = undefined;
          await disposeOwner(previous);
          signal.throwIfAborted();
          if (disposed || generation !== start) throw failure();
        }
        let owner: Owner | undefined;
        try {
          owner = createOwner(value);
          const saved = await raceAbort(owner.store.loadState(), signal);
          await verify(owner, signal);
          if (disposed || generation !== start) throw failure();
          if (active) throw failure("Voice setup changed");
          active = owner;
          return { host: owner.host, ...saved };
        } catch (error) {
          if (owner) await disposeOwner(owner);
          throw error;
        }
      } finally {
        opens.delete(controller);
      }
    };
    const task = openQueue.then(run, run);
    openQueue = task.then(
      () => undefined,
      () => undefined,
    );
    pendingOpens.add(task);
    const settle = () => {
      pendingOpens.delete(task);
    };
    void task.then(settle, settle);
    return task;
  };

  const close = () => {
    generation++;
    const reason = failure();
    for (const controller of opens) controller.abort(reason);
    const owner = active;
    active = undefined;
    const pending = [...pendingOpens];
    const retirement = owner ? disposeOwner(owner) : Promise.resolve();
    const previous = closing;
    const task = (async () => {
      await previous;
      await retirement;
      await Promise.allSettled(pending);
    })();
    closing = task;
    void task.catch(() => {});
    return task;
  };

  return {
    open,
    async saveProgress(value: Parameters<Store["saveProgress"]>[0], input: AbortSignal) {
      const owner = active;
      if (!owner) throw failure("Open voice setup first");
      await persistProgress(owner, value, input);
    },
    close,
    dispose() {
      if (disposing) return disposing;
      disposed = true;
      lifetime.abort(failure());
      disposing = close();
      return disposing;
    },
  };
}
