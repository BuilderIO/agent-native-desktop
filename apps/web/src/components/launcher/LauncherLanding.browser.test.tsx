import { createMemoryHistory } from "@tanstack/react-router";
import { layoutStorage } from "@agent-native/shell/layoutPreferences";
import { appThread, launchTab } from "./appThread";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ORCHESTRATION_V2_WS_METHODS, type ThreadId, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { enableLauncherPreview } from "~/lib/appLauncher";
import { useLauncherThreads } from "~/launcherThreadTabs";
import {
  currentWorkspaceAppMode,
  applyDispatchCatalog,
  DESKTOP_WORKSPACES,
  workspaceAppEntries,
  openWorkspaceApp,
  hideWorkspaceApp,
  shellAppKey,
  toggleWorkspaceAppChat,
} from "@agent-native/shell";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it keeps its first transform out of the timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { waitForProject } from "~/state/entities";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  dispatchedCommands,
  setFakeProviders,
  answerRpc,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";

// Exercise the production launcher, routing and composer with a fake socket and controlled scratch creation.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));

const catalog = {
  builder: true,
  apps: DESKTOP_WORKSPACES[0]!.apps.map((app) => ({
    path: app.startPath,
    name: app.displayName,
  })),
};

const project = { environmentId: ENVIRONMENT_ID, id: PROJECT_ID };
const openScratchProject = vi.fn(async (): Promise<typeof project | null> => project);
vi.mock("~/hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    scratchEnvironmentId: () => ENVIRONMENT_ID,
    scratchWorkspaceRootFor: () => null,
    openScratchProject,
  }),
}));

