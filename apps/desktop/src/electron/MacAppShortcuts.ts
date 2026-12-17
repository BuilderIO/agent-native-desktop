// @effect-diagnostics nodeBuiltinImport:off -- A Mac app shortcut is a small applet compiled in the account's Applications folder.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { appShortcutArgument, readEditorShortcutHref } from "@t3tools/shared/appShortcutLink";
import { launcherHome } from "./T3Shortcut.ts";

const suffix = " (Agent Native)";
const maxIcon = 512 * 1024;

export interface MacAppSpec {
  /** The app's display name. The Dock shows it followed by "(Agent Native)" so it never collides with a real app. */
  readonly name: string;
  /** The installed app's URL. The shortcut asks Agent-Native to open the app at this URL. */
  readonly url: string;
  /** Optional `data:image/png|svg+xml;base64` icon. Anything else gets a lettered tile. */
  readonly icon?: string | undefined;
}

export type MacAppStatus = { readonly supported: boolean; readonly installed: boolean };

const execFile = (file: string, args: readonly string[]) =>
  NodeUtil.promisify(NodeChildProcess.execFile)(file, args);

/** A display name made safe for a file name; the same name always maps to the same applet. */
export function macAppBundleName(name: string): string {
  const clean = name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9 ._()-]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(0, 24)
    .trim();
  return `${clean || "App"}${suffix}.app`;
}

function webUrl(url: string) {
  if (readEditorShortcutHref(url) !== null) return url;
  const parsed = URL.parse(url);
  if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username)
    throw new Error("Choose an app with a web address.");
  return parsed.href;
}

/** The whole behavior of the applet: relaunch Agent-Native (a running copy takes the request) with the app URL or local app ID. */
export function macAppScript(launcher: string, url: string): string {
  return [
    `set appPath to ${JSON.stringify(launcher)}`,
    `do shell script "/usr/bin/open -n " & quoted form of appPath & " --args " & quoted form of ${JSON.stringify(appShortcutArgument(url))}`,
  ].join("\n");
}

/** A script we generate always has this shape, so anything else at the path is the person's. */
const ours = (script: string) =>
  /^set appPath to ".*"\ndo shell script "\/usr\/bin\/open -n " & quoted form of appPath & " --args " & quoted form of "--launcher-open-app=/.test(
    script,
  );

const escapeXml = (value: string) =>
  value.replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`);

export function macAppIconSvg(name: string, seed: string): string {
  const hue = NodeCrypto.createHash("sha256").update(seed).digest().readUInt16BE(0) % 360;
  const letter = escapeXml((Array.from(name.trim())[0] ?? "A").toUpperCase());
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><rect x="100" y="100" width="824" height="824" rx="184" fill="hsl(${hue} 55% 46%)"/><text x="512" y="512" dy=".35em" text-anchor="middle" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-weight="700" font-size="460" fill="#fff">${letter}</text></svg>`;
}

function iconBytes(spec: MacAppSpec): { ext: "png" | "svg"; data: Buffer } {
  const match = /^data:image\/(png|svg\+xml);base64,([A-Za-z0-9+/=]+)$/.exec(spec.icon ?? "");
  if (match?.[2] && match[2].length <= maxIcon * 1.4) {
    const data = Buffer.from(match[2], "base64");
    if (data.length <= maxIcon) return { ext: match[1] === "png" ? "png" : "svg", data };
  }
  return { ext: "svg", data: Buffer.from(macAppIconSvg(spec.name, spec.url)) };
}

async function addIcon(stage: string, applet: string, spec: MacAppSpec) {
  const iconset = NodePath.join(stage, "App.iconset");
  const contents = NodePath.join(applet, "Contents");
  const plist = NodePath.join(contents, "Info.plist");
  const png = NodePath.join(iconset, "icon_512x512@2x.png");
  await NodeFSP.mkdir(iconset);
  const { ext, data } = iconBytes(spec);
  const source = NodePath.join(stage, `icon.${ext}`);
  await NodeFSP.writeFile(source, data);
  const render = (file: string) =>
    execFile("/usr/bin/sips", ["-s", "format", "png", "-z", "1024", "1024", file, "--out", png]);
  await render(source).catch(async () => {
    // A broken custom icon must not block the install.
    const fallback = NodePath.join(stage, "fallback.svg");
    await NodeFSP.writeFile(fallback, macAppIconSvg(spec.name, spec.url));
    await render(fallback);
  });
  await execFile("/usr/bin/iconutil", [
    "-c",
    "icns",
    iconset,
    "-o",
    NodePath.join(contents, "Resources", "App.icns"),
  ]);
  // Newer macOS versions prefer the stock applet in Assets.car over CFBundleIconFile.
  for (const key of ["CFBundleIconFile", "CFBundleIconName"])
    await execFile("/usr/bin/plutil", ["-replace", key, "-string", "App", plist]);
  for (const key of ["CFBundleName", "CFBundleDisplayName"])
    await execFile("/usr/bin/plutil", [
      "-replace",
      key,
      "-string",
      NodePath.basename(macAppBundleName(spec.name), ".app"),
      plist,
    ]);
  await execFile("/usr/bin/codesign", ["--force", "--sign", "-", applet]);
}

