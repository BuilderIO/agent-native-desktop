import type { ShellAppEntry } from "@agent-native/shell";
import { SidebarRecentApps } from "./sidebar/SidebarRecentApps";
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
  recordLaunch,
  activeEditor,
  closeEditor,
  removeEditor,
  setEditor,
  toggleEditorChat,
  useLibrary,
} from "./launcher/library";

import { LauncherSideChatContext, setLauncherPreview } from "../lib/appLauncher";

function enableLauncher() {
  const key = "agent-native:launcher-preview";
  const previous = localStorage.getItem(key);
  setLauncherPreview(true);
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

it("defaults to desktop tabs without writing a preference and keeps the sidebar on opt-out", async () => {
  await page.viewport(1280, 800);
  const key = "agent-native:launcher-preview";
  const previous = localStorage.getItem(key);
  localStorage.removeItem(key);
  vi.stubGlobal("launcherPackages", { ensure: vi.fn(), enabledByDefault: true });
  try {
    await using screen = await render(<Shell />, { router: "/" });
    const sidebar = () => screen.container.querySelector("[data-app-sidebar]");
    expect(sidebar()).not.toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
    await act(() => setLauncherPreview(false));
    expect(localStorage.getItem(key)).toBe("0");
    expect(sidebar()).not.toBeNull();
    await act(() => setLauncherPreview(true));
    expect(sidebar()).not.toBeNull();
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
    const grid = screen.getByRole("switch", { name: "Alignment grid" });
    await expect.element(grid).not.toBeChecked();
    await screen.getByRole("button", { name: "Alignment grid", exact: true }).click();
    await grid.click();
    await screen.getByRole("button", { name: "Back to mods" }).click();
    await expect.element(grid).toBeChecked();
    const tools = screen.getByRole("group", { name: "Design tools" });
    await expect.element(tools).toBeVisible();
    await act(() => setLauncherPreview(false));
    await expect.element(open).toBeVisible();
    await act(() => setLauncherPreview(true));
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
    await expect.element(controls).not.toBeVisible();
    await grid.click();
    await expect.element(tools).not.toBeInTheDocument();
    await grid.click();
    await screen.getByRole("button", { name: "Chat", exact: true }).click();
    await expect.element(controls).toBeVisible();
    expect(screen.router?.state.location.href).toBe(original);
    expect(frame!.contentDocument).toBe(document);
    await expect.element(modsButton).toHaveAttribute("aria-expanded", "false");
    await modsButton.click();
    await expect.element(modsButton).toHaveAttribute("aria-expanded", "true");
    await expect.element(chat).toHaveAttribute("aria-expanded", "false");
    await modsButton.click();
    await expect.element(mods).not.toBeInTheDocument();
    await expect.element(controls).not.toBeVisible();
    await expect.element(chat).toHaveAttribute("aria-expanded", "false");
    await expect.element(modsButton).toHaveAttribute("aria-expanded", "false");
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

it("switches Excalidraw tabs and recent workspace apps without losing the canvas or draft", async () => {
  using _launcher = enableLauncher();
  await page.viewport(1280, 800);
  const design: ShellAppEntry = {
    appId: "design",
    profileId: "design",
    displayName: "Design",
    url: "https://design.example.invalid/",
    description: "",
    workspaceId: "workspace",
    workspaceName: "Workspace",
    source: "workspace-app",
    capabilities: [],
  };
  const openWorkspace = vi.fn(() => activeEditor());
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <AppSidebarLayout>
          <ul>
            <SidebarRecentApps
              entries={[design]}
              openWorkspaceApp={null}
              onOpenWorkspaceApp={openWorkspace}
            />
          </ul>
          <LauncherSurface>
            <textarea aria-label="Chat draft" />
          </LauncherSurface>
        </AppSidebarLayout>
      </TooltipProvider>
    </GTProvider>,
  );
  const unregister = registerMenuAction("chat.new", () => {
    void screen.router!.navigate({ to: "/", search: { newThread: true } });
  });
  const photo = {
    id: "photocraft",
    name: "PhotoCraft",
    category: "Drawing",
    summary: "",
    source: "",
    url: "about:blank",
  };
  const draw = { ...photo, id: "excalidraw", name: "Excalidraw" };
  const click = (name: string) =>
    screen
      .getByRole("navigation", { name: "Open apps" })
      .getByRole("button", { name, exact: true })
      .click();
  const frame = (id: string) =>
    screen.container.querySelector<HTMLIFrameElement>(`[data-style-tab="${id}"] iframe`)!;
  try {
    await act(() => acquire(photo, "open"));
    await act(() => acquire(draw, "open"));
    const board = frame(draw.id).contentDocument!;
    const canvas = board.createElement("canvas");
    board.body.append(canvas);
    canvas.getContext("2d")!.fillRect(0, 0, 10, 10);
    await click(photo.name);
    expect(frame(photo.id).checkVisibility()).toBe(true);
    await click(draw.name);
    await click("Chat");
    const draft = screen.getByLabelText("Chat draft");
    await draft.fill("Unsent note");
    await click(photo.name);
    expect(frame(photo.id).checkVisibility()).toBe(true);
    await expect.element(draft).toBeVisible();
    await click(draw.name);
    await act(() => recordLaunch(design.profileId));
    await screen.getByRole("button", { name: "Design", exact: true }).click();
    expect(openWorkspace.mock.results[0]?.value).toBeNull();
    expect(frame(draw.id).checkVisibility()).toBe(false);
    await screen.getByRole("list").getByRole("button", { name: draw.name, exact: true }).click();
    await vi.waitFor(() => expect(frame(draw.id).checkVisibility()).toBe(true));
    expect(frame(draw.id).contentDocument).toBe(board);
    expect(canvas.getContext("2d")!.getImageData(1, 1, 1, 1).data[3]).toBe(255);
    await expect.element(draft).toHaveValue("Unsent note");
    await expect.element(draft).not.toBeVisible();
    await screen.getByRole("button", { name: "Design", exact: true }).click();
    expect(openWorkspace).toHaveBeenCalledTimes(2);
    expect(openWorkspace.mock.results[1]?.value).toBeNull();
  } finally {
    unregister();
    await act(() => {
      removeEditor(draw);
      removeEditor(photo);
    });
  }
});