it("lets me type in a new Docs chat before its guest loads and keeps the draft when hidden", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  openScratchProject.mockClear();
  // Fresh drafts wait for the workspace's t3.json defaults before first send.
  using _file = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.succeed({
      relativePath: "t3.json",
      byteLength: 0,
      contents: "",
      truncated: false,
      exists: false,
    }),
  );
  const sent = () => dispatchedCommands().filter((command) => command.type === "message.dispatch");
  const launches: string[] = [];
  using _send = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.launchThread,
    (input: { initialMessage?: { text: string } }) => {
      launches.push(input.initialMessage?.text ?? "");
      return Effect.never;
    },
  );
  enableLauncherPreview();
  try {
    applyDispatchCatalog(catalog);
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await page.viewport(1240, 800);
    await using app = await render(<AppRoot router={router} />, { router: false });
    const scratch = await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const docs = workspaceAppEntries().find((app) => app.displayName === "Docs")!;
    expect(docs).toBeDefined();
    const pending = Promise.withResolvers<typeof project | null>();
    openScratchProject.mockReturnValueOnce(pending.promise);
    await act(async () => {
      await openWorkspaceApp(docs, "fullPage", { persist: false });
    });
    await vi.waitFor(() => expect(openScratchProject).toHaveBeenCalledOnce(), { timeout: 3000 });
    await act(() => {
      toggleWorkspaceAppChat();
    });
    expect(app.container.textContent).not.toContain("Start a chat");
    await act(() => pending.resolve(null));
    await expect.element(page.getByText("Couldn’t start a new thread")).toBeVisible();
    expect(dispatchedCommands().filter((command) => command.type === "thread.create")).toHaveLength(
      0,
    );
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    const editor = page.getByTestId("composer-editor");
    await expect.element(editor).toBeVisible();
    const path = router.state.location.pathname;
    const created = dispatchedCommands().filter((command) => command.type === "thread.create");
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ originApp: shellAppKey(docs), title: "Docs" });
    expect(path).toBe("/" + ENVIRONMENT_ID + "/" + created[0]!.threadId);
    expect(sent()).toEqual([]);
    expect(launches).toEqual([]);
    await act(() => setFakeProviders([CODEX_PROVIDER]));
    expect([...useLauncherThreads.getState().values()]).toMatchObject([
      { active: "workspace:" + shellAppKey(docs), chat: true },
    ]);
    await userEvent.click(editor);
    await userEvent.keyboard("Summarize this document");
    await act(() => {
      toggleWorkspaceAppChat();
    });
    await expect.element(editor).not.toBeVisible();
    await act(() => {
      toggleWorkspaceAppChat();
    });
    await expect.element(editor).toBeVisible();
    await expect.element(editor).toHaveTextContent("Summarize this document");
    expect(router.state.location.pathname).toBe(path);
    expect(openScratchProject).toHaveBeenCalledTimes(2);
    expect(sent()).toEqual([]);
    expect(launches).toEqual([]);
    const docsRef = { environmentId: ENVIRONMENT_ID, threadId: created[0]!.threadId };
    const key = scopedThreadKey(docsRef);
    // Drop the whole window-local tab strip, then revisit the original route.
    await act(async () => {
      hideWorkspaceApp();
      await router.navigate({ to: "/", search: {} });
      useLauncherThreads.setState(new Map(), true);
      applyDispatchCatalog({ ...catalog, apps: catalog.apps.filter((app) => app.name !== "Docs") });
      await router.navigate({ to: "/$environmentId/$threadId", params: docsRef });
    });
    expect(workspaceAppEntries().some((app) => app.displayName === "Docs")).toBe(false);
    expect(useLauncherThreads.getState().has(key)).toBe(false);
    expect(
      app.container.querySelectorAll('[data-thread-item="' + key + '"] [data-app-icon]'),
    ).toHaveLength(1);
    await act(() => {
      applyDispatchCatalog(catalog);
    });
    await vi.waitFor(() =>
      expect(useLauncherThreads.getState().get(key)?.active).toBe("workspace:" + shellAppKey(docs)),
    );
    await expect.element(editor).toHaveTextContent("Summarize this document");
    expect(
      await appThread(scratch, `workspace:${shellAppKey(docs)}`, docs.displayName, docs),
    ).toEqual(docsRef);
    await userEvent.click(editor);
    await userEvent.keyboard("{End}{Enter}");
    await vi.waitFor(
      () =>
        expect(sent()).toMatchObject([
          { text: "Summarize this document", threadId: created[0]!.threadId },
        ]),
      { timeout: 4000 },
    );
    expect(launches).toEqual([]);
    expect(dispatchedCommands().filter((command) => command.type === "thread.create")).toHaveLength(
      1,
    );
    const [first, second] = await Promise.all([
      appThread(scratch, "editor:figcraft", "FigCraft", null),
      appThread(scratch, "editor:figcraft", "FigCraft", null),
    ]);
    expect(first).toEqual(second);
    expect(launchTab(scopedThreadKey(first))).toBe("editor:figcraft");
    const persisted = JSON.parse(layoutStorage.getItem("agent-native:app-chats:v1")!);
    expect(persisted.state.launchByThread[scopedThreadKey(first)]).toEqual({ editor: "figcraft" });
    expect(persisted.state.launchByThread[key].workspace).not.toHaveProperty("url");
    expect(await appThread(scratch, "editor:figcraft", "FigCraft", null)).toEqual(first);
    const clips = workspaceAppEntries().find((app) => app.displayName === "Clips")!;
    const draftId = DraftId.make("older-clips");
    const store = useComposerDraftStore.getState();
    store.setLogicalProjectDraftThreadId(
      "old-clips",
      scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID),
      draftId,
      { originApp: shellAppKey(clips) },
    );
    store.setPrompt(draftId, "Keep this older note");
    const oldId = store.getDraftSession(draftId)!.threadId;
    const restored = await appThread(
      scratch,
      `workspace:${shellAppKey(clips)}`,
      clips.displayName,
      clips,
    );
    expect(restored.threadId).toBe(oldId);
    expect(store.getComposerDraft(restored)?.prompt).toBe("Keep this older note");
    expect(store.getDraftSession(draftId)).toBeNull();
    expect(dispatchedCommands().filter((command) => command.type === "thread.create")).toHaveLength(
      3,
    );
    expect(sent()).toHaveLength(1);
    store.clearDraftThread(restored);
  } finally {
    hideWorkspaceApp();
    applyDispatchCatalog(null);
    localStorage.removeItem("agent-native:launcher-preview");
    useLauncherThreads.setState(new Map(), true);
  }
});

