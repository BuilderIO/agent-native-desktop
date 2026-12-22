// oxlint-disable effecttsgo/node-builtin-import -- Resolve packaged helper assets beside the recorder preload.
// oxlint-disable effecttsgo/global-timers -- Bound the explicit OS registration probe, without retrying it.
import * as NodePath from "node:path";
import * as Electron from "electron";
import { MacPermissionHelper } from "../../permissions/MacPermissionHelper.ts";
import { requestRecorderScreenPermission } from "./Permissions.ts";

export function createScreenPermissionRecovery(
  platform: string,
  recorderPreload: string,
  resourcesPath: string,
) {
  const helper = new MacPermissionHelper();
  let closed = false;
  let generation = 0;
  let pending: Promise<boolean> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settleTimeout: ((granted: boolean) => void) | undefined;
  const dirname = NodePath.dirname(NodePath.dirname(recorderPreload));
  return {
    // An explicit Allow/Screen click must register this bundle even when an absent TCC row is
    // reported as denied. Never run this probe from status polling or retry capture automatically.
    request() {
      if (closed) return Promise.resolve(false);
      if (pending) return pending;
      const probe = requestRecorderScreenPermission(platform, true);
      const bounded = new Promise<boolean>((resolve) => {
        settleTimeout = resolve;
        timer = setTimeout(() => resolve(false), 1_500);
      });
      pending = Promise.race([probe, bounded]);
      const finish = () => {
        clearTimeout(timer);
        timer = undefined;
        settleTimeout = undefined;
        pending = undefined;
      };
      void probe.then(finish, finish);
      return pending;
    },
    async open() {
      if (closed || platform !== "darwin") return;
      const current = ++generation;
      await Electron.shell.openExternal(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
      );
      if (closed || current !== generation || !Electron.app.isPackaged) return;
      await helper.show(
        "screen-recording",
        NodePath.join(dirname, "mac-permission-preload.cjs"),
        null,
        [
          NodePath.join(dirname, "../resources/icon.png"),
          NodePath.join(dirname, "../prod-resources/icon.png"),
          NodePath.join(resourcesPath, "resources/icon.png"),
          NodePath.join(resourcesPath, "icon.png"),
        ],
      );
    },
    close() {
      closed = true;
      generation++;
      clearTimeout(timer);
      settleTimeout?.(false);
      helper.close();
    },
  };
}
