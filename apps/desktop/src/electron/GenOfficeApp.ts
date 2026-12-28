// oxlint-disable effecttsgo/node-builtin-import -- Launch the profile-built macOS bundle.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { msg } from "gt-i18n";
import type { AppFlowyRunner } from "./AppFlowyApp.ts";
import { createNativeProcess, nativeBundle, nativeExecutable } from "./NativeSourceApp.ts";

const genOffice = editorSourceById("genoffice")!.macApp!;

export function createGenOfficeApp(
  root: string,
  runner: Pick<AppFlowyRunner, "execFile" | "spawn">,
) {
  const app = createNativeProcess(genOffice, root, runner);
  async function launch(dist: string) {
    const { m } = await import("../i18n/messages.ts");
    if (app.starting()) throw new Error(m(msg("GenOffice is already opening.")));
    const started = app.start();
    try {
      const bundle = NodePath.join(dist, nativeBundle(genOffice));
      const pid = await app.running();
      if (pid) {
        await runner.execFile("/usr/bin/open", ["-a", bundle]);
        return pid;
      }
      await runner.execFile("/usr/bin/codesign", [
        "--verify",
        "--deep",
        "--strict",
        "-R",
        '=identifier "' + genOffice.bundleId + '"',
        bundle,
      ]);
      await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
      // The app keeps its data under its own name, apart from the maker's GenOffice.
      const child = await runner.spawn(NodePath.join(dist, nativeExecutable(genOffice)), [], {
        HOME: process.env.HOME,
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      });
      if (!child.pid) throw new Error(m(msg("GenOffice did not start.")));
      await app.started(child.pid);
      return child.pid;
    } finally {
      started();
    }
  }
  return { launch, requireClosed: app.requireClosed, running: app.running };
}
