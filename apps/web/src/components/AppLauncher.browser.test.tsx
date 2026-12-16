import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  createRootRoute,
  createMemoryHistory,
  createRoute,
  createRouter,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { useComposerDraftStore } from "~/composerDraftStore";
import { copyTabsForNewChat, showThreadTab, useLauncherThreads } from "~/launcherThreadTabs";
import { SidebarDraftBlock, useSidebarDrafts } from "./sidebar/SidebarDraftBlock";
import { restoreThreadTab } from "./launcher/ThreadTabs";
import { MessageId } from "@t3tools/contracts";
import {
  subscribeConfirmDialogHost,
  respondToConfirmDialog,
  completeConfirmDialogClose,
  isConfirmDialogActive,
} from "../confirmDialog";
import { DraftId } from "../composerDraftStore";
import { EditorSuggestions } from "./launcher/overlays/EditorSuggestions";
import { use } from "react";
import { GTProvider } from "gt-react";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import { useNavigateToLauncher } from "../hooks/useNavigateToLauncher";
import { dispatchMenuAction, registerMenuAction } from "../shortcuts/dispatcher";
import { AppSidebarLayout } from "./AppSidebarLayout";
import { LauncherSurface } from "./launcher/LauncherSurface";
import { TooltipProvider } from "./ui/tooltip";
import "~/index.css";
import {
  acquire,
  activeEditor,
  closeEditor,
  removeEditor,
  setEditor,
  toggleEditorChat,
  useLibrary,
} from "./launcher/library";

import {
  enableLauncherPreview,
  LauncherSideChatContext,
  readLauncherPreview,
} from "../lib/appLauncher";

function enableLauncher() {
  const key = "agent-native:launcher-preview";
  const previous = localStorage.getItem(key);
  enableLauncherPreview();
  return {
    [Symbol.dispose]() {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    },
  };
}
vi.mock(import("./Sidebar"), () => ({ default: (() => null) as never }));

function PaneProbe() {
  return <output>{use(LauncherSideChatContext) ? "Docked" : "Full"}</output>;
}
function Shell() {
  const home = useNavigateToLauncher();
  const { active } = useLibrary();
  return (
    <AppSidebarLayout>
      <button type="button" onClick={() => void home()}>
        Return home
      </button>
      <output>{active ?? "No editor"}</output>
    </AppSidebarLayout>
  );
}

it("opens navigation over a half-screen window and restores the wide sidebar", async () => {
  using _launcher = enableLauncher();
  const root = document.documentElement;
  const wasMac = root.classList.contains("electron-macos");
  root.classList.add("electron-macos");
  try {
    await page.viewport(640, 600);
    await using screen = await render(<Shell />, { router: "/" });
    const trigger = screen.getByRole("button", { name: "Toggle main sidebar" });
    await expect.element(trigger).toBeVisible();
    await trigger.click();
    const sheet = page.getByRole("dialog");
    await expect.element(sheet).toBeVisible();
    expect(sheet.element().getBoundingClientRect().width).toBe(320);
    expect(parseFloat(getComputedStyle(sheet.element()).paddingTop)).toBeGreaterThanOrEqual(46);
    await userEvent.keyboard("{Escape}");
    await expect.element(sheet).not.toBeInTheDocument();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(640);
    await page.viewport(1280, 800);
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-app-sidebar]")).not.toBeNull(),
    );
  } finally {
    root.classList.toggle("electron-macos", wasMac);
  }
});

it("defaults to desktop tabs without writing a preference and ignores a saved opt-out", async () => {
  await page.viewport(1280, 800);
  const key = "agent-native:launcher-preview";
  const previous = localStorage.getItem(key);
  localStorage.removeItem(key);
  vi.stubGlobal("launcherPackages", { ensure: vi.fn(), enabledByDefault: true });
  try {
    await using screen = await render(<Shell />, { router: "/" });
    const sidebar = () => screen.container.querySelector("[data-app-sidebar]");
    expect(sidebar()).not.toBeNull();
    expect(readLauncherPreview()).toBe(true);
    expect(localStorage.getItem(key)).toBeNull();
    localStorage.setItem(key, "0");
    await using existing = await render(<Shell />, { router: "/" });
    expect(readLauncherPreview()).toBe(true);
    expect(existing.container.querySelector("[data-app-sidebar]")).not.toBeNull();
    expect(localStorage.getItem(key)).toBe("0");
  } finally {
    vi.unstubAllGlobals();
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  }
});

