// oxlint-disable effecttsgo/node-builtin-import -- Darwin polling watch backend avoids libuv FSEvents uv__fsevents_close stalls using async node:fs/promises lstat/readdir.
// oxlint-disable effecttsgo/global-timers -- Unref'd timers keep polling non-blocking and never pin process shutdown.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

const DARWIN_WATCH_SMALL_INTERVAL_MS = 250;
const DARWIN_ENTRY_POLL_INTERVAL_MS = 50;
const DARWIN_WATCH_LARGE_INTERVAL_MS = 1000;
const DARWIN_WATCH_LARGE_DIR_THRESHOLD = 128;
const DARWIN_WATCH_MAX_POLLED_ENTRIES = 512;
const DARWIN_WATCH_MAX_RECURSIVE_DEPTH = 4;
const STAT_CONCURRENCY = 16;
const SKIPPED_RECURSIVE_DIRS = new Set([".git", "node_modules"]);

interface CancelToken {
  cancelled: boolean;
}

interface DarwinWatchOptions {
  readonly platform: NodeJS.Platform;
  readonly smallIntervalMs?: number | undefined;
  readonly largeIntervalMs?: number | undefined;
  readonly largeDirThreshold?: number | undefined;
  readonly maxEntries?: number | undefined;
}

interface DirectorySnapshot {
  readonly exists: boolean;
  readonly dirInode: string | null;
  readonly dirStamp: string | null;
  readonly entries: ReadonlyMap<string, string>;
  readonly truncated: boolean;
}

function isErrno(error: unknown, codes: ReadonlyArray<string>): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    codes.includes(error.code)
  );
}

async function readEntryStamp(targetPath: string): Promise<string | null> {
  try {
    const stat = await NodeFSP.lstat(targetPath, { bigint: true });
    let linkSuffix = "";
    if (stat.isSymbolicLink()) {
      const linkTarget = await NodeFSP.readlink(targetPath).catch(() => "");
      linkSuffix = `:L:${linkTarget}`;
    }
    return `${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.birthtimeNs}${linkSuffix}`;
  } catch (error) {
    if (isErrno(error, ["ENOENT", "ENOTDIR"])) return null;
    throw error;
  }
}

/**
 * Identity stamp for `watchDirectoryEntry`: detects creation, removal, replacement,
 * or symlink retargeting of `targetPath` itself without firing when child files are
 * written inside a watched directory (matching `fs.watch(dirname(targetPath))`).
 */
