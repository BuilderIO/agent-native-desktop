import { currentAppSelection, publishAppSelection } from "@agent-native/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { threadAppKeyForRoute } from "~/appChatStore";
import { showThreadTab, useLauncherThreads } from "~/launcherThreadTabs";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { dispatchMenuAction, registerMenuAction } from "~/shortcuts/dispatcher";
import { act, render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { TooltipProvider } from "../ui/tooltip";
import { forgetEditorChats } from "./useEditorChat";
import { LauncherTabs } from "./LauncherTabs";
import {
  acquire,
  activeEditor,
  liveTab,
  closeEditor,
  editors,
  setEditor,
  t3App,
  toggleDrawer,
  toggleEditorChat,
} from "./library";

vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  hasT3: true,
  source: vi.fn(async () => ({})),
}));

const fixture = vi.hoisted(() => ({ environment: "local", archived: false }));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  usePrimaryEnvironmentId: () => fixture.environment,
}));
vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  readThreadShell: () => ({ archivedAt: fixture.archived ? "now" : null, deletedAt: null }),
}));

it("returns each editor document to its own draft or promoted conversation", async () => {
  const root = createRootRoute({
    component: () => (
      <GTProvider locale="en" translations={{ en: {} }}>
        <TooltipProvider>
          <SidebarProvider>
            <LauncherTabs />
          </SidebarProvider>
        </TooltipProvider>
      </GTProvider>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren(
      ["/", "/draft/$draftId", "/$environmentId/$threadId"].map((path) =>
        createRoute({ getParentRoute: () => root, path }),
      ),
    ),
  });
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  const drafts = useComposerDraftStore.getState();
  const created: DraftId[] = [];
  const start = () => {
    const draftId = DraftId.make("chat-" + (created.length + 1));
    created.push(draftId);
    drafts.setProjectDraftThreadId(
      {
        environmentId: EnvironmentId.make(fixture.environment),
        projectId: ProjectId.make("scratch"),
      },
      draftId,
    );
    // This fixture mounts only the strip. Supply the app tabs normally owned by the chat route.
    const key = threadAppKeyForRoute({ kind: "draft", draftId });
    const active = activeEditor();
    if (key && active) {
      const tabs = [photo, fig, copy, t3App]
        .filter((app) => liveTab(app.id))
        .map((app) => `editor:${app.id}` as const);
      showThreadTab(key, `editor:${active}`, true, undefined, tabs);
    }
    void router.navigate({ to: "/draft/$draftId", params: { draftId } });
  };
  const previousTabs = useLauncherThreads.getState();
  const unregister = registerMenuAction("chat.new", start);
  const click = async (name: string) => {
    const button = screen.getByRole("button", { name, exact: true });
    await expect.element(button).toBeVisible();
    await act(() => (button.element() as HTMLButtonElement).click());
  };
  // The chat pane header owns Hide chat; the tab strip only reopens it.
  const hideChat = () => act(() => toggleEditorChat());
  const switchSeparately = async (name: string) => {
    if (!screen.container.querySelector('button[aria-label="Chat"]')) await hideChat();
    // Leave the thread before switching documents. Its own tab strip keeps a single chat.
    await act(() => router.navigate({ to: "/", search: {} }));
    await click(name);
  };
  // The + opens My Apps inside the pane: the route and the open conversation stay put.
  const opensPicker = async () => {
    await click("New tab");
    await expect
      .element(screen.getByRole("button", { name: "New tab", exact: true }))
      .toHaveAttribute("aria-expanded", "true");
  };
  const at = (path: string) => vi.waitFor(() => expect(router.state.location.pathname).toBe(path));
  const select = (id: string, documentId: string, layer = "1") =>
    act(() =>
      publishAppSelection("editor:" + id, id, id, {
        documentId,
        id: layer,
        kind: "layer",
        title: "Cover",
      }),
    );
  const photo = editors.find((app) => app.id === "photocraft")!;
  const fig = editors.find((app) => app.id === "figcraft")!;
  const copy = { ...photo, id: "photo-copy-42", name: "Cover.png", url: "about:blank" };
  try {
    await act(() => acquire({ ...fig, url: "about:blank" }, "open"));
    await act(() => acquire({ ...photo, url: "about:blank" }, "open"));
    await select(photo.id, "1");
    await select(fig.id, "1");
    await click("Chat");
    await at("/draft/chat-1");
    drafts.setPrompt(created[0]!, "photo follow-up");
    await switchSeparately(fig.name);
    await click("Chat");
    await at("/draft/chat-2");
    drafts.setPrompt(created[1]!, "fig draft");
    await switchSeparately(photo.name);
    await select(photo.id, "1", "2");
    await click("Chat");
    await at("/draft/chat-1");
    expect(drafts.getComposerDraft(created[0]!)?.prompt).toBe("photo follow-up");
    await hideChat();
    await click("Chat");
    await at("/draft/chat-1");
    await switchSeparately(fig.name);
    drafts.markDraftThreadPromoting(created[0]!, {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("photo-turn"),
    });
    await click("Chat");
    await at("/draft/chat-2");
    expect(drafts.getComposerDraft(created[1]!)?.prompt).toBe("fig draft");
    drafts.finalizePromotedDraftThread(created[0]!);
    expect(drafts.getDraftSession(created[0]!)).toBeNull();
    await switchSeparately(photo.name);
    await click("Chat");
    await at("/local/photo-turn");
    const thread = {
      environmentId: EnvironmentId.make("local"),
      threadId: ThreadId.make("photo-turn"),
    };
    drafts.setPrompt(thread, "unsent after the reply");
    await select(photo.id, "2");
    await at("/");
    await click("Chat");
    await at("/draft/chat-3");
    await select(photo.id, "1");
    await at("/");
    await click("Chat");
    await at("/local/photo-turn");
    expect(drafts.getComposerDraft(thread)?.prompt).toBe("unsent after the reply");
    fixture.archived = true;
    await switchSeparately(fig.name);
    await switchSeparately(photo.name);
    await click("Chat");
    await at("/draft/chat-4");

    // An explicit New chat replaces the canvas route. A source chat never does.
    await act(start);
    await at("/draft/chat-5");
    drafts.setPrompt(created[4]!, "keep this canvas draft");
    // Hide the chat beside the drawer, as an explicit choice.
    await act(() => {
      toggleDrawer();
      toggleEditorChat();
    });
    await act(start);
    await at("/draft/chat-6");
    await act(() => setEditor(photo.id, true, "/source"));
    await switchSeparately(fig.name);
    await switchSeparately(photo.name);
    await click("Chat");
    await at("/draft/chat-5");

    await act(() => acquire(copy, "open"));
    await act(() => setEditor(copy.id, true));
    await at("/");
    await select(copy.id, "1");
    await click("Chat");
    await at("/draft/chat-7");
    await switchSeparately(photo.name);
    await click("Chat");
    await at("/draft/chat-5");
    await switchSeparately(fig.name);
    fixture.environment = "other";
    await switchSeparately(photo.name);
    await click("Chat");
    await at("/draft/chat-8");
    await switchSeparately(fig.name);
    fixture.environment = "local";
    await switchSeparately(photo.name);
    await click("Chat");
    await at("/draft/chat-5");
    await switchSeparately(fig.name);
    forgetEditorChats(photo.id);
    await switchSeparately(photo.name);
    await click("Chat");
    await at("/draft/chat-9");
    await switchSeparately(fig.name);
    drafts.clearDraftThread(created[8]!);
    await switchSeparately(photo.name);
    await click("Chat");
    await at("/draft/chat-10");

    await click(fig.name);
    await at("/draft/chat-10");
    expect(screen.container.querySelector('button[aria-label="Chat"]')).toBeNull();
    await click(photo.name);
    await at("/draft/chat-10");
    expect(created).toHaveLength(10);
    drafts.setPrompt(created[9]!, "photo draft before opening T3");

    await opensPicker();
    await act(() => acquire(t3App, "open"));
    await click("Chat");
    await at("/draft/chat-11");
    await hideChat();
    await click("Chat");
    await at("/draft/chat-11");
    expect(screen.container.querySelector('button[aria-label="Chat"]')).toBeNull();
    await click(photo.name);
    await at("/draft/chat-11");

    const selectedTab = () =>
      screen.container.querySelector('[data-launcher-tab-target][aria-current="page"]')
        ?.textContent;
    // Chat navigation shortcuts belong to the sidebar; the app tab strip never takes them.
    const tabBefore = selectedTab();
    for (const command of ["thread.previous", "thread.next", "thread.jump.1", "thread.jump.9"]) {
      await act(() => dispatchMenuAction(command));
      expect(selectedTab()).toBe(tabBefore);
    }

    // Focused guest webviews forward the new-tab shortcut as a menu action.
    await act(() => dispatchMenuAction("workspaceApp.newTab"));
    await expect
      .element(screen.getByRole("button", { name: "New tab", exact: true }))
      .toHaveAttribute("aria-expanded", "true");
    await at("/draft/chat-11");
    // Reopening the chat on the same tab keeps the conversation; another canvas returns to its own.
    await switchSeparately(fig.name);
    await switchSeparately(photo.name);
    await click("Chat");
    await at("/draft/chat-10");
    // Start and two open documents all have an empty layer selection.
    const showPhoto = (documentId: string | null) =>
      act(() => publishAppSelection("editor:" + photo.id, photo.id, photo.name, null, documentId));
    await switchSeparately(fig.name);
    await showPhoto(null);
    await switchSeparately(photo.name);
    await click("Chat");
    await at("/draft/chat-12");
    drafts.setPrompt(created[11]!, "start screen");
    await switchSeparately(fig.name);
    await switchSeparately(photo.name);
    await click("Chat");
    await at("/draft/chat-12");
    expect(currentAppSelection("editor:" + photo.id)).toBeNull();
    await showPhoto("1");
    await at("/");
    await click("Chat");
    await at("/draft/chat-10");
    await select(photo.id, "1");
    await showPhoto("1");
    await at("/draft/chat-10");
    await showPhoto("2");
    await at("/");
    await click("Chat");
    await at("/draft/chat-13");
    await showPhoto(null);
    await at("/");
    await click("Chat");
    await at("/draft/chat-12");
    expect(drafts.getComposerDraft(created[11]!)?.prompt).toBe("start screen");
    expect(currentAppSelection("editor:" + photo.id)).toBeNull();
    await opensPicker();
  } finally {
    unregister();
    await act(() => {
      useLauncherThreads.setState(previousTabs, true);
      setEditor(null);
      for (const app of [photo, fig, copy, t3App]) {
        forgetEditorChats(app.id);
        closeEditor(app.id);
        publishAppSelection("editor:" + app.id, app.id, app.name, null);
      }
      for (const draft of created) drafts.clearDraftThread(draft);
    });
  }
});
