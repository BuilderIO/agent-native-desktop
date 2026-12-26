#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import Plist from "plist";
import root from "../../package.json" with { type: "json" };
import desktop from "../../apps/desktop/package.json" with { type: "json" };
import server from "../../apps/server/package.json" with { type: "json" };
import {
  createStagePatchedDependencies,
  createStageWorkspaceConfig,
  DESKTOP_FILE_EXCLUSIONS,
  readWorkspaceConfig,
  resolveDesktopRuntimeDependencies,
  resolveMacFileExclusions,
  resolveMergedStageDependencies,
  resolvePackageManagerUserAgent,
  STAGE_INSTALL_ARGS,
  validateMacPackagedPayload,
} from "../build-desktop-artifact.ts";
import { resolveCatalogDependencies } from "../lib/resolve-catalog.ts";
import { syncDesktopWebClient } from "../lib/desktop-web-client.ts";
import { resolveTaggedSourceVersion } from "../lib/tagged-source-version.ts";
import { appId, previewBoot, productName, PreviewFailure } from "./boot.ts";

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const target = { platform: "mac", arch: "arm64" } as const;
export const previewPackage = Effect.fn("launcher.previewPackage")(function* (
  repo: string,
  output: string,
) {
  const {
    catalog = {},
    allowBuilds,
    overrides = {},
    patchedDependencies = {},
  } = yield* readWorkspaceConfig();
  const dependencies = resolveMergedStageDependencies({
    ...target,
    serverDependencies: resolveCatalogDependencies(server.dependencies, catalog, "apps/server"),
    desktopDependencies: resolveDesktopRuntimeDependencies(desktop.dependencies, catalog),
    fffNodeVersion: server.dependencies["@ff-labs/fff-node"],
  });
  const workspace = createStageWorkspaceConfig({
    ...target,
    allowBuilds: allowBuilds ?? {},
    overrides: resolveCatalogDependencies(overrides, catalog, "apps/desktop"),
    patchedDependencies: createStagePatchedDependencies(patchedDependencies, dependencies),
  });
  const manifest = {
    name: "agent-native-launcher-preview",
    author: "Builder.io",
    description: "Internal Agent Native Launcher preview for Apple silicon.",
    productName,
    version: resolveTaggedSourceVersion(repo, server.version),
    private: true,
    packageManager: root.packageManager,
    main: "apps/desktop/dist-electron/launcher.cjs",
    dependencies,
    devDependencies: { electron: desktop.dependencies.electron },
    build: {
      appId,
      productName,
      directories: { output },
      files: ["apps/**/*", ...DESKTOP_FILE_EXCLUSIONS, ...resolveMacFileExclusions("arm64")],
      asarUnpack: ["**/node_modules/@transcribe-cpp/**/*.{dylib,so,so.*}"],
      npmRebuild: false,
      publish: null,
      mac: {
        target: ["dir"],
        icon: "apps/desktop/prod-resources/icon.icns",
        // electron-builder looks up even "-" in the login keychain. Ad hoc sign the new app directly.
        identity: null,
        hardenedRuntime: false,
        notarize: false,
      },
    },
  };
  return { manifest, workspace: { ...workspace, nodeLinker: "hoisted" } };
});

