import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeStringDecoder from "node:string_decoder";

export class CaptureHelperRpcError extends Error {
  readonly code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

const SOCKET_PREFIX = "/tmp/agent-native-capture-";
const live = new Set<NodeChildProcess.ChildProcess>();
let swept = false;

/** Our helpers that launchd adopted after their owner died, from `ps -axo pid=,ppid=,uid=,command=`. */
export function orphanedCaptureHelpers(ps: string, uid: number): number[] {
  const orphans: number[] = [];
  for (const line of ps.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (
      match &&
      match[2] === "1" &&
      Number(match[3]) === uid &&
      /\/agent-native-capture-helper(?:\s|$)/.test(match[4] ?? "")
    )
      orphans.push(Number(match[1]));
  }
  return orphans;
}

/**
 * Builds before the helper exited with its owner leave adopted helpers behind on every crash or
 * update relaunch, each holding detection and audio devices. Nothing else can ever stop them.
 */
export function sweepOrphanedCaptureHelpers(): number[] {
  if (typeof process.getuid !== "function") return [];
  const ps = NodeChildProcess.execFileSync("/bin/ps", ["-axo", "pid=,ppid=,uid=,command="], {
    encoding: "utf8",
  });
  const stopped = orphanedCaptureHelpers(ps, process.getuid()).filter((pid) => {
    try {
      process.kill(pid, "SIGKILL");
      return true;
    } catch {
      return false;
    }
  });
  const cutoff = Date.now() - 60_000;
  for (const name of NodeFS.readdirSync("/tmp")) {
    const directory = NodePath.join("/tmp", name);
    if (!directory.startsWith(SOCKET_PREFIX) || ps.includes(`${directory}/`)) continue;
    try {
      if (NodeFS.statSync(directory).mtimeMs < cutoff)
        NodeFS.rmSync(directory, { recursive: true, force: true });
    } catch {}
  }
  return stopped;
}

const stopLiveHelpers = () => {
  for (const child of live) child.kill("SIGKILL");
};

type HostOptions = {
  spawn?: (socket: string, token: string) => NodeChildProcess.ChildProcess;
  timeoutMs?: number;
  backoffMs?: number;
  shutdownTimeoutMs?: number;
};

export class CaptureHelperHost extends NodeEvents.EventEmitter {
  private readonly token = NodeCrypto.randomBytes(32).toString("hex");
  private child: NodeChildProcess.ChildProcess | null = null;
  private socket: NodeNet.Socket | null = null;
  private starting: Promise<void> | null = null;
  private terminating: Promise<void> | null = null;
  private stopping: Promise<void> | null = null;
  private restart: NodeJS.Timeout | null = null;
  private attempts = 0;
  private stopped = false;
  private pending = new Map<
    string,
    {
      resolve(value: unknown): void;
      reject(error: Error): void;
      timer: NodeJS.Timeout;
    }
  >();
  private directory: string | null = null;

  private readonly executable: string;
  private readonly userData: string;
  private readonly options: HostOptions;

  constructor(
    executable: string,
    userData: string,
    options: {
      spawn?: (socket: string, token: string) => NodeChildProcess.ChildProcess;
      timeoutMs?: number;
      backoffMs?: number;
      shutdownTimeoutMs?: number;
    } = {},
  ) {
    super();
    this.executable = executable;
    this.userData = userData;
    this.options = options;
  }

  async request(
    method: string,
    params: Record<string, unknown>,
    revalidate: () => void = () => {},
  ): Promise<unknown> {
    await this.ensureReady();
    revalidate();
    return this.send(method, params);
  }

