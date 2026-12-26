import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

export type FileEdit = Extract<OrchestrationV2TurnItem, { type: "file_change" }>;

export type SourceTurn = {
  environmentId: EnvironmentId;
  run: OrchestrationV2Run;
  projection: ThreadStructure;
};

// A prepared workspace identifies the destination, not the author of the diff.
export function requestedSourceEdit({ run, projection }: SourceTurn, messageId: string) {
  const { thread, attempts, nodes, runtimeRequests, turnItems } = projection;
  if (
    thread.id !== run.threadId ||
    thread.runtimeMode !== "auto" ||
    thread.interactionMode !== "default" ||
    run.userMessageId !== messageId ||
    run.status !== "completed"
  )
    return;
  const [attempt, retry] = attempts.filter((a) => a.runId === run.id);
  if (
    !attempt ||
    retry ||
    attempt.attemptOrdinal !== 1 ||
    attempt.id !== run.activeAttemptId ||
    attempt.reason !== "initial" ||
    attempt.status !== "completed" ||
    !attempt.providerTurnId ||
    attempt.providerThreadId !== run.providerThreadId ||
    attempt.startedModes?.runtimeMode !== "auto" ||
    attempt.startedModes.interactionMode !== "default"
  )
    return;
  if (
    nodes.some((n) => n.runId === run.id && n.runtimeRequestId) ||
    runtimeRequests.some((r) => r.providerTurnId === attempt.providerTurnId)
  )
    return;
  const items = turnItems.filter((i) => i.runId === run.id);
  if (items.some((i) => i.deferredWork || i.type === "subagent" || i.type === "command_execution"))
    return;
  const [edit, other] = items.filter((i) => i.type === "file_change");
  if (
    !edit ||
    other ||
    edit.status !== "completed" ||
    edit.parentItemId ||
    edit.threadId !== thread.id ||
    edit.providerTurnId !== attempt.providerTurnId ||
    edit.providerThreadId !== attempt.providerThreadId
  )
    return;
  return edit;
}

// Only an ordinary, single-file modification with every hunk recorded by the tool.
// Git supplies an index line. Providers can return just the hunks or absolute file headers.
export function matchesRequestedEdit(
  edit: Pick<FileEdit, "fileName" | "diffStr" | "changes">,
  workspace: string,
  patch: string,
) {
  const file = edit.fileName;
  if (!edit.diffStr || !file.startsWith(workspace + "/") || patch.includes("\ndiff --git "))
    return false;
  if (
    edit.changes &&
    (edit.changes.length !== 1 ||
      edit.changes[0]?.path !== file ||
      edit.changes[0].oldPath ||
      edit.changes[0].operation !== "update")
  )
    return false;
  const path = file.slice(workspace.length + 1);
  const [header, index, oldName, newName, ...lines] = patch.split("\n");
  if (
    header !== `diff --git a/${path} b/${path}` ||
    !/^index [0-9a-f]{40}\.\.[0-9a-f]{40} 100644$/.test(index ?? "") ||
    oldName !== `--- a/${path}` ||
    newName !== `+++ b/${path}` ||
    !lines[0]?.startsWith("@@ ")
  )
    return false;
  const hunks = lines.join("\n");
  return (
    edit.diffStr === patch ||
    edit.diffStr === hunks ||
    edit.diffStr === `--- ${file}\n+++ ${file}\n${hunks}`
  );
}
