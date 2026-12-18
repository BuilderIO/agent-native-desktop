import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  source: vi.fn(),
  runT3Update: vi.fn(),
  confirm: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
}));

vi.mock("./sourceClient", () => ({
  hasT3: true,
  hasT3Shortcut: true,
  source: (...args: unknown[]) => mocks.source(...args),
}));
vi.mock("./t3Update", () => ({
  runT3Update: (...args: unknown[]) => mocks.runT3Update(...args),
}));
vi.mock("~/state/entities", () => ({ readThreadShells: () => [{ id: "working" }] }));
vi.mock("../sidebar/SidebarUpdatePill", () => ({
  confirmInstallWhileWorking: (...args: unknown[]) => mocks.confirm(...args),
  downloadLocalUpdate: (...args: unknown[]) => mocks.download(...args),
  installLocalUpdate: (...args: unknown[]) => mocks.install(...args),
}));

import { manageApp } from "./manageApp";

const desktopState = (patch: Record<string, unknown> = {}) => ({
  enabled: true,
  status: "idle",
  currentVersion: "1.0.0",
  availableVersion: null,
  downloadedVersion: null,
  errorContext: null,
  message: null,
  ...patch,
});

function stubDesktop(states: ReadonlyArray<ReturnType<typeof desktopState>>) {
  const getUpdateState = vi.fn();
  for (const state of states) getUpdateState.mockResolvedValueOnce(state);
  const bridge = {
    getUpdateState,
    checkForUpdate: vi.fn(async () => ({ checked: true, state: desktopState() })),
  };
  vi.stubGlobal("window", { desktopBridge: bridge });
  return bridge;
}

