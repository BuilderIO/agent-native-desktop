import type { ShellAppEntry } from "@agent-native/shell";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { handleAppShortcutOpen, type AppShortcutOpenDeps } from "./appShortcutOpen";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const mail = { appId: "mail" } as unknown as ShellAppEntry;
const clips = { appId: "clips" } as unknown as ShellAppEntry;

/** The real launcher editor store, plus a stand-in shell that tracks only the selected app. */
async function setup(options: { modalOpen?: boolean; openFails?: boolean } = {}) {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  vi.stubGlobal("launcherPackages", { ensure: vi.fn(), remove: vi.fn() });
  const library = await import("../components/launcher/library");
  let selected: string | null = null;
  const openApp = vi.fn(async (entry: ShellAppEntry) => {
    if (options.openFails) throw new Error("open failed");
    selected = entry.appId;
  });
  const closeApp = vi.fn(async () => {
    selected = null;
  });
  const leaveModal = vi.fn(async () => {});
  const acknowledge = vi.fn(
    async (_ack: { requestId: string; appKey: string | null; opened: boolean }) => {},
  );
  const deps: AppShortcutOpenDeps = {
    entries: [mail, clips],
    appKeyOf: (entry) => entry.appId,
    releaseEditor: () => library.setEditor(null),
    openApp,
    focusApp: vi.fn(),
    closeApp,
    selectedAppKey: () => selected,
    modalOpen: options.modalOpen ?? false,
    leaveModal,
    acknowledge,
  };
  const select = (appId: string | null) => {
    selected = appId;
  };
  return { library, deps, openApp, closeApp, leaveModal, acknowledge, select };
}

const request = (appKey: string | null) => ({ requestId: "r1", appKey });

describe("handleAppShortcutOpen", () => {
  it("releases an active editor and its side chat when a shortcut opens an app", async () => {
    const { library, deps, acknowledge } = await setup();
    library.startLocalApp("draft-1");
    const before = library.activeEditor();
    expect(before).not.toBeNull();

    await handleAppShortcutOpen(request("mail"), deps);

    // Without the release the editor and its chat panel stay beside the app: the original bug.
    expect(library.activeEditor()).toBeNull();
    expect(deps.focusApp).toHaveBeenCalledOnce();
    expect(acknowledge).toHaveBeenCalledWith({ requestId: "r1", appKey: "mail", opened: true });
  });

  it("releases the editor even when the app is already selected underneath it", async () => {
    const { library, deps, openApp, acknowledge, select } = await setup();
    select("mail");
    library.startLocalApp("draft-1");
    await handleAppShortcutOpen(request("mail"), deps);
    expect(library.activeEditor()).toBeNull();
    expect(deps.focusApp).toHaveBeenCalledOnce();
    expect(openApp).toHaveBeenCalledTimes(1);
    expect(acknowledge).toHaveBeenCalledWith({ requestId: "r1", appKey: "mail", opened: true });
  });

  it("switches between apps and repeats without disturbing the released editor state", async () => {
    const { library, deps, acknowledge } = await setup();
    await handleAppShortcutOpen(request("mail"), deps);
    await handleAppShortcutOpen(request("clips"), deps);
    await handleAppShortcutOpen(request("mail"), deps);
    expect(library.activeEditor()).toBeNull();
    expect(acknowledge.mock.calls.map(([ack]) => ack.opened)).toEqual([true, true, true]);
  });

  it("leaves the editor alone for an unknown app and reports the open as failed", async () => {
    const { library, deps, openApp, acknowledge } = await setup();
    library.startLocalApp("draft-1");
    const id = library.activeEditor();
    await handleAppShortcutOpen(request("gone"), deps);
    expect(library.activeEditor()).toBe(id);
    expect(openApp).not.toHaveBeenCalled();
    expect(acknowledge).toHaveBeenCalledWith({ requestId: "r1", appKey: "gone", opened: false });
  });

  it("reports a failed open instead of throwing", async () => {
    const { deps, acknowledge } = await setup({ openFails: true });
    await handleAppShortcutOpen(request("mail"), deps);
    expect(deps.focusApp).not.toHaveBeenCalled();
    expect(acknowledge).toHaveBeenCalledWith({ requestId: "r1", appKey: "mail", opened: false });
  });

  it("lets the launcher navigate out of a modal without returning to the previous chat", async () => {
    const { deps, leaveModal, select, openApp, acknowledge } = await setup({ modalOpen: true });
    const openThread = vi.fn(async (entry: ShellAppEntry) => {
      select(entry.appId);
      return true;
    });
    await handleAppShortcutOpen(request("mail"), { ...deps, openThread });
    expect(openThread).toHaveBeenCalledWith(mail);
    expect(openApp).not.toHaveBeenCalled();
    expect(leaveModal).not.toHaveBeenCalled();
    expect(acknowledge).toHaveBeenCalledWith({ ...request("mail"), opened: true });
  });

  it("does not acknowledge a superseded shortcut just because the other thread shows Mail", async () => {
    const { deps, select, acknowledge } = await setup();
    select("mail");
    await handleAppShortcutOpen(request("mail"), { ...deps, openThread: async () => false });
    expect(deps.focusApp).not.toHaveBeenCalled();
    expect(acknowledge).toHaveBeenCalledWith({ ...request("mail"), opened: false });
  });

  it("leaves a covering modal only when the app opened", async () => {
    const shown = await setup({ modalOpen: true });
    await handleAppShortcutOpen(request("mail"), shown.deps);
    expect(shown.leaveModal).toHaveBeenCalledTimes(1);

    const failed = await setup({ modalOpen: true, openFails: true });
    await handleAppShortcutOpen(request("mail"), failed.deps);
    expect(failed.leaveModal).not.toHaveBeenCalled();
  });

  it("closes the app and releases the editor for a null request", async () => {
    const { library, deps, closeApp, acknowledge, select } = await setup();
    select("mail");
    library.startLocalApp("draft-1");
    await handleAppShortcutOpen(request(null), deps);
    expect(closeApp).toHaveBeenCalledTimes(1);
    expect(deps.focusApp).not.toHaveBeenCalled();
    expect(library.activeEditor()).toBeNull();
    expect(acknowledge).toHaveBeenCalledWith({ requestId: "r1", appKey: null, opened: true });
  });

  it("still acknowledges when navigation or the acknowledgement fails", async () => {
    const { deps, acknowledge } = await setup({ modalOpen: true });
    const leaveModal = vi.fn(async () => {
      throw new Error("nav failed");
    });
    acknowledge.mockRejectedValueOnce(new Error("ipc closed"));
    await expect(
      handleAppShortcutOpen(request("mail"), { ...deps, leaveModal }),
    ).resolves.toBeUndefined();
    expect(deps.focusApp).not.toHaveBeenCalled();
    expect(acknowledge).toHaveBeenCalledWith({ requestId: "r1", appKey: "mail", opened: false });
  });
});
