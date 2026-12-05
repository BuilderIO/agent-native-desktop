import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { InlineAppPreview } from "./InlineAppPreview";

const shell = vi.hoisted(() => ({ hideWorkspaceApp: vi.fn() }));
vi.mock("@agent-native/shell", () => shell);

it("loads the page as a card in an iframe in browser mode", async () => {
  shell.hideWorkspaceApp.mockReset();
  const onPopOut = vi.fn();
  await using screen = await render(
    <InlineAppPreview
      title="Calendar"
      src="https://calendar.example/event/1"
      onPopOut={onPopOut}
    />,
  );

  await expect
    .element(screen.getByTitle("Calendar"))
    .toHaveAttribute(
      "src",
      "https://calendar.example/event/1?embedded=1&inlineCard=1&agentSidebar=closed",
    );
  await expect
    .element(screen.getByTitle("Calendar"))
    .toHaveAttribute("sandbox", "allow-same-origin allow-scripts allow-forms allow-popups");
  await screen.getByRole("button", { name: "Open in workspace pane" }).click();
  expect(onPopOut).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Show inline" }).click();
  expect(shell.hideWorkspaceApp).toHaveBeenCalledOnce();
  await expect
    .element(screen.getByRole("button", { name: "Open in workspace pane" }))
    .toBeVisible();
});

it("leaves data URLs untouched", async () => {
  await using screen = await render(
    <InlineAppPreview title="Preview" src="data:text/html,%3Ctitle%3EPreview%3C/title%3E" />,
  );

  await expect
    .element(screen.getByTitle("Preview"))
    .toHaveAttribute("src", "data:text/html,%3Ctitle%3EPreview%3C/title%3E");
});

it("uses the workspace app session partition in Electron", async () => {
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  try {
    await using screen = await render(
      <InlineAppPreview
        title="Calendar"
        src="https://calendar.example/event/1"
        session={{
          status: "ready",
          partition: "persist:t3code-preview-agent-native-app-calendar-profile",
        }}
      />,
    );

    const webview = screen.container.querySelector("webview");
    expect(webview).not.toBeNull();
    expect(webview).toHaveAttribute(
      "partition",
      "persist:t3code-preview-agent-native-app-calendar-profile",
    );
    expect(webview).toHaveAttribute(
      "src",
      "https://calendar.example/event/1?embedded=1&inlineCard=1&agentSidebar=closed",
    );
    expect(webview).toHaveAttribute(
      "webpreferences",
      "sandbox=yes,contextIsolation=yes,nodeIntegration=no",
    );
    expect(webview).toHaveAttribute("allowpopups", "true");
  } finally {
    Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("holds the card's space while the desktop session loads, and says when it fails", async () => {
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  try {
    await using loading = await render(
      <InlineAppPreview
        title="Calendar"
        src="https://calendar.example/event/1"
        session={{ status: "loading" }}
      />,
    );
    expect(loading.container.querySelector("webview, iframe")).toBeNull();
    expect(loading.container.querySelector("[data-slot=skeleton]")).not.toBeNull();

    await using failed = await render(
      <InlineAppPreview title="Mail" src="https://mail.example/" session={{ status: "failed" }} />,
    );
    expect(failed.container.querySelector("webview, iframe")).toBeNull();
    await expect.element(failed.getByRole("alert")).toBeVisible();
  } finally {
    Reflect.deleteProperty(window, "desktopBridge");
  }
});
