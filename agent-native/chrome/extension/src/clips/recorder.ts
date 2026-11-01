/** Host permission request must be called synchronously from a user gesture. */
export async function requestRecordingAccess(
  api: {
    request(p: { origins: string[] }): Promise<boolean>;
    register(s: unknown[]): Promise<void>;
  },
  origins: string[],
  script: string,
) {
  if (!origins.length || origins.some((origin) => !/^https?:\/\//.test(origin)))
    throw new Error("Recording requires HTTP(S) host patterns.");
  if (!(await api.request({ origins }))) throw new Error("Recording permission denied.");
  await api.register([
    {
      id: "clips-recorder",
      matches: origins,
      js: [script],
      persistAcrossSessions: true,
      runAt: "document_start",
    },
  ]);
}

type Capture = { stop(): Promise<Blob> };
type Dependencies<T> = {
  acquire(tabId: number): Promise<() => Promise<void>>;
  start(tabId: number): Promise<Capture>;
  save(blob: Blob): Promise<T>;
};
export class Recorder<T> {
  private state: "idle" | "starting" | "recording" | "stopping" | "ready" | "saving" = "idle";
  private capture?: Capture;
  private release?: () => Promise<void>;
  private blob?: Blob;
  private deps: Dependencies<T>;
  constructor(deps: Dependencies<T>) {
    this.deps = deps;
  }
  async start(tabId: number) {
    if (this.state !== "idle") throw new Error("A recording is already active or awaiting save.");
    this.state = "starting";
    try {
      this.release = await this.deps.acquire(tabId);
      this.capture = await this.deps.start(tabId);
      this.state = "recording";
    } catch (error) {
      try {
        await this.release?.();
      } finally {
        this.release = undefined;
        this.state = "idle";
      }
      throw error;
    }
  }
  async stop() {
    if (this.state !== "recording" || !this.capture) throw new Error("No recording is active.");
    this.state = "stopping";
    try {
      this.blob = await this.capture.stop();
      this.state = "ready";
    } catch (error) {
      this.state = "idle";
      throw error;
    } finally {
      this.capture = undefined;
      try {
        await this.release?.();
      } finally {
        this.release = undefined;
      }
    }
  }
  async save() {
    if (this.state !== "ready" || !this.blob) throw new Error("No stopped recording is available.");
    this.state = "saving";
    try {
      const result = await this.deps.save(this.blob);
      this.blob = undefined;
      this.state = "idle";
      return result;
    } catch (error) {
      this.state = "ready";
      throw error;
    }
  }
}
