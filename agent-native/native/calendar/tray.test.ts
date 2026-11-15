import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { bootCalendarElectron } from "./electron.ts";
NodeTest.test(
  "calendar releases only its shared feed through toggle, logout and disposal",
  async (context) => {
    const now = new Date(2026, 10, 2, 12).getTime();
    context.mock.timers.enable({ apis: ["Date"], now });
    let trays = 0,
      released = 0,
      menus = 0,
      title = "";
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
        setTitle(value) {
          title = value;
        },
        setToolTip() {},
        setContextMenu() {
          menus++;
        },
        release() {
          released++;
        },
      },
      fetch: async () =>
        Response.json({
          events: [
            {
              id: "qa",
              calendarId: "qa",
              title: "QA event",
              startAt: new Date(now + 10 * 60000).toISOString(),
              endAt: new Date(now + 40 * 60000).toISOString(),
            },
          ],
        }),
      openCalendar() {},
      onError(error) {
        throw error;
      },
      settings: {
        enabled: true,
        previewMinutesBeforeEvent: "always",
        includeEventsWithoutParticipants: true,
        includeEventsWithoutDetails: true,
      },
    });
    try {
      await calendar.refresh();
      NodeAssert.match(title, /^ QA event · in 10m$/);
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
