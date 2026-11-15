import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";

export type AudioInputState = Readonly<{
  enabled: boolean;
  locked: boolean;
  inputId: number;
  input: string;
  devices: readonly { id: number; name: string; builtIn: boolean }[];
  error: string | null;
}>;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export function parseAudioInputState(value: unknown): AudioInputState {
  if (
    !record(value) ||
    typeof value.enabled !== "boolean" ||
    typeof value.locked !== "boolean" ||
    typeof value.inputId !== "number" ||
    !Number.isInteger(value.inputId) ||
    typeof value.input !== "string" ||
    !(value.error === null || typeof value.error === "string") ||
    !Array.isArray(value.devices) ||
    !value.devices.every(
      (device) =>
        record(device) &&
        typeof device.id === "number" &&
        Number.isInteger(device.id) &&
        typeof device.name === "string" &&
        typeof device.builtIn === "boolean",
    )
  )
    throw new Error("Invalid native audio status");
  return value as AudioInputState;
}

export class AudioInputOwner {
  private child: NodeChildProcess.ChildProcessWithoutNullStreams | undefined;
  private next = 0;
  private closed = false;
  private failure: Error | undefined;
  private pending = new Map<
    string,
    {
      resolve(value: AudioInputState): void;
      reject(error: Error): void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly options: {
    executable: string;
    onState(state: AudioInputState): void;
    onError(error: Error): void;
    spawn?: (
      file: string,
      args: readonly string[],
      options: NodeChildProcess.SpawnOptionsWithoutStdio,
    ) => NodeChildProcess.ChildProcessWithoutNullStreams;
  };
  constructor(options: {
    executable: string;
    onState(state: AudioInputState): void;
    onError(error: Error): void;
    spawn?: (
      file: string,
      args: readonly string[],
      options: NodeChildProcess.SpawnOptionsWithoutStdio,
    ) => NodeChildProcess.ChildProcessWithoutNullStreams;
  }) {
    this.options = options;
  }
  private fail(error: Error) {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
    if (!this.closed) {
      this.failure = error;
      this.options.onError(error);
    }
  }
  private start() {
    if (this.closed) throw new Error("Native audio owner closed");
    if (this.child) return this.child;
    const child = (this.options.spawn ?? NodeChildProcess.spawn)(this.options.executable, [], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {},
    });
    this.child = child;
    let detail = "";
    child.stderr.on("data", (data: Buffer) => {
      detail = (detail + data.toString()).slice(-4096);
    });
    const lines = NodeReadline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", (line) => {
      try {
        if (line.length > 65536) throw new Error("Native audio response too large");
        const message: unknown = JSON.parse(line);
        if (!record(message)) throw new Error("Invalid native audio response");
        if (message.event === "state") {
          this.options.onState(parseAudioInputState(message.value));
          return;
        }
        if (message.event === "error")
          throw new Error(typeof message.error === "string" ? message.error : "Native audio error");
        if (typeof message.id !== "string" || typeof message.ok !== "boolean")
          throw new Error("Invalid native audio response");
        const request = this.pending.get(message.id);
        if (!request) return;
        const state = message.ok ? parseAudioInputState(message.value) : undefined;
        clearTimeout(request.timer);
        this.pending.delete(message.id);
        if (state) request.resolve(state);
        else
          request.reject(
            new Error(
              typeof message.error === "string" ? message.error : "Native audio request failed",
            ),
          );
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        child.kill();
      }
    });
    child.once("error", (error) => this.fail(error));
    child.once("close", (code, signal) => {
      lines.close();
      if (this.child === child) this.child = undefined;
      this.fail(new Error(`Native audio helper exited (${signal ?? code}): ${detail.trim()}`));
    });
    return child;
  }
  request(action: "status" | "set-enabled", enabled?: boolean): Promise<AudioInputState> {
    if (action === "status" && this.failure) return Promise.reject(this.failure);
    if (action === "set-enabled") this.failure = undefined;
    const child = this.start();
    const id = String(++this.next);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Native audio helper timed out"));
        child.kill();
      }, 5000);
      this.pending.set(id, { resolve, reject, timer });
      child.stdin.write(
        JSON.stringify({ id, action, ...(enabled === undefined ? {} : { enabled }) }) + "\n",
        (error) => {
          if (error) this.fail(error);
        },
      );
    });
  }
  async close(): Promise<void> {
    this.closed = true;
    this.fail(new Error("Native audio owner closed"));
    const child = this.child;
    if (!child || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => child.kill("SIGKILL"), 1000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.stdin.end();
    });
  }
}
