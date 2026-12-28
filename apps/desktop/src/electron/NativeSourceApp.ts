// oxlint-disable effecttsgo/node-builtin-import -- Build, publish and track a profile-local macOS bundle.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import { disk } from "./EditionFs.ts";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { NativeApp } from "@agent-native/shell/editorSources";
import { msg } from "gt-i18n";
import { ReviewedError } from "./ReviewedFailure.ts";
import type { AppFlowyRunner } from "./AppFlowyApp.ts";

export const nativeBundle = (app: NativeApp) => app.executable + ".app";
export const nativeExecutable = (app: NativeApp) =>
  `${nativeBundle(app)}/Contents/MacOS/${app.executable}`;

/** A per-profile name, so two Desktop profiles never share one Keychain entry. */
/** The bundle file whose hash says which build is published. */
export const nativeIdentity = (app: NativeApp) =>
  app.identity ? `${nativeBundle(app)}/Contents/${app.identity}` : nativeExecutable(app);

export function nativeService(app: NativeApp, profile: string) {
  return app.bundleId + "." + NodeCrypto.hash("sha256", NodePath.resolve(profile)).slice(0, 32);
}

export async function bundleNativeApp(
  app: NativeApp,
  workspace: string,
  target: string,
  dist: string,
  version: string,
  revision: string,
  exec: AppFlowyRunner["execFile"],
) {
  const bundle = NodePath.join(dist, nativeBundle(app));
  const contents = NodePath.join(bundle, "Contents");
  const executable = NodePath.join(dist, nativeExecutable(app));
  const { infoPlist, icon, build } = app;
  if (build.tool !== "cargo" || !infoPlist || !icon)
    throw new Error(`${app.name} is not a Cargo app.`);
  const template = await NodeFSP.readFile(NodePath.join(workspace, infoPlist.template), "utf8");
  // This private edition does not register as a system handler for files or links.
  const plist = template
    .replace(infoPlist.handlers, "")
    .replace(infoPlist.upstreamBundleId, app.bundleId)
    .replaceAll("@VERSION@", version)
    .replaceAll("@SHORT_VERSION@", version)
    .replaceAll("@BUILD_SHA@", revision);
  if (!plist.includes(app.bundleId) || /CFBundle(URL|Document)Types/.test(plist))
    throw new Error(`Unexpected ${app.name} bundle identifier.`);
  await NodeFSP.mkdir(NodePath.dirname(executable), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(contents, "Resources"));
  await NodeFSP.copyFile(NodePath.join(target, build.binary), executable);
  await NodeFSP.chmod(executable, 0o755);
  await NodeFSP.copyFile(
    NodePath.join(workspace, icon.from),
    NodePath.join(contents, "Resources", icon.to),
  );
  await NodeFSP.writeFile(NodePath.join(contents, "Info.plist"), plist);
  await exec("/usr/bin/plutil", ["-lint", NodePath.join(contents, "Info.plist")]);
  await exec("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", app.bundleId, bundle]);
  await exec("/usr/bin/codesign", ["--verify", "--strict", "--deep", bundle]);
}

/** Installs, builds and packages an Electron source checkout into `dist`. */
export async function buildElectronApp(
  app: NativeApp,
  workspace: string,
  dist: string,
  run: (cwd: string, program: "npm" | "node", args: string[]) => Promise<unknown>,
  exec: AppFlowyRunner["execFile"],
) {
  const { build } = app;
  if (build.tool !== "electron") throw new Error(`${app.name} is not an Electron app.`);
  const lock = await NodeFSP.readFile(NodePath.join(workspace, "package-lock.json"));
  const stamp = NodePath.join(workspace, "node_modules", ".agent-native-installed");
  const installed = NodeCrypto.hash("sha256", lock);
  // Mods cannot edit the lockfile, so a finished install is reused until the source changes.
  if ((await NodeFSP.readFile(stamp, "utf8").catch(() => "")) !== installed) {
    await run(workspace, "npm", ["ci", "--no-audit", "--no-fund"]);
    await NodeFSP.writeFile(stamp, installed);
  }
  for (const script of build.scripts) await run(workspace, "npm", ["run", script]);
  const output = NodePath.join(dist, "package");
  const arch = HostProcess.Architecture.defaultValue() === "x64" ? "x64" : "arm64";
  await run(NodePath.join(workspace, build.app), "node", [
    NodePath.join(workspace, "node_modules/electron-builder/cli.js"),
    "--mac",
    "dir",
    "--" + arch,
    "--publish",
    "never",
    `-c.appId=${app.bundleId}`,
    `-c.productName=${app.executable}`,
    `-c.extraMetadata.productName=${app.executable}`,
    `-c.directories.output=${output}`,
    "-c.publish=null",
    "-c.mac.notarize=false",
    "-c.mac.identity=-",
    "-c.mac.hardenedRuntime=false",
  ]);
  const bundle = NodePath.join(dist, nativeBundle(app));
  await NodeFSP.rename(
    NodePath.join(output, arch === "x64" ? "mac" : "mac-arm64", nativeBundle(app)),
    bundle,
  );
  await disk.rm(output, { recursive: true, force: true });
  await NodeFSP.writeFile(NodePath.join(dist, nativeIdentity(app)), NodeCrypto.randomUUID());
  await exec("/usr/bin/codesign", ["--force", "--sign", "-", "--identifier", app.bundleId, bundle]);
  await exec("/usr/bin/codesign", ["--verify", "--strict", "--deep", bundle]);
}

