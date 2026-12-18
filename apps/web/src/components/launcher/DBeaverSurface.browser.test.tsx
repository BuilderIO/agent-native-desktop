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
vi.mock("./library", () => ({ rememberNativeInstall, pendingAppSetup: () => undefined }));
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
  source.mockImplementation(async (req: { action: string; enabled?: boolean }) => {
    calls.push(req.action);
    if (req.action === "dbeaverInstall") installed = true;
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
  await expect.element(screen.getByText("Installs DBeaver first").first()).toBeVisible();
  await get.click();
  await expect
    .element(screen.getByRole("button", { name: "Manage Ask an assistant about SQL" }))
    .toBeEnabled();
  expect(calls).toEqual(["dbeaverStatus", "dbeaverInstall", "dbeaverSetAssistant"]);
  expect(rememberNativeInstall).toHaveBeenCalledWith("dbeaver", "26.3.0");
  await screen.getByRole("button", { name: "Manage Ask an assistant about SQL" }).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  await expect.element(get).toBeEnabled();
  expect(source).toHaveBeenLastCalledWith({ action: "dbeaverSetAssistant", enabled: false });
  expect(confirm).not.toHaveBeenCalled();
});

it("shows a pending restart only until the Query studio change is undone", async () => {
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
  const restart = screen.getByText("Reopen DBeaver to apply changes.");
  await expect.element(restart).toBeVisible();
  await screen.getByRole("button", { name: "Manage Query studio" }).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Get Query studio" })).toBeEnabled();
  await expect.element(restart).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Manage Ask an assistant about SQL" }))
    .toBeEnabled();
  expect(source.mock.calls.map(([request]) => request.action)).toEqual([
    "dbeaverStatus",
    "dbeaverSetStudio",
    "dbeaverSetStudio",
  ]);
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
