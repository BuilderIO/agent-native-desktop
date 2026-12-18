import { shellAppKey, workspaceAppEntries } from "@agent-native/shell";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { showThreadTab, useLauncherThreads } from "../launcherThreadTabs";
import { rememberAppLaunch } from "../appChatStore";
import { page, userEvent } from "vite-plus/test/browser";
import { artcraftIcons } from "./launcher/icons";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { enableLauncherPreview } from "../lib/appLauncher";
import { selectLauncherPage, setWorkspaceInstalled } from "./launcher/library";
import { act, render } from "../../test/render";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import {
  readEnvironmentServerConfigLoaded,
  useServerConfigs,
  useProjects,
  useQuietThreadShells,
} from "../state/entities";
import { useUiStateStore } from "../uiStateStore";
import { makeThreadFixture } from "../test-fixtures";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";

import "~/index.css";

// The desktop shell adds the native Browser row.
vi.mock(import("../env"), async (original) => ({ ...(await original()), isElectron: true }));
vi.mock("../state/entities", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../state/session", { spy: true });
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

function mockServerConfig() {
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [project.environmentId, { scratchWorkspaceRoot: null, shellThreadFamilies: false }],
    ]) as unknown as ReturnType<typeof useServerConfigs>,
  );
}

function renderSidebar(
  stack: DisposableStack,
  count: number,
  pinned: boolean,
  title = project.title,
  threads?: ReturnType<typeof makeThreadFixture>[],
  selected?: ThreadId,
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
    threads ??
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
  vi.mocked(useThreadRouteTarget).mockReturnValue(
    selected
      ? { kind: "server", threadRef: { environmentId: project.environmentId, threadId: selected } }
      : null,
  );
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId: project.environmentId, projectId: project.id },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: null,
  });
  return render(sidebarTree());
}

function sidebarTree() {
  return (
    <SidebarProvider>
      <div className="flex h-[520px] w-64 flex-col">
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </div>
    </SidebarProvider>
  );
}

