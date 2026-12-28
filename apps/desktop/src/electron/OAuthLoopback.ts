// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- One-shot native OAuth callback and PKCE.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
export const desktopClientName = "Agent-Native Desktop";
export function createPkce() {
  const state = NodeCrypto.randomBytes(32).toString("base64url");
  const verifier = NodeCrypto.randomBytes(32).toString("base64url");
  return {
    state,
    verifier,
    challenge: NodeCrypto.createHash("sha256").update(verifier).digest("base64url"),
  };
}

function sameString(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && NodeCrypto.timingSafeEqual(left, right);
}

export function listenForCode(
  state: string,
  signal: AbortSignal,
  path: string,
  callbackTimeoutMs: number,
  refusal: (error: string | null) => string,
) {
  return new Promise<{ port: number; code: Promise<string> }>((resolve, reject) => {
    let settle!: { ok: (code: string) => void; fail: (error: Error) => void };
    const code = new Promise<string>((ok, fail) => {
      settle = { ok, fail };
    });
    code.catch(() => undefined);
    signal.throwIfAborted();
    const server = NodeHttp.createServer((req, res) => {
      const port = (server.address() as { port: number }).port;
      const reply = (status: number, text: string) => {
        res.writeHead(status, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(
          `<!doctype html><meta charset="utf-8"><title>${desktopClientName}</title><body style="font:15px system-ui;margin:3rem auto;max-width:28rem"><p>${text}</p>`,
        );
      };
      // A page in a browser can aim at 127.0.0.1 with a rebinding host name. Only our own socket name passes.
      if (req.headers.host !== `127.0.0.1:${port}`) return reply(403, "Not allowed.");
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
      if (url.pathname !== path) return reply(404, "Not found.");
      if (req.method !== "GET") return reply(405, "Not allowed.");
      const got = url.searchParams.get("state");
      // A stranger without the state cannot end the wait, so it stays open for the real redirect.
      if (!got || url.searchParams.getAll("state").length !== 1 || !sameString(got, state))
        return reply(400, "This sign-in link is not valid.");
      const error = url.searchParams.get("error");
      const authorizationCode = url.searchParams.get("code");
      if (
        url.searchParams.has("error") ||
        !authorizationCode ||
        url.searchParams.getAll("code").length !== 1
      ) {
        reply(200, "Sign-in was not completed. You can close this tab.");
        settle.fail(new Error(refusal(error)));
      } else {
        reply(200, `Signed in. You can close this tab and return to ${desktopClientName}.`);
        settle.ok(authorizationCode);
      }
      close();
    });
    function close() {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
    }
    const timer = setTimeout(() => {
      settle.fail(new Error("Sign-in took too long. Try again."));
      close();
    }, callbackTimeoutMs);
    signal.addEventListener(
      "abort",
      () => {
        const cancelled = new Error("Sign-in was cancelled.");
        reject(cancelled);
        settle.fail(cancelled);
        close();
      },
      { once: true },
    );
    server.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.listen({ port: 0, host: "127.0.0.1", signal }, () => {
      resolve({ port: (server.address() as { port: number }).port, code });
    });
  });
}
