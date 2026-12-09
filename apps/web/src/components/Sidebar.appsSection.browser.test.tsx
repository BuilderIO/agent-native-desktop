import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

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

describe("sidebar apps section", () => {
  it("stays pinned in view below a long chat list, and its collapse persists", async () => {
    using stack = new DisposableStack();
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
      Array.from({ length: 60 }, (_, index) =>
        makeThreadFixture({
          environmentId: project.environmentId,
          id: ThreadId.make(`thread-${index}`),
          projectId: project.id,
          title: `Thread ${index}`,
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
    await using screen = await render(
      <SidebarProvider>
        <div className="flex h-[520px] w-64 flex-col">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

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
    await expect.element(designApp).not.toBeInTheDocument();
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
    await expect.element(designApp).not.toBeInTheDocument();
    expect(useUiStateStore.getState().appsSectionCollapsed).toBe(false);
  });
});
