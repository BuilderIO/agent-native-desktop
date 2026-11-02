import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { bootCalendarElectron } from "./electron.ts";
NodeTest.test(
  "calendar releases only its shared feed through toggle, logout and disposal",
  async () => {
    let trays = 0,
      released = 0,
      menus = 0;
    const calendar = bootCalendarElectron({
      electron: {
        Tray: class {
          constructor() {
            trays++;
          }
          setToolTip() {}
          setContextMenu() {}
          destroy() {}
        },
        Menu: { buildFromTemplate: (rows) => rows },
        Notification: class {
          static isSupported() {
            return false;
          }
          on() {}
          show() {}
        },
        app: { setLoginItemSettings() {}, getLoginItemSettings: () => ({ openAtLogin: false }) },
        globalShortcut: { register: () => true, unregister() {} },
      },
      platform: "darwin",
      icon: "fixture",
      trayFeed: {
        setToolTip() {},
        setContextMenu() {
          menus++;
        },
        release() {
          released++;
        },
      },
      fetch: async () => Response.json({ events: [] }),
      openCalendar() {},
      onError(error) {
        throw error;
      },
      settings: { enabled: true },
    });
    try {
      await calendar.refresh();
      calendar.updateSettings({ enabled: false });
      calendar.updateSettings({ enabled: true });
      calendar.logout();
      NodeAssert.equal(trays, 0);
      NodeAssert.ok(menus > 0);
    } finally {
      calendar.dispose();
    }
    NodeAssert.equal(released, 2);
  },
);
