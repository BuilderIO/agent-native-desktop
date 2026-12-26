import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as ServerConfig from "../config.ts";
import { startFakeMailspring } from "../mailspring/MailspringFake.testkit.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";

const threadId = ThreadId.make("thread-mailspring-test");
const invocation = (overrides: Partial<McpInvocationContext.McpInvocationScope> = {}) => ({
  environmentId: EnvironmentId.make("environment-mailspring-test"),
  requestNamespace: "provider-session-mailspring-test",
  thread: {
    threadId,
    providerSessionId: "provider-session-mailspring-test",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set<McpInvocationContext.McpCapability>(),
  issuedAt: 1,
  ...overrides,
});
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const layerTest = McpHttpServer.layerMailspringToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(McpToolAccessTestkit.liveThreadsLayer),
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-mailspring-toolkit-test-" }),
  ),
  Layer.provide(NodeServices.layer),
);

describe("mailspring_read", () => {
  it.effect("reads mail only for this environment's threads while the user has it on", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        expect(server.tools.map(({ tool }) => tool.name)).toEqual(["mailspring_read"]);
        const call = (
          args: Record<string, unknown>,
          scope: McpInvocationContext.McpInvocationScope = invocation(),
        ) =>
          server
            .callTool({ name: "mailspring_read", arguments: args })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              Effect.provideService(McpSchema.McpServerClient, client),
            );

        const off = yield* call({ tool: "get_selected_threads" });
        expect(off.isError).toBe(true);
        expect(JSON.stringify(off.content)).toContain("Read-only mail assistant is off");

        const { stateDir } = yield* ServerConfig.ServerConfig;
        const fake = yield* startFakeMailspring(stateDir);
        const read = yield* call({ tool: "get_selected_threads" });
        expect(read.isError).toBe(false);
        expect(read.structuredContent).toEqual({
          text: "synthetic get_selected_threads {}",
        });

        for (const tool of ["search_mail", "get_message", "get_thread"]) {
          expect(Exit.isFailure(yield* Effect.exit(call({ tool })))).toBe(true);
        }
        expect(Exit.isFailure(yield* Effect.exit(call({ tool: "send_draft" })))).toBe(true);

        // Outside clients are not even offered the tool.
        const outside = yield* Effect.exit(
          call(
            { tool: "get_selected_threads" },
            invocation({
              thread: undefined,
              client: { sessionId: "s", label: "Claude", access: "full-access" },
            }),
          ),
        );
        expect(Exit.isFailure(outside)).toBe(true);

        const linked = yield* call(
          { tool: "get_selected_threads" },
          invocation({
            client: { sessionId: "link", label: "Peer", access: "read-only", linked: true },
          }),
        );
        expect(linked.isError).toBe(true);
        expect(JSON.stringify(linked.content)).not.toContain("synthetic");

        yield* fake.write({ ...fake.running, agentsEnabled: false });
        const disabled = yield* call({ tool: "get_selected_threads" });
        expect(disabled.isError).toBe(true);
        expect(JSON.stringify(disabled.content)).not.toContain("synthetic");
      }),
    ).pipe(Effect.provide(layerTest)),
  );
});
