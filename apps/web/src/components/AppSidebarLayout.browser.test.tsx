import "../index.css";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render, stubGlobal } from "../../test/render";
import { SidebarFooter, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./ui/sidebar";
import { __setClientSettingsForTests } from "../hooks/useSettings";

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
// The thread list needs live environments; the shortcut lives in the shell around it.
vi.mock(import("./Sidebar"), () => ({ default: (() => null) as never }));

import {
  syncDocumentElectronPlatformClasses,
  syncDocumentWindowFullscreenAttribute,
} from "../lib/windowControlsOverlay";
import { AppSidebarLayout } from "./AppSidebarLayout";

describe("sidebar toggle shortcut", () => {
  it("leaves the key to a focused terminal when its rule excludes terminalFocus", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(
      <AppSidebarLayout>
        <div data-terminal-owner="drawer">
          <textarea aria-label="Terminal input" />
        </div>
        <button type="button">Outside</button>
      </AppSidebarLayout>,
      { router: "/?newThread=true" },
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;

    await userEvent.click(screen.getByRole("textbox", { name: "Terminal input" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
  });

  it("moves the sidebar toggle to the corner in macOS fullscreen across wide and narrow viewports", async ({
    onTestFinished,
  }) => {
    await page.viewport(1280, 800);
    const root = document.documentElement;
    const inset = "--desktop-window-controls-inset";
    const priorInset = root.style.getPropertyValue(inset);
    let fullscreen = false;
    let listener: ((value: boolean) => void) | undefined;
    const bridge = {
      getWindowFullscreenState: () => fullscreen,
      onWindowFullscreenStateChange: (cb: (value: boolean) => void) => {
        listener = cb;
        return () => {
          listener = undefined;
        };
      },
    };
    const disposePlatform = syncDocumentElectronPlatformClasses("MacIntel");
    const disposeFullscreen = syncDocumentWindowFullscreenAttribute("MacIntel", bridge);
    root.style.setProperty(inset, "90px");
    onTestFinished(() => {
      disposeFullscreen();
      disposePlatform();
      root.style.setProperty(inset, priorInset);
    });

    await using screen = await render(
      <AppSidebarLayout>
        <main>Content</main>
      </AppSidebarLayout>,
      { router: "/?newThread=true" },
    );

    const toggle = screen.getByRole("button", { name: "Toggle main sidebar" });
    await expect.element(toggle).toBeVisible();

    // Normal macOS window clears traffic lights (including zoomed inset values).
    expect(toggle.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(89.9);
    root.style.setProperty(inset, "120px");
    expect(toggle.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(119.9);

    // Entering macOS fullscreen returns the toggle to the top-left corner.
    fullscreen = true;
    listener?.(true);
    expect(root.hasAttribute("data-window-fullscreen")).toBe(true);
    expect(toggle.element().getBoundingClientRect().left).toBeLessThan(24);

    // Narrow viewport (mobile sidebar chrome) also sits in the corner in fullscreen.
    await page.viewport(640, 600);
    await vi.waitFor(() => expect(toggle.element().getBoundingClientRect().left).toBeLessThan(24));

    // Leaving fullscreen restores the traffic-light inset.
    fullscreen = false;
    listener?.(false);
    expect(root.hasAttribute("data-window-fullscreen")).toBe(false);
    await page.viewport(1280, 800);
    await vi.waitFor(() =>
      expect(toggle.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(119.9),
    );
  });

  it("applies fullscreen immediately on startup when already fullscreen and ignores non-macOS platforms", () => {
    const root = document.documentElement;
    const disposeLinux = syncDocumentWindowFullscreenAttribute("Linux x86_64", {
      getWindowFullscreenState: () => true,
      onWindowFullscreenStateChange: () => () => {},
    });
    expect(root.hasAttribute("data-window-fullscreen")).toBe(false);
    disposeLinux();

    const disposeMac = syncDocumentWindowFullscreenAttribute("MacIntel", {
      getWindowFullscreenState: () => true,
      onWindowFullscreenStateChange: () => () => {},
    });
    expect(root.hasAttribute("data-window-fullscreen")).toBe(true);
    disposeMac();
    expect(root.hasAttribute("data-window-fullscreen")).toBe(false);
  });

  it("aligns the sidebar toggle icon with the sidebar icon column on Linux", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    document.documentElement.classList.add("wco");
    const previousFontSize = document.documentElement.style.fontSize;
    try {
      await using screen = await render(
        <AppSidebarLayout>
          <div className="fixed bottom-0 left-0 w-64">
            <SidebarFooter>
              <SidebarMenu className="flex-row items-center">
                <SidebarMenuItem>
                  <SidebarMenuButton aria-label="Settings" size="icon">
                    <svg className="size-4" data-testid="footer-icon" />
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarFooter>
          </div>
        </AppSidebarLayout>,
      );

      const triggerIcon = screen.container.querySelector<SVGElement>(
        '[data-sidebar="trigger"] svg',
      )!;
      const footerIcon = screen.container.querySelector<SVGElement>('[data-testid="footer-icon"]')!;

      for (const fontSize of [16, 18]) {
        document.documentElement.style.fontSize = `${fontSize}px`;
        await vi.waitFor(() => {
          const triggerRect = triggerIcon.getBoundingClientRect();
          const footerRect = footerIcon.getBoundingClientRect();
          expect(triggerRect.left + triggerRect.width / 2).toBeCloseTo(
            footerRect.left + footerRect.width / 2,
            1,
          );
        });
      }

      document.documentElement.style.fontSize = "16px";
      await page.viewport(375, 800);
      await vi.waitFor(() => {
        const mobileTriggerRect = triggerIcon.getBoundingClientRect();
        const mobileFooterRect = footerIcon.getBoundingClientRect();
        expect(mobileTriggerRect.left + mobileTriggerRect.width / 2).toBeCloseTo(
          mobileFooterRect.left + mobileFooterRect.width / 2,
          1,
        );
      });
    } finally {
      document.documentElement.classList.remove("wco");
      document.documentElement.style.fontSize = previousFontSize;
    }
  });
});

// regression: #19079
it("disables macOS window dragging in native fullscreen and restores it on exit", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  let setFullscreen: (fullscreen: boolean) => void;
  using _bridge = stubGlobal("desktopBridge", {
    getWindowFullscreenState: () => true,
    onWindowFullscreenStateChange: (listener: (fullscreen: boolean) => void) => {
      setFullscreen = listener;
      return () => {};
    },
    onMenuAction: () => () => {},
  });
  await using screen = await render(
    <AppSidebarLayout>
      <header className="drag-region" />
    </AppSidebarLayout>,
  );
  const titlebar = screen.getByRole("banner").element();
  const region = () => getComputedStyle(titlebar).getPropertyValue("-webkit-app-region");
  expect(region()).not.toBe("drag");
  await act(() => setFullscreen(false));
  expect(region()).toBe("drag");
});

it("leaves Pull requests on plain Escape, not on Shift+Escape or a dialog's Escape", async () => {
  await page.viewport(1280, 800);
  const layout = (dialog: boolean) => (
    <AppSidebarLayout>
      <button type="button">Outside</button>
      {dialog && (
        <div role="dialog" aria-modal="true">
          <button type="button">Inside</button>
        </div>
      )}
    </AppSidebarLayout>
  );
  await using screen = await render(layout(true), { router: "/pull-requests" });
  const router = screen.router!;
  using navigate = vi.spyOn(router, "navigate");

  await userEvent.click(screen.getByRole("button", { name: "Inside" }));
  await userEvent.keyboard("{Escape}");
  expect(navigate).not.toHaveBeenCalled();

  await screen.rerender(layout(false));
  await userEvent.click(screen.getByRole("button", { name: "Outside" }));
  await userEvent.keyboard("{Shift>}{Escape}{/Shift}");
  expect(navigate).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
});
