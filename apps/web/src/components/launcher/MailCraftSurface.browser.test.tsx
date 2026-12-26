import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render, stubGlobal } from "../../../test/render";
import "~/index.css";

it("opens a fresh mailbox directly and keeps a skipped browser transfer available in options", async () => {
  const source = vi.fn(async (_request: { action: string }) => ({ mailcraftRunning: true }));
  using _bridge = stubGlobal("launcherPackages", { source, macToolsSupported: true });
  const { MailCraftSurface } = await import("./MailCraftSurface");
  const report = async (present: boolean) => {
    const probe = document.querySelector<HTMLIFrameElement>(
      'iframe[title="Check for browser mail"]',
    )!;
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: probe.contentWindow,
          data: { type: "mailcraft-storage", present },
        }),
      );
    });
  };
  try {
    await using screen = await render(<MailCraftSurface key="fresh" visible />);
    await report(false);
    expect(source).toHaveBeenCalledWith({ action: "mailcraftLaunch" });
    source.mockClear();
    await screen.rerender(<MailCraftSurface key="upgrade" visible />);
    await report(true);
    expect(source).not.toHaveBeenCalled();
    await expect.element(page.getByRole("button", { name: "Open browser mailbox" })).toBeVisible();
    await page.getByRole("button", { name: "Skip" }).click();
    expect(source).toHaveBeenCalledExactlyOnceWith({ action: "mailcraftLaunch" });
    await act(async () => {
      window.dispatchEvent(new Event("mailcraft-browser-mailbox"));
    });
    await page.getByRole("button", { name: "Choose saved copy" }).click();
    expect(source).toHaveBeenLastCalledWith({ action: "mailcraftChooseMailbox" });
  } finally {
    localStorage.removeItem("mailcraft.browserMailbox.dismissed");
    localStorage.removeItem("mailcraft.hasBrowserMailbox");
  }
});
