import { isCanvasRead } from "@t3tools/shared/alwaysOnPolicy";
import { WorkspaceAppTurnGrantResult, isTurnGrantTool } from "@t3tools/contracts/agentNativeApps";
import { type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { PI_TOOL_CALL_ID_META_KEY } from "@t3tools/provider-pi/server";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { stableStringify } from "@t3tools/shared/relaySigning";

import { isTurnGrantAppEntry, type AgentNativeAppEntry } from "./AgentNativeApps.ts";
import type { AgentNativeAppTool } from "./AgentNativeAppClient.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import { CODEX_APP_CALL_TOOL, MCP_APP_CALL_TOOL } from "../orchestration-v2/appCallStorage.ts";

const LIFETIME_MS = 9 * 60_000;
const MAX_ENTRIES = 1000;
// Waiting runs have received the provider's terminal event and only drain trailing work.
const active = (status: string) => status === "running" || status === "starting";
const decode = Schema.decodeUnknownOption(WorkspaceAppTurnGrantResult);
const encodeKey = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeCall = Schema.decodeUnknownOption(
  Schema.Struct({
    callId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
    threadId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  }),
);

const decodeClaudeCall = Schema.decodeUnknownOption(
  Schema.Struct({
    "claudecode/toolUseId": Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  }),
);

const decodePiCall = Schema.decodeUnknownOption(
  Schema.Struct({
    [PI_TOOL_CALL_ID_META_KEY]: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  }),
);

const decodeWrappedCall = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.String,
    arguments: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
);

const callIdentity = (metadata: unknown) => {
  const identities = [
    ...Option.toArray(decodeCall(metadata)).map((call) => ({ driver: "codex" as const, ...call })),
    ...Option.toArray(decodeClaudeCall(metadata)).map((call) => ({
      driver: "claudeAgent" as const,
      callId: call["claudecode/toolUseId"],
    })),
    ...Option.toArray(decodePiCall(metadata)).map((call) => ({
      driver: "pi" as const,
      callId: call[PI_TOOL_CALL_ID_META_KEY],
    })),
  ];
  return identities.length === 1 ? identities[0] : undefined;
};

export interface HostedAppInvocation {
  readonly metadata: unknown;
  readonly arguments: unknown;
  readonly decodeArguments: (input: unknown) => Option.Option<unknown>;
}

export interface TurnGrant {
  readonly id: string;
  readonly isValid: Effect.Effect<boolean>;
}

export class TurnGrants extends Context.Service<
  TurnGrants,
  {
    readonly canvasRun: (
      invocation: McpInvocationScope,
      toolCall: HostedAppInvocation,
      tool:
        | "agent_native_read_elements"
        | "agent_native_edit_selection"
        | "agent_native_update_elements",
    ) => Effect.Effect<RunId | undefined>;
    readonly prepare: (
      invocation: McpInvocationScope,
      entry: AgentNativeAppEntry,
      tool: string | undefined,
      toolCall?: HostedAppInvocation,
      listing?: ReadonlyArray<AgentNativeAppTool>,
    ) => Effect.Effect<Effect.Effect<TurnGrant | undefined> | undefined>;
  }
>()("t3/agentNativeApps/TurnGrants") {}

interface Entry {
  readonly threadId: ThreadId;
  readonly turnId: RunId;
  readonly providerSessionId: string;
  readonly ready: Deferred.Deferred<void>;
  readonly expiresAt: number;
  closed: boolean;
  grantId?: string;
}

