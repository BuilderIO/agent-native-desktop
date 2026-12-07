import {
  ActionReceipt,
  ActionReceiptUndoError,
  type ActionReceiptUndoInput,
  type ActionReceiptUndoResult,
  type AppActionReceipt,
  type EnvironmentId,
} from "@t3tools/contracts";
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
import { appActionAsksThePerson } from "./appActionApproval.ts";

const REVIEW_RETRIES = 3;
const REVIEW_RETRY_DELAY = Duration.millis(1200);
const ERROR_TEXT_MAX = 300;

const ArgsJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const encodeArgs = Schema.encodeEffect(ArgsJson);
const decodeArgs = Schema.decodeEffect(ArgsJson);

interface StoredReceipt {
  readonly id: string;
  readonly app: string;
  readonly app_url: string;
  readonly action: string;
  readonly args_json: string;
  readonly undone_at: string | null;
}

export class ActionReceipts extends Context.Service<
  ActionReceipts,
  {
    /** The receipt a chat may carry. The inverse call stays here, and the chat gets only its id. */
    readonly record: (
      entry: AgentNativeApps.AgentNativeAppEntry,
      receipt: AppActionReceipt,
    ) => Effect.Effect<ActionReceipt>;
    /**
     * Runs a recorded inverse call. It succeeds only when the app reported success.
     * Inverse actions must be idempotent: if `undone_at` is not saved after one succeeds, a second tap runs it again.
     */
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
  const running = new Set<string>();

  const record = Effect.fn("ActionReceipts.record")(function* (
    entry: AgentNativeApps.AgentNativeAppEntry,
    { label, undo }: AppActionReceipt,
  ) {
    const base = { appId: entry.app, label };
    if (undo === undefined) return base;
    if ("prompt" in undo) return { ...base, undo };
    const args = undo.args ?? {};
    // A result can quote text someone else wrote, so one tap never sends, deletes or invites.
    if (appActionAsksThePerson(undo.action, args))
      return { ...base, undo: { prompt: `Undo this change in ${entry.name}: ${label}` } };
    return yield* encodeArgs(args).pipe(
      Effect.flatMap(
        (json) => sql<{ readonly id: string }>`
          INSERT INTO app_action_receipts (id, app, app_url, action, args_json)
          VALUES (lower(hex(randomblob(16))), ${entry.app}, ${entry.url}, ${undo.action}, ${json})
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
    const connection = yield* apps
      .storedConnection(entry)
      .pipe(Effect.mapError((error) => refuse(error.message)));
    if (Option.isNone(connection))
      return yield* refuse(`Connect ${entry.name} again, then choose Undo.`);
    const args = yield* decodeArgs(stored.args_json).pipe(Effect.orDie);
    const call = apps
      .call(entry, connection.value, stored.action, args, {
        environmentId,
        threadId,
        requestNamespace: `undo:${stored.id}`,
        providerInstanceId: undefined,
      })
      .pipe(
        Effect.mapError((error) =>
          refuse(
            error.outcomeUnknown === true
              ? `${error.message} The undo may still have completed. Check ${entry.name} before trying again.`
              : error.message,
          ),
        ),
      );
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

  /** The undo already happened, so failing to note it must not ask the person to run it again. */
  const noted = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.catch((error) => Effect.logWarning("app action undo was not saved", { error })),
    );

  const undo = Effect.fn("ActionReceipts.undo")(
    function* (input: ActionReceiptUndoInput, environmentId: EnvironmentId) {
      const item = yield* store.getTurnItem(input);
      const receipt =
        item?.type === "dynamic_tool" ? compactDynamicToolOutput(item.output)?.receipt : undefined;
      const id = receipt?.undo !== undefined && "id" in receipt.undo ? receipt.undo.id : undefined;
      if (item?.type !== "dynamic_tool" || id === undefined)
        return yield* refuse("This change can no longer be undone from here.");
      if (running.has(id)) return yield* refuse("This undo is already running.");
      running.add(id);
      return yield* Effect.gen(function* () {
        const [stored] =
          yield* sql<StoredReceipt>`SELECT * FROM app_action_receipts WHERE id = ${id}`;
        if (stored === undefined || stored.app !== receipt?.appId)
          return yield* refuse("This change can no longer be undone from here.");
        const now = yield* DateTime.now;
        if (stored.undone_at === null) {
          yield* run(stored, input, environmentId);
          yield* noted(
            sql`UPDATE app_action_receipts SET undone_at = ${DateTime.formatIso(now)}
              WHERE id = ${id}`,
          );
        }
        if (item.receiptUndone !== true)
          yield* noted(
            ids.allocate.event({ threadId: item.threadId }).pipe(
              Effect.flatMap((eventId) =>
                events.write({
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
                }),
              ),
            ),
          );
        return { app: stored.app, appUrl: stored.app_url, action: stored.action };
      }).pipe(
        Effect.ensuring(Effect.sync(() => running.delete(id))),
        // A closed window must not cut off the call between the app's answer and the saved state.
        Effect.uninterruptible,
      );
    },
    Effect.catchIf(
      (error) => error._tag !== "ActionReceiptUndoError",
      () => Effect.fail(refuse("Could not read this undo. Nothing was changed.")),
    ),
  );

  return ActionReceipts.of({ record, undo });
});

export const layer = Layer.effect(ActionReceipts, make);
