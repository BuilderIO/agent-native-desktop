import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";
import * as NodePath from "node:path";
import type { CallerContext } from "../../runtime/core.ts";

export type ComputerOperation =
  | { kind: "query"; text?: string; role?: string }
  | { kind: "click"; snapshotId: string; elementIndex: string }
  | { kind: "set_value"; snapshotId: string; elementIndex: string; value: string };
export type ComputerTransport = {
  call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  close(): void;
};
/** Host must derive the app and validate mode, app/origin scope and the live semantic target from trusted evidence. */
export type ComputerPolicy = (
  context: CallerContext,
  operation: ComputerOperation,
  signal: AbortSignal,
) => Promise<{ app: string; scopeVersion: string }>;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const validString = (value: unknown, max = 1024): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= max;
function parse(
  input: unknown,
  capability: "computer.observe@1" | "computer.control@1",
): ComputerOperation {
  if (!isRecord(input)) throw new Error("Invalid computer operation");
  const keys = Object.keys(input);
  if (
    capability === "computer.observe@1" &&
    input.kind === "query" &&
    keys.every((k) => ["kind", "text", "role"].includes(k)) &&
    (validString(input.text) || validString(input.role)) &&
    (input.text === undefined || validString(input.text)) &&
    (input.role === undefined || validString(input.role))
  )
    return {
      kind: "query",
      ...(input.text === undefined ? {} : { text: input.text as string }),
      ...(input.role === undefined ? {} : { role: input.role as string }),
    };
  if (
    capability === "computer.control@1" &&
    (input.kind === "click" || input.kind === "set_value") &&
    keys.every((k) =>
      [
        "kind",
        "snapshotId",
        "elementIndex",
        ...(input.kind === "set_value" ? ["value"] : []),
      ].includes(k),
    ) &&
    validString(input.snapshotId, 100) &&
    validString(input.elementIndex, 100)
  ) {
    if (input.kind === "click")
      return { kind: "click", snapshotId: input.snapshotId, elementIndex: input.elementIndex };
    if (typeof input.value === "string" && input.value.length <= 4096)
      return {
        kind: "set_value",
        snapshotId: input.snapshotId,
        elementIndex: input.elementIndex,
        value: input.value,
      };
  }
  throw new Error("Invalid computer operation");
}
function queryIndexes(value: unknown): Set<string> {
  if (
    !isRecord(value) ||
    value.isError === true ||
    !Array.isArray(value.content) ||
    value.content.length !== 1
  )
    throw new Error("Invalid computer query result");
  const item: unknown = value.content[0];
  if (!isRecord(item) || item.type !== "text" || typeof item.text !== "string")
    throw new Error("Invalid computer query result");
  let data: unknown;
  try {
    data = JSON.parse(item.text);
  } catch {
    throw new Error("Invalid computer query result");
  }
  if (!isRecord(data) || !Array.isArray(data.matches) || data.matches.length > 100)
    throw new Error("Invalid computer query result");
  const indexes = new Set<string>();
  for (const match of data.matches) {
    if (!isRecord(match) || !Number.isSafeInteger(match.index) || (match.index as number) < 0)
      throw new Error("Invalid computer query target");
    indexes.add(String(match.index));
  }
  return indexes;
}
const contextKey = (c: CallerContext) =>
  JSON.stringify([
    c.connection,
    c.identity,
    c.environmentId,
    c.sessionId,
    c.threadId,
    c.runId,
    c.target,
    c.generation,
  ]);
