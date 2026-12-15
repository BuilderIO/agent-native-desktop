import { shellAppKey, workspaceAppEntries } from "@agent-native/shell";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import {
  forgetThreadTab,
  hideThreadTabs,
  showThreadTab,
  useLauncherThreads,
} from "../launcherThreadTabs";
import { artcraftIcons } from "./launcher/icons";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { enableLauncherPreview } from "../lib/appLauncher";
import { selectLauncherPage } from "./launcher/library";
import { act, render } from "../../test/render";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { useProjects, useQuietThreadShells } from "../state/entities";
import { useUiStateStore } from "../uiStateStore";
import { makeThreadFixture } from "../test-fixtures";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";

import "~/index.css";

// The desktop shell adds the native Browser row.
vi.mock(import("../env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock("../state/entities", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const project: Project = {
  id: ProjectId.make("active"),
  environmentId: EnvironmentId.make("local"),
  title: "active",
  workspaceRoot: "/projects/active",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};

function enableLauncher(stack: DisposableStack) {
  const key = "agent-native:launcher-preview";
  const previous = localStorage.getItem(key);
  enableLauncherPreview();
  stack.defer(() => {
    selectLauncherPage("home");
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  });
}

function renderSidebar(
  stack: DisposableStack,
  count: number,
  pinned: boolean,
  title = project.title,
) {
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: { preview: {} },
  });
  stack.defer(() => Reflect.deleteProperty(window, "desktopBridge"));
  stack.defer(() => useUiStateStore.getState().setAppsSectionCollapsed(false));
  stack.defer(() => useUiStateStore.getState().setChatsSectionCollapsed(false));
  useUiStateStore.getState().setAppsSectionCollapsed(false);
  useUiStateStore.getState().setChatsSectionCollapsed(false);
  vi.mocked(useProjects).mockReturnValue([{ ...project, title }]);
  vi.mocked(useQuietThreadShells).mockReturnValue(
    Array.from({ length: count }, (_, index) =>
      makeThreadFixture({
        environmentId: project.environmentId,
        id: ThreadId.make(`thread-${index}`),
        projectId: project.id,
        title: `Thread ${index}`,
        ...(pinned && index === 0 ? { pinnedAt: project.createdAt } : {}),
      }),
    ),
  );
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId: project.environmentId, projectId: project.id },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: null,
  });
  return render(
    <SidebarProvider>
      <div className="flex h-[520px] w-64 flex-col">
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </div>
    </SidebarProvider>,
  );
}

