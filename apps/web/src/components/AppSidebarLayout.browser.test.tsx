import "../index.css";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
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
});
