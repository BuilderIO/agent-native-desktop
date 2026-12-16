import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { AppFlowyDetailMods, AppFlowySurface } from "./AppFlowySurface";
import type { AppFlowySourceStatus, AppFlowyStatus } from "./appflowyClient";

const { source, confirm } = vi.hoisted(() => ({ source: vi.fn(), confirm: vi.fn() }));

const rememberNativeInstall = vi.hoisted(() => vi.fn());
vi.mock("./library", () => ({ rememberNativeInstall, pendingAppSetup: () => undefined }));
vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: confirm }));
vi.mock("@agent-native/shell", () => ({ registerAppCaptureTarget: () => () => {} }));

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
  source.mockImplementation(async ({ action }: { action: string }) => {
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
    if (action === "appflowyRemove") {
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

it("walks a Mac with no tools through the prerequisites and never offers an official install or launch", async () => {
  serve(none, fresh);
  await using screen = await surface();
  await expect.element(screen.getByText("Install the build tools")).toBeVisible();
  for (const name of ["Xcode", "Flutter 3.27.4", "Rust", "cargo-make", "duckscript", "CocoaPods"])
    await expect.element(screen.getByText(name, { exact: true })).toBeVisible();
  await expect.element(screen.getByText(/cargo install --locked cargo-make/)).toBeVisible();
  await expect.element(screen.getByText(/Install exactly this version/)).toBeVisible();

  await expect
    .element(screen.getByRole("button", { name: /Install AppFlowy/ }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: /Launch AppFlowy/ }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText(/Verified/)).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Build AppFlowy" })).toBeDisabled();

  await screen.getByRole("button", { name: "Set up AppFlowy" }).click();
  expect(actions()).toContain("appflowySourcePrepare");
  expect(actions()).not.toContain("appflowyInstall");
});

it("builds the pinned edition with no edits by sending an empty reviewed patch", async () => {
  serve(none, ready);
  await using screen = await surface();
  await expect.element(screen.getByText("Build tools are ready")).toBeVisible();
  await expect.element(screen.getByText("Review changes")).toBeVisible();
  await screen.getByRole("button", { name: "Build AppFlowy" }).click();
  expect(source).toHaveBeenCalledWith({ action: "appflowySourcePreview", reviewedPatch: "" });
  await expect.element(screen.getByRole("button", { name: "Keep" })).toBeEnabled();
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
  await expect.element(screen.getByText("Kept as your AppFlowy")).toBeVisible();
  await screen.getByRole("button", { name: "Launch AppFlowy" }).click();
  expect(source).toHaveBeenLastCalledWith({ action: "appflowyLaunch", enabled: false });
});

it("explains rollback without claiming the official app comes back", async () => {
  serve(
    { ...none, installed: true, source: "edition", assistantAvailable: true },
    { ...ready, hasSaved: true, canRollback: true },
  );
  await using screen = await surface();
  await expect.element(screen.getByText(/nothing to launch until you build again/)).toBeVisible();
  await expect.element(screen.getByText(/does not bring back the official app/)).toBeVisible();
  await expect.element(screen.getByText(/stays installed/)).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Roll back" }).click();
  expect(actions()).toContain("appflowySourceRollback");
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
  expect(actions()).toContain("appflowyRemove");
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
  expect(actions()).not.toContain("appflowyRemove");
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
  await expect.element(screen.getByText("Installs AppFlowy first")).toBeVisible();
  const get = screen.getByRole("button", { name: "Get Ask an assistant about selected text" });
  await get.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Install the build tools");
  current.sourceStatus = { ...ready, changed: true };
  await get.click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Open AppFlowy to finish setup.");
  expect(actions()).not.toContain("appflowySourcePreview");
  current.sourceStatus = { ...fresh, missingTools: [] };
  await get.click();
  await expect.element(get).toBeEnabled();
  expect(actions().slice(-5)).toEqual([
    "appflowySourceStatus",
    "appflowySourcePrepare",
    "appflowySourcePreview",
    "appflowySourceSave",
    "appflowySetAssistant",
  ]);
  expect(source).toHaveBeenCalledWith({ action: "appflowySourcePreview", reviewedPatch: "" });
  expect(rememberNativeInstall).toHaveBeenCalledWith("appflowy", "0.15.3");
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
  expect(source).toHaveBeenCalledWith({ action: "appflowySetAssistant", enabled: true });
});