/** Register only when transport and trusted policy are available. Values fit createAuthenticatedBridge handlers. */
export function createComputerHandlers(options: {
  transport: ComputerTransport;
  policy: ComputerPolicy;
  now?: () => number;
}) {
  const snapshots = new Map<
    string,
    { context: string; app: string; scope: string; indexes: Set<string>; expires: number }
  >();
  let queue: Promise<void> = Promise.resolve();
  const now = options.now ?? Date.now;
  const execute = (
    capability: "computer.observe@1" | "computer.control@1",
    context: CallerContext,
    signal: AbortSignal,
    input: unknown,
  ) => {
    const work = async () => {
      const operation = parse(input, capability);
      if (signal.aborted) throw new Error("Computer operation revoked");
      const scope = await options.policy(context, operation, signal);
      if (signal.aborted || !validString(scope.app, 255) || !validString(scope.scopeVersion, 255))
        throw new Error("Computer scope unavailable");
      const owner = contextKey(context);
      if (operation.kind === "query") {
        const value = await options.transport.call(
          "query",
          {
            app: scope.app,
            ...(operation.text ? { text: operation.text } : {}),
            ...(operation.role ? { role: operation.role } : {}),
          },
          signal,
        );
        if (signal.aborted) throw new Error("Computer operation revoked");
        snapshots.clear();
        const indexes = queryIndexes(value);
        const snapshotId = NodeCrypto.randomUUID();
        snapshots.set(snapshotId, {
          context: owner,
          app: scope.app,
          scope: scope.scopeVersion,
          indexes,
          expires: now() + 30000,
        });
        return { snapshotId, value };
      }
      const snapshot = snapshots.get(operation.snapshotId);
      snapshots.clear();
      if (
        !snapshot ||
        snapshot.context !== owner ||
        snapshot.app !== scope.app ||
        snapshot.scope !== scope.scopeVersion ||
        !snapshot.indexes.has(operation.elementIndex) ||
        snapshot.expires <= now()
      )
        throw new Error("Computer target is stale or outside scope");
      const args = {
        app: scope.app,
        element_index: operation.elementIndex,
        ...(operation.kind === "set_value" ? { value: operation.value } : {}),
      };
      const result = await options.transport.call(operation.kind, args, signal);
      if (signal.aborted) throw new Error("Computer operation revoked");
      if (isRecord(result) && result.isError === true) throw new Error("Computer operation failed");
      return result;
    };
    const result = queue.then(work);
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  };
  return {
    "computer.observe@1": (c: CallerContext, s: AbortSignal, input: unknown) =>
      execute("computer.observe@1", c, s, input),
    "computer.control@1": (c: CallerContext, s: AbortSignal, input: unknown) =>
      execute("computer.control@1", c, s, input),
  };
}

/** Dedicated OCU MCP subprocess; abort or timeout kills it and invalidates its in-flight calls. */
export function createComputerTransport(options: {
  executable: string;
  configFile: string;
  timeoutMs?: number;
}): ComputerTransport {
  if (!NodePath.isAbsolute(options.configFile))
    throw new Error("Computer config path must be absolute");
  const child = NodeChildProcess.spawn(options.executable, ["mcp"], {
    env: {
      HOME: NodePath.dirname(options.configFile),
      PATH: [NodePath.dirname(process.execPath), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(
        NodePath.delimiter,
      ),
      OPEN_COMPUTER_USE_DISABLE_APP_AGENT_PROXY: "1",
      OPEN_COMPUTER_USE_VISUAL_CURSOR: "off",
      OPEN_COMPUTER_USE_ACTION_READ_BACK: "0",
      OPEN_COMPUTER_USE_CONFIG_FILE: options.configFile,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.resume();
  let closed = false;
  let id = 0;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  const close = () => {
    if (closed) return;
    closed = true;
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const escalation = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 1000);
      escalation.unref();
      child.once("exit", () => clearTimeout(escalation));
    }
    for (const item of pending.values()) item.reject(new Error("Computer service stopped"));
    pending.clear();
  };
  child.stdin.on("error", close);
  child.on("error", close);
  child.on("close", close);
  let frameBytes = 0;
  child.stdout.on("data", (chunk: Buffer) => {
    for (const byte of chunk) {
      if (byte === 10) frameBytes = 0;
      else if (++frameBytes > 2_000_000) {
        close();
        break;
      }
    }
  });
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    if (line.length > 2_000_000) {
      close();
      return;
    }
    try {
      const message: unknown = JSON.parse(line);
      if (!isRecord(message) || typeof message.id !== "number") return;
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id);
      if (message.error || !("result" in message))
        item.reject(new Error("Computer service rejected request"));
      else item.resolve(message.result);
    } catch {
      close();
    }
  });
  const request = (method: string, params: object, signal: AbortSignal): Promise<unknown> => {
    if (closed || signal.aborted) return Promise.reject(new Error("Computer service unavailable"));
    const requestId = ++id;
    return new Promise((resolve, reject) => {
      const abort = () => close();
      const timer = setTimeout(close, options.timeoutMs ?? 15000);
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
      };
      pending.set(requestId, {
        resolve: (value) => {
          finish();
          resolve(value);
        },
        reject: (error) => {
          finish();
          reject(error);
        },
      });
      signal.addEventListener("abort", abort, { once: true });
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }) + "\n",
        (error) => {
          if (error) close();
        },
      );
    });
  };
  const setupSignal = new AbortController();
  const ready = request(
    "initialize",
    {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "agent-native", version: "1" },
    },
    setupSignal.signal,
  )
    .then((value) => {
      if (!isRecord(value) || value.protocolVersion !== "2025-03-26")
        throw new Error("Unsupported computer protocol");
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
      );
    })
    .catch((error) => {
      close();
      throw error;
    });
  void ready.catch(() => {});
  return {
    async call(name, args, signal) {
      await ready;
      if (signal.aborted) throw new Error("Computer operation revoked");
      return request("tools/call", { name, arguments: args }, signal);
    },
    close,
  };
}

export { createPidTransport } from "./pid-transport.ts";
