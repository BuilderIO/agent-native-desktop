import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  productionBuild: vi.fn(),
  personal: vi.fn(),
  source: vi.fn(),
  runT3Update: vi.fn(),
  confirm: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
}));

vi.mock("./personalLibrary", () => ({ managePersonalApp: mocks.personal }));
vi.mock("./sourceClient", () => ({
  productionBuild: mocks.productionBuild,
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

  it("only requests a private copy change from the visible chat and respects a decline", async () => {
    const request = { target: "personal", app: "t3", action: "uninstall" } as const;
    const declined = { status: "declined", message: "Declined" };
    mocks.personal.mockResolvedValue(declined);
    expect(await manageApp({ ...request, onScreen: () => false })).toMatchObject({
      status: "unavailable",
    });
    expect(mocks.personal).not.toHaveBeenCalled();
    expect(await manageApp({ ...request, onScreen: () => true })).toEqual(declined);
    expect(mocks.personal).toHaveBeenCalledWith("t3", "uninstall");
    expect(mocks.source).not.toHaveBeenCalled();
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
        .mockResolvedValueOnce({ enabled: true })
        .mockResolvedValueOnce({ enabled: true });
      expect(await manageApp({ target: "mac_app", action: "install" })).toMatchObject({
        status: "ok",
        installed: true,
        updateAvailable: false,
      });
      expect(mocks.source).toHaveBeenNthCalledWith(2, { action: "standaloneInstall" });
      mocks.source.mockReset().mockResolvedValue({ enabled: true, updatePending: false });
      await manageApp({ target: "mac_app", action: "install" });
      expect(mocks.source).toHaveBeenCalledOnce();
    });

    it("does not call a stale install the latest one", async () => {
      mocks.source.mockResolvedValue({ enabled: true, updatePending: true });
      const result = await manageApp({ target: "mac_app", action: "install" });
      expect(result).toMatchObject({ status: "ok", installed: true, updateAvailable: true });
      expect(result.message).toContain("Use action update");
      expect(result.message).not.toContain("latest");
      expect(mocks.source).toHaveBeenCalledOnce();
    });

    it("reports the refreshed status after an update, not the pre-update one", async () => {
      mocks.source
        .mockResolvedValueOnce({ enabled: true, updatePending: true })
        .mockResolvedValueOnce({ enabled: true })
        .mockResolvedValueOnce({ enabled: true, updatePending: false });
      expect(await manageApp({ target: "mac_app", action: "update" })).toMatchObject({
        status: "ok",
        updateAvailable: false,
        message: "Verified the installed Mac app.",
      });
      mocks.source
        .mockReset()
        .mockResolvedValueOnce({ enabled: true, updatePending: true })
        .mockResolvedValueOnce({ enabled: true })
        .mockResolvedValueOnce({ enabled: true, updatePending: true });
      const stale = await manageApp({ target: "mac_app", action: "update" });
      expect(stale).toMatchObject({ status: "failed", updateAvailable: true });
      expect(stale.message).toContain("still older");
    });

    it("opens only the installed custom bundle and never starts a Desktop update", async () => {
      mocks.source.mockReset().mockResolvedValue({ enabled: true, updatePending: false });
      expect(await manageApp({ target: "desktop", action: "open" })).toMatchObject({
        status: "unavailable",
      });
      expect(await manageApp({ target: "mac_app", action: "open" })).toMatchObject({
        status: "ok",
        installed: true,
      });
      expect(mocks.source).toHaveBeenNthCalledWith(2, { action: "standaloneOpen" });
    });

    it("updates through standaloneOpen and reports reopenBlocked while work is active", async () => {
      mocks.source
        .mockResolvedValueOnce({ enabled: true, updatePending: true })
        .mockResolvedValueOnce({ enabled: true, reopenBlocked: true });
      expect(await manageApp({ target: "mac_app", action: "update" })).toMatchObject({
        status: "busy",
        reopenBlocked: true,
      });
      expect(mocks.source).toHaveBeenLastCalledWith({ action: "standaloneOpen", background: true });
      mocks.source
        .mockResolvedValueOnce({ enabled: true, updatePending: true })
        .mockResolvedValueOnce({ enabled: true })
        .mockResolvedValueOnce({ enabled: true, updatePending: true, reopenBlocked: true });
      expect(await manageApp({ target: "mac_app", action: "update" })).toMatchObject({
        status: "busy",
        reopenBlocked: true,
      });
    });

    it("preserves a Mac sync refusal without the Electron wrapper", async () => {
      const message = "Quit T3 (Custom) before updating its Mac app.";
      mocks.source
        .mockResolvedValueOnce({ enabled: true, updatePending: true })
        .mockRejectedValueOnce(
          new Error(`Error invoking remote method 'desktop:launcher-source': Error: ${message}`),
        );
      expect(await manageApp({ target: "mac_app", action: "update" })).toMatchObject({
        status: "failed",
        message,
      });
    });

    it("never updates an app that is not installed", async () => {
      mocks.source.mockResolvedValue({ enabled: false });
      expect(await manageApp({ target: "mac_app", action: "update" })).toMatchObject({
        status: "unavailable",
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

    it("reports the upgraded version and a current edition after a completed update", async () => {
      mocks.source
        .mockResolvedValueOnce({ available: null })
        .mockResolvedValueOnce({ activeVersion: "1.0.0", updatePending: true });
      mocks.runT3Update.mockResolvedValueOnce({
        declined: false,
        failed: false,
        status: { activeVersion: "1.1.0", updatePending: false },
      });
      const result = await manageApp({ target: "t3", action: "update" });
      expect(result).toMatchObject({
        status: "ok",
        version: "1.1.0",
        updateAvailable: false,
        updateReady: false,
        message: "T3 is updated with your mods.",
      });
    });

    it("says a deferred reopen is still needed after the update", async () => {
      mocks.source
        .mockResolvedValueOnce({ available: null })
        .mockResolvedValueOnce({ activeVersion: "1.0.0", updatePending: true });
      mocks.runT3Update.mockResolvedValueOnce({
        declined: false,
        failed: false,
        status: { activeVersion: "1.1.0", updatePending: false, reopenRequired: true },
      });
      const result = await manageApp({ target: "t3", action: "update" });
      expect(result).toMatchObject({ status: "ok", version: "1.1.0", updateReady: true });
      expect(result.message).toContain("reopen");
      expect(result.message).not.toBe("T3 is updated with your mods.");
    });

    it("keeps a stale edition stale when the update is declined or fails", async () => {
      const stale = { activeVersion: "1.0.0", updatePending: true };
      mocks.source
        .mockResolvedValueOnce({ available: null })
        .mockResolvedValueOnce(stale)
        .mockResolvedValueOnce({ available: null })
        .mockResolvedValueOnce(stale);
      mocks.runT3Update.mockResolvedValueOnce({ declined: true });
      expect(await manageApp({ target: "t3", action: "update" })).toMatchObject({
        status: "declined",
        version: "1.0.0",
        updateAvailable: true,
      });
      mocks.runT3Update.mockResolvedValueOnce({
        declined: false,
        failed: false,
        status: { activeVersion: "1.0.0", updatePending: true, updateError: "Build failed." },
      });
      expect(await manageApp({ target: "t3", action: "update" })).toMatchObject({
        status: "failed",
        version: "1.0.0",
        updateAvailable: true,
        message: "Build failed.",
      });
    });

    it("reports a current edition without updating", async () => {
      mocks.source
        .mockResolvedValueOnce({ available: null })
        .mockResolvedValueOnce({ activeVersion: "1.0.0" });
      expect(await manageApp({ target: "t3", action: "status" })).toMatchObject({
        status: "ok",
        version: "1.0.0",
        updateAvailable: false,
        updateReady: false,
      });
      expect(mocks.runT3Update).not.toHaveBeenCalled();
    });

    it("does not start an update while T3 is busy", async () => {
      mocks.source
        .mockResolvedValueOnce({ available: null })
        .mockResolvedValueOnce({ updatePending: true, previewing: true });
      expect(await manageApp({ target: "t3", action: "update" })).toMatchObject({ status: "busy" });
      expect(mocks.runT3Update).not.toHaveBeenCalled();
    });

    it("does not report a failed reopen as a completed update", async () => {
      mocks.source
        .mockResolvedValueOnce({ available: null })
        .mockResolvedValueOnce({ reopenRequired: true })
        .mockResolvedValueOnce({ reopened: false });
      expect(await manageApp({ target: "t3", action: "update" })).toMatchObject({
        status: "failed",
        updateReady: true,
      });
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

  it("updates only installed T3 revisions and requires a committed replacement", async () => {
    const row = { appId: "t3", id: "old", name: "Sidebar", installed: true, updateAvailable: true };
    const list = {
      reviewedStatus: {
        items: [
          row,
          { ...row, id: "other", appId: "figcraft" },
          { ...row, id: "new", installed: false },
        ],
      },
    };
    mocks.source.mockReset().mockResolvedValueOnce({ saved: true }).mockResolvedValueOnce(list);
    expect(await manageApp({ target: "t3_mods", action: "check" })).toMatchObject({
      status: "ok",
      updateAvailable: true,
    });
    expect(mocks.source).toHaveBeenCalledTimes(2);
    mocks.source
      .mockResolvedValueOnce({ saved: true })
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce({
        reviewedStatus: {
          items: [
            {
              ...row,
              attempt: { requestedId: "old", operation: "update", phase: "failed" },
              failure: { kind: "conflict" },
            },
          ],
        },
      });
    expect(await manageApp({ target: "t3_mods", action: "update" })).toMatchObject({
      status: "failed",
      message: expect.stringMatching(/conflict/),
    });
    mocks.source
      .mockResolvedValueOnce({ saved: true })
      .mockResolvedValueOnce(list)
      .mockResolvedValueOnce({
        reviewedStatus: {
          items: [
            {
              ...row,
              id: "new",
              updateAvailable: false,
              attempt: { requestedId: "old", operation: "update", phase: "committed" },
            },
          ],
        },
      });
    expect(await manageApp({ target: "t3_mods", action: "update" })).toMatchObject({
      status: "ok",
      message: expect.stringContaining("Sidebar"),
    });
    expect(mocks.source).toHaveBeenLastCalledWith({
      action: "reviewedUpdate",
      ids: ["old"],
      waitForCommit: true,
    });
  });

  it("only reports an upstream replay after a saved publication and checks for deferred Mac work", async () => {
    for (const applied of [false, true]) {
      mocks.source
        .mockReset()
        .mockResolvedValueOnce({ version: "0.1.16" })
        .mockResolvedValueOnce({ saved: true, updatePending: true })
        .mockResolvedValueOnce({ enabled: true, reopenBlocked: true });
      mocks.runT3Update.mockResolvedValueOnce({
        declined: false,
        failed: false,
        status: { saved: true, applied },
      });
      const result = await manageApp({ target: "t3_upstream", action: "update" });
      expect(result.status).toBe(applied ? "busy" : "failed");
      expect(mocks.source).toHaveBeenCalledTimes(applied ? 3 : 2);
      expect(mocks.productionBuild).not.toHaveBeenCalled();
    }
  });

  it("never treats upstream discovery or a stale Mac bundle as a successful rebuild", async () => {
    mocks.source.mockReset().mockRejectedValueOnce(new Error("Unverified release"));
    expect(await manageApp({ target: "t3_upstream", action: "update" })).toMatchObject({
      status: "failed",
    });
    expect(mocks.productionBuild).not.toHaveBeenCalled();
    mocks.productionBuild.mockResolvedValue({ rebuildable: true, building: false });
    mocks.source
      .mockResolvedValueOnce({ version: "0.1.16" })
      .mockResolvedValueOnce({ saved: true, prepared: true })
      .mockResolvedValueOnce({ enabled: true, updatePending: true });
    expect(await manageApp({ target: "t3_upstream", action: "update" })).toMatchObject({
      status: "failed",
      updateAvailable: true,
    });
    expect(mocks.productionBuild).toHaveBeenCalledWith("t3", "rebuild");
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
      expect(mocks.install).toHaveBeenCalledWith(expect.anything(), "2.0.0", expect.anything());
      expect(mocks.download).not.toHaveBeenCalled();
    });

    it("reports a failed desktop check even when the updater accepted it", async () => {
      const failure = desktopState({ status: "error", errorContext: "check", message: "Offline" });
      const bridge = stubDesktop([failure]);
      bridge.checkForUpdate.mockResolvedValue({ checked: true, state: failure });
      for (const action of ["check", "status"] as const) {
        expect(await manageApp({ target: "desktop", action })).toMatchObject({
          status: "failed",
          message: "Offline",
        });
      }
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

    it("reports the known update when another check is already running", async () => {
      const offer = desktopState({ status: "available", availableVersion: "2.0.0" });
      const bridge = stubDesktop([]);
      bridge.checkForUpdate.mockResolvedValueOnce({ checked: false, state: offer });
      expect(await manageApp({ target: "desktop", action: "check" })).toMatchObject({
        status: "ok",
        updateAvailable: true,
        message: expect.stringContaining("2.0.0"),
      });

      const downloading = desktopState({ status: "downloading", availableVersion: "2.0.0" });
      bridge.checkForUpdate.mockResolvedValueOnce({ checked: false, state: downloading });
      expect(await manageApp({ target: "desktop", action: "check" })).toMatchObject({
        status: "busy",
      });
    });

    it("points a manual install at the downloads page instead of calling it unavailable", async () => {
      const manual = desktopState({
        enabled: false,
        status: "manual",
        availableVersion: "2.0.0",
      });
      const bridge = stubDesktop([manual]);
      bridge.checkForUpdate.mockResolvedValueOnce({ checked: false, state: manual });
      expect(await manageApp({ target: "desktop", action: "check" })).toMatchObject({
        status: "ok",
        updateAvailable: true,
        message: expect.stringContaining(
          "Download it from https://github.com/BuilderIO/agent-native-desktop-releases/releases",
        ),
      });
      expect(mocks.download).not.toHaveBeenCalled();
      expect(mocks.install).not.toHaveBeenCalled();

      // Installing stays refused on a manual install.
      stubDesktop([manual]);
      expect(await manageApp({ target: "desktop", action: "install" })).toMatchObject({
        status: "unavailable",
        updateAvailable: true,
      });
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