describe("sidebar apps section", () => {
  it("stays pinned in view below a long chat list, and its collapse persists", async () => {
    using stack = new DisposableStack();
    for (const entry of workspaceAppEntries()) {
      if (entry.catalogId !== "content-2" && entry.catalogId !== "design") continue;
      setWorkspaceInstalled(entry, true);
      stack.defer(() => setWorkspaceInstalled(entry, false));
    }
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
    const docsApp = screen.getByRole("button", { name: "Agent-Native Docs", exact: true });
    const designApp = screen.getByRole("button", { name: "Agent-Native Design", exact: true });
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

  it("mixes app launches with threads, preserves manual order and reserves draft styling for chats", async () => {
    using _storage = vi
      .spyOn(useComposerDraftStore.persist.getOptions().storage!, "setItem")
      .mockImplementation(() => {});
    using stack = new DisposableStack();
    enableLauncher(stack);
    const store = useComposerDraftStore.getState();
    const tabs = useLauncherThreads.getState();
    stack.defer(() => useComposerDraftStore.setState(store, true));
    stack.defer(() => useLauncherThreads.setState(tabs, true));
    const environmentId = project.environmentId;
    const ref = (name: string) => ({ environmentId, threadId: ThreadId.make("launch-" + name) });
    const key = (name: string) => scopedThreadKey(ref(name));
    const entry = workspaceAppEntries().find((app) => app.displayName === "Calendar")!;
    const clips = workspaceAppEntries().find((app) => app.displayName === "Clips")!;
    const make = (title: string, minute: number) => {
      const time = new Date(Date.parse("2026-01-01T01:00:00.000Z") - minute * 60000).toISOString();
      return makeThreadFixture({
        title,
        environmentId,
        id: ref(title).threadId,
        projectId: project.id,
        createdAt: time,
        updatedAt: time,
      });
    };
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    mockServerConfig();
    const rows = [
      { ...make("Calendar", 4), originApp: shellAppKey(entry) },
      { ...make("PhotoCraft", 2), title: "Crop the banner" },
      make("Review changes", 3),
      make("Plan next steps", 1),
      { ...make("Clips", 5), originApp: shellAppKey(clips), pinnedAt: project.createdAt },
      { ...make("FigCraft", 0), activeOrderKey: "zzn" },
    ];
    rememberAppLaunch(key("PhotoCraft"), { editor: "photocraft" });
    rememberAppLaunch(key("FigCraft"), { editor: "figcraft" });
    rememberAppLaunch(key("Calendar"), { workspace: entry });
    rememberAppLaunch(key("Clips"), { workspace: clips });
    store.setPrompt(ref("PhotoCraft"), "Keep my edits");
    useLauncherThreads.setState(new Map(), true);
    await using screen = await renderSidebar(
      stack,
      0,
      false,
      "No project",
      rows,
      ref("Calendar").threadId,
    );
    const row = (name: string) =>
      screen.container.querySelector<HTMLElement>('[data-sidebar-row="' + key(name) + '"]')!;
    const order = () =>
      Array.from(screen.container.querySelectorAll("[data-thread-item]"), (node) =>
        node.getAttribute("data-thread-item"),
      );
    await vi.waitFor(() =>
      expect(order()).toEqual(
        ["Clips", "Plan next steps", "PhotoCraft", "Review changes", "Calendar", "FigCraft"].map(
          key,
        ),
      ),
    );
    expect(screen.container.querySelector('[data-testid="sidebar-draft-row"]')).toBeNull();
    for (const title of ["Clips", "PhotoCraft", "Calendar", "FigCraft"]) {
      expect(row(title).querySelectorAll("[data-app-icon]")).toHaveLength(1);
      expect(row(title).querySelector(".lucide-square-pen")).toBeNull();
      expect(row(title).getAttribute("aria-label")).not.toMatch(/Unsent draft|No project/);
      expect(row(title).querySelector('[aria-label="Settle thread"]')).not.toBeNull();
      expect(row(title).className).not.toMatch(/amber/);
    }
    expect(row("Calendar").textContent).toContain("Agent-Native Calendar");
    expect(row("PhotoCraft").textContent).toContain("Crop the banner");
    expect(row("PhotoCraft").getAttribute("aria-label")).toContain("Crop the banner, PhotoCraft");
    expect(row("PhotoCraft").querySelector("img")?.getAttribute("src")).toBe(
      artcraftIcons.photocraft,
    );
    expect(row("FigCraft").querySelector("img")?.getAttribute("src")).toBe(artcraftIcons.figcraft);
    expect(row("Clips").querySelector('[aria-label="Unpin thread"]')).not.toBeNull();
    await page.elementLocator(row("PhotoCraft")).hover();
    await vi.waitFor(() =>
      expect(
        getComputedStyle(row("PhotoCraft").querySelector('[aria-label="Settle thread"]')!).opacity,
      ).toBe("1"),
    );
    await act(() => showThreadTab(key("PhotoCraft"), "editor:figcraft", true));
    expect(row("PhotoCraft").querySelector("img")?.getAttribute("src")).toBe(
      artcraftIcons.photocraft,
    );
    expect(store.getComposerDraft(ref("PhotoCraft"))?.prompt).toBe("Keep my edits");
    const chat = DraftId.make("chat");
    await act(() => {
      store.setProjectDraftThreadId({ environmentId, projectId: project.id }, chat);
      store.setPrompt(chat, "Unsent note");
    });
    await expect.element(screen.getByTestId("sidebar-draft-row")).toHaveLength(1);
    expect(
      screen.container.querySelector('[data-sidebar-row="draft:chat"] .lucide-square-pen'),
    ).not.toBeNull();
    expect(order()).toHaveLength(6);
  });

  it("shows the Settled shelf only while there are settled chats", async () => {
    using stack = new DisposableStack();
    enableLauncher(stack);
    mockServerConfig();
    const thread = makeThreadFixture({
      environmentId: project.environmentId,
      projectId: project.id,
      title: "Edit a photo",
    });
    await using screen = await renderSidebar(stack, 0, false, project.title, [thread]);
    const toggle = screen.getByTestId("sidebar-settled-shelf-toggle");
    await expect.element(screen.getByRole("button", { name: /Edit a photo/ })).toBeVisible();
    await expect.element(toggle).not.toBeInTheDocument();

    vi.mocked(useQuietThreadShells).mockReturnValue([
      { ...thread, settledOverride: "settled", settledAt: project.createdAt },
    ]);
    await screen.rerender(sidebarTree());
    await expect.element(toggle.getByText("1", { exact: true })).toBeVisible();

    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    await screen.rerender(sidebarTree());
    await expect.element(toggle).not.toBeInTheDocument();
  });

  it("keeps Working and Done in the chat name while showing only the status icon", async () => {
    using stack = new DisposableStack();
    enableLauncher(stack);
    const thread = makeThreadFixture({
      environmentId: project.environmentId,
      projectId: project.id,
      title: "Check layout",
      lastVisitedAt: project.createdAt,
    });
    const running = {
      ...thread,
      runtime: {
        status: "running" as const,
        activeRunId: null,
        providerInstanceId: thread.providerInstanceId,
        providerName: "Codex",
        lastError: null,
        updatedAt: project.createdAt,
      },
    };
    await using screen = await renderSidebar(stack, 0, false, project.title, [running]);
    const working = screen.getByRole("button", { name: /Check layout, Working/ });
    await expect.element(working).toBeVisible();
    expect(working.element().textContent).not.toContain("Working");
    expect(working.element().querySelector(".lucide-loader-circle")).not.toBeNull();

    const completedAt = "2026-01-01T00:05:00.000Z";
    const done = {
      ...thread,
      latestRun: {
        runId: RunId.make("completed"),
        status: "completed" as const,
        assistantMessageId: null,
        requestedAt: project.createdAt,
        startedAt: project.createdAt,
        completedAt,
      },
    };
    vi.mocked(useQuietThreadShells).mockReturnValue([done]);
    await screen.rerender(sidebarTree());
    const finished = screen.getByRole("button", { name: /Check layout, Done/ });
    await expect.element(finished).toBeVisible();
    expect(finished.element().textContent).not.toContain("Done");
    expect(finished.element().querySelector(".lucide-loader-circle")).toBeNull();
    expect(finished.element().querySelector(".lucide-check[aria-hidden]")).not.toBeNull();
    vi.mocked(useQuietThreadShells).mockReturnValue([{ ...done, lastVisitedAt: completedAt }]);
    await screen.rerender(sidebarTree());
    await expect.element(finished).not.toBeInTheDocument();
  });

  it("pins beside Settle and unpins from the keyboard without settling the chat", async () => {
    using stack = new DisposableStack();
    enableLauncher(stack);
    const { environmentId } = project;
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.mocked(readEnvironmentScope).mockReturnValue(true);
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    mockServerConfig();
    const pin = vi.fn().mockResolvedValue({ _tag: "Success" });
    const unpin = vi.fn().mockResolvedValue({ _tag: "Success" });
    const other = vi.fn().mockResolvedValue({ _tag: "Success" });
    vi.mocked(useOrchestrationCommand).mockImplementation((command) => {
      if (command === threadEnvironment.pin) return pin;
      if (command === threadEnvironment.unpin) return unpin;
      return other;
    });
    const thread = makeThreadFixture({
      environmentId,
      projectId: project.id,
      title: "Plan trip",
      updatedAt: project.createdAt,
    });
    await using screen = await renderSidebar(stack, 0, false, project.title, [thread]);
    const row = screen.getByRole("button", { name: /Plan trip/ });
    await row.hover();
    const pinButton = screen.getByRole("button", { name: "Pin thread", exact: true });
    const settle = screen.getByRole("button", { name: "Settle thread", exact: true });
    await expect.element(pinButton).toBeVisible();
    expect(pinButton.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      settle.element().getBoundingClientRect().left,
    );
    for (const action of [pinButton, settle]) {
      const button = action.element();
      const rect = button.getBoundingClientRect();
      expect(
        button.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
        ),
      ).toBe(true);
    }
    await pinButton.click();
    expect(pin).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { threadId: thread.id, orderKey: expect.any(String) },
    });
    vi.mocked(useQuietThreadShells).mockReturnValue([{ ...thread, pinnedAt: project.createdAt }]);
    await screen.rerender(sidebarTree());
    const pinned = screen.getByRole("button", { name: "Pinned", exact: true });
    await expect.element(pinned).toBeVisible();
    await pinned.hover();
    (row.element() as HTMLElement).focus();
    await userEvent.tab();
    const unpinButton = screen.getByRole("button", { name: "Unpin thread", exact: true });
    await expect.element(unpinButton).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(unpin).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { threadId: thread.id },
    });
    expect(other).not.toHaveBeenCalled();
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    await screen.rerender(sidebarTree());
    await expect.element(pinned).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Recent", exact: true })).toBeVisible();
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
