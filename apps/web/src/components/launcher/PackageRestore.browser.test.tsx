import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { TooltipProvider } from "../ui/tooltip";
import { SidebarProvider } from "../ui/sidebar";
import { LauncherNavigation } from "./LauncherNavigation";
import { LauncherHome } from "./LauncherHome";
import { acquire, closeEditor, editors, preferences, removeEditor, toggleMod } from "./library";

const runtime = vi.hoisted(() => {
  const api = { ensure: vi.fn(), status: vi.fn(), rollback: vi.fn(), remove: vi.fn() };
  vi.stubGlobal("launcherPackages", api);
  return api;
});
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./sourceClient", () => ({
  subscribeToT3Update: vi.fn(),
  hasT3: false,
  hasSource: false,
  source: vi.fn(),
}));
vi.unstubAllGlobals();

async function checkNow(screen: Awaited<ReturnType<typeof renderLauncher>>) {
  await screen.getByRole("button", { name: "Manage FigCraft" }).click();
  await page.getByRole("menuitem", { name: "Check now" }).click();
}

function renderLauncher() {
  return render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <SidebarProvider>
          <LauncherNavigation onNew={vi.fn()} />
          <LauncherHome entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </SidebarProvider>
        <ConfirmDialogHost />
      </TooltipProvider>
    </GTProvider>,
  );
}

it("restores a closed editor only after confirmation and keeps its mods and update cadence", async () => {
  const app = editors.find((a) => a.id === "figcraft")!;
  const url = "t3code://figcraft.artcraft.invalid/";
  const current = { url, version: "0.20.0", checkedAt: 123 };
  const previous = { ...current, version: "0.19.0" };
  runtime.ensure.mockResolvedValue(current);
  runtime.status.mockRejectedValueOnce(new Error("Offline")).mockResolvedValue({
    version: current.version,
    canRollback: true,
    previousVersion: previous.version,
  });
  runtime.rollback.mockImplementationOnce(async () => {
    runtime.status.mockResolvedValue({ version: previous.version, canRollback: false });
    return previous;
  });
  await acquire(app, "get", "alignment-grid");
  preferences(app.id, { schedule: "manual" });
  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Store", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();
    await screen.getByRole("button", { name: "Retry version history" }).click();
    await expect.element(screen.getByText("Close FigCraft to restore 0.19.0.")).toBeVisible();
    const restore = screen.getByRole("button", { name: "Restore 0.19.0" });
    await expect.element(restore).not.toBeInTheDocument();
    await act(() => closeEditor(app.id));
    await restore.click();
    await screen.getByRole("button", { name: "Cancel" }).click();
    expect(runtime.rollback).not.toHaveBeenCalled();
    await restore.click();
    await screen.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect.element(screen.getByText(previous.version, { exact: true })).toBeVisible();
    await expect.element(restore).not.toBeInTheDocument();
    expect(runtime.rollback).toHaveBeenCalledExactlyOnceWith(app.id);
    expect(
      JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed.figcraft,
    ).toMatchObject({
      version: previous.version,
      mods: ["original-tabs", "agent-mentions", "alignment-grid"],
      schedule: "manual",
    });
  } finally {
    closeEditor(app.id);
    await removeEditor(app);
  }
});

it("explains a mismatched saved build even without a previous ZIP and clears the warning after repair", async () => {
  const app = editors.find((a) => a.id === "figcraft")!;
  const current = {
    url: "t3code://figcraft.artcraft.invalid/",
    version: app.web!.version,
    checkedAt: 300,
  };
  const sourceVersion = current.version;
  runtime.ensure
    .mockResolvedValueOnce({ ...current, version: "0.19.0", checkedAt: 200 })
    .mockResolvedValue(current);
  runtime.status.mockResolvedValue({ version: "0.19.0", sourceVersion, canRollback: false });
  await acquire(app, "check", "alignment-grid");
  // Opt into launcher tabs before repair. Check now must preserve that choice.
  toggleMod(app.id, "original-tabs", false);
  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Store", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();
    const mismatch = screen.getByText(
      `Package 0.19.0 and custom build ${sourceVersion} differ. Use Check now to reactivate your custom build or review your edits in Mods.`,
    );
    await expect.element(mismatch).toBeVisible();
    expect(screen.getByRole("button", { name: /^Restore / }).query()).toBeNull();
    runtime.status.mockResolvedValue({
      version: sourceVersion,
      sourceVersion,
      previousVersion: "0.19.0",
      canRollback: true,
    });
    await checkNow(screen);
    await expect.element(mismatch).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Restore 0.19.0" }).click();
    await expect
      .element(screen.getByText(/Restore FigCraft and your saved source build to 0\.19\.0/))
      .toBeVisible();
    const reason = "Keep or discard your source preview in Mods before restoring.";
    runtime.status.mockResolvedValue({
      version: sourceVersion,
      sourceVersion,
      previousVersion: "0.19.0",
      canRollback: false,
      rollbackBlockedReason: reason,
    });
    const rollbacks = runtime.rollback.mock.calls.length;
    await screen.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect.element(screen.getByText(reason)).toBeVisible();
    expect(screen.getByRole("button", { name: "Restore 0.19.0" }).query()).toBeNull();
    expect(runtime.rollback).toHaveBeenCalledTimes(rollbacks);
    expect(
      JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed.figcraft,
    ).toMatchObject({ version: sourceVersion, mods: ["agent-mentions", "alignment-grid"] });
  } finally {
    await removeEditor(app);
  }
});

