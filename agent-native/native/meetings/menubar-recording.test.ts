import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { bootMeetingMenuBar } from "./menubar.ts";

NodeTest.test("tray capture controls expose start, stop, finishing, and retry states", async () => {
  let menu: Array<{ id?: string; label?: string; enabled?: boolean; click?: () => void }> = [];
  let finishes = 0;
  class Tray {
    setTitle() {}
    setToolTip() {}
    setContextMenu(value: typeof menu) {
      menu = value;
    }
    destroy() {}
  }
  const bar = bootMeetingMenuBar({
    electron: { Tray, Menu: { buildFromTemplate: (rows) => rows } },
    icon: "fixture",
    version: "1",
    schedule: false,
    actions: {
      open() {},
      newNote() {},
      settings() {},
      quit() {},
      openMeeting() {},
      stopRecording() {
        finishes++;
      },
    },
    onError(error) {
      throw error;
    },
  });
  for (const [capture, label, enabled] of [
    ["starting", "Starting recording…", false],
    ["recording", "Stop transcription", true],
    ["stopping", "Finishing recording…", false],
    ["error", "Retry finishing", true],
  ] as const) {
    bar.update({ phase: "ready", events: [], capture });
    const item = menu.find((row) => row.id === "meeting-stop-recording");
    NodeAssert.deepEqual(item && { label: item.label, enabled: item.enabled }, { label, enabled });
    if (enabled) item?.click?.();
  }
  NodeAssert.equal(finishes, 2);
  bar.update({ phase: "ready", events: [], capture: "recording", recording: true });
  NodeAssert.equal(menu.filter((row) => row.label === "Stop transcription").length, 1);
  bar.update({ phase: "ready", events: [], capture: "error", pendingFinish: true });
  NodeAssert.equal(menu.filter((row) => row.label === "Retry finishing").length, 1);
  bar.dispose();
});
