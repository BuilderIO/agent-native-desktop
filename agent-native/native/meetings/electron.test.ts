import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeEvents from "node:events";
import { bootMeetingDesktopElectron, type MeetingElectronHost } from "./electron.ts";

NodeTest.test(
  "electron adapter owns tray lifecycle and keeps hot-corner polling off until enabled",
  async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    let trays = 0,
      destroyed = 0,
      menus = 0,
      samples = 0;
    const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
      request: () => Promise<unknown>;
      stop: () => Promise<void>;
    };
    helper.request = async () => ({ started: true });
    helper.stop = async () => {};
    class Tray {
      constructor(icon: string) {
        NodeAssert.equal(icon, "fixture-icon");
        trays++;
      }
      setTitle() {}
      setToolTip(value: string) {
        NodeAssert.equal(value, "Meeting Notes");
      }
      setContextMenu() {
        menus++;
      }
      destroy() {
        destroyed++;
      }
    }
    class Window {
      webContents = { on() {}, setWindowOpenHandler() {} };
      setFocusable() {}
      setBounds() {}
      showInactive() {}
      hide() {}
      async loadURL() {}
      isDestroyed() {
        return false;
      }
      destroy() {}
    }
    const electron = {
      Tray,
      BrowserWindow: Window,
      Menu: { buildFromTemplate: (entries: unknown) => entries },
      screen: {
        getCursorScreenPoint: () => {
          samples++;
          return { x: 50, y: 50 };
        },
        getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 100, height: 100 } }),
      },
    } as unknown as MeetingElectronHost;
    const session = {
      fetch: async () => Response.json({ email: "a@example.invalid", userId: "a", orgId: "org" }),
    };
    const desktop = bootMeetingDesktopElectron({
      electron,
      trayIcon: "fixture-icon",
      executable: "",
      calendarPolling: false,
      stateDir: "",
      origin: "http://fixture.invalid",
      session: () => session,
      selectedNoteId: () => null,
      permissionGranted: async () => true,
      createDetectionHelper: () => helper,
      createFlow: () => ({
        start: async () => {},
        startNew: async () => {},
        stop: async () => {},
        cancel: async () => {},
        dispose: async () => {},
      }),
      openNote: () => {},
      openNotes: () => {},
      openSettings: () => {},
      openQuickChat: () => {},
      onError: (error) => {
        throw error;
      },
    });
    await desktop.enable();
    NodeAssert.equal(trays, 1);
    NodeAssert.ok(menus > 0);
    const initialSamples = samples;
    desktop.setHotCorner(true);
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.ok(samples > initialSamples);
    await desktop.revoke();
    const stoppedAt = samples;
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.equal(samples, stoppedAt);
    NodeAssert.equal(destroyed, 1);
    desktop.setHotCorner(true);
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.equal(samples, stoppedAt);
    await desktop.dispose();
    desktop.setHotCorner(true);
    t.mock.timers.tick(250);
    await Promise.resolve();
    NodeAssert.equal(samples, stoppedAt);
  },
);