it("keeps the sidebar through a split chat, returns to Apps, and opens Providers from Home", async () => {
  using _launcher = enableLauncher();
  await page.viewport(1280, 800);
  await using screen = await render(<Shell />, { router: "/?newThread=true" });
  const sidebar = () => screen.container.querySelector("[data-app-sidebar]");
  expect(sidebar()).not.toBeNull();
  await act(() => setEditor("excalidraw", true));
  expect(sidebar()).not.toBeNull();
  await screen.getByRole("button", { name: "Return home" }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.href).toBe("/"));
  expect(sidebar()).not.toBeNull();
  await expect.element(screen.getByText("No editor")).toBeVisible();
  await act(async () => {
    await screen.router!.navigate({ to: "/", search: { newThread: true } });
  });
  expect(sidebar()).not.toBeNull();
  await screen.getByRole("button", { name: "Return home" }).click();
  await vi.waitFor(() => expect(sidebar()).not.toBeNull());
  dispatchMenuAction("open-settings");
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/providers"),
  );
});

it("keeps unsaved guest content and a grid mod alive across Chat, Apps and reopen", async () => {
  using _launcher = enableLauncher();
  const app = {
    id: "test-sketch",
    name: "Sketch fixture",
    category: "Drawing",
    summary: "",
    source: "",
    url: "about:blank",
  };
  await page.viewport(1280, 800);
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <AppSidebarLayout>
          <LauncherSurface>
            <PaneProbe />
            <textarea aria-label="Workspace draft" />
            <button type="button" className="fixed top-0 right-0 z-50 h-12 w-36">
              Thread controls
            </button>
            <button type="button" onClick={() => void acquire(app, "open")}>
              Open sketch
            </button>
          </LauncherSurface>
        </AppSidebarLayout>
      </TooltipProvider>
    </GTProvider>,
  );
  const unregister = registerMenuAction("chat.new", () => {
    void screen.router!.navigate({ to: "/", search: { newThread: true } });
  });
  try {
    const open = screen.getByRole("button", { name: "Open sketch" });
    const workspace = screen.getByLabelText("Workspace draft");
    await workspace.fill("Unsent reply");
    await open.click();
    const frame = screen.container.querySelector("iframe");
    const document = frame!.contentDocument!;
    const closeTab = screen.getByRole("button", { name: "Close Sketch fixture", exact: true });
    await expect.element(closeTab).toBeVisible();
    await expect.element(workspace).toHaveValue("Unsent reply");
    const draft = document.createElement("input");
    draft.value = "Unsaved sketch";
    document.body.append(draft);

    const bar = screen.getByRole("navigation", { name: "Open apps" });
    const chat = screen.getByRole("button", { name: "Chat", exact: true });
    const modsButton = screen.getByRole("button", { name: "Mods", exact: true });
    const buttons = bar.element().querySelectorAll("button");
    expect(buttons[0]).toBe(chat.element());
    expect(buttons[1]?.textContent).toContain("Sketch fixture");
    const closePane = screen.getByRole("button", { name: "Close app pane", exact: true });
    expect(buttons[buttons.length - 2]).toBe(modsButton.element());
    expect(buttons[buttons.length - 1]).toBe(closePane.element());
    const rightEdge = bar.element().getBoundingClientRect().right;
    const inset = Number.parseFloat(getComputedStyle(bar.element()).paddingRight);
    expect(closePane.element().getBoundingClientRect().right).toBeCloseTo(rightEdge - inset, 0);
    expect(chat.element().textContent).toBe("");
    expect(modsButton.element().textContent).toBe("");
    await modsButton.click();
    const mods = screen.getByRole("complementary", { name: "Sketch fixture mods" });
    await expect.element(mods).toBeVisible();
    expect(mods.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(
      frame!.getBoundingClientRect().right,
    );
    const grid = screen.getByRole("button", { name: "Get Alignment grid" });
    const removeGrid = screen.getByRole("button", { name: "Manage Alignment grid" });
    const alignment = mods.getByRole("button", { name: "Alignment grid", exact: true });
    const installedGrid = mods
      .getByRole("article", { name: "Alignment grid" })
      .getByText("Installed", { exact: true });
    const back = mods.getByRole("button", { name: "Back to mods" });
    await expect.element(grid).toBeEnabled();
    await alignment.click();
    await grid.click();
    await expect.element(removeGrid).toBeEnabled();
    await back.click();
    await expect.element(installedGrid).toBeVisible();
    await expect.element(removeGrid).not.toBeInTheDocument();
    const tools = screen.getByRole("group", { name: "Design tools" });
    await expect.element(tools).toBeVisible();
    await screen.getByRole("button", { name: "Chat", exact: true }).click();
    await vi.waitFor(() => expect(screen.router?.state.location.search.newThread).toBe(true));
    // The chat header owns Hide chat; the tab strip only reopens it, so it leaves while chat shows.
    await expect.element(chat).not.toBeInTheDocument();
    await expect.element(screen.getByText("Docked")).toBeVisible();
    const controls = screen.getByText("Thread controls");
    expect(controls.element().getBoundingClientRect().right).toBeLessThanOrEqual(
      frame!.getBoundingClientRect().left,
    );
    await expect.element(mods).not.toBeInTheDocument();
    const original = screen.router?.state.location.href;
    await screen.getByRole("button", { name: "Mods", exact: true }).click();
    await expect.element(mods).toBeVisible();
    // A wide window keeps the chat open beside the drawer.
    await expect.element(controls).toBeVisible();
    await expect.element(installedGrid).toBeVisible();
    await alignment.click();
    await removeGrid.click();
    await page.getByRole("menuitem", { name: "Remove", exact: true }).click();
    await expect.element(tools).not.toBeInTheDocument();
    await back.click();
    await grid.click();
    await expect.element(installedGrid).toBeVisible();
    await modsButton.click();
    await expect.element(controls).toBeVisible();
    expect(screen.router?.state.location.href).toBe(original);
    expect(frame!.contentDocument).toBe(document);
    await expect.element(modsButton).toHaveAttribute("aria-expanded", "false");
    await modsButton.click();
    await expect.element(modsButton).toHaveAttribute("aria-expanded", "true");
    await expect.element(chat).not.toBeInTheDocument();
    await modsButton.click();
    await expect.element(mods).not.toBeInTheDocument();
    await expect.element(controls).toBeVisible();
    await expect.element(chat).not.toBeInTheDocument();
    await expect.element(modsButton).toHaveAttribute("aria-expanded", "false");
    await act(() => toggleEditorChat());
    await expect.element(controls).not.toBeVisible();
    await chat.click();
    await expect.element(controls).toBeVisible();
    await act(() => toggleEditorChat());
    await expect.element(controls).not.toBeVisible();
    await expect.element(mods).not.toBeInTheDocument();
    await chat.click();
    expect(screen.router?.state.location.href).toBe(original);
    expect(frame!.contentDocument).toBe(document);
    const plus = screen.getByRole("button", { name: "New tab", exact: true });
    await plus.click();
    await expect.element(plus).toHaveAttribute("aria-expanded", "true");
    expect(frame!.contentDocument).toBe(document);
    await expect.element(closeTab).toBeInTheDocument();
    await expect.element(open).toBeVisible();
    await expect.element(screen.getByText("Docked")).toBeVisible();
    const second = { ...app, id: "second", name: "Sketch two" };
    await act(async () => {
      await acquire(second, "open");
      setEditor(second.id, true);
    });
    const firstTab = screen.getByRole("button", { name: "Sketch fixture", exact: true });
    const unsubscribe = subscribeConfirmDialogHost(() => {});
    try {
      for (const confirm of [false, true]) {
        await firstTab.click({ button: "right" });
        await page.getByText("Close others", { exact: true }).click();
        await vi.waitFor(() => expect(isConfirmDialogActive()).toBe(true));
        await act(async () => {
          respondToConfirmDialog(confirm);
          completeConfirmDialogClose();
        });
        const other = screen.getByRole("button", { name: "Sketch two", exact: true });
        if (!confirm) await expect.element(other).toBeVisible();
        else await expect.element(other).not.toBeInTheDocument();
      }
    } finally {
      unsubscribe();
    }
    await firstTab.click();
    await act(async () => {
      closeEditor(second.id);
      await removeEditor(second);
    });
    await expect.element(frame!).toBeVisible();
    await expect.element(tools).toBeVisible();
    expect(
      screen.container.querySelector("iframe")?.contentDocument?.querySelector("input")?.value,
    ).toBe("Unsaved sketch");
  } finally {
    unregister();
    await act(async () => {
      closeEditor(app.id);
      await removeEditor(app);
    });
  }
  await expect.element(screen.getByLabelText("Workspace draft")).toHaveValue("Unsent reply");
});

