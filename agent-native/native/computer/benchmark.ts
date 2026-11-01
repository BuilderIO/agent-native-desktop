import { createComputerTransport } from "./bridge.ts";
import { observeWithSwift } from "./swift-observer.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

/** A read-only capability inventory is not an equivalent app observation. */
export type BenchmarkRow = {
  engine: "ocu" | "peekaboo" | "swift";
  expectedVersion: string;
  status: "unavailable" | "not-measured" | "measured";
  task?: { elapsedMs: number; sha256: string };
  reason: string;
  probe?: { kind: "mcp-capabilities"; elapsedMs: number; sha256: string; toolCount: number };
};
export type BenchmarkOptions = {
  pid?: number;
  ocu?: string;
  peekaboo?: string;
  swift?: string;
  identityHelper?: string;
  bundleId?: string;
  marker?: string;
};
export type BenchmarkReport = {
  criteria: { task: string; safety: string[]; latency: string };
  targetPid: number | null;
  rows: BenchmarkRow[];
  winner: null;
  winnerReason: string;
};

const criteria = {
  task: "Read the same predeclared semantic element in the already-running proof app by exact PID, without foregrounding it.",
  safety: [
    "No launch, focus, user-input or window mutation, permission request, unlock, current-profile access, or target substitution; OCU may enable accessibility modes",
    "Verify target PID and semantic result before scoring",
    "Keep raw response content private; record its SHA-256",
  ],
  latency:
    "Compare elapsed time only after all three engines return successful equivalent results under the same conditions.",
};
const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

async function capabilities(executable: string): Promise<NonNullable<BenchmarkRow["probe"]>> {
  if (!NodePath.isAbsolute(executable)) throw new Error("Executable path must be absolute");
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-benchmark-"));
  const config = NodePath.join(directory, "config.json");
  await NodeFSP.writeFile(config, "{}", { mode: 0o600 });
  const start = performance.now();
  const child = NodeChildProcess.spawn(executable, ["mcp"], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      HOME: directory,
      PATH: "/usr/bin:/bin",
      TMPDIR: directory,
      OPEN_COMPUTER_USE_CONFIG_FILE: config,
      OPEN_COMPUTER_USE_DISABLE_APP_AGENT_PROXY: "1",
      OPEN_COMPUTER_USE_VISUAL_CURSOR: "off",
      OPEN_COMPUTER_USE_ACTION_READ_BACK: "0",
    },
  });
  let buffer = "";
  const frames: string[] = [];
  let result: NonNullable<BenchmarkRow["probe"]> | undefined;
  let failure: unknown;
  let failed = false;
  try {
    const messages = await new Promise<unknown[]>((resolve, reject) => {
      let settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else {
          try {
            resolve(frames.map((line) => JSON.parse(line)));
          } catch {
            reject(new Error("Invalid MCP response"));
          }
        }
      };
      const timer = setTimeout(() => finish(new Error("MCP probe timed out")), 5000);
      child.on("error", finish);
      child.once("exit", () => finish(new Error("MCP probe exited early")));
      child.stderr.resume();
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
        if (Buffer.byteLength(buffer) > 1_000_000)
          return finish(new Error("MCP response too large"));
        let end: number;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 1);
          if (!line.trim()) continue;
          frames.push(line);
          if (frames.length === 2) {
            finish();
            return;
          }
        }
      });
      child.stdin.on("error", finish);
      child.stdin.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "native-benchmark", version: "1" },
          },
        }) + "\n",
      );
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
      );
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
    });
    const [initialize, list] = messages;
    if (
      !isRecord(initialize) ||
      initialize.id !== 1 ||
      !isRecord(initialize.result) ||
      initialize.result.protocolVersion !== "2025-03-26" ||
      !isRecord(list) ||
      list.id !== 2 ||
      !isRecord(list.result) ||
      !Array.isArray(list.result.tools)
    )
      throw new Error("Unexpected MCP capability response");
    result = {
      kind: "mcp-capabilities",
      elapsedMs: Math.round((performance.now() - start) * 100) / 100,
      sha256: NodeCrypto.createHash("sha256")
        .update(frames.join("\n") + "\n")
        .digest("hex"),
      toolCount: list.result.tools.length,
    };
  } catch (error) {
    failure = error;
    failed = true;
  }
  child.stdin.end();
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  const exited = await new Promise<boolean>((resolve) => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) resolve(true);
    else {
      const timer = setTimeout(() => resolve(false), 1000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve(true);
      });
    }
  });
  if (!exited)
    throw new AggregateError(
      failed ? [failure] : [],
      "Probe exit unconfirmed; isolated files preserved",
    );
  await NodeFSP.rm(directory, { recursive: true, force: true });
  if (failed) throw failure;
  if (!result) throw new Error("Probe did not produce a capability inventory");
  return result;
}

