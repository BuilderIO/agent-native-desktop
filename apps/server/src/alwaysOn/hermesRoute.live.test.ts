// @effect-diagnostics nodeBuiltinImport:off - Spawns the real hermes binary against a loopback proxy.
/**
 * Opt-in receipt: a real `hermes` answers through the Builder proxy from a data root of its own,
 * and keeps answering after the route changes, which only happens if the app's gateway is replaced
 * (a gateway keeps the environment it started with). A scripted gateway stands in for Builder.io.
 *
 *   HERMES_ROUTE_LIVE=1 vp test run --dir apps/server src/alwaysOn/hermesRoute.live.test.ts
 */
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { startFakeGateway, type FakeGateway } from "../builderGateway/fakeGateway.testkit.ts";
import { runHermesSmoke } from "./hermesSmoke.ts";
import { hermesBuilderModelSlug } from "../builderGateway/hermesRoute.ts";
import { startBuilderGatewayProxy, type BuilderGatewayProxy } from "../builderGateway/proxy.ts";
import { checkHermesEngine } from "./hermesEngine.ts";
import { makeHermesGateway } from "./hermesGateway.ts";
import { hermesProcessEnvironment, hermesRouteKey } from "./hermesProfile.ts";

const enabled = process.env.HERMES_ROUTE_LIVE === "1";
const hermes = process.env.HERMES_BINARY?.trim() || `${NodeOS.homedir()}/.local/bin/hermes`;
const MODEL = { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", provider: "Anthropic" };

// The smoke asks for the card tool; the scripted model calls it once, then says DONE after the result.
const smokeTurn = (request: { readonly body: unknown }) => {
  const body = JSON.stringify(request.body);
  // Hermes defers MCP tools behind its tool_call bridge; the manifest in the prompt names this one.
  const mcpName = /(mcp[A-Za-z0-9_]*share_with_user)/.exec(body)?.[1];
  if (mcpName === undefined) return null;
  if (/tool[-_]result/.test(body)) {
    return {
      events: [
        { type: "text-delta", text: "DONE" },
        { type: "usage", inputTokens: 10, outputTokens: 1 },
        { type: "stop", reason: "end_turn", requestId: "req_smoke_done" },
      ],
    };
  }
  const card = {
    kind: "note",
    title: "Smoke check",
    summary: "Hermes can share a card.",
    urgency: "normal",
  };
  return {
    events: [
      {
        type: "tool-call",
        id: "toolu_smoke",
        name: "tool_call",
        input: { calls: [{ name: mcpName, arguments: card }] },
      },
      { type: "usage", inputTokens: 10, outputTokens: 1 },
      { type: "stop", reason: "tool_use", requestId: "req_smoke_call" },
    ],
  };
};

describe.skipIf(!enabled)("hermes through the Builder gateway proxy", () => {
  let gateway: FakeGateway;
  const proxies: BuilderGatewayProxy[] = [];
  const hermesGateway = makeHermesGateway();
  let home: string;
  let lastRoute: { baseUrl: string; bearer: string; model: string };

  beforeAll(async () => {
    home =
      process.env.HERMES_LIVE_HOME?.trim() ||
      (await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hermes-route-live-")));
    gateway = await startFakeGateway((request) =>
      request.path.endsWith("/discover")
        ? {
            rawBody: JSON.stringify({
              models: [{ publicId: MODEL.id, label: MODEL.label, provider: MODEL.provider }],
            }),
          }
        : (smokeTurn(request) ?? {
            events: [
              { type: "text-delta", text: "OK" },
              { type: "usage", inputTokens: 10, outputTokens: 1 },
              { type: "stop", reason: "end_turn", requestId: "req_live" },
            ],
          }),
    );
  });

  afterAll(async () => {
    await hermesGateway.stop(hermes, home, hermesProcessEnvironment(process.env, home, null));
    await Promise.all(proxies.map((proxy) => proxy.close()));
    await gateway?.close();
    if (process.env.HERMES_LIVE_HOME === undefined) {
      await NodeFSP.rm(home, { recursive: true, force: true });
    }
  });

  const answerThrough = async () => {
    const proxy = await startBuilderGatewayProxy({
      gatewayBaseUrl: gateway.baseUrl,
      getBuilderToken: () => "builder-test-token-not-a-secret",
    });
    proxies.push(proxy);
    const route = { baseUrl: proxy.baseUrl, bearer: proxy.bearer, model: MODEL.id };
    lastRoute = route;
    const started = await hermesGateway.ensure({
      command: hermes,
      home,
      env: hermesProcessEnvironment(process.env, home, route),
      key: hermesRouteKey(route),
    });
    expect(JSON.stringify(started)).toContain('"state":"running"');
    return checkHermesEngine({
      command: hermes,
      cwd: NodeOS.homedir(),
      env: hermesProcessEnvironment(process.env, home, null),
      model: hermesBuilderModelSlug(route),
      timeoutMs: 180_000,
    });
  };

  it("passes the update smoke: a reply, a tool call and an accepted card", async () => {
    await answerThrough();
    const result = await runHermesSmoke({
      command: hermes,
      cwd: NodeOS.homedir(),
      env: hermesProcessEnvironment(process.env, home, null),
      model: hermesBuilderModelSlug(lastRoute),
      timeoutMs: 180_000,
    });
    expect(result).toEqual({ ok: true });
  }, 600_000);

  it("answers through the proxy, and again after the proxy bearer changes", async () => {
    expect(await answerThrough()).toMatchObject({ state: "replying", reply: "OK" });
    const before = gateway.requests.length;
    // A new server start means a new proxy and bearer. A gateway still holding the old one would
    // be refused by the new proxy, so a reply here shows the gateway was replaced.
    expect(await answerThrough()).toMatchObject({ state: "replying", reply: "OK" });
    expect(gateway.requests.length).toBeGreaterThan(before);
  }, 600_000);
});
