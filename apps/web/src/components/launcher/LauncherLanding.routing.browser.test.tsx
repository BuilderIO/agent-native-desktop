import { setDesktopEventTransportForTest } from "~/lib/analytics";
import { createMemoryHistory } from "@tanstack/react-router";
import { useComposerDraftStore } from "~/composerDraftStore";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { addChatSidebarTab, useChatSidebarTabs } from "~/chatSidebarTabs";
import { useLauncherThreads } from "~/launcherThreadTabs";
import {
  currentWorkspaceAppMode,
  selectedWorkspaceAppKey,
  toggleWorkspaceAppChat,
  applyDispatchCatalog,
  DESKTOP_WORKSPACES,
  workspaceAppEntries,
  hideWorkspaceApp,
  shellAppKey,
} from "@agent-native/shell";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it keeps its first transform out of the timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { getRouter } from "~/router";
import { waitForProject } from "~/state/entities";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  dispatchedCommands,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { provideEditableAppProject } from "~/lib/editableAppProject";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { acquire, closeEditor, revealEditorChat, setWorkspaceInstalled } from "./library";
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

vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));

// Leave guest loading out of this no-provider routing test.
vi.mock(import("@agent-native/shell"), async (original) => ({
  ...(await original()),
  WorkspaceAppHost: () => null,
}));

const catalog = {
  builder: true,
  apps: DESKTOP_WORKSPACES[0]!.apps.map((app) => ({
    path: app.startPath,
    name: app.displayName,
  })),
};

const openScratchProject = async () => ({ environmentId: ENVIRONMENT_ID, id: PROJECT_ID });
vi.mock("~/hooks/useScratchProject", async (original) => ({
  ...(await original<typeof import("~/hooks/useScratchProject")>()),
  useScratchProject: () => ({
    scratchEnvironmentId: () => ENVIRONMENT_ID,
    scratchWorkspaceRootFor: () => null,
    openScratchProject,
  }),
}));

