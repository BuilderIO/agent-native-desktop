import "../../../test/storeAgent";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { LauncherHome } from "./LauncherHome";

const source = vi.hoisted(() => {
  localStorage.removeItem("agent-native:launcher-library:v1");
  return vi.fn();
});
vi.mock("./sourceClient", () => ({
  source,
  hasT3: true,
  hasSource: true,
  subscribeToT3Update: vi.fn(),
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./modJobGateway", () => ({ modJobGateway: {}, resumeModJobs: vi.fn() }));
vi.mock("./modJobChat", () => ({ attachModJobChat: vi.fn(), askModJobAgent: vi.fn() }));

it("keeps the Store viewport still while Get runs and when it fails", async () => {
  await page.viewport(1180, 780);
  const install = Promise.withResolvers<never>();
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "dbeaverInstall") return install.promise;
    return { apps: [] };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div className="h-screen bg-background text-foreground">
          <LauncherHome entries={[]} initialPage="store" onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </div>
      </TooltipProvider>
    </GTProvider>,
  );
  // Discover can feature DBeaver in a card. The Apps tab always lists its row and Get.
  await screen.getByRole("tab", { name: "Apps" }).click();
  const get = screen.getByRole("button", { name: "Get DBeaver", exact: true });
  await expect.element(get).toBeVisible();
  const button = get.element();
  button.scrollIntoView({ block: "center" });
  const scroller = button.closest("main")!;
  const top = scroller.scrollTop;
  const height = scroller.scrollHeight;
  expect(top).toBeGreaterThan(0);
  await get.click();
  await expect
    .element(screen.getByRole("progressbar", { name: "Preparing… DBeaver" }))
    .toBeVisible();
  expect(scroller.scrollTop).toBe(top);
  expect(scroller.scrollHeight).toBe(height);
  install.reject(new Error("The download failed"));
  await expect.element(get).toBeEnabled();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  expect(source.mock.calls.filter(([request]) => request.action === "dbeaverInstall")).toHaveLength(
    2,
  );
  expect(scroller.scrollTop).toBe(top);
  expect(scroller.scrollHeight).toBe(height);
});
