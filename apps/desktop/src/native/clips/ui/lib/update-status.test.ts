import { describe, expect, it } from "vite-plus/test";
import {
  IDLE_UPDATE_STATUS,
  updateBannerView,
  updateRowCopy,
  updateStatusFromDesktop,
  updateWantsAutoDownload,
} from "./update-status.ts";

// Source lib/updater.ts UpdateStatus + components/UpdateBanner.tsx. The desktop shell's
// DesktopUpdateState is mapped onto the source's union so the popover's banner shows the
// original's states and copy.
describe("update status mapping", () => {
  it("keeps a disabled or unreadable updater silent", () => {
    expect(updateStatusFromDesktop(undefined)).toEqual(IDLE_UPDATE_STATUS);
    expect(updateStatusFromDesktop(null)).toEqual(IDLE_UPDATE_STATUS);
    expect(updateStatusFromDesktop("nope")).toEqual(IDLE_UPDATE_STATUS);
    expect(updateStatusFromDesktop({ enabled: false, status: "available" })).toEqual(
      IDLE_UPDATE_STATUS,
    );
    expect(updateStatusFromDesktop({ enabled: true, status: "disabled" })).toEqual(
      IDLE_UPDATE_STATUS,
    );
    expect(updateStatusFromDesktop({ enabled: true, status: "idle" })).toEqual(IDLE_UPDATE_STATUS);
  });

  it("maps the shell's checking and up-to-date states", () => {
    expect(updateStatusFromDesktop({ enabled: true, status: "checking" })).toEqual({
      state: "checking",
    });
    expect(updateStatusFromDesktop({ enabled: true, status: "up-to-date" })).toEqual({
      state: "not-available",
    });
  });

  it("maps an offered update and its download progress", () => {
    expect(
      updateStatusFromDesktop({
        enabled: true,
        status: "available",
        availableVersion: "0.3.1",
      }),
    ).toEqual({ state: "available", version: "0.3.1" });
    expect(
      updateStatusFromDesktop({
        enabled: true,
        status: "downloading",
        availableVersion: "0.3.1",
        downloadPercent: 41.6,
      }),
    ).toEqual({ state: "downloading", version: "0.3.1", percent: 42 });
    expect(
      updateStatusFromDesktop({
        enabled: true,
        status: "downloading",
        availableVersion: "0.3.1",
        downloadPercent: null,
      }),
    ).toEqual({ state: "downloading", version: "0.3.1", percent: 0 });
    expect(
      updateStatusFromDesktop({
        enabled: true,
        status: "downloading",
        downloadPercent: 250,
      }),
    ).toEqual({ state: "downloading", version: "", percent: 100 });
  });

  it("maps a downloaded update, falling back to the offered version", () => {
    expect(
      updateStatusFromDesktop({
        enabled: true,
        status: "downloaded",
        downloadedVersion: "0.3.1",
      }),
    ).toEqual({ state: "downloaded", version: "0.3.1" });
    expect(
      updateStatusFromDesktop({
        enabled: true,
        status: "downloaded",
        downloadedVersion: null,
        availableVersion: "0.3.0",
      }),
    ).toEqual({ state: "downloaded", version: "0.3.0" });
  });

  it("carries the shell's error text into the source's error state", () => {
    expect(
      updateStatusFromDesktop({ enabled: true, status: "error", message: "net::ERR_CONNECTION" }),
    ).toEqual({ state: "error", message: "net::ERR_CONNECTION" });
    expect(updateStatusFromDesktop({ enabled: true, status: "error", message: null })).toEqual({
      state: "error",
      message: "Update check failed",
    });
  });

  it("starts the download as soon as an update is offered, like the source", () => {
    expect(updateWantsAutoDownload({ state: "available", version: "0.3.1" })).toBe(true);
    expect(updateWantsAutoDownload({ state: "downloading", version: "0.3.1", percent: 10 })).toBe(
      false,
    );
    expect(updateWantsAutoDownload({ state: "downloaded", version: "0.3.1" })).toBe(false);
    expect(updateWantsAutoDownload(IDLE_UPDATE_STATUS)).toBe(false);
  });
});

