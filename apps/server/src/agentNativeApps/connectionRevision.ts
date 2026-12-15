import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { AgentNativeAppConnection } from "./AgentNativeAppClient.ts";

const Revision = Schema.String.check(Schema.isUUID(4));
const StoredConnection = Schema.fromJsonString(
  Schema.Struct({
    mcpUrl: Schema.String,
    headers: Schema.Record(Schema.String, Schema.String),
    // Legacy connections remain readable internally but cannot establish continuity.
    revision: Schema.optionalKey(Revision),
  }),
);
export const decodeStoredConnection = Schema.decodeUnknownOption(StoredConnection);
const encode = Schema.encodeSync(StoredConnection);

// Only a new approval takes this path. Keep the revision in the same atomic write as the connection.
export const encodeNewConnection = Effect.fn("AgentNativeApps.encodeNewConnection")(function* (
  connection: AgentNativeAppConnection,
) {
  const random = yield* SecureRandom.SecureRandom;
  const revision = yield* random.uuidV4();
  return encode({ mcpUrl: connection.mcpUrl, headers: connection.headers, revision });
});

export interface ConnectionRevision {
  readonly app: string;
  readonly revision: string;
}

type Target = { readonly app: string; readonly mcpUrl: string };
type Load<Entry extends Target, E, R> = (
  entry: Entry,
) => Effect.Effect<Option.Option<typeof StoredConnection.Type>, E, R>;

// Load through the owning service's current catalog and epoch checks, never a cached connection.
export const currentConnectionRevision = Effect.fnUntraced(function* <Entry extends Target, E, R>(
  entry: Entry,
  load: Load<Entry, E, R>,
) {
  const saved = yield* load(entry);
  if (Option.isNone(saved) || saved.value.mcpUrl !== entry.mcpUrl || !saved.value.revision)
    return Option.none();
  return Option.some({ app: entry.app, revision: saved.value.revision });
});

// This only checks continuity. The caller must independently authorize the operation.
export const withCurrentConnection = Effect.fnUntraced(function* <
  Entry extends Target,
  A,
  E,
  R,
  E2,
  R2,
>(
  entry: Entry,
  expected: ConnectionRevision,
  load: Load<Entry, E, R>,
  read: (connection: AgentNativeAppConnection) => Effect.Effect<A, E2, R2>,
) {
  const { app, revision } = expected;
  if (app !== entry.app || !revision) return Option.none();
  const saved = yield* load(entry);
  if (
    Option.isNone(saved) ||
    saved.value.mcpUrl !== entry.mcpUrl ||
    saved.value.revision !== revision
  )
    return Option.none();
  const result = yield* Effect.result(read(saved.value));
  const after = yield* currentConnectionRevision(entry, load);
  if (Option.isNone(after) || after.value.app !== app || after.value.revision !== revision)
    return Option.none();
  return Option.some(yield* Effect.fromResult(result));
});
