import { describe, expect, it } from "vite-plus/test";
import type { MacosPrivacyPane } from "./permission-status.ts";
import { retryTarget } from "./retry-action.ts";

const base = {
  retry: "recording",
  permissionRecording: false,
  failureKind: "recording" as const,
  bannerPanes: [] as MacosPrivacyPane[],
  lastPane: "screen" as MacosPrivacyPane,
};

describe("retryTarget", () => {
  it("requests the OS permission for a capture-permission failure instead of re-clicking start", () => {
    expect(retryTarget({ ...base, permissionRecording: true, bannerPanes: ["camera"] })).toEqual({
      action: "open-permission",
      pane: "camera",
    });
  });

  it("requests the OS permission for a speech failure", () => {
    expect(
      retryTarget({
        ...base,
        failureKind: "speech",
        retry: "sources",
        bannerPanes: ["speech", "microphone"],
      }),
    ).toEqual({ action: "open-permission", pane: "speech" });
  });

  it("falls back to the last opened pane when the banner has no panes", () => {
    expect(retryTarget({ ...base, permissionRecording: true, lastPane: "microphone" })).toEqual({
      action: "open-permission",
      pane: "microphone",
    });
  });

  it("opens the remembered pane for a settings failure", () => {
    expect(retryTarget({ ...base, retry: "settings", lastPane: "accessibility" })).toEqual({
      action: "open-permission",
      pane: "accessibility",
    });
  });

  it("retries a plain recording failure by clicking start", () => {
    expect(retryTarget(base)).toEqual({ action: "click", id: "start" });
  });

  it("retries the upload, camera and microphone actions", () => {
    expect(retryTarget({ ...base, retry: "upload" })).toEqual({ action: "click", id: "retry" });
    expect(retryTarget({ ...base, retry: "camera" })).toEqual({ action: "click", id: "camera" });
    expect(retryTarget({ ...base, retry: "microphone" })).toEqual({ action: "click", id: "mic" });
  });

  it("refreshes for an unrecognised retry marker", () => {
    expect(retryTarget({ ...base, retry: "sources" })).toEqual({ action: "click", id: "refresh" });
  });
});
