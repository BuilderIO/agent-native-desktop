// oxlint-disable effecttsgo/node-builtin-import -- Node IPC keeps binary images off disk and the command line.
import type { ImageEditError } from "@t3tools/contracts/environmentHttp";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

type Crop = { image: Uint8Array; mask: Uint8Array };
type Response = Crop | { image: string } | { error: ImageEditError };

export const makePixelWorker = Effect.gen(function* () {
  const executable = yield* HostProcess.ExecutablePath;
  const bundled = yield* HostProcess.IsExecutable;
  const entry = NodeURL.fileURLToPath(
    new URL(import.meta.url.endsWith(".ts") ? "../../bin.ts" : "./bin.mjs", import.meta.url),
  );
  return (signal: AbortSignal) =>
    Effect.acquireRelease(
      Effect.try({
        try: () => {
          const child = NodeChildProcess.spawn(
            executable,
            [...(bundled ? [] : [entry]), "__image-edit-pixels"],
            {
              env: { ELECTRON_RUN_AS_NODE: "1" },
              stdio: ["ignore", "ignore", "ignore", "ipc"],
              serialization: "advanced",
              timeout: 300000,
            },
          );
          const stop = () => {
            if (child.exitCode === null && !child.killed) child.kill();
          };
          child.on("error", stop);
          signal.addEventListener("abort", stop, { once: true });
          function exchange(message: { image: string; mask: string } | Uint8Array) {
            return Effect.tryPromise({
              try: () =>
                new Promise<Exclude<Response, { error: ImageEditError }>>((resolve, reject) => {
                  if (signal.aborted || !child.connected) return reject("failed");
                  const close = () => reject("failed");
                  child.once("close", close);
                  child.once("message", (reply: Response) => {
                    child.off("close", close);
                    if ("error" in reply) reject(reply.error);
                    else resolve(reply);
                  });
                  child.send(message, (error) => {
                    if (error) reject("failed");
                  });
                }),
              catch: (error): ImageEditError =>
                signal.aborted
                  ? "cancelled"
                  : error === "too_large" || error === "invalid_image" || error === "timeout"
                    ? error
                    : "failed",
            });
          }
          return {
            prepare: (image: string, mask: string) =>
              exchange({ image, mask }).pipe(
                Effect.filterOrFail(
                  (reply): reply is Crop => "mask" in reply,
                  () => "failed" as const,
                ),
              ),
            blend: (bytes: Uint8Array) =>
              exchange(bytes).pipe(
                Effect.flatMap((reply) =>
                  typeof reply.image === "string"
                    ? Effect.succeed(reply.image)
                    : Effect.fail("failed" as const),
                ),
              ),
            close: () => {
              signal.removeEventListener("abort", stop);
              stop();
            },
          };
        },
        catch: (): ImageEditError => "failed",
      }),
      (worker) => Effect.sync(worker.close),
    );
});
