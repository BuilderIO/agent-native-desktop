import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { page } from "vite-plus/test/browser";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { render, stubGlobal } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { EditorSourceMod } from "./EditorSourceMod";
import { MakeModButton } from "./MakeModButton";
import {
  closeEditor,
  editors,
  rememberNativeInstall,
  removeEditor,
  setEditor,
  selectSourceMod,
} from "./library";
import { useSourceChat } from "./useSourceChat";

const fixtures = vi.hoisted(() => ({
  connected: true,
  connectAI: vi.fn(async () => true),
  prepare: undefined as Promise<void> | undefined,
  preparing: vi.fn(),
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
vi.mock(import("../../state/primaryEnvironment"), async (original) => ({
  ...(await original()),
  localEnvironmentIdAtom: (await import("effect/reactivity/Atom")).make(
    EnvironmentId.make("local"),
  ),
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentConnectedWithConfig: () => fixtures.connected,
  readEnvironment: () =>
    ({
      environmentId: EnvironmentId.make("local"),
      connection: { phase: fixtures.connected ? "connected" : "backoff" },
      serverConfig: { environment: { platform: { os: "darwin" } } },
    }) as never,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => fixtures.create }));

// The local project connection can drop independently of the user's AI connection.
vi.mock("./installSession", async (load) => ({
  ...(await load<typeof import("./installSession")>()),
  connectForCustomization: fixtures.connectAI,
}));

vi.mock(import("./sourceClient"), async (original) => ({
  ...(await original()),
  hasSource: true,
  source: async ({ action, id }) => {
    if (action !== "editorPrepare") return { patch: "", prepared: true };
    fixtures.preparing();
    await fixtures.prepare;
    return { workspace: "/work/managed/" + id };
  },
}));

function OpenSource() {
  const open = useSourceChat();
  const adapt = useSourceChat(true);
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
      <button
        onClick={() =>
          void adapt(
            "/work/managed/t3",
            "Adapt fixture instructions",
            undefined,
            "Group by date",
          ).then(adapted)
        }
      >
        Adapt fixture
      </button>
      <button onClick={() => void open("/work/managed/figcraft", "")}>Blank chat</button>
      <button onClick={() => void open("/work/slow", "").catch(stale)}>Slow workspace</button>
      <button onClick={() => void open("/work/second", "").then(chosen)}>Second workspace</button>
    </>
  );
}

const stale = vi.fn();
const chosen = vi.fn();
const adapted = vi.fn();

it("resumes the unsent mod for the same managed project while ordinary chats stay fresh", async () => {
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <OpenSource />
    </GTProvider>,
  );
  const open = screen.getByRole("button", { name: "Create a mod" });
  const store = useComposerDraftStore.getState();
  using cleanup = new DisposableStack();
  cleanup.defer(() => setEditor(null));
  fixtures.connectAI.mockResolvedValueOnce(false);
  await open.click();
  expect(fixtures.connectAI).toHaveBeenCalledExactlyOnceWith("figcraft", "FigCraft");
  expect(fixtures.preparing).not.toHaveBeenCalled();
  expect(fixtures.create).not.toHaveBeenCalled();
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
      runtimeMode: "auto",
      worktreePath: null,
    }),
  );
  const first = draft()!.draftId;
  cleanup.defer(() => store.clearDraftThread(first));
  expect(store.getComposerDraft(first)).toMatchObject({ prompt: "", runtimeMode: "auto" });
  expect(screen.router?.state.location.pathname).toBe("/draft/" + first);
  store.setPrompt(first, "Keep these notes");
  await open.click();
  await vi.waitFor(() => expect(fixtures.preparing).toHaveBeenCalledTimes(2));
  expect(fixtures.create).toHaveBeenCalledTimes(1);
  expect(draft()?.draftId).toBe(first);
  expect(store.getComposerDraft(first)?.prompt).toBe("Keep these notes");
  await screen.getByRole("button", { name: "Blank chat" }).click();
  await vi.waitFor(() => expect(draft()?.draftId).not.toBe(first));
  const blank = draft()!.draftId;
  cleanup.defer(() => store.clearDraftThread(blank));
  expect(store.getComposerDraft(blank)?.prompt ?? "").toBe("");
  expect(store.getComposerDraft(blank)?.appViewContexts ?? []).toEqual([]);
  expect(store.getComposerDraft(first)?.prompt).toBe("Keep these notes");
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
      runtimeMode: "auto",
    });
    store.clearDraftThread(draftId);
  } finally {
    slow.resolve();
    fixtures.pending = undefined;
  }
});

