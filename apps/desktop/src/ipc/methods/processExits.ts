import { DesktopProcessExit } from "@t3tools/contracts/ipc";
import * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as DesktopProcessExits from "../../telemetry/DesktopProcessExits.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { DRAIN_PROCESS_EXITS_CHANNEL, PROCESS_EXITS_RECORDED_CHANNEL } from "../channels.ts";

/**
 * Hands unexpected Electron and backend exits to the renderer, which reports them through the
 * normal `desktop.error` telemetry path and so inherits every opt-out.
 */
export const installProcessExits = Effect.fn("desktop.ipc.installProcessExits")(function* () {
  const ipc = yield* DesktopIpc.DesktopIpc;
  const app = yield* ElectronApp.ElectronApp;
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: DRAIN_PROCESS_EXITS_CHANNEL,
      payload: Schema.Void,
      result: Schema.Array(DesktopProcessExit),
      handler: () => Effect.sync(DesktopProcessExits.drainProcessExits),
    }),
  );
  yield* app.on(
    "render-process-gone",
    (_event: unknown, _contents: unknown, details: { readonly reason: string }) =>
      DesktopProcessExits.recordRendererProcessGone(details.reason),
  );
  yield* app.on(
    "child-process-gone",
    (_event: unknown, details: { readonly type: string; readonly reason: string }) =>
      DesktopProcessExits.recordChildProcessGone(details.type, details.reason),
  );
  yield* app.on("before-quit", DesktopProcessExits.stopRecordingProcessExits);
  DesktopProcessExits.onProcessExitRecorded(() => {
    for (const window of Electron.BrowserWindow.getAllWindows()) {
      try {
        if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
          window.webContents.send(PROCESS_EXITS_RECORDED_CHANNEL);
        }
      } catch {
        // The renderer can exit while being notified. The next window still drains the entry.
      }
    }
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => DesktopProcessExits.onProcessExitRecorded(null)),
  );
});
