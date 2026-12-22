import { assert, describe, it } from "@effect/vitest";
import type {
  DesktopHandoffReviewReport,
  DesktopHandoffStatusReport,
  DesktopTelemetryCancelHandoff,
  DesktopTelemetryQueryHandoffReview,
  DesktopTelemetryQueryHandoffStatus,
  DesktopTelemetryRequestHandoff,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import type { DesktopLauncherHandoffRuntime } from "../ipc/methods/launcherPackages.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";
import * as DesktopRemoteHandoff from "./DesktopRemoteHandoff.ts";

function makeHarness(options: {
  readonly dialogResponse: number | (() => Effect.Effect<number>);
  readonly runtime: DesktopLauncherHandoffRuntime;
  readonly platform?: NodeJS.Platform;
}) {
  return Effect.gen(function* () {
    const statusQueries = yield* Queue.unbounded<DesktopTelemetryQueryHandoffStatus>();
    const reviewQueries = yield* Queue.unbounded<DesktopTelemetryQueryHandoffReview>();
    const requests = yield* Queue.unbounded<DesktopTelemetryRequestHandoff>();
    const cancellations = yield* Queue.unbounded<DesktopTelemetryCancelHandoff>();
    const publishedStatuses = yield* Queue.unbounded<DesktopHandoffStatusReport>();
    const publishedReviews = yield* Queue.unbounded<DesktopHandoffReviewReport>();
    const shownDialogs: Electron.MessageBoxOptions[] = [];

    const publisher = DesktopTelemetryPublisher.DesktopTelemetryPublisher.of({
      latest: Effect.succeedNone,
      changes: Stream.empty,
      encoded: Stream.empty,
      handleControlForSource: () => Effect.void,
      removeControlSource: () => Effect.void,
      publishUpdateReport: () => Effect.void,
      updateRequests: Stream.empty,
      updateCommits: Stream.empty,
      updateCancellations: Stream.empty,
      publishHandoffStatus: (report) => Queue.offer(publishedStatuses, report).pipe(Effect.asVoid),
      publishHandoffReview: (report) => Queue.offer(publishedReviews, report).pipe(Effect.asVoid),
      handoffStatusQueries: Stream.fromQueue(statusQueries),
      handoffReviewQueries: Stream.fromQueue(reviewQueries),
      handoffRequests: Stream.fromQueue(requests),
      handoffCancellations: Stream.fromQueue(cancellations),
    });

    const dialog = ElectronDialog.ElectronDialog.of({
      pickFolder: () => Effect.succeedNone,
      pickFiles: () => Effect.succeed([]),
      showMessageBox: (opts) =>
        Effect.gen(function* () {
          shownDialogs.push(opts);
          const response =
            typeof options.dialogResponse === "function"
              ? yield* options.dialogResponse()
              : options.dialogResponse;
          return { response, checkboxChecked: false };
        }),
      showSaveDialog: () => Effect.succeedNone,
      showMessageBoxSync: () => Effect.succeed(0),
      showErrorBox: () => Effect.void,
    });

    yield* DesktopRemoteHandoff.listen(options.runtime, {
      hostName: "Studio Mac",
      platform: options.platform ?? "darwin",
    }).pipe(
      Effect.provideService(DesktopTelemetryPublisher.DesktopTelemetryPublisher, publisher),
      Effect.provideService(ElectronDialog.ElectronDialog, dialog),
    );

    return {
      statusQueries,
      reviewQueries,
      requests,
      cancellations,
      publishedStatuses,
      publishedReviews,
      shownDialogs,
    };
  });
}

describe("DesktopRemoteHandoff", () => {
  it("summarizes unified diffs with bounded excerpts and stable reviewDigest", () => {
    const patch = [
      "diff --git a/apps/web/src/a.ts b/apps/web/src/a.ts",
      "--- a/apps/web/src/a.ts",
      "+++ b/apps/web/src/a.ts",
      "@@ -1,2 +1,3 @@",
      " keep",
      "-old",
      "+new1",
      "+new2",
    ].join("\n");
    const summary = DesktopRemoteHandoff.summarizeUnifiedDiff({
      targetKind: "t3_mod",
      targetId: "a".repeat(64),
      targetName: "Simple Sidebar",
      patch,
    });
    assert.deepEqual(summary.files, ["apps/web/src/a.ts"]);
    assert.equal(summary.additions, 2);
    assert.equal(summary.deletions, 1);
    assert.isFalse(summary.truncated);
    assert.equal(summary.reviewDigest, DesktopRemoteHandoff.patchDigest(patch));
  });

  it.effect("fails closed on non-darwin hosts for status, review, and requests", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let ensureCalled = false;
        const runtime: DesktopLauncherHandoffRuntime = {
          t3Supported: false,
          packages: {
            ensure: async () => {
              ensureCalled = true;
              return { url: "", version: "0.20.0", checkedAt: 1 };
            },
            status: async () => ({ canRollback: false }),
            rollback: async () => ({ url: "", version: "0.19.0", checkedAt: 1 }),
          },
        };

        const harness = yield* makeHarness({
          dialogResponse: 0,
          runtime,
          platform: "linux",
        });

        yield* Queue.offer(harness.statusQueries, {
          version: 1,
          type: "queryDesktopHandoffStatus",
          queryId: "q-linux",
        });
        const status = yield* Queue.take(harness.publishedStatuses);
        assert.isFalse(status.snapshot.available);

        yield* Queue.offer(harness.reviewQueries, {
          version: 1,
          type: "queryDesktopHandoffReview",
          queryId: "r-linux",
          targetKind: "editor_source",
          targetId: "figcraft",
        });
        const review = yield* Queue.take(harness.publishedReviews);
        assert.equal(review.errorReason, "unsupported");
        assert.isUndefined(review.review);

        yield* Queue.offer(harness.requests, {
          version: 1,
          type: "requestDesktopHandoff",
          requestId: "req-linux",
          targetKind: "app",
          targetId: "figcraft",
          action: "install",
        });
        const failed = yield* Queue.take(harness.publishedStatuses);
        assert.equal(failed.snapshot.lastRequest?.stage, "failed");
        assert.isFalse(ensureCalled);
        assert.equal(harness.shownDialogs.length, 0);
      }),
    ),
  );

  it.effect("requires explicit Mac consent and never installs when declined", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let ensureCalled = false;
        const runtime: DesktopLauncherHandoffRuntime = {
          t3Supported: false,
          packages: {
            ensure: async () => {
              ensureCalled = true;
              return {
                url: "t3code://figcraft.artcraft.invalid/",
                version: "0.20.0",
                checkedAt: 1,
              };
            },
            status: async () => ({ canRollback: false }),
            rollback: async () => ({
              url: "t3code://figcraft.artcraft.invalid/",
              version: "0.19.0",
              checkedAt: 1,
            }),
          },
        };

        const harness = yield* makeHarness({ dialogResponse: 1, runtime });
        yield* Queue.offer(harness.requests, {
          version: 1,
          type: "requestDesktopHandoff",
          requestId: "req-decline",
          targetKind: "app",
          targetId: "figcraft",
          action: "install",
        });

        const awaiting = yield* Queue.take(harness.publishedStatuses);
        assert.equal(awaiting.snapshot.activeRequest?.stage, "awaiting_approval");

        const declined = yield* Queue.take(harness.publishedStatuses);
        assert.isUndefined(declined.snapshot.activeRequest);
        assert.equal(declined.snapshot.lastRequest?.stage, "declined");
        assert.isFalse(ensureCalled);
        assert.equal(harness.shownDialogs.length, 1);
        assert.include(harness.shownDialogs[0]!.message, "FigCraft");
        assert.equal(harness.shownDialogs[0]!.defaultId, 1);
      }),
    ),
  );

  it.effect("installs and rolls back a catalog app after explicit Mac approval", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let version: string | undefined;
        let previousVersion: string | undefined;
        const runtime: DesktopLauncherHandoffRuntime = {
          t3Supported: false,
          packages: {
            ensure: async () => {
              previousVersion = "0.19.0";
              version = "0.20.0";
              return {
                url: "t3code://figcraft.artcraft.invalid/",
                version: "0.20.0",
                checkedAt: 10,
              };
            },
            status: async (id) =>
              id === "figcraft" && version
                ? {
                    version,
                    ...(previousVersion ? { previousVersion } : {}),
                    canRollback: Boolean(previousVersion),
                  }
                : { canRollback: false },
            rollback: async (id, expectedVersion) => {
              assert.equal(id, "figcraft");
              assert.equal(expectedVersion, "0.19.0");
              version = previousVersion;
              previousVersion = undefined;
              return {
                url: "t3code://figcraft.artcraft.invalid/",
                version: "0.19.0",
                checkedAt: 20,
              };
            },
          },
        };

        const harness = yield* makeHarness({ dialogResponse: 0, runtime });

        yield* Queue.offer(harness.requests, {
          version: 1,
          type: "requestDesktopHandoff",
          requestId: "req-install",
          targetKind: "app",
          targetId: "figcraft",
          action: "install",
        });
        assert.equal(
          (yield* Queue.take(harness.publishedStatuses)).snapshot.activeRequest?.stage,
          "awaiting_approval",
        );
        assert.equal(
          (yield* Queue.take(harness.publishedStatuses)).snapshot.activeRequest?.stage,
          "running",
        );
        const done = yield* Queue.take(harness.publishedStatuses);
        assert.equal(done.snapshot.lastRequest?.stage, "completed");
        assert.equal(
          done.snapshot.packages.find((p) => p.id === "figcraft")?.installedVersion,
          "0.20.0",
        );

        yield* Queue.offer(harness.requests, {
          version: 1,
          type: "requestDesktopHandoff",
          requestId: "req-rollback",
          targetKind: "app",
          targetId: "figcraft",
          action: "rollback",
        });
        assert.equal(
          (yield* Queue.take(harness.publishedStatuses)).snapshot.activeRequest?.stage,
          "awaiting_approval",
        );
        assert.equal(
          (yield* Queue.take(harness.publishedStatuses)).snapshot.activeRequest?.stage,
          "running",
        );
        const rolled = yield* Queue.take(harness.publishedStatuses);
        assert.equal(rolled.snapshot.lastRequest?.stage, "completed");
        assert.equal(
          rolled.snapshot.packages.find((p) => p.id === "figcraft")?.installedVersion,
          "0.19.0",
        );
      }),
    ),
  );

  it.effect("rejects unknown catalog ids without prompting or executing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const runtime: DesktopLauncherHandoffRuntime = {
          t3Supported: false,
          packages: {
            ensure: async () => {
              throw new Error("should not execute");
            },
            status: async () => ({ canRollback: false }),
            rollback: async () => {
              throw new Error("should not execute");
            },
          },
        };

        const harness = yield* makeHarness({ dialogResponse: 0, runtime });
        yield* Queue.offer(harness.requests, {
          version: 1,
          type: "requestDesktopHandoff",
          requestId: "req-unknown",
          targetKind: "app",
          targetId: "unknown-app",
          action: "install",
        });

        const failed = yield* Queue.take(harness.publishedStatuses);
        assert.equal(failed.snapshot.lastRequest?.stage, "failed");
        assert.equal(harness.shownDialogs.length, 0);
      }),
    ),
  );

  it.effect(
    "fails closed on missing or mismatched review digest and succeeds with matching digest",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let previewing = true;
          let saved = false;
          let canRollback = false;
          let livePatch =
            "diff --git a/apps/figcraft-web/src/ui.rs b/apps/figcraft-web/src/ui.rs\n--- a/apps/figcraft-web/src/ui.rs\n+++ b/apps/figcraft-web/src/ui.rs\n@@ -1 +1 @@\n-old\n+new\n";
          let saveCount = 0;

          const runtime: DesktopLauncherHandoffRuntime = {
            t3Supported: false,
            packages: {
              ensure: async () => ({ url: "", version: "0.20.0", checkedAt: 1 }),
              status: async () => ({ canRollback: false }),
              rollback: async () => ({ url: "", version: "0.19.0", checkedAt: 1 }),
            },
            source: {
              handle: async (req) => {
                if (req.action === "editorStatus") {
                  return {
                    prepared: true,
                    saved,
                    previewing,
                    canRollback,
                    version: "0.20.0",
                  };
                }
                if (req.action === "editorReview") {
                  return { patch: livePatch };
                }
                if (req.action === "editorSave") {
                  saveCount += 1;
                  previewing = false;
                  saved = true;
                  canRollback = true;
                  return {};
                }
                if (req.action === "editorRollback") {
                  saved = false;
                  canRollback = false;
                  return {};
                }
                return {};
              },
            },
          };

          const harness = yield* makeHarness({ dialogResponse: 0, runtime });

          // Keep without review digest fails closed before prompting.
          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-no-digest",
            targetKind: "editor_source",
            targetId: "figcraft",
            action: "keep",
          });
          const noDigest = yield* Queue.take(harness.publishedStatuses);
          assert.equal(noDigest.snapshot.lastRequest?.stage, "failed");
          assert.equal(saveCount, 0);
          assert.equal(harness.shownDialogs.length, 0);

          // Fetch real review digest.
          yield* Queue.offer(harness.reviewQueries, {
            version: 1,
            type: "queryDesktopHandoffReview",
            queryId: "rev-1",
            targetKind: "editor_source",
            targetId: "figcraft",
          });
          const reviewReport = yield* Queue.take(harness.publishedReviews);
          assert.deepEqual(reviewReport.review?.files, ["apps/figcraft-web/src/ui.rs"]);
          const digest = reviewReport.review!.reviewDigest;

          // Keep with mismatched digest fails closed.
          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-wrong-digest",
            targetKind: "editor_source",
            targetId: "figcraft",
            action: "keep",
            expectedReviewDigest: "0".repeat(64),
          });
          const wrongDigest = yield* Queue.take(harness.publishedStatuses);
          assert.equal(wrongDigest.snapshot.lastRequest?.stage, "failed");
          assert.equal(saveCount, 0);
          assert.equal(harness.shownDialogs.length, 0);

          // Keep with matching digest succeeds after Mac consent, then Rollback works.
          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-keep",
            targetKind: "editor_source",
            targetId: "figcraft",
            action: "keep",
            expectedReviewDigest: digest,
          });
          assert.equal(
            (yield* Queue.take(harness.publishedStatuses)).snapshot.activeRequest?.stage,
            "awaiting_approval",
          );
          assert.equal(
            (yield* Queue.take(harness.publishedStatuses)).snapshot.activeRequest?.stage,
            "running",
          );
          const kept = yield* Queue.take(harness.publishedStatuses);
          assert.equal(kept.snapshot.lastRequest?.stage, "completed");
          assert.equal(saveCount, 1);
          assert.isTrue(kept.snapshot.editors.find((e) => e.id === "figcraft")?.canRollback);

          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-rb",
            targetKind: "editor_source",
            targetId: "figcraft",
            action: "rollback",
          });
          assert.equal(
            (yield* Queue.take(harness.publishedStatuses)).snapshot.activeRequest?.stage,
            "awaiting_approval",
          );
          assert.equal(
            (yield* Queue.take(harness.publishedStatuses)).snapshot.activeRequest?.stage,
            "running",
          );
          const rolled = yield* Queue.take(harness.publishedStatuses);
          assert.equal(rolled.snapshot.lastRequest?.stage, "completed");
          assert.isFalse(rolled.snapshot.editors.find((e) => e.id === "figcraft")?.saved);
          void livePatch;
        }),
      ),
  );

  it.effect("fails closed if live patch drifts while waiting for Mac approval", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let livePatch =
          "diff --git a/apps/figcraft-web/src/ui.rs b/apps/figcraft-web/src/ui.rs\n--- a/apps/figcraft-web/src/ui.rs\n+++ b/apps/figcraft-web/src/ui.rs\n@@ -1 +1 @@\n-old\n+new\n";
        const initialDigest = DesktopRemoteHandoff.patchDigest(livePatch);
        let saveCalled = false;
        const gate = yield* Deferred.make<number>();

        const runtime: DesktopLauncherHandoffRuntime = {
          t3Supported: false,
          packages: {
            ensure: async () => ({ url: "", version: "0.20.0", checkedAt: 1 }),
            status: async () => ({ canRollback: false }),
            rollback: async () => ({ url: "", version: "0.19.0", checkedAt: 1 }),
          },
          source: {
            handle: async (req) => {
              if (req.action === "editorStatus") {
                return {
                  prepared: true,
                  saved: false,
                  previewing: true,
                  canRollback: false,
                  version: "0.20.0",
                };
              }
              if (req.action === "editorReview") {
                return { patch: livePatch };
              }
              if (req.action === "editorSave") {
                saveCalled = true;
                return {};
              }
              return {};
            },
          },
        };

        const harness = yield* makeHarness({
          dialogResponse: () => Deferred.await(gate),
          runtime,
        });

        yield* Queue.offer(harness.requests, {
          version: 1,
          type: "requestDesktopHandoff",
          requestId: "req-drift",
          targetKind: "editor_source",
          targetId: "figcraft",
          action: "keep",
          expectedReviewDigest: initialDigest,
        });
        assert.equal(
          (yield* Queue.take(harness.publishedStatuses)).snapshot.activeRequest?.stage,
          "awaiting_approval",
        );

        // Mutate the underlying diff before user clicks Approve on Mac.
        livePatch = livePatch + "+drifted\n";
        yield* Deferred.succeed(gate, 0);

        assert.equal(
          (yield* Queue.take(harness.publishedStatuses)).snapshot.activeRequest?.stage,
          "running",
        );
        const failed = yield* Queue.take(harness.publishedStatuses);
        assert.equal(failed.snapshot.lastRequest?.stage, "failed");
        assert.include(failed.snapshot.lastRequest?.message ?? "", "changed since your review");
        assert.isFalse(saveCalled);
      }),
    ),
  );

  it.effect("cancels a pending request before approval without executing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        let ensureCalled = false;
        const gate = yield* Deferred.make<number>();
        const runtime: DesktopLauncherHandoffRuntime = {
          t3Supported: false,
          packages: {
            ensure: async () => {
              ensureCalled = true;
              return { url: "", version: "0.20.0", checkedAt: 1 };
            },
            status: async () => ({ canRollback: false }),
            rollback: async () => ({ url: "", version: "0.19.0", checkedAt: 1 }),
          },
        };

        const harness = yield* makeHarness({
          dialogResponse: () => Deferred.await(gate),
          runtime,
        });

        yield* Queue.offer(harness.requests, {
          version: 1,
          type: "requestDesktopHandoff",
          requestId: "req-cancel",
          targetKind: "app",
          targetId: "figcraft",
          action: "install",
        });
        const awaiting = yield* Queue.take(harness.publishedStatuses);
        assert.equal(awaiting.snapshot.activeRequest?.stage, "awaiting_approval");

        yield* Queue.offer(harness.cancellations, {
          version: 1,
          type: "cancelDesktopHandoff",
          requestId: "req-cancel",
        });
        const cancelled = yield* Queue.take(harness.publishedStatuses);
        assert.equal(cancelled.snapshot.lastRequest?.stage, "cancelled");

        yield* Deferred.succeed(gate, 0);
        const finalStatus = yield* Queue.take(harness.publishedStatuses);
        assert.equal(finalStatus.snapshot.lastRequest?.stage, "cancelled");
        assert.isFalse(ensureCalled);
      }),
    ),
  );

  it.effect("previews a verified T3 catalog mod into ready_for_review with reviewDigest only", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const mod = {
          version: 1 as const,
          app: "t3" as const,
          base: "1".repeat(40),
          name: "Simple Sidebar",
          instructions: "Simplify sidebar density.",
          patch:
            "diff --git a/apps/web/src/sidebar.tsx b/apps/web/src/sidebar.tsx\n--- a/apps/web/src/sidebar.tsx\n+++ b/apps/web/src/sidebar.tsx\n@@ -1 +1 @@\n-dense\n+simple\n",
        };
        const modId = DesktopRemoteHandoff.t3ModDigest(mod);
        let previewing = false;
        const runtime: DesktopLauncherHandoffRuntime = {
          t3Supported: true,
          packages: {
            ensure: async () => ({ url: "", version: "0.20.0", checkedAt: 1 }),
            status: async () => ({ canRollback: false }),
            rollback: async () => ({ url: "", version: "0.19.0", checkedAt: 1 }),
          },
          source: {
            handle: async (req) => {
              if (req.action === "catalog") {
                return { mods: [mod], installedPatches: [] };
              }
              if (req.action === "status") {
                return {
                  prepared: true,
                  saved: false,
                  previewing,
                  updating: false,
                  canRollback: false,
                };
              }
              if (req.action === "apply") {
                return { patch: mod.patch, matchesMod: true };
              }
              if (req.action === "preview") {
                previewing = true;
                return {};
              }
              return {};
            },
          },
        };

        const harness = yield* makeHarness({ dialogResponse: 0, runtime });
        yield* Queue.offer(harness.requests, {
          version: 1,
          type: "requestDesktopHandoff",
          requestId: "req-t3-mod",
          targetKind: "t3_mod",
          targetId: modId,
          action: "install",
        });

        assert.equal(
          (yield* Queue.take(harness.publishedStatuses)).snapshot.activeRequest?.stage,
          "awaiting_approval",
        );
        assert.equal(
          (yield* Queue.take(harness.publishedStatuses)).snapshot.activeRequest?.stage,
          "running",
        );
        const ready = yield* Queue.take(harness.publishedStatuses);
        assert.equal(ready.snapshot.lastRequest?.stage, "ready_for_review");
        assert.equal(
          ready.snapshot.lastRequest?.reviewDigest,
          DesktopRemoteHandoff.patchDigest(mod.patch),
        );
        assert.isTrue(ready.snapshot.t3.previewing);
      }),
    ),
  );

  it.effect(
    "exposes data-driven canEdit, pushes on edition changes, and reports structured edit errors",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let version = "v1";
          let notifyEdition: (() => void) | undefined;
          let receivedPrompt: string | undefined;
          const runtime: DesktopLauncherHandoffRuntime = {
            t3Supported: true,
            packages: {
              ensure: async () => ({ url: "", version: "", checkedAt: 0 }),
              status: async () => ({ canRollback: false }),
              rollback: async () => ({ url: "", version: "", checkedAt: 0 }),
            },
            source: {
              handle: async () => ({}),
              onEditionChange: (listener) => {
                notifyEdition = listener;
                return () => {
                  notifyEdition = undefined;
                };
              },
              phoneApps: {
                list: async () => [
                  { id: "excalidraw", name: "Excalidraw", version, canEdit: true, needsMac: false },
                  { id: "readonly-app", name: "Readonly", version: "r1", needsMac: false },
                ],
                open: async () => {},
                dispose: () => {},
              },
              editApp: async (input) => {
                receivedPrompt = input.prompt;
                return { threadId: "thread-excalidraw", messageId: "msg-1" };
              },
            },
          };

          const harness = yield* makeHarness({ dialogResponse: 0, runtime });

          yield* Queue.offer(harness.statusQueries, {
            version: 1,
            type: "queryDesktopHandoffStatus",
            queryId: "q-list",
          });
          const listed = yield* Queue.take(harness.publishedStatuses);
          assert.isTrue(listed.snapshot.pushesUpdates);
          assert.isTrue(listed.snapshot.phoneApps?.find((app) => app.id === "excalidraw")?.canEdit);
          assert.isUndefined(
            listed.snapshot.phoneApps?.find((app) => app.id === "readonly-app")?.canEdit,
          );

          // Editing with a stale version returns structured version_changed error.
          yield* Queue.offer(harness.statusQueries, {
            version: 1,
            type: "queryDesktopHandoffStatus",
            queryId: "q-stale",
            edit: { id: "excalidraw", version: "v0", prompt: "make canvas warmer" },
          });
          const stale = yield* Queue.take(harness.publishedStatuses);
          assert.equal(stale.editError?.reason, "version_changed");
          assert.isUndefined(receivedPrompt);

          // Editing Excalidraw with matching version succeeds cleanly.
          yield* Queue.offer(harness.statusQueries, {
            version: 1,
            type: "queryDesktopHandoffStatus",
            queryId: "q-edit",
            edit: {
              id: "excalidraw",
              version: "v1",
              prompt: "make canvas warmer",
              requestId: "req-1",
              viewport: { theme: "dark", width: 390, height: 844 },
            },
          });
          const edited = yield* Queue.take(harness.publishedStatuses);
          assert.equal(edited.chat?.threadId, "thread-excalidraw");
          assert.equal(edited.chat?.messageId, "msg-1");
          assert.equal(receivedPrompt, "make canvas warmer");

          // Saving a new edition pushes an updated snapshot without polling.
          version = "v2";
          notifyEdition?.();
          const pushed = yield* Queue.take(harness.publishedStatuses);
          assert.equal(
            pushed.snapshot.phoneApps?.find((app) => app.id === "excalidraw")?.version,
            "v2",
          );
        }),
      ),
  );
});
