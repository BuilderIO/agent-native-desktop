import { NodeHttpServer } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Toolkit } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpSessionRegistry from "../../McpSessionRegistry.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import {
  bindGitReviewThread,
  clearGitReviewThreads,
  gitReviewConversation,
} from "../../GitReviewThreads.ts";
import { readGitContext } from "./handlers.ts";
import { GitContextTool } from "./tools.ts";

const environmentId = EnvironmentId.make("environment-git-context");
const reviewThread = ThreadId.make("assistant-discussion-review");
const otherReviewThread = ThreadId.make("assistant-discussion-other");
const ordinaryThread = ThreadId.make("thread-ordinary");
const subagentThread = ThreadId.make("assistant-discussion-subagent");

const shared = {
  status: "shared",
  kind: "hunk",
  repository: "demo",
  branch: "main",
  headSha: "a".repeat(40),
  commitSha: null,
  file: "src/a.ts",
  lines: "10-12",
  truncated: false,
  text: "@@ -10,3 +10,3 @@\n-old\n+new",
} as const;

const threadScope = (
  token: string,
  threadId: ThreadId,
  subagent = false,
): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId,
  requestNamespace: token,
  thread: {
    threadId,
    providerSessionId: token,
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    ...(subagent ? { subagent: true } : {}),
  },
  client: undefined,
  capabilities: new Set(["preview"]),
  issuedAt: 1,
});

const clientScope = (
  token: string,
  client: McpInvocationContext.McpClientCaller,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: token,
  thread: undefined,
  client,
  capabilities: new Set(),
  issuedAt: 1,
});

const outsideScopes = new Map<string, McpInvocationContext.McpInvocationScope>([
  [
    "outside",
    clientScope("outside", { sessionId: "outside", label: "Claude Code", access: "full-access" }),
  ],
  [
    "linked",
    clientScope("linked", {
      sessionId: "linked",
      label: "Peer",
      access: "full-access",
      linked: true,
    }),
  ],
]);

const scopes = new Map<string, McpInvocationContext.McpThreadInvocationScope>([
  ["review", threadScope("review", reviewThread)],
  ["other", threadScope("other", otherReviewThread)],
  ["ordinary", threadScope("ordinary", ordinaryThread)],
  ["subagent", threadScope("subagent", subagentThread, true)],
]);

const Toolkit_ = Toolkit.make(GitContextTool);

