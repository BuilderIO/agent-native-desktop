import { expect, it } from "vite-plus/test";
import "../index.css";
import { render } from "../../test/render";

const resolveToken = (token: string) => {
  const probe = document.createElement("div");
  probe.style.color = `var(${token})`;
  document.body.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
};

it("matches the chat header background and bottom border to the app chrome when the sidebar is collapsed beside an open app", async () => {
  const root = document.documentElement;
  root.setAttribute("data-guest-surface", "rgb(10, 10, 10)");
  root.style.setProperty("--shell-app-surface", "rgb(10, 10, 10)");
  root.style.setProperty("--shell-app-hairline", "rgb(42, 42, 42)");
  root.style.setProperty("--shell-app-on-surface", "rgb(245, 245, 245)");
  root.style.setProperty("--shell-app-on-surface-muted", "rgb(160, 160, 160)");
  try {
    await using screen = await render(
      <div data-slot="sidebar-wrapper" data-sidebar-state="collapsed">
        <div className="workspace-app-layout">
          <div className="w-1/2" data-app-split-chat>
            <div data-workspace-titlebar-controls>
              <button type="button" data-slot="toggle">
                New
              </button>
            </div>
            <header data-chat-header className="bg-background">
              New thread
            </header>
          </div>
          <div className="w-1/2">
            <header data-workspace-app-header className="border-b border-border">
              Calendar
            </header>
          </div>
        </div>
      </div>,
    );

    const chatHeader = screen.container.querySelector<HTMLElement>("[data-chat-header]")!;
    const appHeader = screen.container.querySelector<HTMLElement>("[data-workspace-app-header]")!;
    const titlebarControl = screen.container.querySelector<HTMLElement>(
      '[data-workspace-titlebar-controls] [data-slot="toggle"]',
    )!;

    const chatStyle = getComputedStyle(chatHeader);
    const appStyle = getComputedStyle(appHeader);

    expect(chatStyle.backgroundColor).toBe("rgb(10, 10, 10)");
    expect(chatStyle.backgroundColor).toBe(appStyle.backgroundColor);
    expect(chatStyle.borderBottomWidth).toBe("1px");
    expect(chatStyle.borderBottomColor).toBe("rgb(42, 42, 42)");
    expect(chatStyle.color).toBe("rgb(245, 245, 245)");
    expect(getComputedStyle(titlebarControl).color).toBe("rgb(160, 160, 160)");

    // Expanding the sidebar restores the normal chat header chrome.
    screen.container
      .querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')!
      .setAttribute("data-sidebar-state", "expanded");
    expect(getComputedStyle(chatHeader).borderBottomWidth).toBe("0px");
    expect(getComputedStyle(chatHeader).backgroundColor).toBe(resolveToken("--background"));
  } finally {
    root.removeAttribute("data-guest-surface");
    root.style.removeProperty("--shell-app-surface");
    root.style.removeProperty("--shell-app-hairline");
    root.style.removeProperty("--shell-app-on-surface");
    root.style.removeProperty("--shell-app-on-surface-muted");
  }
});
