import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
  OrchestrationV2ProviderThread,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2StoredEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Broker from "../mcp/PreviewAutomationBroker.ts";
import * as Store from "../orchestration-v2/ProjectionStore.ts";
import * as Events from "../orchestration-v2/EventSink.ts";
import * as TurnGrants from "./TurnGrants.ts";

const app = {
  app: "calendar",
  name: "Calendar",
  profileId: "calendar",
  url: "https://apps.example/calendar",
  mcpUrl: "https://apps.example/calendar/mcp",
};
const invocation: McpInvocationScope = {
  environmentId: EnvironmentId.make("environment"),
  requestNamespace: "session",
  thread: {
    threadId: ThreadId.make("thread"),
    providerSessionId: "session",
    originatingRunId: RunId.make("turn-1"),
    providerInstanceId: ProviderInstanceId.make("provider"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["preview"]),
};
const forRun = (id: string): McpInvocationScope => ({
  ...invocation,
  thread: { ...invocation.thread!, originatingRunId: RunId.make(id) },
});
const unbound: McpInvocationScope = {
  ...invocation,
  thread: { ...invocation.thread!, originatingRunId: undefined },
};
const call = (
  callId = "call-1",
  args: unknown = { tool: "create", arguments: { a: 1, b: 2 } },
) => ({
  metadata: { callId, threadId: "native-thread" },
  arguments: args,
});
const decodeTurnItem = Schema.decodeSync(OrchestrationV2TurnItem);
const item = (callId = "call-1", runId = "turn-1", args = call().arguments) =>
  decodeTurnItem({
    id: `item-${callId}`,
    threadId: "thread",
    runId,
    nodeId: null,
    providerThreadId: "provider-thread",
    providerTurnId: null,
    nativeItemRef: { driver: "codex", nativeId: callId, strength: "strong" },
    parentItemId: null,
    ordinal: 1,
    title: null,
    startedAt: DateTime.makeUnsafe(0),
    completedAt: null,
    updatedAt: DateTime.makeUnsafe(0),
    type: "dynamic_tool",
    toolName: "t3-code.agent_native_app_call",
    input: args,
    status: "running",
  });
const decodeRun = Schema.decodeUnknownSync(OrchestrationV2Run);
const run = (id: string, status = "running") =>
  decodeRun({
    id,
    threadId: "thread",
    ordinal: 1,
    providerInstanceId: "provider",
    modelSelection: { instanceId: "provider", model: "test" },
    providerThreadId: null,
    userMessageId: `message-${id}`,
    rootNodeId: null,
    activeAttemptId: null,
    status,
    requestedAt: DateTime.makeUnsafe(0),
    startedAt: null,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  });
const decodeProviderThread = Schema.decodeEffect(OrchestrationV2ProviderThread);
const fixture = Effect.gen(function* () {
  let runs = [run("turn-1")];
  let items: Array<OrchestrationV2TurnItem> = [];
  const providerThreads = [
    yield* decodeProviderThread({
      id: "provider-thread",
      driver: "codex",
      providerInstanceId: "provider",
      nativeThreadRef: { driver: "codex", nativeId: "native-thread", strength: "strong" },
      providerSessionId: null,
      appThreadId: "thread",
      ownerNodeId: null,
      nativeConversationHeadRef: null,
      status: "active",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: DateTime.makeUnsafe(0),
      updatedAt: DateTime.makeUnsafe(0),
    }),
  ];
  let mints = 0;
  let mint: Effect.Effect<unknown> = Effect.succeed({ grantId: "grant-1" });
  const started = yield* Queue.unbounded<number>();
  const lifecycle = yield* Queue.unbounded<{
    stored: OrchestrationV2StoredEvent;
    processed: Deferred.Deferred<void>;
  }>();
  const observing = yield* Deferred.make<void>();
  const itemLifecycle = yield* Queue.unbounded<{
    stored: OrchestrationV2StoredEvent;
    processed: Deferred.Deferred<void>;
  }>();
  const context = yield* Layer.build(
    TurnGrants.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(Store.ProjectionStoreV2)({
            getThreadShell: () =>
              Effect.sync(() => {
                const active = runs.filter((run) =>
                  ["running", "waiting", "starting"].includes(run.status),
                );
                return liveThreadShell(invocation.thread!.threadId, {
                  activeRunId: active.length === 1 ? active[0]!.id : null,
                });
              }),
            getThreadRecords: (() =>
              Effect.sync(() => ({
                runs,
                turnItems: items,
                providerThreads,
              }))) as Store.ProjectionStoreV2["Service"]["getThreadRecords"],
          }),
          Layer.mock(Broker.PreviewAutomationBroker)({
            invoke: (() =>
              Effect.gen(function* () {
                yield* Queue.offer(started, ++mints);
                return yield* mint;
              })) as Broker.PreviewAutomationBroker["Service"]["invoke"],
          }),
          Layer.mock(Events.EventSinkV2)({
            latestSequence: () => Effect.succeed(0),
            stream: (input) =>
              Stream.fromQueue(
                input?.eventType === "turn-item.updated" ? itemLifecycle : lifecycle,
              ).pipe(
                Stream.onStart(
                  input?.eventType === "turn-item.updated"
                    ? Deferred.succeed(observing, undefined)
                    : Effect.void,
                ),
                Stream.flatMap(({ stored, processed }) =>
                  Stream.concat(
                    Stream.succeed(stored),
                    Stream.fromEffect(Deferred.succeed(processed, undefined)).pipe(Stream.drain),
                  ),
                ),
              ),
          }),
        ),
      ),
    ),
  );
  const prepare = (scope = invocation, entry = app, toolCall?: ReturnType<typeof call>) =>
    TurnGrants.TurnGrants.pipe(
      Effect.flatMap((service) => service.prepare(scope, entry, toolCall)),
      Effect.provide(context),
    );
  const get = (scope = invocation, entry = app, toolCall?: ReturnType<typeof call>) =>
    prepare(scope, entry, toolCall).pipe(
      Effect.flatMap((prepared) => prepared?.pipe(Effect.map((grant) => grant?.id)) ?? Effect.void),
    );
  return {
    prepare,
    get,
    started,
    lifecycle,
    itemLifecycle,
    observing,
    setItems: (value: typeof items) => {
      items = value;
    },
    get mints() {
      return mints;
    },
    setRuns: (value: typeof runs) => {
      runs = value;
    },
    setMint: (value: typeof mint) => {
      mint = value;
    },
  };
});

