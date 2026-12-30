import "~/index.css";

import {
  connectedWorkspaceId,
  connectWorkspace,
  removeConnectedWorkspace,
  togglePinnedApp,
  workspaceAppEntries,
} from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import type { RightPanelSurface } from "~/rightPanelStore";
import { act, render } from "../../test/render";
import { WorkspaceAppLauncherProvider } from "./chat/workspaceAppLauncher";
import { RightPanelTabs, type RightPanelTabsProps } from "./RightPanelTabs";
import { subscribePreviewAction } from "./preview/previewActionBus";

import { TooltipProvider } from "./ui/tooltip";

const navigateHistory = vi.hoisted(() => vi.fn());
const showContextMenu = vi.hoisted(() => vi.fn());
vi.mock("../navigationHistory", () => ({ canNavigateHistory: () => true, navigateHistory }));
vi.mock(import("../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: () => ({ contextMenu: { show: showContextMenu } }) as never,
}));

const SIDE_CHAT_TITLE = "مراجعة صفحة الإعدادات قبل إطلاق النسخة الجديدة (v2)";
vi.mock(import("../state/threads"), async (original) => {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  const sideChatShellAtom = EffectAtom.make(() => ({
    title: SIDE_CHAT_TITLE,
    lineage: { sideChat: true },
    runtime: null,
  }));
  const emptyShellAtom = EffectAtom.make(null);
  return {
    ...(await original()),
    environmentThreadShells: {
      quietThreadShellAtom: (ref: { readonly threadId: string }) =>
        ref.threadId === "side-chat-1" ? sideChatShellAtom : emptyShellAtom,
    } as never,
  };
});

const BROWSER_SURFACE: RightPanelSurface = {
  id: "browser:tab-1",
  kind: "preview",
  resourceId: "tab-1",
};
const DIFF_SURFACE: RightPanelSurface = { id: "diff", kind: "diff" };

function panel(
  activeSurface: RightPanelSurface,
  surfaces: RightPanelSurface[] = [BROWSER_SURFACE, DIFF_SURFACE],
  overrides: Partial<RightPanelTabsProps> = {},
) {
  const noop = () => {};
  const props: RightPanelTabsProps = {
    mode: "inline",
    keybindings: [],
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: true,
      isWeb: true,
      isDesktop: false,
    }),
    surfaces,
    environmentId: EnvironmentId.make("environment-local"),
    activeSurfaceId: activeSurface.id,
    pendingSurfaceIds: new Set(),
    previewSessions: {},
    desktopByTabId: {},
    terminalLabelsById: new Map(),
    onActivate: noop,
    onCloseSurface: noop,
    onCloseSelectedSurfaces: noop,
    onCloseOtherSurfaces: noop,
    onCloseSurfacesToRight: noop,
    onCloseAllSurfaces: noop,
    onCopyFilePath: noop,
    onAddBrowser: noop,
    onAddBrowserInProfile: noop,
    onAddTerminal: noop,
    onAddDiff: noop,
    onAddFiles: noop,
    onAddPullRequest: noop,
    onAddPullRequests: noop,
    onAddDevice: noop,
    browserAvailable: true,
    terminalAvailable: true,
    diffAvailable: true,
    filesAvailable: true,
    pullRequestAvailable: true,
    pullRequestsAvailable: true,
    deviceAvailable: true,
    children: (
      <div data-testid="surface-content">
        {/* Stands in for ServerBrowserSurface, whose page canvas handles thumb buttons itself. */}
        <canvas data-testid="page-canvas" onMouseUp={(event) => event.preventDefault()} />
        <InputGroup>
          <InputGroupInput aria-label="Address" />
          <InputGroupAddon data-testid="address-addon" align="inline-end" />
        </InputGroup>
      </div>
    ),
  };
  return <RightPanelTabs {...props} {...overrides} />;
}

// Chromium focuses on an uncancelled mousedown and runs history back/forward on an
// uncancelled button 3/4 mouseup.
function releaseThumbButton(
  target: Element,
  button: 3 | 4,
): { focusMoved: boolean; routerMoved: boolean } {
  const focused = document.activeElement;
  const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button });
  const up = new MouseEvent("mouseup", { bubbles: true, cancelable: true, button });
  target.dispatchEvent(down);
  target.dispatchEvent(up);
  return {
    focusMoved: !down.defaultPrevented || document.activeElement !== focused,
    routerMoved: !up.defaultPrevented,
  };
}

const STAYS_PUT = { focusMoved: false, routerMoved: false };

