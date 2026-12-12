import * as Esbuild from "esbuild";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as Schema from "effect/Schema";

export class PreviewFailure extends Schema.TaggedError<
  PreviewFailure,
  { readonly brand: unique symbol }
>()("PreviewFailure", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export const productName = "Agent Native Launcher";
export const appId = "com.agentnative.launcher.preview";

// Reuse boot's profile validation, environment scrub, mock keychain and loopback rules.
// A normal Finder launch must never enter the daily branch or open the proof inspector.
export const previewBoot = Effect.fn("launcher.previewBoot")(function* () {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const src = yield* path.fromFileUrl(new URL("../../apps/desktop/src/", import.meta.url));
  const boot = yield* fs.readFileString(path.join(src, "boot.ts"));
  const smoke = 'if (desktopSmoke) {\n  const electronApp = require("electron").app;';
  const harness =
    '} else if (isolated) {\n  require("../../../agent-native/proof/mainHarness.ts").installMainHarness();';
  if (boot.split(smoke).length !== 2 || boot.split(harness).length !== 2)
    return yield* new PreviewFailure({
      message: "Desktop boot changed. Review the launcher isolation path.",
    });

  const contents = `
    if (!process.argv.includes("--agent-native-desktop-smoke")) {
      if (process.argv.some(arg => arg.startsWith("--agent-native-proof-") && arg !== "--agent-native-proof-no-shortcut"))
        throw new Error("Launcher owns its proof profile");
      process.argv.push("--agent-native-proof-profile=launcher-preview");
    }
    ${boot.replace(harness, "").replace(
      smoke,
      `
    if (!isolated || proofUpdate || process.env.AGENT_NATIVE_ISOLATED !== "1" || !process.env.AGENT_NATIVE_PROFILE_ROOT)
      throw new Error("Launcher requires an isolated profile");
    {
      const { app: electronApp, globalShortcut } = require("electron");
      process.env.AGENT_NATIVE_LAUNCHER = "1";
      process.env.HOME = process.env.AGENT_NATIVE_PROFILE_ROOT;
      process.env.PATH = desktopSmoke ? "/usr/bin:/bin:/usr/sbin:/sbin" : "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
      const appData = path.join(process.env.HOME, "Library", "Application Support");
      const userData = path.join(appData, "agent-native-desktop");
      fs.mkdirSync(userData, { recursive: true, mode: 0o700 });
      electronApp.setPath("appData", appData);
      electronApp.setPath("userData", userData);
      electronApp.setPath("sessionData", userData);
      electronApp.on("browser-window-created", () => electronApp.setName("${productName}"));
      globalShortcut.register = () => false;
      globalShortcut.registerAll = () => {};
      electronApp.setAsDefaultProtocolClient = () => false;
      electronApp.setLoginItemSettings = () => {};
    }
    if (desktopSmoke) {
      const electronApp = require("electron").app;
    `,
    )}
  `;
  const result = yield* Effect.tryPromise({
    try: () =>
      Esbuild.build({
        stdin: { contents, sourcefile: "launcher-boot.ts", resolveDir: src, loader: "ts" },
        external: ["electron", "./compileCache.cjs", "./main.cjs"],
        platform: "node",
        format: "cjs",
        bundle: true,
        write: false,
      }),
    catch: (cause) => new PreviewFailure({ message: "Could not compile preview boot.", cause }),
  });
  return result.outputFiles[0]!.text;
});