async function renderLauncher() {
  await using stack = new AsyncDisposableStack();
  const plain = { ...threadWithHistory("hi", 1), title: "hi" };
  stack.use(installFakeEnvironment([plain], { providers: [], acceptCommands: true }));
  const launch = vi.fn(() => Effect.never);
  stack.use(answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, launch));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    labsWarningAccepted: true,
  });
  const store = useComposerDraftStore.getState();
  const created = () => dispatchedCommands().filter((command) => command.type === "thread.create");
  const ref = (threadId: ThreadId) => ({ environmentId: ENVIRONMENT_ID, threadId });
  stack.defer(() => {
    for (const command of created()) store.clearDraftThread(ref(command.threadId));
    hideWorkspaceApp();
    applyDispatchCatalog(null);
    useLauncherThreads.setState(new Map(), true);
    // Unmounting AppRoot leaves the fake environment's thread shells alive.
    appAtomRegistry.reset();
  });
  applyDispatchCatalog(catalog);
  // These routing scenarios reopen apps already added to My Apps.
  for (const entry of workspaceAppEntries()) {
    if (["Mail", "Calendar", "Docs", "Clips"].includes(entry.displayName))
      setWorkspaceInstalled(entry, true);
  }
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await page.viewport(1240, 800);
  // AppRoot drives the in-memory router for the whole scenario.
  const app = stack.use(await render(<AppRoot router={router} />, { router: false }));
  await waitForProject(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID));
  const editor = page.getByTestId("composer-editor");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const path = (id: ThreadId) => "/" + ENVIRONMENT_ID + "/" + id;
  const draft = (id: ThreadId) => store.getComposerDraft(ref(id))?.prompt ?? "";
  function expectThread(id: ThreadId) {
    expect(router.state.location.pathname).toBe(path(id));
  }
  async function typePrompt(id: ThreadId, text: string) {
    await userEvent.click(editor);
    if (draft(id)) await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}");
    await userEvent.keyboard(text);
    await vi.waitFor(() => expect(draft(id)).toBe(text));
  }
  async function waitForRouteCommit() {
    // The URL updates before React commits. Only subscribe if the click returned mid-transition.
    if (router.state.status === "pending") {
      await new Promise<void>((resolve) => {
        const unsubscribe = router.subscribe("onResolved", () => {
          unsubscribe();
          resolve();
        });
      });
    }
    expect(router.state.status).toBe("idle");
    expect(router.state.resolvedLocation?.pathname).toBe(router.state.location.pathname);
  }
  async function showChat() {
    await waitForRouteCommit();
    if (currentWorkspaceAppMode() !== "panel") {
      await page
        .getByRole("navigation", { name: "Open apps", exact: true })
        .getByRole("button", { name: /^Chat(?: about .+)?$/ })
        .click();
    }
    await expect.element(editor).toBeVisible();
  }
  const canonicalNames: Record<string, string> = {
    Mail: "Agent-Native Mail",
    Calendar: "Agent-Native Calendar",
    Docs: "Agent-Native Docs",
    Clips: "Agent-Native Clips",
  };
  async function openFromHome(name: string, chat = true) {
    if (router.state.location.pathname !== "/") await button("My Apps").first().click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await page
      .getByRole("region", { name: "Apps", exact: true })
      .getByRole("button", { name: canonicalNames[name] ?? name, exact: true })
      .click();
    await vi.waitFor(() =>
      expect(router.state.location.pathname).toContain("/" + ENVIRONMENT_ID + "/"),
    );
    if (chat) await showChat();
    else await waitForRouteCommit();
    return ThreadId.make(router.state.location.pathname.split("/").at(-1)!);
  }
  async function openMailThreeTimes(existing?: { id: ThreadId; prompt: string }) {
    const before = created().length;
    for (let i = 0; i < 3; i++) {
      await openFromHome("Mail", false);
      expect(created()).toHaveLength(existing ? before : 1);
      const id = existing?.id ?? created()[0]!.threadId;
      expectThread(id);
      expect(draft(id)).toBe(existing?.prompt ?? "");
      await vi.waitFor(() => {
        const rows = Array.from(app.container.querySelectorAll("[data-thread-item]")).filter(
          (row) => row.textContent?.includes("Mail"),
        );
        expect(rows.map((row) => row.getAttribute("data-thread-item"))).toEqual([
          scopedThreadKey(ref(id)),
        ]);
      });
    }
  }
  async function shareDocsTab(clips: ThreadId) {
    await button("New tab").click();
    const picker = page.getByTestId("app-pane-picker");
    await expect.element(picker).toBeVisible();
    const docs = picker.getByRole("button", { name: "Agent-Native Docs", exact: true });
    if (!docs.query()) await picker.getByRole("button", { name: /Show all/ }).click();
    await docs.click();
    await expect.element(picker).not.toBeInTheDocument();
    await showChat();
    const entry = workspaceAppEntries().find((app) => app.displayName === "Docs")!;
    await vi.waitFor(() =>
      expect(useLauncherThreads.getState().get(scopedThreadKey(ref(clips)))?.active).toBe(
        "workspace:" + shellAppKey(entry),
      ),
    );
    expectThread(clips);
    await expect.element(editor).toHaveTextContent("amber");
  }

  async function clickRecent(id: ThreadId) {
    const key = scopedThreadKey(ref(id));
    // Recent rows can still slide past each other after the route commits.
    const row = await vi.waitFor(() => {
      const target = app.container.querySelector<HTMLElement>('[data-sidebar-row="' + key + '"]')!;
      const rect = target.getBoundingClientRect();
      expect(
        document
          .elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
          ?.closest("[data-sidebar-row]"),
      ).toBe(target);
      return target;
    });
    await page.elementLocator(row).click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(path(id)));
    await waitForRouteCommit();
    await vi.waitFor(() =>
      expect(
        app.container
          .querySelector("[data-sidebar-row][aria-current]")
          ?.getAttribute("data-sidebar-row"),
      ).toBe(key),
    );
  }

  async function selectRecent(id: ThreadId, text: string) {
    await clickRecent(id);
    await showChat();
    await expect.element(editor).toHaveTextContent(text);
    expect(draft(id)).toBe(text);
  }

  async function restoreDrafts() {
    // Drop the live strips and restore the persisted drafts and layouts.
    await button("My Apps").first().click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await act(async () => {
      window.dispatchEvent(new Event("beforeunload"));
      useLauncherThreads.setState(new Map(), true);
      using _noWrite = vi
        .spyOn(useComposerDraftStore.persist.getOptions().storage!, "setItem")
        .mockImplementation(() => {});
      useComposerDraftStore.setState({ draftsByThreadKey: {} });
      expect(created().every(({ threadId }) => draft(threadId) === "")).toBe(true);
      await useComposerDraftStore.persist.rehydrate();
    });
  }
  function expectNoSends() {
    expect(dispatchedCommands().some((command) => command.type === "message.dispatch")).toBe(false);
    expect(launch).not.toHaveBeenCalled();
  }
  const tabs = () =>
    Array.from(app.container.querySelectorAll("[data-launcher-tab-target]"), (node) => [
      node.textContent,
      node.hasAttribute("aria-current"),
    ]);
  const resources = stack.move();
  return {
    app,
    router,
    plain,
    clickRecent,
    created,
    draft,
    editor,
    expectThread,
    typePrompt,
    openMailThreeTimes,
    shareDocsTab,
    showChat,
    openFromHome,
    tabs,
    selectRecent,
    restoreDrafts,
    expectNoSends,
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}

