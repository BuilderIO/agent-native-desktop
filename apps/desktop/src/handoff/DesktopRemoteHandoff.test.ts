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
    "applies and undoes a reviewed mod on phone approval with zero Mac dialogs, keeps Mac dialog when permissions widen, and fails on version drift",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let installed = false;
          let baseVersion = "1.0.0";
          const modVersion = "a".repeat(64);
          const wideningVersion = "b".repeat(64);
          const executed: Array<{ operation: string; modId: string }> = [];

          const runtime: DesktopLauncherHandoffRuntime = {
            t3Supported: true,
            packages: {
              ensure: async () => ({ url: "", version: "0.20.0", checkedAt: 1 }),
              status: async () => ({ canRollback: false }),
              rollback: async () => ({ url: "", version: "0.19.0", checkedAt: 1 }),
            },
            source: {
              reviewedMods: async () => [
                {
                  id: `excalidraw:${modVersion}`,
                  appId: "excalidraw",
                  appName: "Excalidraw",
                  modVersion,
                  baseVersion,
                  name: "Compact Toolbar",
                  description: "Tighter toolbar spacing.",
                  installed,
                  canUndo: installed,
                  widensPermissions: false,
                },
                {
                  id: `excalidraw:${wideningVersion}`,
                  appId: "excalidraw",
                  appName: "Excalidraw",
                  modVersion: wideningVersion,
                  baseVersion,
                  name: "Wide Mod",
                  description: "Needs extra host permission.",
                  installed: false,
                  canUndo: false,
                  widensPermissions: true,
                },
              ],
              runReviewedMod: async (input) => {
                executed.push({ operation: input.operation, modId: input.modId });
                installed = input.operation === "install";
              },
              handle: async () => ({}),
            },
          };

          const harness = yield* makeHarness({ dialogResponse: 1, runtime });

          const futureExpiry = 4_000_000_000_000;
          // 1. Apply reviewed mod with verified phone approval -> runs with zero Mac dialogs and
          // publishes into optional activeModRequest/lastModRequest without touching legacy fields.
          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-mod-apply",
            targetKind: "reviewed_mod",
            targetId: `excalidraw:${modVersion}`,
            action: "install",
            appId: "excalidraw",
            modVersion,
            baseVersion: "1.0.0",
            phoneApproved: {
              approvalId: "appr-1",
              sessionId: "sess-1",
              appId: "excalidraw",
              modId: `excalidraw:${modVersion}`,
              modVersion,
              baseVersion: "1.0.0",
              expiresAt: futureExpiry,
            },
          });
          const runningApply = yield* Queue.take(harness.publishedStatuses);
          assert.equal(runningApply.snapshot.activeModRequest?.stage, "running");
          assert.isUndefined(runningApply.snapshot.activeRequest);
          const applied = yield* Queue.take(harness.publishedStatuses);
          assert.equal(applied.snapshot.lastModRequest?.stage, "completed");
          assert.isUndefined(applied.snapshot.lastRequest);
          assert.equal(harness.shownDialogs.length, 0);
          assert.isTrue(installed);

          // 2. Undo reviewed mod with verified phone approval -> runs with zero Mac dialogs.
          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-mod-undo",
            targetKind: "reviewed_mod",
            targetId: `excalidraw:${modVersion}`,
            action: "rollback",
            appId: "excalidraw",
            modVersion,
            baseVersion: "1.0.0",
            phoneApproved: {
              approvalId: "appr-2",
              sessionId: "sess-1",
              appId: "excalidraw",
              modId: `excalidraw:${modVersion}`,
              modVersion,
              baseVersion: "1.0.0",
              expiresAt: futureExpiry,
            },
          });
          assert.equal(
            (yield* Queue.take(harness.publishedStatuses)).snapshot.activeModRequest?.stage,
            "running",
          );
          const undone = yield* Queue.take(harness.publishedStatuses);
          assert.equal(undone.snapshot.lastModRequest?.stage, "completed");
          assert.equal(harness.shownDialogs.length, 0);
          assert.isFalse(installed);

          // 3. Permission-widening mod fails closed if phoneApproved is set, and requires Mac dialog without it.
          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-mod-widening-phone",
            targetKind: "reviewed_mod",
            targetId: `excalidraw:${wideningVersion}`,
            action: "install",
            appId: "excalidraw",
            modVersion: wideningVersion,
            baseVersion: "1.0.0",
            phoneApproved: {
              approvalId: "appr-3",
              sessionId: "sess-1",
              appId: "excalidraw",
              modId: `excalidraw:${wideningVersion}`,
              modVersion: wideningVersion,
              baseVersion: "1.0.0",
              expiresAt: futureExpiry,
            },
          });
          const wideningBlocked = yield* Queue.take(harness.publishedStatuses);
          assert.equal(wideningBlocked.snapshot.lastModRequest?.stage, "failed");
          assert.equal(harness.shownDialogs.length, 0);

          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-mod-widening-mac",
            targetKind: "reviewed_mod",
            targetId: `excalidraw:${wideningVersion}`,
            action: "install",
            appId: "excalidraw",
            modVersion: wideningVersion,
            baseVersion: "1.0.0",
          });
          assert.equal(
            (yield* Queue.take(harness.publishedStatuses)).snapshot.activeModRequest?.stage,
            "awaiting_approval",
          );
          const declined = yield* Queue.take(harness.publishedStatuses);
          assert.equal(declined.snapshot.lastModRequest?.stage, "declined");
          assert.equal(harness.shownDialogs.length, 1);

          // 4. Base version drift fails closed without executing.
          baseVersion = "2.0.0";
          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-mod-drift",
            targetKind: "reviewed_mod",
            targetId: `excalidraw:${modVersion}`,
            action: "install",
            appId: "excalidraw",
            modVersion,
            baseVersion: "1.0.0",
            phoneApproved: {
              approvalId: "appr-4",
              sessionId: "sess-1",
              appId: "excalidraw",
              modId: `excalidraw:${modVersion}`,
              modVersion,
              baseVersion: "1.0.0",
              expiresAt: futureExpiry,
            },
          });
          const drifted = yield* Queue.take(harness.publishedStatuses);
          assert.equal(drifted.snapshot.lastModRequest?.stage, "failed");
          assert.equal(executed.length, 2);

          // 5. Revoked session fails closed before executing.
          baseVersion = "1.0.0";
          yield* Queue.offer(harness.cancellations, {
            version: 1,
            type: "cancelDesktopHandoff",
            requestId: "revoke:sess-revoked",
            revokeSessionId: "sess-revoked",
          });
          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-mod-revoked",
            targetKind: "reviewed_mod",
            targetId: `excalidraw:${modVersion}`,
            action: "install",
            appId: "excalidraw",
            modVersion,
            baseVersion: "1.0.0",
            phoneApproved: {
              approvalId: "appr-5",
              sessionId: "sess-revoked",
              appId: "excalidraw",
              modId: `excalidraw:${modVersion}`,
              modVersion,
              baseVersion: "1.0.0",
              expiresAt: futureExpiry,
            },
          });
          const revokedResult = yield* Queue.take(harness.publishedStatuses);
          assert.equal(revokedResult.snapshot.lastModRequest?.stage, "failed");
          assert.include(revokedResult.snapshot.lastModRequest?.message ?? "", "revoked");
          assert.equal(executed.length, 2);
        }),
      ),
  );

  it.effect(
    "serializes concurrent reviewed mod confirmations atomically and opens Mac dialog for limited-access setup",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const modA = "a".repeat(64);
          const modB = "b".repeat(64);
          let releaseLookup!: () => void;
          const gatePromise = new Promise<void>((resolve) => {
            releaseLookup = resolve;
          });
          let firstEntered!: () => void;
          const enteredPromise = new Promise<void>((resolve) => {
            firstEntered = resolve;
          });
          let lookups = 0;
          const executed: string[] = [];
          const preparedApps: string[] = [];

          const runtime: DesktopLauncherHandoffRuntime = {
            t3Supported: false,
            packages: {
              ensure: async () => ({ url: "", version: "0.20.0", checkedAt: 1 }),
              status: async () => ({ canRollback: false }),
              rollback: async () => ({ url: "", version: "0.19.0", checkedAt: 1 }),
            },
            source: {
              reviewedMods: async () => {
                lookups += 1;
                if (lookups === 1) {
                  firstEntered();
                  await gatePromise;
                }
                return [
                  {
                    id: `excalidraw:${modA}`,
                    appId: "excalidraw",
                    appName: "Excalidraw",
                    modVersion: modA,
                    baseVersion: "1.0.0",
                    name: "Mod A",
                    description: "First mod.",
                    installed: false,
                    canUndo: false,
                    widensPermissions: false,
                  },
                  {
                    id: `excalidraw:${modB}`,
                    appId: "excalidraw",
                    appName: "Excalidraw",
                    modVersion: modB,
                    baseVersion: "1.0.0",
                    name: "Mod B",
                    description: "Second mod.",
                    installed: false,
                    canUndo: false,
                    widensPermissions: false,
                  },
                ];
              },
              runReviewedMod: async (input) => {
                executed.push(input.modId);
              },
              handle: async (req) => {
                if (req.action === "editorStatus") {
                  return { prepared: false, saved: false, previewing: false, version: "1.0.0" };
                }
                if (req.action === "editorPrepare") {
                  preparedApps.push(String(req.id));
                  return { workspace: "/tmp/excalidraw" };
                }
                return {};
              },
            },
          };

          const harness = yield* makeHarness({ dialogResponse: 0, runtime });
          const futureExpiry = 4_000_000_000_000;

          // Offer first mod request, wait until it is blocked in async catalog lookup, then offer second.
          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-race-1",
            targetKind: "reviewed_mod",
            targetId: `excalidraw:${modA}`,
            action: "install",
            appId: "excalidraw",
            modVersion: modA,
            baseVersion: "1.0.0",
            phoneApproved: {
              approvalId: "appr-race-1",
              sessionId: "sess-a",
              appId: "excalidraw",
              modId: `excalidraw:${modA}`,
              modVersion: modA,
              baseVersion: "1.0.0",
              expiresAt: futureExpiry,
            },
          });
          yield* Effect.promise(() => enteredPromise);

          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-race-2",
            targetKind: "reviewed_mod",
            targetId: `excalidraw:${modB}`,
            action: "install",
            appId: "excalidraw",
            modVersion: modB,
            baseVersion: "1.0.0",
            phoneApproved: {
              approvalId: "appr-race-2",
              sessionId: "sess-b",
              appId: "excalidraw",
              modId: `excalidraw:${modB}`,
              modVersion: modB,
              baseVersion: "1.0.0",
              expiresAt: futureExpiry,
            },
          });

          const rejected = yield* Queue.take(harness.publishedStatuses);
          assert.equal(rejected.snapshot.lastModRequest?.requestId, "req-race-2");
          assert.equal(rejected.snapshot.lastModRequest?.stage, "failed");
          assert.include(rejected.snapshot.lastModRequest?.message ?? "", "already in progress");

          releaseLookup();
          assert.equal(
            (yield* Queue.take(harness.publishedStatuses)).snapshot.activeModRequest?.requestId,
            "req-race-1",
          );
          const completed = yield* Queue.take(harness.publishedStatuses);
          assert.equal(completed.snapshot.lastModRequest?.requestId, "req-race-1");
          assert.equal(completed.snapshot.lastModRequest?.stage, "completed");
          assert.deepEqual(executed, [`excalidraw:${modA}`]);

          // Limited-access setup request opens Mac dialog and publishes into activeModRequest/lastModRequest.
          yield* Queue.offer(harness.requests, {
            version: 1,
            type: "requestDesktopHandoff",
            requestId: "req-setup-mac",
            targetKind: "editor_source",
            targetId: "excalidraw",
            action: "setup",
          });
          const awaitingSetup = yield* Queue.take(harness.publishedStatuses);
          assert.equal(awaitingSetup.snapshot.activeModRequest?.stage, "awaiting_approval");
          assert.isUndefined(awaitingSetup.snapshot.activeRequest);
          assert.equal(
            (yield* Queue.take(harness.publishedStatuses)).snapshot.activeModRequest?.stage,
            "running",
          );
          const setupDone = yield* Queue.take(harness.publishedStatuses);
          assert.equal(setupDone.snapshot.lastModRequest?.stage, "completed");
          assert.equal(harness.shownDialogs.length, 1);
          assert.deepEqual(preparedApps, ["excalidraw"]);
        }),
      ),
  );

  it.effect(
    "pushes snapshot updates on edition change, advertises data-driven canEdit for Excalidraw, and gates setup plans on phone approval",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let editionListener: (() => void) | undefined;
          let excalidrawVersion = "v1";
          const approvedSetups: string[] = [];
          const clearedSetups: string[] = [];
          const startedEdits: string[] = [];
          let failNextEdit = false;
          const plan = {
            appId: "excalidraw",
            appName: "Excalidraw",
            baseVersion: "v1",
            tools: ["Node.js"],
            downloadBytes: 25_000_000,
            diskGB: 1,
            planDigest: "d".repeat(64),
          };

          const runtime: DesktopLauncherHandoffRuntime = {
            t3Supported: true,
            packages: {
              ensure: async () => ({ url: "", version: "0.20.0", checkedAt: 1 }),
              status: async () => ({ canRollback: false }),
              rollback: async () => ({ url: "", version: "0.19.0", checkedAt: 1 }),
            },
            source: {
              phoneApps: {
                list: async () => [
                  {
                    id: "excalidraw",
                    name: "Excalidraw",
                    version: excalidrawVersion,
                    canEdit: true,
                  },
                ],
                open: async () => {},
                dispose: () => {},
              },
              onEditionChange: (listener) => {
                editionListener = listener;
                return () => {
                  editionListener = undefined;
                };
              },
              inspectSetupPlan: async (id) => (id === "excalidraw" ? plan : null),
              approvePhoneSetup: (entry) => {
                approvedSetups.push(
                  `${entry.token}:${entry.appId}:${entry.baseVersion}:${entry.planDigest}`,
                );
              },
              clearPhoneSetupApproval: (token) => {
                clearedSetups.push(token);
              },
              editApp: async (input) => {
                if (failNextEdit) {
                  failNextEdit = false;
                  return { errorReason: "unavailable", errorDetail: "Sign in to AI first." };
                }
                startedEdits.push(`${input.id}:${input.prompt}:${input.setupApprovalToken ?? ""}`);
                return { threadId: "excalidraw-chat", messageId: "msg-1" };
              },
              handle: async () => ({}),
            },
          };

          const harness = yield* makeHarness({ dialogResponse: 1, runtime });

          // 1. Status reports pushesUpdates: true and data-driven canEdit: true for Excalidraw.
          yield* Queue.offer(harness.statusQueries, {
            version: 1,
            type: "queryDesktopHandoffStatus",
            queryId: "q-apps",
          });
          const status = yield* Queue.take(harness.publishedStatuses);
          assert.isTrue(status.snapshot.pushesUpdates);
          assert.equal(status.snapshot.phoneApps?.[0]?.id, "excalidraw");
          assert.isTrue(status.snapshot.phoneApps?.[0]?.canEdit);

          // 2. Edition change pushes updated version automatically without a query.
          excalidrawVersion = "v2";
          editionListener?.();
          const pushed = yield* Queue.take(harness.publishedStatuses);
          assert.equal(pushed.snapshot.phoneApps?.[0]?.version, "v2");

          // 3. Edit with unapproved setup plan returns setupPlan without dispatching editApp.
          excalidrawVersion = "v1";
          yield* Queue.offer(harness.statusQueries, {
            version: 1,
            type: "queryDesktopHandoffStatus",
            queryId: "q-setup-plan",
            edit: { id: "excalidraw", version: "v1", prompt: "Fix contrast" },
          });
          const setupReport = yield* Queue.take(harness.publishedStatuses);
          assert.equal(setupReport.chat?.setupPlan?.planDigest, plan.planDigest);
          assert.equal(startedEdits.length, 0);

          // 4. Failed dispatch immediately clears the setup approval token so it cannot transfer.
          const futureExpiry = 4_000_000_000_000;
          failNextEdit = true;
          yield* Queue.offer(harness.statusQueries, {
            version: 1,
            type: "queryDesktopHandoffStatus",
            queryId: "q-setup-failed-dispatch",
            edit: {
              id: "excalidraw",
              version: "v1",
              prompt: "Fix contrast",
              approvedSetup: {
                token: "tok-fail",
                sessionId: "sess-1",
                requestId: "req-fail",
                appId: "excalidraw",
                baseVersion: "v1",
                planDigest: plan.planDigest,
                expiresAt: futureExpiry,
              },
            },
          });
          const failedDispatchReport = yield* Queue.take(harness.publishedStatuses);
          assert.equal(failedDispatchReport.editError?.reason, "unavailable");
          assert.deepEqual(clearedSetups, ["tok-fail"]);

          // 5. Edit with verified phone approval binds token to editApp and dispatches with zero dialogs.
          yield* Queue.offer(harness.statusQueries, {
            version: 1,
            type: "queryDesktopHandoffStatus",
            queryId: "q-setup-approved",
            edit: {
              id: "excalidraw",
              version: "v1",
              prompt: "Fix contrast",
              approvedSetup: {
                token: "tok-ok",
                sessionId: "sess-1",
                requestId: "req-ok",
                appId: "excalidraw",
                baseVersion: "v1",
                planDigest: plan.planDigest,
                expiresAt: futureExpiry,
              },
            },
          });
          const editReport = yield* Queue.take(harness.publishedStatuses);
          assert.equal(editReport.chat?.threadId, "excalidraw-chat");
          assert.deepEqual(approvedSetups, [
            `tok-fail:excalidraw:v1:${plan.planDigest}`,
            `tok-ok:excalidraw:v1:${plan.planDigest}`,
          ]);
          assert.deepEqual(startedEdits, ["excalidraw:Fix contrast:tok-ok"]);
          assert.equal(harness.shownDialogs.length, 0);
        }),
      ),
  );
});
