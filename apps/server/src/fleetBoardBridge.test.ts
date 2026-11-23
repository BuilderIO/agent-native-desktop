import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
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

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly authHeader: string | undefined;
  readonly body: unknown;
}

const makeTestLayer = (
  baseDir: string,
  responder: (req: RecordedRequest) => { readonly status: number; readonly body: unknown },
) => {
  const requests: Array<RecordedRequest> = [];

  const mockHttpClient = HttpClient.make((request) =>
    Effect.sync(() => {
      let parsedBody: unknown = null;
      if (request.body._tag === "Uint8Array") {
        parsedBody = JSON.parse(new TextDecoder().decode(request.body.body));
      }
      const recorded: RecordedRequest = {
        method: request.method,
        url: request.url,
        authHeader: request.headers.authorization,
        body: parsedBody,
      };
      requests.push(recorded);
      const reply = responder(recorded);
      return HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(reply.body), {
          status: reply.status,
          headers: { "content-type": "application/json" },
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
    "connects via 1-line `board join`, heartbeats provenance + owned_paths, and respects privacy toggles",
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
              "board join https://fleet.example.com/ fbt_live_token_123 --actor codex-local --human Sami",
            harness: "codex",
          });
          expect(connected.state).toBe("connected");
          expect(connected.provenance).toBe("codex-local via Sami");
          expect(connected.host).toBe("dev-workstation");
          expect(connected.hasToken).toBe(true);
          expect(requests).toHaveLength(1);
          expect(requests[0]?.url).toBe("https://fleet.example.com/api/board/heartbeat");
          expect(requests[0]?.authHeader).toBe("Bearer fbt_live_token_123");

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
    "polls unread mentions, prioritizes send_now tool-boundary steers without killing human sessions, and deduplicates",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "fleet-board-mentions-" });
        const { layer, requests } = makeTestLayer(tmpDir, (req) => {
          if (req.url.includes("/api/board/list-unread-mentions")) {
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
              "board join https://fleet.example.com tok_poll_1 --actor claude-local --human Alex",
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

          // Draining delivers urgent send_now steers first
          const drained = yield* bridge.drainSteerQueue("thread-a");
          expect(drained.map((item) => item.event.id)).toEqual(["evt-steer-2", "evt-mention-1"]);

          const statusAfterDrain = yield* bridge.getStatus;
          expect(statusAfterDrain.pendingSteerCount).toBe(0);

          const ackRequest = requests.find((r) => r.url.endsWith("/api/board/mentions/ack"));
          expect(ackRequest?.body).toEqual({
            actorName: "claude-local",
            event_ids: ["evt-mention-1", "evt-steer-2"],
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