it("appends a second My Apps launch and keeps the first Recent independent", async () => {
  await using launcher = await renderLauncher();
  const { tabs, openFromHome, clickRecent } = launcher;
  const calendar = await openFromHome("Calendar");
  const docs = await openFromHome("Docs");
  expect(tabs()).toEqual([
    ["Agent-Native Calendar", false],
    ["Agent-Native Docs", true],
  ]);
  await clickRecent(calendar);
  expect(tabs()).toEqual([["Agent-Native Calendar", true]]);
  await clickRecent(docs);
  expect(tabs()).toEqual([
    ["Agent-Native Calendar", false],
    ["Agent-Native Docs", true],
  ]);
  launcher.expectNoSends();
});

it("creates only one Mail Recent on three opens before typing", async () => {
  await using launcher = await renderLauncher();
  await launcher.openMailThreeTimes();
  expect(launcher.created()).toMatchObject([{ title: "Agent-Native Mail" }]);
  launcher.expectNoSends();
});

it("resolves an editable app's project once per open and keeps its existing chat", async () => {
  await using launcher = await renderLauncher();
  const provider = vi.fn(async () => ({
    project: { environmentId: ENVIRONMENT_ID, id: PROJECT_ID } as EnvironmentProject,
    workspace: "/edit/mail",
  }));
  using _provider = { [Symbol.dispose]: provideEditableAppProject(provider) };
  const mail = await launcher.openFromHome("Mail", false);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(launcher.created()).toMatchObject([{ projectId: PROJECT_ID, threadId: mail }]);
  await launcher.openFromHome("Mail", false);
  expect(provider).toHaveBeenCalledTimes(2);
  expect(launcher.created()).toHaveLength(1);
  launcher.expectNoSends();
});

it("reuses Mail on three opens after restoring independent Mail and Calendar drafts", async () => {
  await using launcher = await renderLauncher();
  const { created, draft, editor, showChat, openMailThreeTimes, openFromHome, typePrompt } =
    launcher;
  const mail = await openFromHome("Mail");
  await typePrompt(mail, "teal");
  const calendar = await openFromHome("Calendar");
  expect(calendar).not.toBe(mail);
  await typePrompt(calendar, "blue");
  const beforeRestore = created();
  expect(beforeRestore.map((command) => command.threadId)).toEqual([mail, calendar]);
  await launcher.restoreDrafts();
  await openMailThreeTimes({ id: mail, prompt: "teal" });
  await showChat();
  await expect.element(editor).toHaveTextContent("teal");
  expect([draft(mail), draft(calendar)]).toEqual(["teal", "blue"]);
  expect(created()).toEqual(beforeRestore);
  launcher.expectNoSends();
});

