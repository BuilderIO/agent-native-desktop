/**
 * Scores one follow-up at a time with the bundled model in a low-priority child process.
 * Loads on first use, unloads when idle, and answers `null` for anything it cannot score
 * so the caller can fall back to the linear classifier.
 */
// oxlint-disable effecttsgo/node-builtin-import -- Needs an IPC channel to a plain Node child, and
// stays free of platform services so turn analytics can create it anywhere.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";

import type { PrecisionReviewTriple } from "./PrecisionReviewClassifier.ts";
import precisionModelLaunch from "./precisionModelLaunch.json" with { type: "json" };

export interface PrecisionModelRequest {
  readonly id: number;
  readonly directory: string;
  readonly triple: PrecisionReviewTriple;
}

export type PrecisionModelReply =
  | {
      readonly id: number;
      readonly logit: number;
      readonly cutoff: number;
      readonly version: string;
      readonly peakRssKb: number;
    }
  | { readonly id: number; readonly failed: "load" | "inference" };

export interface PrecisionModelScore {
  readonly fired: boolean;
  readonly version: string;
}

export interface PrecisionModel {
  /** `null` when the model cannot answer. Never fails. */
  readonly score: (triple: PrecisionReviewTriple) => Effect.Effect<PrecisionModelScore | null>;
}

const MAX_PENDING = 4;
// A broken install or runtime stops costing anything after this many failures in a row.
const MAX_CONSECUTIVE_FAILURES = 3;

export interface PrecisionModelOptions {
  readonly workerPath?: string;
  readonly directory?: string;
  readonly timeout?: `${number} millis` | `${number} seconds`;
  readonly idle?: `${number} millis` | `${number} seconds`;
}

export const make = Effect.fn("PrecisionModel.make")(function* (
  options: PrecisionModelOptions = {},
) {
  const executablePath = yield* HostProcess.ExecutablePath;
  const isExecutable = yield* HostProcess.IsExecutable;
  const environment = yield* HostProcess.Environment;
  const scope = yield* Effect.scope;
  const fromSource = import.meta.url.endsWith(".ts");
  // Source runs sit one folder deeper than the bundle.
  const beside = (name: string) => NodeURL.fileURLToPath(new URL(name, import.meta.url));
  const workerPath =
    options.workerPath ??
    beside(fromSource ? "../precision-model-worker.ts" : "./precision-model-worker.mjs");
  const directory =
    options.directory ?? beside(fromSource ? "../../precision-model" : "./precision-model");
  const oneAtATime = yield* Semaphore.make(1);

  let child: NodeChildProcess.ChildProcess | undefined;
  let idleTimer: Fiber.Fiber<void> | undefined;
  let pending = 0;
  let failures = 0;
  let nextId = 0;
  // A single executable has no sibling script to run.
  let disabled = isExecutable;

  const unload = Effect.sync(() => {
    child?.kill("SIGKILL");
    child = undefined;
  });
  yield* Effect.addFinalizer(() => unload);

  const start = () => {
    const started = NodeChildProcess.spawn(
      executablePath,
      [
        ...(fromSource ? ["--experimental-strip-types"] : []),
        // These settings keep the peak down. Node's young heap can otherwise add 50 MB, and
        // Linux holds on to freed blocks. The packaged-build measurement reads the same file.
        ...precisionModelLaunch.execArgv,
        workerPath,
      ],
      {
        env: { ...environment, ...precisionModelLaunch.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        serialization: "advanced",
        windowsHide: true,
      },
    );
    const forget = () => {
      if (child === started) child = undefined;
    };
    started.on("error", forget);
    started.on("exit", forget);
    return started;
  };

  const ask = (request: PrecisionModelRequest) =>
    Effect.callback<PrecisionModelReply | null>((resume) => {
      const target = (child ??= start());
      const settle = (reply: PrecisionModelReply | null) => {
        cleanup();
        resume(Effect.succeed(reply));
      };
      const onMessage = (reply: PrecisionModelReply) => {
        if (reply.id === request.id) settle(reply);
      };
      const onGone = () => settle(null);
      const cleanup = () => {
        target.off("message", onMessage);
        target.off("exit", onGone);
        target.off("error", onGone);
      };
      target.on("message", onMessage);
      target.on("exit", onGone);
      target.on("error", onGone);
      target.send(request, (error) => {
        if (error) onGone();
      });
      return Effect.sync(cleanup);
    });

  const manifestPath = NodePath.join(directory, "manifest.json");

  const scoreNext = Effect.fn("PrecisionModel.scoreNext")(function* (
    triple: PrecisionReviewTriple,
  ) {
    // A build without a bundled model never starts a process.
    if (disabled || !NodeFS.existsSync(manifestPath)) return null;
    if (idleTimer) yield* Fiber.interrupt(idleTimer);
    const reply = yield* ask({ id: ++nextId, directory, triple }).pipe(
      Effect.timeoutOrElse({
        duration: options.timeout ?? "15 seconds",
        orElse: () => Effect.succeed(null),
      }),
    );
    if (reply === null || "failed" in reply) {
      // Native work cannot be cancelled, so a stuck or broken process is replaced.
      yield* unload;
      failures += 1;
      disabled = failures >= MAX_CONSECUTIVE_FAILURES || reply?.failed === "load";
      return null;
    }
    failures = 0;
    idleTimer = yield* Effect.sleep(options.idle ?? "60 seconds").pipe(
      Effect.andThen(unload),
      Effect.forkIn(scope),
    );
    return { fired: reply.logit >= reply.cutoff, version: reply.version };
  });

  const score = Effect.fn("PrecisionModel.score")(function* (triple: PrecisionReviewTriple) {
    if (disabled || pending >= MAX_PENDING) return null;
    pending += 1;
    return yield* oneAtATime.withPermit(scoreNext(triple)).pipe(
      Effect.catchCause(() => Effect.succeed(null)),
      Effect.ensuring(Effect.sync(() => (pending -= 1))),
    );
  });

  return { score } satisfies PrecisionModel;
});
