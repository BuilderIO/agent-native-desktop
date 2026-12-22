// oxlint-disable effecttsgo/node-builtin-import -- Exercise defaults against a disposable plist only.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import plist from "plist";
import { expect, it } from "vite-plus/test";
import { pinDockTile } from "./MacDock.ts";

it.runIf(NodeFS.existsSync("/usr/bin/defaults"))(
  "appends one persistent shortcut alongside stock and preserves other Dock data",
  async () => {
    await using home = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "dock-"));
    const domain = NodePath.join(home.path, "test");
    const target = NodePath.join(home.path, "Applications/Ghostty (Agent Native).app");
    const stock = {
      "tile-data": {
        "file-data": { _CFURLString: "file:///Applications/Ghostty.app/" },
        book: Buffer.from("bookmark"),
      },
    };
    const prefs = { "persistent-apps": [stock], "recent-apps": [stock], orientation: "left" };
    await NodeFSP.writeFile(domain + ".plist", plist.build(prefs));
    let refreshes = 0;
    const isolated = async (file: string, args: readonly string[]) => {
      if (file === "/usr/bin/killall") {
        refreshes++;
        return "";
      }
      expect(file).toBe("/usr/bin/defaults");
      const { stdout } = await NodeUtil.promisify(NodeChildProcess.execFile)("/usr/bin/defaults", [
        args[0]!,
        domain,
        ...args.slice(2),
      ]);
      return stdout;
    };
    await pinDockTile(target, isolated);
    await pinDockTile(target, isolated);
    expect(refreshes).toBe(1);
    expect(plist.parse(await isolated("/usr/bin/defaults", ["export", domain, "-"]))).toEqual({
      ...prefs,
      "persistent-apps": [
        stock,
        {
          "tile-type": "file-tile",
          "tile-data": {
            "file-data": {
              _CFURLString: new URL("file://" + target + "/").href,
              _CFURLStringType: 15,
            },
          },
        },
      ],
    });
  },
);

it("reports an unconfirmed write and leaves the running Dock alone", async () => {
  await expect(
    pinDockTile("/Applications/T3 (Custom).app", async (file) => {
      expect(file).toBe("/usr/bin/defaults");
      return plist.build({ "persistent-apps": [] });
    }),
  ).rejects.toThrow("did not save");
});
