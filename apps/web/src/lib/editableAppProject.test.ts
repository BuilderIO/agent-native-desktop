import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import {
  type EditableAppBinding,
  editableAppProject,
  provideEditableAppProject,
  startFreshEditableChat,
} from "./editableAppProject";

const environmentId = EnvironmentId.make("local");
const project = {
  project: { environmentId, id: "memos-project" } as unknown as EnvironmentProject,
  workspace: "/edit/memos",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

it("has no editable project until an app adapter registers", async () => {
  await expect(editableAppProject(environmentId, "editor:memos")).resolves.toBeNull();
});

it("joins an open and a New Chat beside the app into one lookup", async () => {
  using cleanup = new DisposableStack();
  const lookup = deferred<EditableAppBinding | null>();
  const provider = vi.fn(() => lookup.promise);
  cleanup.defer(provideEditableAppProject(provider));
  const open = editableAppProject(environmentId, "editor:memos");
  const beside = editableAppProject(environmentId, "editor:memos");
  lookup.resolve(project);
  await expect(Promise.all([open, beside])).resolves.toEqual([project, project]);
  expect(provider).toHaveBeenCalledOnce();
  await editableAppProject(environmentId, "editor:memos");
  expect(provider).toHaveBeenCalledTimes(2);
});

it("does not fall back to another project when the lookup fails", async () => {
  using cleanup = new DisposableStack();
  cleanup.defer(provideEditableAppProject(() => Promise.reject(new Error("folder missing"))));
  await expect(editableAppProject(environmentId, "editor:memos")).rejects.toThrow("folder missing");
  cleanup.defer(provideEditableAppProject(async () => project));
  await expect(editableAppProject(environmentId, "editor:memos")).resolves.toBe(project);
});

it("starts one fresh chat while another is being created", async () => {
  const gate = deferred<boolean>();
  const start = vi.fn(() => gate.promise);
  const first = startFreshEditableChat(environmentId, "editor:memos", start);
  const repeat = await startFreshEditableChat(environmentId, "editor:memos", start);
  expect(repeat).toBeUndefined();
  gate.resolve(true);
  await expect(first).resolves.toBe(true);
  expect(start).toHaveBeenCalledOnce();
  await startFreshEditableChat(environmentId, "editor:memos", async () => true);
});
