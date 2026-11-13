import { WorkspaceAppTurnGrantResult, type RunId, type ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import type { AgentNativeAppEntry } from "./AgentNativeApps.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";

const LIFETIME_MS = 9 * 60_000;
const MAX_ENTRIES = 1000;
const active = (status: string) =>
  status === "running" || status === "waiting" || status === "starting";
const decode = Schema.decodeUnknownOption(WorkspaceAppTurnGrantResult);
const encodeKey = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

export interface TurnGrant {
  readonly id: string;
  readonly isValid: Effect.Effect<boolean>;
}

export class TurnGrants extends Context.Service<
  TurnGrants,
  {
    readonly prepare: (
      invocation: McpInvocationScope,
      entry: AgentNativeAppEntry,
    ) => Effect.Effect<Effect.Effect<TurnGrant | undefined> | undefined>;
  }
>()("t3/agentNativeApps/TurnGrants") {}

interface Entry {
  readonly threadId: ThreadId;
  readonly turnId: RunId;
  readonly ready: Deferred.Deferred<void>;
  readonly expiresAt: number;
  closed: boolean;
  grantId?: string;
}

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const events = yield* EventSink.EventSinkV2;
  const entries = new Map<string, Entry>();
  let available = true;
  const close = (entry: Entry) => {
    entry.closed = true;
    delete entry.grantId;
  };
  const clear = () => {
    available = false;
    entries.forEach(close);
    entries.clear();
  };
  yield* Effect.addFinalizer(() => Effect.sync(clear));
  const afterSequence = yield* events.latestSequence().pipe(Effect.orElseSucceed(() => undefined));
  if (afterSequence === undefined) available = false;
  else
    yield* events.stream({ afterSequence, eventType: "run.updated" }).pipe(
      Stream.runForEach(({ event }) =>
        Effect.sync(() => {
          if (event.type !== "run.updated" || active(event.payload.status)) return;
          for (const [key, entry] of entries) {
            if (entry.threadId === event.threadId && entry.turnId === event.payload.id) {
              close(entry);
              entries.delete(key);
            }
          }
        }),
      ),
      Effect.catchCause(() => Effect.sync(clear)),
      Effect.interruptible,
      Effect.forkIn(scope),
    );

  const currentTurn = Effect.fn("TurnGrants.currentTurn")(function* (
    invocation: McpInvocationScope,
  ) {
    const originatingRunId = invocation.thread?.originatingRunId;
    if (
      !originatingRunId ||
      !invocation.thread ||
      !invocation.capabilities.has("preview") ||
      !available
    )
      return;
    const shell = yield* store
      .getThreadShell(invocation.thread.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell?.activeRunId !== originatingRunId) return;
    const records = yield* store
      .getThreadRecords(invocation.thread.threadId, ["runs"], { runIds: [originatingRunId] })
      .pipe(Effect.orElseSucceed(() => undefined));
    const runs = records?.runs.filter(
      (run) =>
        run.id === originatingRunId &&
        run.threadId === invocation.thread?.threadId &&
        run.providerInstanceId === invocation.thread?.providerInstanceId &&
        active(run.status),
    );
    const currentShell = yield* store
      .getThreadShell(invocation.thread.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    return currentShell?.activeRunId === originatingRunId && runs?.length === 1
      ? originatingRunId
      : undefined;
  });

  const isValid = Effect.fn("TurnGrants.isValid")(function* (
    invocation: McpInvocationScope,
    entry: Entry,
  ) {
    if (
      (yield* currentTurn(invocation)) !== entry.turnId ||
      (yield* Clock.currentTimeMillis) >= entry.expiresAt
    )
      close(entry);
    return !entry.closed && entry.grantId !== undefined;
  });

  const prepare = Effect.fn("TurnGrants.prepare")(function* (
    invocation: McpInvocationScope,
    app: AgentNativeAppEntry,
  ) {
    const turnId = yield* currentTurn(invocation);
    if (!turnId || !invocation.thread) return;
    const threadId = invocation.thread.threadId;
    const paneScope = { ...invocation, thread: invocation.thread };
    const key = encodeKey([invocation.environmentId, threadId, turnId, app.app, app.url]);
    // Pin the turn before connection, catalog, or approval waits; never use a later turn's mint.
    return Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if ((yield* restore(currentTurn(invocation))) !== turnId) return;
        let entry = entries.get(key);
        if (!entry) {
          if (entries.size >= MAX_ENTRIES) return;
          const ready = yield* Deferred.make<void>();
          const now = yield* Clock.currentTimeMillis;
          // Another caller may have installed the mint while these effects yielded.
          entry = entries.get(key);
          if (!entry) {
            entry = { threadId, turnId, ready, expiresAt: now + LIFETIME_MS, closed: false };
            entries.set(key, entry);
            const pending = entry;
            yield* Effect.sleep(LIFETIME_MS).pipe(
              Effect.andThen(Effect.sync(() => close(pending))),
              Effect.interruptible,
              Effect.forkIn(scope),
            );
            yield* currentTurn(invocation).pipe(
              Effect.flatMap((current) =>
                current !== turnId
                  ? Effect.sync(() => close(pending))
                  : broker.invoke({
                      scope: paneScope,
                      operation: "workspaceApp",
                      input: { app: app.app, baseUrl: app.url, operation: "mintTurnGrant" },
                      updateCurrentTab: false,
                      timeoutMs: 6000,
                    }),
              ),
              Effect.map(decode),
              Effect.tap((result) =>
                Effect.sync(() => {
                  if (result._tag === "Some" && "grantId" in result.value && !pending.closed)
                    pending.grantId = result.value.grantId;
                }),
              ),
              Effect.catchCause(() => Effect.void),
              Effect.ensuring(Deferred.succeed(ready, undefined)),
              Effect.interruptible,
              Effect.forkIn(scope),
            );
          }
        }
        yield* restore(Deferred.await(entry.ready));
        if (!(yield* restore(isValid(invocation, entry))) || entry.grantId === undefined) return;
        return { id: entry.grantId, isValid: isValid(invocation, entry) };
      }),
    );
  });
  return TurnGrants.of({ prepare });
});

export const layer = Layer.effect(TurnGrants, make);
