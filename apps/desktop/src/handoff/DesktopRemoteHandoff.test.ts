// oxlint-disable effecttsgo/node-builtin-import -- Exercise the real profile store across restarts.
import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { createPhoneRequests } from "../electron/PhoneRequests.ts";
import type { PhoneDispatch } from "@t3tools/contracts";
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
});

describe("paired app requests", () => {
  function fixture() {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "phone-change-"));
    const edit = {
      session: "a",
      input: {
        action: "edit",
        id: "t3",
        version: "base",
        prompt: "Compact sidebar",
        requestId: "request",
      },
    } as const;
    const mod = {
      appId: "t3",
      appName: "T3 Code",
      name: "Compact sidebar",
      id: "t3:compact",
      description: "Show more chats",
      version: "base",
      patchDigest: "a".repeat(64),
      installed: false,
    };
    const apply = {
      session: "a",
      input: {
        action: "apply",
        requestId: "request",
        id: mod.appId,
        version: mod.version,
        modId: mod.id,
        patchDigest: mod.patchDigest,
      },
    } as const;
    let inspections = 0;
    let saved: { id: string; messageId: string } | undefined;
    let tools: string[] = [];
    const open = () =>
      createPhoneRequests(root, {
        mods: async () => [mod],
        committed: async () => saved,
        inspect: async () => {
          inspections++;
          return tools.length ? { tools, downloadBytes: 1 } : undefined;
        },
      });
    const store = open();
    const actions: string[] = [];
    const send = async (input: PhoneDispatch) => {
      actions.push(input.action);
      if (input.action === "send")
        store.progress(input.messageId, { threadId: "chat", state: "working" });
      return { threadId: "chat" };
    };
    const stop = () =>
      store.request({ session: "a", input: { action: "stop", requestId: "request" } }, send);
    return {
      root,
      mod,
      apply,
      edit,
      open,
      store,
      actions,
      send,
      stop,
      save: (messageId: string) => {
        saved = { id: "next", messageId };
      },
      plan: (names: string[]) => {
        tools = names;
      },
      inspections: () => inspections,
      [Symbol.dispose]() {
        NodeFS.rmSync(root, { recursive: true, force: true });
      },
    };
  }
  it("confirms a single pinned mod, including setup, and replays before a changed base", async () => {
    using t = fixture();
    t.plan(["Tool"]);
    const row = await t.store.request(t.apply, t.send);
    assert.deepEqual(row.mod, t.mod);
    assert.deepEqual(row.setup?.tools, ["Tool"]);
    assert.deepEqual(t.actions, ["check"]);
    const confirm = {
      session: "a",
      input: { action: "confirm", requestId: "request", digest: row.setup!.digest },
    } as const;
    await NodeAssert.rejects(t.store.request({ ...confirm, session: "b" }, t.send));
    await t.store.request(confirm, t.send);
    assert.isTrue(t.store.approved(row.messageId, { tools: ["Tool"], downloadBytes: 1 }));
    const op = t.store.operation("t3", row.messageId);
    assert.deepEqual(op.mod, t.mod);
    op.saved("next");
    t.mod.version = "next";
    for (const request of [confirm, t.apply])
      assert.equal((await t.store.request(request, t.send)).state, "saved");
    assert.deepEqual(t.actions, ["check", "send"]);
  });
  it("checks mod eligibility before consent and never recovers a lost install as a chat", async () => {
    using t = fixture();
    const row = await t.store.request(t.apply, async (input) => {
      assert.equal(input.action, "check");
      assert.deepEqual(input.mod, t.mod);
      return { ready: true };
    });
    await t.store.request(
      {
        session: "a",
        input: { action: "confirm", requestId: row.requestId, digest: row.setup!.digest },
      },
      t.send,
    );
    const restarted = t.open();
    await restarted.start(async () => true, t.send);
    assert.equal(restarted.snapshot()[0]?.request.state, "stopped");
    assert.deepEqual(t.actions, ["send"]);
  });
  it("refuses changed or wider mods before dispatch", async () => {
    for (const patch of [
      { access: "Files" },
      { version: "changed" },
      { patchDigest: "b".repeat(64) },
      { installed: true },
    ]) {
      using t = fixture();
      const row = await t.store.request(t.apply, t.send);
      Object.assign(t.mod, patch);
      const result = await t.store.request(
        {
          session: "a",
          input: { action: "confirm", requestId: "request", digest: row.setup!.digest },
        },
        t.send,
      );
      assert.equal(result.state, "failed");
      assert.deepEqual(t.actions, ["check"]);
    }
  });
  it("replays the original result before base checks after a lost reply and restart", async () => {
    using t = fixture();
    const row = await t.store.request(t.edit, t.send);
    const busy = await t.store.request({ ...t.edit, session: "b" }, t.send);
    assert.equal(busy.state, "busy");
    assert.notEqual(row.messageId, busy.messageId);
    t.save(row.messageId);
    const restarted = t.open();
    await restarted.start(async () => true, t.send);
    const replay = await restarted.request(t.edit, t.send);
    assert.equal(replay.state, "saved");
    assert.equal(replay.savedVersion, "next");
    assert.equal(replay.prompt, undefined);
    assert.deepEqual(t.actions, ["send"]);
    assert.equal(t.inspections(), 1);
    assert.equal(JSON.stringify(restarted.snapshot()).includes(t.edit.input.prompt), false);
    await NodeAssert.rejects(
      restarted.request({ ...t.edit, input: { ...t.edit.input, prompt: "Other" } }, t.send),
    );
  });
  it("blocks a moved base, expired authority and Stop during the final check", async () => {
    using t = fixture();
    let authorized = false;
    const waiting = Promise.withResolvers<boolean>();
    await t.store.start(async () => (authorized ? waiting.promise : false), t.send);
    const r = await t.store.request(t.edit, t.send);
    const op = t.store.operation("t3", r.messageId);
    await NodeAssert.rejects(op.authorize("next"), /Reopen/);
    await NodeAssert.rejects(op.authorize("base"), /Access/);
    authorized = true;
    const pending = op.authorize("base");
    assert.equal((await t.stop()).state, "stopped");
    waiting.resolve(true);
    await NodeAssert.rejects(pending);
    assert.deepEqual(t.actions, ["send", "stop"]);
    t.store.remove("a");
    assert.deepEqual(t.open().snapshot(), []);
  });
  it("keeps publication cancelled without claiming an unconfirmed Stop", async () => {
    using t = fixture();
    const row = await t.store.request(t.edit, t.send);
    const op = t.store.operation("t3", row.messageId);
    const result = await t.store.request(
      { session: "a", input: { action: "stop", requestId: row.requestId } },
      async () => ({ errorReason: "unavailable" }),
    );
    assert.isTrue(op.signal.aborted);
    assert.equal(result.state, "failed");
    assert.match(result.reason!, /Check the chat/);
    assert.equal(t.open().snapshot()[0]?.request.state, "failed");
  });
  it("reports Saved when the commit beat Stop", async () => {
    using t = fixture();
    const row = await t.store.request(t.edit, t.send);
    t.store.operation("t3", row.messageId).saved("next");
    assert.equal((await t.stop()).state, "saved");
    assert.deepEqual(t.actions, ["send"]);
  });
  it("asks again for a changed plan and never spends a cancelled setup", async () => {
    using t = fixture();
    t.plan(["A"]);
    const setup = await t.store.request(t.edit, t.send);
    t.plan(["B"]);
    const confirm = {
      session: "a",
      input: { action: "confirm" as const, requestId: "request", digest: setup.setup!.digest },
    };
    const changed = await t.store.request(confirm, t.send);
    assert.deepEqual(changed.setup?.tools, ["B"]);
    assert.equal((await t.stop()).state, "stopped");
    assert.equal((await t.store.request(confirm, t.send)).state, "stopped");
    assert.deepEqual(t.actions, ["check", "check"]);
  });
  it("checks eligibility before showing a sheet", async () => {
    using t = fixture();
    t.plan(["tools"]);
    const row = await t.store.request(t.edit, async (input) => {
      assert.equal(input.action, "check");
      return { errorReason: "failed", errorDetail: "Switch to Auto." };
    });
    assert.equal(row.state, "failed");
    assert.equal(row.setup, undefined);
  });
  it("confirms an older sheet for a full working hour and keeps its result visible", async () => {
    using t = fixture();
    t.plan(["tools"]);
    const sheet = await t.store.request(t.edit, t.send);
    const other = await t.store.request(
      { ...t.edit, input: { ...t.edit.input, requestId: "other" } },
      async () => undefined,
    );
    assert.equal(other.state, "failed");
    assert.equal(t.store.snapshot()[0]?.request.state, "needs_setup");
    const started = await t.store.request(
      {
        session: "a",
        input: { action: "confirm", requestId: "request", digest: sheet.setup!.digest },
      },
      t.send,
    );
    const rows = JSON.parse(
      NodeFS.readFileSync(NodePath.join(t.root, "phone-requests.json"), "utf8"),
    );
    const row = rows.find((r: { requestId: string }) => r.requestId === "request");
    assert.isAbove(row.deadline - row.updated, 3590000);
    t.store.operation("t3", started.messageId).saved("next");
    assert.equal(t.open().snapshot()[0]?.request.state, "saved");
  });
  it("accepts a replacement chat for an archived hint and then pins that chat", async () => {
    using t = fixture();
    const row = await t.store.request(
      { ...t.edit, input: { ...t.edit.input, threadId: "archived" } },
      async (input) => {
        assert.equal(input.threadId, "archived");
        assert.equal(t.store.snapshot()[0]?.request.threadId, undefined);
        return t.send(input);
      },
    );
    assert.equal(row.threadId, "chat");
    assert.isFalse(t.store.progress(row.messageId, { threadId: "archived", state: "working" }));
  });
  it("keeps unfinished requests and the newest 50 results per pairing for a week", async () => {
    using t = fixture();
    const active = await t.store.request(t.edit, t.send);
    const file = NodePath.join(t.root, "phone-requests.json");
    const [row] = JSON.parse(NodeFS.readFileSync(file, "utf8"));
    const old = { ...row, updated: 0 };
    const finished = { ...row, state: "stopped", prompt: undefined };
    NodeFS.writeFileSync(
      file,
      JSON.stringify([
        old,
        { ...finished, session: "b", messageId: "expired", updated: 0 },
        { ...finished, session: "b", messageId: "other" },
        ...Array.from({ length: 52 }, (_, i) => ({
          ...finished,
          messageId: String(i),
          updated: row.updated + i,
        })),
      ]),
    );
    const recovered = t.open();
    await recovered.start(async () => true, t.send);
    const ids = JSON.parse(NodeFS.readFileSync(file, "utf8")).map(
      (r: { messageId: string }) => r.messageId,
    );
    assert.equal(ids.length, 52);
    assert.include(ids, active.messageId);
    assert.include(ids, "other");
    assert.notInclude(ids, "expired");
    assert.notInclude(ids, "1");
    assert.deepEqual(t.actions, ["send", "recover"]);
    recovered.progress(active.messageId, { threadId: "chat", runId: "run", state: "not_saved" });
    assert.isFalse(JSON.stringify(recovered.snapshot()).includes(t.edit.input.prompt));
  });
  it("stops an in-flight dispatch and ignores its late progress", async () => {
    using t = fixture();
    const sending = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<string>();
    const request = t.store.request(t.edit, async (input) => {
      ready.resolve(input.messageId);
      await sending.promise;
      return { threadId: "chat" };
    });
    const messageId = await ready.promise;
    assert.equal((await t.stop()).state, "stopped");
    sending.resolve();
    assert.equal((await request).state, "stopped");
    assert.isFalse(
      t.store.progress(messageId, { threadId: "chat", runId: "queued", state: "working" }),
    );
  });
  it("reattaches only to an active edit after losing the Mac window", async () => {
    using t = fixture();
    const row = await t.store.request(t.edit, t.send);
    await t.store.rendererLost(row.messageId, t.send);
    assert.deepEqual(t.actions, ["send", "recover"]);
    await t.stop();
    await t.store.rendererLost(row.messageId, t.send);
    assert.deepEqual(t.actions, ["send", "recover", "stop"]);
  });

  it("interrupts the stopped turn and other active turns when writing Stop fails", async () => {
    using t = fixture();
    const first = await t.store.request(t.edit, t.send);
    const second = await t.store.request(
      { ...t.edit, input: { ...t.edit.input, id: "other", requestId: "other" } },
      t.send,
    );
    const one = t.store.operation("t3", first.messageId);
    const two = t.store.operation("other", second.messageId);
    const file = NodePath.join(t.root, "phone-requests.json");
    NodeFS.unlinkSync(file);
    NodeFS.mkdirSync(file);
    await NodeAssert.rejects(t.stop(), /free space/);
    assert.isTrue(one.signal.aborted);
    assert.isTrue(two.signal.aborted);
    assert.equal((await t.stop()).state, "stopped");
    assert.deepEqual(t.actions, ["send", "send", "stop", "stop"]);
  });
  it("allows a new edit after a storage failure without reviving the old one", async () => {
    using t = fixture();
    const file = NodePath.join(t.root, "phone-requests.json");
    NodeFS.mkdirSync(file);
    const failed = await t.store.request(t.edit, t.send);
    assert.equal(failed.state, "failed");
    assert.deepEqual(t.actions, []);
    NodeFS.rmdirSync(file);
    const next = await t.store.request(
      { ...t.edit, input: { ...t.edit.input, requestId: "next" } },
      t.send,
    );
    assert.equal(next.state, "working");
    assert.equal((await t.store.request(t.edit, t.send)).state, "failed");
    assert.deepEqual(t.actions, ["send"]);
    t.store.remove("a");
  });

  it("refuses unreadable records without replacing them", async () => {
    using t = fixture();
    const file = NodePath.join(t.root, "phone-requests.json");
    NodeFS.writeFileSync(file, "?");
    await NodeAssert.rejects(t.open().request(t.edit, t.send), /read changes/);
    assert.equal(NodeFS.readFileSync(file, "utf8"), "?");
  });
});