describe("update banner visibility", () => {
  it("renders nothing for idle, checking and up-to-date", () => {
    expect(updateBannerView(IDLE_UPDATE_STATUS)).toEqual({ kind: "hidden" });
    expect(updateBannerView({ state: "checking" })).toEqual({ kind: "hidden" });
    expect(updateBannerView({ state: "not-available" })).toEqual({ kind: "hidden" });
  });

  it("shows the offered, downloading and finished states", () => {
    expect(updateBannerView({ state: "available", version: "0.3.1" })).toEqual({
      kind: "available",
    });
    expect(updateBannerView({ state: "downloading", version: "0.3.1", percent: 42 })).toEqual({
      kind: "downloading",
      percent: 42,
    });
    expect(updateBannerView({ state: "downloaded", version: "0.3.1" })).toEqual({
      kind: "ready",
      version: "0.3.1",
    });
  });

  it("hides an error only after that exact message is dismissed", () => {
    const status = { state: "error", message: "net::ERR_CONNECTION" } as const;
    expect(updateBannerView(status)).toEqual({ kind: "error", message: "net::ERR_CONNECTION" });
    expect(updateBannerView(status, "something else")).toEqual({
      kind: "error",
      message: "net::ERR_CONNECTION",
    });
    // Source UpdateBanner: dismissedErrorMessage === status.message hides that banner.
    expect(updateBannerView(status, "net::ERR_CONNECTION")).toEqual({ kind: "hidden" });
  });
});

// Source app.tsx:7736-7766 and renderUpdateControl: the General tab's Updates row is derived
// from the same status, with the original's exact labels, descriptions and control choice.
describe("settings updates row", () => {
  const label = "Version 0.2.9";

  it("shows only the plain version when the build cannot check for updates", () => {
    expect(updateRowCopy(IDLE_UPDATE_STATUS, false, label)).toEqual({
      label,
      description: undefined,
      action: null,
      busy: false,
      version: null,
      error: null,
    });
  });

  it("idles with the scheduled-check description and a Check now action", () => {
    expect(updateRowCopy(IDLE_UPDATE_STATUS, true, label)).toEqual({
      label,
      description: "Checks after launch, every hour, and when you come back",
      action: "check",
      busy: false,
      version: null,
      error: null,
    });
    expect(updateRowCopy({ state: "not-available" }, true, label).label).toBe(label);
  });

  it("shows the spinner while checking", () => {
    const row = updateRowCopy({ state: "checking" }, true, label);
    expect(row.label).toBe("Checking for updates");
    expect(row.busy).toBe(true);
    expect(row.action).toBeNull();
  });

  it("names the offered version and keeps a Check now action", () => {
    const row = updateRowCopy({ state: "available", version: "0.3.1" }, true, label);
    expect(row.label).toBe("Version 0.3.1 found");
    expect(row.description).toBe("Downloading in the background, so keep recording");
    expect(row.action).toBe("check");
    expect(row.version).toBe("0.3.1");
  });

  it("shows download progress with the middle-dot label and no button", () => {
    const row = updateRowCopy({ state: "downloading", version: "0.3.1", percent: 42 }, true, label);
    expect(row.label).toBe("Downloading 0.3.1 · 42%");
    expect(row.description).toBe("Downloading in the background, so keep recording");
    expect(row.busy).toBe(true);
    expect(row.action).toBeNull();
  });

  it("offers Restart to install once the download is ready", () => {
    const row = updateRowCopy({ state: "downloaded", version: "0.3.1" }, true, label);
    expect(row.label).toBe("Version 0.3.1 ready");
    expect(row.description).toBe("Restart when you like. Nothing in progress is lost.");
    expect(row.action).toBe("install");
    expect(row.version).toBe("0.3.1");
  });

  it("carries the shell's error text under the retry description", () => {
    const row = updateRowCopy({ state: "error", message: "net::ERR_CONNECTION" }, true, label);
    expect(row.label).toBe("Couldn't check for updates");
    expect(row.description).toBe("Clips retries after launch and every hour");
    expect(row.action).toBe("check");
    expect(row.error).toBe("net::ERR_CONNECTION");
  });
});
