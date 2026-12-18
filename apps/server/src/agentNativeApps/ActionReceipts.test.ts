import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  type ActionReceipt,
  EnvironmentId,
  EventId,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ActionReceipts from "./ActionReceipts.ts";
import * as AgentNativeApps from "./AgentNativeApps.ts";

const environmentId = EnvironmentId.make("environment");
const target = { threadId: ThreadId.make("thread"), itemId: TurnItemId.make("call") };
const calendar = {
  app: "calendar",
  name: "Calendar",
  url: "https://calendar.example.invalid",
} as AgentNativeApps.AgentNativeAppEntry;
const moveBack = {
  label: "Updated 3 events",
  undo: { action: "update-events", args: { start: "09:00" } },
};
const ok: AgentNativeApps.GatedAppToolCallResult = { isError: false, text: "Moved back" };

/** One thread holding one app call, in the real event and projection stores. */
function harness(filename?: string) {
  const state = {
    entry: calendar,
    revision: "first",
    switchDuringCall: false,
    result: ok,
    calls: [] as Array<{ app: string; tool: string; args: unknown }>,
    callers: [] as Array<unknown>,
  };
  const layer = ActionReceipts.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        IdAllocator.layer,
        Layer.mock(AgentNativeApps.AgentNativeApps)({
          lastTools: () => undefined,
          list: () => [],
          findPane: () => undefined,
          markRead: () => false,
          trackHeld: () => false,
          find: (app) => (app === state.entry.app ? state.entry : undefined),
          storedConnection: () => Effect.succeedSome({} as never),
          currentConnectionRevision: (entry) =>
            Effect.succeedSome({ app: entry.app, revision: state.revision }),
          withCurrentConnection: (_entry, binding, read) =>
            binding.revision === state.revision
              ? Effect.flatMap(read({ mcpUrl: calendar.url, headers: {} }), (outcome) =>
                  binding.revision === state.revision
                    ? Effect.succeedSome(outcome)
                    : Effect.succeedNone,
                )
              : Effect.succeedNone,
          call: (entry, _connection, tool, args, caller) =>
            Effect.sync(() => {
              state.calls.push({ app: entry.app, tool, args });
              state.callers.push(caller);
              if (state.switchDuringCall) state.revision = "second";
              return state.result;
            }),
        }),
      ),
    ),
    Layer.provideMerge(EventSink.layer),
    Layer.provideMerge(
      Layer.merge(
        EventStore.layer,
        ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
      ),
    ),
    Layer.provideMerge(
      filename
        ? SqlitePersistence.layerFromPath(filename).pipe(Layer.provide(NodeServices.layer))
        : SqlitePersistence.layerMemory,
    ),
  );
  return { state, layer };
}

let showCount = 0;
const show = Effect.fn("show")(function* (receipt: ActionReceipt) {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  showCount += 1;
  const { threadId } = target;
  const providerInstanceId = ProviderInstanceId.make("codex");
  const item: OrchestrationV2TurnItem = {
    id: target.itemId,
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: now,
    type: "dynamic_tool",
    toolName: "mcp__t3-code__agent_native_app_call",
    input: {},
    output: { structuredContent: { status: "ok", receipt } },
  };
  yield* sink.write({
    events: [
      {
        id: EventId.make(`thread-created-${showCount}`),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          id: threadId,
          projectId: ProjectId.make("project"),
          title: "Calendar",
          createdBy: "user",
          creationSource: "web",
          providerInstanceId,
          modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          deletedAt: null,
          settledOverride: null,
          settledAt: null,
          snoozedUntil: null,
          snoozedAt: null,
          lastVisitedAt: null,
        },
      },
      {
        id: EventId.make(`item-${showCount}`),
        type: "turn-item.updated",
        threadId,
        occurredAt: now,
        payload: item,
      },
    ],
  });
});

/** What a client opening the thread afresh is sent. */
const undoneAfterReload = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const { projection } = yield* store.getThreadSnapshotWindow(target.threadId, { rowLimit: 10 });
  return projection.turnItems.map(
    (item) => item.type === "dynamic_tool" && item.receiptUndone === true,
  );
});

const undoFailure = (receipts: ActionReceipts.ActionReceipts["Service"]) =>
  receipts.undo(target, environmentId).pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

