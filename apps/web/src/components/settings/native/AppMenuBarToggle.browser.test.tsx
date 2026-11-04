import { RegistryProvider } from "@effect/atom-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../../test/render";
import { AppMenuBarToggle } from "./AppMenuBarToggle";

let updateMenuBarPreferences: ReturnType<typeof vi.fn>;

function installBridge(initial: { meetings: boolean; clips: boolean; calendar: boolean }) {
  updateMenuBarPreferences = vi.fn(async (next: typeof initial) => next);
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      native: {
        menuBarPreferences: async () => initial,
        updateMenuBarPreferences,
      },
    },
  });
}

async function setup(appKey: "meetings" | "clips" | "calendar" = "meetings") {
  installBridge({ meetings: true, clips: true, calendar: false });
  return render(
    <RegistryProvider>
      <AppMenuBarToggle appKey={appKey} />
    </RegistryProvider>,
    { router: false },
  );
}

it("toggles an app's own menu-bar item and writes only that key", async () => {
  await using _screen = await setup("meetings");
  await expect.element(page.getByText("Show upcoming meetings and start notes.")).toBeVisible();
  await page.getByRole("switch", { name: "Meeting Notes menu bar item" }).click();
  expect(updateMenuBarPreferences).toHaveBeenCalledWith({
    meetings: false,
    clips: true,
    calendar: false,
  });
});
