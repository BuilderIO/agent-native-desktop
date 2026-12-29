// oxlint-disable effecttsgo/node-builtin-import -- Launch the profile-built macOS bundle.
// oxlint-disable effecttsgo/global-timers -- Wait for LaunchServices to start the process.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { msg } from "gt-i18n";
import type { AppFlowyRunner } from "./AppFlowyApp.ts";
import { createNativeProcess, nativeBundle, nativeExecutable } from "./NativeSourceApp.ts";

const genOffice = editorSourceById("genoffice")!.macApp!;

export function createGenOfficeApp(root: string, runner: Pick<AppFlowyRunner, "execFile">) {
  const app = createNativeProcess(genOffice, root, runner);
  async function launch(dist: string) {
    const { m } = await import("../i18n/messages.ts");
    if (app.starting()) throw new Error(m(msg("GenOffice is already opening.")));
    const started = app.start();
    try {
      const bundle = NodePath.join(dist, nativeBundle(genOffice));
      const binary = NodePath.join(dist, nativeExecutable(genOffice));
      const running = await app.running();
      if (!running) {
        await runner.execFile("/usr/bin/codesign", [
          "--verify",
          "--deep",
          "--strict",
          "-R",
          '=identifier "' + genOffice.bundleId + '"',
          bundle,
        ]);
      }
      // LaunchServices starts it as its own app, so macOS asks for files in its name, not Desktop's.
      await runner.execFile("/usr/bin/open", ["-a", bundle]);
      if (running) return running;
      for (let attempt = 0; attempt < 80; attempt++) {
        const { stdout } = await runner.execFile("/bin/ps", ["-axo", "pid=,comm="]);
        const line = stdout.split("\n").find((line) => line.trim().endsWith(" " + binary));
        if (line) {
          const pid = Number.parseInt(line, 10);
          await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
          await app.started(pid);
          return pid;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error(m(msg("GenOffice did not start.")));
    } finally {
      started();
    }
  }
  return { launch, requireClosed: app.requireClosed, running: app.running };
}