it.each([
  { width: 1280, chatStays: true },
  { width: 900, chatStays: false },
])(
  "opening Mods at $width px keeps the chat open only while the app keeps 300px",
  async ({ width, chatStays }) => {
    using _launcher = enableLauncher();
    const app = {
      id: "test-sketch",
      name: "Sketch fixture",
      category: "Drawing",
      summary: "",
      source: "",
      url: "about:blank",
    };
    await page.viewport(width, 800);
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <TooltipProvider>
          <AppSidebarLayout>
            <LauncherSurface>
              <PaneProbe />
              <button type="button" className="fixed top-0 right-0 z-50 h-12 w-36">
                Thread controls
              </button>
            </LauncherSurface>
          </AppSidebarLayout>
        </TooltipProvider>
      </GTProvider>,
    );
    try {
      await act(async () => {
        await acquire(app, "open");
      });
      const chat = screen.getByRole("button", { name: "Chat", exact: true });
      await chat.click();
      const controls = screen.getByText("Thread controls");
      await expect.element(controls).toBeVisible();
      const mods = screen.getByRole("button", { name: "Mods", exact: true });
      await mods.click();
      await expect.element(mods).toHaveAttribute("aria-expanded", "true");
      if (chatStays) await expect.element(controls).toBeVisible();
      else await expect.element(controls).not.toBeVisible();
    } finally {
      await act(async () => {
        closeEditor(app.id);
        await removeEditor(app);
      });
    }
  },
);