describe("right panel thumb buttons", () => {
  it("go back and forward in the active browser tab instead of the app router", async () => {
    const actions: string[] = [];
    using _subscription = { [Symbol.dispose]: subscribePreviewAction((a) => actions.push(a)) };
    await using screen = await render(panel(BROWSER_SURFACE));
    const tabStrip = screen.container.querySelector("[data-right-panel-tabbar]")!;
    const content = screen.getByTestId("surface-content").element();

    expect(releaseThumbButton(tabStrip, 3)).toEqual(STAYS_PUT);
    expect(releaseThumbButton(content, 4)).toEqual(STAYS_PUT);
    // The address addon focuses its input on press; a thumb press must leave focus alone.
    expect(releaseThumbButton(screen.getByTestId("address-addon").element(), 3)).toEqual(STAYS_PUT);
    expect(actions).toEqual(["back", "forward", "back"]);

    // The page canvas already went back in the tab; the panel must not go back a second time.
    releaseThumbButton(screen.getByTestId("page-canvas").element(), 3);
    expect(actions).toEqual(["back", "forward", "back"]);
  });
});

describe("add tab", () => {
  it("opens the developer surface menu in an ordinary thread", async () => {
    const onAddBrowser = vi.fn();
    const props = panel(BROWSER_SURFACE).props as RightPanelTabsProps;
    await using screen = await render(
      <RightPanelTabs {...props} onAddBrowser={onAddBrowser}>
        {null}
      </RightPanelTabs>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Add panel surface" }));
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
    expect(onAddBrowser).not.toHaveBeenCalled();
  });

  it("opens a new page straight away in the browser chat", async () => {
    const onAddBrowser = vi.fn();
    const props = panel(BROWSER_SURFACE).props as RightPanelTabsProps;
    await using screen = await render(
      <RightPanelTabs {...props} newTabOnly onAddBrowser={onAddBrowser}>
        {null}
      </RightPanelTabs>,
    );
    await userEvent.click(screen.getByRole("button", { name: "New tab" }));
    expect(onAddBrowser).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });
});

it("keeps the first row reachable and searches the entire pinned-first app catalog", async () => {
  const origin = "https://picker-fixture.example";
  const workspaceId = connectedWorkspaceId(origin);
  const apps = Array.from({ length: 48 }, (_, index) => ({
    appId: "catalog-" + index,
    displayName: "Catalog App " + index,
    origin,
    startPath: "/catalog-" + index,
    capabilities: ["preview"] as const,
    source: "workspace-app" as const,
  }));
  connectWorkspace({ origin, workspaceId, displayName: "Picker fixture", apps });
  try {
    const pinned = workspaceAppEntries().find(
      (app) => app.workspaceId === workspaceId && app.appId === "catalog-47",
    )!;
    togglePinnedApp(pinned);
    const openApp = vi.fn();
    const props = panel(BROWSER_SURFACE).props as RightPanelTabsProps;
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <TooltipProvider>
          <WorkspaceAppLauncherProvider value={{ openApp }}>
            <div className="dark flex h-[240px] w-[280px] flex-col bg-background text-foreground">
              <RightPanelTabs {...props} surfaces={[]} activeSurfaceId={null}>
                {null}
              </RightPanelTabs>
            </div>
          </WorkspaceAppLauncherProvider>
        </TooltipProvider>
      </GTProvider>,
    );
    const list = screen.container.querySelector<HTMLDivElement>(
      "[data-right-panel-surface-content] .overflow-y-auto",
    )!;
    const rows = () => [...list.querySelectorAll("button:first-child")];
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
    expect(list.scrollTop).toBe(0);
    expect(rows()[0]!.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      list.getBoundingClientRect().top,
    );
    expect(rows()).toHaveLength(17);
    expect(rows()[7]!.textContent).toContain("Catalog App 47");
    list.scrollTop = list.scrollHeight;
    expect(rows().at(-1)!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      list.getBoundingClientRect().bottom,
    );

    const search = screen.getByRole("searchbox", { name: "Search apps" });
    await search.fill(" CATALOG APP ");
    expect(rows()).toHaveLength(48);
    expect(rows()[0]!.textContent).toContain("Catalog App 47");
    expect(list.scrollTop).toBe(0);
    const bindings = rows().flatMap((row) => {
      const binding = row.getAttribute("aria-keyshortcuts");
      expect(row.querySelector("kbd")?.textContent ?? null).toBe(binding);
      return binding ? [binding] : [];
    });
    expect(bindings).toHaveLength(18);
    expect(new Set(bindings).size).toBe(bindings.length);

    // The last two matches have no shortcuts. Each must still be selectable.
    const penultimate = rows().at(-2)!;
    expect(penultimate.hasAttribute("aria-keyshortcuts")).toBe(false);
    await userEvent.keyboard("{ArrowUp}{ArrowUp}{Enter}");
    await expect.element(search).toHaveFocus();
    expect(openApp).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ displayName: penultimate.textContent }),
    );
    openApp.mockClear();

    await search.fill("catalog app 46");
    expect(rows()).toHaveLength(1);
    await expect.element(screen.getByRole("button", { name: /Catalog App 46/ })).toBeVisible();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(openApp).toHaveBeenCalledWith(expect.objectContaining({ appId: "catalog-46" }));

    await search.fill("catalog app");
    const boundRow = rows()[0]!;
    const key = boundRow.getAttribute("aria-keyshortcuts")!;
    await page.elementLocator(boundRow).click();
    openApp.mockClear();
    await userEvent.keyboard(key.toLowerCase());
    expect(openApp).toHaveBeenCalledExactlyOnceWith(pinned);
  } finally {
    removeConnectedWorkspace(origin);
  }
});
async function pressModT() {
  const event = new KeyboardEvent("keydown", {
    key: "t",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(() => {
    document.body.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("add surface launcher", () => {
  it("opens the surface the arrow keys moved to, also from an unavailable one", async () => {
    const onAddTerminal = vi.fn();
    const onAddFiles = vi.fn();
    await using screen = await render(
      panel(DIFF_SURFACE, [], {
        open: true,
        activeSurfaceId: null,
        children: null,
        browserAvailable: false,
        onAddTerminal,
        onAddFiles,
      }),
    );
    const launcher = screen.getByRole("group", { name: "Open a surface" });
    launcher.element().focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(launcher.getByRole("button", { name: /^Browser/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(launcher.getByRole("button", { name: /^Terminal/ })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onAddTerminal).not.toHaveBeenCalled();
    expect(onAddFiles).toHaveBeenCalledTimes(1);
  });

  it("keeps menu focus and surface shortcuts working when Mod+T is pressed again while the Add menu is open", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const onAddFiles = vi.fn();
    await using _screen = await render(
      <RightPanelTabs
        {...(panel(DIFF_SURFACE).props as RightPanelTabsProps)}
        open
        surfaces={[]}
        activeSurfaceId={null}
        keybindings={DEFAULT_RESOLVED_KEYBINDINGS}
        onAddFiles={onAddFiles}
      >
        {null}
      </RightPanelTabs>,
    );

    expect(await pressModT()).toBe(true);
    const menu = page.getByRole("menu");
    await expect.element(menu).toBeVisible();
    await vi.waitFor(() => {
      expect(menu.element().contains(document.activeElement)).toBe(true);
    });

    expect(await pressModT()).toBe(true);
    await expect.element(menu).toBeVisible();
    await vi.waitFor(() => {
      expect(menu.element().contains(document.activeElement)).toBe(true);
    });

    await userEvent.keyboard("f");
    await vi.waitFor(() => {
      expect(onAddFiles).toHaveBeenCalledTimes(1);
    });
    await expect.element(menu).not.toBeInTheDocument();
  });
});

describe("preview file tab context menu", () => {
  it("offers Keep open on preview file tabs and omits it on kept file tabs", async () => {
    showContextMenu.mockReset();
    const previewFile: RightPanelSurface = {
      id: "file:src/preview.ts",
      kind: "file",
      relativePath: "src/preview.ts",
      revealLine: null,
      revealRequestId: 1,
      tabMode: "preview",
    };
    const keptFile: RightPanelSurface = {
      id: "file:src/kept.ts",
      kind: "file",
      relativePath: "src/kept.ts",
      revealLine: null,
      revealRequestId: 2,
    };
    const onKeepFile = vi.fn();
    await using screen = await render(
      <RightPanelTabs
        {...(panel(previewFile).props as RightPanelTabsProps)}
        surfaces={[previewFile, keptFile]}
        activeSurfaceId={previewFile.id}
        onKeepFile={onKeepFile}
      >
        {null}
      </RightPanelTabs>,
    );

    showContextMenu.mockResolvedValueOnce("keep-open");
    await act(async () => {
      screen
        .getByRole("button", { name: "preview.ts" })
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(onKeepFile).toHaveBeenCalledWith("src/preview.ts");
    });
    const previewItems = showContextMenu.mock.calls[0]?.[0] as Array<{ id: string; label: string }>;
    expect(previewItems).toContainEqual({ id: "keep-open", label: "Keep open" });

    showContextMenu.mockResolvedValueOnce(null);
    await act(async () => {
      screen
        .getByRole("button", { name: "kept.ts" })
        .element()
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(showContextMenu).toHaveBeenCalledTimes(2);
    });
    const keptItems = showContextMenu.mock.calls[1]?.[0] as Array<{ id: string; label: string }>;
    expect(keptItems.some((item) => item.id === "keep-open")).toBe(false);
  });
});

describe("side chat tab", () => {
  it("lays a right-to-left title out right to left in its tooltip", async () => {
    const sideChat: RightPanelSurface = {
      id: "thread:side-chat-1",
      kind: "thread",
      threadId: ThreadId.make("side-chat-1"),
    };
    await using screen = await render(panel(sideChat, [sideChat, DIFF_SURFACE]));
    await screen.getByText(SIDE_CHAT_TITLE, { exact: true }).hover();
    await vi.waitFor(() => {
      expect(page.getByText(SIDE_CHAT_TITLE, { exact: true }).all()).toHaveLength(2);
    });
    const tooltipTitle = page.getByText(SIDE_CHAT_TITLE, { exact: true }).last();
    await expect.element(tooltipTitle).toBeVisible();
    expect(tooltipTitle.element().closest("button")).toBeNull();
    expect(tooltipTitle.element().getAttribute("dir")).toBe("rtl");
  });
});

// regression: #19079
it("closes the tab even when the pointer moves past the drag threshold", async () => {
  const onCloseSurface = vi.fn();
  const onMoveSurfaces = vi.fn();
  await using screen = await render(
    panel(BROWSER_SURFACE, undefined, { onCloseSurface, onMoveSurfaces }),
  );
  const close = screen.getByRole("button", { name: "Close Diff" }).element();
  const pointer = (type: string, clientX: number) =>
    close.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerType: "mouse",
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
      }),
    );
  await act(() => {
    pointer("pointerdown", 100);
    pointer("pointermove", 20);
    pointer("pointerup", 20);
    close.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  expect(onMoveSurfaces).not.toHaveBeenCalled();
  expect(onCloseSurface).toHaveBeenCalledExactlyOnceWith(DIFF_SURFACE);
});

// regression: #67674
it("activates the tab when a stray move interrupts a press that never left it", async () => {
  const onActivate = vi.fn();
  const onMoveSurfaces = vi.fn();
  await using screen = await render(
    panel(BROWSER_SURFACE, undefined, { onActivate, onMoveSurfaces }),
  );
  const tab = screen.getByRole("button", { name: "Diff", exact: true }).element();
  const { x, y } = tab.getBoundingClientRect();
  const pointer = (type: string, clientX: number, clientY: number) =>
    tab.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerType: "mouse",
        buttons: type === "pointerup" ? 0 : 1,
        clientX,
        clientY,
      }),
    );
  // macOS fullscreen on a secondary display reports one move offset by that display's position.
  await act(() => pointer("pointerdown", x + 5, y + 5));
  await act(() => pointer("pointermove", x + 245, y + 905));
  await act(() => {
    pointer("pointerup", x + 5, y + 5);
    tab.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
  expect(onMoveSurfaces).not.toHaveBeenCalled();
  expect(onActivate).toHaveBeenCalledOnce();
});

it("reorders the tab when the final move already reports the button released", async () => {
  const onMoveSurfaces = vi.fn();
  await using screen = await render(panel(BROWSER_SURFACE, undefined, { onMoveSurfaces }));
  const tab = screen.getByRole("button", { name: "Diff", exact: true }).element();
  const target = screen.getByRole("button", { name: "Browser", exact: true }).element();
  const { x, y } = tab.getBoundingClientRect();
  const end = target.getBoundingClientRect().x;
  const pointer = (type: string, clientX: number, buttons: number) =>
    act(() => {
      tab.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          isPrimary: true,
          pointerType: "mouse",
          buttons,
          clientX,
          clientY: y + 5,
        }),
      );
    });
  await pointer("pointerdown", x + 5, 1);
  await pointer("pointermove", x - 5, 1);
  await pointer("pointermove", x - 15, 1);
  await pointer("pointermove", end, 1);
  await pointer("pointermove", end, 0);
  await pointer("pointerup", end, 0);
  expect(onMoveSurfaces).toHaveBeenCalledExactlyOnceWith([DIFF_SURFACE.id], BROWSER_SURFACE.id);
});
