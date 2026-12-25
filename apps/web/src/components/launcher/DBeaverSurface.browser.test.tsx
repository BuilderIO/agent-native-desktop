import "../../../test/storeAgent";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { DBeaverDetailMods } from "./DBeaverSurface";

const source = vi.hoisted(() => vi.fn());
const confirm = vi.hoisted(() => vi.fn());
const rememberNativeInstall = vi.hoisted(() => vi.fn());

vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: confirm }));
vi.mock("./library", () => ({
  rememberNativeInstall,
  pendingAppSetup: () => undefined,
  removalReceipt: () => undefined,
}));
vi.mock("@agent-native/shell", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agent-native/shell")>()),
  registerAppCaptureTarget: () => () => {},
}));

const status = {
  supported: true,
  installed: false,
  source: null,
  appPath: null,
  version: null,
  verified: false,
  teamId: null,
  assistantEnabled: false,
  assistantId: "dbeaver",
  studioEnabled: false,
  mermaidEnabled: false,
  compareEnabled: false,
  studioRestartRequired: false,
  studioId: "dbeaver-query-studio",
  running: false,
  bridge: null,
};

it("installs DBeaver from Get, remembers it, then turns the assistant on and off", async () => {
  source.mockReset();
  confirm.mockReset();
  rememberNativeInstall.mockReset();
  const calls: string[] = [];
  let installed = false;
  let assistant = false;
  const download = Promise.withResolvers<void>();
  source.mockImplementation(async (req: { action: string; enabled?: boolean }) => {
    calls.push(req.action);
    if (req.action === "dbeaverInstall") {
      await download.promise;
      installed = true;
    }
    if (req.action === "dbeaverSetAssistant") assistant = req.enabled === true;
    return {
      dbeaver: {
        ...status,
        installed,
        version: installed ? "26.3.0" : null,
        assistantEnabled: assistant,
      },
    };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <DBeaverDetailMods />
    </GTProvider>,
  );
  const get = screen.getByRole("button", { name: "Get Ask an assistant about SQL" });
  await expect.element(get).toBeVisible();
  expect(screen.container.textContent).not.toMatch(/Installs DBeaver first/);
  await get.click();
  await expect.element(screen.getByText("Installing DBeaver")).toBeVisible();
  download.resolve();
  await expect
    .element(screen.getByRole("button", { name: "Manage Ask an assistant about SQL" }))
    .toBeEnabled();
  expect(calls.filter((action) => !action.startsWith("nativeReload"))).toEqual([
    "dbeaverStatus",
    "dbeaverInstall",
    "dbeaverSetAssistant",
  ]);
  expect(rememberNativeInstall).toHaveBeenCalledWith("dbeaver", "26.3.0");
  await screen.getByRole("button", { name: "Manage Ask an assistant about SQL" }).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  await expect.element(get).toBeEnabled();
  expect(source).toHaveBeenLastCalledWith({ action: "dbeaverSetAssistant", enabled: false });
  expect(confirm).not.toHaveBeenCalled();
});

it("turns Query studio on and back off", async () => {
  source.mockReset();
  let studio = false;
  source.mockImplementation(async (req: { action: string; enabled?: boolean }) => {
    if (req.action === "dbeaverSetStudio") studio = req.enabled === true;
    return {
      dbeaver: {
        ...status,
        installed: true,
        version: "26.3.0",
        assistantEnabled: true,
        studioEnabled: studio,
        studioRestartRequired: studio,
      },
    };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <DBeaverDetailMods />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Get Query studio" }).click();
  await expect.element(screen.getByRole("button", { name: "Manage Query studio" })).toBeEnabled();
  await screen.getByRole("button", { name: "Manage Query studio" }).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Get Query studio" })).toBeEnabled();
  await expect
    .element(screen.getByRole("button", { name: "Manage Ask an assistant about SQL" }))
    .toBeEnabled();
  expect(
    source.mock.calls
      .map(([request]) => request.action)
      .filter((action) => !action.startsWith("nativeReload")),
  ).toEqual(["dbeaverStatus", "dbeaverSetStudio", "dbeaverSetStudio"]);
});

it.each([
  ["Copy Mermaid", "dbeaverSetMermaid", "mermaidEnabled"],
  ["Compare results", "dbeaverSetCompare", "compareEnabled"],
])("installs and removes %s independently of Query studio", async (name, action, field) => {
  source.mockReset();
  let studio = false;
  let enabled = false;
  source.mockImplementation(async (req: { action: string; enabled?: boolean }) => {
    if (req.action === action) enabled = req.enabled === true;
    if (req.action === "dbeaverSetStudio") studio = req.enabled === true;
    return {
      dbeaver: {
        ...status,
        installed: true,
        version: "26.3.0",
        studioEnabled: studio,
        studioRestartRequired: studio,
        [field]: enabled,
      },
    };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <DBeaverDetailMods />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Get Query studio" }).click();
  await expect.element(screen.getByRole("button", { name: "Manage Query studio" })).toBeEnabled();
  expect(source).toHaveBeenCalledWith({ action: "dbeaverSetStudio", enabled: true });
  const get = screen.getByRole("button", { name: `Get ${name}` });
  await get.click();
  await screen.getByRole("button", { name: `Manage ${name}` }).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  await expect.element(get).toBeEnabled();
  expect(source).toHaveBeenLastCalledWith({ action, enabled: false });
  await screen.getByRole("button", { name: "Manage Query studio" }).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Get Query studio" })).toBeEnabled();
});

it("leads DBeaver's four mods with two screenshot tiles and lists the rest", async () => {
  source.mockReset();
  source.mockResolvedValue({ dbeaver: status });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <DBeaverDetailMods />
    </GTProvider>,
  );
  const assistant = screen.getByRole("article", { name: "Ask an assistant about SQL" });
  await expect.element(assistant).toBeVisible();
  const tiles = screen.container.querySelectorAll("[data-mod-card]");
  expect(Array.from(tiles, (tile) => tile.getAttribute("data-mod-card"))).toEqual([
    "dbeaver:assistant",
    "dbeaver:copy-mermaid",
  ]);
  expect(screen.getByRole("article").elements()).toHaveLength(4);
  for (const tile of tiles) {
    const image = tile.querySelector<HTMLImageElement>("[data-mod] img")!;
    await image.decode();
    await expect.element(image).toBeVisible();
  }
});

it("cancels while DBeaver installs first and leaves the mod off", async () => {
  source.mockReset();
  const calls: string[] = [];
  const download = Promise.withResolvers<void>();
  source.mockImplementation(async (req: { action: string }) => {
    calls.push(req.action);
    if (req.action === "dbeaverInstall") {
      await download.promise;
      return { dbeaver: { ...status, installed: true, version: "26.3.0" } };
    }
    return { dbeaver: status };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <DBeaverDetailMods />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Get Ask an assistant about SQL" }).click();
  await expect.element(screen.getByText("Installing DBeaver")).toBeVisible();
  await screen.getByRole("button", { name: "Cancel Ask an assistant about SQL" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Get Ask an assistant about SQL" }))
    .toBeEnabled();
  download.resolve();
  await vi.waitFor(() => expect(calls).toContain("dbeaverInstall"));
  expect(calls).not.toContain("dbeaverSetAssistant");
});
