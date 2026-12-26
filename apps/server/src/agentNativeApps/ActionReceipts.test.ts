import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { type ActionReceipt } from "@t3tools/contracts/agentNativeApps";
import {
  EnvironmentId,
  EventId,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ActionReceipts from "./ActionReceipts.ts";
import * as AgentNativeApps from "./AgentNativeApps.ts";
import { AgentNativeAppError } from "./AgentNativeAppClient.ts";

const isAppError = Schema.is(AgentNativeAppError);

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
    connectionCurrent: true,
    switchDuringCall: false,
    result: ok,
    /** One entry per app call, taken in order before falling back to `result`. */
    replies: [] as Array<AgentNativeApps.GatedAppToolCallResult | AgentNativeAppError>,
    /** Each app call waits on the next gate, so a test decides when and in what order replies land. */
    gates: [] as Array<{ entered: Deferred.Deferred<void>; release: Deferred.Deferred<void> }>,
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
          isConnectionCurrent: () => Effect.sync(() => state.connectionCurrent),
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
            Effect.gen(function* () {
              state.calls.push({ app: entry.app, tool, args });
              state.callers.push(caller);
              const gate = state.gates.shift();
              if (gate) {
                yield* Deferred.succeed(gate.entered, undefined);
                yield* Deferred.await(gate.release);
              }
              if (state.switchDuringCall) state.revision = "second";
              const reply = state.replies.shift() ?? state.result;
              return isAppError(reply) ? yield* reply : reply;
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
    Layer.provideMerge(NodeCrypto.layer),
  );
  return { state, layer };
}

let showCount = 0;
const show = Effect.fn("show")(function* (receipt: ActionReceipt, itemId = target.itemId) {
  const sink = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  showCount += 1;
  const { threadId } = target;
  const providerInstanceId = ProviderInstanceId.make("codex");
  const item: OrchestrationV2TurnItem = {
    id: itemId,
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: showCount,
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
  if (itemId === target.itemId)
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
            lineage: {
              rootThreadId: threadId,
              parentThreadId: null,
              relationshipToParent: null,
            },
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
      ],
    });
  yield* sink.write({
    events: [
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

const other = { threadId: target.threadId, itemId: TurnItemId.make("call-2") };
/** Which items a freshly opened client shows as Undone, by item id. */
const undoneById = Effect.gen(function* () {
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const { projection } = yield* store.getThreadSnapshotWindow(target.threadId, { rowLimit: 10 });
  return Object.fromEntries(
    projection.turnItems.map((item) => [
      item.id,
      item.type === "dynamic_tool" && item.receiptUndone === true,
    ]),
  );
});

/** Hold the next app call open until the test releases it, so replies land in a chosen order. */
const hold = Effect.fn("hold")(function* (state: ReturnType<typeof harness>["state"]) {
  const gate = {
    entered: yield* Deferred.make<void>(),
    release: yield* Deferred.make<void>(),
  };
  state.gates.push(gate);
  return gate;
});

const sent = (state: ReturnType<typeof harness>["state"]) =>
  state.calls.map(({ tool, args }) => ({ tool, args }));

/** The invariant every schedule must keep: the recorded inverse ran exactly as many times as expected. */
const assertSent = (
  state: ReturnType<typeof harness>["state"],
  expected: ReadonlyArray<{ tool: string; args: unknown }>,
) => assert.deepEqual(sent(state), expected);

const harnessStateWith = (calls: ReadonlyArray<{ tool: string; args: unknown }>) =>
  ({ calls: calls.map((call) => ({ app: "calendar", ...call })) }) as ReturnType<
    typeof harness
  >["state"];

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

  it.effect("a second tap while the first Undo is in flight never reaches the app", () => {
    const { state, layer } = harness();
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      yield* show(yield* receipts.record(calendar, moveBack));
      const gate = yield* hold(state);
      const first = yield* Effect.forkChild(receipts.undo(target, environmentId));
      yield* Deferred.await(gate.entered);
      assert.include(yield* undoFailure(receipts), "may have already completed");
      assert.deepEqual(yield* undoneAfterReload, [false]);
      yield* Deferred.succeed(gate.release, undefined);
      yield* Fiber.join(first);
      assertSent(state, [{ tool: "update-events", args: { start: "09:00" } }]);
      assert.deepEqual(yield* undoneAfterReload, [true]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("two taps landing together run the inverse once", () => {
    const { state, layer } = harness();
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      yield* show(yield* receipts.record(calendar, moveBack));
      const gate = yield* hold(state);
      const taps = yield* Effect.forEach([0, 1], () =>
        Effect.forkChild(Effect.exit(receipts.undo(target, environmentId))),
      );
      yield* Deferred.await(gate.entered);
      yield* Deferred.succeed(gate.release, undefined);
      const exits = yield* Effect.forEach(taps, Fiber.join);
      assert.isTrue(exits.some((exit) => exit._tag === "Success"));
      assertSent(state, [{ tool: "update-events", args: { start: "09:00" } }]);
      assert.deepEqual(yield* undoneAfterReload, [true]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each([
    ["A then B", ["a", "b"]],
    ["B then A", ["b", "a"]],
  ] as const)(
    "two look-alike changes undo only their own document when replies land %s",
    ([, order]) => {
      const { state, layer } = harness();
      const edit = (doc: string) => ({
        label: "Edited 1 document",
        undo: { action: "update-doc", args: { id: doc, title: "Notes" } },
      });
      return Effect.gen(function* () {
        const receipts = yield* ActionReceipts.ActionReceipts;
        yield* show(yield* receipts.record(calendar, edit("doc-a")));
        yield* show(yield* receipts.record(calendar, edit("doc-b")), other.itemId);
        const gates = { a: yield* hold(state), b: yield* hold(state) };
        const a = yield* Effect.forkChild(receipts.undo(target, environmentId));
        yield* Deferred.await(gates.a.entered);
        const b = yield* Effect.forkChild(receipts.undo(other, environmentId));
        yield* Deferred.await(gates.b.entered);
        for (const doc of order) yield* Deferred.succeed(gates[doc].release, undefined);
        yield* Fiber.join(a);
        yield* Fiber.join(b);
        assertSent(state, [
          { tool: "update-doc", args: { id: "doc-a", title: "Notes" } },
          { tool: "update-doc", args: { id: "doc-b", title: "Notes" } },
        ]);
        assert.deepEqual(yield* undoneById, { call: true, "call-2": true });
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("leaves the other look-alike change untouched when one Undo is refused", () => {
    const { state, layer } = harness();
    const edit = (doc: string) => ({
      label: "Edited 1 document",
      undo: { action: "update-doc", args: { id: doc } },
    });
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      yield* show(yield* receipts.record(calendar, edit("doc-a")));
      yield* show(yield* receipts.record(calendar, edit("doc-b")), other.itemId);
      state.replies.push({ isError: true, text: "Document A is gone." });
      assert.equal(yield* undoFailure(receipts), "Document A is gone.");
      yield* receipts.undo(other, environmentId);
      assertSent(state, [
        { tool: "update-doc", args: { id: "doc-a" } },
        { tool: "update-doc", args: { id: "doc-b" } },
      ]);
      assert.deepEqual(yield* undoneById, { call: false, "call-2": true });
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "an account switch while Undo is in flight never repeats it or reaches the new account",
    () => {
      const { state, layer } = harness();
      return Effect.gen(function* () {
        const receipts = yield* ActionReceipts.ActionReceipts;
        yield* show(yield* receipts.record(calendar, moveBack));
        const gate = yield* hold(state);
        const first = yield* Effect.forkChild(Effect.flip(receipts.undo(target, environmentId)));
        yield* Deferred.await(gate.entered);
        state.revision = "second";
        yield* Deferred.succeed(gate.release, undefined);
        assert.include((yield* Fiber.join(first)).message, "may have already completed");
        state.revision = "first";
        assert.include(yield* undoFailure(receipts), "may have already completed");
        assertSent(state, [{ tool: "update-events", args: { start: "09:00" } }]);
        assert.deepEqual(yield* undoneAfterReload, [false]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "offers no Undo when the account changed after the write and before its receipt",
    () => {
      const { state, layer } = harness();
      return Effect.gen(function* () {
        const receipts = yield* ActionReceipts.ActionReceipts;
        const created = {
          id: undefined,
          callArgs: {},
          connection: { mcpUrl: calendar.url, headers: {} },
        };
        assert.isDefined((yield* receipts.record(calendar, moveBack, created)).undo);
        state.connectionCurrent = false;
        const stale = yield* receipts.record(calendar, moveBack, created);
        assert.deepEqual(stale, { appId: "calendar", label: "Updated 3 events" });
        assert.lengthOf(state.calls, 0);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "a reply lost after the effect is never repeated, but a refused send can be retried",
    () => {
      const { state, layer } = harness();
      return Effect.gen(function* () {
        const receipts = yield* ActionReceipts.ActionReceipts;
        yield* show(yield* receipts.record(calendar, moveBack));
        state.replies.push(
          new AgentNativeAppError({
            kind: "unavailable",
            message: "Timed out.",
            outcomeUnknown: true,
          }),
        );
        assert.include(yield* undoFailure(receipts), "may have already completed");
        assert.include(yield* undoFailure(receipts), "may have already completed");
        assertSent(state, [{ tool: "update-events", args: { start: "09:00" } }]);
        assert.deepEqual(yield* undoneAfterReload, [false]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("a send the app never received can be retried and runs once more", () => {
    const { state, layer } = harness();
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      yield* show(yield* receipts.record(calendar, moveBack));
      state.replies.push(new AgentNativeAppError({ kind: "unavailable", message: "Offline." }));
      assert.equal(yield* undoFailure(receipts), "Offline.");
      assert.deepEqual(yield* undoneAfterReload, [false]);
      yield* receipts.undo(target, environmentId);
      yield* receipts.undo(target, environmentId);
      assert.lengthOf(state.calls, 2);
      assert.deepEqual(yield* undoneAfterReload, [true]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "cancelling the chat while the app call is in flight still finishes and saves Undone once",
    () => {
      const { state, layer } = harness();
      return Effect.gen(function* () {
        const receipts = yield* ActionReceipts.ActionReceipts;
        yield* show(yield* receipts.record(calendar, moveBack));
        const gate = yield* hold(state);
        const first = yield* Effect.forkChild(receipts.undo(target, environmentId));
        yield* Deferred.await(gate.entered);
        first.interruptUnsafe();
        yield* Deferred.succeed(gate.release, undefined);
        yield* Fiber.await(first);
        assert.deepEqual(yield* undoneAfterReload, [true]);
        yield* receipts.undo(target, environmentId);
        assert.lengthOf(state.calls, 1);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "an edit to the chat item during Undo is not overwritten, and the retry does not repeat the app call",
    () => {
      const { state, layer } = harness();
      return Effect.gen(function* () {
        const receipts = yield* ActionReceipts.ActionReceipts;
        const sink = yield* EventSink.EventSinkV2;
        const store = yield* ProjectionStore.ProjectionStoreV2;
        yield* show(yield* receipts.record(calendar, moveBack));
        const gate = yield* hold(state);
        const first = yield* Effect.forkChild(Effect.flip(receipts.undo(target, environmentId)));
        yield* Deferred.await(gate.entered);
        const item = yield* store.getTurnItem(target);
        const now = yield* DateTime.now;
        yield* sink.write({
          events: [
            {
              id: EventId.make("intervening-edit"),
              type: "turn-item.updated",
              threadId: target.threadId,
              occurredAt: now,
              payload: { ...item!, title: "Edited while undoing", updatedAt: now },
            },
          ],
        });
        yield* Deferred.succeed(gate.release, undefined);
        assert.include((yield* Fiber.join(first)).message, "Choose Undo again");
        assert.deepEqual(yield* undoneAfterReload, [false]);
        yield* receipts.undo(target, environmentId);
        assertSent(state, [{ tool: "update-events", args: { start: "09:00" } }]);
        const after = yield* store.getTurnItem(target);
        assert.equal(after?.title, "Edited while undoing");
        assert.deepEqual(yield* undoneAfterReload, [true]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "an app review that never clears is not reported as Undone and can be tried again",
    () => {
      const { state, layer } = harness();
      return Effect.gen(function* () {
        const receipts = yield* ActionReceipts.ActionReceipts;
        yield* show(yield* receipts.record(calendar, moveBack));
        state.result = {
          isError: false,
          text: "",
          approval: { actionName: "update-events" },
        } as AgentNativeApps.GatedAppToolCallResult;
        assert.include(yield* undoFailure(receipts), "needs your approval");
        assert.lengthOf(state.calls, 1);
        assert.deepEqual(yield* undoneAfterReload, [false]);
        state.result = ok;
        yield* receipts.undo(target, environmentId);
        assert.lengthOf(state.calls, 2);
        assert.deepEqual(yield* undoneAfterReload, [true]);
      }).pipe(Effect.provide(layer));
    },
  );

  it("the call-log invariant rejects a perturbed run", () => {
    const expected = [{ tool: "update-doc", args: { id: "doc-b" } }];
    const doubled = harnessStateWith([...expected, ...expected]);
    const wrongDoc = harnessStateWith([{ tool: "update-doc", args: { id: "doc-a" } }]);
    assert.throws(() => assertSent(doubled, expected));
    assert.throws(() => assertSent(wrongDoc, expected));
    assertSent(harnessStateWith(expected), expected);
  });
});
