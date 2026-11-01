import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";
import * as NodeEvents from "node:events";
import * as NodeURL from "node:url";
import type { SpawnHelper } from "../host.ts";

const helperPath = NodeURL.fileURLToPath(new URL("./private-helper.ts", import.meta.url));
const mac = (token: string, role: string, nonce: string) =>
  NodeCrypto.createHmac("sha256", token).update(`${role}:${nonce}`).digest("hex");
const equal = (a: unknown, b: string) =>
  typeof a === "string" &&
  /^[0-9a-f]{64}$/.test(a) &&
  NodeCrypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

/** Spawn only the bundled bootstrap; the token travels over an inherited private pipe. */
export const spawnPrivateHelper: SpawnHelper = async (token, signal) => {
  if (signal.aborted) throw new Error("Native host closed");
  const child = NodeChildProcess.spawn(process.execPath, [helperPath], {
    stdio: ["pipe", "pipe", "ignore", "pipe"],
    env: { NODE_NO_WARNINGS: "1", ELECTRON_RUN_AS_NODE: "1" },
  });
  await NodeEvents.once(child, "spawn");
  if (signal.aborted) {
    child.kill("SIGKILL");
    await NodeEvents.once(child, "exit");
    throw new Error("Native host closed");
  }
  const secretPipe = child.stdio[3];
  if (!secretPipe || !("end" in secretPipe)) throw new Error("Missing helper secret pipe");
  secretPipe.end(token);
  const lines = NodeReadline.createInterface({ input: child.stdout! });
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
            NodeEvents.once(controller.signal, "abort").then(() => {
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

async function stopChild(
  child: NodeChildProcess.ChildProcess,
  lines: ReturnType<typeof NodeReadline.createInterface>,
) {
  lines.close();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = NodeEvents.once(child, "exit").then(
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
