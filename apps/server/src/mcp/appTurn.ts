import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import type { Caller } from "./threadAccess.ts";

// A provider session may span several apps. Resolve the current turn from
// the server, including after a wait on the command lock.
export const currentUserMessages = Effect.fn("mcp.currentUserMessages")(function* (
  threads: Caller["threads"],
  shell: NonNullable<Caller["caller"]>,
) {
  const runId = shell.activeRunId;
  if (!runId) return [];
  const { messages } = yield* threads.getThreadRecords(shell.id, ["messages"], {
    messageRunIds: [runId],
    messageRoles: ["user"],
  });
  const current = yield* threads.getThreadShell(shell.id);
  if (
    !current ||
    current.deletedAt ||
    current.activeRunId !== runId ||
    current.projectId !== shell.projectId ||
    current.runtimeMode !== shell.runtimeMode ||
    current.interactionMode !== shell.interactionMode ||
    current.originApp !== shell.originApp
  )
    return [];
  return messages.filter(
    (message) =>
      message.threadId === shell.id && message.runId === runId && message.role === "user",
  );
});

// The host theme and Labs checkout are different targets from the attached
// Desktop editor, even when the caller otherwise has full access.
export const requireHostTarget = Effect.fn("mcp.requireHostTarget")(function* ({
  caller,
  threads,
}: Caller) {
  if (!caller?.activeRunId) return;
  const refused = new OrchestratorMcpFailure({
    code: "invalid_request",
    message:
      "This action targets the host or a Labs app. Use the attached editor's source tools instead.",
  });
  const messages = yield* currentUserMessages(threads, caller).pipe(Effect.mapError(() => refused));
  if (
    !messages.length ||
    messages.some((message) =>
      message.context?.records.some((record) => {
        if (record.kind !== "app-view" || !("payload" in record)) return false;
        const data = record.payload;
        return !!data && typeof data === "object" && "sourceEditor" in data;
      }),
    )
  )
    return yield* refused;
});
