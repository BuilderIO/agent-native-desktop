// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers, effecttsgo/global-timers-in-effect -- Native child adapter owns Vite IPC readiness and bounded shutdown timers.
import * as NodeChildProcess from "node:child_process";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import {
  CustomAppError,
  type CustomAppLocalPreview,
  type CustomAppPreviewMode,
} from "@t3tools/contracts/customApps";

export class LocalAppPreview extends Context.Service<
  LocalAppPreview,
  {
    readonly start: (
      appId: string,
      appPath: string,
      runnerPath: string,
      mode: CustomAppPreviewMode,
      env?: Readonly<Record<string, string>>,
    ) => Effect.Effect<string, CustomAppError>;
    readonly stop: (appId: string) => Effect.Effect<void>;
    readonly running: () => ReadonlyMap<string, CustomAppLocalPreview>;
    readonly changes: Stream.Stream<string>;
  }
>()("t3/customApps/LocalAppPreview") {}

const make = Effect.gen(function* () {
  type Entry = {
    child: NodeChildProcess.ChildProcess;
    mode: CustomAppPreviewMode;
    url?: string;
    closed: Promise<void>;
  };
  const processes = new Map<string, Entry>();
  const changes = yield* Queue.unbounded<string>();
  const stop = Effect.fn("LocalAppPreview.stop")(function* (appId: string) {
    const entry = processes.get(appId);
    if (!entry) return;
    processes.delete(appId);
    yield* Effect.promise(async () => {
      entry.child.kill("SIGTERM");
      const timeout = setTimeout(() => entry.child.kill("SIGKILL"), 1500);
      try {
        await entry.closed;
      } finally {
        clearTimeout(timeout);
      }
    });
    yield* Queue.offer(changes, appId);
  });
  yield* Effect.addFinalizer(() => Effect.forEach([...processes.keys()], stop, { discard: true }));
  const start = Effect.fn("LocalAppPreview.start")(function* (
    appId: string,
    appPath: string,
    runnerPath: string,
    mode: CustomAppPreviewMode,
    extraEnv: Readonly<Record<string, string>> = {},
  ) {
    const running = processes.get(appId);
    if (running?.url && running.mode === mode) return running.url;
    if (running) yield* stop(appId);
    let failure: string | undefined;
    const url = yield* Effect.tryPromise({
      try: () =>
        new Promise<string>((resolve, reject) => {
          // Only toolchain/OS settings and the caller's own values reach the preview process;
          // provider and database secrets from the server environment do not.
          const env = {
            ...Object.fromEntries(
              ["PATH", "HOME", "TMPDIR", "SystemRoot", "ELECTRON_RUN_AS_NODE"].flatMap((key) =>
                process.env[key] ? [[key, process.env[key]!]] : [],
              ),
            ),
            ...extraEnv,
          };
          const child = NodeChildProcess.spawn(process.execPath, [runnerPath, appPath, appId], {
            cwd: appPath,
            env,
            stdio: ["ignore", "pipe", "ignore", "ipc"],
          });
          const closed = new Promise<void>((done) => child.once("close", () => done()));
          const entry: Entry = { child, mode, closed };
          processes.set(appId, entry);
          let buffer = "";
          const timeout = setTimeout(() => {
            child.kill("SIGTERM");
            reject(new Error("Preview startup timed out"));
          }, 120_000);
          child.once("error", reject);
          child.once("close", () => {
            clearTimeout(timeout);
            if (processes.get(appId) === entry) processes.delete(appId);
            Queue.offerUnsafe(changes, appId);
            reject(new Error("Preview exited before becoming ready"));
          });
          child.stdout?.on("data", (chunk: Buffer) => {
            buffer += chunk.toString();
            for (let newline; (newline = buffer.indexOf("\n")) >= 0;) {
              const line = buffer.slice(0, newline);
              buffer = buffer.slice(newline + 1);
              if (line.startsWith("LOCAL_PREVIEW_ERROR "))
                failure = line.slice("LOCAL_PREVIEW_ERROR ".length).slice(0, 400);
              if (!line.startsWith("LOCAL_PREVIEW ")) continue;
              const candidate = line.slice("LOCAL_PREVIEW ".length);
              if (!new RegExp(`^http://127\\.0\\.0\\.1:[0-9]+/${appId}$`).test(candidate)) continue;
              entry.url = candidate;
              clearTimeout(timeout);
              resolve(candidate);
            }
            if (buffer.length > 4096) buffer = "";
          });
        }),
      catch: (cause) =>
        new CustomAppError({
          operation: "start local preview",
          reason: "command",
          cause,
          ...(failure ? { detail: failure } : {}),
        }),
    }).pipe(Effect.onError(() => stop(appId)));
    return url;
  });
  return LocalAppPreview.of({
    start,
    stop,
    running: () =>
      new Map(
        [...processes].flatMap(([id, { url, mode }]) =>
          url ? [[id, { url, mode }] as const] : [],
        ),
      ),
    changes: Stream.fromQueue(changes),
  });
});
export const layer = Layer.effect(LocalAppPreview, make);