describe("ActionReceipts", () => {
  it.effect("runs the recorded action once and saves Undone on the call", () => {
    const { state, layer } = harness();
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      const receipt = yield* receipts.record(calendar, moveBack);
      assert.notInclude(JSON.stringify(receipt), "update-events");
      yield* show(receipt);
      const done = { app: "calendar", appUrl: calendar.url, action: "update-events" };
      assert.deepEqual(yield* receipts.undo(target, environmentId), done);
      assert.deepEqual(yield* receipts.undo(target, environmentId), done);
      assert.deepEqual(state.calls, [
        { app: "calendar", tool: "update-events", args: { start: "09:00" } },
      ]);
      assert.deepEqual(yield* undoneAfterReload, [true]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each(["completion", "all post-call writes"])(
    "does not repeat Undo after restart when SQLite rejects %s",
    (failure) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { state, layer } = harness(
          path.join(yield* fs.makeTempDirectoryScoped(), "statev2.sqlite"),
        );
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const receipts = yield* ActionReceipts.ActionReceipts;
          yield* show(yield* receipts.record(calendar, moveBack));
          if (failure === "completion")
            yield* sql`CREATE TRIGGER fail_save BEFORE UPDATE OF undone_at ON app_action_receipts
            BEGIN SELECT RAISE(ABORT, 'save failed'); END`;
          else
            yield* sql`CREATE TRIGGER fail_save BEFORE UPDATE ON app_action_receipts
            WHEN OLD.undo_state = 'Executing'
            BEGIN SELECT RAISE(ABORT, 'save failed'); END`;
          yield* undoFailure(receipts);
          assert.lengthOf(state.calls, 1);
        }).pipe(Effect.provide(layer));

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`DROP TRIGGER fail_save`;
          const restarted = yield* ActionReceipts.ActionReceipts;
          if (failure === "completion") yield* restarted.undo(target, environmentId);
          else yield* undoFailure(restarted);
          assert.lengthOf(state.calls, 1);
          assert.deepEqual(yield* undoneAfterReload, [failure === "completion"]);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("retries a failed turn update without repeating the app call", () => {
    const { state, layer } = harness();
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const receipts = yield* ActionReceipts.ActionReceipts;
      yield* show(yield* receipts.record(calendar, moveBack));
      yield* sql`CREATE TRIGGER fail_event BEFORE INSERT ON orchestration_events
        BEGIN SELECT RAISE(ABORT, 'delivery failed'); END`;
      yield* undoFailure(receipts);
      assert.lengthOf(state.calls, 1);
      assert.deepEqual(yield* undoneAfterReload, [false]);
      yield* sql`DROP TRIGGER fail_event`;
      yield* receipts.undo(target, environmentId);
      assert.deepEqual(yield* undoneAfterReload, [true]);
      assert.lengthOf(state.calls, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("returns the app's own error and can be tried again", () => {
    const { state, layer } = harness();
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      yield* show(yield* receipts.record(calendar, moveBack));
      state.result = { isError: true, text: "The event was deleted." };
      assert.equal(yield* undoFailure(receipts), "The event was deleted.");
      state.result = {
        isError: false,
        text: "",
        actionApproval: { id: "gate" as never, expiresAt: 1, arguments: {} },
      };
      assert.include(yield* undoFailure(receipts), "needs your approval");
      assert.deepEqual(yield* undoneAfterReload, [false]);
      state.result = ok;
      yield* receipts.undo(target, environmentId);
      assert.deepEqual(yield* undoneAfterReload, [true]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("does not repeat Undo if the connection changes during the call", () => {
    const { state, layer } = harness();
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      yield* show(yield* receipts.record(calendar, moveBack));
      state.switchDuringCall = true;
      assert.include(yield* undoFailure(receipts), "may have already completed");
      state.revision = "first";
      assert.include(yield* undoFailure(receipts), "may have already completed");
      assert.lengthOf(state.calls, 1);
      assert.deepEqual(yield* undoneAfterReload, [false]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("never calls an app the receipt was not recorded for", () => {
    const { state, layer } = harness();
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      const receipt = yield* receipts.record(calendar, moveBack);
      yield* show({ ...receipt, appId: "mail" });
      assert.include(yield* undoFailure(receipts), "can no longer be undone");
      yield* show({ ...receipt, undo: { id: "made-up" } });
      assert.include(yield* undoFailure(receipts), "can no longer be undone");
      yield* show(receipt);
      state.entry = { ...calendar, url: "https://other.example.invalid" };
      assert.include(yield* undoFailure(receipts), "no longer connected");
      state.entry = calendar;
      state.revision = "second";
      yield* undoFailure(receipts);
      assert.lengthOf(state.calls, 0);
    }).pipe(Effect.provide(layer));
  });

  it.effect("asks the agent instead when the inverse would reach other people or delete", () => {
    const { layer } = harness();
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      assert.deepEqual(
        yield* receipts.record(calendar, {
          label: "Created 1 event",
          undo: { action: "delete-event", args: { id: "1" } },
        }),
        {
          appId: "calendar",
          label: "Created 1 event",
          undo: { prompt: "Undo this change in Calendar: Created 1 event" },
        },
      );
    }).pipe(Effect.provide(layer));
  });
  it.effect("undoes in one tap the object this same write created, and only that", () => {
    const { state, layer } = harness();
    const removal = {
      label: "Created 1 event",
      undo: {
        action: "manage-event",
        args: { operation: "delete", eventId: "ev1", sendUpdates: "none" },
      },
    };
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      const prompt = { prompt: "Undo this change in Calendar: Created 1 event" };
      const created = { id: "ev1", callArgs: { title: "Focus" } };
      const receipt = yield* receipts.record(calendar, removal, created);
      assert.isTrue("id" in receipt.undo!);
      yield* show(receipt);
      yield* receipts.undo(target, environmentId);
      assert.deepEqual(
        state.callers.map(
          (caller) => (caller as never as { serverIssuedInverse?: boolean }).serverIssuedInverse,
        ),
        [true],
      );
      for (const other of [
        { id: undefined, callArgs: {} },
        { id: "other", callArgs: {} },
        { id: "ev1", callArgs: { eventId: "ev1" } },
      ])
        assert.deepEqual((yield* receipts.record(calendar, removal, other)).undo, prompt);
      assert.deepEqual((yield* receipts.record(calendar, removal)).undo, prompt);
      const notifying = {
        ...removal,
        undo: { ...removal.undo, args: { ...removal.undo.args, sendUpdates: "all" } },
      };
      assert.deepEqual((yield* receipts.record(calendar, notifying, created)).undo, prompt);
      const sending = {
        label: "Drafted a reply",
        undo: { action: "send-email", args: { id: "ev1" } },
      };
      assert.deepEqual((yield* receipts.record(calendar, sending, created)).undo, {
        prompt: "Undo this change in Calendar: Drafted a reply",
      });
    }).pipe(Effect.provide(layer));
  });
});
