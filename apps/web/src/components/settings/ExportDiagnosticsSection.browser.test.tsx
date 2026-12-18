import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { ExportDiagnosticsSection } from "./ExportDiagnosticsSection";

it("exports through the desktop bridge and keeps the button off while it runs", async () => {
  let finish: (saved: boolean) => void = () => {};
  const exportDiagnostics = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
  using _bridge = stubGlobal("desktopBridge", { exportDiagnostics });
  await using screen = await render(<ExportDiagnosticsSection />, { router: false });

  await userEvent.click(screen.getByRole("button", { name: "Export…" }));
  expect(exportDiagnostics).toHaveBeenCalledTimes(1);
  await expect.element(screen.getByRole("button", { name: "Export…" })).toBeDisabled();
  finish(false);
  await expect.element(screen.getByRole("button", { name: "Export…" })).toBeEnabled();
});

it("is hidden outside the desktop app", async () => {
  await using screen = await render(<ExportDiagnosticsSection />, { router: false });
  expect(screen.container.textContent).toBe("");
});
