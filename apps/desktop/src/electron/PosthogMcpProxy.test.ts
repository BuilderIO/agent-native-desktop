// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- A temporary discovery file and a real loopback listener.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { PosthogBearer } from "./PosthogAuth.ts";
import { startPosthogMcpProxy, type PosthogMcpProxy } from "./PosthogMcpProxy.ts";

const open: PosthogMcpProxy[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((proxy) => proxy.close()));
});

function setup(options: { signedIn: boolean; upstreamStatuses?: number[] }) {
  const seen: { url: string; authorization: string | null; body: string }[] = [];
  const statuses = [...(options.upstreamStatuses ?? [200])];
  const forced: boolean[] = [];
  const auth = {
    status: async () => ({
      signedIn: options.signedIn ? ("us" as const) : null,
      pending: null,
      error: null,
    }),
    bearer: async (opts?: { readonly force?: boolean }): Promise<PosthogBearer | null> => {
      forced.push(opts?.force === true);
      return options.signedIn
        ? { region: "us", host: "https://us.posthog.com", token: `tok-${forced.length}` }
        : null;
    },
  };
  const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen.push({
      url: String(input),
      authorization: headers.get("authorization"),
      body: init?.body ? new TextDecoder().decode(init.body as Uint8Array) : "",
    });
    const status = statuses.shift() ?? 200;
    return new Response(status === 200 ? '{"ok":true}' : "no", {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "posthog-mcp-"));
  const discoveryFile = NodePath.join(dir, "state", "posthog-mcp.json");
  return { auth, fake, seen, forced, discoveryFile };
}

async function start(s: ReturnType<typeof setup>) {
  const proxy = await startPosthogMcpProxy({
    auth: s.auth,
    fetch: s.fake,
    discoveryFile: s.discoveryFile,
  });
  open.push(proxy);
  return proxy;
}

describe("PostHog MCP loopback proxy", () => {
  it("adds Desktop's bearer, never the caller's, and publishes only a loopback URL", async () => {
    const s = setup({ signedIn: true });
    const proxy = await start(s);
    expect(JSON.parse(NodeFS.readFileSync(s.discoveryFile, "utf8"))).toEqual({ url: proxy.url });
    expect(proxy.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{20,}$/);

    const response = await fetch(`${proxy.url}/mcp`, {
      method: "POST",
      headers: { authorization: "Bearer from-the-caller", "content-type": "application/json" },
      body: '{"method":"tools/list"}',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(s.seen).toEqual([
      {
        url: "https://mcp.posthog.com/mcp",
        authorization: "Bearer tok-1",
        body: '{"method":"tools/list"}',
      },
    ]);
  });

  it("refreshes once on a 401 and retries with the forced token", async () => {
    const s = setup({ signedIn: true, upstreamStatuses: [401, 200] });
    const proxy = await start(s);
    const response = await fetch(`${proxy.url}/mcp`, { method: "POST", body: "{}" });
    expect(response.status).toBe(200);
    expect(s.forced).toEqual([false, true]);
    expect(s.seen.map((request) => request.authorization)).toEqual([
      "Bearer tok-1",
      "Bearer tok-2",
    ]);
  });

  it("stays out of the way when signed out: status says so and MCP calls get 401", async () => {
    const s = setup({ signedIn: false });
    const proxy = await start(s);
    expect(await (await fetch(`${proxy.url}/status`)).json()).toEqual({ signedIn: false });
    expect((await fetch(`${proxy.url}/mcp`, { method: "POST", body: "{}" })).status).toBe(401);
    expect(s.seen).toEqual([]);
  });

  it("reports signed in and refuses a caller without the run secret", async () => {
    const s = setup({ signedIn: true });
    const proxy = await start(s);
    expect(await (await fetch(`${proxy.url}/status`)).json()).toEqual({ signedIn: true });
    const origin = new URL(proxy.url).origin;
    expect((await fetch(`${origin}/wrong/mcp`, { method: "POST", body: "{}" })).status).toBe(403);
    expect((await fetch(`${origin}/mcp`, { method: "POST", body: "{}" })).status).toBe(403);
    expect(s.seen).toEqual([]);
  });

  it("removes the discovery file on close", async () => {
    const s = setup({ signedIn: true });
    const proxy = await start(s);
    await proxy.close();
    open.length = 0;
    expect(NodeFS.existsSync(s.discoveryFile)).toBe(false);
  });
});