  private waitForExit(child: NodeChildProcess.ChildProcess, timeoutMs: number): Promise<boolean> {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
    return new Promise((resolve) => {
      const onExit = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        child.removeListener("exit", onExit);
        resolve(false);
      }, timeoutMs);
      child.once("exit", onExit);
      if (child.exitCode !== null || child.signalCode !== null) {
        child.removeListener("exit", onExit);
        clearTimeout(timer);
        resolve(true);
      }
    });
  }

  private async shutdown(child: NodeChildProcess.ChildProcess, graceful: boolean): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (!child.pid) throw new Error("Capture helper process is unavailable; exit unconfirmed");
    const timeout = this.options.shutdownTimeoutMs ?? 3000;
    if (graceful) {
      child.kill("SIGTERM");
      if (await this.waitForExit(child, timeout)) return;
    }
    child.kill("SIGKILL");
    if (!(await this.waitForExit(child, timeout)))
      throw new Error("Capture helper did not exit after SIGKILL; recording files were preserved");
  }

  async terminateSession(): Promise<void> {
    if (this.terminating) return this.terminating;
    const child = this.child;
    if (!child) return;
    const work = this.shutdown(child, false);
    this.terminating = work;
    try {
      await work;
    } finally {
      if (this.terminating === work) this.terminating = null;
    }
  }

  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    const work = this.stopHelper();
    this.stopping = work;
    try {
      await work;
    } finally {
      if (this.stopping === work) this.stopping = null;
    }
  }

  private async stopHelper(): Promise<void> {
    this.stopped = true;
    if (this.restart) clearTimeout(this.restart);
    this.restart = null;
    this.socket?.destroy();
    const child = this.child;
    if (child) await this.shutdown(child, true);
    if (this.starting) await this.starting.catch(() => {});
    this.failPending("Capture helper stopped");
    this.cleanup();
  }

  private async ensureReady(): Promise<void> {
    if (this.stopped) throw new Error("Capture helper stopped");
    if (this.socket && !this.socket.destroyed && !this.starting) return;
    if (!this.starting) {
      if (this.restart || this.child) throw new Error("Capture helper unavailable");
      this.starting = this.launch().finally(() => {
        this.starting = null;
      });
    }
    await this.starting;
  }

  private async launch(): Promise<void> {
    if (!swept) {
      swept = true;
      process.once("exit", stopLiveHelpers);
      try {
        const stopped = sweepOrphanedCaptureHelpers();
        if (stopped.length)
          console.warn(`capture: stopped orphaned capture helpers ${stopped.join(", ")}`);
      } catch (error) {
        console.warn("capture: orphaned helper sweep failed", error);
      }
    }
    NodeFS.mkdirSync(this.userData, { recursive: true, mode: 0o700 });
    // Unix sockets on macOS are limited to 104 bytes; profile paths can be much longer.
    this.directory = NodeFS.mkdtempSync(SOCKET_PREFIX);
    NodeFS.chmodSync(this.directory, 0o700);
    const socketPath = NodePath.join(this.directory, "rpc.sock");
    const child = (
      this.options.spawn ??
      ((socket, token) =>
        NodeChildProcess.spawn(this.executable, ["--socket", socket], {
          stdio: ["ignore", "ignore", "pipe"],
          env: {
            PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
            LANG: "en_US.UTF-8",
            CAPTURE_HELPER_TOKEN: token,
          },
        }))
    )(socketPath, this.token);
    this.child = child;
    live.add(child);
    child.once("exit", () => live.delete(child));
    child.stderr?.resume();
    let failure: Error | null = null;
    child.once("error", (error) => {
      failure = error;
      if (!child.pid) this.disconnected(child);
    });
    child.once("exit", () => {
      failure ??= new Error("Capture helper exited");
      this.disconnected(child);
    });
    const deadline = Date.now() + (this.options.timeoutMs ?? 5000);
    try {
      while (!this.stopped && this.child === child && Date.now() < deadline) {
        const socket = await new Promise<NodeNet.Socket | null>((resolve) => {
          const candidate = NodeNet.createConnection(socketPath);
          candidate.once("connect", () => resolve(candidate));
          candidate.once("error", () => {
            candidate.destroy();
            resolve(null);
          });
        });
        if (socket) {
          if (this.stopped || this.child !== child) {
            socket.destroy();
            break;
          }
          this.socket = socket;
          this.listen(socket, child);
          const result = await this.send("health.ping", {});
          if (
            !result ||
            typeof result !== "object" ||
            (result as { ready?: unknown }).ready !== true
          )
            throw new Error("Capture helper is not ready");
          this.attempts = 0;
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw failure ?? new Error("Capture helper did not start");
    } catch (error) {
      child.kill();
      throw error;
    }
  }

  private listen(socket: NodeNet.Socket, child: NodeChildProcess.ChildProcess): void {
    const decoder = new NodeStringDecoder.StringDecoder("utf8");
    let buffer = "";
    // One unreadable frame must not end a recording: the same socket carries the level stream, so a hair-trigger
    // kill stops the capture mid-call. Lines are independent JSON, so report the bad one and skip it; a socket that
    // really closes (helper crash) is still handled below, and an unanswered request still fails on its timeout.
    const reject = (reason: string, bytes: number) => {
      try {
        this.emit("protocol-error", { reason, bytes });
      } catch {
        // A reporting listener cannot break the stream it reports on.
      }
    };
    socket.on("data", (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      if (Buffer.byteLength(buffer) > 65536) {
        // Drop the oversized frame through its delimiter instead of the connection.
        const end = buffer.indexOf("\n");
        reject("Capture helper message too large", Buffer.byteLength(buffer));
        buffer = end < 0 ? "" : buffer.slice(end + 1);
        if (end < 0) return;
      }
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          reject("Capture helper sent a line that is not JSON", Buffer.byteLength(line));
          continue;
        }
        try {
          this.receive(message);
        } catch (error) {
          reject(
            `Capture helper sent a message this host refused: ${error instanceof Error ? error.message : String(error)}`,
            Buffer.byteLength(line),
          );
        }
      }
    });
    socket.on("error", () => {});
    socket.once("close", () => {
      if (this.socket === socket) {
        this.socket = null;
        child.kill();
      }
    });
  }

  private receive(message: unknown): void {
    if (!message || typeof message !== "object") throw new Error("Invalid message");
    const value = message as Record<string, unknown>;
    if (value.jsonrpc !== "2.0") throw new Error("Invalid protocol");
    if (typeof value.method === "string" && !("id" in value)) {
      this.emit(value.method, value.params);
      return;
    }
    if (typeof value.id !== "string") throw new Error("Invalid response ID");
    const pending = this.pending.get(value.id);
    if (!pending) return;
    this.pending.delete(value.id);
    clearTimeout(pending.timer);
    if (
      value.error &&
      typeof value.error === "object" &&
      typeof (value.error as { message?: unknown }).message === "string" &&
      typeof (value.error as { code?: unknown }).code === "number"
    ) {
      const error = value.error as { message: string; code: number };
      pending.reject(new CaptureHelperRpcError(error.message, error.code));
    } else if ("result" in value) pending.resolve(value.result);
    else pending.reject(new Error("Invalid capture helper response"));
  }

  private send(method: string, params: Record<string, unknown>): Promise<unknown> {
    const socket = this.socket;
    if (!socket || socket.destroyed) return Promise.reject(new Error("Capture helper unavailable"));
    const id = NodeCrypto.randomUUID();
    const message =
      JSON.stringify({ jsonrpc: "2.0", id, method, params, token: this.token }) + "\n";
    if (Buffer.byteLength(message) > 65536)
      return Promise.reject(new Error("Capture helper request too large"));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Capture helper ${method} timed out`));
        socket.destroy();
      }, this.options.timeoutMs ?? 5000);
      this.pending.set(id, { resolve, reject, timer });
      socket.write(message, (error) => {
        if (error) socket.destroy(error);
      });
    });
  }

  private disconnected(child: NodeChildProcess.ChildProcess): void {
    if (this.child !== child) return;
    this.child = null;
    this.socket?.destroy();
    this.socket = null;
    this.failPending("Capture helper disconnected");
    this.cleanup();
    this.emit("disconnected");
    if (!this.stopped && !this.restart) {
      const delay = Math.min((this.options.backoffMs ?? 250) * 2 ** this.attempts++, 30000);
      this.restart = setTimeout(() => {
        this.restart = null;
        void this.ensureReady().catch(() => {});
      }, delay);
    }
  }

  private cleanup(): void {
    if (this.directory) {
      NodeFS.rmSync(this.directory, { recursive: true, force: true });
      this.directory = null;
    }
  }

  private failPending(message: string): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
    this.pending.clear();
  }
}
