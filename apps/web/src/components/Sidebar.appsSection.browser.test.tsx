import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { enableLauncherPreview } from "../lib/appLauncher";
import { selectLauncherPage } from "./launcher/library";
import { render } from "../../test/render";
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

function renderSidebar(stack: DisposableStack, count: number, pinned: boolean) {
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: { preview: {} },
  });
  stack.defer(() => Reflect.deleteProperty(window, "desktopBridge"));
  stack.defer(() => useUiStateStore.getState().setAppsSectionCollapsed(false));
  stack.defer(() => useUiStateStore.getState().setChatsSectionCollapsed(false));
  useUiStateStore.getState().setAppsSectionCollapsed(false);
  useUiStateStore.getState().setChatsSectionCollapsed(false);
  vi.mocked(useProjects).mockReturnValue([project]);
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

  it("keeps pinned and recent conversations accessible while switching store pages", async () => {
    const key = "agent-native:launcher-preview";
    const previous = localStorage.getItem(key);
    enableLauncherPreview();
    using stack = new DisposableStack();
    stack.defer(() => {
      selectLauncherPage("home");
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    });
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
