// oxlint-disable effecttsgo/node-builtin-import -- Applet compilation uses macOS tools and stages a local app bundle.
import { signMacBundle } from "./MacLocalSigning.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

interface AppletIcon {
  readonly name: string;
  readonly source: () => { readonly filename: string; readonly data: string | Buffer };
  readonly size?: number;
  readonly fallbackSvg?: () => string;
  readonly displayName?: string;
}

const execFile = (file: string, args: readonly string[]) =>
  NodeUtil.promisify(NodeChildProcess.execFile)(file, args);

export async function compileMacApplet(applet: string, script: string, icon?: AppletIcon) {
  await execFile("/usr/bin/osacompile", ["-o", applet, "-e", script]);
  if (!icon) return;

  const stage = NodePath.dirname(applet);
  const contents = NodePath.join(applet, "Contents");
  const plist = NodePath.join(contents, "Info.plist");
  const iconset = NodePath.join(stage, `${icon.name}.iconset`);
  const png = NodePath.join(iconset, "icon_512x512@2x.png");
  await NodeFSP.mkdir(iconset);
  const { filename, data } = icon.source();
  const source = NodePath.join(stage, filename);
  await NodeFSP.writeFile(source, data);

  const dimensions = icon.size === undefined ? [] : ["-z", String(icon.size), String(icon.size)];
  const render = (file: string) =>
    execFile("/usr/bin/sips", ["-s", "format", "png", ...dimensions, file, "--out", png]);
  await render(source).catch(async (error: unknown) => {
    if (!icon.fallbackSvg) throw error;
    const fallback = NodePath.join(stage, "fallback.svg");
    await NodeFSP.writeFile(fallback, icon.fallbackSvg());
    await render(fallback);
  });

  await execFile("/usr/bin/iconutil", [
    "-c",
    "icns",
    iconset,
    "-o",
    NodePath.join(contents, "Resources", `${icon.name}.icns`),
  ]);
  // Newer macOS versions prefer the stock applet in Assets.car over CFBundleIconFile.
  for (const key of ["CFBundleIconFile", "CFBundleIconName"])
    await execFile("/usr/bin/plutil", ["-replace", key, "-string", icon.name, plist]);
  if (icon.displayName !== undefined) {
    for (const key of ["CFBundleName", "CFBundleDisplayName"])
      await execFile("/usr/bin/plutil", ["-replace", key, "-string", icon.displayName, plist]);
  }
  await signMacBundle(execFile, applet);
  await verifyMacApplet(applet);
}

export async function readMacAppletScript(applet: string) {
  const { stdout } = await execFile("/usr/bin/osadecompile", [applet]);
  return stdout.trim();
}

export function verifyMacApplet(applet: string) {
  return execFile("/usr/bin/codesign", ["--verify", "--strict", applet]);
}

export function diffMacApplets(original: string, target: string) {
  return execFile("/usr/bin/diff", ["-qr", "--no-dereference", original, target]);
}

// Finder and the Dock keep a reference to an existing applet. Replace it in place.
const replaceApplet = `use framework "Foundation"
on run argv
  set src to current application's NSURL's fileURLWithPath:(item 1 of argv)
  set dst to current application's NSURL's fileURLWithPath:(item 2 of argv)
  set manager to current application's NSFileManager's defaultManager()
  set {ok, changed, why} to manager's replaceItemAtURL:dst withItemAtURL:src backupItemName:(missing value) options:0 resultingItemURL:(reference) |error|:(reference)
  if not ok then error (why's localizedDescription() as text)
end run`;

export function replaceMacApplet(applet: string, target: string) {
  return execFile("/usr/bin/osascript", ["-e", replaceApplet, applet, target]);
}
