import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render, stubGlobal } from "../../../test/render";
import "~/index.css";

it("keeps the protected browser frame mounted when the Mac build finishes", async () => {
  const build = Promise.withResolvers<void>();
  let installed = false;
  const source = vi.fn(async ({ action }: { action: string }) => {
    if (action === "editorInstall") {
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
  await act(async () => build.resolve());
  await expect.element(page.getByRole("button", { name: "Open MailCraft for Mac" })).toBeVisible();
  expect(frame()).toBe(original);
  expect(source).not.toHaveBeenCalledWith({ action: "mailcraftLaunch" });
});
