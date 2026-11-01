import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

export class ChromeClientError extends Error {
  readonly code: "unavailable" | "cancelled" | "timeout" | "protocol" | "upstream";
  constructor(code: "unavailable" | "cancelled" | "timeout" | "protocol" | "upstream") {
    super(`Chrome service ${code}`);
    this.code = code;
  }
}
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function createChromeClient(options: {
  executable: string;
  args: string[];
  timeoutMs?: number;
}) {
  const child = NodeChildProcess.spawn(options.executable, options.args, {
    env: {
      PATH: [NodePath.dirname(process.execPath), "/usr/bin", "/bin"].join(NodePath.delimiter),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.resume();
  let closed = false,
    id = 0,
    bytes = 0;
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
  function close(code: ChromeClientError["code"] = "unavailable") {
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
    for (const p of pending.values()) p.reject(new ChromeClientError(code));
    pending.clear();
  }
  child.on("error", () => close());
  child.on("close", () => close());
  child.stdin.on("error", () => close());
  child.stdout.on("data", (chunk: Buffer) => {
    for (const b of chunk) {
      bytes = b === 10 ? 0 : bytes + 1;
      if (bytes > 2_000_000) {
        close("protocol");
        break;
      }
    }
  });
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      const msg: unknown = JSON.parse(line);
      if (!record(msg) || msg.jsonrpc !== "2.0") return close("protocol");
      if (typeof msg.id !== "number") return;
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if ("error" in msg || !("result" in msg)) p.reject(new ChromeClientError("upstream"));
      else p.resolve(msg.result);
    } catch {
      close("protocol");
    }
  });
  function request(method: string, params: object, signal: AbortSignal): Promise<unknown> {
    if (closed) return Promise.reject(new ChromeClientError("unavailable"));
    if (signal.aborted) return Promise.reject(new ChromeClientError("cancelled"));
    if (pending.size >= 16) return Promise.reject(new ChromeClientError("unavailable"));
    const requestId = ++id,
      payload = JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params });
    if (Buffer.byteLength(payload) > 64_000)
      return Promise.reject(new ChromeClientError("protocol"));
    return new Promise((resolve, reject) => {
      const abort = () => close("cancelled");
      const timer = setTimeout(() => close("timeout"), options.timeoutMs ?? 15000);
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
      child.stdin.write(payload + "\n", (err) => {
        if (err) close();
      });
    });
  }
  const signal = new AbortController().signal;
  const ready = request(
    "initialize",
    {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "agent-native", version: "1" },
    },
    signal,
  )
    .then((result) => {
      if (!record(result) || result.protocolVersion !== "2025-03-26")
        throw new ChromeClientError("protocol");
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
      );
    })
    .catch((err) => {
      close();
      throw err;
    });
  void ready.catch(() => {});
  return {
    async listTools() {
      await ready;
      const value = await request("tools/list", {}, signal);
      if (!record(value) || !Array.isArray(value.tools)) throw new ChromeClientError("protocol");
      return value.tools
        .map((v: unknown) => (record(v) && typeof v.name === "string" ? v.name : ""))
        .filter(Boolean);
    },
    async call(name: string, args: Record<string, unknown>, callSignal: AbortSignal) {
      await ready;
      return request("tools/call", { name, arguments: args }, callSignal);
    },
    close,
  };
}
