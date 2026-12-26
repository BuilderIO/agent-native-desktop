import {
  ActionReceipt,
  ActionReceiptUndoError,
  type ActionReceiptUndoInput,
  type ActionReceiptUndoResult,
  type AppActionReceipt,
} from "@t3tools/contracts/agentNativeApps";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as AgentNativeApps from "./AgentNativeApps.ts";
import { AgentNativeAppError, type AgentNativeAppConnection } from "./AgentNativeAppClient.ts";
import { appActionAsksThePerson } from "./appActionApproval.ts";

const REVIEW_RETRIES = 3;
const REVIEW_RETRY_DELAY = Duration.millis(1200);
const ERROR_TEXT_MAX = 300;

const REMOVAL_WORDS = new Set(["delete", "remove", "cancel", "trash"]);
const NOTIFYING_KEY = /notif|update|invit|attendee|guest|recipient|mention|message/i;

/** What a write returned and was called with, so an Undo can be matched to the object it created. */
export interface CreatedByWrite {
  readonly id: string | undefined;
  readonly callArgs: unknown;
  readonly connection?: AgentNativeAppConnection;
}

const verbWords = (text: string): ReadonlyArray<string> =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word.length > 0);

/**
 * True for a plain removal of the object this same write created. Nobody else wrote that object yet,
 * so the app's own inverse is safe on one tap: it cannot delete anything older, send, or invite.
 */
const removesWhatThisWriteCreated = (
  action: string,
  args: Readonly<Record<string, unknown>>,
  created: CreatedByWrite | undefined,
): boolean => {
  const id = created?.id;
  if (id === undefined || id.length === 0) return false;
  if ((JSON.stringify(created?.callArgs ?? null) ?? "").includes(id)) return false;
  const entries = Object.entries(args);
  if (!entries.some(([, value]) => value === id)) return false;
  const verbs = [
    ...verbWords(action),
    ...entries.flatMap(([, value]) => (typeof value === "string" ? verbWords(value) : [])),
  ];
  if (!verbs.some((word) => REMOVAL_WORDS.has(word))) return false;
  return entries.every(
    ([key, value]) =>
      (typeof value === "string" || typeof value === "number" || typeof value === "boolean") &&
      (!NOTIFYING_KEY.test(key) || value === false || value === "none"),
  );
};

const ArgsJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const encodeArgs = Schema.encodeEffect(ArgsJson);
const decodeArgs = Schema.decodeEffect(ArgsJson);

interface StoredReceipt {
  readonly id: string;
  readonly app: string;
  readonly app_url: string;
  readonly connection_revision: string | null;
  readonly action: string;
  readonly args_json: string;
  readonly undo_state: "Ready" | "Executing" | "Unknown" | "Applied" | "Published";
  readonly operation_id: string | null;
  readonly confirmed_at: string | null;
}

export class ActionReceipts extends Context.Service<
  ActionReceipts,
  {
    /** The receipt a chat may carry. The inverse call stays here, and the chat gets only its id. */
    readonly record: (
      entry: AgentNativeApps.AgentNativeAppEntry,
      receipt: AppActionReceipt,
      created?: CreatedByWrite,
    ) => Effect.Effect<ActionReceipt>;
    readonly undo: (
      input: ActionReceiptUndoInput,
      environmentId: EnvironmentId,
    ) => Effect.Effect<ActionReceiptUndoResult, ActionReceiptUndoError>;
  }
>()("t3/agentNativeApps/ActionReceipts") {}