describe("manageApp", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  describe("mac_app", () => {
    it("reports a missing Mac app without changing anything", async () => {
      mocks.source.mockResolvedValue({ enabled: false });
      const result = await manageApp({ target: "mac_app", action: "status" });
      expect(result).toMatchObject({ status: "ok", installed: false });
      expect(mocks.source).toHaveBeenCalledOnce();
      expect(mocks.source).toHaveBeenCalledWith({ action: "standaloneStatus" });
    });

    it("installs through the menu's standaloneInstall and skips an installed app", async () => {
      mocks.source
        .mockResolvedValueOnce({ enabled: false })
        .mockResolvedValueOnce({ enabled: true });
      expect(await manageApp({ target: "mac_app", action: "install" })).toMatchObject({
        status: "ok",
        installed: true,
      });
      expect(mocks.source).toHaveBeenLastCalledWith({ action: "standaloneInstall" });
      mocks.source.mockReset().mockResolvedValue({ enabled: true, updatePending: false });
      await manageApp({ target: "mac_app", action: "install" });
      expect(mocks.source).toHaveBeenCalledOnce();
    });

    it("updates through standaloneOpen and reports reopenBlocked while work is active", async () => {
      mocks.source
        .mockResolvedValueOnce({ enabled: true, updatePending: true })
        .mockResolvedValueOnce({ enabled: true, reopenBlocked: true });
      expect(await manageApp({ target: "mac_app", action: "update" })).toMatchObject({
        status: "busy",
        reopenBlocked: true,
      });
      expect(mocks.source).toHaveBeenLastCalledWith({ action: "standaloneOpen" });
    });

    it("never updates an app that is not installed", async () => {
      mocks.source.mockResolvedValue({ enabled: false });
      expect(await manageApp({ target: "mac_app", action: "update" })).toMatchObject({
        status: "ok",
        installed: false,
      });
      expect(mocks.source).toHaveBeenCalledOnce();
    });
  });

  describe("t3", () => {
    it("checks upstream only for check and reads the saved edition", async () => {
      mocks.source
        .mockResolvedValueOnce({ available: "9.9.9" })
        .mockResolvedValueOnce({ activeVersion: "1.2.3", updatePending: true });
      const result = await manageApp({ target: "t3", action: "check" });
      expect(mocks.source).toHaveBeenNthCalledWith(1, { action: "updates", frequency: "now" });
      expect(result).toMatchObject({ status: "ok", version: "1.2.3", updateAvailable: true });
      expect(result.message).toContain("9.9.9");
      expect(mocks.runT3Update).not.toHaveBeenCalled();
    });

    it("applies a pending edition update through the shared confirmation", async () => {
      mocks.source
        .mockResolvedValueOnce({ available: null })
        .mockResolvedValueOnce({ updatePending: true });
      mocks.runT3Update.mockResolvedValueOnce({ declined: true });
      expect(await manageApp({ target: "t3", action: "update" })).toMatchObject({
        status: "declined",
      });
      mocks.source
        .mockResolvedValueOnce({ available: null })
        .mockResolvedValueOnce({ updatePending: true });
      mocks.runT3Update.mockResolvedValueOnce({
        declined: false,
        failed: false,
        status: { updatePending: false },
      });
      expect(await manageApp({ target: "t3", action: "update" })).toMatchObject({
        status: "ok",
        updateAvailable: false,
      });
    });

    it("does not start an update while T3 is busy", async () => {
      mocks.source
        .mockResolvedValueOnce({ available: null })
        .mockResolvedValueOnce({ updatePending: true, previewing: true });
      expect(await manageApp({ target: "t3", action: "update" })).toMatchObject({ status: "busy" });
      expect(mocks.runT3Update).not.toHaveBeenCalled();
    });

    it("reopens a rebuilt edition when only a reopen is pending", async () => {
      mocks.source
        .mockResolvedValueOnce({ available: null })
        .mockResolvedValueOnce({ reopenRequired: true })
        .mockResolvedValueOnce({ reopened: true });
      expect(await manageApp({ target: "t3", action: "update" })).toMatchObject({
        status: "ok",
        updateReady: false,
      });
      expect(mocks.source).toHaveBeenLastCalledWith({ action: "reopenT3" });
    });
  });

  describe("desktop", () => {
    it("is unavailable outside the desktop app", async () => {
      vi.stubGlobal("window", {});
      expect(await manageApp({ target: "desktop", action: "status" })).toMatchObject({
        status: "unavailable",
      });
    });

    it("downloads, then installs only after the person approves running turns stopping", async () => {
      const ready = desktopState({ status: "downloaded", downloadedVersion: "2.0.0" });
      const bridge = stubDesktop([
        desktopState({ status: "available", availableVersion: "2.0.0" }),
        ready,
        ready,
      ]);
      mocks.download.mockResolvedValue(true);
      mocks.confirm.mockResolvedValue(false);
      const declined = await manageApp({ target: "desktop", action: "update" });
      expect(declined).toMatchObject({ status: "declined", updateReady: true });
      expect(mocks.download).toHaveBeenCalledOnce();
      expect(mocks.install).not.toHaveBeenCalled();
      expect(bridge.getUpdateState).toHaveBeenCalledTimes(2);
    });

    it("installs the downloaded version once approved", async () => {
      const ready = desktopState({ status: "downloaded", downloadedVersion: "2.0.0" });
      stubDesktop([ready]);
      mocks.confirm.mockResolvedValue(true);
      mocks.install.mockResolvedValue(true);
      expect(await manageApp({ target: "desktop", action: "update" })).toMatchObject({
        status: "ok",
      });
      expect(mocks.install).toHaveBeenCalledWith(expect.anything(), expect.anything(), "2.0.0");
      expect(mocks.download).not.toHaveBeenCalled();
    });

    it("status and check never download or install", async () => {
      const bridge = stubDesktop([
        desktopState({ status: "available", availableVersion: "2.0.0" }),
        desktopState({ status: "available", availableVersion: "2.0.0" }),
      ]);
      expect(await manageApp({ target: "desktop", action: "status" })).toMatchObject({
        status: "ok",
        updateAvailable: true,
        updateReady: false,
      });
      await manageApp({ target: "desktop", action: "check" });
      expect(bridge.checkForUpdate).toHaveBeenCalledOnce();
      expect(mocks.download).not.toHaveBeenCalled();
      expect(mocks.install).not.toHaveBeenCalled();
    });

    it("turns an unexpected rejection into a failed result", async () => {
      mocks.source.mockRejectedValue(new Error("Install Agent Native in Applications first."));
      expect(await manageApp({ target: "mac_app", action: "status" })).toMatchObject({
        status: "failed",
        message: "Install Agent Native in Applications first.",
      });
    });
  });
});
