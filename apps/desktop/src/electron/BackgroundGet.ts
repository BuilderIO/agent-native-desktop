// A Get owns its transfer or editor build through the final publication boundary.
/** `waiting` is a build that starts once another one finishes. */
export type GetStage = "downloading" | "installing" | "waiting" | "building";
type InstallRuntime<T> = (
  signal: AbortSignal,
  beforePublish: () => void,
  report: (stage: GetStage) => void,
) => Promise<T>;

export function createBackgroundGets(
  onStage: (
    app: string,
    stage: GetStage | null,
    startedAt: number,
    owner: Electron.WebContents,
  ) => void = () => {},
) {
  const pending = new Map<
    string,
    {
      app: string;
      owner: Electron.WebContents;
      cancel: () => boolean;
      drained: Promise<void>;
    }
  >();

  async function run<T>(
    app: string,
    requestId: string,
    owner: Electron.WebContents,
    install: InstallRuntime<T>,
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
    // oxlint-disable-next-line effecttsgo/global-date -- The elapsed timer shows wall time since the user pressed Get.
    const startedAt = Date.now();
    pending.set(requestId, { app, owner, cancel, drained: drained.promise });
    owner.once("destroyed", cancel);
    owner.once("render-process-gone", cancel);
    owner.once("did-navigate", cancel);
    try {
      onStage(app, "downloading", startedAt, owner);
      const result = await install(signal, beforePublish, (stage) => {
        if (!signal.aborted) onStage(app, stage, startedAt, owner);
      });
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (signal.aborted) return { setupIssue: "cancelled" as const };
      throw error;
    } finally {
      pending.delete(requestId);
      onStage(app, null, startedAt, owner);
      owner.removeListener("destroyed", cancel);
      owner.removeListener("render-process-gone", cancel);
      owner.removeListener("did-navigate", cancel);
      drained.resolve();
    }
  }

  return {
    run,
    start(
      app: string,
      requestId: string,
      owner: Electron.WebContents,
      install: InstallRuntime<string>,
    ) {
      return run(app, requestId, owner, async (signal, publish, report) => ({
        version: await install(signal, publish, report),
      }));
    },
    has(app: string) {
      return Array.from(pending.values()).some((job) => job.app === app);
    },
    ownerOf(app: string) {
      return Array.from(pending.values()).find((job) => job.app === app)?.owner;
    },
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