it.each(["live", "restored"])(
  "shares New tab in Clips but reopens the independent Docs conversation from My Apps (%s)",
  async (session) => {
    await using launcher = await renderLauncher();
    const {
      created,
      draft,
      editor,
      openFromHome,
      selectRecent,
      shareDocsTab,
      typePrompt,
      expectThread,
    } = launcher;
    await openFromHome("Clips");
    expect(created()).toHaveLength(1);
    const clips = created()[0]!.threadId;
    await typePrompt(clips, "amber");
    await shareDocsTab(clips);
    expect(created()).toHaveLength(1);

    await openFromHome("Docs");
    expect(created()).toHaveLength(2);
    const docs = created()[1]!.threadId;
    expect(docs).not.toBe(clips);
    expectThread(docs);
    expect(draft(docs)).toBe("");
    await expect.element(editor).not.toHaveTextContent("amber");
    await typePrompt(docs, "violet");

    if (session === "live") {
      await selectRecent(clips, "amber");
      await shareDocsTab(clips);
      await openFromHome("Docs");
      expectThread(docs);
      await expect.element(editor).toHaveTextContent("violet");
      await selectRecent(clips, "amber");
      await selectRecent(docs, "violet");
    } else {
      await launcher.restoreDrafts();
      await selectRecent(docs, "violet");
      await selectRecent(clips, "amber");
      await openFromHome("Docs");
      expectThread(docs);
      await expect.element(editor).toHaveTextContent("violet");
    }
    expect([draft(clips), draft(docs)]).toEqual(["amber", "violet"]);
    expect(created()).toHaveLength(2);
    launcher.expectNoSends();
  },
);

type Launcher = Awaited<ReturnType<typeof renderLauncher>>;

async function openEditor(launcher: Launcher, id: string, name: string) {
  const { router, created } = launcher;
  if (router.state.location.pathname !== "/")
    await page.getByRole("button", { name: "My Apps", exact: true }).first().click();
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
  await act(async () => {
    await acquire(
      { id, name, url: "about:blank", category: "Drawing", summary: "", source: "" },
      "open",
    );
  });
  await vi.waitFor(() => expect(router.state.location.pathname).toContain(ENVIRONMENT_ID));
  return created().at(-1)!.threadId;
}

// Calendar open as a full-page app with its chat pane closed, the state the switches return to.
async function openCalendar(launcher: Launcher) {
  const { editor, expectThread, openFromHome, clickRecent } = launcher;
  const calendar = await openFromHome("Calendar", false);
  if (currentWorkspaceAppMode() === "panel")
    await act(() => {
      toggleWorkspaceAppChat();
    });
  const expectCalendar = async () => {
    expectThread(calendar);
    expect(selectedWorkspaceAppKey()).toBe(
      shellAppKey(workspaceAppEntries().find((app) => app.displayName === "Calendar")!),
    );
    await expect.element(editor).not.toBeVisible();
  };
  await expectCalendar();
  await clickRecent(calendar);
  await expectCalendar();
  return { calendar, expectCalendar };
}

it("returns to Calendar from full-page editors through Recent and keeps their guest document", async () => {
  await using launcher = await renderLauncher();
  const { app, editor, clickRecent } = launcher;
  try {
    const photo = await openEditor(launcher, "photocraft", "PhotoCraft");
    const draw = await openEditor(launcher, "excalidraw", "Excalidraw");
    const frame = () =>
      app.container.querySelector<HTMLIFrameElement>('[data-style-tab="excalidraw"] iframe')!;
    const drawing = frame().contentDocument!;
    drawing.body.dataset.unsaved = "ink";
    const { calendar, expectCalendar } = await openCalendar(launcher);
    for (const [id, name] of [
      [photo, "PhotoCraft"],
      [draw, "Excalidraw"],
    ] as const) {
      await clickRecent(id);
      await expect
        .element(
          page
            .getByRole("navigation", { name: "Open apps" })
            .getByRole("button", { name, exact: true }),
        )
        .toHaveAttribute("aria-current", "page");
      expect(selectedWorkspaceAppKey()).toBeNull();
      await expect.element(editor).not.toBeVisible();
      await clickRecent(calendar);
      await expectCalendar();
    }
    await clickRecent(draw);
    expect(frame().contentDocument).toBe(drawing);
    expect(drawing.body.dataset.unsaved).toBe("ink");
    launcher.expectNoSends();
  } finally {
    await act(() => {
      closeEditor("photocraft");
      closeEditor("excalidraw");
    });
  }
});

