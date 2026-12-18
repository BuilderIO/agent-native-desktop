import "../../../test/storeAgent";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { AppFlowyDetailMods, AppFlowySurface } from "./AppFlowySurface";
import type { AppFlowySourceStatus, AppFlowyStatus } from "./appflowyClient";

const { source, confirm } = vi.hoisted(() => ({ source: vi.fn(), confirm: vi.fn() }));

const rememberNativeInstall = vi.hoisted(() => vi.fn());
vi.mock("./library", () => ({
  rememberNativeInstall,
  pendingAppSetup: () => undefined,
  removalReceipt: () => undefined,
}));
vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));
vi.mock("./nativeReloadClient", () => ({
  useNativeReload: () => ({
    status: null,
    busy: false,
    blocked: false,
    reload: vi.fn(),
    setAutoReload: vi.fn(),
  }),
}));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: confirm }));

const none: AppFlowyStatus = {
  supported: true,
  installed: false,
  source: null,
  appPath: null,
  version: null,
  verified: false,
  teamId: null,
  legacyManaged: false,
  assistantEnabled: false,
  assistantAvailable: false,
  running: false,
  bridge: null,
  workspaceDir: "/synthetic/appflowy/profile/home",
};
const fresh: AppFlowySourceStatus = {
  prepared: false,
  workspace: "/synthetic/appflowy/source/src",
  version: "0.15.3",
  commit: "8fcee27d9bd93aad4ee0191d5d8d915d6a9a4e93",
  changed: false,
  hasSaved: false,
  previewReady: false,
  canRollback: false,
  editableRoots: ["frontend/appflowy_flutter/lib/"],
  missingTools: ["flutter", "rust", "cargo-make", "duckscript", "cocoapods", "xcode"],
};
const ready: AppFlowySourceStatus = { ...fresh, prepared: true, missingTools: [] };

function serve(appflowy: AppFlowyStatus, sourceStatus: AppFlowySourceStatus) {
  source.mockReset();
  confirm.mockReset();
  const current = { appflowy, sourceStatus };
  source.mockImplementation(async ({ action, enabled }: { action: string; enabled?: boolean }) => {
    if (action === "appflowySetMentions") {
      current.appflowy = { ...current.appflowy, mentionsEnabled: enabled === true };
    }
    if (action === "appflowySetMarkdown") {
      current.appflowy = { ...current.appflowy, markdownEnabled: enabled === true };
    }
    if (action === "appflowySourceStatus") return { appflowySource: current.sourceStatus };
    if (action === "appflowySourcePrepare")
      return { appflowySource: { ...current.sourceStatus, prepared: true } };
    if (action === "appflowySourcePreview") {
      current.sourceStatus = { ...current.sourceStatus, previewReady: true };
      return { appflowySource: current.sourceStatus };
    }
    if (action === "appflowySourceSave") {
      current.appflowy = { ...current.appflowy, installed: true, source: "edition" };
      current.sourceStatus = {
        ...current.sourceStatus,
        previewReady: false,
        hasSaved: true,
        canRollback: true,
      };
      return { appflowySource: current.sourceStatus };
    }
    if (action === "appflowyRemoveLegacy") {
      current.appflowy = { ...current.appflowy, legacyManaged: false, installed: false };
      return { appflowy: current.appflowy };
    }
    return { appflowy: current.appflowy };
  });
  return current;
}

const actions = () => source.mock.calls.map(([call]) => call.action);

function surface() {
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppFlowySurface />
    </GTProvider>,
  );
}

