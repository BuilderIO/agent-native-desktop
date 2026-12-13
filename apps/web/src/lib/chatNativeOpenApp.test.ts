import type { ShellAppEntry } from "@agent-native/shell";
import { describe, expect, it, vi } from "vite-plus/test";

import { handleNativeOpenApp, type NativeOpenAppDeps } from "./chatNativeOpenApp";

const entry = (appId: string) => ({ appId, workspaceId: "beta" }) as unknown as ShellAppEntry;

const makeDeps = (modalOpen: boolean) => {
  const calls = {
    dismissModal: vi.fn(),
    releaseEditor: vi.fn(),
    openApp: vi.fn(),
    openAppSettings: vi.fn(),
    closeApp: vi.fn(),
    openNativeSettings: vi.fn(),
  };
  const deps: NativeOpenAppDeps = {
    entries: [entry("voice"), entry("mail"), entry("clips")],
    modalOpen,
    ...calls,
  };
  return { deps, calls };
};

describe("handleNativeOpenApp", () => {
  it("opens the Voice app's own settings and dismisses a covering modal", () => {
    const { deps, calls } = makeDeps(true);
    handleNativeOpenApp("voice-settings", deps);
    expect(calls.openAppSettings.mock.calls).toEqual([[deps.entries[0]]]);
    expect(calls.dismissModal).toHaveBeenCalledTimes(1);
    expect(calls.openNativeSettings).not.toHaveBeenCalled();
    expect(calls.openApp).not.toHaveBeenCalled();
    expect(calls.closeApp).not.toHaveBeenCalled();
  });

  it("opens the Voice app's own settings without dismissing a modal that is not there", () => {
    const { deps, calls } = makeDeps(false);
    handleNativeOpenApp("voice-settings", deps);
    expect(calls.openAppSettings).toHaveBeenCalledTimes(1);
    expect(calls.dismissModal).not.toHaveBeenCalled();
  });

  it("leaves the global native settings destination unchanged", () => {
    const { deps, calls } = makeDeps(true);
    handleNativeOpenApp("native-settings", deps);
    expect(calls.openNativeSettings).toHaveBeenCalledTimes(1);
    expect(calls.openAppSettings).not.toHaveBeenCalled();
    expect(calls.dismissModal).not.toHaveBeenCalled();
  });

  it("still opens a catalog app and dismisses a covering modal", () => {
    const { deps, calls } = makeDeps(true);
    handleNativeOpenApp("mail", deps);
    expect(calls.openApp.mock.calls).toEqual([[deps.entries[1]]]);
    expect(calls.dismissModal).toHaveBeenCalledTimes(1);
  });

  it("releases the launcher editor before showing an app, voice settings or chat", () => {
    for (const appId of ["mail", "voice-settings", "chat"]) {
      const { deps, calls } = makeDeps(false);
      handleNativeOpenApp(appId, deps);
      expect(calls.releaseEditor).toHaveBeenCalledTimes(1);
    }
    const { deps, calls } = makeDeps(false);
    handleNativeOpenApp("native-settings", deps);
    handleNativeOpenApp("not-an-app", deps);
    expect(calls.releaseEditor).not.toHaveBeenCalled();
  });

  it("closes the app host for chat and ignores an unknown app id", () => {
    const chat = makeDeps(true);
    handleNativeOpenApp("chat", chat.deps);
    expect(chat.calls.closeApp).toHaveBeenCalledTimes(1);
    expect(chat.calls.dismissModal).toHaveBeenCalledTimes(1);

    const unknown = makeDeps(true);
    handleNativeOpenApp("not-an-app", unknown.deps);
    for (const call of Object.values(unknown.calls)) expect(call).not.toHaveBeenCalled();
  });
});
