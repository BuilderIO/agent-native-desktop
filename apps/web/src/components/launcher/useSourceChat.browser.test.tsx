import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, type ProjectId } from "@t3tools/contracts";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { EditorSourceMod } from "./EditorSourceMod";
import { setEditor } from "./library";
import { useSourceChat } from "./useSourceChat";

const fixtures = vi.hoisted(() => ({
  pending: undefined as Promise<void> | undefined,
  projects: [] as EnvironmentProject[],
  create: vi.fn(
    async ({
      environmentId,
      input,
    }: {
      environmentId: EnvironmentId;
      input: { projectId: ProjectId; title: string; workspaceRoot: string };
    }) => {
      if (input.workspaceRoot === "/work/slow") await fixtures.pending;
      fixtures.projects.push({
        environmentId,
        id: input.projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        createdAt: "2026-01-01",
        updatedAt: "2026-01-01",
        repositoryIdentity: null,
        scripts: [],
        defaultModelSelection: null,
      });
      return { _tag: "Success", value: undefined };
    },
  ),
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  readProjects: () => fixtures.projects,
  waitForProject: async (ref) => fixtures.projects.find((item) => item.id === ref.projectId)!,
}));
vi.mock(import("../../state/shell"), async (original) => ({
  ...(await original()),
  useEnvironmentShellHasSnapshot: () => true,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: () =>
    ({
      environmentId: EnvironmentId.make("local"),
      connection: { phase: "connected" },
      serverConfig: { environment: { platform: { os: "darwin" } } },
    }) as never,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => fixtures.create }));

vi.mock(import("./sourceClient"), async (original) => ({
  ...(await original()),
  source: async ({ action }) =>
    action === "editorPrepare" ? { workspace: "/work/managed/figcraft" } : { patch: "" },
}));

function OpenSource() {
  const open = useSourceChat();
  return (
    <>
      <aside data-style-controls="figcraft" />
      <EditorSourceMod
        appId="figcraft"
        name="FigCraft"
        version="0.20.0"
        visible
        onEditionChange={vi.fn()}
      />
      <button onClick={() => void open("/work/managed/figcraft", "")}>Blank chat</button>
      <button onClick={() => void open("/work/slow", "").catch(stale)}>Slow workspace</button>
      <button onClick={() => void open("/work/second", "").then(chosen)}>Second workspace</button>
    </>
  );
}

const stale = vi.fn();
const chosen = vi.fn();

it("creates the managed project once, reuses it for fresh unsent local drafts and leaves other drafts intact", async () => {
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <OpenSource />
    </GTProvider>,
  );
  const open = screen.getByRole("button", { name: "Classic tools" });
  const store = useComposerDraftStore.getState();
  using cleanup = new DisposableStack();
  cleanup.defer(() => setEditor(null));
  await open.click();
  await vi.waitFor(() =>
    expect(fixtures.create).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: expect.objectContaining({
        workspaceRoot: "/work/managed/figcraft",
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      }),
    }),
  );
  const projectRef = {
    environmentId: EnvironmentId.make("local"),
    projectId: fixtures.projects[0]!.id,
  };
  const draft = () => store.getDraftSessionByProjectRef(projectRef);
  await vi.waitFor(() =>
    expect(draft()).toMatchObject({
      ...projectRef,
      envMode: "local",
      environmentSelection: "manual",
      runtimeMode: "approval-required",
      worktreePath: null,
    }),
  );
  const first = draft()!.draftId;
  cleanup.defer(() => store.clearDraftThread(first));
  expect(store.getComposerDraft(first)).toMatchObject({
    prompt: expect.stringContaining("labeled toolbar"),
    runtimeMode: "approval-required",
  });
  expect(screen.router?.state.location.pathname).toBe("/draft/" + first);
  store.setPrompt(first, "Keep these notes");
  await open.click();
  await vi.waitFor(() => expect(draft()?.draftId).not.toBe(first));
  const next = draft()!.draftId;
  cleanup.defer(() => store.clearDraftThread(next));
  expect(fixtures.create).toHaveBeenCalledTimes(1);
  expect(store.getComposerDraft(first)?.prompt).toBe("Keep these notes");
  expect(store.getComposerDraft(next)?.prompt).toContain("labeled toolbar");
  await screen.getByRole("button", { name: "Blank chat" }).click();
  await vi.waitFor(() => expect(draft()?.draftId).not.toBe(next));
  const blank = draft()!.draftId;
  cleanup.defer(() => store.clearDraftThread(blank));
  expect(store.getComposerDraft(blank)?.prompt ?? "").toBe("");
  expect(store.getComposerDraft(next)?.prompt).toContain("labeled toolbar");
});

it("keeps the newest project when workspace creation finishes out of order", async () => {
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  const slow = Promise.withResolvers<void>();
  fixtures.pending = slow.promise;
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <OpenSource />
    </GTProvider>,
  );
  try {
    await screen.getByRole("button", { name: "Slow workspace" }).click();
    await screen.getByRole("button", { name: "Second workspace" }).click();
    await vi.waitFor(() => expect(chosen).toHaveBeenCalledOnce());
    const draftId = chosen.mock.calls[0]![0];
    const path = "/draft/" + draftId;
    expect(screen.router?.state.location.pathname).toBe(path);
    slow.resolve();
    await vi.waitFor(() => expect(stale).toHaveBeenCalledOnce());
    expect(screen.router?.state.location.pathname).toBe(path);
    const store = useComposerDraftStore.getState();
    expect(store.getDraftSession(draftId)).toMatchObject({
      projectId: fixtures.projects.find((item) => item.workspaceRoot === "/work/second")?.id,
      environmentSelection: "manual",
      runtimeMode: "approval-required",
    });
    store.clearDraftThread(draftId);
  } finally {
    slow.resolve();
    fixtures.pending = undefined;
  }
});
