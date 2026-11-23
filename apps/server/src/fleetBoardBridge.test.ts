import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  FleetBoardError,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect, it } from "@effect/vitest";

import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as FleetBoardBridge from "./fleetBoardBridge.ts";
import { makeOrchestrationSteerConsumer } from "./fleetBoardSteerWorker.ts";
import type { ThreadManagementSendInput } from "./orchestration-v2/ThreadManagementService.ts";

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly authHeader: string | undefined;
  readonly contentType: string | undefined;
  readonly body: unknown;
}

interface MockResponse {
  readonly status: number;
  readonly body: unknown;
  readonly contentType?: string;
}

const makeTestLayer = (baseDir: string, responder: (req: RecordedRequest) => MockResponse) => {
  const requests: Array<RecordedRequest> = [];

  const mockHttpClient = HttpClient.make((request) =>
    Effect.sync(() => {
      let parsedBody: unknown = null;
      let bodyContentType: string | undefined;
      if (request.body._tag === "Uint8Array") {
        parsedBody = JSON.parse(new TextDecoder().decode(request.body.body));
        bodyContentType = request.body.contentType;
      }
      const recorded: RecordedRequest = {
        method: request.method,
        url: request.url,
        authHeader: request.headers.authorization,
        contentType: request.headers["content-type"] ?? bodyContentType,
        body: parsedBody,
      };
      requests.push(recorded);
      const reply = responder(recorded);
      const contentType = reply.contentType ?? "application/json";
      const responseText =
        typeof reply.body === "string" && !contentType.includes("json")
          ? reply.body
          : JSON.stringify(reply.body);
      return HttpClientResponse.fromWeb(
        request,
        new Response(responseText, {
          status: reply.status,
          headers: { "content-type": contentType },
        }),
      );
    }),
  );

  const serverConfigLayer = ServerConfig.ServerConfig.layerTest(baseDir, baseDir);
  const hostLayer = Layer.mergeAll(
    Layer.succeed(HostProcess.Hostname, "dev-workstation"),
    Layer.succeed(HostProcess.Username, "sami"),
  );

  const layer = FleetBoardBridge.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(serverConfigLayer),
    Layer.provide(Layer.succeed(HttpClient.HttpClient, mockHttpClient)),
    Layer.provide(hostLayer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(NodeServices.layer),
  );

  return { layer, requests } as const;
};

