import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";
import { withCallerContext, type CallerContext, type CallerContextSource } from "../context.ts";

const tools = new Set([
  "list_apps",
  "get_app_state",
  "query",
  "click",
  "perform_secondary_action",
  "scroll",
  "drag",
  "type_text",
  "press_key",
  "set_value",
  "select_text",
]);
export type ComputerAuthorization = (
  context: CallerContext,
  tool: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<boolean>;
/** Spawn only a trusted OCU executable; never enable its app-agent proxy or Locked Use. */
export class ComputerClient {
  private child: NodeChildProcess.ChildProcessWithoutNullStreams;
  private nextId = 0;
  private pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  private ready: Promise<void>;
  private readonly source: CallerContextSource;
  private readonly authorize: ComputerAuthorization;
  constructor(
    executable: string,
    configFile: string,
    source: CallerContextSource,
    authorize: ComputerAuthorization,
  ) {
    this.source = source;
    this.authorize = authorize;
    this.child = NodeChildProcess.spawn(executable, ["mcp"], {
      env: {
        ...process.env,
        OPEN_COMPUTER_USE_DISABLE_APP_AGENT_PROXY: "1",
        OPEN_COMPUTER_USE_VISUAL_CURSOR: "off",
        OPEN_COMPUTER_USE_ACTION_READ_BACK: "0",
        OPEN_COMPUTER_USE_CONFIG_FILE: configFile,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stderr.resume();
    NodeReadline.createInterface({ input: this.child.stdout }).on("line", (line) => {
      try {
        const message = JSON.parse(line);
        if (typeof message.id !== "number") return;
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error("Computer service rejected request"));
        else if ("result" in message) pending.resolve(message.result);
        else pending.reject(new Error("Invalid computer service response"));
      } catch {
        /* Ignore non-protocol output. */
      }
    });
    const fail = () => {
      for (const entry of this.pending.values())
        entry.reject(new Error("Computer service stopped"));
      this.pending.clear();
    };
    this.child.on("error", fail);
    this.child.on("close", fail);
    this.ready = this.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "agent-native", version: "1" },
    }).then((result) => {
      if (
        !result ||
        typeof result !== "object" ||
        !("protocolVersion" in result) ||
        result.protocolVersion !== "2025-03-26"
      )
        throw new Error("Unsupported computer protocol");
      this.child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
      );
    });
  }
  private request(method: string, params: object): Promise<unknown> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n",
        (error) => {
          if (error) {
            this.pending.delete(id);
            reject(error);
          }
        },
      );
    });
  }
  async listTools(): Promise<unknown> {
    await this.ready;
    return this.request("tools/list", {});
  }
  async call(name: string, args: Record<string, unknown>) {
    if (!tools.has(name)) throw new Error("Unsupported computer tool");
    return withCallerContext(this.source, async (context, signal) => {
      if (!(await this.authorize(context, name, args, signal)) || signal.aborted)
        throw new Error("Computer use denied");
      await this.ready;
      if (signal.aborted || JSON.stringify(this.source.current()) !== JSON.stringify(context))
        throw new Error("Computer use revoked");
      const abort = () => this.child.kill();
      signal.addEventListener("abort", abort, { once: true });
      try {
        return await this.request("tools/call", { name, arguments: args });
      } finally {
        signal.removeEventListener("abort", abort);
      }
    });
  }
  close(): void {
    this.child.stdin.end();
  }
}
