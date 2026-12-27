import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render, stubGlobal } from "../../../test/render";
import "~/index.css";

it("keeps the protected browser frame mounted through Mac build failure, dismissal, retry and success", async () => {
  const build = Promise.withResolvers<void>();
  let installed = false;
  let attempts = 0;
  const source = vi.fn(async ({ action }: { action: string }) => {
    if (action === "editorInstall") {
      if (++attempts <= 2) throw new Error("private compiler diagnostic");
      await build.promise;
      installed = true;
    }
    return { nativeReady: installed, activeVersion: "0.19.0" };
  });
  const url = "https://mailcraft.artcraft.invalid/";
  using _bridge = stubGlobal("launcherPackages", {
    source,
    macToolsSupported: true,
    ensure: async () => ({ url, version: "0.17.1", checkedAt: 1 }),
  });
  const { MailCraftSurface } = await import("./MailCraftSurface");
  await using screen = await render(<MailCraftSurface visible browserUrl={url} />);
  const frame = () =>
    screen.container.querySelector<HTMLIFrameElement>(
      'iframe[data-launcher-app-frame][data-editor-id="mailcraft"]',
    );
  const original = frame();
  expect(original?.src).toBe(url);
  await page.getByRole("button", { name: "Get MailCraft for Mac" }).click();
  expect(frame()).toBe(original);
  const failure = page.getByRole("alert");
  await expect.element(failure).toHaveTextContent("Could not install the Mac app");
  expect(screen.container.textContent).not.toContain("private compiler diagnostic");
  await page.getByRole("button", { name: "Dismiss" }).click();
  await page.getByRole("button", { name: "Get MailCraft for Mac" }).click();
  await expect.element(failure).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.element(failure).not.toBeInTheDocument();
  expect(frame()).toBe(original);
  await act(async () => build.resolve());
  await expect.element(page.getByRole("button", { name: "Open MailCraft for Mac" })).toBeVisible();
  expect(frame()).toBe(original);
  expect(source).not.toHaveBeenCalledWith({ action: "mailcraftLaunch" });
});