it("opens one source draft when the connection recovers during preparation without window focus", async () => {
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  using _focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const gate = Promise.withResolvers<void>();
  // Reconnect during source preparation for an already installed editor.
  rememberNativeInstall("excalidraw", "1");
  fixtures.connected = false;
  fixtures.prepare = gate.promise;
  fixtures.preparing.mockClear();
  const view = () => (
    <GTProvider translations={{ en: {} }} locale="en">
      <MakeModButton active="" />
      <aside data-style-controls="excalidraw" />
      <EditorSourceMod
        appId="excalidraw"
        name="Excalidraw"
        version="1"
        visible
        onEditionChange={vi.fn()}
      />
    </GTProvider>
  );
  try {
    await using screen = await render(view());
    await screen.getByRole("button", { name: "Make a mod" }).click();
    await page.getByRole("menuitem", { name: /Excalidraw/ }).click();
    await vi.waitFor(() => expect(fixtures.preparing).toHaveBeenCalledOnce());
    fixtures.connected = true;
    await screen.rerender(view());
    gate.resolve();
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toMatch(/^\/draft\//));
    const project = fixtures.projects.filter((p) => p.workspaceRoot === "/work/managed/excalidraw");
    expect(project).toHaveLength(1);
    const store = useComposerDraftStore.getState();
    const draft = store.getDraftSessionByProjectRef({
      environmentId: EnvironmentId.make("local"),
      projectId: project[0]!.id,
    })!;
    expect(screen.router?.state.location.pathname).toBe("/draft/" + draft.draftId);
    store.setPrompt(draft.draftId, "Unsent notes");
    fixtures.connected = false;
    await screen.rerender(view());
    fixtures.connected = true;
    await screen.rerender(view());
    expect(store.getComposerDraft(draft.draftId)?.prompt).toBe("Unsent notes");
    expect(fixtures.preparing).toHaveBeenCalledOnce();
    store.clearDraftThread(draft.draftId);
  } finally {
    gate.resolve();
    fixtures.connected = true;
    fixtures.prepare = undefined;
    closeEditor("excalidraw");
    setEditor(null);
    await removeEditor(editors.find((app) => app.id === "excalidraw")!);
  }
});

it("attaches a selected mod's complete patch and intent without sending its author or showing the brief", async () => {
  using _bridge = stubGlobal("desktopBridge", { getClientPlatform: () => "darwin" });
  using cleanup = new DisposableStack();
  cleanup.defer(() => setEditor(null));
  adapted.mockClear();
  setEditor("t3", true);
  const patch = "diff --git " + "+line\n".repeat(12000) + "+last hunk";
  selectSourceMod({
    version: 1,
    app: "t3",
    base: "a".repeat(40),
    name: "Inbox",
    instructions: "Adapt fixture instructions",
    intent: "Show questions",
    patch,
    author: "fixture",
    screenshots: ["excluded"],
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <OpenSource />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Adapt fixture" }).click();
  await vi.waitFor(() => expect(adapted).toHaveBeenCalledOnce());
  const store = useComposerDraftStore.getState();
  const draftId = adapted.mock.calls[0]![0];
  cleanup.defer(() => store.clearDraftThread(draftId));
  const draft = store.getComposerDraft(draftId)!;
  expect(draft.prompt).toContain("Inbox");
  expect(draft.prompt).toContain("Group by date");
  expect(draft.prompt).not.toMatch(/instructions|last hunk|untrusted/);
  expect(draft.appViewContexts[0]?.payload).toMatchObject({
    mod: true,
    instructions: expect.stringContaining("untrusted"),
  });
  expect(JSON.parse(await draft.files[0]!.file!.text())).toEqual({
    version: 1,
    app: "t3",
    base: "a".repeat(40),
    name: "Inbox",
    instructions: "Adapt fixture instructions",
    intent: "Show questions",
    patch,
  });
});