// The Dock keeps this directory across publishes. Replace only its signed Contents,
// and keep the previous one until the edition receipt has committed.
export async function publishNativeApp(
  app: NativeApp,
  dir: string,
  candidate: { dist: string; hash: string | undefined } | undefined,
  requireClosed: () => Promise<void> | undefined,
  commit: () => Promise<void>,
) {
  const bundle = NodePath.join(dir, nativeBundle(app));
  const contents = NodePath.join(bundle, "Contents");
  // Publishes and repairs share the edition queue. Only abandoned stages remain here.
  for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && /^\.publish-[a-zA-Z0-9]{6}$/.test(entry.name))
      await disk.rm(NodePath.join(dir, entry.name), { recursive: true, force: true });
  }
  const stage = await NodeFSP.mkdtemp(NodePath.join(dir, ".publish-"));
  const next = NodePath.join(stage, "new");
  const old = NodePath.join(stage, "old");
  let moved = false;
  try {
    if (candidate) {
      await disk.cp(NodePath.join(candidate.dist, nativeBundle(app), "Contents"), next, {
        recursive: true,
        // Framework links stay relative; a rewritten link would break the signature.
        verbatimSymlinks: true,
      });
      const binary = await NodeFSP.readFile(
        NodePath.join(next, app.identity ?? NodePath.join("MacOS", app.executable)),
      );
      if (NodeCrypto.hash("sha256", binary) !== candidate.hash)
        throw new Error(`The staged ${app.name} executable has changed.`);
      await NodeFSP.mkdir(bundle, { recursive: true });
      if (!(await NodeFSP.lstat(bundle)).isDirectory())
        throw new Error(`Invalid ${app.name} bundle.`);
    }
    // The Dock can launch the old copy while the new one is being staged.
    await requireClosed();
    try {
      await NodeFSP.rename(contents, old);
      moved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      if (candidate) await NodeFSP.rename(next, contents);
      await commit();
    } catch (error) {
      if (candidate) await disk.rm(contents, { recursive: true, force: true });
      if (moved) await NodeFSP.rename(old, contents);
      throw error;
    }
  } finally {
    await disk.rm(stage, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Tracks the one running copy of a native app, so nothing replaces it while it is open. */
export function createNativeProcess(
  app: NativeApp,
  root: string,
  runner: Pick<AppFlowyRunner, "execFile">,
) {
  const pidFile = NodePath.join(root, "running");
  let starting = false;
  async function running() {
    const pid = Number(await NodeFSP.readFile(pidFile, "utf8").catch(() => ""));
    if (!Number.isSafeInteger(pid) || pid <= 0) return;
    const result = await runner
      .execFile("/bin/ps", ["-p", String(pid), "-o", "comm="])
      .catch(() => undefined);
    if (result && NodePath.basename(result.stdout.trim()) === app.executable) return pid;
  }
  async function requireClosed() {
    const { m } = await import("../i18n/messages.ts");
    if (starting || (await running()))
      throw new ReviewedError(
        "mailcraft-running",
        m(msg`Quit ${{ app: app.name }} first so it can save your work.`),
      );
  }
  return {
    running,
    requireClosed,
    starting: () => starting,
    /** Holds publishes off while the app is opening. Call the result when done. */
    start() {
      starting = true;
      return () => {
        starting = false;
      };
    },
    started: (pid: number) => NodeFSP.writeFile(pidFile, String(pid), { mode: 0o600 }),
  };
}
