import { describe, expect, it, vi } from "vite-plus/test";

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }));

vi.mock("../controller.ts", () => ({
  bridge: () => ({ request: requestMock }),
}));

vi.mock("./platform.ts", () => ({
  isMacPlatform: () => true,
  isWindowsPlatform: () => false,
}));

import { requestOrOpenPermission } from "./permission-status.ts";

// Source lib/permission-status.ts requestOrOpenPermission: on macOS the screen pane asks the
// OS for access first and only opens System Settings when the request is denied or unavailable.
// STEVE-REPORTS row 22: a not-determined permission must prompt the OS or show an Allow action,
// never fail silently.
describe("requestOrOpenPermission", () => {
  it("requests the OS screen permission first and skips settings when granted", async () => {
    requestMock.mockReset();
    requestMock.mockResolvedValueOnce(true);
    const onOpenSettings = vi.fn();
    const onRecheck = vi.fn();
    await requestOrOpenPermission("screen", { onOpenSettings, onRecheck });
    expect(requestMock).toHaveBeenCalledWith("requestScreenPermission");
    expect(onOpenSettings).not.toHaveBeenCalled();
    expect(onRecheck).toHaveBeenCalled();
  });

  it("falls back to opening settings when the OS request is denied", async () => {
    requestMock.mockReset();
    requestMock.mockResolvedValueOnce(false);
    const onOpenSettings = vi.fn();
    await requestOrOpenPermission("screen", { onOpenSettings });
    expect(requestMock).toHaveBeenCalledWith("requestScreenPermission");
    expect(onOpenSettings).toHaveBeenCalledWith("screen");
  });

  it("falls back to opening settings when the OS request throws", async () => {
    requestMock.mockReset();
    requestMock.mockRejectedValueOnce(new Error("request unavailable"));
    const onOpenSettings = vi.fn();
    await requestOrOpenPermission("screen", { onOpenSettings });
    expect(onOpenSettings).toHaveBeenCalledWith("screen");
  });

  it("opens settings directly for a non-screen pane without requesting", async () => {
    requestMock.mockReset();
    const onOpenSettings = vi.fn();
    await requestOrOpenPermission("camera", { onOpenSettings });
    expect(requestMock).not.toHaveBeenCalled();
    expect(onOpenSettings).toHaveBeenCalledWith("camera");
  });
});
