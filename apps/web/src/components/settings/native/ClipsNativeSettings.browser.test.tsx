import { RegistryProvider } from "@effect/atom-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../../test/render";
import { ClipsNativeSettings } from "./ClipsNativeSettings";

let openClips: ReturnType<typeof vi.fn>;

function installBridge(companionWarnings: readonly string[] = []) {
  openClips = vi.fn(async () => undefined);
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: { native: { companionWarnings: async () => companionWarnings, openClips } },
  });
}

async function setup(companionWarnings: readonly string[] = []) {
  installBridge(companionWarnings);
  return render(
    <RegistryProvider>
      <ClipsNativeSettings />
    </RegistryProvider>,
    { router: false },
  );
}

it("opens the Clips recorder from the app's own settings", async () => {
  await using _screen = await setup();
  await page.getByRole("button", { name: "Open recorder" }).click();
  expect(openClips).toHaveBeenCalledTimes(1);
});

it("surfaces capture cleanup warnings the desktop reports", async () => {
  await using _screen = await setup(["files-retained"]);
  await expect
    .element(
      page.getByText(
        "Recording files were retained because capture cleanup could not be confirmed.",
      ),
    )
    .toBeVisible();
});
