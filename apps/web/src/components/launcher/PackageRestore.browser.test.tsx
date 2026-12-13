import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { TooltipProvider } from "../ui/tooltip";
import { SidebarProvider } from "../ui/sidebar";
import { LauncherNavigation } from "./LauncherNavigation";
import { LauncherHome } from "./LauncherHome";
import { acquire, closeEditor, editors, preferences, removeEditor } from "./library";

const runtime = vi.hoisted(() => {
  const api = { ensure: vi.fn(), status: vi.fn(), rollback: vi.fn(), remove: vi.fn() };
  vi.stubGlobal("launcherPackages", api);
  return api;
});
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./sourceClient", () => ({ hasT3: false, hasSource: false, source: vi.fn() }));
vi.unstubAllGlobals();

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
    await screen.getByRole("button", { name: "Updates", exact: true }).click();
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
    ).toMatchObject({ version: previous.version, mods: ["alignment-grid"], schedule: "manual" });
  } finally {
    closeEditor(app.id);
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
    await screen.getByRole("button", { name: "Updates", exact: true }).click();
    await expect.element(screen.getByText("0.19.0", { exact: true })).toBeVisible();
    await act(async () => pending.resolve(history));
    const restore = screen.getByRole("button", { name: "Restore 0.19.0" });
    expect(restore.query()).toBeNull();
    await screen.getByRole("button", { name: "Check now" }).click();
    await expect.element(screen.getByText("0.20.0", { exact: true })).toBeVisible();
    await expect.element(restore).toBeVisible();
  } finally {
    await removeEditor(app);
  }
});