it("switches between Calendar, Docs and an ordinary chat through Recent without losing either draft", async () => {
  await using launcher = await renderLauncher();
  const { router, plain, openFromHome, editor, clickRecent, expectThread } = launcher;
  const docs = await openFromHome("Docs");
  await launcher.typePrompt(docs, "amber");
  const { calendar, expectCalendar } = await openCalendar(launcher);
  await clickRecent(plain.id);
  expect(selectedWorkspaceAppKey()).toBeNull();
  await expect.element(editor).toBeVisible();
  await launcher.typePrompt(plain.id, "hi there");
  await act(() => router.history.back());
  await vi.waitFor(() => expectThread(calendar));
  await expectCalendar();
  await clickRecent(docs);
  await expect.element(editor).toBeVisible();
  await expect.element(editor).toHaveTextContent("amber");
  await clickRecent(calendar);
  await expectCalendar();
  await launcher.showChat();
  await clickRecent(plain.id);
  await expect.element(editor).toHaveTextContent("hi there");
  await clickRecent(calendar);
  await expect.element(editor).toBeVisible();
  launcher.expectNoSends();
});

it("restores each Recent's selected tabs, closed pane and chat after losing window-local state", async () => {
  await using launcher = await renderLauncher();
  const { clickRecent, editor, openFromHome, typePrompt, shareDocsTab, tabs } = launcher;
  const button = (name: string) =>
    page.getByRole("navigation", { name: "Open apps" }).getByRole("button", { name, exact: true });
  const calendar = await openFromHome("Calendar");
  await typePrompt(calendar, "amber");
  await shareDocsTab(calendar);
  await act(() => {
    toggleWorkspaceAppChat();
  });
  await expect.element(editor).not.toBeVisible();
  const docs = await openFromHome("Docs");
  await typePrompt(docs, "violet");
  await launcher.restoreDrafts();
  await clickRecent(calendar);
  await vi.waitFor(() =>
    expect(tabs()).toEqual([
      ["Agent-Native Calendar", false],
      ["Agent-Native Docs", true],
    ]),
  );
  await expect.element(editor).not.toBeVisible();
  await clickRecent(docs);
  expect(tabs()).toEqual([["Agent-Native Docs", true]]);
  await expect.element(editor).toBeVisible();
  await expect.element(editor).toHaveTextContent("violet");
  await button("Hide app pane").click();
  await clickRecent(calendar);
  await button("Agent-Native Calendar").click();
  await button("Close Agent-Native Docs").click();
  await vi.waitFor(() => expect(tabs()).toEqual([["Agent-Native Calendar", true]]));
  await launcher.restoreDrafts();
  await clickRecent(docs);
  expect(tabs()).toEqual([]);
  expect(selectedWorkspaceAppKey()).toBeNull();
  await expect.element(editor).toHaveTextContent("violet");
  await clickRecent(calendar);
  expect(tabs()).toEqual([["Agent-Native Calendar", true]]);
  await expect.element(editor).not.toBeVisible();
  await launcher.showChat();
  await expect.element(editor).toHaveTextContent("amber");
  launcher.expectNoSends();
});

it("restores each sibling chat's selected editor and draft from the chat tabs and Recent", async () => {
  await using launcher = await renderLauncher();
  const { app, typePrompt, editor, expectThread, clickRecent } = launcher;
  const key = (threadId: ThreadId) => scopedThreadKey({ environmentId: ENVIRONMENT_ID, threadId });
  const previous = useChatSidebarTabs.getState();
  try {
    const photo = await openEditor(launcher, "photocraft", "PhotoCraft");
    await clickRecent(photo);
    await act(() => revealEditorChat());
    await vi.waitFor(() => expect(useLauncherThreads.getState().get(key(photo))?.chat).toBe(true));
    await expect.element(editor).toBeVisible();
    await typePrompt(photo, "Keep my photo");
    const draw = await openEditor(launcher, "excalidraw", "Excalidraw");
    await clickRecent(draw);
    await act(() => revealEditorChat());
    await expect.element(editor).toBeVisible();
    await typePrompt(draw, "Keep my drawing");
    const frame = () =>
      app.container.querySelector<HTMLIFrameElement>('[data-style-tab="excalidraw"] iframe')!;
    const document = frame().contentDocument!;
    document.body.dataset.unsaved = "ink";
    await act(() => addChatSidebarTab(key(photo), key(draw)));
    for (const [id, name, text] of [
      [photo, "PhotoCraft", "Keep my photo"],
      [draw, "Excalidraw", "Keep my drawing"],
    ] as const) {
      const other = app.container.querySelector<HTMLButtonElement>(
        "[data-chat-sidebar-tab]:not([aria-current])",
      )!;
      await page.elementLocator(other).click();
      await vi.waitFor(() => expectThread(id));
      await expect.element(editor).toHaveTextContent(text);
      await expect
        .element(
          page
            .getByRole("navigation", { name: "Open apps" })
            .getByRole("button", { name, exact: true }),
        )
        .toHaveAttribute("aria-current", "page");
    }
    await clickRecent(photo);
    await expect.element(editor).toHaveTextContent("Keep my photo");
    await clickRecent(draw);
    await expect.element(editor).toHaveTextContent("Keep my drawing");
    expect(frame()).toBeVisible();
    expect(frame().contentDocument).toBe(document);
    expect(document.body.dataset.unsaved).toBe("ink");
    launcher.expectNoSends();
  } finally {
    await act(() => {
      useChatSidebarTabs.setState(previous, true);
      closeEditor("photocraft");
      closeEditor("excalidraw");
    });
  }
});

