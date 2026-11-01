import * as NodeCrypto from "node:crypto";

export interface HelperProcess {
  /** Authenticate readiness using a private transport; never expose the token to app content. */
  authenticate(token: string, signal: AbortSignal): Promise<void>;
  stop(): Promise<void>;
}
export type SpawnHelper = (token: string, signal: AbortSignal) => Promise<HelperProcess>;

/** Lifecycle only. The injected launcher owns private socket creation and process supervision. */
export class NativeHelperHost {
  private state: "idle" | "starting" | "running" | "stopping" | "closed" = "idle";
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;
  private helper?: HelperProcess;
  private abort = new AbortController();
  private readonly spawn: SpawnHelper;
  constructor(spawn: SpawnHelper) {
    this.spawn = spawn;
  }

  start(): Promise<void> {
    if (this.state === "closed" || this.state === "stopping")
      return Promise.reject(new Error("Native host closed"));
    if (this.state === "running") return Promise.resolve();
    if (this.startPromise) return this.startPromise;
    this.state = "starting";
    const token = NodeCrypto.randomBytes(32).toString("hex");
    this.startPromise = (async () => {
      let helper: HelperProcess | undefined;
      try {
        helper = await this.spawn(token, this.abort.signal);
        if (this.abort.signal.aborted) throw new Error("Native host closed");
        await helper.authenticate(token, this.abort.signal);
        if (this.abort.signal.aborted) throw new Error("Native host closed");
        this.helper = helper;
        this.state = "running";
      } catch (error) {
        if (helper) await helper.stop();
        if (!this.abort.signal.aborted) this.state = "idle";
        throw error;
      } finally {
        this.startPromise = undefined;
      }
    })();
    return this.startPromise;
  }

  close(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    if (this.state === "closed") return Promise.resolve();
    this.state = "stopping";
    this.abort.abort();
    this.stopPromise = (async () => {
      try {
        try {
          await this.startPromise;
        } catch {
          /* startup owns failed-helper cleanup */
        }
        if (this.helper) {
          const helper = this.helper;
          this.helper = undefined;
          await helper.stop();
        }
      } finally {
        this.state = "closed";
      }
    })();
    return this.stopPromise;
  }
}
