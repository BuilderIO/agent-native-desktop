// oxlint-disable effecttsgo/node-builtin-import -- A Mac app shortcut is a small applet compiled in the account's Applications folder.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { appShortcutArgument, readEditorShortcutHref } from "@t3tools/shared/appShortcutLink";
import {
  compileMacApplet,
  readMacAppletScript,
  replaceMacApplet,
  verifyMacApplet,
} from "./MacAppletCompiler.ts";
import { pinDockTile } from "./MacDock.ts";
import { isT3Standalone } from "./T3Standalone.ts";
import { launcherHome, standaloneAppPath } from "./T3Shortcut.ts";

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

async function inspect(
  target: string,
): Promise<{ state: "missing" | "ours" | "other"; script: string }> {
  const entry = await NodeFSP.lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!entry) return { state: "missing", script: "" };
  if (!entry.isDirectory()) return { state: "other", script: "" };
  const script = await readMacAppletScript(target).catch(() => "");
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
  return serially(() => installApplet(spec));
}

async function installApplet(spec: MacAppSpec) {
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
  await compileMacApplet(applet, macAppScript(launcher, url), {
    name: "App",
    source: () => {
      const { ext, data } = iconBytes({ ...spec, url });
      return { filename: `icon.${ext}`, data };
    },
    size: 1024,
    fallbackSvg: () => macAppIconSvg(spec.name, url),
    displayName: NodePath.basename(macAppBundleName(spec.name), ".app"),
  });
  if (state === "ours") {
    await replaceMacApplet(applet, where.target);
  } else {
    if ((await inspect(where.target)).state !== "missing")
      throw new Error("The installation changed. Try again.");
    await NodeFSP.rename(applet, where.target);
  }
  return { supported: true, installed: true };
}

// Launch via the Store id so Ghostty gets its isolated config and HUD even after a restart.
export function pinMacApp(id: string, spec?: MacAppSpec) {
  return serially(async () => {
    const home = launcherHome();
    if (!home || process.env.AGENT_NATIVE_PROFILE_ROOT || process.env.AGENT_NATIVE_ISOLATED === "1")
      throw new Error("Pinning requires the installed Mac app.");
    const folder = NodePath.join(home, "Applications");
    await NodeFSP.mkdir(folder, { recursive: true });
    if (!(await NodeFSP.lstat(folder)).isDirectory())
      throw new Error("Expected the account’s Applications folder.");

    let target: string;
    if (id === "t3") {
      target = standaloneAppPath();
      if (target !== NodePath.join(folder, "T3 (Custom).app") || !(await isT3Standalone(target)))
        throw new Error("Install T3 (Custom) with agent_native_manage_app, target mac_app, first.");
    } else {
      if (!spec || readEditorShortcutHref(spec.url) !== id)
        throw new Error("Choose an app in Apps & Mods.");
      target = NodePath.join(folder, macAppBundleName(spec.name));
      let current = await inspect(target);
      if (current.state === "missing") {
        await installApplet(spec);
        current = await inspect(target);
      }
      if (current.script !== macAppScript(NodePath.resolve(process.execPath, "../../.."), spec.url))
        throw new Error("A different app already uses this shortcut name.");
    }
    await verifyMacApplet(target);
    await pinDockTile(target);
    return { enabled: true };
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