/** A real MCP server over loopback HTTP; only the desktop pane that holds the shared diff is scripted. */
const connect = (desktop: (conversationId: string, threadId: string) => unknown) =>
  Effect.gen(function* () {
    const asked: Array<{ conversationId: string; threadId: string }> = [];
    const broker = Layer.mock(PreviewAutomationBroker.PreviewAutomationBroker)({
      invoke: ((request: PreviewAutomationBroker.PreviewAutomationInvokeInput) => {
        const input = request.input as { operation: string; conversationId: string };
        asked.push({
          conversationId: input.conversationId,
          threadId: request.scope.thread.threadId,
        });
        return Effect.succeed(desktop(input.conversationId, request.scope.thread.threadId));
      }) as PreviewAutomationBroker.PreviewAutomationBroker["Service"]["invoke"],
    });
    const serverLayer = McpHttpServer.layerMcpTransport(
      McpHttpServer.toolkitRegistration(
        Toolkit_,
        McpToolAccess.toLayer(Toolkit_, {
          agent_native_git_context: McpToolAccess.readsAsCaller(readGitContext),
        }),
      ),
    ).pipe(
      Layer.provide(broker),
      Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
      Layer.provide(ServerSettings.layerTest({ linkedEnvironmentsEnabled: true })),
      Layer.provide(
        Layer.mock(McpSessionRegistry.McpSessionRegistry)({
          resolve: (presented) => Effect.succeed(scopes.get(presented)),
        }),
      ),
      // Outside clients arrive through this authenticator, never through a thread credential.
      Layer.provide(
        Layer.succeed(McpHttpServer.McpClientAuthenticator, {
          authenticate: (request) =>
            Effect.succeed(
              outsideScopes.get(request.headers.authorization?.replace("Bearer ", "") ?? ""),
            ),
        }),
      ),
    );
    yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.build,
    );
    const http = yield* HttpClient.HttpClient;
    const client = Effect.fn("syntheticMcpClient")(function* (token: string) {
      const headers = {
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      };
      const initialize = yield* http.post("/mcp", {
        headers,
        body: HttpBody.text(
          `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
          "application/json",
        ),
      });
      const rpc = (method: string, params: object) =>
        http
          .post("/mcp", {
            headers: {
              ...headers,
              "mcp-session-id": initialize.headers["mcp-session-id"]!,
              "mcp-protocol-version": "2025-06-18",
            },
            body: HttpBody.text(
              JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
              "application/json",
            ),
          })
          .pipe(Effect.flatMap((response) => response.json));
      return {
        listed: () =>
          rpc("tools/list", {}).pipe(
            Effect.map((body) =>
              (body as { result: { tools: ReadonlyArray<{ name: string }> } }).result.tools.map(
                (tool) => tool.name,
              ),
            ),
          ),
        call: (args: object = {}) =>
          rpc("tools/call", { name: "agent_native_git_context", arguments: args }).pipe(
            // A refused call is a tool error or a JSON-RPC error; both mean it did not run.
            Effect.map((body) => {
              const reply = body as {
                result?: { isError?: boolean; structuredContent?: unknown };
                error?: unknown;
              };
              return reply.result ?? { isError: true, structuredContent: reply.error };
            }),
          ),
      };
    });
    return { asked, client };
  });

const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.ensuring(Effect.sync(clearGitReviewThreads)),
    Effect.scoped,
    Effect.provide(NodeHttpServer.layerTest),
  );

it.effect("offers the read tool only to the discussion a diff was shared with", () =>
  run(
    Effect.gen(function* () {
      bindGitReviewThread(reviewThread, "git:one");
      const { client } = yield* connect(() => shared);
      expect(yield* (yield* client("review")).listed()).toEqual(["agent_native_git_context"]);
      expect(yield* (yield* client("ordinary")).listed()).toEqual([]);
      // A delegated child of the bound thread is not the discussion.
      bindGitReviewThread(subagentThread, "git:sub");
      expect(yield* (yield* client("subagent")).listed()).toEqual([]);
    }),
  ),
);

it.effect("never offers or answers the tool to an outside client, even with a diff shared", () =>
  run(
    Effect.gen(function* () {
      bindGitReviewThread(reviewThread, "git:one");
      const { asked, client } = yield* connect(() => shared);
      for (const token of ["outside", "linked"]) {
        const outside = yield* client(token);
        expect(yield* outside.listed()).toEqual([]);
        expect((yield* outside.call()).isError).toBe(true);
        expect((yield* outside.call({ conversationId: "git:one" })).isError).toBe(true);
      }
      expect(asked).toEqual([]);
      // The refusal did not spend the thread's own share.
      expect(gitReviewConversation(reviewThread)).toBe("git:one");
    }),
  ),
);

it.effect("returns the shared diff and asks the desktop only for the caller's own share", () =>
  run(
    Effect.gen(function* () {
      bindGitReviewThread(otherReviewThread, "git:two");
      bindGitReviewThread(reviewThread, "git:one");
      const { asked, client } = yield* connect(() => shared);
      // A newer share takes the tool from the discussion that had it, on both sides at once.
      expect(gitReviewConversation(otherReviewThread)).toBeUndefined();
      expect(yield* (yield* client("other")).listed()).toEqual([]);
      expect((yield* (yield* client("other")).call()).isError).toBe(true);
      const review = yield* client("review");
      const result = yield* review.call();
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual(shared);
      // The call names no share: an argument cannot redirect it to another discussion's diff.
      const redirected = yield* review.call({ conversationId: "git:two" });
      expect(redirected.isError).toBe(true);
      expect(asked).toEqual([{ conversationId: "git:one", threadId: reviewThread }]);
    }),
  ),
);

it.effect(
  "refuses a thread that was never shared a diff, even though calls are not listed-gated",
  () =>
    run(
      Effect.gen(function* () {
        bindGitReviewThread(reviewThread, "git:one");
        const { asked, client } = yield* connect(() => shared);
        for (const token of ["ordinary", "subagent"]) {
          const result = yield* (yield* client(token)).call();
          expect(result.isError).toBe(true);
        }
        expect(asked).toEqual([]);
      }),
    ),
);

it.effect("stops offering and answering once the desktop says the share ended", () =>
  run(
    Effect.gen(function* () {
      bindGitReviewThread(reviewThread, "git:one");
      let live: unknown = shared;
      const { asked, client } = yield* connect(() => live);
      const review = yield* client("review");
      expect((yield* review.call()).structuredContent).toEqual(shared);
      // Repository, selection, revision or close: the desktop answers revoked.
      live = { status: "revoked" };
      expect((yield* review.call()).structuredContent).toEqual({ status: "revoked" });
      expect(gitReviewConversation(reviewThread)).toBeUndefined();
      expect(yield* review.listed()).toEqual([]);
      // Even if the desktop later holds a new share, the old thread cannot read it.
      live = shared;
      expect((yield* review.call()).isError).toBe(true);
      expect(asked).toHaveLength(2);
    }),
  ),
);

it.effect("treats a malformed or oversized desktop answer as revoked", () =>
  run(
    Effect.gen(function* () {
      for (const answer of [
        { status: "shared", kind: "hunk" },
        { ...shared, text: "x".repeat(64_001) },
        "not an object",
      ]) {
        bindGitReviewThread(reviewThread, "git:one");
        const { client } = yield* connect(() => answer);
        const result = yield* (yield* client("review")).call();
        expect(result.structuredContent).toEqual({ status: "revoked" });
        expect(gitReviewConversation(reviewThread)).toBeUndefined();
      }
    }),
  ),
);
