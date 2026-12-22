// oxlint-disable effecttsgo/node-builtin-import -- macOS Dock preferences belong to the logged-in user.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import plist from "plist";

interface DockPreferences {
  readonly "persistent-apps"?: readonly {
    readonly "tile-data"?: { readonly "file-data"?: { readonly _CFURLString?: string } };
  }[];
}

const run = async (file: string, args: readonly string[]) =>
  (await NodeUtil.promisify(NodeChildProcess.execFile)(file, args, { maxBuffer: 8 * 1024 * 1024 }))
    .stdout;

export async function pinDockTile(target: string, execute = run) {
  const defaults = (...args: string[]) => execute("/usr/bin/defaults", args);
  async function pinned() {
    const prefs = plist.parse(await defaults("export", "com.apple.dock", "-")) as DockPreferences;
    return prefs["persistent-apps"]?.some((tile) => {
      const location = tile["tile-data"]?.["file-data"]?._CFURLString;
      if (!location) return false;
      try {
        const path = location.startsWith("file:") ? NodeURL.fileURLToPath(location) : location;
        return NodePath.isAbsolute(path) && NodePath.resolve(path) === target;
      } catch {
        return false;
      }
    });
  }
  if (await pinned()) return;
  const tile = plist.build({
    "tile-type": "file-tile",
    "tile-data": {
      "file-data": { _CFURLString: NodeURL.pathToFileURL(target + "/").href, _CFURLStringType: 15 },
    },
  });
  // Append just the new tile. Existing bookmarks and other Dock preferences stay untouched.
  await defaults("write", "com.apple.dock", "persistent-apps", "-array-add", tile);
  if (!(await pinned())) throw new Error("macOS did not save the Dock shortcut.");
  await execute("/usr/bin/killall", ["-u", NodeOS.userInfo().username, "Dock"]);
}
