import { phoneChannel } from "./phoneChannel.ts";
import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  AuthEnvironmentMaintainScope,
  WS_METHODS,
  type DesktopHandoffReviewReport,
  type DesktopHandoffSnapshot,
  type DesktopHandoffStatusReport,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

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

const requests = ["paired", "other"].map((id) => ({
  session: phoneChannel(id, "requests"),
  request: {
    requestId: id,
    id: "t3",
    version: "base",
    messageId: id,
    state: "working" as const,
  },
}));

const makeEnabledService = (receiverLayer: ReturnType<typeof DesktopTelemetryReceiver.layerTest>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-handoff-on-" });
    const baseConfig = yield* ServerConfig.ServerConfig.pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
    );
    const configLayer = Layer.succeed(ServerConfig.ServerConfig, {
      ...baseConfig,
      mode: "desktop",
      desktopHandoff: true,
      desktopTelemetryControlFd: 5,
    });

    return yield* DesktopHandoffService.make().pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeCrypto.layer,
          Layer.succeed(HostProcess.Platform, "darwin"),
          configLayer,
          receiverLayer,
        ),
      ),
    );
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

  it.effect("filters the cached first snapshot to the subscribing phone", () =>
    Effect.gen(function* () {
      const service = yield* makeEnabledService(
        DesktopTelemetryReceiver.layerTest({
          desktopHandoffStatus: Effect.succeed({
            latest: Option.some<DesktopHandoffStatusReport>({
              version: 1,
              type: "desktopHandoffStatus",
              snapshot: sampleSnapshot(),
              requests,
            }),
            changes: Stream.empty,
          }),
        }),
      );
      for (const id of ["paired", "other"]) {
        const first = yield* Stream.runHead(service.subscribe(id));
        assert.deepStrictEqual(
          Option.getOrThrow(first).phoneRequests?.map((request) => request.requestId),
          [id],
        );
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "queries status, forwards expectedReviewDigest on requests, and fetches review summaries over the trusted desktop pipe",
    () =>
      Effect.gen(function* () {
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
              ...(edit?.input.action === "edit" &&
              edit.input.version === "kept" &&
              edit.input.prompt === "Change the sidebar"
                ? {
                    phoneResult: {
                      ...edit.input,
                      state: "working" as const,
                      messageId: "m",
                      threadId: "mac-chat",
                    },
                  }
                : {}),
              requests,
              opened: open?.version === "kept",
              version: 1,
              type: "desktopHandoffStatus",
              queryId,
              snapshot: sampleSnapshot(),
            }).pipe(Effect.asVoid);
          },
          requestDesktopHandoff: (input) => {
            forwardedDigests.push(input.expectedReviewDigest);
            return PubSub.publish(statusBus, {
              version: 1,
              type: "desktopHandoffStatus",
              snapshot: sampleSnapshot({
                activeRequest: {
                  requestId: input.requestId,
                  targetKind: input.targetKind,
                  targetId: input.targetId,
                  targetName: "FigCraft",
                  action: input.action,
                  stage: "awaiting_approval",
                  message: "Approve on Steve's MacBook Pro",
                  updatedAt: 1_700_000_000_100,
                },
              }),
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

        const service = yield* makeEnabledService(receiverLayer);

        assert.isTrue(service.available);
        const status = yield* service.getStatus;
        assert.equal(status.hostName, "Steve's MacBook Pro");
        assert.equal(status.packages[0]?.id, "figcraft");

        const pushed = yield* Stream.runHead(service.subscribe("paired"));
        assert.deepEqual(
          Option.getOrThrow(pushed).phoneRequests?.map((r) => r.requestId),
          ["paired"],
        );
        assert.isUndefined(status.phoneRequests);
        const edit = { id: "t3", version: "kept", prompt: "Change the sidebar" } as const;
        assert.deepStrictEqual(yield* service.editApp(edit, "paired"), { threadId: "mac-chat" });
        const mobile = yield* service.phoneRequest(
          { ...edit, action: "edit", requestId: "p" },
          "paired",
        );
        assert.equal(mobile.messageId, "m");
        assert.equal(mobile.state, "working");
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(service.editApp({ ...edit, version: "stale" }, "paired")),
          ),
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
});