export const build = Effect.fn("launcher.build")(function* (input: {
  outputDir: string;
  skipBuild: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const repo = yield* path.fromFileUrl(new URL("../../", import.meta.url));
  const requested = path.resolve(input.outputDir);
  const output = path.join(yield* fs.realPath(path.dirname(requested)), path.basename(requested));
  if ((yield* HostProcess.Platform) !== "darwin" || (yield* HostProcess.Architecture) !== "arm64")
    return yield* new PreviewFailure({ message: "This preview targets Apple silicon Macs." });
  if (
    !path.isAbsolute(input.outputDir) ||
    /\/(?:Applications|[^/]+\.app)(?:\/|$)/i.test(output) ||
    (yield* fs.exists(output))
  )
    return yield* new PreviewFailure({
      message: "Use a fresh absolute output directory outside /Applications.",
    });
  const { manifest, workspace } = yield* previewPackage(repo, output);
  const boot = yield* previewBoot();
  const packageJson = yield* encode(manifest);
  const { PATH, HOME, TMPDIR, LANG } = yield* HostProcess.Environment;
  const env = {
    PATH: path.join(repo, "node_modules/.bin") + ":" + PATH,
    HOME,
    TMPDIR,
    LANG,
    VITE_AGENT_NATIVE_LAUNCHER: "1",
    AGENT_NATIVE_LAUNCHER: "1",
    VP_REMOTE_CACHE: "off",
    CSC_IDENTITY_AUTO_DISCOVERY: "false",
    npm_config_user_agent: resolvePackageManagerUserAgent(root.packageManager),
  };
  const run = Effect.fn("launcher.run")(function* (
    cwd: string,
    exe: string,
    args: readonly string[],
  ) {
    const child = yield* spawner.spawn(
      ChildProcess.make(exe, args, { cwd, env, stdout: "inherit", stderr: "inherit" }),
    );
    const status = Number(yield* child.exitCode);
    if (status !== 0)
      return yield* new PreviewFailure({ message: `${exe} exited with code ${status}` });
  });
  const stage = yield* fs.makeTempDirectoryScoped({ prefix: "an-launcher-" });
  const vp = path.join(repo, "node_modules/.bin/vp");
  const dist = path.join(stage, "apps/desktop/dist-electron");
  const prod = path.join(stage, "apps/desktop/prod-resources");
  const serverDist = path.join(stage, "apps/server/dist");
  yield* fs.makeDirectory(output, { recursive: false });
  if (!input.skipBuild) yield* run(repo, vp, ["run", "build:desktop:bundle"]);
  yield* fs.makeDirectory(prod, { recursive: true });
  yield* fs.makeDirectory(path.dirname(serverDist), { recursive: true });
  yield* Effect.all(
    [
      fs.copy(path.join(repo, "apps/desktop/dist-electron"), dist),
      fs.copy(path.join(repo, "apps/server/dist"), serverDist),
      fs.copyFile(
        path.join(repo, "agent-native/brand/assets/icon.icns"),
        path.join(prod, "icon.icns"),
      ),
      fs.copyFile(
        path.join(repo, "agent-native/brand/assets/favicon.png"),
        path.join(prod, "icon.png"),
      ),
      fs.writeFileString(path.join(stage, "package.json"), packageJson),
      fs.writeFileString(path.join(stage, "pnpm-workspace.yaml"), yield* encode(workspace)),
    ],
    { concurrency: "unbounded" },
  );
  yield* Effect.tryPromise({
    try: () =>
      syncDesktopWebClient(path.join(repo, "apps/web/dist"), path.join(serverDist, "client")),
    catch: (cause) => new PreviewFailure({ message: "Could not stage web client.", cause }),
  });
  // The standard transform also restores production URL handlers. Only keep its payload changes.
  yield* run(repo, "node", ["agent-native/brand/transform.ts", stage]);
  yield* fs.writeFileString(path.join(stage, "package.json"), packageJson);
  yield* fs.writeFileString(path.join(dist, "launcher.cjs"), boot);
  yield* fs.copy(path.join(repo, "patches"), path.join(stage, "patches"));
  yield* run(stage, vp, [...STAGE_INSTALL_ARGS, "--prefer-offline"]);
  yield* run(repo, path.join(repo, "apps/desktop/node_modules/.bin/electron-builder"), [
    "--projectDir",
    stage,
    "--mac",
    "dir",
    "--arm64",
    "--publish",
    "never",
  ]);
  const app = path.join(output, "mac-arm64", productName + ".app");
  const info = Plist.parse(yield* fs.readFileString(path.join(app, "Contents/Info.plist")));
  if (
    typeof info !== "object" ||
    !info ||
    !("CFBundleIdentifier" in info) ||
    info.CFBundleIdentifier !== appId ||
    "CFBundleURLTypes" in info ||
    "CFBundleDocumentTypes" in info ||
    (yield* fs.exists(path.join(app, "Contents/Resources/app-update.yml")))
  )
    return yield* new PreviewFailure({
      message: "Preview identity, handler or update-feed check failed.",
    });
  yield* run(repo, "/usr/bin/codesign", [
    "--force",
    "--deep",
    "--sign",
    "-",
    "--timestamp=none",
    app,
  ]);
  yield* run(repo, "/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  yield* validateMacPackagedPayload({ stageDistDir: output });
  yield* Effect.log(`Verified launcher package: ${app}`);
}, Effect.scoped);

const command = Command.make(
  "build-launcher-preview",
  {
    outputDir: Flag.String("output-dir").pipe(
      Flag.withDescription(
        "New absolute directory with an existing parent, outside /Applications.",
      ),
    ),
    skipBuild: Flag.Boolean("skip-build").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Use fresh desktop, web and server bundles built with VITE_AGENT_NATIVE_LAUNCHER=1.",
      ),
    ),
  },
  build,
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