it("keeps setup steps and the assistant toggle off the app surface", async () => {
  serve(none, fresh);
  await using screen = await surface();
  await expect
    .element(screen.getByRole("button", { name: "Get Ask an assistant about selected text" }))
    .toBeVisible();
  await expect.element(screen.getByText("Install the build tools")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Set up AppFlowy" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("switch", { name: /assistant/i })).not.toBeInTheDocument();
  expect(actions()).not.toContain("open");
});

it("asks for a review before building edited source", async () => {
  serve(none, { ...ready, changed: true });
  await using screen = await surface();
  await expect.element(screen.getByText(/Review your changes below before building/)).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Build AppFlowy" })).toBeDisabled();
});

it("tries the new build, keeps it, then launches only that edition", async () => {
  serve(none, { ...ready, previewReady: true });
  await using screen = await surface();
  await screen.getByRole("button", { name: "Try the new build" }).click();
  expect(actions()).toContain("appflowyLaunchPreview");
  await screen.getByRole("button", { name: "Keep" }).click();
  expect(actions()).toContain("appflowySourceSave");
  await expect.element(screen.getByText("Your edition")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Launch AppFlowy" }).click();
  expect(source).toHaveBeenLastCalledWith({ action: "appflowyLaunch", enabled: false });
});

it("keeps the resting screen to launch and the assistant mod", async () => {
  serve(
    { ...none, installed: true, source: "edition", assistantAvailable: true },
    { ...ready, hasSaved: true, canRollback: true },
  );
  await using screen = await surface();
  await expect.element(screen.getByRole("button", { name: "Launch AppFlowy" })).toBeVisible();
  await expect.element(screen.getByText(/Edit AppFlowy.s source/)).not.toBeInTheDocument();
  await expect.element(screen.getByText("Bring pages from Notion")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Roll back" })).not.toBeInTheDocument();
});

it("shows an official copy from an earlier version as removable, never launchable", async () => {
  const current = serve(
    { ...none, installed: true, source: "managed", verified: true, legacyManaged: true },
    ready,
  );
  confirm.mockResolvedValue(true);
  await using screen = await surface();
  await expect.element(screen.getByText("Official AppFlowy from an earlier version")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Launch AppFlowy/ }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Remove old copy" }).click();
  expect(confirm).toHaveBeenCalledOnce();
  expect(actions()).toContain("appflowyRemoveLegacy");
  expect(actions()).not.toContain("appflowyRemove");
  expect(current.appflowy.legacyManaged).toBe(false);
  await expect
    .element(screen.getByText("Official AppFlowy from an earlier version"))
    .not.toBeInTheDocument();
});

it("keeps the old copy when removal is declined", async () => {
  serve({ ...none, installed: true, source: "managed", legacyManaged: true }, ready);
  confirm.mockResolvedValue(false);
  await using screen = await surface();
  await screen.getByRole("button", { name: "Remove old copy" }).click();
  expect(actions()).not.toContain("appflowyRemoveLegacy");
});

it("leaves a copy in Applications alone and says to open it from there", async () => {
  serve({ ...none, installed: true, source: "system", verified: true }, ready);
  await using screen = await surface();
  await expect.element(screen.getByText("AppFlowy in Applications")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Remove old copy" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: /Launch AppFlowy/ }))
    .not.toBeInTheDocument();
});

it("says so on an Intel Mac and offers no build", async () => {
  serve({ ...none, supported: false }, fresh);
  await using screen = await surface();
  await expect.element(screen.getByText(/needs an Apple silicon Mac/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Set up AppFlowy" }))
    .not.toBeInTheDocument();
});

it("gets the local AppFlowy edition first and never builds user edits", async () => {
  const current = serve(none, fresh);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppFlowyDetailMods />
    </GTProvider>,
  );
  const get = screen.getByRole("button", { name: "Get Ask an assistant about selected text" });
  await expect.element(get).toBeVisible();
  expect(screen.container.textContent).not.toMatch(/Installs AppFlowy first/);
  source.mockResolvedValueOnce({ setupIssue: "cancelled" });
  await get.click();
  await expect.element(get).toBeEnabled();
  expect(actions()).not.toContain("appflowySetAssistant");
  expect(rememberNativeInstall).not.toHaveBeenCalled();
  current.appflowy = {
    ...none,
    source: "edition",
    installed: true,
    assistantAvailable: true,
    version: "0.15.3",
  };
  source.mockResolvedValueOnce({ version: "0.15.3" });
  await get.click();
  await vi.waitFor(() => expect(actions()).toContain("appflowySetAssistant"));
  expect(actions()).not.toContain("appflowyLaunch");
  expect(actions()).not.toContain("appflowySourcePreview");
  expect(rememberNativeInstall).toHaveBeenCalledWith("appflowy", "0.15.3");
});

it("gets and removes Agent mentions independently of the toolbar and exporter", async () => {
  serve(
    { ...none, installed: true, source: "edition", version: "0.15.3", assistantAvailable: true },
    ready,
  );
  await using screen = await surface();
  const get = screen.getByRole("button", { name: "Get Agent mentions" });
  await expect.element(get).toBeEnabled();
  source.mockResolvedValueOnce({ version: "0.15.3" });
  await get.click();
  await screen.getByRole("button", { name: "Manage Agent mentions" }).click();
  expect(source).toHaveBeenCalledWith(
    expect.objectContaining({ action: "open", appflowyAction: "agent-mentions" }),
  );
  await screen.getByRole("menuitem", { name: "Uninstall mod" }).click();
  await expect.element(get).toBeEnabled();
  expect(source).toHaveBeenCalledWith({ action: "appflowySetMentions", enabled: false });
  expect(actions()).not.toContain("appflowySetAssistant");
  expect(actions()).not.toContain("appflowySetMarkdown");
});

it("gets and uninstalls Export Markdown without connecting the assistant or launching AppFlowy", async () => {
  serve(
    { ...none, installed: true, source: "edition", version: "0.15.3", assistantAvailable: true },
    ready,
  );
  await using screen = await surface();
  const get = screen.getByRole("button", { name: "Get Export Markdown" });
  await expect.element(get).toBeEnabled();
  source.mockResolvedValueOnce({ setupIssue: "cancelled" });
  await get.click();
  await expect.element(get).toBeEnabled();
  expect(actions()).not.toContain("appflowySetMarkdown");
  source.mockResolvedValueOnce({ version: "0.15.3" });
  await get.click();
  await screen.getByRole("button", { name: "Manage Export Markdown" }).click();
  expect(source).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "open",
      id: "appflowy",
      background: true,
      appflowyAction: "export-markdown",
    }),
  );
  await screen.getByRole("menuitem", { name: "Uninstall mod" }).click();
  await expect.element(get).toBeEnabled();
  expect(source).toHaveBeenCalledWith({ action: "appflowySetMarkdown", enabled: false });
  expect(actions()).not.toContain("appflowySetAssistant");
  expect(actions()).not.toContain("appflowyLaunch");
});

it("turns the assistant on and off from a Store card once a built AppFlowy exists", async () => {
  serve({ ...none, installed: true, source: "edition", assistantAvailable: true }, ready);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppFlowyDetailMods />
    </GTProvider>,
  );
  const get = screen.getByRole("button", { name: "Get Ask an assistant about selected text" });
  await expect.element(get).toBeEnabled();
  await get.click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({ action: "appflowySetAssistant", enabled: true }),
  );
});
