import { expect, it, vi } from "vite-plus/test";
import { attachLivePaneView, type LivePaneSnapshot } from "./workspaceAppLiveView";

it("keeps Docs highlights separate from automatic pane context and ignores password selections", async () => {
  const location = new URL("https://apps.example.test/docs/note");
  const guest = new EventTarget();
  let text = "Review the contract";
  let password = false;
  const page = Object.assign(new EventTarget(), { getSelection: () => text });
  Object.assign(page, { top: page });
  const views: LivePaneSnapshot[] = [];
  const executeJavaScript = async (code: string) =>
    new Function(
      "window",
      "document",
      "location",
      "console",
      "sessionStorage",
      "MutationObserver",
      `return ${code}`,
    )(
      page,
      { title: "Notes", activeElement: { matches: () => password } },
      location,
      {
        info: (message: string) =>
          guest.dispatchEvent(Object.assign(new Event("console-message"), { message })),
      },
      { getItem: () => null },
      class {
        observe() {}
        disconnect() {}
      },
    ) as unknown;
  const detach = attachLivePaneView(
    Object.assign(guest, { getURL: () => location.href, executeJavaScript }),
    "https://apps.example.test/docs",
    '() => ({ screen: "Notes" })',
    '() => "current row"',
    (view) => views.push(view),
    () => {},
  );
  try {
    await vi.waitFor(() => expect(views.at(-1)).toMatchObject({ highlight: text, selection: "" }));
    text = "";
    page.dispatchEvent(new Event("selectionchange"));
    await vi.waitFor(() =>
      expect(views.at(-1)).toMatchObject({ highlight: "", selection: "current row" }),
    );
    password = true;
    text = "never send";
    page.dispatchEvent(
      new CustomEvent("agent-native:screen-settled", { detail: { title: "New page" } }),
    );
    await vi.waitFor(() => expect(views.at(-1)?.liveState).toContain("New page"));
    expect(views.at(-1)?.highlight).toBe("");
  } finally {
    detach();
  }
});
