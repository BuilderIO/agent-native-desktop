import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { InlineAppPreview } from "./InlineAppPreview";

/** A page that posts each height to its parent, as an app does when its content resizes. */
function pagePosting(...heights: ReadonlyArray<number>) {
  const posts = heights
    .map((height) => `parent.postMessage({type:"agent-native:inline-height",height:${height}},"*")`)
    .join(";");
  return `data:text/html,${encodeURIComponent(`<script>${posts}</script>`)}`;
}

it("loads the page as a card in an iframe in browser mode", async () => {
  await using screen = await render(
    <InlineAppPreview title="Calendar" src="https://calendar.example/event/1" />,
  );

  await expect
    .element(screen.getByTitle("Calendar"))
    .toHaveAttribute(
      "src",
      "https://calendar.example/event/1?embedded=1&inline=1&inlineCard=1&agentSidebar=closed",
    );
  await expect
    .element(screen.getByTitle("Calendar"))
    .toHaveAttribute("sandbox", "allow-same-origin allow-scripts allow-forms allow-popups");
});

it("opens at the card's height, then fits the height its own page reports", async () => {
  await using screen = await render(
    <InlineAppPreview title="Calendar" src="data:text/html,quiet" height={420} />,
  );
  const frame = screen.getByTitle("Calendar").element().parentElement!;
  expect(frame.style.height).toBe("420px");

  window.postMessage({ type: "agent-native:inline-height", height: 200 }, "*");
  await screen.rerender(
    <InlineAppPreview key="posting" title="Mail" src={pagePosting(250, 9_000)} height={420} />,
  );
  await expect
    .poll(() => screen.getByTitle("Mail").element().parentElement?.style.height)
    .toBe("600px");
  expect(frame.style.height).toBe("420px");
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
      "https://calendar.example/event/1?embedded=1&inline=1&inlineCard=1&agentSidebar=closed",
    );
    expect(webview).toHaveAttribute(
      "webpreferences",
      "sandbox=yes,contextIsolation=yes,nodeIntegration=no",
    );
    expect(webview).toHaveAttribute("allowpopups", "true");

    const channel = "agent-native:inline-height";
    const report = Object.assign(new Event("ipc-message"), {
      channel,
      args: [{ type: channel, height: 240 }],
    });
    webview!.dispatchEvent(report);
    await expect.poll(() => webview!.parentElement?.style.height).toBe("240px");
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