// Finder and the Dock keep a reference to an existing applet, so replace it in place instead of unlinking.
const replaceApplet = `use framework "Foundation"
on run argv
  set src to current application's NSURL's fileURLWithPath:(item 1 of argv)
  set dst to current application's NSURL's fileURLWithPath:(item 2 of argv)
  set manager to current application's NSFileManager's defaultManager()
  set {ok, changed, why} to manager's replaceItemAtURL:dst withItemAtURL:src backupItemName:(missing value) options:0 resultingItemURL:(reference) |error|:(reference)
  if not ok then error (why's localizedDescription() as text)
end run`;

async function inspect(
  target: string,
): Promise<{ state: "missing" | "ours" | "other"; script: string }> {
  const entry = await NodeFSP.lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!entry) return { state: "missing", script: "" };
  if (!entry.isDirectory()) return { state: "other", script: "" };
  const script = await execFile("/usr/bin/osadecompile", [target]).then(
    (result) => result.stdout.trim(),
    () => "",
  );
  return { state: ours(script) ? "ours" : "other", script };
}

// Requests for the same account never compile into the same folder at once.
let queue: Promise<unknown> = Promise.resolve();
function serially<A>(run: () => Promise<A>): Promise<A> {
  const next = queue.then(run);
  queue = next.catch(() => {});
  return next;
}

function place(name: string) {
  const home = launcherHome();
  if (!home) return undefined;
  const folder = NodePath.join(home, "Applications");
  return { folder, target: NodePath.join(folder, macAppBundleName(name)) };
}

/** Installed means our applet for this very app; another app with the same name does not count. */
export function macAppStatus(name: string, url: string): Promise<MacAppStatus> {
  return serially(async () => {
    const where = place(name);
    if (!where) return { supported: false, installed: false };
    const { state, script } = await inspect(where.target);
    return {
      supported: true,
      installed:
        state === "ours" && script.includes(JSON.stringify(appShortcutArgument(webUrl(url)))),
    };
  });
}

export function installMacApp(spec: MacAppSpec): Promise<MacAppStatus> {
  return serially(async () => {
    const url = webUrl(spec.url);
    const where = place(spec.name);
    if (!where) throw new Error("Mac app shortcuts are only available in the installed Mac app.");
    const { state } = await inspect(where.target);
    if (state === "other") throw new Error(`A different item already exists at ${where.target}.`);
    await NodeFSP.mkdir(where.folder, { recursive: true });
    const launcher = NodePath.resolve(process.execPath, "../../..");
    await using stage = await NodeFSP.mkdtempDisposable(
      NodePath.join(where.folder, ".agent-native-app-"),
    );
    const applet = NodePath.join(stage.path, NodePath.basename(where.target));
    await execFile("/usr/bin/osacompile", ["-o", applet, "-e", macAppScript(launcher, url)]);
    await addIcon(stage.path, applet, { ...spec, url });
    await execFile("/usr/bin/codesign", ["--verify", "--strict", applet]);
    if (state === "ours") {
      await execFile("/usr/bin/osascript", ["-e", replaceApplet, applet, where.target]);
    } else {
      if ((await inspect(where.target)).state !== "missing")
        throw new Error("The installation changed. Try again.");
      await NodeFSP.rename(applet, where.target);
    }
    return { supported: true, installed: true };
  });
}

export function removeMacApp(name: string): Promise<MacAppStatus> {
  return serially(async () => {
    const where = place(name);
    if (!where) return { supported: false, installed: false };
    const { state } = await inspect(where.target);
    if (state === "other")
      throw new Error(
        `The item at ${where.target} is not an Agent Native shortcut, so it was left alone.`,
      );
    if (state === "ours") await NodeFSP.rm(where.target, { recursive: true });
    return { supported: true, installed: false };
  });
}
