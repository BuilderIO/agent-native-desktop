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

it("keeps chat header buttons clear of the native window buttons", async () => {
  const root = document.documentElement;
  // The header classes ChatView uses for a chat that fills the window, and for one beside its app.
  const full = "px-3 sm:px-5 wco:pr-(--workspace-native-controls-inset) pr-3 sm:pr-3";
  const beside =
    "pr-3 sm:pr-3 wco:in-data-[chat-edge=right]:pr-(--workspace-native-controls-inset)";
  root.style.setProperty("--workspace-native-controls-inset", "150px");
  try {
    await using screen = await render(
      <div data-sidebar-style="chatgpt">
        <header data-chat-header data-launcher-chat className={full} />
        <div data-chat-edge="left">
          <header data-chat-header data-launcher-chat className={beside} />
        </div>
        <div data-chat-edge="right">
          <header data-chat-header data-launcher-chat className={beside} />
        </div>
      </div>,
    );
    const padding = () =>
      [...screen.container.querySelectorAll("header")].map(
        (header) => getComputedStyle(header).paddingRight,
      );
    expect(padding()).toEqual(["12px", "12px", "12px"]);
    root.classList.add("wco");
    expect(padding()).toEqual(["150px", "12px", "150px"]);
  } finally {
    root.classList.remove("wco");
    root.style.removeProperty("--workspace-native-controls-inset");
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
