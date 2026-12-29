import { describe, expect, it } from "vite-plus/test";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";

import { APP_DISPLAY_NAME } from "../branding";
import {
  getArm64IntelBuildWarningDescription,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateInstallConfirmationMessage,
  getDesktopUpdateReleaseHistoryUrl,
  getDesktopUpdateReleaseUrl,
  getDesktopUpdateActionError,
  hasDesktopUpdateOffer,
  installDesktopUpdate,
  resolveDesktopUpdateButtonAction,
} from "./desktopUpdate.logic";

const baseState: DesktopUpdateState = {
  enabled: true,
  status: "idle",
  channel: "latest",
  currentVersion: "1.0.0",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

describe("desktop update button state", () => {
  it("treats only a known, usable update as an offer", () => {
    for (const status of ["available", "manual", "downloaded"] as const)
      expect(hasDesktopUpdateOffer({ ...baseState, status })).toBe(true);
    for (const status of ["idle", "checking", "up-to-date", "downloading", "error"] as const)
      expect(hasDesktopUpdateOffer({ ...baseState, status })).toBe(false);
    expect(hasDesktopUpdateOffer({ ...baseState, enabled: false, status: "available" })).toBe(
      false,
    );
    // Unpacked Linux installs report manual with the updater disabled; the version still counts.
    expect(
      hasDesktopUpdateOffer({
        ...baseState,
        enabled: false,
        status: "manual",
        availableVersion: "1.1.0",
      }),
    ).toBe(true);
    expect(hasDesktopUpdateOffer({ ...baseState, enabled: false, status: "downloaded" })).toBe(
      false,
    );
  });

  it("explains a restart refused because the downloaded version changed", () => {
    const result = {
      accepted: false,
      completed: false,
      state: { ...baseState, status: "downloaded" as const, downloadedVersion: "1.2.0" },
    };
    expect(getDesktopUpdateActionError(result, "1.1.0")).toContain("1.2.0");
    expect(getDesktopUpdateActionError(result, "1.2.0")).toBeNull();
    expect(getDesktopUpdateActionError(result)).toBeNull();
  });

  it("keeps retry action available after a download error", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "error",
      availableVersion: "1.1.0",
      message: "network timeout",
      errorContext: "download",
      canRetry: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
    expect(getDesktopUpdateButtonTooltip(state)).toContain("Click to retry");
  });

  it("reports an install the desktop refuses after accepting it", async () => {
    const downloaded: DesktopUpdateState = {
      ...baseState,
      status: "downloaded",
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
    };
    const failed: DesktopUpdateState = {
      ...downloaded,
      message: "OSStatus error -60006.",
      errorContext: "install",
      canRetry: true,
    };
    const listeners = new Set<(state: DesktopUpdateState) => void>();
    const emit = (state: DesktopUpdateState) => listeners.forEach((listener) => listener(state));
    const install = installDesktopUpdate({
      onUpdateState: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      installUpdate: async () => {
        emit(failed);
        emit(downloaded);
        return { accepted: true, completed: false, state: downloaded };
      },
    });
    let settled = false;
    void install.then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    emit(failed);
    const result = await install;
    expect(getDesktopUpdateActionError(result)).toBe("OSStatus error -60006.");
    expect(listeners.size).toBe(0);
  });

  it("remembers recovery before the install reply and settles a silent deferral", async () => {
    const state = { ...baseState, status: "downloaded", downloadedVersion: "1.1.0" } as const;
    for (const recovered of [
      { ...state, errorContext: "install", message: "Failed" },
      { ...state, installRecovered: true },
    ] as const) {
      let emit!: (value: DesktopUpdateState) => void;
      const install = installDesktopUpdate({
        onUpdateState: (listener) => {
          emit = listener;
          return () => {};
        },
        installUpdate: async () => {
          emit(recovered);
          return { accepted: true, completed: false, state };
        },
      });
      const result = await install;
      expect(result.state).toEqual(recovered);
      expect(result.accepted).toBe(recovered.errorContext === "install");
    }
  });

  it("prefers a newly available release over a stale downloaded version", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.2.0",
      downloadedVersion: "1.1.0",
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
  });
});

describe("desktop update UI helpers", () => {
  it.each(["owner/repo/extra", "owner#notes/repo", "owner/repo?tab=notes"])(
    "falls back to the default repository for an invalid configured repository: %s",
    (repository) => {
      expect(getDesktopUpdateReleaseHistoryUrl(repository)).toBe(
        "https://github.com/BuilderIO/agent-native-desktop-releases/releases",
      );
      expect(getDesktopUpdateReleaseUrl("1.2.3", repository)).toBe(
        "https://github.com/BuilderIO/agent-native-desktop-releases/releases/tag/v1.2.3",
      );
    },
  );
});

describe("desktop update brand names", () => {
  it("names the product in the Rosetta build warning", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      hostArch: "arm64",
      appArch: "x64",
      runningUnderArm64Translation: true,
      status: "available",
      availableVersion: "1.1.0",
    };
    const description = getArm64IntelBuildWarningDescription(state);
    expect(description).toContain(APP_DISPLAY_NAME);
  });

  it("names the product in the install confirmation", () => {
    const message = getDesktopUpdateInstallConfirmationMessage({
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
    });
    expect(message).toContain(`restart ${APP_DISPLAY_NAME}`);
  });
});

describe("the downloading tooltip", () => {
  // Steve, 11/5 11:40: the bar promised speed it could not keep. The tooltip must not quote a made-up
  // percentage either, so an indeterminate download reads as a sentence with no number.
  it("has no percentage before the updater reports received bytes", () => {
    expect(
      getDesktopUpdateButtonTooltip({ ...baseState, status: "downloading", downloadPercent: null }),
    ).toBe("Downloading update");
    expect(
      getDesktopUpdateButtonTooltip({ ...baseState, status: "downloading", downloadPercent: 0 }),
    ).toBe("Downloading update (0%)");
  });

  it("quotes the real percentage once bytes arrive", () => {
    expect(
      getDesktopUpdateButtonTooltip({ ...baseState, status: "downloading", downloadPercent: 12.7 }),
    ).toBe("Downloading update (12%)");
  });
});
