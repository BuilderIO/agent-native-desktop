import { assert, describe, it } from "@effect/vitest";
import {
  type ActionReceipt,
  EnvironmentId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as EventSink from "../orchestration-v2/EventSink.ts";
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

/** One thread holding one app call, whose item is whatever the event sink last wrote. */
function harness() {
  const state = {
    item: null as OrchestrationV2TurnItem | null,
    entry: calendar,
    result: ok,
    calls: [] as Array<{ app: string; tool: string; args: unknown }>,
    events: [] as Array<OrchestrationV2DomainEvent>,
  };
  const layer = ActionReceipts.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        SqlitePersistence.layerMemory,
        IdAllocator.layer,
        Layer.mock(AgentNativeApps.AgentNativeApps)({
          lastTools: () => undefined,
          list: () => [],
          findPane: () => undefined,
          markRead: () => false,
          trackHeld: () => false,
          find: (app) => (app === state.entry.app ? state.entry : undefined),
          storedConnection: () => Effect.succeedSome({} as never),
          call: (entry, _connection, tool, args) =>
            Effect.sync(() => {
              state.calls.push({ app: entry.app, tool, args });
              return state.result;
            }),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getTurnItem: () => Effect.sync(() => state.item),
        }),
        Layer.mock(EventSink.EventSinkV2)({
          write: ({ events }) =>
            Effect.sync(() => {
              for (const event of events) {
                state.events.push(event);
                if (event.type === "turn-item.updated") state.item = event.payload;
              }
              return [];
            }),
        }),
      ),
    ),
  );
  const show = (receipt: ActionReceipt) => {
    state.item = {
      id: target.itemId,
      threadId: target.threadId,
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
      updatedAt: DateTime.makeUnsafe(0),
      type: "dynamic_tool",
      toolName: "mcp__t3-code__agent_native_app_call",
      input: {},
      output: { structuredContent: { status: "ok", receipt } },
    };
  };
  return { state, layer, show };
}

const undoFailure = (receipts: ActionReceipts.ActionReceipts["Service"]) =>
  receipts.undo(target, environmentId).pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

describe("ActionReceipts", () => {
  it.effect("runs the recorded action once and saves Undone on the call", () => {
    const { state, layer, show } = harness();
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      const receipt = yield* receipts.record(calendar, moveBack);
      assert.notInclude(JSON.stringify(receipt), "update-events");
      show(receipt);
      const done = { app: "calendar", appUrl: calendar.url, action: "update-events" };
      assert.deepEqual(yield* receipts.undo(target, environmentId), done);
      assert.deepEqual(yield* receipts.undo(target, environmentId), done);
      assert.deepEqual(state.calls, [
        { app: "calendar", tool: "update-events", args: { start: "09:00" } },
      ]);
      assert.lengthOf(state.events, 1);
      assert.isTrue(state.item?.type === "dynamic_tool" && state.item.receiptUndone);
    }).pipe(Effect.provide(layer));
  });

  it.effect("returns the app's own error and can be tried again", () => {
    const { state, layer, show } = harness();
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      show(yield* receipts.record(calendar, moveBack));
      state.result = { isError: true, text: "The event was deleted." };
      assert.equal(yield* undoFailure(receipts), "The event was deleted.");
      state.result = {
        isError: false,
        text: "",
        actionApproval: { id: "gate" as never, expiresAt: 1, arguments: {} },
      };
      assert.include(yield* undoFailure(receipts), "needs your approval");
      assert.lengthOf(state.events, 0);
      state.result = ok;
      yield* receipts.undo(target, environmentId);
      assert.lengthOf(state.events, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("never calls an app the receipt was not recorded for", () => {
    const { state, layer, show } = harness();
    return Effect.gen(function* () {
      const receipts = yield* ActionReceipts.ActionReceipts;
      const receipt = yield* receipts.record(calendar, moveBack);
      show({ ...receipt, appId: "mail" });
      assert.include(yield* undoFailure(receipts), "can no longer be undone");
      show({ ...receipt, undo: { id: "made-up" } });
      assert.include(yield* undoFailure(receipts), "can no longer be undone");
      show(receipt);
      state.entry = { ...calendar, url: "https://other.example.invalid" };
      assert.include(yield* undoFailure(receipts), "no longer connected");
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
});