describe("FleetBoardBridge", () => {
  it.effect(
    "preserves mounted /fleet URL prefixes for /_agent-native/actions/*, heartbeats provenance + owned_paths, and respects privacy toggles",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-bridge-" });
        const { layer, requests } = makeTestLayer(tmpDir, () => ({
          status: 200,
          body: { ok: true },
        }));

        yield* Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;

          const initial = yield* bridge.getStatus;
          expect(initial.state).toBe("disconnected");
          expect(initial.hasToken).toBe(false);

          const connected = yield* bridge.connect({
            joinCommand:
              "board join https://beta.agent-workspace.builder.io/fleet/ fbt_live_token_123 --actor codex-local --human Sami",
            harness: "codex",
          });
          expect(connected.state).toBe("connected");
          expect(connected.boardUrl).toBe("https://beta.agent-workspace.builder.io/fleet");
          expect(connected.provenance).toBe("codex-local via Sami");
          expect(connected.host).toBe("dev-workstation");
          expect(connected.hasToken).toBe(true);
          expect(requests).toHaveLength(1);
          expect(requests[0]?.method).toBe("POST");
          expect(requests[0]?.url).toBe(
            "https://beta.agent-workspace.builder.io/fleet/_agent-native/actions/heartbeat-board-actor",
          );
          expect(requests[0]?.authHeader).toBe("Bearer fbt_live_token_123");
          expect(requests[0]?.contentType).toBe("application/json");

          // Heartbeat with owned_paths while sharing is enabled
          const hb = yield* bridge.sendHeartbeat({
            repo: "BuilderIO/agent-native-desktop",
            branch: "feat/fleet-board",
            worktree: "/worktrees/fleet-board",
            ownedPaths: [
              "apps/server/src/fleetBoardBridge.ts",
              "apps/server/src/fleetBoardBridge.ts",
            ],
            status: "running",
          });
          expect(hb.provenance).toBe("codex-local via Sami");
          expect(hb.owned_paths).toEqual(["apps/server/src/fleetBoardBridge.ts"]);
          expect(hb.worktree).toBe("/worktrees/fleet-board");

          // Disable worktree path sharing -> owned_paths & worktree must be redacted
          const updated = yield* bridge.updatePreferences({ shareActiveWorktreePaths: false });
          expect(updated.preferences.shareActiveWorktreePaths).toBe(false);

          const privateHb = yield* bridge.sendHeartbeat({
            repo: "BuilderIO/agent-native-desktop",
            branch: "feat/fleet-board",
            worktree: "/worktrees/fleet-board",
            ownedPaths: ["apps/server/src/fleetBoardBridge.ts"],
            status: "running",
          });
          expect(privateHb.owned_paths).toEqual([]);
          expect(privateHb.worktree).toBeNull();
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "validates join-time heartbeat responses and refuses to save unverified config on 404, 401, HTML fallback, or ok:false",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const cases: ReadonlyArray<{
          readonly label: string;
          readonly response: MockResponse;
          readonly expectedReason: "network" | "unauthorized";
        }> = [
          {
            label: "404 wrong mount",
            response: { status: 404, body: { error: "not_found" } },
            expectedReason: "network",
          },
          {
            label: "401 unauthorized token",
            response: { status: 401, body: { error: "unauthorized" } },
            expectedReason: "unauthorized",
          },
          {
            label: "200 HTML SPA fallback",
            response: {
              status: 200,
              contentType: "text/html; charset=utf-8",
              body: "<!doctype html><html><body>Fleet</body></html>",
            },
            expectedReason: "network",
          },
          {
            label: "200 ok:false invalid token payload",
            response: {
              status: 200,
              body: { ok: false, error: "invalid_token", message: "Token expired" },
            },
            expectedReason: "unauthorized",
          },
        ];

        for (const testCase of cases) {
          const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-join-fail-" });
          const { layer } = makeTestLayer(tmpDir, () => testCase.response);

          yield* Effect.gen(function* () {
            const bridge = yield* FleetBoardBridge.FleetBoardBridge;
            const err = yield* bridge
              .connect({
                boardUrl: "https://beta.agent-workspace.builder.io/fleet",
                token: "bad_or_unverified_token",
              })
              .pipe(Effect.flip);

            expect(err.reason, testCase.label).toBe(testCase.expectedReason);

            const status = yield* bridge.getStatus;
            expect(status.state, testCase.label).toBe("disconnected");
            expect(status.hasToken, testCase.label).toBe(false);

            const configFile = yield* Path.Path.pipe(
              Effect.map((p) => p.join(tmpDir, "fleet-board.json")),
            );
            expect(yield* fs.exists(configFile), testCase.label).toBe(false);
          }).pipe(Effect.provide(layer));
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "publishes concise structured AgentActivity chips and gates PR chips by preference",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-activity-" });
        const { layer, requests } = makeTestLayer(tmpDir, () => ({
          status: 200,
          body: { ok: true },
        }));

        yield* Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;
          yield* bridge.connect({
            boardUrl: "https://fleet.example.com",
            token: "tok_act_1",
            actorName: "claude-code",
            humanName: "Sid",
            harness: "claude-code",
          });

          const testChip = yield* bridge.publishActivity({
            kind: "test_result",
            summary: "Unit tests green (14 passed, 0 failed)",
            boardThreadId: "board-thread-42",
            localThreadId: "local-thread-9",
            files: ["apps/server/src/fleetBoardBridge.ts"],
            testResult: { command: "vp test run", passed: 14, failed: 0, ok: true },
          });
          expect(testChip.published).toBe(true);
          expect(testChip.activity.provenance).toBe("claude-code via Sid");
          expect(testChip.activity.kind).toBe("test_result");

          yield* bridge.updatePreferences({ sharePullRequestActivity: false });
          const skippedPr = yield* bridge.publishActivity({
            kind: "pr_opened",
            summary: "Opened PR #999",
            pullRequest: {
              url: "https://github.com/BuilderIO/agent-native-desktop/pull/999",
              number: 999,
              title: "feat: fleet board bridge",
            },
          });
          expect(skippedPr.published).toBe(false);
          expect(skippedPr.skippedReason).toBe("pr_activity_disabled");

          // Only connect heartbeat + testChip POSTed (skippedPr never hit the network)
          const activityRequests = requests.filter((r) => r.url.endsWith("/api/board/activity"));
          expect(activityRequests).toHaveLength(1);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "polls unread mentions via mounted /_agent-native/actions/*, prioritizes send_now tool-boundary steers without killing human sessions, and deduplicates",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-mentions-" });
        const { layer, requests } = makeTestLayer(tmpDir, (req) => {
          if (req.url.endsWith("/_agent-native/actions/list-unread-mentions")) {
            return {
              status: 200,
              body: {
                board_events: [
                  {
                    id: "evt-mention-1",
                    event_type: "mention",
                    urgency: "mention",
                    sender: "Sid",
                    target_actor: "claude-local",
                    local_thread_id: "thread-a",
                    body: "@claude-local please check edge case on reconnect",
                    created_at: "2026-11-23T12:00:00.000Z",
                  },
                  {
                    id: "evt-steer-2",
                    event_type: "steer",
                    send_now: true,
                    sender: "Sami",
                    target_actor: "claude-local",
                    local_thread_id: "thread-a",
                    body: "Stop using GraphQL and switch to REST endpoint now",
                    created_at: "2026-11-23T12:00:05.000Z",
                  },
                ],
              },
            };
          }
          return { status: 200, body: { ok: true } };
        });

        yield* Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;
          yield* bridge.connect({
            joinCommand:
              "board join https://beta.agent-workspace.builder.io/fleet tok_poll_1 --actor claude-local --human Alex",
          });

          const delivered: Array<string> = [];
          const poll1 = yield* bridge.pollUnreadMentions({
            session: { isTurnActive: true, supportsActiveSteering: true },
            onSteerQueued: (steer) =>
              Effect.sync(() => {
                delivered.push(
                  `${steer.event.id}:${steer.mode}:kills=${String(steer.killsSession)}`,
                );
              }),
          });

          expect(poll1.received).toBe(2);
          expect(poll1.queued).toHaveLength(2);
          expect(poll1.acknowledgedIds).toEqual(["evt-mention-1", "evt-steer-2"]);
          expect(poll1.ackError).toBeNull();
          expect(poll1.telemetry).toEqual({
            received: 2,
            applied: 0,
            queued: 2,
            pending: 2,
          });
          expect(delivered).toEqual([
            "evt-mention-1:queue_after_turn:kills=false",
            "evt-steer-2:steer_at_tool_boundary:kills=false",
          ]);
          // Every queued steer strictly obeys the Gas Town Crew rule
          for (const steer of poll1.queued) {
            expect(steer.killsSession).toBe(false);
          }

          // Second poll with identical server events deduplicates cleanly
          const poll2 = yield* bridge.pollUnreadMentions({
            session: { isTurnActive: true, supportsActiveSteering: true },
          });
          expect(poll2.queued).toHaveLength(0);
          expect(poll2.acknowledgedIds).toEqual([]);
          expect(poll2.ackError).toBeNull();

          // Draining delivers urgent send_now steers first
          const drained = yield* bridge.drainSteerQueue("thread-a");
          expect(drained.map((item) => item.event.id)).toEqual(["evt-steer-2", "evt-mention-1"]);

          const statusAfterDrain = yield* bridge.getStatus;
          expect(statusAfterDrain.pendingSteerCount).toBe(0);

          const pollRequest = requests.find((r) =>
            r.url.endsWith("/_agent-native/actions/list-unread-mentions"),
          );
          expect(pollRequest?.method).toBe("POST");
          expect(pollRequest?.url).toBe(
            "https://beta.agent-workspace.builder.io/fleet/_agent-native/actions/list-unread-mentions",
          );
          expect(pollRequest?.authHeader).toBe("Bearer tok_poll_1");
          expect(pollRequest?.contentType).toBe("application/json");
          expect(pollRequest?.body).toEqual({ actor: "claude-local" });

          const ackRequest = requests.find((r) =>
            r.url.endsWith("/_agent-native/actions/ack-mentions"),
          );
          expect(ackRequest?.method).toBe("POST");
          expect(ackRequest?.url).toBe(
            "https://beta.agent-workspace.builder.io/fleet/_agent-native/actions/ack-mentions",
          );
          expect(ackRequest?.authHeader).toBe("Bearer tok_poll_1");
          expect(ackRequest?.contentType).toBe("application/json");
          expect(ackRequest?.body).toEqual({
            actor: "claude-local",
            ids: ["evt-mention-1", "evt-steer-2"],
          });
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "does NOT mark mention IDs acknowledged when ack-mentions fails and safely retries ack on the next poll",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-ack-fail-" });
        let ackAttempts = 0;

        const { layer, requests } = makeTestLayer(tmpDir, (req) => {
          if (req.url.endsWith("/_agent-native/actions/list-unread-mentions")) {
            return {
              status: 200,
              body: {
                mentions: [
                  {
                    id: 41,
                    targetActor: "codex-local",
                    channel: "eng",
                    threadId: 9,
                    author: "sami",
                    reason: "steer",
                    excerpt: "Please pause deploys until CI finishes",
                    createdAt: "2026-11-23T13:00:00.000Z",
                    ackedAt: null,
                  },
                  {
                    id: 42,
                    targetActor: "codex-local",
                    channel: "eng",
                    threadId: 9,
                    author: "sid",
                    reason: "mention",
                    excerpt: "@codex-local review PR #123",
                    createdAt: "2026-11-23T13:00:05.000Z",
                    ackedAt: null,
                  },
                ],
                unreadCount: 2,
                cursor: 42,
                actorKeys: ["codex-local"],
              },
            };
          }
          if (req.url.endsWith("/_agent-native/actions/ack-mentions")) {
            ackAttempts++;
            if (ackAttempts === 1) {
              return { status: 503, body: { error: "database_unavailable" } };
            }
            return { status: 200, body: { ackedCount: 2, cursor: 42 } };
          }
          return { status: 200, body: { ok: true } };
        });

        yield* Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;
          yield* bridge.connect({
            boardUrl: "https://beta.agent-workspace.builder.io/fleet",
            token: "tok_ack_retry",
            actorName: "codex-local",
            humanName: "Sami",
          });

          // First poll: ack fails with HTTP 503 -> MUST return acknowledgedIds: [] + ackError metadata!
          const poll1 = yield* bridge.pollUnreadMentions();
          expect(poll1.received).toBe(2);
          expect(poll1.queued).toHaveLength(2);
          expect(poll1.acknowledgedIds).toEqual([]);
          expect(poll1.ackError).not.toBeNull();
          expect(poll1.ackError?.reason).toBe("network");
          expect(poll1.ackError?.message).toContain("503");

          const telemetryAfterFailure = yield* bridge.getTelemetry;
          expect(telemetryAfterFailure.acknowledged).toBe(0);
          expect(telemetryAfterFailure.ackFailures).toBe(1);

          // Second poll: server returns the still-unacked mentions -> bridge does NOT duplicate local steers
          // AND retries ack-mentions, succeeding cleanly!
          const poll2 = yield* bridge.pollUnreadMentions();
          expect(poll2.received).toBe(2);
          expect(poll2.queued).toHaveLength(0);
          expect(poll2.acknowledgedIds).toEqual(["41", "42"]);
          expect(poll2.ackError).toBeNull();

          const telemetryAfterRecovery = yield* bridge.getTelemetry;
          expect(telemetryAfterRecovery.acknowledged).toBe(2);
          expect(telemetryAfterRecovery.ackFailures).toBe(1);

          const ackRequests = requests.filter((r) =>
            r.url.endsWith("/_agent-native/actions/ack-mentions"),
          );
          expect(ackRequests).toHaveLength(2);
          // Numeric IDs from apps/fleet are sent back as numbers for strict ackMentionsInput validation
          expect(ackRequests[1]?.body).toEqual({
            actor: "codex-local",
            ids: [41, 42],
          });
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "drains incoming send_now steers and @mentions into a live mock active session via planFleetBoardSteerDelivery (killsSession: false) and distinguishes received vs applied vs queued telemetry",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-live-drain-" });

        const projectId = ProjectId.make("proj-live-1");
        const activeThreadId = ThreadId.make("thread-live-1");
        const runId = RunId.make("run-live-1");
        const attemptId = RunAttemptId.make("attempt-live-1");
        const providerThreadId = ProviderThreadId.make("pthread-live-1");
        const providerSessionId = ProviderSessionId.make("psess-live-1");
        const providerTurnId = ProviderTurnId.make("pturn-live-1");

        let isTurnActive = true;
        let supportsActiveSteering = true;
        let hasActiveSession = true;
        const dispatchedSends: Array<ThreadManagementSendInput> = [];

        const mockRuntime = {
          listProjectThreads: () =>
            Effect.succeed(
              hasActiveSession ? [{ id: activeThreadId, projectId, settledAt: null }] : [],
            ),
          getThreadRecords: (threadId: ThreadId) => {
            if (!hasActiveSession || threadId !== activeThreadId) {
              return Effect.fail(
                new FleetBoardError({ reason: "storage", message: "thread not found" }),
              );
            }
            const runs: ReadonlyArray<OrchestrationV2Run> = isTurnActive
              ? [
                  {
                    id: runId,
                    ordinal: 1,
                    status: "running",
                    activeAttemptId: attemptId,
                    providerThreadId,
                  } as unknown as OrchestrationV2Run,
                ]
              : [];
            const providerThreads: ReadonlyArray<OrchestrationV2ProviderThread> = [
              {
                id: providerThreadId,
                providerSessionId,
              } as unknown as OrchestrationV2ProviderThread,
            ];
            const providerTurns: ReadonlyArray<OrchestrationV2ProviderTurn> = isTurnActive
              ? [
                  {
                    id: providerTurnId,
                    runAttemptId: attemptId,
                    status: "running",
                  } as unknown as OrchestrationV2ProviderTurn,
                ]
              : [];
            const providerSessions: ReadonlyArray<OrchestrationV2ProviderSession> = [
              {
                id: providerSessionId,
                capabilities: {
                  turns: {
                    supportsActiveSteering,
                    supportsQueuedMessages: true,
                    supportsInterrupt: true,
                    supportsSteeringByInterruptRestart: true,
                  },
                },
              } as unknown as OrchestrationV2ProviderSession,
            ];
            return Effect.succeed({
              thread: {
                id: activeThreadId,
                projectId,
                archivedAt: null,
                activeProviderThreadId: providerThreadId,
                settledAt: null,
              },
              runs,
              providerThreads,
              providerTurns,
              providerSessions,
            });
          },
          sendToThread: (input: ThreadManagementSendInput) =>
            Effect.sync(() => {
              dispatchedSends.push(input);
              // Verify we NEVER request a restart that could kill a human session.
              expect(input.mode).not.toBe("restart");
              if (input.mode === "steer") {
                return { delivery: "steered" as const };
              }
              return { delivery: isTurnActive ? ("queued" as const) : ("started" as const) };
            }),
        };

        const consumer = makeOrchestrationSteerConsumer(mockRuntime);

        let pollNumber = 0;
        const { layer } = makeTestLayer(tmpDir, (req) => {
          if (req.url.endsWith("/_agent-native/actions/list-unread-mentions")) {
            pollNumber++;
            if (pollNumber === 1) {
              return {
                status: 200,
                body: {
                  mentions: [
                    {
                      id: 101,
                      targetActor: "claude-desktop",
                      channel: "eng",
                      threadId: 55,
                      author: "sid",
                      reason: "mention",
                      excerpt: "@claude-desktop add a regression test after this turn",
                      createdAt: "2026-11-23T14:00:00.000Z",
                      ackedAt: null,
                    },
                    {
                      id: 102,
                      targetActor: "claude-desktop",
                      channel: "eng",
                      threadId: 55,
                      author: "sami",
                      reason: "steer",
                      excerpt: "Use REST /_agent-native/actions/* instead of GraphQL",
                      createdAt: "2026-11-23T14:00:02.000Z",
                      ackedAt: null,
                    },
                  ],
                },
              };
            }
            if (pollNumber === 2) {
              return {
                status: 200,
                body: {
                  mentions: [
                    {
                      id: 103,
                      targetActor: "claude-desktop",
                      channel: "eng",
                      threadId: 55,
                      author: "sami",
                      reason: "steer",
                      excerpt: "Hold on until the build passes",
                      createdAt: "2026-11-23T14:01:00.000Z",
                      ackedAt: null,
                    },
                  ],
                },
              };
            }
            return {
              status: 200,
              body: {
                mentions: [
                  {
                    id: 104,
                    targetActor: "claude-desktop",
                    channel: "eng",
                    threadId: 55,
                    author: "sami",
                    reason: "steer",
                    excerpt: "Ready to continue now",
                    createdAt: "2026-11-23T14:02:00.000Z",
                    ackedAt: null,
                  },
                ],
              },
            };
          }
          return { status: 200, body: { ok: true } };
        });

        yield* Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;
          yield* bridge.connect({
            boardUrl: "https://beta.agent-workspace.builder.io/fleet",
            token: "tok_live_drain",
            actorName: "claude-desktop",
            humanName: "Steve",
          });

          // 1) Active steerable session: urgent steer (102) drains FIRST as steer_at_tool_boundary (applied),
          //    standard @mention (101) drains as queue_after_turn (queued).
          const poll1 = yield* bridge.pollUnreadMentions({ consumer });
          expect(poll1.telemetry).toEqual({
            received: 2,
            applied: 1,
            queued: 1,
            pending: 0,
          });
          expect(poll1.applied).toEqual([
            {
              eventId: "102",
              threadId: activeThreadId,
              mode: "steer_at_tool_boundary",
              outcome: "applied",
              killsSession: false,
            },
          ]);
          expect(poll1.queuedDeliveries).toEqual([
            {
              eventId: "101",
              threadId: activeThreadId,
              mode: "queue_after_turn",
              outcome: "queued",
              killsSession: false,
            },
          ]);
          expect(dispatchedSends.map((s) => `${s.messageId}:${s.mode}`)).toEqual([
            "fleet-board:102:steer",
            "fleet-board:101:queue",
          ]);

          // 2) Active turn WITHOUT active steering capability: even send_now degrades safely to queue_after_turn!
          supportsActiveSteering = false;
          const poll2 = yield* bridge.pollUnreadMentions({ consumer });
          expect(poll2.telemetry).toEqual({
            received: 1,
            applied: 0,
            queued: 1,
            pending: 0,
          });
          expect(poll2.queuedDeliveries[0]).toEqual({
            eventId: "103",
            threadId: activeThreadId,
            mode: "queue_after_turn",
            outcome: "queued",
            killsSession: false,
          });
          expect(dispatchedSends[2]?.mode).toBe("queue");

          // 3) No active local session yet: stays pending in bridge queue, then drains immediately once an idle session appears!
          hasActiveSession = false;
          const poll3 = yield* bridge.pollUnreadMentions({ consumer });
          expect(poll3.telemetry).toEqual({
            received: 1,
            applied: 0,
            queued: 1,
            pending: 1,
          });

          hasActiveSession = true;
          isTurnActive = false;
          const drainedLater = yield* bridge.drainSteerQueueToConsumer(consumer);
          expect(drainedLater.appliedCount).toBe(1);
          expect(drainedLater.queuedCount).toBe(0);
          expect(drainedLater.pendingCount).toBe(0);
          expect(drainedLater.applied[0]).toEqual({
            eventId: "104",
            threadId: activeThreadId,
            mode: "deliver_immediate",
            outcome: "applied",
            killsSession: false,
          });

          const finalTelemetry = yield* bridge.getTelemetry;
          expect(finalTelemetry).toEqual({
            received: 4,
            applied: 2,
            queued: 2,
            pending: 0,
            acknowledged: 4,
            ackFailures: 0,
          });
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "claims, renews, and releases voluntary leases and fails cleanly on unauthorized token",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-lease-" });
        const { layer } = makeTestLayer(tmpDir, (req) => {
          if (req.authHeader === "Bearer bad_token") {
            return { status: 401, body: { error: "unauthorized" } };
          }
          return { status: 200, body: { ok: true } };
        });

        yield* Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;

          const authFailure = yield* bridge
            .connect({ boardUrl: "https://fleet.example.com", token: "bad_token" })
            .pipe(Effect.flip);
          expect(authFailure.reason).toBe("unauthorized");

          // Failed connect must not persist credentials
          const stillDisconnected = yield* bridge.getStatus;
          expect(stillDisconnected.state).toBe("disconnected");
          expect(stillDisconnected.hasToken).toBe(false);

          yield* bridge.connect({
            boardUrl: "https://fleet.example.com",
            token: "good_token",
            actorName: "antigravity-1",
            humanName: "Alex",
          });

          const lease = yield* bridge.claimLease({
            leaseId: "lease-1",
            repo: "BuilderIO/agent-native-desktop",
            branch: "feat/fleet-board",
            ownedPaths: ["packages/contracts/src/fleetBoard.ts"],
            ttlSeconds: 180,
          });
          expect(lease.leaseId).toBe("lease-1");
          expect(lease.owned_paths).toEqual(["packages/contracts/src/fleetBoard.ts"]);

          const renewed = yield* bridge.renewLease("lease-1", 600);
          expect(renewed.leaseId).toBe("lease-1");
          expect(DateTime.toEpochMillis(renewed.expiresAt)).toBeGreaterThanOrEqual(
            DateTime.toEpochMillis(lease.expiresAt),
          );

          const released = yield* bridge.releaseLease("lease-1");
          expect(released.released).toBe(true);

          const disconnected = yield* bridge.disconnect;
          expect(disconnected.disconnected).toBe(true);
          const finalStatus = yield* bridge.getStatus;
          expect(finalStatus.state).toBe("disconnected");
          expect(finalStatus.hasToken).toBe(false);

          // Verify config file was removed on disconnect
          const configFile = yield* Path.Path.pipe(
            Effect.map((p) => p.join(tmpDir, "fleet-board.json")),
          );
          expect(yield* fs.exists(configFile)).toBe(false);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