const make = Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const credentials = yield* McpProviderSessions;
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const events = yield* EventSink.EventSinkV2;
  const entries = new Map<string, Entry>();
  const consumed = new Map<string, RunId>();
  let available = true;
  const close = (entry: Entry) => {
    entry.closed = true;
    delete entry.grantId;
  };
  const clear = () => {
    available = false;
    entries.forEach(close);
    entries.clear();
    consumed.clear();
  };
  yield* Effect.addFinalizer(() => Effect.sync(clear));
  const afterSequence = yield* events.latestSequence().pipe(Effect.orElseSucceed(() => undefined));
  if (afterSequence === undefined) available = false;
  else
    yield* events.stream({ afterSequence }).pipe(
      Stream.runForEach(({ event }) =>
        Effect.gen(function* () {
          const endedRun = event.type === "run.updated" && !active(event.payload.status);
          const deletedThread = event.type === "thread.deleted";
          const changedRun =
            (event.type === "run.created" || event.type === "run.updated") &&
            active(event.payload.status);
          const endedSessionId =
            event.type === "provider-session.detached"
              ? event.payload.providerSessionId
              : event.type === "provider-session.updated" &&
                  (event.payload.status === "stopped" || event.payload.status === "error")
                ? event.payload.id
                : undefined;
          if (!endedRun && !deletedThread && !changedRun && endedSessionId === undefined) return;
          const activeRunId = changedRun
            ? (yield* store.getThreadShell(event.threadId).pipe(Effect.orElseSucceed(() => null)))
                ?.activeRunId
            : undefined;
          for (const [key, entry] of entries) {
            if (
              (endedRun &&
                entry.threadId === event.threadId &&
                entry.turnId === event.payload.id) ||
              (deletedThread && entry.threadId === event.threadId) ||
              (changedRun && entry.threadId === event.threadId && entry.turnId !== activeRunId) ||
              (endedSessionId !== undefined && entry.providerSessionId === endedSessionId)
            ) {
              close(entry);
              entries.delete(key);
            }
          }
          if (endedRun) {
            for (const [key, runId] of consumed) {
              if (runId === event.payload.id) consumed.delete(key);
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
    runtimeSessionId = invocation.thread?.providerSessionId,
    canvas = false,
  ) {
    const originatingRunId = invocation.thread?.originatingRunId;
    if (
      !originatingRunId ||
      !invocation.thread ||
      invocation.thread.subagent === true ||
      !invocation.capabilities.has("preview") ||
      !available
    )
      return;
    const shell = yield* store
      .getThreadShell(invocation.thread.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (
      shell?.activeRunId !== originatingRunId ||
      shell.deletedAt !== null ||
      shell.lineage.relationshipToParent === "subagent"
    )
      return;
    const records = yield* store
      .getThreadRecords(invocation.thread.threadId, ["runs", "messages", "providerSessions"], {
        runIds: [originatingRunId],
        messageRunIds: [originatingRunId],
      })
      .pipe(Effect.orElseSucceed(() => undefined));
    if (
      !records?.providerSessions.some(
        (session) =>
          session.id === runtimeSessionId &&
          session.providerInstanceId === invocation.thread?.providerInstanceId &&
          (session.driver === "codex" ||
            session.driver === "claudeAgent" ||
            (session.driver === "pi" && !canvas)) &&
          (session.status === "ready" || session.status === "waiting" || active(session.status)),
      )
    )
      return;
    const runs = records.runs.filter(
      (run) =>
        run.id === originatingRunId &&
        run.threadId === invocation.thread?.threadId &&
        run.providerInstanceId === invocation.thread?.providerInstanceId &&
        active(run.status) &&
        run.completedAt === null &&
        run.restartContinuationOfRunId === undefined &&
        run.delegatedTaskId === undefined &&
        records.messages.some(
          (message) =>
            message.id === run.userMessageId &&
            message.threadId === run.threadId &&
            message.runId === run.id &&
            message.role === "user" &&
            (canvas
              ? message.createdBy === "system" &&
                message.creationSource === "server" &&
                message.id.startsWith(`assistant-discussion-mention:${run.threadId}:`)
              : message.createdBy === "user" &&
                (message.creationSource === "web" || message.creationSource === "mobile")) &&
            message.scheduledTaskId === undefined &&
            message.senderThreadId === undefined &&
            message.idleCompaction === undefined &&
            message.delegatedCompletion === undefined &&
            message.notification === undefined &&
            message.workflowScript !== true,
        ),
    );
    const currentShell = yield* store
      .getThreadShell(invocation.thread.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    return currentShell?.activeRunId === originatingRunId &&
      currentShell.deletedAt === null &&
      currentShell.lineage.relationshipToParent !== "subagent" &&
      runs.length === 1
      ? originatingRunId
      : undefined;
  });

  const originatingInvocation = Effect.fn("TurnGrants.originatingInvocation")(
    function* (invocation: McpInvocationScope, toolCall: HostedAppInvocation, canvasTool?: string) {
      const identity = callIdentity(toolCall.metadata);
      if (
        !invocation.thread ||
        !invocation.capabilities.has("preview") ||
        !available ||
        identity === undefined
      )
        return;
      const caller = invocation.thread;
      const key = encodeKey(
        identity.driver === "codex"
          ? [invocation.environmentId, caller.threadId, identity.threadId, identity.callId]
          : [
              invocation.environmentId,
              caller.threadId,
              identity.driver,
              caller.providerInstanceId,
              identity.callId,
            ],
      );
      if (consumed.has(key) || consumed.size >= MAX_ENTRIES) return;
      const expectedInput = stableStringify(toolCall.arguments);
      const find = Effect.fn("TurnGrants.findOriginatingItem")(function* () {
        const credential = yield* credentials.read(caller.threadId);
        if (
          credential?.providerSessionId !== caller.providerSessionId ||
          credential.threadId !== caller.threadId ||
          credential.environmentId !== invocation.environmentId ||
          credential.providerInstanceId !== caller.providerInstanceId
        )
          return false;
        const records = yield* store.getThreadRecords(
          caller.threadId,
          ["turnItems", "providerThreads"],
          {
            turnItemTypes: ["dynamic_tool"],
            turnItemStatuses: ["running"],
          },
        );
        const matches = records.turnItems.filter(
          (item) =>
            item.nativeItemRef?.driver === identity.driver &&
            item.nativeItemRef.strength === "strong" &&
            item.nativeItemRef.nativeId === identity.callId &&
            records.providerThreads.some(
              (thread) =>
                thread.id === item.providerThreadId &&
                thread.driver === identity.driver &&
                thread.ownerNodeId === null &&
                thread.providerSessionId !== null &&
                (thread.status === "active" || thread.status === "idle") &&
                thread.providerInstanceId === caller.providerInstanceId &&
                thread.appThreadId === caller.threadId &&
                thread.nativeThreadRef?.driver === identity.driver &&
                (identity.driver !== "codex" ||
                  thread.nativeThreadRef.nativeId === identity.threadId) &&
                thread.nativeThreadRef.strength === "strong",
            ),
        );
        if (matches.length === 0) return;
        const item = matches[0]!;
        if (
          isCanvasRead(caller.threadId) &&
          (identity.driver !== "codex" ||
            canvasTool !== "agent_native_read_elements" ||
            item.type !== "dynamic_tool" ||
            item.toolName !== canvasTool ||
            expectedInput !== "{}" ||
            stableStringify(item.input) !== "{}")
        )
          return false;
        const prefix =
          identity.driver === "codex"
            ? isCanvasRead(caller.threadId)
              ? ""
              : "t3-code."
            : "mcp__t3-code__";
        const wrapped =
          canvasTool && item.type === "dynamic_tool" && item.toolName === prefix + "tool_call";
        const envelope = wrapped ? decodeWrappedCall(item.input) : undefined;
        if (envelope && (Option.isNone(envelope) || envelope.value.name !== canvasTool))
          return false;
        if (
          matches.length !== 1 ||
          item.threadId !== caller.threadId ||
          item.type !== "dynamic_tool" ||
          item.status !== "running" ||
          item.completedAt !== null ||
          item.runId === null ||
          // Pi gives calls made inside a script or another tool a parent; only the model's own call counts.
          (identity.driver === "pi" && item.parentItemId !== null) ||
          item.toolName !==
            (canvasTool
              ? prefix + (wrapped ? "tool_call" : canvasTool)
              : identity.driver === "codex"
                ? CODEX_APP_CALL_TOOL
                : MCP_APP_CALL_TOOL) ||
          Option.match(
            toolCall.decodeArguments(
              envelope && Option.isSome(envelope) ? (envelope.value.arguments ?? {}) : item.input,
            ),
            {
              onNone: () => true,
              onSome: (input) => stableStringify(input) !== expectedInput,
            },
          )
        )
          return false;
        return {
          itemId: item.id,
          providerThreadId: item.providerThreadId,
          runId: item.runId,
          runtimeSessionId: records.providerThreads.find(
            (thread) => thread.id === item.providerThreadId,
          )!.providerSessionId!,
        };
      });
      // Claude and Pi send only the tool call's id; the MCP credential supplies the thread scope.
      const afterSequence = yield* events.latestSequence({ threadId: caller.threadId });
      let runId = yield* find();
      if (runId === undefined) {
        const matched = yield* events
          .stream({ threadId: caller.threadId, afterSequence, eventType: "turn-item.updated" })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "turn-item.updated" &&
                event.payload.nativeItemRef?.nativeId === identity.callId,
            ),
            Stream.mapEffect(find),
            Stream.filter((result) => result !== undefined),
            Stream.runHead,
          );
        runId = Option.getOrUndefined(matched);
      }
      if (!runId || consumed.has(key) || consumed.size >= MAX_ENTRIES) return;
      consumed.set(key, runId.runId);
      const proof = runId;
      let live = true;
      const validate = Effect.gen(function* () {
        if (!live) return false;
        const current = yield* find();
        live =
          !!current &&
          current.itemId === proof.itemId &&
          current.providerThreadId === proof.providerThreadId &&
          current.runId === proof.runId &&
          current.runtimeSessionId === proof.runtimeSessionId;
        return live;
      }).pipe(Effect.orElseSucceed(() => false));
      return {
        invocation: { ...invocation, thread: { ...caller, originatingRunId: proof.runId } },
        runtimeSessionId: proof.runtimeSessionId,
        validate,
      };
    },
    Effect.timeoutOption(500),
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  );

  const isValid = Effect.fn("TurnGrants.isValid")(
    function* (
      invocation: McpInvocationScope,
      entry: Entry,
      validateProof: Effect.Effect<boolean>,
    ) {
      if (!(yield* validateProof)) return false;
      if (
        (yield* currentTurn(invocation, entry.providerSessionId)) !== entry.turnId ||
        (yield* Clock.currentTimeMillis) >= entry.expiresAt
      )
        close(entry);
      return !entry.closed && entry.grantId !== undefined;
    },
    Effect.timeoutOption(500),
    Effect.map(Option.getOrElse(() => false)),
    Effect.orElseSucceed(() => false),
  );

  const prepare = Effect.fn("TurnGrants.prepare")(
    function* (
      invocation: McpInvocationScope,
      app: AgentNativeAppEntry,
      tool: string | undefined,
      toolCall?: HostedAppInvocation,
      listing?: ReadonlyArray<AgentNativeAppTool>,
    ) {
      if (!isTurnGrantTool(app.app, tool, listing)) return;
      if (!isTurnGrantAppEntry(app)) return;
      let runtimeSessionId = invocation.thread?.providerSessionId;
      let validateProof: Effect.Effect<boolean> = Effect.succeed(true);
      if (toolCall !== undefined) {
        const proven = yield* originatingInvocation(invocation, toolCall);
        if (proven === undefined) return;
        invocation = proven.invocation;
        runtimeSessionId = proven.runtimeSessionId;
        validateProof = proven.validate;
      }
      const turnId = yield* currentTurn(invocation, runtimeSessionId);
      if (!turnId || !invocation.thread) return;
      const threadId = invocation.thread.threadId;
      const paneScope = { ...invocation, thread: invocation.thread };
      const key = encodeKey([invocation.environmentId, threadId, turnId, app.app, app.url]);
      // Pin the turn before connection, catalog, or approval waits; never use a later turn's mint.
      return Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          if (
            !(yield* restore(validateProof)) ||
            (yield* restore(currentTurn(invocation, runtimeSessionId))) !== turnId
          )
            return;
          let entry = entries.get(key);
          if (!entry) {
            if (entries.size >= MAX_ENTRIES) return;
            const ready = yield* Deferred.make<void>();
            const now = yield* Clock.currentTimeMillis;
            // Another caller may have installed the mint while these effects yielded.
            entry = entries.get(key);
            if (!entry) {
              entry = {
                threadId,
                turnId,
                providerSessionId: runtimeSessionId!,
                ready,
                expiresAt: now + LIFETIME_MS,
                closed: false,
              };
              entries.set(key, entry);
              const pending = entry;
              yield* Effect.sleep(LIFETIME_MS).pipe(
                Effect.andThen(Effect.sync(() => close(pending))),
                Effect.interruptible,
                Effect.forkIn(scope),
              );
              yield* currentTurn(invocation, runtimeSessionId).pipe(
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
                Effect.timeoutOption(6500),
                Effect.map(Option.flatMap(decode)),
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
          if (
            !(yield* restore(isValid(invocation, entry, validateProof))) ||
            entry.grantId === undefined
          )
            return;
          return { id: entry.grantId, isValid: isValid(invocation, entry, validateProof) };
        }),
      ).pipe(
        Effect.timeoutOption(7000),
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
    },
    Effect.timeoutOption(1000),
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  );
  const canvasRun: TurnGrants["Service"]["canvasRun"] = Effect.fn("TurnGrants.canvasRun")(
    function* (
      invocation: McpInvocationScope,
      call: HostedAppInvocation,
      tool: Parameters<TurnGrants["Service"]["canvasRun"]>[2],
    ) {
      const proof = yield* originatingInvocation(invocation, call, tool);
      if (!proof || !(yield* proof.validate)) return;
      return yield* currentTurn(proof.invocation, proof.runtimeSessionId, true);
    },
  );
  return TurnGrants.of({ prepare, canvasRun });
});

export const layer = Layer.effect(TurnGrants, make);
