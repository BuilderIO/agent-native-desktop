import type { Debugger } from "electron";
import * as Schema from "effect/Schema";

const decodePaused = Schema.decodeUnknownSync(
  Schema.Struct({
    requestId: Schema.String,
    resourceType: Schema.String,
    request: Schema.Struct({
      url: Schema.String,
      method: Schema.String,
      headers: Schema.Record(Schema.String, Schema.String),
    }),
    responseHeaders: Schema.optional(
      Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
    ),
    responseStatusCode: Schema.optional(Schema.Number),
  }),
);

export class ClientPresentationInterceptor {
  private stopped = false;
  documentServed = false;
  private readonly debuggerSession: Debugger;
  private readonly origin: string;
  private readonly localResponse: (request: Request) => Promise<Response | null>;
  private readonly fail: (error: Error) => void;
  constructor(
    debuggerSession: Debugger,
    origin: string,
    localResponse: (request: Request) => Promise<Response | null>,
    fail: (error: Error) => void,
  ) {
    this.debuggerSession = debuggerSession;
    this.origin = origin;
    this.localResponse = localResponse;
    this.fail = fail;
  }
  private readonly message = (_event: unknown, method: string, params: unknown) => {
    if (method !== "Fetch.requestPaused" || this.stopped) return;
    void this.respond(params).catch((cause) => {
      // Navigation can cancel a paused request before Chromium receives the command.
      if (cause instanceof Error && cause.message === "Invalid InterceptionId.") return;
      if (!this.stopped)
        this.fail(cause instanceof Error ? cause : new Error("Local presentation failed"));
    });
  };
  private async respond(params: unknown) {
    const paused = decodePaused(params);
    const mismatch = paused.responseHeaders?.some(
      (header) =>
        header.name.toLowerCase() === "x-agent-native-client-mismatch" && header.value === "1",
    );
    if (paused.responseStatusCode !== undefined) {
      await this.debuggerSession.sendCommand("Fetch.continueRequest", {
        requestId: paused.requestId,
      });
      if (mismatch)
        this.fail(
          new Error(
            `Hosted action rejected this client (${paused.responseStatusCode}). Return to Original and rebuild.`,
          ),
        );
      return;
    }
    const headers = new Headers(paused.request.headers);
    if (paused.resourceType === "Document") headers.set("sec-fetch-dest", "document");
    const response = await this.localResponse(
      new Request(paused.request.url, { method: paused.request.method, headers }),
    );
    if (this.stopped) return;
    if (!response) {
      await this.debuggerSession.sendCommand("Fetch.continueRequest", {
        requestId: paused.requestId,
      });
      return;
    }
    const body = Buffer.from(await response.arrayBuffer()).toString("base64");
    if (this.stopped) return;
    if (paused.resourceType === "Document") this.documentServed = true;
    await this.debuggerSession.sendCommand("Fetch.fulfillRequest", {
      requestId: paused.requestId,
      responseCode: response.status,
      responseHeaders: [...response.headers].map(([name, value]) => ({ name, value })),
      body,
    });
  }
  async start() {
    this.debuggerSession.on("message", this.message);
    try {
      await this.debuggerSession.sendCommand("Fetch.enable", {
        patterns: [
          { urlPattern: `${this.origin}/*`, resourceType: "Document", requestStage: "Request" },
          { urlPattern: `${this.origin}/assets/*`, requestStage: "Request" },
          { urlPattern: `${this.origin}/_agent-native/actions/*`, requestStage: "Response" },
        ],
      });
    } catch (cause) {
      this.debuggerSession.off("message", this.message);
      throw cause;
    }
  }
  async close() {
    this.stopped = true;
    this.debuggerSession.off("message", this.message);
    await this.debuggerSession.sendCommand("Fetch.disable");
  }
}