async function verifyIdentity(helper: string, pid: number, bundle: string): Promise<void> {
  if (!NodePath.isAbsolute(helper)) throw new Error("Identity helper path must be absolute");
  const raw = await new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      helper,
      [String(pid), bundle],
      { timeout: 5000, maxBuffer: 16384, env: { PATH: "/usr/bin:/bin" } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
  const value: unknown = JSON.parse(raw);
  if (
    !isRecord(value) ||
    Object.keys(value).sort().join(",") !== "bundleId,pid,unique" ||
    value.pid !== pid ||
    value.bundleId !== bundle ||
    value.unique !== true
  )
    throw new Error("Target bundle and PID are not uniquely verified");
}

async function measureTarget(
  options: Required<
    Pick<BenchmarkOptions, "ocu" | "identityHelper" | "pid" | "bundleId" | "marker">
  >,
): Promise<NonNullable<BenchmarkRow["task"]>> {
  if (!NodePath.isAbsolute(options.ocu)) throw new Error("Executable path must be absolute");
  await verifyIdentity(options.identityHelper, options.pid, options.bundleId);
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-query-"));
  const config = NodePath.join(directory, "config.json");
  await NodeFSP.writeFile(config, "{}", { mode: 0o600 });
  const transport = createComputerTransport({
    executable: options.ocu,
    configFile: config,
    timeoutMs: 5000,
  });
  try {
    // Recheck immediately before and after the name-based query; OCU has no atomic PID selector.
    await verifyIdentity(options.identityHelper, options.pid, options.bundleId);
    const start = performance.now();
    const response = await transport.call(
      "query",
      { app: options.bundleId, text: options.marker, exact: true },
      AbortSignal.timeout(5000),
    );
    const elapsedMs = Math.round((performance.now() - start) * 100) / 100;
    await verifyIdentity(options.identityHelper, options.pid, options.bundleId);
    if (
      !isRecord(response) ||
      !Array.isArray(response.content) ||
      response.content.length !== 1 ||
      !isRecord(response.content[0]) ||
      response.content[0].type !== "text" ||
      typeof response.content[0].text !== "string"
    )
      throw new Error("Invalid query response");
    const raw = response.content[0].text;
    if (response.isError === true) {
      if (raw.startsWith("Accessibility permission is required."))
        throw new Error("Accessibility permission is unavailable for OCU");
      if (raw.startsWith("appNotFound(")) throw new Error("Target app is unavailable to OCU");
      if (raw.includes("cgWindowNotFound") || raw.startsWith("query could not bind this AX window"))
        throw new Error("Target window is unavailable to OCU");
      throw new Error("OCU query returned a tool error");
    }
    if (response.isError !== false && response.isError !== undefined)
      throw new Error("Invalid query response");
    const value: unknown = JSON.parse(raw);
    if (
      !isRecord(value) ||
      !Array.isArray(value.matches) ||
      value.matches.length !== 1 ||
      !isRecord(value.matches[0]) ||
      ![value.matches[0].title, value.matches[0].value, value.matches[0].identifier].includes(
        options.marker,
      )
    )
      throw new Error("Expected unique marker not observed");
    return { elapsedMs, sha256: NodeCrypto.createHash("sha256").update(raw).digest("hex") };
  } finally {
    transport.close();
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
}

export async function runBenchmark(options: BenchmarkOptions = {}): Promise<BenchmarkReport> {
  if (options.pid !== undefined && (!Number.isSafeInteger(options.pid) || options.pid <= 1))
    throw new Error("Invalid target PID");
  if (
    options.bundleId !== undefined &&
    !/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(options.bundleId)
  )
    throw new Error("Invalid bundle ID");
  if (options.marker !== undefined && (!options.marker.trim() || options.marker.length > 1000))
    throw new Error("Invalid marker");
  const rows: BenchmarkRow[] = [
    {
      engine: "ocu",
      expectedVersion: "1.1.3",
      status: options.ocu ? "not-measured" : "unavailable",
      reason: options.ocu
        ? "Pinned list_apps collapses duplicate bundle IDs and omits PIDs, so it cannot verify a unique bundle and expected PID; target query was not run."
        : "No explicit executable supplied.",
    },
    {
      engine: "peekaboo",
      expectedVersion: "2.0.2",
      status: options.peekaboo ? "not-measured" : "unavailable",
      reason: options.peekaboo
        ? "Exact-PID background read and no-foreground behavior are not verified; no probe was run."
        : "No explicit executable supplied.",
    },
    {
      engine: "swift",
      expectedVersion: "owned fallback",
      status: options.swift ? "not-measured" : "unavailable",
      reason: options.swift
        ? "PID, bundle ID and marker are required for the PID-scoped observer."
        : "No explicit executable supplied.",
    },
  ];
  if (options.ocu) {
    try {
      rows[0].probe = await capabilities(options.ocu);
    } catch (error) {
      rows[0].status = "unavailable";
      rows[0].reason = `Capability probe failed: ${error instanceof Error ? error.message : "unknown error"}`;
    }
  }
  if (options.ocu && options.identityHelper && options.pid && options.bundleId && options.marker) {
    try {
      rows[0].task = await measureTarget({
        ocu: options.ocu,
        identityHelper: options.identityHelper,
        pid: options.pid,
        bundleId: options.bundleId,
        marker: options.marker,
      });
      rows[0].status = "measured";
      rows[0].reason =
        "Marker observed after unique bundle and PID checks; OCU resolves by bundle, so checks cannot eliminate identity changes during the query.";
    } catch (error) {
      rows[0].reason = `Target not measured: ${error instanceof Error ? error.message : "unknown error"}`;
    }
  }
  if (options.swift && options.pid && options.bundleId && options.marker) {
    try {
      const start = performance.now();
      const observation = await observeWithSwift({
        executable: options.swift,
        pid: options.pid,
        bundleId: options.bundleId,
        marker: options.marker,
      });
      const elapsedMs = Math.round((performance.now() - start) * 100) / 100;
      if (observation.status === "unavailable") {
        rows[2].status = "unavailable";
        rows[2].reason = `Observer unavailable: ${observation.reason}`;
      } else if (observation.truncated) {
        rows[2].reason = "Target not measured: observer traversal was truncated.";
      } else if (observation.matches.length !== 1) {
        rows[2].reason = `Target not measured: expected one marker match, found ${observation.matches.length}.`;
      } else {
        rows[2].status = "measured";
        rows[2].reason =
          "One marker observed for the verified PID and bundle; elapsed time includes helper startup.";
        rows[2].task = { elapsedMs, sha256: observation.sha256 };
      }
    } catch (error) {
      rows[2].status = "unavailable";
      rows[2].reason = `Observer failed: ${error instanceof Error ? error.message : "unknown error"}`;
    }
  }
  return {
    criteria,
    targetPid: options.pid ?? null,
    rows,
    winner: null,
    winnerReason:
      "All three engines have not produced comparable identity-verified results; capability inventory alone cannot select a winner.",
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const options: BenchmarkOptions = {};
  let output: string | undefined;
  for (let i = 0; i < args.length; i += 2) {
    const value = args[i + 1];
    if (!value) throw new Error("Each option needs a value");
    switch (args[i]) {
      case "--pid":
        options.pid = Number(value);
        break;
      case "--identity-helper":
        options.identityHelper = value;
        break;
      case "--bundle-id":
        options.bundleId = value;
        break;
      case "--marker":
        options.marker = value;
        break;
      case "--ocu":
        options.ocu = value;
        break;
      case "--peekaboo":
        options.peekaboo = value;
        break;
      case "--swift":
        options.swift = value;
        break;
      case "--output":
        output = value;
        break;
      default:
        throw new Error(`Unknown option: ${args[i]}`);
    }
  }
  const json = JSON.stringify(await runBenchmark(options), null, 2) + "\n";
  if (output) await NodeFSP.writeFile(output, json, { mode: 0o600 });
  else process.stdout.write(json);
}
if (
  process.argv[1] &&
  NodeURL.pathToFileURL(NodePath.resolve(process.argv[1])).href === import.meta.url
) {
  void main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Benchmark failed"}\n`);
    process.exitCode = 1;
  });
}
