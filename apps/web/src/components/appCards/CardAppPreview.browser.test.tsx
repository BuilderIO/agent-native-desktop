import type { DesktopPreviewBridge } from "@t3tools/contracts/ipc";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  getPreviewConfig: vi.fn<DesktopPreviewBridge["getPreviewConfig"]>(),
}));

vi.mock(import("~/components/preview/previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: { getPreviewConfig: mocks.getPreviewConfig } as never,
}));

import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";

import { CardAppPreview } from "./InlineAppPreview";

async function renderCard(profileId: string) {
  return render(
    <AppAtomRegistryProvider>
      <CardAppPreview
        entry={{ displayName: "Calendar", url: "https://calendar.example/", profileId } as never}
        src="https://calendar.example/?date=2026-12-07"
        environmentId={"local" as EnvironmentId}
      />
    </AppAtomRegistryProvider>,
  );
}

it("loads the card in the app's desktop session once the session resolves", async () => {
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  mocks.getPreviewConfig.mockResolvedValue({ partition: "persist:calendar-qa" } as never);
  try {
    await using screen = await renderCard("calendar-qa");

    await expect.poll(() => screen.container.querySelector("webview")).not.toBeNull();
    const webview = screen.container.querySelector("webview")!;
    expect(mocks.getPreviewConfig).toHaveBeenCalledWith("local", "calendar-qa", false);
    expect(webview).toHaveAttribute("partition", "persist:calendar-qa");
    expect(webview).toHaveAttribute(
      "src",
      "https://calendar.example/?date=2026-12-07&embedded=1&inline=1&inlineCard=1&agentSidebar=closed&colorScheme=light",
    );
  } finally {
    Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("says the preview failed instead of loading it signed out", async () => {
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  mocks.getPreviewConfig.mockRejectedValue(new Error("no session"));
  try {
    await using screen = await renderCard("calendar-broken");

    await expect.element(screen.getByRole("alert")).toBeVisible();
    expect(screen.container.querySelector("webview, iframe")).toBeNull();
  } finally {
    Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("reuses the exact workspace app partition and origin across multiple inline cards", async () => {
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  mocks.getPreviewConfig.mockClear();
  mocks.getPreviewConfig.mockResolvedValue({
    partition: "persist:t3code-preview-agent-native-app-mail-shared",
  } as never);
  const mailEntry = {
    displayName: "Mail",
    url: "https://mail.agent-native.com/",
    profileId: "anapp-mail-shared",
  } as never;
  try {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <CardAppPreview
          entry={mailEntry}
          src="https://mail.agent-native.com/inbox/thread-1"
          environmentId={"local" as EnvironmentId}
        />
        <CardAppPreview
          entry={mailEntry}
          src="https://mail.agent-native.com/inbox/thread-2"
          environmentId={"local" as EnvironmentId}
        />
      </AppAtomRegistryProvider>,
    );

    await expect.poll(() => screen.container.querySelectorAll("webview").length).toBe(2);
    const webviews = Array.from(screen.container.querySelectorAll("webview"));
    for (const webview of webviews) {
      expect(webview).toHaveAttribute(
        "partition",
        "persist:t3code-preview-agent-native-app-mail-shared",
      );
      expect(new URL(webview.getAttribute("src")!).origin).toBe("https://mail.agent-native.com");
    }
    expect(mocks.getPreviewConfig).toHaveBeenCalledWith("local", "anapp-mail-shared", false);
  } finally {
    Reflect.deleteProperty(window, "desktopBridge");
  }
});

it("waits on desktop instead of falling back to an unpartitioned iframe when environmentId is missing", async () => {
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  try {
    await using screen = await render(
      <AppAtomRegistryProvider>
        <CardAppPreview
          entry={
            { displayName: "Calendar", url: "https://calendar.example/", profileId: "cal" } as never
          }
          src="https://calendar.example/?date=2026-12-07"
          environmentId={null}
        />
      </AppAtomRegistryProvider>,
    );

    expect(screen.container.querySelector("iframe, webview")).toBeNull();
    expect(screen.container.querySelector("[data-slot=skeleton]")).not.toBeNull();
  } finally {
    Reflect.deleteProperty(window, "desktopBridge");
  }
});
