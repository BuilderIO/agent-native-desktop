import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { ModCard } from "./ModCard";
import { resetStoreInstallCountCacheForTest, StoreInstallCount } from "./StoreInstallCount";

function cleanupInstallCount() {
  return {
    [Symbol.dispose]() {
      resetStoreInstallCountCacheForTest();
      vi.restoreAllMocks();
    },
  };
}

it("renders nothing with zero DOM nodes when the server returns {} (hidden by default)", async () => {
  using _cleanup = cleanupInstallCount();
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response("{}", { status: 200 }));

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div data-testid="host">
          <StoreInstallCount kind="app" item="official/excalidraw" />
        </div>
      </TooltipProvider>
    </GTProvider>,
  );

  await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
  expect(screen.getByTestId("host").element().innerHTML).toBe("");
});

it("renders an unobtrusive install count when the server returns a positive number", async () => {
  using _cleanup = cleanupInstallCount();
  vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ installs: 1234 }), { status: 200 }),
  );

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <StoreInstallCount kind="app" item="official/excalidraw" />
      </TooltipProvider>
    </GTProvider>,
  );

  await expect.element(screen.getByText("1.2K installs")).toBeVisible();
});

it("does not fetch install counts for ModCard list cards, and only fetches in detail view", async () => {
  using _cleanup = cleanupInstallCount();
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ installs: 42 }), { status: 200 }));

  await using cardScreen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <ModCard
          name="Simple Sidebar"
          summary="Clean up the sidebar"
          appId="t3"
          appName="T3"
          promoId="simple-sidebar"
          action={<button type="button">Get</button>}
        />
      </TooltipProvider>
    </GTProvider>,
  );
  expect(fetchSpy).not.toHaveBeenCalled();
  await cardScreen.unmount();

  await using detailScreen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <ModCard
          detailOnly
          name="Simple Sidebar"
          summary="Clean up the sidebar"
          appId="t3"
          appName="T3"
          promoId="simple-sidebar"
          action={<button type="button">Get</button>}
        />
      </TooltipProvider>
    </GTProvider>,
  );

  await expect.element(detailScreen.getByText("42 installs")).toBeVisible();
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});
