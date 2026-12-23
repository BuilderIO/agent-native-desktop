/**
 * Follow-up signals waiting for their random send time, kept on disk so quitting the app does not
 * lose them. A file holds only what the event itself sends: its one-off ID, the UTC day and its
 * closed-list fields. Its name is random and its modification time is set to that day.
 *
 * The files are a few hundred bytes and there are at most `limit` of them, so they are read and
 * written synchronously: a save is on disk before `record` returns, and a removal before the send.
 *
 * @module WaitingSignals
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Saved signals this old are deleted unsent. */
export const MAX_AGE_MS = 7 * 24 * 60 * 60_000;
// A signal is a few hundred bytes; anything larger is not one of ours.
const MAX_FILE_BYTES = 4_096;
const SUFFIX = ".json";
const TEMP_PREFIX = ".tmp-";

const SavedSignal = Schema.Struct({
  uuid: Schema.String.check(Schema.isUUID(4)),
  day: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)),
  properties: Schema.Record(
    Schema.String,
    Schema.Union([Schema.String, Schema.Number, Schema.Boolean]),
  ),
});
export type SavedSignal = typeof SavedSignal.Type;
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(SavedSignal));

export interface Waiting {
  readonly name: string;
  readonly signal: SavedSignal;
}

const dayStart = (day: string) => Date.parse(`${day}T00:00:00.000Z`);

export const make = (options: {
  readonly dir: string;
  readonly limit: number;
  readonly randomName: Effect.Effect<string, unknown>;
}) => {
  const { dir, limit } = options;
  const pathOf = (name: string) => NodePath.join(dir, name);

  // Flushes the directory entry, so a removal or a new name survives a crash. Windows cannot
  // open a directory; there the rename or removal itself is all there is.
  const syncDir = () => {
    try {
      const fd = NodeFS.openSync(dir, "r");
      try {
        NodeFS.fsyncSync(fd);
      } finally {
        NodeFS.closeSync(fd);
      }
    } catch {}
  };

  const read = (name: string): Option.Option<SavedSignal> => {
    const fd = NodeFS.openSync(pathOf(name), "r");
    try {
      const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
      const size = NodeFS.readSync(fd, buffer, 0, buffer.length, 0);
      return size > MAX_FILE_BYTES
        ? Option.none()
        : decode(buffer.subarray(0, size).toString("utf8"));
    } finally {
      NodeFS.closeSync(fd);
    }
  };

  return {
    /** Saves one signal; returns its file name, or undefined when it could not be saved. */
    save: (signal: {
      readonly uuid: string;
      readonly day: string;
      readonly properties: Readonly<Record<string, unknown>>;
    }) =>
      Effect.flatMap(options.randomName, (id) =>
        Effect.sync(() => {
          const json = JSON.stringify({
            uuid: signal.uuid,
            day: signal.day,
            properties: signal.properties,
          });
          // Only what reads back as a signal is written.
          if (json.length > MAX_FILE_BYTES || Option.isNone(decode(json))) return undefined;
          const name = `${id}${SUFFIX}`;
          const temp = pathOf(`${TEMP_PREFIX}${id}`);
          try {
            NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
            const fd = NodeFS.openSync(temp, "wx", 0o600);
            try {
              NodeFS.writeSync(fd, json);
              NodeFS.fsyncSync(fd);
            } finally {
              NodeFS.closeSync(fd);
            }
            const day = dayStart(signal.day) / 1000;
            NodeFS.utimesSync(temp, day, day);
            NodeFS.renameSync(temp, pathOf(name));
            syncDir();
            return name;
          } catch {
            NodeFS.rmSync(temp, { force: true });
            return undefined;
          }
        }),
      ).pipe(Effect.catchCause(() => Effect.succeed(undefined))),

    /**
     * Reads at most `limit` valid signals, each no larger than a signal can be, and deletes
     * damaged, repeated, extra and expired files and leftovers of an interrupted save. Never fails.
     */
    load: (now: number) =>
      Effect.sync((): ReadonlyArray<Waiting> => {
        let entries: ReadonlyArray<NodeFS.Dirent>;
        try {
          entries = NodeFS.readdirSync(dir, { withFileTypes: true });
        } catch {
          return [];
        }
        const kept: Array<Waiting> = [];
        const ids = new Set<string>();
        for (const entry of entries) {
          const { name } = entry;
          try {
            // Only regular files are opened, so a pipe or a device cannot hold up the start.
            const signal =
              entry.isFile() && name.endsWith(SUFFIX) && kept.length < limit
                ? read(name)
                : Option.none();
            if (
              Option.isSome(signal) &&
              !ids.has(signal.value.uuid) &&
              now - dayStart(signal.value.day) < MAX_AGE_MS
            ) {
              ids.add(signal.value.uuid);
              kept.push({ name, signal: signal.value });
              continue;
            }
          } catch {}
          try {
            NodeFS.rmSync(pathOf(name), { force: true, recursive: true });
          } catch {}
        }
        syncDir();
        return kept;
      }).pipe(Effect.orElseSucceed((): ReadonlyArray<Waiting> => [])),

    /**
     * Removes a saved signal for good before it is sent. False when it is already gone (another
     * server took it, or usage data was turned off) or could not be removed: then it is not sent.
     */
    take: (name: string) =>
      Effect.sync(() => {
        try {
          NodeFS.unlinkSync(pathOf(name));
        } catch {
          return false;
        }
        syncDir();
        return true;
      }),

    /** Deletes every saved signal. */
    clear: Effect.sync(() => {
      try {
        NodeFS.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }),
  };
};
