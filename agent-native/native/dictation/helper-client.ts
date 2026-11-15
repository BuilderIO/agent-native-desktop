import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeStringDecoder from "node:string_decoder";

type HelperCommand =
  | "isReady"
  | "listMicrophones"
  | "getInputMonitoringStatus"
  | "requestInputMonitoring"
  | "getAccessibilityStatus"
  | "requestAccessibility"
  | "getScreenCaptureStatus"
  | "requestScreenCapture"
  | "setHotkeys"
  | "captureTarget"
  | "paste"
  | "cancelPaste";
type HelperState = "stopped" | "starting" | "ready" | "unavailable";
type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export class NativeExtensionHelper extends NodeEvents.EventEmitter {
  private child: NodeChildProcess.ChildProcessWithoutNullStreams | null = null;
  private pending = new Map<string, Pending>();
  private restartTimer: NodeJS.Timeout | null = null;
  private attempts = 0;
  private stopped = true;
  private hotkeys: string[] = [];
  state: HelperState = "stopped";

  private readonly executable: string;
  private readonly options: {
    timeoutMs?: number;
    spawn?: () => NodeChildProcess.ChildProcessWithoutNullStreams;
    backoffMs?: number;
  };

  constructor(
    executable: string,
    options: {
      timeoutMs?: number;
      spawn?: () => NodeChildProcess.ChildProcessWithoutNullStreams;
      backoffMs?: number;
    } = {},
  ) {
    super();
    this.executable = executable;
    this.options = options;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.launch();
  }

  async ready(): Promise<void> {
    this.start();
    if (this.state === "ready") return;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.removeListener("state", changed);
        reject(new Error("Voice helper startup timed out"));
      }, this.options.timeoutMs ?? 10000);
      const changed = (state: string) => {
        if (state !== "ready" && state !== "unavailable" && state !== "stopped") return;
        clearTimeout(timeout);
        this.removeListener("state", changed);
        if (state === "ready") resolve();
        else reject(new Error("Voice helper unavailable"));
      };
      this.on("state", changed);
    });
  }

  stop(): void {
    this.stopped = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const child = this.child;
    this.child = null;
    child?.kill();
    this.rejectPending("Extension helper stopped");
    this.setState("stopped");
  }

  async request(command: HelperCommand, args: Record<string, unknown> = {}): Promise<unknown> {
    if (this.state !== "ready") throw new Error("Extension helper is unavailable");
    if (
      command === "setHotkeys" &&
      (!Array.isArray(args.hotkeys) || args.hotkeys.some((key) => typeof key !== "string"))
    )
      throw new Error("Invalid hotkeys");
    const result = await this.send(command, args);
    if (command === "setHotkeys") this.hotkeys = [...(args.hotkeys as string[])];
    return result;
  }

  private setState(state: HelperState): void {
    this.state = state;
    this.emit("state", state);
  }

  private launch(): void {
    if (this.stopped) return;
    this.setState("starting");
    let child: NodeChildProcess.ChildProcessWithoutNullStreams;
    try {
      child = (
        this.options.spawn ??
        (() =>
          NodeChildProcess.spawn(this.executable, [], {
            stdio: ["pipe", "pipe", "pipe"],
            env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" },
          }))
      )();
    } catch {
      this.scheduleRestart();
      return;
    }
    this.child = child;
    const decoder = new NodeStringDecoder.StringDecoder("utf8");
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => {
      if (this.child !== child) return;
      buffer += decoder.write(chunk);
      if (buffer.length > 1_000_000) {
        child.kill();
        return;
      }
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          this.receive(JSON.parse(line));
        } catch {
          child.kill();
          return;
        }
      }
    });
    child.stderr.on("data", () => {});
    const failed = () => {
      if (this.child !== child) return;
      this.child = null;
      this.rejectPending("Extension helper disconnected");
      this.scheduleRestart();
    };
    child.once("error", failed);
    child.once("exit", failed);
    child.stdin.on("error", () => {
      child.kill();
      failed();
    });
    void this.send("isReady", {})
      .then(async (result) => {
        if (result !== true) throw new Error("Extension helper is not ready");
        if (this.hotkeys.length) await this.send("setHotkeys", { hotkeys: this.hotkeys });
        if (this.child !== child || this.stopped) return;
        this.attempts = 0;
        this.setState("ready");
      })
      .catch(() => {
        if (this.child === child) child.kill();
      });
  }

  private scheduleRestart(): void {
    if (this.stopped || this.restartTimer) return;
    this.setState("unavailable");
    const delay = Math.min((this.options.backoffMs ?? 250) * 2 ** this.attempts++, 30_000);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.launch();
    }, delay);
  }

  private send(command: HelperCommand, args: Record<string, unknown>): Promise<unknown> {
    const child = this.child;
    if (!child || !child.stdin.writable)
      return Promise.reject(new Error("Extension helper is unavailable"));
    const uuid = NodeCrypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(uuid);
          reject(new Error(`Extension helper ${command} timed out`));
          child.kill();
        },
        command === "requestScreenCapture" ? 120_000 : (this.options.timeoutMs ?? 5000),
      );
      this.pending.set(uuid, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ ...args, uuid, command })}\n`, (error) => {
        if (!error) return;
        const pending = this.pending.get(uuid);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(uuid);
        pending.reject(error);
      });
    });
  }

  private receive(message: unknown): void {
    if (!message || typeof message !== "object") throw new Error("Invalid helper message");
    const value = message as Record<string, unknown>;
    if (value.event === "hotkeyDown" || value.event === "hotkeyUp") {
      if (["fn", "control+space", "option+space"].includes(String(value.hotkey)))
        this.emit(value.event, value.hotkey);
      return;
    }
    if (value.event === "shortcut") {
      if (
        value.phase === "down" &&
        typeof value.action === "string" &&
        ["hands-free", "lens", "paste-last", "copy-last", "dismiss", "modifier"].includes(
          value.action,
        )
      )
        this.emit("shortcut", { action: value.action, phase: "down" });
      return;
    }
    if (typeof value.uuid !== "string") throw new Error("Invalid helper response");
    const pending = this.pending.get(value.uuid);
    if (!pending) return;
    this.pending.delete(value.uuid);
    clearTimeout(pending.timer);
    if (typeof value.error === "string") pending.reject(new Error(value.error));
    else if ("result" in value) pending.resolve(value.result);
    else pending.reject(new Error("Invalid helper response"));
  }

  private rejectPending(message: string): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(message));
    }
    this.pending.clear();
  }
}
