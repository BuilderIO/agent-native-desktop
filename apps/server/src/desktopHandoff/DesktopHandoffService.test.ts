import { phoneChannel } from "./phoneChannel.ts";
import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  AuthEnvironmentMaintainScope,
  AuthStandardClientScopes,
  WS_METHODS,
  type DesktopHandoffReviewReport,
  type DesktopHandoffSnapshot,
  type DesktopHandoffStatusReport,
  type DesktopTelemetryEditPhoneApp,
  type DesktopTelemetryRequestHandoff,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { RPC_REQUIRED_SCOPES } from "../auth/RpcAuthorization.ts";
import * as ServerConfig from "../config.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as DesktopHandoffService from "./DesktopHandoffService.ts";

const sampleSnapshot = (
  overrides: Partial<DesktopHandoffSnapshot> = {},
): DesktopHandoffSnapshot => ({
  available: true,
  hostName: "Steve's MacBook Pro",
  packages: [
    {
      id: "figcraft",
      name: "FigCraft",
      catalogVersion: "0.20.0",
      installedVersion: "0.20.0",
      canRollback: false,
      sourceEditable: true,
    },
  ],
  editors: [],
  t3: {
    supported: true,
    prepared: false,
    saved: false,
    previewing: false,
    updating: false,
    canRollback: false,
    mods: [],
  },
  updatedAt: 1_700_000_000_000,
  ...overrides,
});

