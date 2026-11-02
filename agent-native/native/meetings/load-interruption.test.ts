import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import { bootMeetingImagePreview } from "./image-preview.ts";
import { bootMeetingPermissionSpotlight } from "./permission-spotlight.ts";

for (const kind of ["preview", "spotlight"] as const) {
  NodeTest.test(
    `${kind} ignores a load aborted by revocation and reports a current load failure`,
    async () => {
      let rejectLoad!: (error: Error) => void;
      let destroyed = false;
      let owner = true;
      const window = {
        webContents: {
          on() {},
          setWindowOpenHandler() {},
          async executeJavaScript() {
            return true;
          },
        },
        setFocusable() {},
        setIgnoreMouseEvents() {},
        setContentProtection() {},
        setBounds() {},
        showInactive() {
          throw new Error("An interrupted load must not show");
        },
        hide() {},
        loadURL: () =>
          new Promise<void>((_resolve, reject) => {
            rejectLoad = reject;
          }),
        isDestroyed: () => destroyed,
        destroy() {
          destroyed = true;
        },
      };
      const options = { createWindow: () => window, isOwnerCurrent: () => owner };
      const rect = { x: 0, y: 0, width: 1000, height: 800 };
      const png = Buffer.alloc(33);
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
      png.writeUInt32BE(13, 8);
      png.write("IHDR", 12);
      png.writeUInt32BE(100, 16);
      png.writeUInt32BE(100, 20);
      const make = () =>
        kind === "preview"
          ? (() => {
              const c = bootMeetingImagePreview({ ...options, workArea: () => rect });
              return { ...c, show: () => c.show(png, { x: 0, y: 0, width: 100, height: 100 }) };
            })()
          : (() => {
              const c = bootMeetingPermissionSpotlight(options);
              return { ...c, show: () => c.show(rect, { ...rect, frontmost: true }) };
            })();
      const first = make();
      const interrupted = first.show();
      await Promise.resolve();
      await Promise.resolve();
      first.revoke();
      rejectLoad(new Error("Fixture aborted load"));
      await NodeAssert.doesNotReject(interrupted);
      destroyed = false;
      const second = make();
      const failed = second.show();
      await Promise.resolve();
      await Promise.resolve();
      rejectLoad(new Error("Fixture current load failure"));
      await NodeAssert.rejects(
        failed,
        kind === "preview" ? /Could not display note preview/ : /current load failure/,
      );
      second.dispose();
      destroyed = false;
      const third = make();
      const expired = third.show();
      await Promise.resolve();
      await Promise.resolve();
      owner = false;
      rejectLoad(new Error("Fixture owner changed"));
      await NodeAssert.doesNotReject(expired);
      NodeAssert.equal(destroyed, true);
    },
  );
}