const refuse = (message: string) => new ActionReceiptUndoError({ message });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const apps = yield* AgentNativeApps.AgentNativeApps;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const events = yield* EventSink.EventSinkV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const ensureJournal = yield* Effect.cachedWithTTL(
    sql.withTransaction(
      Effect.gen(function* () {
        const columns = yield* sql<{ name: string }>`PRAGMA table_info(app_action_receipts)`;
        if (!columns.some(({ name }) => name === "connection_revision"))
          yield* sql`ALTER TABLE app_action_receipts ADD COLUMN connection_revision TEXT`;
        if (columns.some(({ name }) => name === "undo_state")) return;
        yield* sql`ALTER TABLE app_action_receipts ADD COLUMN undo_state TEXT NOT NULL DEFAULT 'Ready'`;
        yield* sql`ALTER TABLE app_action_receipts ADD COLUMN operation_id TEXT`;
        yield* sql`ALTER TABLE app_action_receipts ADD COLUMN confirmed_at TEXT`;
        yield* sql`UPDATE app_action_receipts SET undo_state = 'Applied' WHERE undone_at IS NOT NULL`;
      }),
    ),
    (exit) => (exit._tag === "Success" ? Duration.infinity : 0),
  );

  const record = Effect.fn("ActionReceipts.record")(function* (
    entry: AgentNativeApps.AgentNativeAppEntry,
    { label, undo }: AppActionReceipt,
    created?: CreatedByWrite,
  ) {
    const base = { appId: entry.app, label };
    if (undo === undefined) return base;
    if ("prompt" in undo) return { ...base, undo };
    const args = undo.args ?? {};
    // A result can quote text someone else wrote, so one tap never sends, deletes or invites,
    // except to take back the object this very write created.
    if (
      appActionAsksThePerson(undo.action, args) &&
      !removesWhatThisWriteCreated(undo.action, args, created)
    )
      return { ...base, undo: { prompt: `Undo this change in ${entry.name}: ${label}` } };
    const binding = yield* apps
      .currentConnectionRevision(entry)
      .pipe(Effect.orElseSucceed(Option.none));
    if (
      Option.isNone(binding) ||
      (created?.connection && !(yield* apps.isConnectionCurrent(entry, created.connection)))
    )
      return base;
    return yield* ensureJournal.pipe(
      Effect.andThen(encodeArgs(args)),
      Effect.flatMap(
        (json) => sql<{ readonly id: string }>`
          INSERT INTO app_action_receipts (id, app, app_url, action, args_json, connection_revision)
          VALUES (lower(hex(randomblob(16))), ${entry.app}, ${entry.url}, ${undo.action}, ${json}, ${binding.value.revision})
          RETURNING id`,
      ),
      Effect.map(([row]) => ({
        ...base,
        undo: { id: row!.id, ...(undo.label === undefined ? {} : { label: undo.label }) },
      })),
      // The change itself landed, so the receipt still shows, without an Undo that cannot run.
      Effect.catch((cause) =>
        Effect.logWarning("app action receipt was not recorded", { app: entry.app, cause }).pipe(
          Effect.as(base),
        ),
      ),
    );
  });

  const run = Effect.fn("ActionReceipts.run")(function* (
    stored: StoredReceipt,
    { threadId }: ActionReceiptUndoInput,
    environmentId: EnvironmentId,
  ) {
    const entry = apps.find(stored.app);
    if (entry === undefined || entry.url !== stored.app_url)
      return yield* refuse("The app this change was made in is no longer connected here.");
    const revision = stored.connection_revision;
    if (!revision) return yield* refuse("The original app connection cannot be verified.");
    const args = yield* decodeArgs(stored.args_json).pipe(Effect.orDie);
    const call = Effect.gen(function* () {
      let dispatched = false;
      const outcome = yield* apps
        .withCurrentConnection(entry, { app: stored.app, revision }, (connection) => {
          dispatched = true;
          return Effect.result(
            apps.call(entry, connection, stored.action, args, {
              environmentId,
              threadId,
              requestNamespace: `undo:${stored.id}`,
              providerInstanceId: undefined,
              serverIssuedInverse: true,
            }),
          );
        })
        .pipe(
          Effect.mapError((error) =>
            dispatched
              ? new AgentNativeAppError({
                  kind: "unavailable",
                  message: error.message,
                  outcomeUnknown: true,
                })
              : error,
          ),
        );
      if (Option.isSome(outcome)) return yield* Effect.fromResult(outcome.value);
      return yield* new AgentNativeAppError({
        kind: "unavailable",
        outcomeUnknown: dispatched,
        message: "The original app connection changed. Check the app before undoing.",
      });
    });
    let result = yield* call;
    // The chat clears this review with the person's own session, so give that a moment to land.
    for (
      let attempt = 0;
      attempt < REVIEW_RETRIES && result.approval !== undefined && result.preCleared === true;
      attempt++
    ) {
      yield* Effect.sleep(REVIEW_RETRY_DELAY);
      result = yield* call;
    }
    if (result.actionApproval !== undefined || result.approval !== undefined)
      return yield* refuse(
        `${entry.name} needs your approval for this. Approve it in this chat, then choose Undo again.`,
      );
    if (result.isError)
      return yield* refuse(
        result.text.trim().slice(0, ERROR_TEXT_MAX) || `${entry.name} could not undo this.`,
      );
  });

  const uncertain = "Undo may have already completed. Check the app before making another change.";
  const refresh = "Undone in the app. Choose Undo again to update this chat.";

  const apply = Effect.fn("ActionReceipts.apply")(function* (
    stored: StoredReceipt,
    input: ActionReceiptUndoInput,
    environmentId: EnvironmentId,
  ) {
    const { id, undo_state: state } = stored;
    if (state === "Published" || state === "Applied") return;
    let operationId = stored.operation_id;
    if (state === "Ready") {
      const [claim] = yield* sql<{ operation_id: string }>`
        UPDATE app_action_receipts SET undo_state = 'Executing', operation_id = lower(hex(randomblob(16)))
        WHERE id = ${id} AND undo_state = 'Ready' AND undone_at IS NULL
        RETURNING operation_id`;
      if (!claim) return yield* refuse("This undo is already running.");
      operationId = claim.operation_id;
      const result = yield* Effect.result(run(stored, input, environmentId));
      if (result._tag === "Failure") {
        const error = result.failure;
        const unknown = error._tag === "AgentNativeAppError" && error.outcomeUnknown === true;
        yield* sql`UPDATE app_action_receipts SET undo_state = ${unknown ? "Unknown" : "Ready"},
          operation_id = ${unknown ? operationId : null}
          WHERE id = ${id} AND operation_id = ${operationId} AND undo_state = 'Executing'`;
        return yield* refuse(unknown ? uncertain : error.message);
      }
    } else if (state !== "Unknown" || !stored.confirmed_at || !operationId) {
      return yield* refuse(uncertain);
    }

    const at = stored.confirmed_at ?? DateTime.formatIso(yield* DateTime.now);
    const saved = yield* Effect.result(sql`UPDATE app_action_receipts
      SET undo_state = 'Applied', undone_at = ${at}, confirmed_at = NULL
      WHERE id = ${id} AND operation_id = ${operationId} AND undo_state IN ('Executing', 'Unknown')
      RETURNING id`);
    if (saved._tag === "Failure") {
      // If even this write fails, Executing still prevents another dispatch after restart.
      yield* sql`UPDATE app_action_receipts SET undo_state = 'Unknown', confirmed_at = ${at}
        WHERE id = ${id} AND operation_id = ${operationId} AND undo_state = 'Executing'`.pipe(
        Effect.mapError(() => refuse(uncertain)),
      );
      return yield* refuse(refresh);
    }
    if (!saved.success.length) return yield* refuse(refresh);
  });

  const undo = Effect.fn("ActionReceipts.undo")(
    function* (input: ActionReceiptUndoInput, environmentId: EnvironmentId) {
      const item = yield* store.getTurnItem(input);
      const receipt =
        item?.type === "dynamic_tool" ? compactDynamicToolOutput(item.output)?.receipt : undefined;
      const id = receipt?.undo !== undefined && "id" in receipt.undo ? receipt.undo.id : undefined;
      if (item?.type !== "dynamic_tool" || id === undefined)
        return yield* refuse("This change can no longer be undone from here.");
      yield* ensureJournal;
      const [stored] =
        yield* sql<StoredReceipt>`SELECT * FROM app_action_receipts WHERE id = ${id}`;
      if (stored === undefined || stored.app !== receipt?.appId)
        return yield* refuse("This change can no longer be undone from here.");

      if (item.receiptUndone !== true) {
        yield* apply(stored, input, environmentId);
        const now = yield* DateTime.now;
        const eventId = yield* ids.allocate.event({ threadId: item.threadId });
        const { committed } = yield* events
          .writeIfTurnItemUnchanged({
            expected: item,
            events: [
              {
                id: eventId,
                type: "turn-item.updated",
                threadId: item.threadId,
                ...(item.runId === null ? {} : { runId: item.runId }),
                ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
                occurredAt: now,
                payload: { ...item, receiptUndone: true, updatedAt: now },
              },
            ],
          })
          .pipe(Effect.mapError(() => refuse(refresh)));
        if (!committed) return yield* refuse(refresh);
      }
      // Older servers could publish the turn even when the receipt update failed.
      if (stored.undo_state !== "Published")
        yield* sql`UPDATE app_action_receipts SET undo_state = 'Published',
          undone_at = coalesce(undone_at, ${DateTime.formatIso(item.updatedAt)}), confirmed_at = NULL
          WHERE id = ${id}`.pipe(Effect.mapError(() => refuse(refresh)));
      return { app: stored.app, appUrl: stored.app_url, action: stored.action };
    },
    Effect.uninterruptible,
    Effect.catchIf(
      (error) => error._tag !== "ActionReceiptUndoError",
      () => Effect.fail(refuse("Could not check the status of this undo. Try again.")),
    ),
  );

  return ActionReceipts.of({ record, undo });
});

export const layer = Layer.effect(ActionReceipts, make);