describe("sidebar apps section", () => {
  it("stays pinned in view below a long chat list, and its collapse persists", async () => {
    using stack = new DisposableStack();
    await using screen = await renderSidebar(stack, 60, false);
    const chatsHeading = screen.getByRole("button", { name: "Chats", exact: true });
    await expect.element(chatsHeading).toHaveAttribute("aria-expanded", "true");
    const firstThread = screen.container.querySelector<HTMLElement>("[data-thread-item]")!;
    const chatsHeadingElement = screen.container.querySelector<HTMLElement>(
      '[aria-controls="sidebar-chats-list"]',
    )!;
    expect(
      chatsHeadingElement.compareDocumentPosition(firstThread) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await expect.element(firstThread).toBeVisible();
    await chatsHeading.click();
    await expect.element(chatsHeading).toHaveAttribute("aria-expanded", "false");
    await expect.element(firstThread).not.toBeVisible();
    expect(useUiStateStore.getState().chatsSectionCollapsed).toBe(true);
    await chatsHeading.click();
    await expect.element(chatsHeading).toHaveAttribute("aria-expanded", "true");
    await expect.element(firstThread).toBeVisible();

    const header = screen.getByRole("button", { name: "Apps", exact: true });
    await expect.element(header).toHaveAttribute("aria-expanded", "true");
    const docsApp = screen.getByRole("button", { name: "Docs", exact: true });
    const designApp = screen.getByRole("button", { name: "Design", exact: true });
    const catalog = screen.container.querySelector<HTMLElement>('[data-slot="app-catalog"]')!;
    const chatViewport = screen.container.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )!;
    await expect.element(docsApp).toBeVisible();
    await expect.element(designApp).toBeInTheDocument();
    // The chat list overflows on its own, while the apps sit outside it and inside the window.
    expect(chatViewport.scrollHeight).toBeGreaterThan(chatViewport.clientHeight);
    expect(chatViewport.contains(catalog)).toBe(false);
    expect(catalog.getBoundingClientRect().bottom).toBeLessThanOrEqual(window.innerHeight);
    const expandedHeight = catalog.getBoundingClientRect().height;

    await header.click();
    await expect.element(header).toHaveAttribute("aria-expanded", "false");
    await expect.element(docsApp).not.toBeInTheDocument();
    expect(catalog.getBoundingClientRect().height).toBeLessThan(expandedHeight);
    expect(useUiStateStore.getState().appsSectionCollapsed).toBe(true);

    await header.click();
    await expect.element(header).toHaveAttribute("aria-expanded", "true");
    await expect.element(docsApp).toBeVisible();
    await expect.element(designApp).toBeInTheDocument();
    expect(useUiStateStore.getState().appsSectionCollapsed).toBe(false);
  });

  it("keeps the launch icon on app Recents and the pencil on unsent chats", async () => {
    // These fixture drafts would otherwise persist into the next browser file.
    using _storage = vi
      .spyOn(useComposerDraftStore.persist.getOptions().storage!, "setItem")
      .mockImplementation(() => {});
    using stack = new DisposableStack();
    enableLauncher(stack);
    const store = useComposerDraftStore.getState();
    const tabs = useLauncherThreads.getState();
    stack.defer(() => useComposerDraftStore.setState(store, true));
    stack.defer(() => useLauncherThreads.setState(tabs, true));
    const ref = { environmentId: project.environmentId, projectId: project.id };
    const fig = DraftId.make("design");
    const chat = DraftId.make("chat");
    const clips = DraftId.make("clips");
    const key = (id: DraftId) =>
      scopedThreadKey({
        environmentId: project.environmentId,
        threadId: store.getDraftSession(id)!.threadId,
      });
    const app = workspaceAppEntries().find((entry) => entry.displayName === "Clips")!;
    store.setProjectDraftThreadId(ref, chat);
    store.setPrompt(chat, "Unsent note");
    store.setProjectDraftThreadId(ref, fig);
    showThreadTab(key(fig), "editor:figcraft", false, "FigCraft");
    store.setLogicalProjectDraftThreadId("clips", ref, clips, { originApp: shellAppKey(app) });
    showThreadTab(key(clips), `workspace:${shellAppKey(app)}`, false, app.displayName);

    await using screen = await renderSidebar(stack, 1, false, "No project");
    const row = (id: DraftId) =>
      screen.container.querySelector<HTMLElement>(`[data-sidebar-row="draft:${id}"]`)!;
    await expect
      .element(screen.getByRole("button", { name: "FigCraft", exact: true }))
      .toBeInTheDocument();
    expect(row(chat).querySelector(".lucide-square-pen")).not.toBeNull();
    expect(row(fig).querySelector(".lucide-square-pen")).toBeNull();
    expect(row(clips).getAttribute("aria-label")).toBe("Clips");
    expect(row(fig).querySelector("img")?.getAttribute("src")).toBe(artcraftIcons.figcraft);
    expect(row(clips).querySelector(".lucide-square-pen")).toBeNull();
    expect(row(clips).querySelectorAll("[data-app-icon]")).toHaveLength(1);
    await act(() => showThreadTab(key(fig), "editor:photocraft", false));
    expect(row(fig).querySelector("img")?.getAttribute("src")).toBe(artcraftIcons.figcraft);
    await act(() => hideThreadTabs(key(fig)));
    expect(row(fig).querySelector("img")?.getAttribute("src")).toBe(artcraftIcons.figcraft);
    await act(() => showThreadTab(key(fig), "editor:photocraft", true));
    expect(row(fig).querySelector("img")?.getAttribute("src")).toBe(artcraftIcons.figcraft);
    await act(() => forgetThreadTab(key(fig), "editor:figcraft"));
    expect(row(fig).querySelector("img")?.getAttribute("src")).toBe(artcraftIcons.photocraft);
    expect(row(fig).textContent).toContain("PhotoCraft");
    await act(() => store.setPrompt(fig, "Review this design"));
    expect(row(fig).querySelector(".lucide-square-pen")).not.toBeNull();
    expect(row(fig).textContent).toContain("Review this design");
    await act(() => store.setPrompt(fig, ""));
    expect(row(fig).querySelector("img")?.getAttribute("src")).toBe(artcraftIcons.photocraft);
  });

  it("keeps pinned and recent conversations accessible while switching store pages", async () => {
    using stack = new DisposableStack();
    enableLauncher(stack);
    await using screen = await renderSidebar(stack, 2, true);
    await expect
      .element(screen.getByRole("button", { name: "New chat", exact: true }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Pinned", exact: true })).toBeVisible();
    const recent = screen.getByText("Recent", { exact: true });
    await expect.element(recent).toBeVisible();
    const rows = screen.container.querySelectorAll<HTMLElement>("[data-thread-item]");
    expect(rows).toHaveLength(2);
    expect(recent.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
      rows[0]!.getBoundingClientRect().bottom,
    );
    expect(recent.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      rows[1]!.getBoundingClientRect().top,
    );
    for (const name of ["Store", "My Apps"]) {
      const button = screen.getByRole("button", { name, exact: true });
      await button.click();
      await expect.element(button).toHaveAttribute("aria-current", "page");
      await expect.element(rows[0]!).toBeVisible();
    }
  });
});
