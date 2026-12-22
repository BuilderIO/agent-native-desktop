// oxlint-disable effecttsgo/node-builtin-import -- The reload preference file and the Apple Event quit live outside Effect services.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";

/** What one separate-window app needs so Desktop can reload it. Each manager already knows these. */
export interface NativeReloadAdapter {
  /** The isolated instance Desktop started, never a copy the user opened on their own. */
  readonly runningPid: () => Promise<number | undefined>;
  /** Changes whenever the files or settings the running app loads at start change. */
  readonly fingerprint: () => Promise<string>;
  /** `context` is whatever the caller passes to reload, such as the window that asked. */
  readonly launch: (context?: unknown) => Promise<unknown>;
  /**
   * Applies the pending change inside the running isolated process, without quitting it. Resolve
   * "applied" only after Desktop verified the pid, the managed executable, the isolated config and
   * the live result. Anything else is "unverified". With `background` set the call must never raise
   * a macOS Automation prompt or touch an app window.
   */
  readonly apply?: (
    pid: number,
    options: { background: boolean },
  ) => Promise<"applied" | "unverified">;
  /**
   * False for an app that must never be asked to quit, such as a terminal that may hold the user's
   * sessions. Its change is applied in place, or left pending for the user to apply.
   */
  readonly canQuit?: boolean;
}

/** How a change reaches the running app: by restarting it, inside it, or by the user. */
export type NativeApplyMode = "restart" | "in-place" | "manual";

export interface NativeReloadStatus {
  readonly running: boolean;
  readonly changesPending: boolean;
  readonly autoReload: boolean;
  /** Names the pending change, so a reload that the user declined is not retried for the same change. */
  readonly changeToken: string | null;
  readonly applyMode: NativeApplyMode;
}

export interface NativeReloadResult extends NativeReloadStatus {
  /**
   * "applied" changed the running app in place. "pending" means Desktop could not verify a safe
   * apply and left the app untouched, so the user applies the change in the app's own window.
   * "blocked" left the app as it was, or could not start it.
   */
  readonly reload: "reloaded" | "opened" | "applied" | "pending" | "blocked";
}

export interface NativeReloadRequest {
  /** True when nobody asked: an automatic apply must stay invisible and never prompt. */
  readonly background?: boolean;
}

interface Saved {
  autoReload: Record<string, boolean>;
  baselines: Record<string, { pid: number; fingerprint: string }>;
}

export interface NativeReloadOptions {
  readonly filePath: string;
  readonly adapters: ReadonlyMap<string, NativeReloadAdapter>;
  /** Asks the app to quit the way Cmd+Q does. Resolves false when the process cannot be asked. */
  readonly requestQuit?: (pid: number) => Promise<boolean>;
  readonly isAlive?: (pid: number) => boolean;
  readonly quitTimeoutMs?: number;
  readonly pollMs?: number;
}

function processIsAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// JXA runs the Cocoa call in-process, so it needs no Automation permission. Reading `terminate`
// sends the quit Apple Event, which makes the app raise its own "save changes?" sheet when needed.
// Only the process id Desktop started is asked, never every app with the same bundle id.
function askToQuit(pid: number): Promise<boolean> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return Promise.resolve(false);
  const script = `ObjC.import('AppKit'); const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}); if (app) { app.terminate; 'sent' } else { 'missing' }`;
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", script],
      { timeout: 10_000 },
      (error, stdout) => resolve(!error && stdout.trim() === "sent"),
    );
  });
}

