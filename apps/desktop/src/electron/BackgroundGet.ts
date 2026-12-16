// A background Get owns its transfer, never a tab, guest process or editable workspace.
type InstallRuntime = (signal: AbortSignal, beforePublish: () => void) => Promise<string>;

export function createBackgroundGets() {
  const pending = new Map<
    string,
    {
      app: string;
      owner: Electron.WebContents;
      cancel: () => boolean;
      drained: Promise<void>;
    }
  >();

  async function start(
    app: string,
    requestId: string,
    owner: Electron.WebContents,
    install: InstallRuntime,
  ) {
    if (owner.isDestroyed()) throw new Error("App window closed.");
    if (pending.has(requestId) || Array.from(pending.values()).some((job) => job.app === app))
      throw new Error("App setup is already in progress.");
    const controller = new AbortController();
    const { signal } = controller;
    const drained = Promise.withResolvers<void>();
    let publishing = false;
    function cancel() {
      if (publishing) return false;
      controller.abort();
      return true;
    }
    function beforePublish() {
      // No await between this boundary and committing the fully staged runtime.
      signal.throwIfAborted();
      publishing = true;
    }
    pending.set(requestId, { app, owner, cancel, drained: drained.promise });
    owner.once("destroyed", cancel);
    owner.once("render-process-gone", cancel);
    owner.once("did-navigate", cancel);
    try {
      const version = await install(signal, beforePublish);
      signal.throwIfAborted();
      return { version };
    } catch (error) {
      if (signal.aborted) return { setupIssue: "cancelled" as const };
      throw error;
    } finally {
      pending.delete(requestId);
      owner.removeListener("destroyed", cancel);
      owner.removeListener("render-process-gone", cancel);
      owner.removeListener("did-navigate", cancel);
      drained.resolve();
    }
  }

  return {
    start,
    async cancel(requestId: string | undefined, owner: Electron.WebContents | undefined) {
      const job = requestId && pending.get(requestId);
      if (!job || job.owner !== owner) return { cancelled: false };
      const cancelled = job.cancel();
      await job.drained;
      return { cancelled };
    },
    async dispose() {
      const jobs = Array.from(pending.values());
      for (const job of jobs) job.cancel();
      await Promise.all(jobs.map((job) => job.drained));
    },
  };
}
