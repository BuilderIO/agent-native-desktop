// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- A one-shot loopback listener for the browser sign-in redirect; it serves a single request outside the Effect runtime.
/**
 * The browser half of "Connect Builder.io": Builder's sign-in page redirects to a loopback
 * URL with the account's private key in the query string. The listener accepts exactly one
 * redirect that carries the state it handed out, then closes.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

const BUILDER_APP_HOST = "https://builder.io";
const BUILDER_CLI_AUTH_HOST = "agent-native-browser";
const BUILDER_CLI_AUTH_CLIENT_ID = "Agent-Native Browser";
// Builder may drop the query of a redirect URL while it adds the key, so the nonce rides in the path.
const CALLBACK_PATH_PREFIX = "/builder/callback/";

/** Builder's sign-in page, returning to `callbackUrl` with the key attached. */
export function buildBuilderCliAuthUrl(input: {
  readonly callbackUrl: string;
  readonly appHost?: string;
}): string {
  const callback = new URL(input.callbackUrl);
  const url = new URL("/cli-auth", input.appHost ?? BUILDER_APP_HOST);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("host", BUILDER_CLI_AUTH_HOST);
  url.searchParams.set("client_id", BUILDER_CLI_AUTH_CLIENT_ID);
  url.searchParams.set("redirect_url", callback.toString());
  url.searchParams.set("preview_url", callback.origin);
  url.searchParams.set("cli", "true");
  url.searchParams.set("framework", "agent-native");
  return url.toString();
}

export interface BuilderCallbackListener {
  /** Where Builder should send the browser back to, state included. */
  readonly callbackUrl: string;
  /** Settles with the private key; rejects when the wait times out or the listener is closed. */
  readonly privateKey: Promise<string>;
  readonly close: () => void;
}

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:15px system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;color:#222"><main style="text-align:center;max-width:24rem;padding:0 1.5rem"><h1 style="font-size:1.25rem;font-weight:600">${title}</h1><p style="color:#666">${body}</p></main></body></html>`;

const statesMatch = (provided: string, expected: string): boolean => {
  const digest = (value: string) => NodeCrypto.createHash("sha256").update(value).digest();
  return NodeCrypto.timingSafeEqual(digest(provided), digest(expected));
};

const decodePathSegment = (segment: string): string | null => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
};

export async function startBuilderCallbackListener(input: {
  readonly state: string;
  readonly timeoutMs: number;
}): Promise<BuilderCallbackListener> {
  let allowedHost = "";
  let settle: { readonly resolve: (key: string) => void; readonly reject: (error: Error) => void };
  const privateKey = new Promise<string>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // The caller may never await a listener it replaced, so a rejection must not go unhandled.
  privateKey.catch(() => undefined);

  const server = NodeHttp.createServer((request, response) => {
    const send = (status: number, title: string, body: string) => {
      response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
      response.end(page(title, body));
    };
    if (request.headers.host?.toLowerCase() !== allowedHost) {
      send(403, "Request refused", "This address only accepts the Builder.io sign-in redirect.");
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method !== "GET" || !url.pathname.startsWith(CALLBACK_PATH_PREFIX)) {
      send(404, "Not found", "Return to Agent-Native and try connecting again.");
      return;
    }
    const state = decodePathSegment(url.pathname.slice(CALLBACK_PATH_PREFIX.length));
    if (state === null || !statesMatch(state, input.state)) {
      send(400, "Sign-in expired", "Return to Agent-Native and try connecting again.");
      return;
    }
    const key = url.searchParams.get("p-key")?.trim();
    if (!key) {
      send(
        400,
        "Builder.io did not return a key",
        "Return to Agent-Native and try connecting again.",
      );
      return;
    }
    send(200, "Builder.io is connected", "You can close this tab and go back to Agent-Native.");
    settle.resolve(key);
  });

  const timer = setTimeout(() => {
    settle.reject(new Error("Timed out waiting for Builder.io sign-in."));
  }, input.timeoutMs);
  timer.unref();

  const close = () => {
    clearTimeout(timer);
    settle.reject(new Error("Builder.io sign-in was cancelled."));
    server.close();
    server.closeAllConnections();
  };
  void privateKey.then(
    () => setTimeout(close, 1_000).unref(),
    () => close(),
  );

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as NodeNet.AddressInfo;
  allowedHost = `127.0.0.1:${port}`;
  const callbackUrl = `http://${allowedHost}${CALLBACK_PATH_PREFIX}${encodeURIComponent(input.state)}`;
  return { callbackUrl, privateKey, close };
}