describe("per-turn app grants", () => {
  it.effect.each(["wrong tool", "completed", "duplicate", "missing metadata"])(
    "omits a grant for %s proof",
    (reason) =>
      Effect.gen(function* () {
        const f = yield* fixture;
        const recorded = item();
        f.setItems(
          reason === "duplicate"
            ? [recorded, { ...recorded, id: TurnItemId.make(recorded.id + "-duplicate") }]
            : [
                {
                  ...recorded,
                  ...(reason === "wrong tool" ? { toolName: "other.agent_native_app_call" } : {}),
                  ...(reason === "completed" ? { status: "completed" as const } : {}),
                },
              ],
        );
        expect(
          yield* f.get(
            unbound,
            app,
            reason === "missing metadata"
              ? { ...call(), metadata: { callId: "", threadId: "" } }
              : call(),
          ),
        ).toBeUndefined();
        expect(f.mints).toBe(0);
        f.setItems([recorded]);
        expect(yield* f.get(unbound, app, call())).toBe("grant-1");
      }).pipe(Effect.scoped),
  );

  it.effect("binds the provider call id to its active run and canonical arguments once", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.setItems([item()]);
      const proof = call("call-1", { arguments: { b: 2, a: 1 }, tool: "create" });
      const prepared = yield* f.prepare(unbound, app, proof);
      const grant = yield* prepared!;
      expect(grant?.id).toBe("grant-1");
      expect(yield* grant!.isValid).toBe(true);
      expect(yield* f.get(unbound, app, proof)).toBeUndefined();
      expect(f.mints).toBe(1);
      f.setRuns([run("turn-1", "interrupted"), run("turn-2")]);
      expect(yield* grant!.isValid).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("never lends a new run's grant to an old call with identical arguments", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.setRuns([run("turn-1", "interrupted"), run("turn-2")]);
      f.setItems([item("old"), item("new", "turn-2")]);
      expect(yield* f.get(unbound, app, call("new"))).toBe("grant-1");
      expect(yield* f.get(unbound, app, call("old"))).toBeUndefined();
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("matches identical concurrent calls to distinct provider items", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.setItems([item("one"), item("two")]);
      expect(
        yield* Effect.all(
          [
            f.get(unbound, app, call("one")),
            f.get(unbound, app, call("two")),
            f.get(unbound, app, call("one")),
          ],
          { concurrency: "unbounded" },
        ),
      ).toEqual(["grant-1", "grant-1", undefined]);
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("waits for a committed matching item, bounded at 500 ms", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const pending = yield* f.get(unbound, app, call()).pipe(Effect.forkChild);
      yield* Deferred.await(f.observing);
      const recorded = item();
      f.setItems([recorded]);
      const processed = yield* Deferred.make<void>();
      yield* Queue.offer(f.itemLifecycle, {
        stored: {
          sequence: 1,
          commandId: null,
          event: {
            id: EventId.make("item-started"),
            threadId: ThreadId.make("thread"),
            type: "turn-item.updated",
            occurredAt: DateTime.makeUnsafe(0),
            payload: recorded,
          },
        },
        processed,
      });
      expect(yield* Fiber.join(pending)).toBe("grant-1");
    }).pipe(Effect.scoped),
  );

  it.effect("omits grants without a matching item within the bound", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const pending = yield* f.get(unbound, app, call()).pipe(Effect.forkChild);
      yield* Deferred.await(f.observing);
      yield* TestClock.adjust("500 millis");
      expect(yield* Fiber.join(pending)).toBeUndefined();
      expect(f.mints).toBe(0);
      f.setItems([item("later")]);
      expect(yield* f.get(unbound, app, call("later"))).toBe("grant-1");
    }).pipe(Effect.scoped),
  );

  it.effect("rejects different arguments for an existing provider call id", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      f.setItems([item()]);
      expect(yield* f.get(unbound, app, call("call-1", { tool: "delete" }))).toBeUndefined();
      expect(f.mints).toBe(0);
      expect(yield* f.get(unbound, app, call())).toBe("grant-1");
    }).pipe(Effect.scoped),
  );

  it.effect("single-flights concurrent calls per turn and app", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const release = yield* Deferred.make<unknown>();
      f.setMint(Deferred.await(release));
      const calls = yield* Effect.all([f.get(), f.get()], { concurrency: "unbounded" }).pipe(
        Effect.forkChild,
      );
      yield* Queue.take(f.started);
      yield* Deferred.succeed(release, { grantId: "shared" });
      expect(yield* Fiber.join(calls)).toEqual(["shared", "shared"]);
      expect(yield* f.get()).toBe("shared");
      expect(f.mints).toBe(1);
      expect(
        yield* f.get(invocation, { ...app, app: "mail", url: "https://apps.example/mail" }),
      ).toBe("shared");
      expect(f.mints).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("fences an interrupted mint from a new overlapping turn", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const release = yield* Deferred.make<unknown>();
      f.setMint(Deferred.await(release));
      const oldPrepared = yield* f.prepare();
      const old = yield* f.get().pipe(Effect.forkChild);
      yield* Queue.take(f.started);
      f.setRuns([run("turn-1", "interrupted"), run("turn-2")]);
      f.setMint(Effect.succeed({ grantId: "grant-2" }));
      expect(yield* f.get(forRun("turn-2"))).toBe("grant-2");
      yield* Deferred.succeed(release, { grantId: "grant-1" });
      expect(yield* Fiber.join(old)).toBeUndefined();
      expect(yield* oldPrepared!).toBeUndefined();
      expect(yield* f.get(forRun("turn-2"))).toBe("grant-2");
      expect(f.mints).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("never authorizes unknown or late originating runs with the current run's grant", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const unknown = {
        ...invocation,
        thread: { ...invocation.thread!, originatingRunId: undefined },
      };
      expect(yield* f.get(unknown)).toBeUndefined();
      f.setRuns([run("turn-1", "interrupted"), run("turn-2")]);
      expect(yield* f.get()).toBeUndefined();
      expect(f.mints).toBe(0);
      expect(yield* f.get(forRun("turn-2"))).toBe("grant-1");
      expect(yield* f.get()).toBeUndefined();
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("drops a grant on the committed turn-end event before another call", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const prepared = yield* f.prepare();
      expect((yield* prepared!)?.id).toBe("grant-1");
      const processed = yield* Deferred.make<void>();
      f.setRuns([run("turn-1", "completed")]);
      yield* Queue.offer(f.lifecycle, {
        stored: {
          sequence: 1,
          commandId: null,
          event: {
            id: EventId.make("turn-completed"),
            threadId: invocation.thread!.threadId,
            type: "run.updated",
            occurredAt: DateTime.makeUnsafe(0),
            payload: run("turn-1", "completed"),
          },
        },
        processed,
      });
      yield* Deferred.await(processed);
      expect(yield* prepared!).toBeUndefined();
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "rechecks lifetime and active ownership on a resolved grant without minting again",
    () =>
      Effect.gen(function* () {
        const f = yield* fixture;
        const prepared = yield* f.prepare();
        const grant = yield* prepared!;
        expect(yield* grant!.isValid).toBe(true);
        yield* TestClock.adjust("9 minutes");
        expect(yield* grant!.isValid).toBe(false);
        expect(f.mints).toBe(1);
        const next = yield* f.prepare(forRun("turn-2"));
        expect(next).toBeUndefined();
        f.setRuns([run("turn-1", "interrupted"), run("turn-2")]);
        const nextPrepared = yield* f.prepare(forRun("turn-2"));
        const nextGrant = yield* nextPrepared!;
        expect(yield* nextGrant!.isValid).toBe(true);
        f.setRuns([run("turn-2", "interrupted"), run("turn-3")]);
        expect(yield* nextGrant!.isValid).toBe(false);
        expect(f.mints).toBe(2);
      }).pipe(Effect.scoped),
  );

  it.effect("expires at nine minutes without reminting in the same turn", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      expect(yield* f.get()).toBe("grant-1");
      yield* TestClock.adjust("9 minutes");
      expect(yield* f.get()).toBeUndefined();
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("falls back once for each refused, unavailable, or malformed mint", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      for (const result of [
        { code: "mint_refused", httpStatus: 403 },
        { code: "sign_in_required" },
        { code: "pane_not_available" },
        {},
        { grantId: "bad\nheader" },
        ...["☃", "a\u0000b", "a b", "a\tb", "\x7f", "x".repeat(513), " padded ", "a\n"].map(
          (grantId) => ({ grantId }),
        ),
      ]) {
        const scope = forRun(`turn-${f.mints}`);
        f.setRuns([run(`turn-${f.mints}`)]);
        f.setMint(Effect.succeed(result));
        expect(
          yield* Effect.all([f.get(scope), f.get(scope)], { concurrency: "unbounded" }),
        ).toEqual([undefined, undefined]);
        expect(yield* f.get(scope)).toBeUndefined();
      }
      expect(f.mints).toBe(13);
      f.setRuns([run("broker-failure")]);
      f.setMint(Effect.die("disconnected"));
      expect(yield* f.get(forRun("broker-failure"))).toBeUndefined();
      expect(yield* f.get(forRun("broker-failure"))).toBeUndefined();
      expect(f.mints).toBe(14);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the shared mint alive when its first waiter is interrupted", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const release = yield* Deferred.make<unknown>();
      f.setMint(Deferred.await(release));
      const first = yield* f.get().pipe(Effect.forkChild);
      yield* Queue.take(f.started);
      yield* Fiber.interrupt(first);
      yield* Deferred.succeed(release, { grantId: "shared" });
      expect(yield* f.get()).toBe("shared");
      expect(f.mints).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("refuses missing, ended, ambiguous, or preview-disabled turns", () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      expect(yield* f.get({ ...invocation, thread: undefined })).toBeUndefined();
      expect(yield* f.get({ ...invocation, capabilities: new Set() })).toBeUndefined();
      f.setRuns([]);
      expect(yield* f.get()).toBeUndefined();
      f.setRuns([run("completed", "completed")]);
      expect(yield* f.get()).toBeUndefined();
      f.setRuns([run("one"), run("two")]);
      expect(yield* f.get()).toBeUndefined();
      expect(f.mints).toBe(0);
    }).pipe(Effect.scoped),
  );
});
