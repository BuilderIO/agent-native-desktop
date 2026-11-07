import {
  AppCustomizationError,
  type OrchestrationV2ThreadShell,
  type ProjectId,
} from "@t3tools/contracts";

type Thread = Pick<
  OrchestrationV2ThreadShell,
  "id" | "projectId" | "worktreePath" | "deletedAt" | "activeRunId"
>;
export function customizationBuildTarget(projectId: ProjectId | null, thread: Thread | null) {
  if (
    !thread ||
    thread.deletedAt !== null ||
    thread.projectId !== projectId ||
    !thread.worktreePath
  ) {
    return new AppCustomizationError({
      message: "Customization requires a worktree thread in this app's project",
    });
  }
  if (thread.activeRunId !== null)
    return new AppCustomizationError({
      message: "Wait for the customization turn to finish before applying",
    });
  return { threadId: thread.id, editableRoot: thread.worktreePath };
}
