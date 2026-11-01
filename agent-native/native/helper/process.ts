import { spawn, type ChildProcess } from "node:child_process";
import { createHmac, timingSafeEqual } from "node:crypto";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import type { SpawnHelper } from "../host.ts";

const helperPath = fileURLToPath(new URL("./private-helper.ts", import.meta.url));
const mac = (token: string, role: string, nonce: string) =>
  createHmac("sha256", token).update(`${role}:${nonce}`).digest("hex");
const equal = (a: unknown, b: string) =>
  typeof a === "string" &&
  /^[0-9a-f]{64}$/.test(a) &&
  timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

/** Spawn only the bundled bootstrap; the token travels over an inherited private pipe. */
export const spawnPrivateHelper: SpawnHelper = async (token, signal) => {
  if (signal.aborted) throw new Error("Native host closed");
  const child = spawn(process.execPath, [helperPath], {
    stdio: ["pipe", "pipe", "ignore", "pipe"],
    env: { NODE_NO_WARNINGS: "1", ELECTRON_RUN_AS_NODE: "1" },
  });
  await once(child, "spawn");
  if (signal.aborted) {
    child.kill("SIGKILL");
    await once(child, "exit");
    throw new Error("Native host closed");
  }
  const secretPipe = child.stdio[3];
  if (!secretPipe || !("end" in secretPipe)) throw new Error("Missing helper secret pipe");
  secretPipe.end(token);
  const lines = createInterface({ input: child.stdout! });
  const iterator = lines[Symbol.asyncIterator]();
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= stopChild(child, lines));
  return {
    async authenticate(actual, abort) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const onAbort = () => controller.abort();
      abort.addEventListener("abort", onAbort, { once: true });
      if (abort.aborted) controller.abort();
      try {
        const read = async () => {
          const result = await Promise.race([
            iterator.next(),
            once(controller.signal, "abort").then(() => {
              throw new Error("Helper handshake aborted or timed out");
            }),
          ]);
          if (result.done || result.value.length > 1024)
            throw new Error("Invalid helper handshake");
          return JSON.parse(result.value) as Record<string, unknown>;
        };
        const hello = await read();
        if (
          typeof hello.nonce !== "string" ||
          !/^[0-9a-f]{64}$/.test(hello.nonce) ||
          !equal(hello.proof, mac(actual, "helper", hello.nonce))
        )
          throw new Error("Helper authentication failed");
        child.stdin!.write(JSON.stringify({ proof: mac(actual, "host", hello.nonce) }) + "\n");
        const ready = await read();
        if (!equal(ready.ready, mac(actual, "ready", hello.nonce)))
          throw new Error("Helper authentication failed");
      } finally {
        clearTimeout(timer);
        abort.removeEventListener("abort", onAbort);
      }
    },
    stop,
  };
};

async function stopChild(child: ChildProcess, lines: ReturnType<typeof createInterface>) {
  lines.close();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit").then(
    () => undefined,
    () => undefined,
  );
  child.stdin?.end();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    exited,
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 1000);
    }),
  ]);
  if (timer) clearTimeout(timer);
  if (child.exitCode === null && child.signalCode === null) await exited;
}
