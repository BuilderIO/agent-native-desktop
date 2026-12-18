import "~/index.css";
import { GTProvider, useGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { ToastProvider } from "../ui/toast";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { editors, isAppInstalled, rememberNativeInstall, removeEditor } from "./library";
import { uninstallApp } from "./uninstall";
import { removeNativeMod } from "./removalRecovery";
import type { runBackgroundAction } from "./backgroundAction";

const { source, remove, handoff, forget } = vi.hoisted(() => {
  const remove = vi.fn();
  vi.stubGlobal("launcherPackages", { remove });
  return { source: vi.fn(), remove, handoff: vi.fn<typeof runBackgroundAction>(), forget: vi.fn() };
});
vi.mock("./sourceClient", () => ({
  hasSource: true,
  hasT3: true,
  source,
  subscribeToT3Update: vi.fn(),
}));
const open = vi.hoisted(() => vi.fn());
vi.mock("./backgroundAction", () => ({ runBackgroundAction: handoff, openBackgroundAction: open }));
vi.mock("./reviewedGetQueue", () => ({
  hasPendingGets: () => false,
  forgetAppGets: forget,
}));
vi.unstubAllGlobals();

const app = editors.find((entry) => entry.id === "figcraft")!;

function Control({ done }: { done: () => void }) {
  const gt = useGT();
  return <button onClick={() => void uninstallApp(app, gt).finally(done)}>Remove FigCraft</button>;
}

it.each(["deny", "clean", "partial", "blocked", "changed", "cancelled", "dirty"] as const)(
  "honors the uninstall dialog and retains the right FigCraft receipt after %s",
  async (outcome) => {
    vi.clearAllMocks();
    rememberNativeInstall(app.id, "1");
    let installed = true;
    const sibling = { appId: "excalidraw", id: "other", installed: true, name: "Paste Table" };
    source.mockImplementation(async ({ action }) =>
      action === "reviewedList"
        ? {
            reviewedStatus: {
              items: [{ appId: app.id, id: "one", name: "Align layers", installed }, sibling],
              busy: false,
            },
          }
        : { dirty: outcome === "dirty" },
    );
    remove.mockImplementation(async (id) => {
      if (id !== app.id) throw new Error("Wrong app");
      if (outcome === "clean" || remove.mock.calls.length === 2) installed = false;
      else if (outcome !== "partial") throw new Error("Locked file /private/fixture");
    });
    handoff.mockImplementation(async ({ execute }) => {
      expect(isAppInstalled(app.id)).toBe(true);
      expect(forget).not.toHaveBeenCalled();
      if (outcome === "changed") rememberNativeInstall(app.id, "2");
      if (outcome === "blocked") return { status: "unavailable", message: "Offline" };
      const controller = new AbortController();
      if (outcome === "cancelled") controller.abort();
      return execute(controller.signal);
    });
    const finished = Promise.withResolvers<void>();
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <Control done={finished.resolve} />
      </GTProvider>,
    );
    try {
      await screen.getByRole("button", { name: "Remove FigCraft" }).click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByText("1 installed mod").click();
      await expect.element(dialog.getByText("Align layers")).toBeVisible();
      await expect.element(dialog.getByText("Paste Table")).not.toBeInTheDocument();
      await dialog
        .getByRole("button", { name: outcome === "deny" ? "Cancel" : "Uninstall" })
        .click();
      await finished.promise;
      const removed = outcome === "clean" || outcome === "partial";
      expect(remove).toHaveBeenCalledTimes(
        outcome === "deny" || outcome === "dirty" ? 0 : outcome === "partial" ? 2 : 1,
      );
      expect(handoff).toHaveBeenCalledTimes(
        outcome === "deny" || outcome === "dirty" || outcome === "clean" ? 0 : 1,
      );
      expect(isAppInstalled(app.id)).toBe(!removed);
      expect(
        !!JSON.parse(localStorage.getItem("agent-native:launcher-library:v1")!).installed[app.id],
      ).toBe(!removed);
      expect(forget).toHaveBeenCalledTimes(removed ? 1 : 0);
      expect(installed).toBe(!removed);
      expect(sibling.installed).toBe(true);
    } finally {
      remove.mockResolvedValue(undefined);
      await removeEditor(app);
    }
  },
);

it("retries only the failed native choice and never runs a dismissed cleanup", async () => {
  const write = vi
    .fn()
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValue(undefined);
  handoff.mockImplementation(({ execute }) => execute(new AbortController().signal));
  await removeNativeMod("memos", "format", write);
  expect(write).toHaveBeenCalledTimes(2);
  expect(handoff).toHaveBeenLastCalledWith(
    expect.objectContaining({
      appId: "memos",
      modId: "format",
      action: "uninstall",
    }),
  );
  write.mockRejectedValueOnce(new Error("unavailable"));
  handoff.mockImplementation(({ execute }) => execute(AbortSignal.abort()));
  await removeNativeMod("memos", "format", write);
  expect(write).toHaveBeenCalledTimes(3);
});

it.each(["Cancel", "Dismiss notification"])(
  "opens recovery chat only on request and stops before another write on %s",
  async (stop) => {
    open.mockClear();
    const write = vi.fn().mockRejectedValue(new Error("Locked file /private/fixture"));
    const result = Promise.withResolvers<void>();
    handoff.mockImplementation(async ({ onThread, signal, execute }) => {
      onThread?.({ environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("repair") });
      await result.promise;
      return execute(signal!);
    });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <ToastProvider>
          <button onClick={() => void removeNativeMod("memos", "format", write)}>
            Remove format
          </button>
        </ToastProvider>
      </GTProvider>,
    );
    try {
      await screen.getByRole("button", { name: "Remove format" }).click();
      const show = page.getByRole("button", { name: "Open in chat" });
      await expect.element(show).toBeVisible();
      expect(open).not.toHaveBeenCalled();
      expect(document.body.textContent).not.toContain("/private/");
      await show.click();
      await vi.waitFor(() =>
        expect(open).toHaveBeenCalledWith(
          { appId: "memos", modId: "format", action: "uninstall" },
          screen.router,
        ),
      );
      await page.getByRole("button", { name: stop, exact: true }).click();
      result.resolve();
      await expect.element(show).not.toBeInTheDocument();
      expect(write).toHaveBeenCalledOnce();
    } finally {
      result.resolve();
    }
  },
);