export function createNativeAppReload(options: NativeReloadOptions) {
  const requestQuit = options.requestQuit ?? askToQuit;
  const isAlive = options.isAlive ?? processIsAlive;
  const quitTimeoutMs = options.quitTimeoutMs ?? 45_000;
  const pollMs = options.pollMs ?? 250;
  const queues = new Map<string, Promise<unknown>>();
  // Apps share one preference file. Every change re-reads it under this lock, so one app's write
  // never replaces another app's baseline or auto-reload choice.
  let fileLock: Promise<unknown> = Promise.resolve();

  function adapterFor(id: string) {
    const adapter = options.adapters.get(id);
    if (!adapter) throw new Error("Choose a supported native app.");
    return adapter;
  }

  async function read(): Promise<Saved> {
    try {
      const parsed = JSON.parse(await NodeFSP.readFile(options.filePath, "utf8")) as Partial<Saved>;
      return {
        autoReload:
          typeof parsed.autoReload === "object" && parsed.autoReload ? parsed.autoReload : {},
        baselines: typeof parsed.baselines === "object" && parsed.baselines ? parsed.baselines : {},
      };
    } catch {
      return { autoReload: {}, baselines: {} };
    }
  }

  async function write(next: Saved) {
    await NodeFSP.mkdir(NodePath.dirname(options.filePath), { recursive: true, mode: 0o700 });
    const temp = `${options.filePath}.${process.pid}.tmp`;
    await NodeFSP.writeFile(temp, JSON.stringify(next), { mode: 0o600 });
    await NodeFSP.rename(temp, options.filePath);
  }

  function update(change: (saved: Saved) => Saved) {
    const task = fileLock.catch(() => {}).then(async () => write(change(await read())));
    fileLock = task;
    return task;
  }

  function modeOf(adapter: NativeReloadAdapter): NativeApplyMode {
    return adapter.apply ? "in-place" : adapter.canQuit === false ? "manual" : "restart";
  }

  async function snapshot(id: string): Promise<NativeReloadStatus> {
    const adapter = adapterFor(id);
    await fileLock.catch(() => {});
    const saved = await read();
    const autoReload = saved.autoReload[id] === true;
    const applyMode = modeOf(adapter);
    const pid = await adapter.runningPid();
    if (pid === undefined) {
      return { running: false, changesPending: false, autoReload, changeToken: null, applyMode };
    }
    const fingerprint = await adapter.fingerprint();
    const baseline = saved.baselines[id];
    // The first look at a new process counts as what it loaded, so only later changes are pending.
    if (baseline?.pid !== pid) {
      await update((latest) => ({
        ...latest,
        baselines: { ...latest.baselines, [id]: { pid, fingerprint } },
      }));
      return { running: true, changesPending: false, autoReload, changeToken: null, applyMode };
    }
    const changesPending = baseline.fingerprint !== fingerprint;
    return {
      running: true,
      changesPending,
      autoReload,
      changeToken: changesPending ? fingerprint : null,
      applyMode,
    };
  }

  function queued<T>(id: string, work: () => Promise<T>): Promise<T> {
    const task = (queues.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    queues.set(id, task);
    void task.then(
      () => queues.get(id) === task && queues.delete(id),
      () => queues.get(id) === task && queues.delete(id),
    );
    return task;
  }

  async function waitForExit(pid: number) {
    for (let waited = 0; waited <= quitTimeoutMs; waited += pollMs) {
      if (!isAlive(pid)) return true;
      // oxlint-disable-next-line effecttsgo/global-timers -- The wait polls a process Desktop does not own, so there is no event to await.
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    return !isAlive(pid);
  }

  const baseline = (id: string, pid: number, fingerprint: string) =>
    update((saved) => ({
      ...saved,
      baselines: { ...saved.baselines, [id]: { pid, fingerprint } },
    }));

  async function reload(
    id: string,
    context?: unknown,
    request: NativeReloadRequest = {},
  ): Promise<NativeReloadResult> {
    const adapter = adapterFor(id);
    return queued(id, async () => {
      const pid = await adapter.runningPid();
      // What the app will load is at least this. A change made while it reloads stays pending.
      const loaded = await adapter.fingerprint();
      if (pid !== undefined) {
        if (adapter.apply) {
          const outcome = await adapter.apply(pid, { background: request.background === true });
          if (outcome === "applied" && (await adapter.runningPid()) === pid) {
            await baseline(id, pid, loaded);
            return { ...(await snapshot(id)), reload: "applied" as const };
          }
        }
        if (adapter.canQuit === false) {
          return { ...(await snapshot(id)), reload: "pending" as const };
        }
        // The app's own save sheet is the guard: a refused or unsent quit leaves it running and untouched.
        if (!(await requestQuit(pid)) || !(await waitForExit(pid))) {
          return { ...(await snapshot(id)), reload: "blocked" as const };
        }
      }
      await adapter.launch(context);
      const nextPid = await adapter.runningPid();
      // Never report an app as opened or reloaded when nothing is running.
      if (nextPid === undefined) return { ...(await snapshot(id)), reload: "blocked" as const };
      await baseline(id, nextPid, loaded);
      return {
        ...(await snapshot(id)),
        reload: pid === undefined ? ("opened" as const) : ("reloaded" as const),
      };
    });
  }

  async function setAutoReload(id: string, enabled: boolean): Promise<NativeReloadStatus> {
    adapterFor(id);
    await update((saved) => ({ ...saved, autoReload: { ...saved.autoReload, [id]: enabled } }));
    return snapshot(id);
  }

  return { status: snapshot, reload, setAutoReload };
}

export type NativeAppReload = ReturnType<typeof createNativeAppReload>;
