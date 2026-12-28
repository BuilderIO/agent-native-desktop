// oxlint-disable effecttsgo/node-builtin-import -- Build, publish and track a profile-local macOS bundle.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { NativeApp } from "@agent-native/shell/editorSources";
import { msg } from "gt-i18n";
import { ReviewedError } from "./ReviewedFailure.ts";
import type { AppFlowyRunner } from "./AppFlowyApp.ts";

export const nativeBundle = (app: NativeApp) => app.executable + ".app";
export const nativeExecutable = (app: NativeApp) =>
  `${nativeBundle(app)}/Contents/MacOS/${app.executable}`;

/** A per-profile name, so two Desktop profiles never share one Keychain entry. */
export function nativeService(app: NativeApp, profile: string) {
  return (
    app.bundleId + "." + NodeCrypto.hash("sha256", NodePath.resolve(profile)).slice(0, 32)
  );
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
  const template = await NodeFSP.readFile(
    NodePath.join(workspace, app.infoPlist.template),
    "utf8",
  );
  // This private edition does not register as a system handler for files or links.
  const plist = template
    .replace(app.infoPlist.handlers, "")
    .replace(app.infoPlist.upstreamBundleId, app.bundleId)
    .replaceAll("@VERSION@", version)
    .replaceAll("@SHORT_VERSION@", version)
    .replaceAll("@BUILD_SHA@", revision);
  if (!plist.includes(app.bundleId) || /CFBundle(URL|Document)Types/.test(plist))
    throw new Error(`Unexpected ${app.name} bundle identifier.`);
  await NodeFSP.mkdir(NodePath.dirname(executable), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(contents, "Resources"));
  await NodeFSP.copyFile(NodePath.join(target, app.build.binary), executable);
  await NodeFSP.chmod(executable, 0o755);
  await NodeFSP.copyFile(
    NodePath.join(workspace, app.icon.from),
    NodePath.join(contents, "Resources", app.icon.to),
  );
  await NodeFSP.writeFile(NodePath.join(contents, "Info.plist"), plist);
  await exec("/usr/bin/plutil", ["-lint", NodePath.join(contents, "Info.plist")]);
  await exec("/usr/bin/codesign", [
    "--force",
    "--sign",
    "-",
    "--identifier",
    app.bundleId,
    bundle,
  ]);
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
      await NodeFSP.rm(NodePath.join(dir, entry.name), { recursive: true, force: true });
  }
  const stage = await NodeFSP.mkdtemp(NodePath.join(dir, ".publish-"));
  const next = NodePath.join(stage, "new");
  const old = NodePath.join(stage, "old");
  let moved = false;
  try {
    if (candidate) {
      await NodeFSP.cp(NodePath.join(candidate.dist, nativeBundle(app), "Contents"), next, {
        recursive: true,
      });
      const binary = await NodeFSP.readFile(NodePath.join(next, "MacOS", app.executable));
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
      if (candidate) await NodeFSP.rm(contents, { recursive: true, force: true });
      if (moved) await NodeFSP.rename(old, contents);
      throw error;
    }
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true }).catch(() => undefined);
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