it("hides the recovered version until Check now installs a different release", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  const url = "t3code://figcraft.artcraft.invalid/";
  const history = { version: "0.20.0", previousVersion: "0.19.0", canRollback: true };
  const pending = Promise.withResolvers<typeof history>();
  runtime.status.mockReturnValueOnce(pending.promise).mockResolvedValue(history);
  runtime.ensure
    .mockResolvedValueOnce({ url, version: "0.19.0", checkedAt: 1000 })
    .mockResolvedValueOnce({ url, version: "0.20.0", checkedAt: 2000 });
  await acquire(app, "open");
  closeEditor(app.id);
  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Store", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();
    await expect.element(screen.getByText("0.19.0", { exact: true })).toBeVisible();
    await act(async () => pending.resolve(history));
    const restore = screen.getByRole("button", { name: "Restore 0.19.0" });
    expect(restore.query()).toBeNull();
    await checkNow(screen);
    await expect.element(screen.getByText("0.20.0", { exact: true })).toBeVisible();
    await expect.element(restore).toBeVisible();
  } finally {
    await removeEditor(app);
  }
});

it("shows both recovered versions in Updates before either editor opens", async () => {
  const apps = editors.filter(({ id }) => id === "figcraft" || id === "photocraft");
  const releases = { figcraft: ["0.20.0", "0.19.0"], photocraft: ["0.24.6", "0.24.5"] } as const;
  runtime.ensure.mockImplementation(async (id: keyof typeof releases) => ({
    url: `t3code://${id}.artcraft.invalid/`,
    version: releases[id][0],
    checkedAt: 123,
  }));
  runtime.status.mockImplementation(async (id: keyof typeof releases) => ({
    version: releases[id][1],
    skippedSha256: "a".repeat(64),
    canRollback: false,
  }));
  for (const app of apps) {
    await acquire(app, "check");
    preferences(app.id, { schedule: "manual", mods: ["alignment-grid"] });
  }
  const calls = runtime.ensure.mock.calls.length;
  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Store", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();
    for (const [id, [, version]] of Object.entries(releases)) {
      await expect.element(screen.getByText(version, { exact: true })).toBeVisible();
      expect(
        JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed[id],
      ).toEqual({
        version,
        checkedAt: 123,
        schedule: "manual",
        mods: ["alignment-grid"],
      });
    }
    expect(screen.getByRole("button", { name: /^Restore / }).query()).toBeNull();
    expect(runtime.ensure).toHaveBeenCalledTimes(calls);
  } finally {
    for (const app of apps) await removeEditor(app);
  }
});

it("strips launcher IPC wrappers on Updates Check now errors and keeps Retry working", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  const url = "t3code://figcraft.artcraft.invalid/";
  runtime.ensure.mockResolvedValueOnce({ url, version: "0.19.0", checkedAt: 1000 });
  runtime.status.mockResolvedValue({ version: "0.19.0", canRollback: false });
  await acquire(app, "open");
  closeEditor(app.id);

  runtime.ensure
    .mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'desktop:launcher-ensure': LauncherPackageError: Could not merge saved FigCraft changes with the update. Check for conflicts. Your current edition is still active; update or roll back your edits in Mods, then try again.",
      ),
    )
    .mockResolvedValueOnce({ url, version: "0.20.0", checkedAt: 2000 });

  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Store", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();
    await checkNow(screen);
    const conflictText =
      "Could not merge saved FigCraft changes with the update. Check for conflicts. Your current edition is still active; update or roll back your edits in Mods, then try again.";
    await expect.element(screen.getByText(conflictText)).toBeVisible();
    expect(
      screen.getByText(/Error invoking remote method|LauncherPackageError/).query(),
    ).toBeNull();
    await screen.getByRole("button", { name: "Retry", exact: true }).click();
    await expect.element(screen.getByText("0.20.0", { exact: true })).toBeVisible();
  } finally {
    await removeEditor(app);
  }
});

it("strips launcher IPC wrappers when Restore fails so blocked rollback advice is readable", async () => {
  const app = editors.find((editor) => editor.id === "figcraft")!;
  const url = "t3code://figcraft.artcraft.invalid/";
  runtime.ensure.mockResolvedValueOnce({ url, version: "0.20.0", checkedAt: 1000 });
  runtime.status.mockResolvedValue({
    version: "0.20.0",
    previousVersion: "0.19.0",
    canRollback: true,
  });
  runtime.rollback.mockRejectedValueOnce(
    new Error(
      "Error invoking remote method 'desktop:launcher-rollback': LauncherPackageError: Keep or discard your active source preview before restoring an earlier version.",
    ),
  );
  await acquire(app, "open");
  closeEditor(app.id);

  try {
    await using screen = await renderLauncher();
    await screen.getByRole("button", { name: "Store", exact: true }).click();
    await screen.getByRole("tab", { name: "Installed", exact: true }).click();
    await screen.getByRole("button", { name: "Restore 0.19.0" }).click();
    await screen.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect
      .element(
        screen.getByText(
          "Keep or discard your active source preview before restoring an earlier version.",
        ),
      )
      .toBeVisible();
    expect(
      screen.getByText(/Error invoking remote method|LauncherPackageError/).query(),
    ).toBeNull();
  } finally {
    await removeEditor(app);
  }
});