async function readEntryIdentityStamp(targetPath: string): Promise<string | null> {
  try {
    const stat = await NodeFSP.lstat(targetPath, { bigint: true });
    if (stat.isSymbolicLink()) {
      const linkTarget = await NodeFSP.readlink(targetPath).catch(() => "");
      return `L:${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${linkTarget}`;
    }
    if (stat.isDirectory()) {
      return `D:${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
    }
    return `F:${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  } catch (error) {
    if (isErrno(error, ["ENOENT", "ENOTDIR"])) return null;
    throw error;
  }
}

async function snapshotDirectory(
  rootDir: string,
  recursive: boolean,
  maxEntries: number,
  cancel: CancelToken,
): Promise<DirectorySnapshot> {
  let rootStat;
  try {
    // Follow a symlinked root directory so we track the target directory's identity and mtime.
    rootStat = await NodeFSP.stat(rootDir, { bigint: true });
  } catch (error) {
    if (isErrno(error, ["ENOENT", "ENOTDIR"])) {
      return {
        exists: false,
        dirInode: null,
        dirStamp: null,
        entries: new Map(),
        truncated: false,
      };
    }
    throw error;
  }
  const dirInode = `${rootStat.dev}:${rootStat.ino}`;
  const dirStamp = `${dirInode}:${rootStat.mtimeNs}:${rootStat.ctimeNs}`;
  const entries = new Map<string, string>();
  let truncated = false;

  interface DirFrame {
    readonly absDir: string;
    readonly relPrefix: string;
    readonly depth: number;
  }

  const stack: Array<DirFrame> = [{ absDir: rootDir, relPrefix: "", depth: 0 }];

  while (stack.length > 0) {
    if (cancel.cancelled) {
      return { exists: true, dirInode, dirStamp, entries, truncated };
    }
    const frame = stack.pop()!;
    let names: Array<string>;
    try {
      names = await NodeFSP.readdir(frame.absDir);
    } catch (error) {
      if (isErrno(error, ["ENOENT", "ENOTDIR", "EACCES", "EPERM"])) {
        if (frame.depth === 0 && isErrno(error, ["ENOENT", "ENOTDIR"])) {
          return {
            exists: false,
            dirInode: null,
            dirStamp: null,
            entries: new Map(),
            truncated: false,
          };
        }
        continue;
      }
      throw error;
    }
    if (names.length > 1) names.sort();

    let offset = 0;
    while (offset < names.length) {
      if (cancel.cancelled) {
        return { exists: true, dirInode, dirStamp, entries, truncated };
      }
      const remainingBudget = maxEntries - entries.size;
      if (remainingBudget <= 0) {
        truncated = true;
        return { exists: true, dirInode, dirStamp, entries, truncated };
      }
      const batchSize = Math.min(STAT_CONCURRENCY, remainingBudget, names.length - offset);
      const batch = names.slice(offset, offset + batchSize);
      offset += batchSize;

      const results = await Promise.all(
        batch.map(async (name) => {
          const absPath = NodePath.join(frame.absDir, name);
          const relPath = frame.relPrefix.length === 0 ? name : `${frame.relPrefix}/${name}`;
          try {
            const stat = await NodeFSP.lstat(absPath, { bigint: true });
            let linkSuffix = "";
            if (stat.isSymbolicLink()) {
              const linkTarget = await NodeFSP.readlink(absPath).catch(() => "");
              linkSuffix = `:L:${linkTarget}`;
            }
            const stamp = `${stat.dev}:${stat.ino}:${stat.mode}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}${linkSuffix}`;
            return {
              relPath,
              absPath,
              name,
              stamp,
              isDirectory: stat.isDirectory() && !stat.isSymbolicLink(),
            };
          } catch (error) {
            if (isErrno(error, ["ENOENT", "ENOTDIR", "EACCES", "EPERM"])) return null;
            throw error;
          }
        }),
      );

      for (const item of results) {
        if (item === null) continue;
        entries.set(item.relPath, item.stamp);
        if (
          recursive &&
          item.isDirectory &&
          frame.depth + 1 < DARWIN_WATCH_MAX_RECURSIVE_DEPTH &&
          !SKIPPED_RECURSIVE_DIRS.has(item.name)
        ) {
          stack.push({
            absDir: item.absPath,
            relPrefix: item.relPath,
            depth: frame.depth + 1,
          });
        }
      }
    }

    if (offset < names.length) {
      truncated = true;
      break;
    }
  }

  return { exists: true, dirInode, dirStamp, entries, truncated };
}

function diffDirectorySnapshots(
  rootDir: string,
  previous: DirectorySnapshot,
  next: DirectorySnapshot,
): ReadonlyArray<FileSystem.WatchEvent> {
  if (!next.exists) {
    return [{ _tag: "Remove", path: NodePath.basename(rootDir) }];
  }
  const events: Array<FileSystem.WatchEvent> = [];
  for (const [relPath, stamp] of next.entries) {
    const prevStamp = previous.entries.get(relPath);
    if (prevStamp === undefined) {
      events.push({ _tag: "Create", path: relPath });
    } else if (prevStamp !== stamp) {
      events.push({ _tag: "Update", path: relPath });
    }
  }
  for (const relPath of previous.entries.keys()) {
    if (!next.entries.has(relPath)) {
      events.push({ _tag: "Remove", path: relPath });
    }
  }
  // When a large directory exceeds the per-tick entry cap, directory mtimeNs still catches
  // creations/deletions/renames beyond the cap without scanning unbounded trees.
  if (
    events.length === 0 &&
    (next.truncated || previous.truncated) &&
    previous.dirStamp !== next.dirStamp
  ) {
    events.push({ _tag: "Update", path: NodePath.basename(rootDir) });
  }
  return events;
}

function watchError(targetPath: string, cause: unknown): PlatformError.PlatformError {
  return PlatformError.systemError({
    _tag: "Unknown",
    module: "FileSystem",
    method: "watch",
    pathOrDescriptor: targetPath,
    cause,
  });
}

interface DirectorySubscriber {
  readonly onEvents: (events: ReadonlyArray<FileSystem.WatchEvent>, dirRemoved: boolean) => void;
  readonly onError: (error: PlatformError.PlatformError) => void;
}

class SharedDirectoryPoller {
  readonly #rootDir: string;
  readonly #recursive: boolean;
  readonly #smallIntervalMs: number;
  readonly #largeIntervalMs: number;
  readonly #largeDirThreshold: number;
  readonly #maxEntries: number;
  readonly #onEmpty: () => void;
  readonly #subscribers = new Set<DirectorySubscriber>();
  readonly #cancel: CancelToken = { cancelled: false };
  #pendingAttaches = 0;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #inFlight: Promise<void> | null = null;
  #latest: DirectorySnapshot | null = null;
  #disposed = false;

  constructor(input: {
    readonly rootDir: string;
    readonly recursive: boolean;
    readonly smallIntervalMs: number;
    readonly largeIntervalMs: number;
    readonly largeDirThreshold: number;
    readonly maxEntries: number;
    readonly onEmpty: () => void;
  }) {
    this.#rootDir = input.rootDir;
    this.#recursive = input.recursive;
    this.#smallIntervalMs = input.smallIntervalMs;
    this.#largeIntervalMs = input.largeIntervalMs;
    this.#largeDirThreshold = input.largeDirThreshold;
    this.#maxEntries = input.maxEntries;
    this.#onEmpty = input.onEmpty;
  }

  get isDisposed(): boolean {
    return this.#disposed;
  }

  async attach(
    subscriber: DirectorySubscriber,
    attachCancel: CancelToken,
  ): Promise<(() => void) | null> {
    if (this.#disposed) return null;
    this.#pendingAttaches += 1;
    try {
      // Capture a fresh baseline before notifying onReady so edits right after subscribe are seen.
      const baseline = await snapshotDirectory(
        this.#rootDir,
        this.#recursive,
        this.#maxEntries,
        attachCancel,
      );
      if (attachCancel.cancelled) {
        return () => undefined;
      }
      if (this.#disposed) {
        return null;
      }
      this.#latest = baseline;
      this.#subscribers.add(subscriber);
      if (!baseline.exists) {
        subscriber.onEvents([{ _tag: "Remove", path: NodePath.basename(this.#rootDir) }], true);
      } else {
        this.#scheduleNext();
      }
      return () => {
        this.#subscribers.delete(subscriber);
        if (this.#subscribers.size === 0 && this.#pendingAttaches === 0) {
          this.#dispose();
        }
      };
    } finally {
      this.#pendingAttaches -= 1;
      if (this.#subscribers.size === 0 && this.#pendingAttaches === 0) {
        this.#dispose();
      }
    }
  }

  #scheduleNext() {
    if (this.#disposed || this.#timer !== null || this.#inFlight !== null) return;
    if (this.#subscribers.size === 0) return;
    const entryCount = this.#latest?.entries.size ?? 0;
    const delayMs =
      entryCount > this.#largeDirThreshold || this.#latest?.truncated
        ? this.#largeIntervalMs
        : this.#smallIntervalMs;
    const timer = setTimeout(() => {
      this.#timer = null;
      this.#poll();
    }, delayMs);
    timer.unref();
    this.#timer = timer;
  }

  #poll() {
    if (this.#disposed || this.#subscribers.size === 0) return;
    this.#inFlight = snapshotDirectory(
      this.#rootDir,
      this.#recursive,
      this.#maxEntries,
      this.#cancel,
    )
      .then(async (firstNext) => {
        if (this.#disposed || this.#cancel.cancelled || this.#subscribers.size === 0) return;
        let next = firstNext;
        const previous = this.#latest;
        // Coalesce a brief rename+symlink swap on the watched directory so a transient
        // ENOENT does not emit a premature Remove before the replacement inode lands.
        if (previous !== null && previous.exists && !next.exists) {
          await new Promise<void>((resolve) => {
            const settle = setTimeout(resolve, 25);
            settle.unref();
          });
          if (this.#disposed || this.#cancel.cancelled || this.#subscribers.size === 0) return;
          next = await snapshotDirectory(
            this.#rootDir,
            this.#recursive,
            this.#maxEntries,
            this.#cancel,
          );
          if (this.#disposed || this.#cancel.cancelled || this.#subscribers.size === 0) return;
        }
        this.#latest = next;
        if (previous !== null) {
          // Match native directory-watch inode semantics: if the path was replaced by a
          // different directory or symlink target, end this watch without prematurely
          // emitting the replacement directory's entries ahead of watchDirectoryReplacements.
          if (
            previous.dirInode !== null &&
            next.dirInode !== null &&
            previous.dirInode !== next.dirInode
          ) {
            for (const sub of Array.from(this.#subscribers)) {
              sub.onEvents([], true);
            }
            this.#dispose();
            return;
          }
          const events = diffDirectorySnapshots(this.#rootDir, previous, next);
          if (events.length > 0 || !next.exists) {
            const dirRemoved = !next.exists;
            for (const sub of Array.from(this.#subscribers)) {
              sub.onEvents(events, dirRemoved);
            }
            if (dirRemoved) {
              this.#dispose();
              return;
            }
          }
        }
      })
      .catch((error) => {
        if (this.#disposed || this.#cancel.cancelled) return;
        const platformErr = watchError(this.#rootDir, error);
        for (const sub of Array.from(this.#subscribers)) {
          sub.onError(platformErr);
        }
        this.#dispose();
      })
      .finally(() => {
        this.#inFlight = null;
        this.#scheduleNext();
      });
  }

  #dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#cancel.cancelled = true;
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#subscribers.clear();
    this.#onEmpty();
  }
}

function makeSingleFileWatchStream(
  targetPath: string,
  intervalMs: number,
  onReady?: (() => void) | undefined,
): Stream.Stream<FileSystem.WatchEvent, PlatformError.PlatformError> {
  const fileName = NodePath.basename(targetPath);
  return Stream.callback<FileSystem.WatchEvent, PlatformError.PlatformError>(
    (queue) =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          const state = {
            cancelled: false,
            timer: null as ReturnType<typeof setTimeout> | null,
          };
          let previous = yield* Effect.tryPromise({
            try: () => readEntryStamp(targetPath),
            catch: (cause) => watchError(targetPath, cause),
          });
          onReady?.();

          const schedule = () => {
            if (state.cancelled) return;
            const timer = setTimeout(() => {
              state.timer = null;
              if (state.cancelled) return;
              void readEntryStamp(targetPath)
                .then((next) => {
                  if (state.cancelled) return;
                  if (previous !== next) {
                    const prev = previous;
                    previous = next;
                    if (prev === null && next !== null) {
                      Queue.offerUnsafe(queue, { _tag: "Create", path: fileName });
                    } else if (prev !== null && next === null) {
                      Queue.offerUnsafe(queue, { _tag: "Remove", path: fileName });
                    } else if (next !== null) {
                      Queue.offerUnsafe(queue, { _tag: "Update", path: fileName });
                    }
                  }
                  schedule();
                })
                .catch((error) => {
                  if (state.cancelled) return;
                  Queue.failCauseUnsafe(queue, Cause.fail(watchError(targetPath, error)));
                });
            }, intervalMs);
            timer.unref();
            state.timer = timer;
          };
          schedule();
          return state;
        }),
        (state) =>
          Effect.sync(() => {
            state.cancelled = true;
            if (state.timer !== null) {
              clearTimeout(state.timer);
              state.timer = null;
            }
            Queue.endUnsafe(queue);
          }),
      ),
    { bufferSize: 64, strategy: "sliding" },
  );
}

/**
 * O(1) single-entry non-blocking poller for `watchDirectoryReplacements` on macOS.
 * Watches only `entryPath` via async `lstat` (plus `readlink` when symlinked), avoiding
 * `fs.watch` and any directory-wide scan.
 */
export function pollSingleEntry(
  entryPath: string,
  ready: Deferred.Deferred<void>,
  intervalMs: number = DARWIN_ENTRY_POLL_INTERVAL_MS,
): Stream.Stream<void, PlatformError.PlatformError> {
  return Stream.callback<void, PlatformError.PlatformError>(
    (events) =>
      Effect.acquireRelease(
        Effect.gen(function* () {
          const state = {
            cancelled: false,
            timer: null as ReturnType<typeof setTimeout> | null,
          };
          let previous = yield* Effect.tryPromise({
            try: () => readEntryIdentityStamp(entryPath),
            catch: (cause) => watchError(entryPath, cause),
          });
          Deferred.doneUnsafe(ready, Exit.void);

          const schedule = () => {
            if (state.cancelled) return;
            const timer = setTimeout(() => {
              state.timer = null;
              if (state.cancelled) return;
              void readEntryIdentityStamp(entryPath)
                .then(async (firstNext) => {
                  if (state.cancelled) return;
                  let next = firstNext;
                  // Coalesce a brief rename+symlink or unlink+recreate gap so callers do not
                  // bounce through a transient ENOENT before the replacement lands.
                  if (previous !== null && next === null) {
                    await new Promise<void>((resolve) => {
                      const settle = setTimeout(resolve, 25);
                      settle.unref();
                    });
                    if (state.cancelled) return;
                    next = await readEntryIdentityStamp(entryPath);
                    if (state.cancelled) return;
                  }
                  if (next !== previous) {
                    previous = next;
                    Queue.offerUnsafe(events, undefined);
                  }
                  schedule();
                })
                .catch((error) => {
                  if (state.cancelled) return;
                  Queue.failCauseUnsafe(events, Cause.fail(watchError(entryPath, error)));
                });
            }, intervalMs);
            timer.unref();
            state.timer = timer;
          };
          schedule();
          return state;
        }),
        (state) =>
          Effect.sync(() => {
            state.cancelled = true;
            if (state.timer !== null) {
              clearTimeout(state.timer);
              state.timer = null;
            }
            Queue.endUnsafe(events);
          }),
      ),
    { bufferSize: 1, strategy: "sliding" },
  );
}

export function makeDarwinWatchBackend(options: DarwinWatchOptions): {
  readonly backend: FileSystem.WatchBackend["Service"];
  readonly activeDirectoryPollers: () => number;
} {
  const platform = options.platform;
  const smallIntervalMs = options.smallIntervalMs ?? DARWIN_WATCH_SMALL_INTERVAL_MS;
  const largeIntervalMs = options.largeIntervalMs ?? DARWIN_WATCH_LARGE_INTERVAL_MS;
  const largeDirThreshold = options.largeDirThreshold ?? DARWIN_WATCH_LARGE_DIR_THRESHOLD;
  const maxEntries = options.maxEntries ?? DARWIN_WATCH_MAX_POLLED_ENTRIES;
  const pollers = new Map<string, SharedDirectoryPoller>();

  const backend = FileSystem.WatchBackend.of({
    register: (targetPath, stat, watchOptions) => {
      if (platform !== "darwin") {
        return Option.none();
      }
      if (stat.type !== "Directory") {
        return Option.some(
          makeSingleFileWatchStream(targetPath, smallIntervalMs, watchOptions?.onReady),
        );
      }

      const resolvedPath = NodePath.resolve(targetPath);
      const recursive = watchOptions?.recursive ?? false;
      const key = `${resolvedPath}\0${recursive ? "1" : "0"}`;

      const stream = Stream.callback<FileSystem.WatchEvent, PlatformError.PlatformError>(
        (queue) =>
          Effect.acquireRelease(
            Effect.gen(function* () {
              const attachCancel: CancelToken = { cancelled: false };
              const handle = {
                detach: () => {
                  attachCancel.cancelled = true;
                },
              };
              const subscriber: DirectorySubscriber = {
                onEvents: (events, dirRemoved) => {
                  for (const event of events) {
                    Queue.offerUnsafe(queue, event);
                  }
                  if (dirRemoved) {
                    Queue.endUnsafe(queue);
                  }
                },
                onError: (error) => {
                  Queue.failCauseUnsafe(queue, Cause.fail(error));
                },
              };
              const attachToLivePoller = async (): Promise<() => void> => {
                for (;;) {
                  if (attachCancel.cancelled) return () => undefined;
                  let poller = pollers.get(key);
                  if (poller === undefined || poller.isDisposed) {
                    const created = new SharedDirectoryPoller({
                      rootDir: resolvedPath,
                      recursive,
                      smallIntervalMs,
                      largeIntervalMs,
                      largeDirThreshold,
                      maxEntries,
                      onEmpty: () => {
                        if (pollers.get(key) === created) {
                          pollers.delete(key);
                        }
                      },
                    });
                    pollers.set(key, created);
                    poller = created;
                  }
                  const detach = await poller.attach(subscriber, attachCancel);
                  if (detach !== null) return detach;
                }
              };
              const detach = yield* Effect.tryPromise({
                try: attachToLivePoller,
                catch: (cause) => watchError(resolvedPath, cause),
              }).pipe(
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    attachCancel.cancelled = true;
                  }),
                ),
              );
              handle.detach = () => {
                attachCancel.cancelled = true;
                detach();
              };
              watchOptions?.onReady?.();
              return handle;
            }),
            (handle) =>
              Effect.sync(() => {
                handle.detach();
                Queue.endUnsafe(queue);
              }),
          ),
        { bufferSize: 64, strategy: "sliding" },
      );

      return Option.some(stream);
    },
  });

  return {
    backend,
    activeDirectoryPollers: () => pollers.size,
  };
}

const defaultDarwinBackend = makeDarwinWatchBackend({ platform: "darwin" }).backend;
const nativeWatchBackend = makeDarwinWatchBackend({ platform: "linux" }).backend;

/**
 * Watch a file or directory via `fs.watch`, automatically providing the non-blocking
 * macOS polling `WatchBackend` unless the caller already provided one.
 * Mock `FileSystem.watch` implementations still intercept the call unchanged.
 */
export const watchPath = (
  fs: FileSystem.FileSystem,
  targetPath: string,
  options?: FileSystem.WatchOptions,
): Stream.Stream<FileSystem.WatchEvent, PlatformError.PlatformError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const existing = yield* Effect.serviceOption(FileSystem.WatchBackend);
      if (Option.isSome(existing)) {
        return fs.watch(targetPath, options);
      }
      const platform = yield* HostProcess.Platform;
      if (platform !== "darwin") {
        return fs.watch(targetPath, options);
      }
      return fs
        .watch(targetPath, options)
        .pipe(Stream.provideService(FileSystem.WatchBackend, defaultDarwinBackend));
    }),
  );

/**
 * Provides a non-blocking polling `FileSystem.WatchBackend` on macOS so `FileSystem.watch`
 * never triggers libuv FSEvents `uv__fsevents_close` stalls. On Linux and Windows this
 * backend delegates back to Node's native `fs.watch`.
 */
export const layer: Layer.Layer<FileSystem.WatchBackend> = Layer.effect(
  FileSystem.WatchBackend,
  Effect.gen(function* () {
    const platform = yield* HostProcess.Platform;
    return platform === "darwin" ? defaultDarwinBackend : nativeWatchBackend;
  }),
);