it("keeps New tab in Clips and reopens the independent Docs conversation from My Apps", async () => {
  using _environment = installFakeEnvironment([], { providers: [], acceptCommands: true });
  const launch = vi.fn(() => Effect.never);
  using _noLaunch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  enableLauncherPreview();
  const store = useComposerDraftStore.getState();
  const created = () => dispatchedCommands().filter((command) => command.type === "thread.create");
  const ref = (threadId: ThreadId) => ({ environmentId: ENVIRONMENT_ID, threadId });
  try {
    applyDispatchCatalog(catalog);
    const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
    await router.load();
    await page.viewport(1240, 800);
    await using app = await render(<AppRoot router={router} />, { router: false });
    await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
    const editor = page.getByTestId("composer-editor");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const path = (id: ThreadId) => "/" + ENVIRONMENT_ID + "/" + id;
    const draft = (id: ThreadId) => store.getComposerDraft(ref(id))?.prompt ?? "";
    async function showChat() {
      await vi.waitFor(() => expect(router.state.status).toBe("idle"));
      if (currentWorkspaceAppMode() !== "panel") await button("Chat").click();
      await expect.element(editor).toBeVisible();
    }
    async function openFromHome(name: string) {
      if (router.state.location.pathname !== "/") await button("My Apps").first().click();
      await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
      await page
        .getByRole("region", { name: "Apps", exact: true })
        .getByRole("button", { name, exact: true })
        .click();
      await vi.waitFor(() =>
        expect(router.state.location.pathname).toContain("/" + ENVIRONMENT_ID + "/"),
      );
      await showChat();
    }
    async function selectRecent(id: ThreadId, text: string) {
      const key = scopedThreadKey(ref(id));
      const row = app.container.querySelector<HTMLElement>('[data-sidebar-row="' + key + '"]')!;
      await page.elementLocator(row).click();
      await vi.waitFor(() => expect(router.state.location.pathname).toBe(path(id)));
      await showChat();
      await expect.element(editor).toHaveTextContent(text);
      expect(draft(id)).toBe(text);
    }
    async function shareDocsTab(clips: ThreadId) {
      await button("New tab").click();
      const picker = page.getByTestId("app-pane-picker");
      await expect.element(picker).toBeVisible();
      const docs = picker.getByRole("button", { name: "Docs", exact: true });
      if (!docs.query()) await picker.getByRole("button", { name: /Show all/ }).click();
      await docs.click();
      await expect.element(picker).not.toBeInTheDocument();
      await showChat();
      const entry = workspaceAppEntries().find((app) => app.displayName === "Docs")!;
      expect(useLauncherThreads.getState().get(scopedThreadKey(ref(clips)))?.active).toBe(
        "workspace:" + shellAppKey(entry),
      );
      expect(router.state.location.pathname).toBe(path(clips));
      await expect.element(editor).toHaveTextContent("amber");
    }

    await openFromHome("Clips");
    const clips = created()[0]!.threadId;
    await userEvent.click(editor);
    await userEvent.keyboard("amber");
    await shareDocsTab(clips);
    expect(created()).toHaveLength(1);

    await openFromHome("Docs");
    expect(created()).toHaveLength(2);
    const docs = created()[1]!.threadId;
    expect(docs).not.toBe(clips);
    expect(router.state.location.pathname).toBe(path(docs));
    expect(draft(docs)).toBe("");
    await expect.element(editor).not.toHaveTextContent("amber");
    await userEvent.click(editor);
    await userEvent.keyboard("violet");
    await vi.waitFor(() => expect(draft(docs)).toBe("violet"));

    await selectRecent(clips, "amber");
    await shareDocsTab(clips);
    await openFromHome("Docs");
    expect(router.state.location.pathname).toBe(path(docs));
    await expect.element(editor).toHaveTextContent("violet");
    await selectRecent(clips, "amber");
    await selectRecent(docs, "violet");

    // Simulate a fresh window with only the persisted composer state.
    await button("My Apps").first().click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await act(async () => {
      window.dispatchEvent(new Event("beforeunload"));
      useLauncherThreads.setState(new Map(), true);
      using _noWrite = vi
        .spyOn(useComposerDraftStore.persist.getOptions().storage!, "setItem")
        .mockImplementation(() => {});
      useComposerDraftStore.setState({ draftsByThreadKey: {} });
      expect([draft(clips), draft(docs)]).toEqual(["", ""]);
      await useComposerDraftStore.persist.rehydrate();
    });
    await selectRecent(docs, "violet");
    await selectRecent(clips, "amber");
    await openFromHome("Docs");
    expect(router.state.location.pathname).toBe(path(docs));
    await expect.element(editor).toHaveTextContent("violet");
    expect(created()).toHaveLength(2);
    expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
    expect(launch).not.toHaveBeenCalled();
  } finally {
    for (const command of created()) store.clearDraftThread(ref(command.threadId));
    hideWorkspaceApp();
    applyDispatchCatalog(null);
    localStorage.removeItem("agent-native:launcher-preview");
    useLauncherThreads.setState(new Map(), true);
  }
});
