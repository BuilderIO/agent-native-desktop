import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import ChatMarkdown from "../ChatMarkdown";
import "../../index.css";
import "./sidebarAppearance.css";

it("keeps the provider header on the chat background in both themes", async () => {
  const root = document.documentElement;
  const initialTheme = root.getAttribute("data-theme-id");
  const initialDark = root.classList.contains("dark");
  root.setAttribute("data-theme-id", "launcher-test");
  try {
    await using screen = await render(
      <div data-sidebar-state="collapsed">
        <div className="workspace-app-layout">
          <section data-app-split-chat>
            <div data-chat-column data-sidebar-style="claude">
              <header data-chat-header className="bg-background" />
              <div data-chat-canvas className="bg-background" />
            </div>
          </section>
        </div>
      </div>,
    );
    const column = screen.container.querySelector<HTMLElement>("[data-chat-column]")!;
    const header = column.querySelector("header")!;
    const canvas = column.querySelector("[data-chat-canvas]")!;
    for (const provider of ["claude", "chatgpt"]) {
      column.dataset.sidebarStyle = provider;
      for (const dark of [false, true]) {
        root.classList.toggle("dark", dark);
        const background = getComputedStyle(column).backgroundColor;
        expect(getComputedStyle(header).backgroundColor).toBe(background);
        expect(getComputedStyle(canvas).backgroundColor).toBe(background);
        expect(getComputedStyle(header).borderBottomColor).toBe("rgba(0, 0, 0, 0)");
      }
    }
  } finally {
    root.classList.toggle("dark", initialDark);
    if (initialTheme === null) root.removeAttribute("data-theme-id");
    else root.setAttribute("data-theme-id", initialTheme);
  }
});

it.each(["claude", "chatgpt"])(
  "uses the app fonts for %s replies during and after streaming",
  async (provider) => {
    const reply = (streaming: boolean) => (
      <div data-chat-column data-sidebar-style={provider}>
        <div data-assistant-citation-source="reply">
          <ChatMarkdown
            cwd={undefined}
            text={streaming ? "Run `test`" : "Run `test` again."}
            isStreaming={streaming}
          />
        </div>
      </div>
    );
    await using screen = await render(reply(true));
    const { container } = screen;
    const proseFont = () => getComputedStyle(container.querySelector("p")!).fontFamily;
    const codeFont = () => getComputedStyle(container.querySelector("code")!).fontFamily;
    expect(proseFont()).toBe(getComputedStyle(document.body).fontFamily);
    expect(codeFont()).toContain("monospace");

    container.style.setProperty("--font-sans", "Verdana, sans-serif");
    container.style.setProperty("--font-mono", "Menlo, monospace");
    container.style.fontFamily = "var(--font-sans)";
    await screen.rerender(reply(false));
    expect(proseFont()).toBe("Verdana, sans-serif");
    expect(codeFont()).toBe("Menlo, monospace");
  },
);
