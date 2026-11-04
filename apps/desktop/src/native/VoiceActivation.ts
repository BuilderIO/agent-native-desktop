type Identity = { key: string; scope: { workspaceId: string; accountId: string } };
export function createVoiceActivation<T extends { enable(): Promise<void> }>(options: {
  authorize(signal: AbortSignal): Promise<Identity>;
  completion(scope: Identity["scope"]): Promise<unknown | null>;
  runtime(expectedKey: string): Promise<T>;
  retire(runtime: T): Promise<void>;
  needsSetup(): void;
  enabled(runtime: T): void;
}) {
  let pending: AbortController | undefined;
  let previous: Promise<void> = Promise.resolve();
  return {
    cancel() {
      pending?.abort(new Error("Voice activation superseded"));
    },
    async enable(prepare: (runtime: T, signal: AbortSignal) => Promise<void>, input?: AbortSignal) {
      input?.throwIfAborted();
      pending?.abort(new Error("Voice activation superseded"));
      const owner = new AbortController();
      pending = owner;
      const signal = owner.signal;
      const abort = () => owner.abort(input?.reason);
      input?.addEventListener("abort", abort, { once: true });
      const predecessor = previous;
      let release!: () => void;
      previous = new Promise<void>((resolve) => {
        release = resolve;
      });
      let runtime: T | undefined;
      try {
        await predecessor;
        signal.throwIfAborted();
        const identity = await options.authorize(signal);
        const current = async () => {
          signal.throwIfAborted();
          const value = await options.authorize(signal);
          signal.throwIfAborted();
          if (value.key !== identity.key) throw new Error("Voice session changed");
        };
        signal.throwIfAborted();
        const completion = await options.completion(identity.scope);
        await current();
        if (!completion) {
          options.needsSetup();
          return false;
        }
        runtime = await options.runtime(identity.key);
        await current();
        await prepare(runtime, signal);
        await current();
        await runtime.enable();
        await current();
        options.enabled(runtime);
        return true;
      } catch (error) {
        if (runtime) await options.retire(runtime);
        throw error;
      } finally {
        input?.removeEventListener("abort", abort);
        release();
        if (pending === owner) pending = undefined;
      }
    },
  };
}