describe("DesktopHandoffService", () => {
  it("gates review, request, and cancel RPCs behind AuthEnvironmentMaintainScope", () => {
    assert.equal(
      RPC_REQUIRED_SCOPES[WS_METHODS.desktopHandoffEditApp],
      AuthEnvironmentMaintainScope,
    );
    assert.equal(
      RPC_REQUIRED_SCOPES[WS_METHODS.desktopHandoffOpenApp],
      AuthEnvironmentMaintainScope,
    );
    assert.equal(
      RPC_REQUIRED_SCOPES[WS_METHODS.desktopHandoffGetReview],
      AuthEnvironmentMaintainScope,
    );
    assert.equal(
      RPC_REQUIRED_SCOPES[WS_METHODS.desktopHandoffRequest],
      AuthEnvironmentMaintainScope,
    );
    assert.equal(
      RPC_REQUIRED_SCOPES[WS_METHODS.desktopHandoffCancel],
      AuthEnvironmentMaintainScope,
    );
  });

  it.effect("fails closed when desktopHandoff flag is off or host is non-darwin", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-handoff-off-" });
      const baseConfig = yield* ServerConfig.ServerConfig.pipe(
        Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
      );
      const offService = yield* DesktopHandoffService.make().pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeCrypto.layer,
            Layer.succeed(HostProcess.Platform, "darwin"),
            Layer.succeed(ServerConfig.ServerConfig, {
              ...baseConfig,
              mode: "desktop",
              desktopTelemetryControlFd: 5,
            }),
            DesktopTelemetryReceiver.layerTest(),
          ),
        ),
      );
      assert.isFalse(offService.available);
      assert.isTrue(Exit.isFailure(yield* Effect.exit(offService.getStatus)));

      const linuxService = yield* DesktopHandoffService.make().pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeCrypto.layer,
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(ServerConfig.ServerConfig, {
              ...baseConfig,
              mode: "desktop",
              desktopHandoff: true,
              desktopTelemetryControlFd: 5,
            }),
            DesktopTelemetryReceiver.layerTest(),
          ),
        ),
      );
      assert.isFalse(linuxService.available);
      assert.isTrue(Exit.isFailure(yield* Effect.exit(linuxService.getStatus)));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "queries status, forwards expectedReviewDigest on requests, and fetches review summaries over the trusted desktop pipe",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-handoff-on-" });
        const statusBus = yield* PubSub.unbounded<DesktopHandoffStatusReport>();
        const reviewBus = yield* PubSub.unbounded<DesktopHandoffReviewReport>();
        let channel: string | undefined;
        const cancelled: string[] = [];
        const forwardedDigests: Array<string | undefined> = [];
        const digest = "b".repeat(64);

        const receiverLayer = DesktopTelemetryReceiver.layerTest({
          desktopHandoffStatus: PubSub.subscribe(statusBus).pipe(
            Effect.map((sub) => ({
              latest: Option.none<DesktopHandoffStatusReport>(),
              changes: Stream.fromSubscription(sub),
            })),
          ),
          desktopHandoffReviews: PubSub.subscribe(reviewBus).pipe(
            Effect.map((sub) => Stream.fromSubscription(sub)),
          ),
          queryDesktopHandoffStatus: (queryId, open, edit) => {
            channel = open?.channel;
            return PubSub.publish(statusBus, {
              ...(edit?.version === "kept" && edit.prompt === "Change the sidebar"
                ? { chat: { threadId: "mac-chat" } }
                : {}),
              opened: open?.version === "kept",
              version: 1,
              type: "desktopHandoffStatus",
              queryId,
              snapshot: sampleSnapshot(),
            }).pipe(Effect.asVoid);
          },
          requestDesktopHandoff: (input) => {
            forwardedDigests.push(input.expectedReviewDigest);
            const state = {
              requestId: input.requestId,
              targetKind: input.targetKind,
              targetId: input.targetId,
              targetName: "FigCraft",
              action: input.action,
              stage: "awaiting_approval" as const,
              message: "Approve on Steve's MacBook Pro",
              updatedAt: 1_700_000_000_100,
            };
            return PubSub.publish(statusBus, {
              version: 1,
              type: "desktopHandoffStatus",
              snapshot: sampleSnapshot(
                state.targetKind === "reviewed_mod" || state.action === "setup"
                  ? { activeModRequest: state }
                  : {
                      activeRequest: state as NonNullable<DesktopHandoffSnapshot["activeRequest"]>,
                    },
              ),
            }).pipe(Effect.asVoid);
          },
          queryDesktopHandoffReview: (input) =>
            PubSub.publish(reviewBus, {
              version: 1,
              type: "desktopHandoffReview",
              queryId: input.queryId,
              review: {
                targetKind: input.targetKind,
                targetId: input.targetId,
                targetName: "FigCraft",
                reviewDigest: digest,
                files: ["apps/figcraft-web/src/ui.rs"],
                additions: 12,
                deletions: 2,
                diffExcerpt:
                  "diff --git a/apps/figcraft-web/src/ui.rs b/apps/figcraft-web/src/ui.rs\n+hello\n",
                truncated: false,
              },
            }).pipe(Effect.asVoid),
          cancelDesktopHandoff: (requestId) =>
            Effect.sync(() => {
              cancelled.push(requestId);
            }),
        });

        const baseConfig = yield* ServerConfig.ServerConfig.pipe(
          Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
        );
        const configLayer = Layer.succeed(ServerConfig.ServerConfig, {
          ...baseConfig,
          mode: "desktop",
          desktopHandoff: true,
          desktopTelemetryControlFd: 5,
        });

        const service = yield* DesktopHandoffService.make().pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeCrypto.layer,
              Layer.succeed(HostProcess.Platform, "darwin"),
              configLayer,
              receiverLayer,
            ),
          ),
        );

        assert.isTrue(service.available);
        const status = yield* service.getStatus;
        assert.equal(status.hostName, "Steve's MacBook Pro");
        assert.equal(status.packages[0]?.id, "figcraft");

        const edit = { id: "t3", version: "kept", prompt: "Change the sidebar" } as const;
        assert.deepStrictEqual(yield* service.editApp(edit), { threadId: "mac-chat" });
        assert.isTrue(
          Exit.isFailure(yield* Effect.exit(service.editApp({ ...edit, version: "stale" }))),
        );
        const { launchId } = yield* service.openApp({ id: "t3", version: "kept" }, "paired");
        assert.equal(channel, phoneChannel("paired", launchId));
        assert.notEqual(channel, phoneChannel("another", launchId));
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(service.openApp({ id: "t3", version: "stale" }, "paired")),
          ),
        );
        const review = yield* service.getReview({
          targetKind: "editor_source",
          targetId: "figcraft",
        });
        assert.deepEqual(review.files, ["apps/figcraft-web/src/ui.rs"]);
        assert.equal(review.reviewDigest, digest);

        const req = yield* service.request({
          targetKind: "editor_source",
          targetId: "figcraft",
          action: "keep",
          expectedReviewDigest: digest,
        });
        assert.equal(req.stage, "awaiting_approval");
        assert.deepEqual(forwardedDigests, [digest]);

        const cancelResult = yield* service.cancel({ requestId: req.requestId });
        assert.isTrue(cancelResult.cancelled);
        assert.deepEqual(cancelled, [req.requestId]);
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "binds phone approvals to live full-access sessions and fails closed on replay, drift, expiry, revocation, and restricted scopes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-handoff-approval-" });
        const statusBus = yield* PubSub.unbounded<DesktopHandoffStatusReport>();
        const forwardedRequests: Array<{
          readonly requestId: string;
          readonly targetKind: string;
          readonly targetId: string;
          readonly action: string;
          readonly phoneApproved?: DesktopTelemetryRequestHandoff["phoneApproved"];
        }> = [];
        const forwardedEdits: Array<DesktopTelemetryEditPhoneApp | undefined> = [];

        const forwardedCancellations: Array<{
          readonly requestId: string;
          readonly revokeSessionId?: string;
        }> = [];
        const modSnapshot = sampleSnapshot({
          pushesUpdates: true,
          reviewedMods: [
            {
              id: "excalidraw:" + "a".repeat(64),
              appId: "excalidraw",
              appName: "Excalidraw",
              modVersion: "a".repeat(64),
              baseVersion: "1.0.0",
              name: "Compact Toolbar",
              description: "Tighter toolbar spacing.",
              installed: false,
              canUndo: true,
              widensPermissions: false,
            },
            {
              id: "excalidraw:" + "b".repeat(64),
              appId: "excalidraw",
              appName: "Excalidraw",
              modVersion: "b".repeat(64),
              baseVersion: "1.0.0",
              name: "Extra Access Mod",
              description: "Requests extra host access.",
              installed: false,
              canUndo: true,
              widensPermissions: true,
            },
            {
              id: "excalidraw:" + "e".repeat(64),
              appId: "excalidraw",
              appName: "Excalidraw",
              modVersion: "e".repeat(64),
              baseVersion: "1.0.0",
              name: "Blank Mod",
              description: "   ",
              installed: false,
              canUndo: false,
              widensPermissions: false,
            },
          ],
        });

        const receiverLayer = DesktopTelemetryReceiver.layerTest({
          desktopHandoffStatus: PubSub.subscribe(statusBus).pipe(
            Effect.map((sub) => ({
              latest: Option.none<DesktopHandoffStatusReport>(),
              changes: Stream.fromSubscription(sub),
            })),
          ),
          desktopHandoffReviews: Effect.succeed(Stream.empty),
          queryDesktopHandoffStatus: (queryId, _open, edit) => {
            forwardedEdits.push(edit);
            return PubSub.publish(statusBus, {
              version: 1,
              type: "desktopHandoffStatus",
              queryId,
              snapshot: modSnapshot,
              ...(edit
                ? edit.approvedSetup
                  ? { chat: { threadId: "setup-approved-chat" } }
                  : {
                      chat: {
                        setupPlan: {
                          appId: edit.id,
                          appName: "Excalidraw",
                          baseVersion: edit.version,
                          tools: ["Node.js"],
                          downloadBytes: 25_000_000,
                          diskGB: 1,
                          planDigest: "c".repeat(64),
                          requiresMacApproval: edit.canApproveOnPhone !== true,
                        },
                      },
                    }
                : {}),
            }).pipe(Effect.asVoid);
          },
          requestDesktopHandoff: (input) => {
            forwardedRequests.push(input);
            const state = {
              requestId: input.requestId,
              targetKind: input.targetKind,
              targetId: input.targetId,
              targetName: "Compact Toolbar",
              action: input.action,
              stage: "running" as const,
              updatedAt: 1_700_000_000_200,
            };
            return PubSub.publish(statusBus, {
              version: 1,
              type: "desktopHandoffStatus",
              snapshot: sampleSnapshot(
                input.targetKind === "reviewed_mod" || input.action === "setup"
                  ? { activeModRequest: state }
                  : {
                      activeRequest: state as NonNullable<DesktopHandoffSnapshot["activeRequest"]>,
                    },
              ),
            }).pipe(Effect.asVoid);
          },
          cancelDesktopHandoff: (requestId, revokeSessionId) => {
            forwardedCancellations.push({
              requestId,
              ...(revokeSessionId ? { revokeSessionId } : {}),
            });
            return Effect.void;
          },
        });

        const baseConfig = yield* ServerConfig.ServerConfig.pipe(
          Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
        );
        const service = yield* DesktopHandoffService.make().pipe(
          Effect.provide(
            Layer.mergeAll(
              NodeCrypto.layer,
              Layer.succeed(HostProcess.Platform, "darwin"),
              Layer.succeed(ServerConfig.ServerConfig, {
                ...baseConfig,
                mode: "desktop",
                desktopHandoff: true,
                desktopTelemetryControlFd: 5,
              }),
              receiverLayer,
            ),
          ),
        );

        let fullSessionActive = true;
        const fullCaller: DesktopHandoffService.DesktopHandoffCallerSession = {
          sessionId: "paired-full",
          scopes: AuthStandardClientScopes,
          verifyActive: () =>
            Effect.sync(() => (fullSessionActive ? AuthStandardClientScopes : null)),
        };
        const restrictedCaller: DesktopHandoffService.DesktopHandoffCallerSession = {
          sessionId: "paired-restricted",
          scopes: [AuthEnvironmentMaintainScope],
          verifyActive: () => Effect.succeed([AuthEnvironmentMaintainScope]),
        };

        // 1. Restricted phone cannot approve on phone (no approvalId issued).
        const restrictedChallenge = yield* service.prepareApproval(
          {
            kind: "mod_apply",
            appId: "excalidraw",
            modId: "excalidraw:" + "a".repeat(64),
            baseVersion: "1.0.0",
          },
          restrictedCaller,
        );
        assert.isFalse(restrictedChallenge.canApproveOnPhone);
        assert.isUndefined(restrictedChallenge.approvalId);

        // 2. Permission-widening mod still requires Mac dialog even on full-access phone.
        const wideningChallenge = yield* service.prepareApproval(
          {
            kind: "mod_apply",
            appId: "excalidraw",
            modId: "excalidraw:" + "b".repeat(64),
            baseVersion: "1.0.0",
          },
          fullCaller,
        );
        assert.isFalse(wideningChallenge.canApproveOnPhone);
        assert.isUndefined(wideningChallenge.approvalId);

        // 3. Full-access phone prepares approval, executes once with phoneApproved, and replay writes nothing.
        const challenge = yield* service.prepareApproval(
          {
            kind: "mod_apply",
            appId: "excalidraw",
            modId: "excalidraw:" + "a".repeat(64),
            baseVersion: "1.0.0",
          },
          fullCaller,
        );
        assert.isTrue(challenge.canApproveOnPhone);
        assert.isDefined(challenge.approvalId);

        // Changed target fails closed and writes nothing.
        const mismatchExit = yield* Effect.exit(
          service.request(
            {
              targetKind: "reviewed_mod",
              targetId: "excalidraw:" + "a".repeat(64),
              action: "install",
              appId: "excalidraw",
              modVersion: "a".repeat(64),
              baseVersion: "2.0.0",
              approvalId: challenge.approvalId!,
            },
            fullCaller,
          ),
        );
        assert.isTrue(Exit.isFailure(mismatchExit));
        assert.equal(forwardedRequests.length, 0);

        // Matching target consumes a fresh approval and forwards phoneApproved.
        const freshChallenge = yield* service.prepareApproval(
          {
            kind: "mod_apply",
            appId: "excalidraw",
            modId: "excalidraw:" + "a".repeat(64),
            baseVersion: "1.0.0",
          },
          fullCaller,
        );
        const approvedReq = yield* service.request(
          {
            targetKind: "reviewed_mod",
            targetId: "excalidraw:" + "a".repeat(64),
            action: "install",
            appId: "excalidraw",
            modVersion: "a".repeat(64),
            baseVersion: "1.0.0",
            approvalId: freshChallenge.approvalId!,
          },
          fullCaller,
        );
        assert.equal(approvedReq.stage, "running");
        assert.equal(forwardedRequests.length, 1);
        assert.equal(forwardedRequests[0]?.phoneApproved?.modId, "excalidraw:" + "a".repeat(64));

        // Replay of single-use approval fails closed and writes nothing.
        const replayExit = yield* Effect.exit(
          service.request(
            {
              targetKind: "reviewed_mod",
              targetId: "excalidraw:" + "a".repeat(64),
              action: "install",
              appId: "excalidraw",
              modVersion: "a".repeat(64),
              baseVersion: "1.0.0",
              approvalId: freshChallenge.approvalId!,
            },
            fullCaller,
          ),
        );
        assert.isTrue(Exit.isFailure(replayExit));
        assert.equal(forwardedRequests.length, 1);

        // 4. Expired approval fails closed and writes nothing.
        const expiringChallenge = yield* service.prepareApproval(
          {
            kind: "mod_apply",
            appId: "excalidraw",
            modId: "excalidraw:" + "a".repeat(64),
            baseVersion: "1.0.0",
          },
          fullCaller,
        );
        yield* TestClock.adjust("6 minutes");
        const expiredExit = yield* Effect.exit(
          service.request(
            {
              targetKind: "reviewed_mod",
              targetId: "excalidraw:" + "a".repeat(64),
              action: "install",
              appId: "excalidraw",
              modVersion: "a".repeat(64),
              baseVersion: "1.0.0",
              approvalId: expiringChallenge.approvalId!,
            },
            fullCaller,
          ),
        );
        assert.isTrue(Exit.isFailure(expiredExit));
        assert.equal(forwardedRequests.length, 1);

        // 5. Revoked session fails closed and writes nothing.
        const revocableChallenge = yield* service.prepareApproval(
          {
            kind: "mod_apply",
            appId: "excalidraw",
            modId: "excalidraw:" + "a".repeat(64),
            baseVersion: "1.0.0",
          },
          fullCaller,
        );
        fullSessionActive = false;
        const revokedExit = yield* Effect.exit(
          service.request(
            {
              targetKind: "reviewed_mod",
              targetId: "excalidraw:" + "a".repeat(64),
              action: "install",
              appId: "excalidraw",
              modVersion: "a".repeat(64),
              baseVersion: "1.0.0",
              approvalId: revocableChallenge.approvalId!,
            },
            fullCaller,
          ),
        );
        assert.isTrue(Exit.isFailure(revokedExit));
        assert.equal(forwardedRequests.length, 1);
        fullSessionActive = true;

        // 6. Setup plan approval binds to editApp: older phones without supportsSetupPlan receive a legacy error.
        const legacySetupExit = yield* Effect.exit(
          service.editApp(
            { id: "excalidraw", version: "1.0.0", prompt: "Make toolbar darker" },
            fullCaller,
          ),
        );
        assert.isTrue(Exit.isFailure(legacySetupExit));

        const restrictedSetup = yield* service.editApp(
          {
            id: "excalidraw",
            version: "1.0.0",
            prompt: "Make toolbar darker",
            supportsSetupPlan: true,
          },
          restrictedCaller,
        );
        assert.isTrue(restrictedSetup.setupPlan?.requiresMacApproval);
        assert.isUndefined(restrictedSetup.setupPlan?.approvalId);

        const fullSetup = yield* service.editApp(
          {
            id: "excalidraw",
            version: "1.0.0",
            prompt: "Make toolbar darker",
            requestId: "req-setup-1",
            supportsSetupPlan: true,
          },
          fullCaller,
        );
        assert.isFalse(fullSetup.setupPlan?.requiresMacApproval);
        assert.isDefined(fullSetup.setupPlan?.approvalId);

        // Setup approval bound to req-setup-1 cannot be redeemed for a different requestId.
        const wrongRequestExit = yield* Effect.exit(
          service.editApp(
            {
              id: "excalidraw",
              version: "1.0.0",
              prompt: "Different edit",
              requestId: "req-setup-2",
              supportsSetupPlan: true,
              approvalId: fullSetup.setupPlan!.approvalId!,
            },
            fullCaller,
          ),
        );
        assert.isTrue(Exit.isFailure(wrongRequestExit));

        const fullSetup2 = yield* service.editApp(
          {
            id: "excalidraw",
            version: "1.0.0",
            prompt: "Make toolbar darker",
            requestId: "req-setup-3",
            supportsSetupPlan: true,
          },
          fullCaller,
        );
        const approvedEdit = yield* service.editApp(
          {
            id: "excalidraw",
            version: "1.0.0",
            prompt: "Make toolbar darker",
            requestId: "req-setup-3",
            supportsSetupPlan: true,
            approvalId: fullSetup2.setupPlan!.approvalId!,
          },
          fullCaller,
        );
        assert.equal(approvedEdit.threadId, "setup-approved-chat");
        assert.equal(forwardedEdits.at(-1)?.approvedSetup?.planDigest, "c".repeat(64));
        assert.equal(forwardedEdits.at(-1)?.approvedSetup?.sessionId, "paired-full");
        assert.equal(forwardedEdits.at(-1)?.approvedSetup?.requestId, "req-setup-3");

        // 7. Blank-description mod cannot be prepared for confirmation.
        const blankDescExit = yield* Effect.exit(
          service.prepareApproval(
            {
              kind: "mod_apply",
              appId: "excalidraw",
              modId: "excalidraw:" + "e".repeat(64),
              baseVersion: "1.0.0",
            },
            fullCaller,
          ),
        );
        assert.isTrue(Exit.isFailure(blankDescExit));

        // 8. Limited-access phone can open Mac setup dialog without phoneApproved.
        const setupReq = yield* service.request(
          {
            targetKind: "editor_source",
            targetId: "excalidraw",
            action: "setup",
          },
          restrictedCaller,
        );
        assert.equal(setupReq.action, "setup");
        assert.isUndefined(forwardedRequests.at(-1)?.phoneApproved);

        // 9. Explicit session revocation purges pending approvals and notifies desktop.
        const pendingBeforeRevoke = yield* service.prepareApproval(
          {
            kind: "mod_apply",
            appId: "excalidraw",
            modId: "excalidraw:" + "a".repeat(64),
            baseVersion: "1.0.0",
          },
          fullCaller,
        );
        yield* service.revokeSession("paired-full");
        assert.isTrue(
          forwardedCancellations.some((entry) => entry.revokeSessionId === "paired-full"),
        );
        const afterRevokeExit = yield* Effect.exit(
          service.request(
            {
              targetKind: "reviewed_mod",
              targetId: "excalidraw:" + "a".repeat(64),
              action: "install",
              appId: "excalidraw",
              modVersion: "a".repeat(64),
              baseVersion: "1.0.0",
              approvalId: pendingBeforeRevoke.approvalId!,
            },
            fullCaller,
          ),
        );
        assert.isTrue(Exit.isFailure(afterRevokeExit));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
