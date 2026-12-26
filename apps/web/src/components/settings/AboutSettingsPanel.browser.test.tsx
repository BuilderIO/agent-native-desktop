import { RegistryContext } from "@effect/atom-react";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { AboutSettingsPanel } from "./SettingsPanels";

vi.mock(import("../../lib/telemetryFleet"), async (original) => ({
  ...(await original()),
  desktopTelemetryAllowedAtom: (await import("effect/reactivity/Atom")).make(true),
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  isElectron: true,
}));

it("leaves the update failure selectable in Settings and keeps the retry button enabled", async () => {
  const message = "Download failed with HTTP 404";
  const state: DesktopUpdateState = {
    enabled: true,
    status: "available",
    channel: "latest",
    currentVersion: "1.0.0",
    availableVersion: "1.0.1",
    downloadedVersion: null,
    releaseNotes: [],
    omittedReleaseCount: 0,
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    downloadPercent: null,
    checkedAt: null,
    message,
    errorContext: "download",
    canRetry: true,
  };
  using _bridge = stubGlobal("desktopBridge", {
    getUpdateState: async () => state,
    onUpdateState: () => () => {},
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [],
  });
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <AboutSettingsPanel />
    </RegistryContext.Provider>,
  );

  const diagnostic = screen.getByText(message, { exact: true });
  await expect.element(diagnostic).toBeVisible();
  await userEvent.dblClick(diagnostic, { position: { x: 12, y: 6 } });
  expect(window.getSelection()?.toString()).toBe("Download");
  await expect.element(screen.getByRole("button", { name: "Download" })).toBeEnabled();
});

it("shows session replay off by default with a disclosure of what it would record", async () => {
  using _bridge = stubGlobal("desktopBridge", {
    getUpdateState: async () => null,
    onUpdateState: () => () => {},
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [],
  });
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <AboutSettingsPanel />
    </RegistryContext.Provider>,
  );

  const toggle = screen.getByRole("switch", { name: "Share masked session replays" });
  await expect.element(toggle).not.toBeChecked();
  await expect.element(toggle).toBeEnabled();
  await expect
    .element(screen.getByText(/Off by default\. .*PostHog \(US\).* are masked/))
    .toBeVisible();
});