it("opens this chat's permission picker and local editing setting without changing either", async () => {
  const thread = threadWithHistory("mod-controls", 1);
  const items = thread.items.map((item) =>
    item.type === "assistant_message"
      ? {
          ...item,
          text: "[Grant access](#an-permissions) or [Apply](#an-local-app-editing). [Unknown](#an-permissions?chat=other)",
        }
      : item,
  );
  using _environment = installFakeEnvironment([{ ...thread, items, runtimeMode: "auto" }]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    labsWarningAccepted: true,
  });
  const path = "/" + ENVIRONMENT_ID + "/" + thread.id;
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  await page.viewport(1240, 800);
  await using _app = await render(<AppRoot router={router} />, { router: false }); // AppRoot owns its router.
  const permissions = page.getByRole("button", { name: "Permissions", exact: true });
  await expect.element(permissions).toBeVisible();
  await expect.element(page.getByText("Grant access")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Unknown" })).not.toBeInTheDocument();
  const auto = page.getByRole("menuitemradio", { name: "Auto", exact: true });
  await expect.element(auto).not.toBeInTheDocument();
  expect(router.state.location.pathname).toBe(path);
  await userEvent.click(permissions);
  await expect.element(auto).toHaveAttribute("aria-checked", "true");
  await expect.element(page.getByRole("menuitemradio", { name: "Full access" })).toBeVisible();
  await userEvent.keyboard("{Escape}{Escape}");
  await userEvent.click(page.getByRole("button", { name: "Local app editing", exact: true }));
  const editing = page.getByRole("switch", { name: "Local app editing" });
  await expect.element(editing).toBeVisible();
  await expect.element(editing).toHaveAttribute("aria-checked", "false");
  expect(router.state.location.pathname).toBe("/settings/labs");
  expect(router.state.location.search.machine).toBe(ENVIRONMENT_ID);
});

it("keeps Welcome closed while provider settings load, then allows a deliberate return", async () => {
  using _environment = installFakeEnvironment([], { providers: [] });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    labsWarningAccepted: true,
  });
  const router = getRouter(createMemoryHistory({ initialEntries: ["/welcome"] }));
  const target = router.routesById["/_chat/settings/providers"];
  const ready = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const previous = target.options.loader;
  target.options.loader = () => {
    entered.resolve();
    return ready.promise;
  };
  try {
    await router.load();
    // AppRoot owns the production router.
    await using app = await render(<AppRoot router={router} />, { router: false });
    const more = app.getByRole("button", { name: "More providers" });
    await expect.element(more).toBeVisible();
    const events: string[] = [];
    setDesktopEventTransportForTest((_, input) => {
      if (input.event.startsWith("onboarding.")) events.push(input.event);
    });
    await more.click();
    await act(() => entered.promise);
    expect(router.state.location.pathname).toBe("/settings/providers");
    expect(more.query()).toBeNull();
    await act(() => ready.resolve());
    // The first visit loads the settings page, which can take over a second on a busy machine.
    await vi.waitFor(
      () => expect(router.state.resolvedLocation?.pathname).toBe("/settings/providers"),
      { timeout: 10_000 },
    );
    expect(events).toEqual(["onboarding.plan_selected"]);

    await act(() => router.navigate({ to: "/welcome" }));
    await expect.element(more).toBeVisible();
    expect(events.filter((event) => event === "onboarding.started")).toHaveLength(1);
  } finally {
    ready.resolve();
    if (previous) target.options.loader = previous;
    else delete target.options.loader;
    setDesktopEventTransportForTest(null);
    appAtomRegistry.reset();
  }
});
