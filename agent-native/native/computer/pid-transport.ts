import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type { ComputerTransport } from "./bridge.ts";

type Identity = Readonly<{ pid: number; bundleId: string; bundlePath: string; targetKey: string }>;
/** The executable and identity must come exclusively from the desktop host. */
export function createPidTransport(options: {
  executable: string;
  identity: Identity;
  timeoutMs?: number;
}): ComputerTransport & { readonly terminated: Promise<void> } {
  const identity = Object.freeze({ ...options.identity });
  if (
    !NodePath.isAbsolute(options.executable) ||
    !NodePath.isAbsolute(identity.bundlePath) ||
    !Number.isSafeInteger(identity.pid) ||
    identity.pid <= 1 ||
    !identity.bundleId ||
    !identity.targetKey ||
    [identity.bundleId, identity.bundlePath, identity.targetKey].some(
      (x) => x.length > 4096 || x.includes("\0"),
    )
  )
    throw new Error("Invalid target identity");
  const timeoutMs = options.timeoutMs ?? 15000;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000)
    throw new Error("Invalid timeout");
  const child = NodeChildProcess.spawn(
    options.executable,
    [String(identity.pid), identity.bundleId, identity.bundlePath],
    { env: { PATH: "/usr/bin:/bin" }, stdio: ["pipe", "pipe", "pipe"] },
  );
  const terminated = new Promise<void>((resolve) => child.once("close", () => resolve()));
  child.stderr.resume();
  let closed = false,
    id = 0,
    bytes = 0;
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  const close = () => {
    if (closed) return;
    closed = true;
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 1000);
      timer.unref();
      child.once("exit", () => clearTimeout(timer));
    }
    for (const p of pending.values()) p.reject(new Error("Computer service unavailable"));
    pending.clear();
  };
  child.on("error", close);
  child.on("close", close);
  child.stdin.on("error", close);
  child.stdout.on("data", (chunk: Buffer) => {
    for (const b of chunk) {
      if (b === 10) bytes = 0;
      else if (++bytes > 200000) {
        close();
        break;
      }
    }
  });
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      const msg: unknown = JSON.parse(line);
      if (
        !msg ||
        typeof msg !== "object" ||
        !("id" in msg) ||
        typeof msg.id !== "number" ||
        !("result" in msg)
      ) {
        close();
        return;
      }
      const p = pending.get(msg.id);
      if (!p) {
        close();
        return;
      }
      pending.delete(msg.id);
      p.resolve(msg.result);
    } catch {
      close();
    }
  });
  return {
    call(name, args, signal) {
      if (closed || signal.aborted)
        return Promise.reject(new Error("Computer service unavailable"));
      if (!["query", "click", "set_value"].includes(name) || args.app !== identity.targetKey)
        return Promise.reject(new Error("Invalid computer target"));
      const { app: _app, ...rest } = args;
      const allowed =
        name === "query"
          ? ["text", "role"]
          : name === "click"
            ? ["element_index"]
            : ["element_index", "value"];
      if (
        Object.keys(rest).some((key) => !allowed.includes(key)) ||
        Object.values(rest).some((x) => typeof x !== "string" || x.length > 4096) ||
        (name === "query"
          ? !rest.text && !rest.role
          : typeof rest.element_index !== "string" || !/^\d{1,3}$/.test(rest.element_index)) ||
        (name === "set_value" && typeof rest.value !== "string")
      )
        return Promise.reject(new Error("Invalid computer request"));
      const requestId = ++id;
      return new Promise((resolve, reject) => {
        const abort = () => close();
        const timer = setTimeout(close, timeoutMs);
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
        };
        pending.set(requestId, {
          resolve: (v) => {
            finish();
            resolve(v);
          },
          reject: (e) => {
            finish();
            reject(e);
          },
        });
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) {
          close();
          return;
        }
        child.stdin.write(JSON.stringify({ id: requestId, name, args: rest }) + "\n", (error) => {
          if (error) close();
        });
      });
    },
    close,
    terminated,
  };
}