it("applies a completed chat recipe only after the user chooses Apply", async () => {
  const app = {
    id: "recipe-test",
    name: "Editor",
    summary: "",
    category: "Drawing",
    source: "",
    url: "about:blank",
  };
  const target = DraftId.make("test-recipe-draft");
  const reply = {
    id: MessageId.make("grid-reply"),
    role: "assistant" as const,
    text: JSON.stringify({ version: 1, name: "Baseline", mod: "alignment-grid", spacing: 12 }),
    streaming: false,
    runId: null,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  };
  const key = "launcher:design:v1:" + app.id;
  await acquire(app, "open");
  try {
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <EditorSuggestions workspaceRoot={null} target={target} last={reply} onPick={() => {}} />
      </GTProvider>,
    );
    expect(localStorage.getItem(key)).toBeNull();
    await screen.getByRole("button", { name: "Apply", exact: true }).click();
    await expect.element(screen.getByRole("status")).toBeVisible();
    await vi.waitFor(() =>
      expect(JSON.parse(localStorage.getItem(key) ?? "null")?.spacing).toBe(12),
    );
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
    localStorage.removeItem(key);
  }
});

it("offers visual changes only in the matching style workspace and returns to Mods after a reply", async () => {
  using _enabled = enableLauncher();
  const app = {
    id: "style-test",
    name: "Draw",
    summary: "",
    category: "Drawing",
    source: "",
    url: "about:blank",
  };
  const scope = "/qa/editor-styles/style-test";
  const target = DraftId.make("draft-style");
  const onPick = vi.fn();
  const reply = {
    id: MessageId.make("styles-reply"),
    role: "assistant" as const,
    text: "Ready to preview.",
    streaming: false,
    runId: null,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  };
  function surface(workspaceRoot: string, done = false) {
    return (
      <GTProvider locale="en" translations={{ en: {} }}>
        <EditorSuggestions
          workspaceRoot={workspaceRoot}
          target={target}
          last={done ? reply : undefined}
          onPick={onPick}
        />
      </GTProvider>
    );
  }
  await acquire(app, "open");
  try {
    setEditor(app.id, true, scope);
    await using screen = await render(surface("/qa/other"));
    await expect.element(screen.getByText("Start a project")).toBeVisible();
    await screen.rerender(surface(scope));
    await screen.getByRole("button", { name: "Increase canvas contrast" }).click();
    expect(onPick).toHaveBeenCalledExactlyOnceWith("Increase canvas contrast");
    await screen.rerender(surface(scope, true));
    await screen.getByRole("button", { name: "Review in Mods" }).click();
    expect(onPick).toHaveBeenCalledTimes(1);
    await screen.rerender(surface("/qa/other", true));
    await expect.element(screen.getByText("Review in Mods")).not.toBeInTheDocument();
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("gives each Recent its own tabs and keeps a shared canvas when the copy closes its tab", async () => {
  using _launcher = enableLauncher();
  await page.viewport(1280, 800);
  const project = {
    environmentId: EnvironmentId.make("local"),
    projectId: ProjectId.make("scratch"),
  };
  const store = useComposerDraftStore.getState();
  const created: DraftId[] = [];
  const create = () => {
    const id = DraftId.make("recent-" + created.length);
    store.setProjectDraftThreadId(project, id);
    created.push(id);
    return id;
  };
  const key = (id: DraftId) =>
    scopedThreadKey({
      environmentId: project.environmentId,
      threadId: store.getDraftSession(id)!.threadId,
    });
  const select = async (draftId: DraftId) => {
    const saved = useLauncherThreads.getState().get(key(draftId));
    restoreThreadTab(key(draftId), saved?.active ?? null, saved?.chat ?? true);
    await router.navigate({ to: "/draft/$draftId", params: { draftId } });
  };
  const labels = new Map<string, string>();
  function Recents() {
    const routeDraftId = useParams({ strict: false }).draftId ?? null;
    const rows = useSidebarDrafts(null, routeDraftId, labels);
    return (
      <ul className="w-56 shrink-0">
        <SidebarDraftBlock
          {...rows}
          routeDraftId={routeDraftId}
          terminalLabels={labels}
          jumpLabelByDraftId={null}
          projectByKey={new Map()}
          projectDisplayNameByKey={labels}
          onDraftContextMenu={() => {}}
          onNavigateToDraft={(id) => void select(id)}
        />
      </ul>
    );
  }
  const root = createRootRoute({
    component: () => (
      <GTProvider locale="en" translations={{ en: {} }}>
        <TooltipProvider>
          <AppSidebarLayout>
            <Recents />
            <LauncherSurface>
              <textarea aria-label="Chat draft" />
            </LauncherSurface>
          </AppSidebarLayout>
        </TooltipProvider>
      </GTProvider>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root.addChildren(
      ["/", "/draft/$draftId"].map((path) => createRoute({ getParentRoute: () => root, path })),
    ),
  });
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  const photo = {
    id: "photocraft",
    name: "PhotoCraft",
    category: "Drawing",
    summary: "",
    source: "",
    url: "about:blank",
  };
  const draw = { ...photo, id: "excalidraw", name: "Excalidraw" };
  const tab = (name: string) =>
    screen
      .getByRole("navigation", { name: "Open apps" })
      .getByRole("button", { name, exact: true });
  const strip = () =>
    Array.from(
      screen.container.querySelectorAll("[data-launcher-tab-target]"),
      (node) => node.textContent,
    );
  const current = () => screen.container.querySelectorAll("[data-sidebar-row][aria-current]");
  const frame = () =>
    screen.container.querySelector<HTMLIFrameElement>('[data-style-tab="excalidraw"] iframe')!;
  try {
    await act(() => acquire(draw, "open"));
    const original = create();
    await act(async () => {
      store.setPrompt(original, "First note");
      showThreadTab(key(original), "editor:excalidraw", false, draw.name);
      await select(original);
    });
    const board = frame().contentDocument!;
    const canvas = board.createElement("canvas");
    board.body.append(canvas);
    canvas.getContext("2d")!.fillRect(0, 0, 10, 10);
    const second = create();
    expect(store.getDraftSession(original)).not.toBeNull();
    await act(async () => {
      store.setPrompt(second, "Second note");
      showThreadTab(key(second), "editor:excalidraw", false, draw.name);
      await select(second);
    });
    await expect.element(screen.getByTestId("sidebar-draft-row")).toHaveLength(2);
    expect(current()).toHaveLength(1);
    await act(async () => {
      await acquire(photo, "open");
      showThreadTab(key(second), "editor:photocraft", true);
      await select(second);
      store.setPrompt(second, "Unsaved note");
    });
    expect(strip()).toEqual([draw.name, photo.name]);
    const activeTab = tab(photo.name).element();
    const tabStrip = activeTab.closest<HTMLElement>(".overflow-x-auto")!;
    tabStrip.style.maxWidth = "180px";
    await vi.waitFor(() => {
      expect(tabStrip.scrollWidth).toBeGreaterThan(tabStrip.clientWidth);
      expect(activeTab.getBoundingClientRect().right).toBeLessThanOrEqual(
        tabStrip.getBoundingClientRect().right + 1,
      );
    });
    tabStrip.style.removeProperty("max-width");
    await tab(draw.name).click();
    const copy = copyTabsForNewChat(key(second), project.environmentId);
    const third = create();
    await act(async () => {
      copy.onFreshDraft!(store.getDraftSession(third)!.threadId);
      await select(third);
    });
    expect(store.getComposerDraft(third)?.prompt ?? "").toBe("");
    expect(strip()).toEqual([draw.name, photo.name]);
    await expect.element(tab(draw.name)).toHaveAttribute("aria-current", "page");
    await tab("Close Excalidraw").click();
    expect(activeEditor()).toBe(photo.id);
    expect(strip()).toEqual([photo.name]);
    await screen.getByTestId("sidebar-draft-row").last().click();
    await vi.waitFor(() => expect(strip()).toEqual([draw.name]));
    expect(current()).toHaveLength(1);
    expect(frame().checkVisibility()).toBe(true);
    expect(frame().contentDocument).toBe(board);
    expect(canvas.getContext("2d")!.getImageData(1, 1, 1, 1).data[3]).toBe(255);
    await act(() => select(second));
    expect(strip()).toEqual([draw.name, photo.name]);
    expect(activeEditor()).toBe(draw.id);
    expect(store.getComposerDraft(second)?.prompt).toBe("Unsaved note");
    await act(() => select(create()));
    expect(activeEditor()).toBeNull();
    expect(current()).toHaveLength(0);
    expect(frame().checkVisibility()).toBe(false);
  } finally {
    await act(async () => {
      useLauncherThreads.setState(new Map(), true);
      for (const id of created) store.clearDraftThread(id);
      for (const app of [draw, photo]) {
        closeEditor(app.id);
        await removeEditor(app);
      }
    });
  }
});
