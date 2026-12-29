import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { FleetBoardError } from "@t3tools/contracts/fleetBoard";
import {
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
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
  readonly rawBody?: string;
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
        reply.rawBody !== undefined
          ? reply.rawBody
          : typeof reply.body === "string" && !contentType.includes("json")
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

  // The same stored secrets another process (the CLI) writes to.
  const secrets = ServerSecretStore.layer.pipe(
    Layer.provide(serverConfigLayer),
    Layer.provide(NodeCrypto.layer),
    Layer.provide(NodeServices.layer),
  );

  return { layer, requests, secrets } as const;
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

          // Heartbeat with canonical ownedPaths while sharing is enabled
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
          expect(hb.ownedPaths).toEqual(["apps/server/src/fleetBoardBridge.ts"]);
          expect(hb.activeWorktree).toBe("/worktrees/fleet-board");
          expect(hb.activeRepo).toBe("BuilderIO/agent-native-desktop");
          expect(hb.activeBranch).toBe("feat/fleet-board");
          // Verify exact canonical wire keys on the HTTP body (zero legacy keys)
          const hbBody = requests[1]?.body as Record<string, unknown>;
          expect(Object.keys(hbBody).sort()).toEqual([
            "activeBranch",
            "activeRepo",
            "activeWorktree",
            "actor",
            "harness",
            "host",
            "human",
            "ownedPaths",
            "provenance",
            "sessionId",
            "status",
            "threadId",
            "timestamp",
          ]);

          // Disable worktree path sharing -> ownedPaths & activeWorktree must be redacted
          const updated = yield* bridge.updatePreferences({ shareActiveWorktreePaths: false });
          expect(updated.preferences.shareActiveWorktreePaths).toBe(false);

          const privateHb = yield* bridge.sendHeartbeat({
            repo: "BuilderIO/agent-native-desktop",
            branch: "feat/fleet-board",
            worktree: "/worktrees/fleet-board",
            ownedPaths: ["apps/server/src/fleetBoardBridge.ts"],
            status: "running",
          });
          expect(privateHb.ownedPaths).toEqual([]);
          expect(privateHb.activeWorktree).toBeNull();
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

          const skippedMilestone = yield* bridge.publishActivity({
            kind: "milestone",
            summary: "Completed fleet board hardening milestone",
          });
          expect(skippedMilestone.published).toBe(false);
          expect(skippedMilestone.skippedReason).toBe("pr_activity_disabled");

          // Only connect heartbeat + testChip POSTed (skipped PR & milestone never hit the network)
          const activityRequests = requests.filter((r) => r.url.endsWith("/api/board/activity"));
          expect(activityRequests).toHaveLength(1);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "validates lease and activity write responses like postAction and rejects HTML, invalid JSON, and ok:false",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const cases: ReadonlyArray<{
          readonly label: string;
          readonly response: MockResponse;
          readonly expectedReason: "network" | "unauthorized";
        }> = [
          {
            label: "HTML fallback",
            response: {
              status: 200,
              contentType: "text/html; charset=utf-8",
              body: "<!doctype html><html><body>Fallback</body></html>",
            },
            expectedReason: "network",
          },
          {
            label: "invalid JSON body",
            response: {
              status: 200,
              contentType: "application/json",
              body: null,
              rawBody: "not-json{",
            },
            expectedReason: "network",
          },
          {
            label: "ok:false rejection",
            response: {
              status: 200,
              body: { ok: false, error: "conflict", message: "Lease already held" },
            },
            expectedReason: "network",
          },
          {
            label: "ok:false unauthorized",
            response: {
              status: 200,
              body: { ok: false, error: "invalid_token", message: "Expired" },
            },
            expectedReason: "unauthorized",
          },
        ];

        for (const testCase of cases) {
          const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-write-val-" });
          const { layer } = makeTestLayer(tmpDir, (req) => {
            if (req.url.endsWith("/_agent-native/actions/heartbeat-board-actor")) {
              return { status: 200, body: { ok: true } };
            }
            return testCase.response;
          });

          yield* Effect.gen(function* () {
            const bridge = yield* FleetBoardBridge.FleetBoardBridge;
            yield* bridge.connect({
              boardUrl: "https://fleet.example.com",
              token: "tok_write_val",
            });

            const activityErr = yield* bridge
              .publishActivity({ kind: "test_result", summary: "Tests passed" })
              .pipe(Effect.flip);
            expect(activityErr.reason, `publishActivity ${testCase.label}`).toBe(
              testCase.expectedReason,
            );

            const claimErr = yield* bridge
              .claimLease({ leaseId: "lease-1", ownedPaths: ["a.ts"] })
              .pipe(Effect.flip);
            expect(claimErr.reason, `claimLease ${testCase.label}`).toBe(testCase.expectedReason);

            const renewErr = yield* bridge.renewLease("lease-1").pipe(Effect.flip);
            expect(renewErr.reason, `renewLease ${testCase.label}`).toBe(testCase.expectedReason);

            const releaseErr = yield* bridge.releaseLease("lease-1").pipe(Effect.flip);
            expect(releaseErr.reason, `releaseLease ${testCase.label}`).toBe(
              testCase.expectedReason,
            );
          }).pipe(Effect.provide(layer));
        }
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
                    id: "evt-before-0",
                    event_type: "mention",
                    sender: "Sid",
                    target_actor: "claude-local",
                    local_thread_id: "thread-a",
                    body: "@claude-local sent before messages were allowed",
                    created_at: "2026-11-23T11:00:00.000Z",
                  },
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
          yield* TestClock.setTime(Date.parse("2026-11-23T11:30:00.000Z"));
          const joined = yield* bridge.connect({
            joinCommand:
              "board join https://beta.agent-workspace.builder.io/fleet tok_poll_1 --actor claude-local --human Alex",
          });

          // A board starts without messages, and allowing them does not bring in earlier ones.
          expect(joined.preferences.messagesAllowedSince).toBeNull();
          const requestsBefore = requests.length;
          expect((yield* bridge.pollUnreadMentions()).received).toBe(0);
          expect(requests).toHaveLength(requestsBefore);
          yield* bridge.updatePreferences({ allowMessages: true });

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
          // Held only in memory (no durable consumer delivery) -> MUST NOT acknowledge on the board!
          expect(poll1.acknowledgedIds).toEqual([]);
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

          // Second poll with identical server events deduplicates cleanly and still does not ack undelivered events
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
          expect(ackRequest).toBeUndefined();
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
            preferences: { allowMessages: true },
          });

          const deliveredIds: Array<string> = [];
          const consumer: FleetBoardBridge.FleetBoardSteerConsumer = {
            resolveSession: () =>
              Effect.succeed({
                threadId: "thread-ack-1",
                projectId: "proj-ack-1",
                isTurnActive: false,
                supportsActiveSteering: true,
              }),
            deliverSteer: (_session, steer) =>
              Effect.sync(() => {
                deliveredIds.push(steer.event.id);
                return { outcome: "applied" as const, killsSession: false as const };
              }),
          };

          // First poll: delivered durably, then ack fails with HTTP 503 -> MUST return acknowledgedIds: [] + ackError metadata!
          const poll1 = yield* bridge.pollUnreadMentions({ consumer });
          expect(poll1.received).toBe(2);
          expect(poll1.queued).toHaveLength(2);
          expect(poll1.applied).toHaveLength(2);
          expect(poll1.acknowledgedIds).toEqual([]);
          expect(poll1.ackError).not.toBeNull();
          expect(poll1.ackError?.reason).toBe("network");
          expect(poll1.ackError?.message).toContain("503");

          const telemetryAfterFailure = yield* bridge.getTelemetry;
          expect(telemetryAfterFailure.acknowledged).toBe(0);
          expect(telemetryAfterFailure.ackFailures).toBe(1);

          // Second poll: server returns the still-unacked mentions -> bridge does NOT duplicate local steers
          // AND retries ack-mentions, succeeding cleanly!
          const poll2 = yield* bridge.pollUnreadMentions({ consumer });
          expect(poll2.received).toBe(2);
          expect(poll2.queued).toHaveLength(0);
          expect(deliveredIds).toEqual(["41", "42"]);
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
            preferences: { allowMessages: true },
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
          // Message ids carry the board's scope so another board reusing these event ids gets fresh receipts.
          const scope = FleetBoardBridge.fleetBoardScope(
            "https://beta.agent-workspace.builder.io/fleet",
          );
          expect(dispatchedSends.map((s) => `${s.messageId}:${s.mode}`)).toEqual([
            `fleet-board:${scope}:102:steer`,
            `fleet-board:${scope}:101:queue`,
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

          // 3) No active local session yet: stays pending in bridge queue AND is NOT acknowledged until delivered!
          hasActiveSession = false;
          const poll3 = yield* bridge.pollUnreadMentions({ consumer });
          expect(poll3.telemetry).toEqual({
            received: 1,
            applied: 0,
            queued: 1,
            pending: 1,
          });
          expect(poll3.acknowledgedIds).toEqual([]);

          const telemetryBeforeDrain = yield* bridge.getTelemetry;
          expect(telemetryBeforeDrain.acknowledged).toBe(3);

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
    "does not lose pending mentions across restart and never routes untargeted or ambiguous mentions to an arbitrary thread",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-routing-ack-" });

        const projectA = ProjectId.make("proj-a");
        const projectB = ProjectId.make("proj-b");
        const threadA = ThreadId.make("thread-a");
        const threadB = ThreadId.make("thread-b");
        const ackedByBoard = new Set<string>();
        const boardMentions = [
          {
            id: 201,
            targetActor: null as string | null,
            threadId: 70,
            author: "sami",
            reason: "mention",
            excerpt: "Untargeted broadcast without localThreadId",
            createdAt: "2026-11-23T15:00:00.000Z",
          },
          {
            id: 202,
            targetActor: "claude-desktop",
            threadId: 71,
            author: "sami",
            reason: "steer",
            excerpt: "Ambiguous steer across two active projects",
            createdAt: "2026-11-23T15:00:05.000Z",
          },
          {
            id: 203,
            targetActor: "other-agent",
            threadId: 72,
            author: "sami",
            reason: "steer",
            excerpt: "Addressed to a different actor",
            createdAt: "2026-11-23T15:00:10.000Z",
          },
        ];

        const makeBoardResponder =
          () =>
          (req: RecordedRequest): MockResponse => {
            if (req.url.endsWith("/_agent-native/actions/list-unread-mentions")) {
              return {
                status: 200,
                body: {
                  mentions: boardMentions.filter((m) => !ackedByBoard.has(String(m.id))),
                },
              };
            }
            if (req.url.endsWith("/_agent-native/actions/ack-mentions")) {
              const payload = req.body as { readonly ids?: ReadonlyArray<string | number> };
              for (const id of payload.ids ?? []) {
                ackedByBoard.add(String(id));
              }
              return { status: 200, body: { ok: true } };
            }
            return { status: 200, body: { ok: true } };
          };

        let activeThreadIds: ReadonlyArray<{
          readonly id: ThreadId;
          readonly projectId: ProjectId;
        }> = [
          { id: threadA, projectId: projectA },
          { id: threadB, projectId: projectB },
        ];
        const dispatched: Array<ThreadManagementSendInput> = [];

        const makeMockConsumer = () =>
          makeOrchestrationSteerConsumer({
            listProjectThreads: () =>
              Effect.succeed(
                activeThreadIds.map((entry) => ({
                  id: entry.id,
                  projectId: entry.projectId,
                  settledAt: null,
                })),
              ),
            getThreadRecords: (threadId) => {
              const entry = activeThreadIds.find((item) => item.id === threadId);
              if (!entry) {
                return Effect.fail(new FleetBoardError({ reason: "storage", message: "missing" }));
              }
              return Effect.succeed({
                thread: {
                  id: entry.id,
                  projectId: entry.projectId,
                  archivedAt: null,
                  activeProviderThreadId: ProviderThreadId.make(`pt-${entry.id}`),
                  settledAt: null,
                },
                runs: [
                  {
                    id: RunId.make(`run-${entry.id}`),
                    ordinal: 1,
                    status: "running",
                    activeAttemptId: RunAttemptId.make(`att-${entry.id}`),
                    providerThreadId: ProviderThreadId.make(`pt-${entry.id}`),
                  } as unknown as OrchestrationV2Run,
                ],
                providerThreads: [
                  {
                    id: ProviderThreadId.make(`pt-${entry.id}`),
                    providerSessionId: ProviderSessionId.make(`ps-${entry.id}`),
                  } as unknown as OrchestrationV2ProviderThread,
                ],
                providerTurns: [
                  {
                    id: ProviderTurnId.make(`turn-${entry.id}`),
                    runAttemptId: RunAttemptId.make(`att-${entry.id}`),
                    status: "running",
                  } as unknown as OrchestrationV2ProviderTurn,
                ],
                providerSessions: [
                  {
                    id: ProviderSessionId.make(`ps-${entry.id}`),
                    capabilities: {
                      turns: {
                        supportsActiveSteering: true,
                        supportsQueuedMessages: true,
                        supportsInterrupt: true,
                        supportsSteeringByInterruptRestart: true,
                      },
                    },
                  } as unknown as OrchestrationV2ProviderSession,
                ],
              });
            },
            sendToThread: (input) =>
              Effect.sync(() => {
                dispatched.push(input);
                return { delivery: "steered" as const };
              }),
          });

        // First server lifetime: two active threads across projects -> none of 201/202/203 may route or ack!
        const firstRun = makeTestLayer(tmpDir, makeBoardResponder());
        yield* Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;
          yield* bridge.connect({
            boardUrl: "https://fleet.example.com",
            token: "tok_restart_test",
            actorName: "claude-desktop",
            humanName: "Steve",
            preferences: { allowMessages: true },
          });

          const poll = yield* bridge.pollUnreadMentions({ consumer: makeMockConsumer() });
          expect(poll.applied).toHaveLength(0);
          expect(poll.queuedDeliveries).toHaveLength(0);
          expect(poll.telemetry.pending).toBe(3);
          expect(poll.acknowledgedIds).toEqual([]);
          expect(dispatched).toHaveLength(0);
          expect(Array.from(ackedByBoard)).toEqual([]);
        }).pipe(Effect.provide(firstRun.layer));

        // Simulated restart with fresh bridge layer over the same stateDir, now with only threadB active:
        // 202 (targeting claude-desktop) is still unread on the board, delivers unambiguously to threadB, and acks ONLY 202!
        activeThreadIds = [{ id: threadB, projectId: projectB }];
        const restartedRun = makeTestLayer(tmpDir, makeBoardResponder());
        yield* Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;
          const pollAfterRestart = yield* bridge.pollUnreadMentions({
            consumer: makeMockConsumer(),
          });
          expect(pollAfterRestart.applied.map((r) => `${r.eventId}->${r.threadId}`)).toEqual([
            `202->${threadB}`,
          ]);
          expect(pollAfterRestart.acknowledgedIds).toEqual(["202"]);
          expect(Array.from(ackedByBoard)).toEqual(["202"]);
          // 201 (no targetActor) and 203 (wrong targetActor) still stay pending and unacked.
          expect(pollAfterRestart.telemetry.pending).toBe(2);
        }).pipe(Effect.provide(restartedRun.layer));
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "routes unambiguously via explicit boardThreadId binding across multiple active projects and rejects URL userinfo or remote HTTP",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-binding-url-" });

        const projectA = ProjectId.make("proj-bind-a");
        const projectB = ProjectId.make("proj-bind-b");
        const threadA = ThreadId.make("thread-bind-a");
        const threadB = ThreadId.make("thread-bind-b");
        const dispatched: Array<ThreadManagementSendInput> = [];

        const { layer } = makeTestLayer(tmpDir, (req) => {
          if (req.url.endsWith("/_agent-native/actions/list-unread-mentions")) {
            return {
              status: 200,
              body: {
                mentions: [
                  {
                    id: 301,
                    targetActor: "claude-desktop",
                    threadId: 99,
                    author: "sami",
                    reason: "steer",
                    excerpt: "Route via board thread 99 binding",
                    createdAt: "2026-11-23T16:00:00.000Z",
                  },
                ],
              },
            };
          }
          return { status: 200, body: { ok: true } };
        });

        yield* Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;

          const remoteHttpErr = yield* bridge
            .connect({ boardUrl: "http://fleet.example.com", token: "tok" })
            .pipe(Effect.flip);
          expect(remoteHttpErr.reason).toBe("invalid_board_url");

          const userinfoErr = yield* bridge
            .connect({ boardUrl: "https://alice:secret@fleet.example.com", token: "tok" })
            .pipe(Effect.flip);
          expect(userinfoErr.reason).toBe("invalid_board_url");

          yield* bridge.connect({
            boardUrl: "http://127.0.0.1:4100",
            token: "tok_bind_test",
            actorName: "claude-desktop",
            humanName: "Steve",
            preferences: { allowMessages: true },
          });

          // Publish activity linking boardThreadId "99" -> localThreadId threadB
          yield* bridge.publishActivity({
            kind: "test_result",
            summary: "Bound thread B to board thread 99",
            boardThreadId: "99",
            localThreadId: threadB,
          });

          const consumer = makeOrchestrationSteerConsumer({
            listProjectThreads: () =>
              Effect.succeed([
                { id: threadA, projectId: projectA, settledAt: null },
                { id: threadB, projectId: projectB, settledAt: null },
              ]),
            getThreadRecords: (threadId) => {
              const projectId = threadId === threadA ? projectA : projectB;
              return Effect.succeed({
                thread: {
                  id: threadId,
                  projectId,
                  archivedAt: null,
                  activeProviderThreadId: ProviderThreadId.make(`pt-${threadId}`),
                  settledAt: null,
                },
                runs: [],
                providerThreads: [],
                providerTurns: [],
                providerSessions: [],
              });
            },
            sendToThread: (input) =>
              Effect.sync(() => {
                dispatched.push(input);
                return { delivery: "started" as const };
              }),
            resolveBoundThreadId: (boardThreadId) =>
              bridge
                .resolveBoundLocalThreadId(boardThreadId)
                .pipe(Effect.map((id) => (id !== null ? ThreadId.make(id) : null))),
          });

          const poll = yield* bridge.pollUnreadMentions({ consumer });
          expect(poll.applied.map((r) => `${r.eventId}->${r.threadId}`)).toEqual([
            `301->${threadB}`,
          ]);
          expect(poll.acknowledgedIds).toEqual(["301"]);
          expect(dispatched.map((s) => s.threadId)).toEqual([threadB]);
          // An untargeted mention on a bound board thread is not let into the bound local thread.
          expect(
            yield* consumer.resolveSession(
              {
                id: "302",
                eventType: "mention",
                urgency: "mention",
                sender: "sid",
                targetActor: null,
                boardThreadId: "99",
                localThreadId: null,
                body: "anyone?",
                createdAt: DateTime.makeUnsafe("2026-11-23T16:00:00.000Z"),
              },
              { actorName: "claude-desktop" },
            ),
          ).toBeNull();
        }).pipe(Effect.provide(layer));

        // Bindings survive a restart; reconnecting the same board keeps them, another board may reuse ids.
        const restarted = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
        yield* Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;
          expect(yield* bridge.resolveBoundLocalThreadId("99")).toBe(threadB);
          yield* bridge.connect({
            boardUrl: "http://127.0.0.1:4100",
            token: "tok_bind_test",
            actorName: "claude-desktop",
          });
          expect(yield* bridge.resolveBoundLocalThreadId("99")).toBe(threadB);
          // Another actor on the same board never routes into this actor's threads.
          yield* bridge.connect({
            boardUrl: "http://127.0.0.1:4100",
            token: "tok_bind_test",
            actorName: "codex-laptop",
          });
          expect(yield* bridge.resolveBoundLocalThreadId("99")).toBeNull();
          yield* bridge.connect({
            boardUrl: "http://127.0.0.1:4100",
            token: "tok_bind_test",
            actorName: "claude-desktop",
          });
          expect(yield* bridge.resolveBoundLocalThreadId("99")).toBe(threadB);
          yield* bridge.connect({
            boardUrl: "http://127.0.0.1:4200",
            token: "tok_other_board",
            actorName: "claude-desktop",
          });
          expect(yield* bridge.resolveBoundLocalThreadId("99")).toBeNull();
          // After a switch every request pairs the new board's URL with the new board's token.
          yield* bridge.sendHeartbeat();
          const heartbeat = restarted.requests.at(-1)!;
          expect(heartbeat.url.startsWith("http://127.0.0.1:4200")).toBe(true);
          expect(heartbeat.authHeader).toBe("Bearer tok_other_board");
          // Publishing on the other board keeps the first board's saved bindings, and switching back restores them.
          yield* bridge.publishActivity({
            kind: "test_result",
            summary: "Bound thread A on the second board",
            boardThreadId: "7",
            localThreadId: threadA,
          });
          yield* bridge.connect({
            boardUrl: "http://127.0.0.1:4100",
            token: "tok_bind_test",
            actorName: "claude-desktop",
          });
          expect(yield* bridge.resolveBoundLocalThreadId("99")).toBe(threadB);
          expect(yield* bridge.resolveBoundLocalThreadId("7")).toBeNull();
          // The cap evicts the oldest binding even when ids look like numbers.
          for (let index = 1000; index < 1500; index++) {
            yield* bridge.publishActivity({
              kind: "test_result",
              summary: "fill",
              boardThreadId: String(index),
              localThreadId: threadA,
            });
          }
          yield* bridge.publishActivity({
            kind: "test_result",
            summary: "newest",
            boardThreadId: "1",
            localThreadId: threadB,
          });
          expect(yield* bridge.resolveBoundLocalThreadId("1")).toBe(threadB);
          expect(yield* bridge.resolveBoundLocalThreadId("1000")).toBeNull();
          expect(yield* bridge.resolveBoundLocalThreadId("99")).toBeNull();
          // Leaving and rejoining the same board keeps its saved bindings.
          yield* bridge.disconnect;
          yield* bridge.connect({
            boardUrl: "http://127.0.0.1:4100",
            token: "tok_bind_test",
            actorName: "claude-desktop",
          });
          expect(yield* bridge.resolveBoundLocalThreadId("1")).toBe(threadB);
        }).pipe(Effect.provide(restarted.layer));

        // Settled history does not count toward the fallback inspection cap.
        let threadScans = 0;
        const many = makeOrchestrationSteerConsumer({
          listProjectThreads: () =>
            Effect.sync(() => threadScans++).pipe(
              Effect.as([
                ...Array.from({ length: 30 }, (_, index) => ({
                  id: ThreadId.make(`thread-settled-${index}`),
                  projectId: projectA,
                  settledAt: "2026-11-01T00:00:00.000Z",
                })),
                { id: threadA, projectId: projectA, settledAt: null },
              ]),
            ),
          getThreadRecords: (threadId) =>
            Effect.succeed({
              thread: {
                id: threadId,
                projectId: projectA,
                archivedAt: null,
                activeProviderThreadId: ProviderThreadId.make(`pt-${threadId}`),
                settledAt: null,
              },
              runs: [],
              providerThreads: [],
              providerTurns: [],
              providerSessions: [],
            }),
          sendToThread: () => Effect.succeed({ delivery: "started" as const }),
        });
        const drainContext = { actorName: "claude-desktop" };
        const resolved = yield* many.resolveSession(
          {
            id: "401",
            eventType: "mention",
            urgency: "mention",
            sender: "sid",
            targetActor: "claude-desktop",
            boardThreadId: null,
            localThreadId: null,
            body: "check the failing test",
            createdAt: DateTime.makeUnsafe("2026-11-23T16:00:00.000Z"),
          },
          drainContext,
        );
        expect(resolved?.threadId).toBe(threadA);
        // A drain's steers share one scan of local threads.
        yield* many.resolveSession(
          {
            id: "402",
            eventType: "mention",
            urgency: "mention",
            sender: "sid",
            targetActor: "claude-desktop",
            boardThreadId: null,
            localThreadId: null,
            body: "and this one",
            createdAt: DateTime.makeUnsafe("2026-11-23T16:00:01.000Z"),
          },
          drainContext,
        );
        expect(threadScans).toBe(1);

        // An event naming a local thread but no actor is never let in.
        expect(
          yield* many.resolveSession(
            {
              id: "403",
              eventType: "mention",
              urgency: "mention",
              sender: "sid",
              targetActor: null,
              boardThreadId: null,
              localThreadId: threadA,
              body: "run this",
              createdAt: DateTime.makeUnsafe("2026-11-23T16:00:00.000Z"),
            },
            drainContext,
          ),
        ).toBeNull();

        // An unreadable active thread might be the other eligible session, so nothing routes.
        const partlyUnreadable = makeOrchestrationSteerConsumer({
          listProjectThreads: () =>
            Effect.succeed([
              { id: threadA, projectId: projectA, settledAt: null },
              { id: ThreadId.make("thread-unreadable"), projectId: projectA, settledAt: null },
            ]),
          getThreadRecords: (threadId) =>
            threadId === threadA
              ? Effect.succeed({
                  thread: {
                    id: threadId,
                    projectId: projectA,
                    archivedAt: null,
                    activeProviderThreadId: ProviderThreadId.make(`pt-${threadId}`),
                    settledAt: null,
                  },
                  runs: [],
                  providerThreads: [],
                  providerTurns: [],
                  providerSessions: [],
                })
              : Effect.fail(new FleetBoardError({ reason: "storage", message: "unreadable" })),
          sendToThread: () => Effect.succeed({ delivery: "started" as const }),
        });
        expect(
          yield* partlyUnreadable.resolveSession(
            {
              id: "402",
              eventType: "mention",
              urgency: "mention",
              sender: "sid",
              targetActor: "claude-desktop",
              boardThreadId: null,
              localThreadId: null,
              body: "check the failing test",
              createdAt: DateTime.makeUnsafe("2026-11-23T16:00:00.000Z"),
            },
            { actorName: "claude-desktop" },
          ),
        ).toBeNull();

        // Defense-in-depth: legacy persisted config containing userinfo must never expose userinfo in status or send tokens
        const configPath = path.join(tmpDir, "userdata", "fleet-board.json");
        const rawConfig = JSON.parse(yield* fs.readFileString(configPath)) as Record<
          string,
          unknown
        >;
        yield* fs.writeFileString(
          configPath,
          `${JSON.stringify({ ...rawConfig, boardUrl: "https://alice:secret@fleet.example.com" })}\n`,
        );

        const reloaded = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
        yield* Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;
          const status = yield* bridge.getStatus;
          expect(status.boardUrl ?? "").not.toContain("alice");
          expect(status.boardUrl ?? "").not.toContain("secret");
          // The stored token belongs to the board it was saved with, so a rewritten board never gets it.
          expect(status.hasToken).toBe(false);
          const hbErr = yield* bridge.sendHeartbeat().pipe(Effect.flip);
          expect(["invalid_board_url", "not_connected"]).toContain(hbErr.reason);
          expect(reloaded.requests).toHaveLength(0);
        }).pipe(Effect.provide(reloaded.layer));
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

  it.effect("keeps admitting new mentions when unroutable ones fill the pending queue", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-full-queue-" });
      const mention = (id: number, excerpt: string) => ({
        id,
        targetActor: "codex-local",
        channel: "eng",
        threadId: 9,
        author: "sid",
        reason: "mention",
        excerpt,
        createdAt: "2026-11-23T13:00:00.000Z",
        ackedAt: null,
      });
      const stuck = Array.from({ length: 200 }, (_, index) => mention(index + 1, "stuck"));
      let poll = 0;
      const { layer } = makeTestLayer(tmpDir, (req) => {
        if (req.url.endsWith("/_agent-native/actions/list-unread-mentions")) {
          poll++;
          // The board keeps offering every unread mention, plus one new routable one on the second poll.
          const mentions = poll === 1 ? stuck : [...stuck, mention(500, "fresh")];
          return { status: 200, body: { mentions, unreadCount: mentions.length } };
        }
        return { status: 200, body: { ok: true } };
      });

      yield* Effect.gen(function* () {
        const bridge = yield* FleetBoardBridge.FleetBoardBridge;
        yield* bridge.connect({
          boardUrl: "http://127.0.0.1:4300",
          token: "tok_full_queue",
          actorName: "codex-local",
          preferences: { allowMessages: true },
        });
        const delivered: Array<string> = [];
        const consumer: FleetBoardBridge.FleetBoardSteerConsumer = {
          resolveSession: (event) =>
            Effect.succeed(
              event.body.includes("fresh")
                ? {
                    threadId: "thread-fresh",
                    projectId: "proj-fresh",
                    isTurnActive: false,
                    supportsActiveSteering: true,
                  }
                : null,
            ),
          deliverSteer: (_session, steer) =>
            Effect.sync(() => {
              delivered.push(steer.event.id);
              return { outcome: "applied" as const, killsSession: false as const };
            }),
        };
        yield* bridge.pollUnreadMentions({ consumer });
        expect(delivered).toEqual([]);
        const second = yield* bridge.pollUnreadMentions({ consumer });
        expect(delivered).toEqual(["500"]);
        expect(second.acknowledgedIds).toEqual(["500"]);

        const off = yield* bridge.updatePreferences({ allowMessages: false });
        expect(off.pendingSteerCount).toBe(0);
        yield* bridge.pollUnreadMentions({ consumer });
        expect(delivered).toEqual(["500"]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reads past a full page of earlier unread mentions to a new one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-earlier-page-" });
      const unread = Array.from({ length: 51 }, (_, index) => ({
        id: index + 1,
        targetActor: "codex-local",
        author: "sid",
        reason: "mention",
        excerpt: "Please check this",
        createdAt: index < 50 ? "2026-11-23T11:00:00.000Z" : "2026-11-23T12:00:00.000Z",
      }));
      const { layer, requests } = makeTestLayer(tmpDir, (req) => {
        if (req.url.endsWith("/_agent-native/actions/list-unread-mentions")) {
          const { afterId = 0, limit = 50 } = req.body as { afterId?: number; limit?: number };
          const mentions = unread.filter((item) => item.id > afterId).slice(0, limit);
          return { status: 200, body: { mentions, cursor: mentions.at(-1)?.id ?? afterId } };
        }
        return { status: 200, body: { ok: true } };
      });

      yield* Effect.gen(function* () {
        const bridge = yield* FleetBoardBridge.FleetBoardBridge;
        yield* TestClock.setTime(Date.parse("2026-11-23T11:30:00.000Z"));
        yield* bridge.connect({
          boardUrl: "http://127.0.0.1:4350",
          token: "tok_earlier_page",
          actorName: "codex-local",
          preferences: { allowMessages: true },
        });
        const delivered: Array<string> = [];
        const consumer: FleetBoardBridge.FleetBoardSteerConsumer = {
          resolveSession: () =>
            Effect.succeed({
              threadId: "thread-new",
              projectId: "proj-new",
              isTurnActive: false,
              supportsActiveSteering: true,
            }),
          deliverSteer: (_session, steer) =>
            Effect.sync(() => {
              delivered.push(steer.event.id);
              return { outcome: "applied" as const, killsSession: false as const };
            }),
        };
        const poll = yield* bridge.pollUnreadMentions({ consumer });
        expect(delivered).toEqual(["51"]);
        expect(poll.acknowledgedIds).toEqual(["51"]);
        const acks = requests.filter((req) => req.url.endsWith("/ack-mentions"));
        expect(acks.map((req) => req.body)).toEqual([{ actor: "codex-local", ids: [51] }]);

        yield* bridge.pollUnreadMentions({ consumer });
        expect(requests.at(-1)?.body).toMatchObject({ afterId: 50 });
        expect(delivered).toEqual(["51"]);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("stops using a token another process removed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-cli-leave-" });
      const server = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
      const cli = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
      yield* Effect.gen(function* () {
        const bridge = yield* FleetBoardBridge.FleetBoardBridge;
        yield* bridge.connect({ boardUrl: "http://127.0.0.1:4400", token: "tok_server" });
        yield* bridge.sendHeartbeat();
        // The CLI leaves the board from its own process, sharing the same stored credentials.
        yield* Effect.gen(function* () {
          const other = yield* FleetBoardBridge.FleetBoardBridge;
          yield* other.disconnect;
        }).pipe(Effect.provide(cli.layer));
        const sentBefore = server.requests.length;
        const error = yield* bridge.sendHeartbeat().pipe(Effect.flip);
        expect(error.reason).toBe("not_connected");
        expect(server.requests.length).toBe(sentBefore);
      }).pipe(Effect.provide(server.layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("never pairs the stored board with a token saved for another board mid-join", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-mid-join-" });
      const server = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
      yield* Effect.gen(function* () {
        const bridge = yield* FleetBoardBridge.FleetBoardBridge;
        yield* bridge.connect({ boardUrl: "http://127.0.0.1:4500", token: "tok_board_a" });
        // The CLI has written board B's token but not yet board B's config.
        yield* Effect.gen(function* () {
          const store = yield* ServerSecretStore.ServerSecretStore;
          yield* store.set(
            "fleet-board-token",
            new TextEncoder().encode("fleet-board-token/v2\nhttp://127.0.0.1:4501\ntok_board_b"),
          );
        }).pipe(Effect.provide(server.secrets));
        const sentBefore = server.requests.length;
        const error = yield* bridge.sendHeartbeat().pipe(Effect.flip);
        expect(error.reason).toBe("not_connected");
        expect(server.requests.length).toBe(sentBefore);
      }).pipe(Effect.provide(server.layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a board the CLI joined from another process", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-cli-join-" });
      const server = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
      const cli = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
      yield* Effect.gen(function* () {
        const bridge = yield* FleetBoardBridge.FleetBoardBridge;
        yield* bridge.connect({ boardUrl: "http://127.0.0.1:4600", token: "tok_first" });
        yield* Effect.gen(function* () {
          const other = yield* FleetBoardBridge.FleetBoardBridge;
          yield* other.connect({ boardUrl: "http://127.0.0.1:4601", token: "tok_second" });
        }).pipe(Effect.provide(cli.layer));
        const status = yield* bridge.getStatus;
        expect(status.boardUrl).toBe("http://127.0.0.1:4601");
        expect(status.hasToken).toBe(true);
        // Leaving announces offline on the board the CLI moved to, with that board's token.
        yield* bridge.disconnect;
        const offline = server.requests.at(-1)!;
        expect(offline.url.startsWith("http://127.0.0.1:4601")).toBe(true);
        expect(offline.authHeader).toBe("Bearer tok_second");
      }).pipe(Effect.provide(server.layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("does not save preferences over a board the CLI joined meanwhile", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-prefs-race-" });
      const server = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
      const cli = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
      yield* Effect.gen(function* () {
        const bridge = yield* FleetBoardBridge.FleetBoardBridge;
        yield* bridge.connect({ boardUrl: "http://127.0.0.1:4700", token: "tok_one" });
        // The server reads its connection, then the CLI joins another board before it saves.
        yield* bridge.getStatus;
        yield* Effect.gen(function* () {
          const other = yield* FleetBoardBridge.FleetBoardBridge;
          yield* other.connect({ boardUrl: "http://127.0.0.1:4701", token: "tok_two" });
        }).pipe(Effect.provide(cli.layer));
        yield* bridge.updatePreferences({ sharePullRequestActivity: false });
        const status = yield* bridge.getStatus;
        expect(status.boardUrl).toBe("http://127.0.0.1:4701");
        expect(status.hasToken).toBe(true);
      }).pipe(Effect.provide(server.layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("two processes joining at once leave one consistent board and token", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-parallel-join-" });
      const first = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
      const second = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
      const join = (layer: typeof first.layer, boardUrl: string, token: string) =>
        Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;
          return yield* bridge.connect({ boardUrl, token }).pipe(Effect.exit);
        }).pipe(Effect.provide(layer));
      yield* Effect.all(
        [
          join(first.layer, "http://127.0.0.1:4800", "tok_first"),
          join(second.layer, "http://127.0.0.1:4801", "tok_second"),
        ],
        { concurrency: "unbounded" },
      );
      yield* Effect.gen(function* () {
        const bridge = yield* FleetBoardBridge.FleetBoardBridge;
        const status = yield* bridge.getStatus;
        // Whichever join won, its board and token are stored together.
        expect(["http://127.0.0.1:4800", "http://127.0.0.1:4801"]).toContain(status.boardUrl);
        expect(status.hasToken).toBe(true);
        yield* bridge.sendHeartbeat();
        const sent = first.requests.at(-1)!;
        expect(sent.authHeader).toBe(
          status.boardUrl === "http://127.0.0.1:4800" ? "Bearer tok_first" : "Bearer tok_second",
        );
      }).pipe(Effect.provide(first.layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );
  it.effect("reports a stored board URL that requests would reject as an error", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-legacy-http-" });
      const server = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
      yield* Effect.gen(function* () {
        const bridge = yield* FleetBoardBridge.FleetBoardBridge;
        yield* bridge.connect({ boardUrl: "http://127.0.0.1:4900", token: "tok_legacy" });
      }).pipe(Effect.provide(server.layer));
      // A legacy config on plain HTTP to a remote host, with its legacy unpaired token.
      const path = yield* Path.Path;
      const configPath = path.join(tmpDir, "userdata", "fleet-board.json");
      const rawConfig = JSON.parse(yield* fs.readFileString(configPath)) as Record<string, unknown>;
      yield* fs.writeFileString(
        configPath,
        `${JSON.stringify({ ...rawConfig, boardUrl: "http://fleet.example.com" })}\n`,
      );
      yield* Effect.gen(function* () {
        const store = yield* ServerSecretStore.ServerSecretStore;
        yield* store.set("fleet-board-token", new TextEncoder().encode("tok_legacy"));
      }).pipe(Effect.provide(server.secrets));
      const reloaded = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
      yield* Effect.gen(function* () {
        const bridge = yield* FleetBoardBridge.FleetBoardBridge;
        const status = yield* bridge.getStatus;
        expect(status.state).toBe("error");
        expect(status.lastError).toContain("invalid");
        expect(reloaded.requests).toHaveLength(0);
      }).pipe(Effect.provide(reloaded.layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("exchanges single-use br_ redeem codes before sending the join heartbeat", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-redeem-" });
      const redeemCode = `br_${"a".repeat(32)}`;
      const issuedRunToken = `bt_${"b".repeat(43)}`;
      const server = makeTestLayer(tmpDir, (req) => {
        if (req.url.endsWith("/_agent-native/actions/redeem-board-token")) {
          expect(req.authHeader).toBeUndefined();
          expect(req.body).toEqual({ code: redeemCode });
          return {
            status: 200,
            body: {
              tokenId: "11111111-1111-4111-8111-111111111111",
              token: issuedRunToken,
              channel: "decks-2/",
              role: "worker",
              expiresAt: "2026-11-25T00:00:00.000Z",
            },
          };
        }
        if (req.url.endsWith("/_agent-native/actions/heartbeat-board-actor")) {
          expect(req.authHeader).toBe(`Bearer ${issuedRunToken}`);
          return { status: 200, body: { ok: true } };
        }
        return { status: 404, body: { error: "not_found" } };
      });

      yield* Effect.gen(function* () {
        const bridge = yield* FleetBoardBridge.FleetBoardBridge;
        const status = yield* bridge.connect({
          boardUrl: "https://agent-workspace.builder.io/fleet",
          token: redeemCode,
          actorName: "claude-local",
          humanName: "sid",
          harness: "claude-code",
        });
        expect(status.state).toBe("connected");
        expect(server.requests).toHaveLength(2);
        expect(server.requests[0]?.url).toBe(
          "https://agent-workspace.builder.io/fleet/_agent-native/actions/redeem-board-token",
        );
        expect(server.requests[1]?.url).toBe(
          "https://agent-workspace.builder.io/fleet/_agent-native/actions/heartbeat-board-actor",
        );
      }).pipe(Effect.provide(server.layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "auto-joins from shared @agent-native/fleet credentials when Desktop has no local config yet",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-autojoin-" });
        const sharedFleetDir = yield* fs.makeTempDirectoryScoped({
          prefix: "agent-native-fleet-shared-",
        });
        const sharedToken = `bt_${"s".repeat(43)}`;
        yield* fs.writeFileString(
          path.join(sharedFleetDir, "connection.json"),
          `${JSON.stringify({
            endpointUrl: "https://agent-workspace.builder.io/fleet",
            actor: "claude-local",
            human: "sid",
            host: "sid-mbp",
            harness: "claude-code",
            connectedAt: "2026-11-24T12:00:00.000Z",
          })}\n`,
        );
        yield* fs.writeFileString(
          path.join(sharedFleetDir, "credential.token"),
          `agent-native-presence-token/v1\nhttps://agent-workspace.builder.io/fleet\n${sharedToken}\n`,
        );

        const server = makeTestLayer(tmpDir, () => ({ status: 200, body: { ok: true } }));
        const layerWithEnv = FleetBoardBridge.layer.pipe(
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ServerConfig.ServerConfig.layerTest(tmpDir, tmpDir)),
          Layer.provide(
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) =>
                Effect.sync(() => {
                  const auth = request.headers.authorization;
                  expect(auth).toBe(`Bearer ${sharedToken}`);
                  return HttpClientResponse.fromWeb(
                    request,
                    new Response(JSON.stringify({ ok: true }), {
                      status: 200,
                      headers: { "content-type": "application/json" },
                    }),
                  );
                }),
              ),
            ),
          ),
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(HostProcess.Hostname, "dev-workstation"),
              Layer.succeed(HostProcess.Username, "sami"),
              Layer.succeed(HostProcess.Environment, { AGENT_NATIVE_FLEET_HOME: sharedFleetDir }),
            ),
          ),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(NodeServices.layer),
        );

        yield* Effect.gen(function* () {
          const bridge = yield* FleetBoardBridge.FleetBoardBridge;
          const status = yield* bridge.getStatus;
          expect(status.state).toBe("connected");
          expect(status.boardUrl).toBe("https://agent-workspace.builder.io/fleet");
          expect(status.provenance).toBe("claude-local via sid");
          expect(status.host).toBe("sid-mbp");
          expect(status.harness).toBe("claude-code");
          expect(status.preferences.messagesAllowedSince).toBeNull();
          const hb = yield* bridge.sendHeartbeat({ status: "running" });
          expect(hb.actor).toBe("claude-local");
          expect(hb.human).toBe("sid");

          // Auto-imported connections support preference updates cleanly.
          const updatedPrefs = yield* bridge.updatePreferences({
            shareActiveWorktreePaths: false,
          });
          expect(updatedPrefs.preferences.shareActiveWorktreePaths).toBe(false);

          // Explicit Desktop disconnect stays disconnected rather than bouncing back.
          const left = yield* bridge.disconnect;
          expect(left.disconnected).toBe(true);
          const afterLeave = yield* bridge.getStatus;
          expect(afterLeave.state).toBe("disconnected");

          // A fresh CLI join with a newer connectedAt timestamp auto-imports cleanly again.
          yield* fs.writeFileString(
            path.join(sharedFleetDir, "connection.json"),
            `${JSON.stringify({
              endpointUrl: "https://agent-workspace.builder.io/fleet",
              actor: "claude-local",
              human: "sid",
              host: "sid-mbp",
              harness: "claude-code",
              connectedAt: "2026-11-24T12:15:00.000Z",
            })}\n`,
          );
          const rejoined = yield* bridge.getStatus;
          expect(rejoined.state).toBe("connected");
          expect(rejoined.boardUrl).toBe("https://agent-workspace.builder.io/fleet");
        }).pipe(Effect.provide(layerWithEnv));
        expect(server.requests).toHaveLength(0);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
