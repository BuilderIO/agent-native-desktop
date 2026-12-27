import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render, stubGlobal } from "../../../test/render";
import "~/index.css";

it("opens a fresh mailbox directly and keeps a skipped browser transfer available in options", async () => {
  const source = vi.fn(async (request: { action: string; mailboxId?: string }) =>
    request.action === "mailcraftPreviousMailbox" && !request.mailboxId
      ? {
          mailcraftCopies: [
            { id: "first", date: 1000000000000 },
            { id: "second", date: 1600000000000 },
          ],
        }
      : {
          nativeReady: true,
          activeVersion: "0.19.0",
          mailcraftRunning: true,
          mailcraftPrevious: true,
        },
  );
  const url = "https://mailcraft.artcraft.invalid/";
  const ensure = vi.fn(async () => ({ url, version: "0.17.1", checkedAt: 1 }));
  using _bridge = stubGlobal("launcherPackages", { source, ensure, macToolsSupported: true });
  const { acquire, editors, useLibrary } = await import("./library");
  const app = editors.find((entry) => entry.id === "mailcraft")!;
  function Tab() {
    const tab = useLibrary().tabs.find((item) => item.app.id === app.id)!;
    return <MailCraftSurface key={tab.url} visible browserUrl={tab.url} />;
  }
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
    source.mockRejectedValueOnce(new Error("MailCraft did not start."));
    await page.getByRole("button", { name: "Bring my mail" }).click();
    expect(source).toHaveBeenLastCalledWith({ action: "mailcraftPreviousMailbox" });
    await expect.element(page.getByRole("button", { name: "Use previous mailbox" })).toBeVisible();
    source.mockClear();
    await page.getByRole("button", { name: "Skip" }).click();
    expect(source).toHaveBeenCalledExactlyOnceWith({ action: "mailcraftLaunch" });
    await act(async () => {
      await acquire(app, "open");
    });
    await screen.rerender(<Tab />);
    await report(true);
    await act(async () => {
      window.dispatchEvent(new Event("mailcraft-browser-mailbox"));
    });
    expect(ensure).toHaveBeenCalledWith("mailcraft", "manual");
    const frame = () =>
      screen.container.querySelector<HTMLIFrameElement>(
        'iframe[data-launcher-app-frame][data-editor-id="mailcraft"]',
      );
    const browser = frame();
    expect(browser?.src).toBe(url);
    await page.getByRole("button", { name: "Bring my mail" }).click();
    expect(source).toHaveBeenLastCalledWith({ action: "mailcraftBringMail" });
    expect(frame()).toBe(browser);
    await page.getByRole("button", { name: "Choose saved copy" }).click();
    expect(source).toHaveBeenLastCalledWith({ action: "mailcraftChooseMailbox" });
    expect(frame()).toBe(browser);
    await page.getByRole("button", { name: "Use previous mailbox" }).click();
    await page.getByRole("button", { name: /2001/ }).click();
    expect(source).toHaveBeenLastCalledWith({
      action: "mailcraftPreviousMailbox",
      mailboxId: "first",
    });
  } finally {
    localStorage.removeItem("mailcraft.browserMailbox.dismissed");
    localStorage.removeItem("mailcraft.hasBrowserMailbox");
  }
});
