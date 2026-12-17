import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { editableAppProject, provideEditableAppProject } from "~/lib/editableAppProject";
import { localWebEditableProject } from "./localWebEditableProject";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const project = { environmentId: local, id: "memos-project" } as unknown as EnvironmentProject;

function deps(gate: "open" | "closed" | "real" = "open") {
  return {
    localEnvironmentId: () => local,
    workspace: vi.fn(async (id: string) => ({ workspace: `/edit/${id}/workspace` })),
    projectFor: vi.fn(async () => project),
    ...(gate === "real" ? {} : { editable: () => gate === "open" }),
  };
}

it("binds editor:memos to its change folder through the route's provider", async () => {
  using cleanup = new DisposableStack();
  const adapter = deps();
  cleanup.defer(provideEditableAppProject(localWebEditableProject(adapter)));
  const open = editableAppProject(local, "editor:memos");
  const beside = editableAppProject(local, "editor:memos");
  await expect(Promise.all([open, beside])).resolves.toEqual([
    { project, workspace: "/edit/memos/workspace" },
    { project, workspace: "/edit/memos/workspace" },
  ]);
  expect(adapter.workspace).toHaveBeenCalledOnce();
  expect(adapter.projectFor).toHaveBeenCalledWith("/edit/memos/workspace");
});

it("leaves other apps, closed gates and other environments to the scratch project", async () => {
  using cleanup = new DisposableStack();
  const adapter = deps();
  cleanup.defer(provideEditableAppProject(localWebEditableProject(adapter)));
  await expect(editableAppProject(local, "editor:figcraft")).resolves.toBeNull();
  await expect(editableAppProject(local, "t3")).resolves.toBeNull();
  await expect(editableAppProject(remote, "editor:memos")).resolves.toBeNull();
  const closed = deps("closed");
  cleanup.defer(provideEditableAppProject(localWebEditableProject(closed)));
  await expect(editableAppProject(local, "editor:memos")).resolves.toBeNull();
  expect(adapter.workspace).not.toHaveBeenCalled();
  expect(closed.workspace).not.toHaveBeenCalled();
});

it("never falls back to another project when the folder cannot be opened", async () => {
  using cleanup = new DisposableStack();
  const adapter = deps();
  adapter.projectFor.mockRejectedValueOnce(new Error("folder missing"));
  cleanup.defer(provideEditableAppProject(localWebEditableProject(adapter)));
  await expect(editableAppProject(local, "editor:memos")).rejects.toThrow("folder missing");
});

it("stays closed until the app's gate opens", async () => {
  using cleanup = new DisposableStack();
  const adapter = deps("real");
  cleanup.defer(provideEditableAppProject(localWebEditableProject(adapter)));
  await expect(editableAppProject(local, "editor:memos")).resolves.toBeNull();
});
