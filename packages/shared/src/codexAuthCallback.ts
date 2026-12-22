// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Native loopback helper uses a bounded Node listener with AbortController cleanup.
import * as Schema from "effect/Schema";
import * as NodeHttp from "node:http";
import {
  CODEX_SIGN_IN_TIMEOUT_MS,
  codexAuthorizationRequest,
  codexCallbackUrl,
} from "@t3tools/shared/codexAuthHandoff";

export class CodexAuthCallbackError extends Schema.TaggedError<CodexAuthCallbackError>()(
  "CodexAuthCallbackError",
  { detail: Schema.String },
) {
  override get message() {
    return this.detail;
  }
}

interface ActiveListener {
  readonly state: string;
  readonly authorizationUrl: string;
  readonly port: number;
  readonly abort: AbortController;
  readonly closed: Promise<void>;
}

const listeners = new Map<string, ActiveListener>();

export function hasActiveCodexAuthCallback(authorizationUrl: string): boolean {
  const request = codexAuthorizationRequest(authorizationUrl);
  const listener = listeners.get(request.state);
  return (
    listener !== undefined &&
    listener.authorizationUrl === request.authorizationUrl &&
    !listener.abort.signal.aborted
  );
}

export function cancelCodexAuthCallback(authorizationUrl: string): Promise<void> {
  const { state } = codexAuthorizationRequest(authorizationUrl);
  const listener = listeners.get(state);
  if (!listener) return Promise.resolve();
  listener.abort.abort();
  return listener.closed;
}

function findAbortingListener(state: string, port: number): ActiveListener | undefined {
  const sameState = listeners.get(state);
  if (sameState?.abort.signal.aborted) return sameState;
  for (const listener of listeners.values()) {
    if (listener.port === port && listener.abort.signal.aborted) return listener;
  }
  return undefined;
}

/** Receive an authorization code locally. Credentials and PKCE stay on the target environment. */
export async function receiveCodexAuthCallback(
  authorizationUrl: string,
  openBrowser: (url: string) => Promise<boolean>,
  destination?: (callbackUrl: string) => string,
  signal?: AbortSignal,
) {
  const request = codexAuthorizationRequest(authorizationUrl);
  const port = Number(new URL(request.redirectUri).port);
  for (
    let closing = findAbortingListener(request.state, port);
    closing;
    closing = findAbortingListener(request.state, port)
  ) {
    if (signal?.aborted) {
      throw new CodexAuthCallbackError({ detail: "Sign-in cancelled on this computer." });
    }
    await closing.closed;
  }
  if (signal?.aborted) {
    throw new CodexAuthCallbackError({ detail: "Sign-in cancelled on this computer." });
  }
  if (listeners.has(request.state))
    throw new CodexAuthCallbackError({
      detail: "This sign-in is already open on this computer.",
    });
  const abort = new AbortController();
  const closed = Promise.withResolvers<void>();
  const entry: ActiveListener = {
    state: request.state,
    authorizationUrl: request.authorizationUrl,
    port,
    abort,
    closed: closed.promise,
  };
  const interrupted = () => abort.abort();
  signal?.addEventListener("abort", interrupted, { once: true });
  listeners.set(request.state, entry);
  const callback = Promise.withResolvers<string>();
  // Keep early open/bind failures from leaving an unobserved rejection behind.
  void callback.promise.catch(() => undefined);
  const server = NodeHttp.createServer((incoming, response) => {
    try {
      if (incoming.method !== "GET") throw new Error("method");
      const url = codexCallbackUrl(
        new URL(incoming.url ?? "/", request.redirectUri).toString(),
        request.redirectUri,
        request.state,
      ).toString();
      const returnUrl = destination?.(url);
      response.setHeader("cache-control", "no-store");
      response.setHeader("referrer-policy", "no-referrer");
      response.setHeader("x-content-type-options", "nosniff");
      if (returnUrl) {
        response.writeHead(303, { location: returnUrl }).end();
      } else {
        response.setHeader(
          "content-security-policy",
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        );
        response
          .writeHead(200, { "content-type": "text/html; charset=utf-8" })
          .end(
            '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>Agent-Native</title><style>body{font-family:system-ui;display:grid;place-items:center;min-height:90vh;margin:0}main{max-width:360px;padding:32px}h1{font-size:24px}p{line-height:1.6;opacity:.7}</style></head><body><main><h1>Return to Agent-Native</h1><p>Your sign-in response has been received. Agent-Native is finishing the connection. You can close this tab.</p></main></body></html>',
          );
      }
      callback.resolve(url);
    } catch {
      response.writeHead(400).end("This response does not belong to the active sign-in.");
    }
  });
  const interruptedCallback = () =>
    callback.reject(
      new CodexAuthCallbackError({
        detail:
          abort.signal.reason === "expired"
            ? "Sign-in expired. Try again."
            : "Sign-in cancelled on this computer.",
      }),
    );
  abort.signal.addEventListener("abort", interruptedCallback, { once: true });
  const timer = setTimeout(() => abort.abort("expired"), CODEX_SIGN_IN_TIMEOUT_MS);
  timer.unref();
  try {
    if (signal?.aborted)
      throw new CodexAuthCallbackError({ detail: "Sign-in cancelled on this computer." });
    await new Promise<void>((resolve, reject) => {
      server.once("error", () =>
        reject(
          new CodexAuthCallbackError({
            detail:
              "The ChatGPT callback port is in use on this computer. Close the other sign-in and try again, or paste the redirect URL in Agent-Native.",
          }),
        ),
      );
      server.listen(port, "127.0.0.1", resolve);
    });
    if (abort.signal.aborted) return await callback.promise;
    const opened = await Promise.race([openBrowser(request.authorizationUrl), callback.promise]);
    if (!opened)
      throw new CodexAuthCallbackError({ detail: "Could not open your sign-in browser." });
    return await callback.promise;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", interrupted);
    abort.signal.removeEventListener("abort", interruptedCallback);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (listeners.get(request.state) === entry) listeners.delete(request.state);
    closed.resolve();
  }
}
