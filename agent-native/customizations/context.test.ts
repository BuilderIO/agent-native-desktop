import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import { AppCustomizationError, ProjectId, ThreadId, RunId } from "@t3tools/contracts";
import { customizationBuildTarget } from "./context.ts";
const projectId = ProjectId.make("app-project");
const thread = {
  id: ThreadId.make("app-thread"),
  projectId,
  worktreePath: "/workspace/my-version",
  deletedAt: null,
  activeRunId: null,
};
it("builds only a finished isolated thread in the app's project", () => {
  expect(customizationBuildTarget(projectId, thread)).toEqual({
    threadId: thread.id,
    editableRoot: thread.worktreePath,
  });
  for (const invalid of [
    null,
    { ...thread, worktreePath: null },
    { ...thread, projectId: ProjectId.make("other") },
    { ...thread, deletedAt: DateTime.makeUnsafe("2026-01-01T00:00:00Z") },
  ]) {
    expect(customizationBuildTarget(projectId, invalid)).toBeInstanceOf(AppCustomizationError);
  }
  expect(
    customizationBuildTarget(projectId, { ...thread, activeRunId: RunId.make("running") }),
  ).toMatchObject({ message: "Wait for the customization turn to finish before applying" });
});
