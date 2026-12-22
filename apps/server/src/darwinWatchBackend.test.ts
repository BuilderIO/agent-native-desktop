// oxlint-disable effecttsgo/node-builtin-import -- Tests inspect real temp files/symlinks via node:fs/promises.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { assert, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { makeDarwinWatchBackend, pollSingleEntry } from "./darwinWatchBackend.ts";

it.live("delegates to native watch on non-darwin platforms", () =>
  Effect.gen(function* () {
    const { backend } = makeDarwinWatchBackend({ platform: "linux", smallIntervalMs: 25 });
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const stat = yield* fs.stat(dir);
    assert.isTrue(Option.isNone(backend.register(dir, stat)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live(
  "detects create, update, atomic rename, remove, and shares directory pollers on darwin",
  () =>
    Effect.gen(function* () {
      const controller = makeDarwinWatchBackend({ platform: "darwin", smallIntervalMs: 30 });
      const watchLayer = Layer.succeed(FileSystem.WatchBackend, controller.backend);

      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const filePath = NodePath.join(dir, "settings.json");

      const readyA = yield* Deferred.make<void>();
      const readyB = yield* Deferred.make<void>();
      const eventsA = yield* Queue.unbounded<FileSystem.WatchEvent>();
      const eventsB = yield* Queue.unbounded<FileSystem.WatchEvent>();

      const scopeA = yield* Scope.make();
      const scopeB = yield* Scope.make();

      yield* fs.watch(dir, { onReady: () => Deferred.doneUnsafe(readyA, Exit.void) }).pipe(
        Stream.runForEach((event) => Queue.offer(eventsA, event)),
        Effect.provide(watchLayer),
        Effect.forkIn(scopeA),
      );
      yield* fs.watch(dir, { onReady: () => Deferred.doneUnsafe(readyB, Exit.void) }).pipe(
        Stream.runForEach((event) => Queue.offer(eventsB, event)),
        Effect.provide(watchLayer),
        Effect.forkIn(scopeB),
      );

      yield* Deferred.await(readyA);
      yield* Deferred.await(readyB);
      // Two watchers on the same directory share one poller.
      assert.equal(controller.activeDirectoryPollers(), 1);

      // Create
      yield* Effect.promise(() => NodeFSP.writeFile(filePath, '{"v":1}'));
      const createdA = yield* Queue.take(eventsA);
      const createdB = yield* Queue.take(eventsB);
      assert.deepEqual(createdA, { _tag: "Create", path: "settings.json" });
      assert.deepEqual(createdB, { _tag: "Create", path: "settings.json" });

      // Atomic rename replacement (same size)
      const tmpPath = NodePath.join(dir, "settings.json.tmp");
      yield* Effect.promise(async () => {
        await NodeFSP.writeFile(tmpPath, '{"v":2}');
        await NodeFSP.rename(tmpPath, filePath);
      });
      const nextEvent = yield* Stream.fromQueue(eventsA).pipe(
        Stream.filter((e) => e.path === "settings.json"),
        Stream.take(1),
        Stream.runHead,
      );
      assert.equal(Option.getOrThrow(nextEvent)._tag, "Update");

      // Remove
      yield* Effect.promise(() => NodeFSP.unlink(filePath));
      const removed = yield* Stream.fromQueue(eventsA).pipe(
        Stream.filter((e) => e.path === "settings.json" && e._tag === "Remove"),
        Stream.take(1),
        Stream.runHead,
      );
      assert.isTrue(Option.isSome(removed));

      // Close first subscriber: shared poller stays active for second subscriber.
      yield* Scope.close(scopeA, Exit.void);
      assert.equal(controller.activeDirectoryPollers(), 1);

      // Close second subscriber: shared poller tears down immediately.
      const t0 = yield* Clock.currentTimeMillis;
      yield* Scope.close(scopeB, Exit.void);
      const t1 = yield* Clock.currentTimeMillis;
      assert.isBelow(t1 - t0, 100);
      assert.equal(controller.activeDirectoryPollers(), 0);
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("watches single files with O(1) lstat polling on darwin", () =>
  Effect.gen(function* () {
    const controller = makeDarwinWatchBackend({ platform: "darwin", smallIntervalMs: 25 });
    const watchLayer = Layer.succeed(FileSystem.WatchBackend, controller.backend);
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const traceFile = NodePath.join(dir, "trace.log");
    yield* Effect.promise(() => NodeFSP.writeFile(traceFile, "line1\n"));

    const ready = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<FileSystem.WatchEvent>();
    const fiber = yield* fs
      .watch(traceFile, {
        onReady: () => Deferred.doneUnsafe(ready, Exit.void),
      })
      .pipe(
        Stream.runForEach((event) => Queue.offer(events, event)),
        Effect.provide(watchLayer),
        Effect.forkScoped,
      );

    yield* Deferred.await(ready);
    // Single-file watch does not allocate a directory poller.
    assert.equal(controller.activeDirectoryPollers(), 0);

    yield* Effect.promise(() => NodeFSP.appendFile(traceFile, "line2\n"));
    const updated = yield* Queue.take(events);
    assert.deepEqual(updated, { _tag: "Update", path: "trace.log" });

    yield* Effect.promise(() => NodeFSP.unlink(traceFile));
    const removed = yield* Queue.take(events);
    assert.deepEqual(removed, { _tag: "Remove", path: "trace.log" });

    const t0 = yield* Clock.currentTimeMillis;
    yield* Fiber.interrupt(fiber);
    const t1 = yield* Clock.currentTimeMillis;
    assert.isBelow(t1 - t0, 100);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live("bounds work and cleans up rapidly on large directories", () =>
  Effect.gen(function* () {
    const controller = makeDarwinWatchBackend({
      platform: "darwin",
      smallIntervalMs: 30,
      largeIntervalMs: 120,
      largeDirThreshold: 50,
      maxEntries: 64,
    });
    const watchLayer = Layer.succeed(FileSystem.WatchBackend, controller.backend);
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();

    // Seed 600 files so the directory exceeds both largeDirThreshold and maxEntries.
    yield* Effect.forEach(
      Array.from({ length: 600 }, (_, index) => index),
      (index) =>
        Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(dir, `entry-${String(index).padStart(4, "0")}.txt`), "x"),
        ),
      { concurrency: 32, discard: true },
    );

    const ready = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<FileSystem.WatchEvent>();
    const scope = yield* Scope.make();

    yield* fs.watch(dir, { onReady: () => Deferred.doneUnsafe(ready, Exit.void) }).pipe(
      Stream.runForEach((event) => Queue.offer(events, event)),
      Effect.provide(watchLayer),
      Effect.forkIn(scope),
    );
    yield* Deferred.await(ready);

    // Adding a file beyond the sorted 64-entry cap still surfaces via directory mtimeNs.
    yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(dir, "zzz-late.txt"), "new"));
    const changeEvent = yield* Queue.take(events);
    assert.equal(changeEvent._tag, "Update");

    const t0 = yield* Clock.currentTimeMillis;
    yield* Scope.close(scope, Exit.void);
    const t1 = yield* Clock.currentTimeMillis;
    assert.isBelow(t1 - t0, 100);
    assert.equal(controller.activeDirectoryPollers(), 0);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.live.skipIf(!symlinksSupported)(
  "pollSingleEntry catches symlink retargeting and closes fast",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped();
      const targetA = NodePath.join(dir, "a");
      const targetB = NodePath.join(dir, "b");
      const linkPath = NodePath.join(dir, "themes");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(targetA);
        await NodeFSP.mkdir(targetB);
        await NodeFSP.symlink(targetA, linkPath);
      });

      const ready = yield* Deferred.make<void>();
      const events = yield* Queue.unbounded<void>();
      const scope = yield* Scope.make();
      yield* pollSingleEntry(linkPath, ready, 25).pipe(
        Stream.runForEach(() => Queue.offer(events, undefined)),
        Effect.forkIn(scope),
      );
      yield* Deferred.await(ready);

      yield* Effect.promise(async () => {
        const tmp = NodePath.join(dir, "themes.next");
        await NodeFSP.symlink(targetB, tmp);
        await NodeFSP.rename(tmp, linkPath);
      });
      yield* Queue.take(events);

      const t0 = yield* Clock.currentTimeMillis;
      yield* Scope.close(scope, Exit.void);
      const t1 = yield* Clock.currentTimeMillis;
      assert.isBelow(t1 - t0, 100);
    }).pipe(Effect.provide(NodeServices.layer)),
);
