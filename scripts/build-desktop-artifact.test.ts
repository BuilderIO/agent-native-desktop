// oxlint-disable effecttsgo/node-builtin-import -- Tests use Node's glob matcher to verify electron-builder exclusions.
import { configureAdHocSigningEnvironment } from "./lib/local-mac-signing.ts";
import Plist from "plist";
import brandManifest from "../agent-native/brand/assets.manifest.json" with { type: "json" };
import { macCapturePermissions } from "./lib/mac-capture-permissions.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { createPackageWithOptions, extractFile } from "@electron/asar";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { fromYaml } from "@t3tools/shared/schemaYaml";
import { loadModAuthoringSkill } from "@t3tools/shared/modAuthoringSkill";

import {
  AGENT_DESKTOP_EXTRA_RESOURCE,
  AGENT_DESKTOP_PROD_RESOURCE_PATH,
  installAgentDesktopFromPackage,
} from "./lib/agent-desktop.ts";
import { BUILDER_RUNTIME_EXTRA_RESOURCE } from "./lib/builder-runtime.ts";
import agentDesktopVersion from "../apps/server/src/computerUse/agentDesktopVersion.json" with { type: "json" };
import thirdPartyLicenseConfig from "../third-party-licenses.config.json" with { type: "json" };
import {
  runCommand,
  buildDesktopBundles,
  bundleWindowsUndici,
  BundleNotSelfContainedError,
  BuildCommandFailedError,
  readWorkspaceConfig,
  createBuildConfig,
  DESKTOP_FILE_EXCLUSIONS,
  packWindowsServerAsar,
  pruneOnnxBindings,
  renderMacDeveloperIdEntitlements,
  renderMacPasskeyEntitlements,
  resolveMacFileExclusions,
  resolveMacWebAuthnEntitlements,
  resolveMacPasskeySigningConfiguration,
  resolveMergedStageDependencies,
  resolveBuildOptions,
  stageEditorResources,
  stageMacConnector,
  StagePackageMutationOutsideStageError,
  stageWindowsServerDist,
  stageWslRuntimeArchive,
  validateLinuxPackagedPayload,
  validateMacPackagedPayload,
  validateWindowsPackagedPayload,
  verifyPackagedBundleIsSelfContained,
  WindowsPackagedPayloadValidationError,
  stageCursorSdkPlatformPackages,
  WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT,
  WINDOWS_SERVER_ASAR_IGNORE_GLOBS,
  WINDOWS_SERVER_ASAR_RESOURCE,
  WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_NAME,
  WSL_RUNTIME_ARCHIVE_NAME,
  wslRuntimeArchiveStem,
} from "./build-desktop-artifact.ts";
import {
  ReleasePackageManifestError,
  releasePackageFiles,
} from "./update-release-package-versions.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";

// Keeps pnpm from auto-installing TypeScript, a types-only peer, into the app.

const makeLinuxCliArchiveFixture = Effect.fn("test.makeLinuxCliArchiveFixture")(function* (input: {
  readonly root: string;
  readonly stem: string;
  readonly extraMembers?: ReadonlyArray<string>;
  readonly omitMembers?: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const contentRoot = path.join(input.root, "content");
  const members = [
    `${input.stem}/t3`,
    `${input.stem}/client/index.html`,
    `${input.stem}/node_modules/node-pty/package.json`,
    `${input.stem}/node_modules/node-pty/build/Release/pty.node`,
    ...(input.extraMembers ?? []),
  ].filter((member) => !(input.omitMembers ?? []).includes(member));
  for (const member of members) {
    const memberPath = path.join(contentRoot, member);
    yield* fs.makeDirectory(path.dirname(memberPath), { recursive: true });
    yield* fs.writeFileString(memberPath, member);
  }
  const archiveName = `${input.stem}.tar.gz`;
  const tar = yield* spawner.spawn(
    // GNU tar reads a drive letter in an absolute archive path as a remote host.
    ChildProcess.make("tar", ["-czf", archiveName, "-C", contentRoot, "."], {
      cwd: input.root,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    }),
  );
  assert.equal(Number(yield* tar.exitCode), 0);
  return path.join(input.root, archiveName);
});

function mockProcess(exitCode: number, stdout = "") {
  const encodedStdout = new TextEncoder().encode(stdout);
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(exitCode)),
    exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(exitCode) }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: stdout ? Stream.make(encodedStdout) : Stream.empty,
    stderr: Stream.empty,
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });
}

const WINDOWS_PAYLOAD_FIXTURE_VERSION = "1.2.3";

const makeWindowsPayloadFixture = Effect.fn("test.makeWindowsPayloadFixture")(function* (input: {
  readonly copyUnpackedNatives: boolean;
  readonly serverEntrySource?: string;
  readonly wslRuntime?: "valid" | "loose-server-tree" | "missing-pty" | "bad-digest";
  readonly targetArch?: "x64" | "arm64";
  readonly ptyPrebuildArch?: "x64" | "arm64";
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempDir = yield* fs.makeTempDirectoryScoped({
    prefix: "t3-windows-payload-test-",
  });
  const sourceDir = path.join(tempDir, "server-source");
  const serverEntryPath = path.join(sourceDir, "apps/server/dist/bin.mjs");
  const nativePath = path.join(sourceDir, "node_modules/native/addon.node");
  yield* fs.makeDirectory(path.dirname(serverEntryPath), { recursive: true });
  yield* fs.makeDirectory(path.dirname(nativePath), { recursive: true });
  yield* fs.writeFileString(serverEntryPath, input.serverEntrySource ?? "console.log('server');\n");
  yield* fs.writeFileString(nativePath, "MZ native-binary");

  const generatedAsarPath = path.join(tempDir, WINDOWS_SERVER_ASAR_RESOURCE);
  yield* packWindowsServerAsar({ sourceDir, asarPath: generatedAsarPath, arch: "x64" });

  const stageDistDir = path.join(tempDir, "dist");
  const packagedAppDir = path.join(stageDistDir, "win-unpacked");
  const resourcesDir = path.join(packagedAppDir, "resources");
  yield* fs.makeDirectory(path.join(resourcesDir, "resource-monitor"), { recursive: true });
  yield* fs.copyFile(generatedAsarPath, path.join(resourcesDir, WINDOWS_SERVER_ASAR_RESOURCE));
  if (input.copyUnpackedNatives) {
    yield* fs.copy(
      `${generatedAsarPath}.unpacked`,
      path.join(resourcesDir, `${WINDOWS_SERVER_ASAR_RESOURCE}.unpacked`),
    );
  }
  yield* fs.writeFileString(
    path.join(resourcesDir, "resource-monitor/t3-resource-monitor.exe"),
    "monitor",
  );
  const appExecutableName = "t3code.exe";
  yield* fs.writeFileString(path.join(packagedAppDir, appExecutableName), "electron");
  yield* fs.writeFileString(path.join(packagedAppDir, "chrome_crashpad_handler.exe"), "crashpad");

  if (input.wslRuntime !== undefined) {
    const stem = wslRuntimeArchiveStem(input.targetArch ?? "x64");
    const sourceArchivePath =
      input.wslRuntime === "loose-server-tree"
        ? yield* makeLinuxCliArchiveFixture({
            root: path.join(tempDir, "wsl-runtime"),
            stem: "apps",
            omitMembers: ["apps/t3", "apps/client/index.html"],
            extraMembers: ["apps/server/dist/bin.mjs", "node_modules/node-pty/package.json"],
          })
        : yield* makeLinuxCliArchiveFixture({
            root: path.join(tempDir, "wsl-runtime"),
            stem,
            ...(input.wslRuntime === "missing-pty" || input.ptyPrebuildArch !== undefined
              ? { omitMembers: [`${stem}/node_modules/node-pty/build/Release/pty.node`] }
              : {}),
            ...(input.ptyPrebuildArch !== undefined
              ? {
                  extraMembers: [
                    `${stem}/node_modules/node-pty/prebuilds/linux-${input.ptyPrebuildArch}/pty.node`,
                  ],
                }
              : {}),
          });
    const archivePath = path.join(resourcesDir, WSL_RUNTIME_ARCHIVE_NAME);
    const hashPath = path.join(resourcesDir, WSL_RUNTIME_ARCHIVE_HASH_NAME);
    yield* stageWslRuntimeArchive({ sourceArchivePath, archivePath, hashPath });
    if (input.wslRuntime === "bad-digest") {
      yield* fs.writeFileString(hashPath, `${"0".repeat(64)}\n`);
    }
  }

  return {
    stageDistDir,
    packagedAppDir,
    sourceDir,
    generatedAsarPath,
    appExecutableName,
  } as const;
});

const makePackagedAppFixture = Effect.fn("test.makePackagedAppFixture")(function* (input: {
  readonly serverEntrySource?: string;
  readonly resourcesPath?: string;
  readonly permissions?: Record<string, string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mac-payload-test-" });
  const sourceDir = path.join(tempDir, "app-source");
  const serverEntryPath = path.join(sourceDir, "apps/server/dist/bin.mjs");
  yield* fs.makeDirectory(path.dirname(serverEntryPath), { recursive: true });
  yield* fs.writeFileString(serverEntryPath, input.serverEntrySource ?? "console.log('server');\n");

  const stageDistDir = path.join(tempDir, "dist");
  const resourcesDir = path.join(
    stageDistDir,
    input.resourcesPath ?? "mac-arm64/T3 Code.app/Contents/Resources",
  );
  yield* fs.makeDirectory(resourcesDir, { recursive: true });
  yield* fs.writeFileString(
    path.join(resourcesDir, "..", "Info.plist"),
    Plist.build(input.permissions ?? macCapturePermissions),
  );
  yield* Effect.promise(() =>
    createPackageWithOptions(sourceDir, path.join(resourcesDir, "app.asar"), {}),
  );
  return { stageDistDir } as const;
});

const elfHeader = (machine: number) => {
  const header = new Uint8Array(64);
  header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  header[16] = 3;
  header[18] = machine & 0xff;
  header[19] = machine >> 8;
  return header;
};
const ELF_MACHINE_AARCH64 = 0xb7;

const makeLinuxPackagedAppFixture = Effect.fn("test.makeLinuxPackagedAppFixture")(
  function* (input: { readonly nativeElfMachine: number }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-linux-payload-test-" });
    const sourceDir = path.join(tempDir, "app-source");
    const serverEntryPath = path.join(sourceDir, "apps/server/dist/bin.mjs");
    yield* fs.makeDirectory(path.dirname(serverEntryPath), { recursive: true });
    yield* fs.writeFileString(serverEntryPath, "console.log('server');\n");
    const nativePath = path.join(sourceDir, "node_modules/native/addon.node");
    yield* fs.makeDirectory(path.dirname(nativePath), { recursive: true });
    yield* fs.writeFile(nativePath, elfHeader(input.nativeElfMachine));

    // x64 is electron-builder's default Linux arch, staged as plain linux-unpacked.
    const stageDistDir = path.join(tempDir, "dist");
    const resourcesDir = path.join(stageDistDir, "linux-unpacked/resources");
    yield* fs.makeDirectory(resourcesDir, { recursive: true });
    const asarPath = path.join(resourcesDir, "app.asar");
    yield* Effect.promise(() =>
      createPackageWithOptions(sourceDir, asarPath, { unpack: "*.node" }),
    );
    return { stageDistDir } as const;
  },
);

it.layer(NodeServices.layer)("build-desktop-artifact", (it) => {
  it.effect.each([
    "HTTPError: Response code 504 (Gateway Time-out)",
    "RequestError: read ECONNRESET",
    "RequestError: Client network socket disconnected before secure TLS connection was established",
  ])("retries packaging network fetch after transient %s", (diagnostic) =>
    Effect.gen(function* () {
      let attempts = 0;
      const fiber = yield* runCommand(ChildProcess.make("unused"), {
        label: "package desktop",
        verbose: false,
        retryNetworkFailures: true,
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() =>
            Effect.sync(() => {
              attempts += 1;
              return mockProcess(attempts === 1 ? 1 : 0, diagnostic);
            }),
          ),
        ),
        Effect.scoped,
        Effect.forkChild,
      );
      yield* TestClock.adjust("1999 millis");
      assert.equal(attempts, 1);
      yield* TestClock.adjust("1 millis");
      yield* Fiber.join(fiber);
      assert.equal(attempts, 2);
    }),
  );

  it.effect("caps packaging network retries at three and preserves final typed failure", () =>
    Effect.gen(function* () {
      let attempts = 0;
      const fiber = yield* runCommand(ChildProcess.make("unused"), {
        label: "package desktop",
        verbose: false,
        retryNetworkFailures: true,
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() =>
            Effect.sync(() => {
              attempts += 1;
              return mockProcess(7, `RequestError: read ECONNRESET attempt ${attempts}`);
            }),
          ),
        ),
        Effect.flip,
        Effect.scoped,
        Effect.forkChild,
      );
      yield* TestClock.adjust("2 seconds");
      assert.equal(attempts, 2);
      yield* TestClock.adjust("3999 millis");
      assert.equal(attempts, 2);
      yield* TestClock.adjust("1 millis");
      const error = yield* Fiber.join(fiber);
      assert.instanceOf(error, BuildCommandFailedError);
      assert.equal(error.exitCode, 7);
      assert.equal(error.stdoutTail, "RequestError: read ECONNRESET attempt 3");
      assert.equal(attempts, 3);
    }),
  );

  it.effect("rebuilds a busy DMG at most three times despite certificate text in the log", () =>
    Effect.gen(function* () {
      let attempts = 0;
      const fiber = yield* runCommand(ChildProcess.make("unused"), {
        label: "package desktop",
        verbose: false,
        retryNetworkFailures: true,
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() =>
            Effect.sync(() => {
              attempts += 1;
              return mockProcess(
                1,
                `signing certificate\ndmgbuild.core.DMGError: Unable to detach device cleanly: hdiutil: couldn't eject "disk24" - Resource busy`,
              );
            }),
          ),
        ),
        Effect.flip,
        Effect.scoped,
        Effect.forkChild,
      );
      yield* TestClock.adjust("9999 millis");
      assert.equal(attempts, 1);
      yield* TestClock.adjust("1 millis");
      assert.equal(attempts, 2);
      yield* TestClock.adjust("20 seconds");
      const error = yield* Fiber.join(fiber);
      assert.instanceOf(error, BuildCommandFailedError);
      assert.equal(attempts, 3);
    }),
  );

  it.effect.each([
    "TypeScript compile failed",
    "HTTPError: Response code 403 (Forbidden)",
    "HTTPError: Response code 401 (Unauthorized)",
    "certificate has expired",
    "HTTPError: Response code 403 (Forbidden)\nRequestError: read ECONNRESET",
    "HTTPError: Response code 409 (Conflict)\nRequestError: read ECONNRESET",
    "approval required\nRequestError: read ECONNRESET",
    "action refused\nRequestError: read ECONNRESET",
    "permission denied\nRequestError: read ECONNRESET",
    'hdiutil: couldn\'t eject "disk24" - Permission denied',
    `Cannot cleanup: \n\nError #1 ${"-".repeat(80)}\nDMGError: Unable to detach device cleanly: hdiutil: couldn't eject "disk24" - Resource busy\n\nError #2 ${"-".repeat(80)}\nZIP: permission denied`,
  ])("does not retry permanent packaging failure %s", (diagnostic) =>
    Effect.gen(function* () {
      let attempts = 0;
      const error = yield* runCommand(ChildProcess.make("unused"), {
        label: "package desktop",
        verbose: false,
        retryNetworkFailures: true,
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() =>
            Effect.sync(() => {
              attempts += 1;
              return mockProcess(1, diagnostic);
            }),
          ),
        ),
        Effect.flip,
        Effect.scoped,
      );
      assert.instanceOf(error, BuildCommandFailedError);
      assert.equal(attempts, 1);
    }),
  );

  it.effect("does not retry a network failure without explicit packaging opt-in", () =>
    Effect.gen(function* () {
      let attempts = 0;
      yield* runCommand(ChildProcess.make("unused"), {
        label: "ordinary command",
        verbose: false,
      }).pipe(
        Effect.provideService(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() =>
            Effect.sync(() => {
              attempts += 1;
              return mockProcess(1, "RequestError: read ECONNRESET");
            }),
          ),
        ),
        Effect.flip,
        Effect.scoped,
      );
      assert.equal(attempts, 1);
    }),
  );
  it.effect(
    "builds web, server and desktop with the resolved version, restores changed manifests and preserves edits to matching ones",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-desktop-build-version-" });
        const packageJson = `{
          "name": "desktop-version-fixture",
          "version": "0.0.42",
          "scripts": { "build:desktop": "node build.cjs" }
        }`;
        yield* fs.writeFileString(path.join(root, "package.json"), packageJson);
        const version = "0.0.43-nightly.20260920.2018";
        const matchingPath = "packages/contracts/package.json";
        const originals = releasePackageFiles.map((relativePath, index) => ({
          relativePath,
          contents: `{ "version": "${relativePath === matchingPath ? version : `0.0.${index + 1}`}", "name": "${relativePath}" }\r\n`,
        }));
        const afterBuild = originals.map(({ relativePath, contents }) => ({
          relativePath,
          contents:
            relativePath === matchingPath
              ? `${JSON.stringify({ version, name: matchingPath, description: "edited during compilation" })}\n`
              : contents,
        }));
        for (const { relativePath, contents } of originals) {
          const filePath = path.join(root, relativePath);
          yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
          yield* fs.writeFileString(filePath, contents);
        }
        yield* fs.writeFileString(
          path.join(root, "build.cjs"),
          `require("node:fs").writeFileSync("version.txt", [
            process.env.APP_VERSION,
            require("./apps/web/package.json").version,
            require("./apps/server/package.json").version,
            require("./apps/desktop/package.json").version
          ].join("\\n"));
          const manifest = require("./${matchingPath}");
          manifest.description = "edited during compilation";
          require("node:fs").writeFileSync("${matchingPath}", JSON.stringify(manifest) + "\\n");`,
        );
        yield* buildDesktopBundles(root, version, false);
        assert.equal(
          yield* fs.readFileString(path.join(root, "version.txt")),
          [version, version, version, version].join("\n"),
        );
        for (const { relativePath, contents } of afterBuild) {
          assert.equal(yield* fs.readFileString(path.join(root, relativePath)), contents);
        }
        assert.equal(yield* fs.readFileString(path.join(root, "package.json")), packageJson);
        yield* fs.writeFileString(path.join(root, "build.cjs"), "process.exit(1);");
        const failure = yield* Effect.flip(buildDesktopBundles(root, "0.0.44", false));
        assert.instanceOf(failure, BuildCommandFailedError);
        for (const { relativePath, contents } of afterBuild) {
          assert.equal(yield* fs.readFileString(path.join(root, relativePath)), contents);
        }
        const invalidPath = releasePackageFiles[releasePackageFiles.length - 1]!;
        yield* fs.writeFileString(path.join(root, invalidPath), "invalid manifest");
        // A successful child would leave a marker if partial alignment accidentally starts it.
        yield* fs.writeFileString(
          path.join(root, "build.cjs"),
          'require("node:fs").writeFileSync("unexpected-build.txt", "started");',
        );
        const alignmentFailure = yield* Effect.flip(buildDesktopBundles(root, "0.0.44", false));
        assert.instanceOf(alignmentFailure, ReleasePackageManifestError);
        for (const { relativePath, contents } of afterBuild) {
          assert.equal(
            yield* fs.readFileString(path.join(root, relativePath)),
            relativePath === invalidPath ? "invalid manifest" : contents,
          );
        }
        assert.isFalse(yield* fs.exists(path.join(root, "unexpected-build.txt")));
        assert.isFalse(yield* fs.exists(path.join(root, ".desktop-build.lock")));
        assert.equal(yield* fs.readFileString(path.join(root, "package.json")), packageJson);
      }),
  );

  it.effect("stages editor patches and create-mod without embedding editor builds", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const root = yield* fs.makeTempDirectoryScoped();
        const stage = `${root}/stage/app`;
        const defaults = "apps/desktop/prod-resources/editor-defaults";
        const skill = "skills/create-mod";
        const source = NodePath.resolve(import.meta.dirname, "..", skill);
        yield* fs.makeDirectory(`${root}/skills`);
        yield* fs.copy(source, `${root}/${skill}`);
        for (const id of ["figcraft", "photocraft"]) {
          for (const [folder, name] of [
            ["agent-native/upstream/mods", "001-native.patch"],
            [defaults, "editor.wasm"],
          ] as const) {
            yield* fs.makeDirectory(`${root}/${folder}/${id}`, { recursive: true });
            yield* fs.writeFileString(`${root}/${folder}/${id}/${name}`, id);
          }
        }
        const resources = yield* stageEditorResources(root, stage);
        const config = yield* createBuildConfig(
          "mac",
          "dmg",
          "0.1.0",
          true,
          false,
          undefined,
          undefined,
          false,
          "arm64",
          false,
          resources,
        );
        assert.deepInclude(config.extraResources, {
          from: "agent-native/upstream/mods",
          to: "editor-mods",
        });
        assert.notDeepInclude(config.extraResources, { from: defaults, to: "editor-defaults" });
        assert.isFalse(yield* fs.exists(`${stage}/${defaults}`));
        assert.deepInclude(config.extraResources, { from: skill, to: skill });
        const packaged = `${root}/Resources`;
        yield* fs.makeDirectory(`${packaged}/skills`, { recursive: true });
        yield* fs.copy(`${stage}/${skill}`, `${packaged}/${skill}`);
        const expected = yield* fs.readFileString(`${source}/SKILL.md`);
        assert.match(expected, /^---\r?\nname: create-mod\r?\ndescription: .+/);
        for (const entry of [
          "app.asar/apps/desktop/dist-electron",
          "app.asar/apps/server/dist",
          "server.asar/apps/server/dist",
        ]) {
          assert.equal(loadModAuthoringSkill(`${packaged}/${entry}`), expected.trim());
        }
        assert.equal(loadModAuthoringSkill(`${packaged}/node_modules/t3/dist`), "");
        for (const id of ["figcraft", "photocraft"]) {
          assert.equal(
            yield* fs.readFileString(`${stage}/agent-native/upstream/mods/${id}/001-native.patch`),
            id,
          );
        }
      }),
    ),
  );

  it.effect("ships a standalone Mac connector limited to the local Desktop bridge", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const stage = yield* fs.makeTempDirectoryScoped({ prefix: "Mac connector " });
        const from = "apps/desktop/prod-resources/agent-native-mcp.mjs";
        const config = yield* createBuildConfig(
          "mac",
          "dir",
          "0.1.0",
          false,
          false,
          undefined,
          undefined,
        );
        assert.deepInclude(config.extraResources, { from, to: "agent-native-mcp.mjs" });
        assert.include(config.files, `!${from}`);
        yield* stageMacConnector(path.join(import.meta.dirname, ".."), stage);
        const entry = path.join(stage, from);
        const root = path.join(stage, "launcher packages");
        yield* fs.makeDirectory(root);
        const run = (...args: string[]) =>
          spawner.string(
            ChildProcess.make(process.execPath, [entry, "--launcher-root", root, ...args], {
              cwd: stage,
            }),
          );
        const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
        assert.deepEqual(yield* decode(yield* run("--list-grants")), { grants: [] });
        const readManifest = Schema.decodeUnknownEffect(
          Schema.fromJsonString(
            Schema.Array(
              Schema.Struct({
                hostId: Schema.String,
                mcpAppsSupport: Schema.String,
              }),
            ),
          ),
        );
        for (const inline of [false, true]) {
          const output = yield* run(
            "--print-manifests",
            ...(inline ? ["--experimental-figcraft-view"] : []),
          );
          assert.deepEqual(yield* readManifest(output), [
            {
              hostId: "claude-desktop",
              mcpAppsSupport: inline ? "embedded-iframe" : "tool-only-fallback",
            },
          ]);
        }
        assert.deepEqual(yield* fs.readDirectory(root), []);
      }),
    ),
  );

  it.effect("isolates background proof identity without changing normal packages", () =>
    Effect.gen(function* () {
      const normal = yield* createBuildConfig(
        "mac",
        "dir",
        "0.1.0",
        false,
        false,
        undefined,
        undefined,
      ).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))));
      const proof = yield* createBuildConfig(
        "mac",
        "dir",
        "0.1.0",
        false,
        false,
        undefined,
        undefined,
      ).pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env: { AGENT_NATIVE_BACKGROUND_PROOF: "true" } }),
          ),
        ),
      );
      assert.equal(normal.appId, "com.agentnative.app");
      assert.deepInclude(normal.extraResources, {
        from: "apps/desktop/prod-resources/chrome-extension",
        to: "chrome-extension",
      });
      assert.equal(proof.appId, "com.agentnative.nativeproof");
      assert.equal(
        (proof.mac as { extendInfo: { CFBundleIdentifier: string } }).extendInfo.CFBundleIdentifier,
        "com.agentnative.nativeproof",
      );
    }),
  );

  it.effect("ignores environment signing opt-in for unattended builds", () =>
    Effect.gen(function* () {
      const result = yield* resolveBuildOptions({
        platform: Option.some("mac" as const),
        target: Option.some("dir"),
        arch: Option.some("arm64" as const),
        buildVersion: Option.none(),
        outputDir: Option.none(),
        skipBuild: Option.none(),
        keepStage: Option.none(),
        signed: Option.none(),
        verbose: Option.none(),
        mockUpdates: Option.none(),
        mockUpdateServerPort: Option.none(),
        wslRuntime: Option.none(),
      }).pipe(
        Effect.provide(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3CODE_DESKTOP_SIGNED: "true" } })),
        ),
      );
      assert.equal(result.signed, false);
    }),
  );
  it.effect("keeps ordinary mac packages ad-hoc without notarization or a signing wrapper", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "mac",
        "dir",
        "0.1.0",
        false,
        false,
        undefined,
        undefined,
        false,
        "arm64",
      );
      const mac = config.mac as Record<string, unknown>;
      assert.equal(mac.identity, "-");
      assert.equal(mac.notarize, false);
      assert.equal(config.forceCodeSigning, false);
      assert.notProperty(mac, "sign");
    }),
  );
  it("strips inherited signing configuration from unattended child environments", () => {
    const childEnv: NodeJS.ProcessEnv = {
      CSC_NAME: "unused",
      CSC_LINK: "unused",
      CSC_KEY_PASSWORD: "unused",
      CSC_KEYCHAIN: "unused",
      APPLE_SIGNING_IDENTITY: "unused",
      APPLE_ID: "unused",
      APPLE_API_KEY: "unused",
      PATH: "/usr/bin:/bin",
    };
    configureAdHocSigningEnvironment(childEnv);
    assert.deepStrictEqual(childEnv, {
      PATH: "/usr/bin:/bin",
      CSC_IDENTITY_AUTO_DISCOVERY: "false",
    });
  });

  it.effect("embeds a local companion only when the local bundle option is explicit", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "mac",
        "dir",
        "0.1.0",
        false,
        false,
        undefined,
        undefined,
        false,
        "arm64",
        true,
      );
      assert.deepInclude(config.extraResources, {
        from: "apps/desktop/prod-resources/companion",
        to: "companion",
      });
      assert.equal(
        (config.mac as { extendInfo: Record<string, unknown> }).extendInfo
          .AgentNativeLocalCompanionProtocol,
        1,
      );
    }),
  );
  it.effect("rejects embedded companions in release signing and installer modes", () =>
    Effect.gen(function* () {
      for (const [signed, target] of [
        [true, "dir"],
        [false, "dmg"],
      ] as const) {
        const result = yield* Effect.exit(
          createBuildConfig(
            "mac",
            target,
            "0.1.0",
            signed,
            false,
            undefined,
            undefined,
            false,
            "arm64",
            true,
          ),
        );
        assert.isTrue(Exit.isFailure(result));
      }
    }),
  );
  it.effect("omits update feeds for all private desktop builds", () =>
    Effect.gen(function* () {
      const preview = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.33-pr.8182.1",
        false,
        false,
        undefined,
        undefined,
      );
      const release = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.33",
        false,
        false,
        undefined,
        undefined,
      );

      const previewChannel = yield* createBuildConfig(
        "mac",
        "dmg",
        "0.0.41-preview.20260912.1589",
        false,
        false,
        undefined,
        undefined,
      );

      assert.isNull(preview.publish);
      assert.isNull(previewChannel.publish);
      // oracle-change: the approved private desktop stage has no update feed, including local release versions.
      assert.isNull(release.publish);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { GITHUB_REPOSITORY: "pingdotgg/t3code" } }),
        ),
      ),
    ),
  );

  it.effect(
    "configures the Windows NSIS GitHub update feed only when T3CODE_DESKTOP_UPDATE_REPOSITORY is set",
    () =>
      Effect.gen(function* () {
        const withoutFeed = yield* createBuildConfig(
          "win",
          "nsis",
          "0.2.2008",
          false,
          false,
          undefined,
          undefined,
        ).pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: { GITHUB_REPOSITORY: "BuilderIO/agent-native-desktop" },
              }),
            ),
          ),
        );
        assert.isNull(withoutFeed.publish);

        const withFeed = yield* createBuildConfig(
          "win",
          "nsis",
          "0.2.2008",
          false,
          false,
          undefined,
          undefined,
        ).pipe(
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: {
                  GITHUB_REPOSITORY: "BuilderIO/agent-native-desktop",
                  T3CODE_DESKTOP_UPDATE_REPOSITORY: "BuilderIO/agent-native-desktop-releases",
                },
              }),
            ),
          ),
        );
        assert.deepEqual(withFeed.publish, {
          provider: "github",
          owner: "BuilderIO",
          repo: "agent-native-desktop-releases",
          releaseType: "release",
        });
      }),
  );

  it.effect("packages every platform with Node inspector flags off and run-as-Node left on", () =>
    Effect.gen(function* () {
      const fuses = (platform: "mac" | "linux" | "win", target: string, signed: boolean) =>
        createBuildConfig(platform, target, "0.0.33", signed, false, undefined, undefined).pipe(
          Effect.map((config) => config.electronFuses),
        );

      // The desktop app starts its server and the `t3` shim by running its own binary as Node.
      assert.deepEqual(yield* fuses("linux", "AppImage", false), {
        enableNodeCliInspectArguments: false,
        resetAdHocDarwinSignature: false,
      });
      assert.deepEqual(yield* fuses("win", "nsis", false), {
        enableNodeCliInspectArguments: false,
        resetAdHocDarwinSignature: false,
      });
      // Nothing signs an unsigned macOS build after the flip, so the flip re-signs it ad hoc.
      assert.deepEqual(yield* fuses("mac", "dmg", false), {
        enableNodeCliInspectArguments: false,
        resetAdHocDarwinSignature: true,
      });
      assert.deepEqual(yield* fuses("mac", "dmg", true), {
        enableNodeCliInspectArguments: false,
        resetAdHocDarwinSignature: false,
      });
    }),
  );

  // Builds carry no update feed, so AppImages keep electron-builder's default versioned name.
  it.effect("leaves AppImage naming alone without an update feed", () =>
    Effect.gen(function* () {
      const config = yield* createBuildConfig(
        "linux",
        "AppImage",
        "0.0.37",
        false,
        false,
        undefined,
        undefined,
      );

      assert.isNull(config.publish);
      assert.isUndefined(config.appImage);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { GITHUB_REPOSITORY: "pingdotgg/t3code" } }),
        ),
      ),
    ),
  );

  it.effect("packages the pinned Agent-Native icon catalog on macOS for both channels", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const from = NodePath.resolve(import.meta.dirname, "../agent-native/brand/assets/Assets.car");
      const catalog = yield* fs.readFile(from);
      assert.equal(
        NodeCrypto.createHash("sha256").update(catalog).digest("hex"),
        brandManifest.assets["Assets.car"],
      );
      for (const version of ["0.1.0", "0.1.1-nightly.20261019.1"]) {
        const config = yield* createBuildConfig(
          "mac",
          "dmg",
          version,
          true,
          false,
          undefined,
          undefined,
        );
        const mac = config.mac as {
          icon: string;
          extraResources: unknown[];
          extendInfo: Record<string, unknown>;
        };
        assert.equal(mac.icon, "icon.icns");
        assert.equal(mac.extendInfo.CFBundleIconName, "app-icon");
        assert.deepInclude(mac.extraResources, { from, to: "Assets.car" });
      }
    }),
  );

  it.effect(
    "declares write-only Calendar and Apple Events access for hosted commands in macOS builds",
    () =>
      Effect.gen(function* () {
        for (const version of ["0.1.0", "0.1.1-nightly.20261019.1"]) {
          for (const signed of [false, true]) {
            const config = yield* createBuildConfig(
              "mac",
              "dmg",
              version,
              signed,
              false,
              undefined,
              undefined,
            );
            const mac = config.mac as { extendInfo: Record<string, unknown> };
            assert.include(mac.extendInfo, macCapturePermissions);
            assert.include(macCapturePermissions.NSMicrophoneUsageDescription, "dictation");
            assert.include(macCapturePermissions.NSAudioCaptureUsageDescription, "system audio");
            assert.notInclude(JSON.stringify(macCapturePermissions).toLowerCase(), "minimap");
            const writeOnly = mac.extendInfo.NSCalendarsWriteOnlyAccessUsageDescription;
            assert.isString(writeOnly, `${version}, signed=${signed}: write-only Calendar access`);
            assert.isNotEmpty(writeOnly);
            assert.isUndefined(mac.extendInfo.NSCalendarsUsageDescription);
            assert.isUndefined(mac.extendInfo.NSCalendarsFullAccessUsageDescription);
            assert.isString(
              mac.extendInfo.NSAppleEventsUsageDescription,
              `${version}, signed=${signed}: Apple Events access`,
            );
            assert.isNotEmpty(mac.extendInfo.NSAppleEventsUsageDescription);
          }
        }
      }),
  );
  // pnpm writes "set this to true or false" placeholders into allowBuilds when a
  // tarball changes. pnpm ignores them, but the release build decode rejects them.
  it.effect("decodes the repo allowBuilds and every file: tarball it names exists", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { allowBuilds = {} } = yield* readWorkspaceConfig();
      const repoRoot = path.join(import.meta.dirname, "..");
      for (const key of Object.keys(allowBuilds)) {
        const tarball = key.split("@file:")[1]?.replace(/\(patch_hash=[a-f0-9]+\)$/, "");
        if (tarball === undefined) continue;
        assert.isTrue(
          yield* fs.exists(path.join(repoRoot, tarball)),
          `allowBuilds names a missing tarball: ${key}`,
        );
      }
    }),
  );

  // StdUtils 1.14 frees msvcrt's argv at exit, so any installer or uninstaller that parses its
  // arguments through it dies with 0xC0000374 where heap termination is on.
  it.effect("keeps StdUtils argument parsing out of the Windows installer scripts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const requireFromDesktop = NodeModule.createRequire(
        NodePath.join(import.meta.dirname, "../apps/desktop/package.json"),
      );
      const requireFromBuilder = NodeModule.createRequire(
        requireFromDesktop.resolve("electron-builder"),
      );
      const generatorPath = requireFromBuilder.resolve(
        "app-builder-lib/out/targets/nsis/nsisScriptGenerator.js",
      );
      const { NsisScriptGenerator } = requireFromBuilder(generatorPath) as {
        NsisScriptGenerator: new () => { flags(names: string[]): void; build(): string };
      };
      const generator = new NsisScriptGenerator();
      generator.flags(["updated"]);
      const templatesDir = NodePath.join(
        NodePath.dirname(generatorPath),
        "../../../templates/nsis",
      );
      const scripts: Record<string, string> = { "generated flags": generator.build() };
      for (const file of yield* fs.readDirectory(templatesDir, { recursive: true })) {
        if (!/\.(?:nsh|nsi)$/.test(file) || NodePath.basename(file) === "StdUtils.nsh") continue;
        scripts[file] = yield* fs.readFileString(NodePath.join(templatesDir, file));
      }
      const argvParsing = /\$\{StdUtils\.(?:Get|Test)Parameter\}|StdUtils::(?:Get|Test)Parameter\b/;
      assert.isAbove(Object.keys(scripts).length, 10);
      assert.deepStrictEqual(
        Object.keys(scripts).filter((name) => argvParsing.test(scripts[name] ?? "")),
        [],
      );
    }),
  );

  it("stages only the externals of both bundles in merged packages", () => {
    assert.deepStrictEqual(
      resolveMergedStageDependencies({
        platform: "mac",
        serverDependencies: {
          "@cursor/sdk": "1.0.22",
          "@anthropic-ai/claude-agent-sdk": "^0.3.170",
          "@ff-labs/fff-node": "0.9.4",
          "@opencode-ai/sdk": "^1.3.15",
          "@pierre/diffs": "1.3.0",
          "node-pty": "1.1.0",
        },
        desktopDependencies: {
          "@napi-rs/keyring": "1.3.0",
          "playwright-core": "1.60.0",
        },
        arch: "arm64",
        fffNodeVersion: "0.9.4",
      }),
      {
        "@cursor/sdk": "1.0.22",
        "@ff-labs/fff-node": "0.9.4",
        "node-pty": "1.1.0",
        "@napi-rs/keyring": "1.3.0",
        "playwright-core": "1.60.0",
        "@ff-labs/fff-bin-darwin-arm64": "0.9.4",
      },
    );

    assert.deepStrictEqual(
      resolveMergedStageDependencies({
        platform: "linux",
        serverDependencies: { "@ff-labs/fff-node": "0.9.4", "node-pty": "1.1.0", effect: "4.0.0" },
        desktopDependencies: { "@crowecawcaw/xa11y": "0.13.0" },
        arch: "x64",
        fffNodeVersion: "0.9.4",
      }),
      {
        "@ff-labs/fff-node": "0.9.4",
        "node-pty": "1.1.0",
        "@crowecawcaw/xa11y": "0.13.0",
        "@ff-labs/fff-bin-linux-x64-gnu": "0.9.4",
      },
    );
  });

  it.effect("ships Cursor platform assets outside asar for spawning and native loading", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cursor-helpers-" });
        const nodeModules = path.join(root, "node_modules");
        const destination = path.join(root, "resources/node_modules/@cursor");
        const cursorDirectory = symlinksSupported
          ? path.join(root, "store/@cursor")
          : path.join(nodeModules, "@cursor");
        yield* fs.makeDirectory(path.join(cursorDirectory, "sdk"), { recursive: true });
        if (symlinksSupported) {
          yield* fs.makeDirectory(path.join(nodeModules, "@cursor"), { recursive: true });
          yield* fs.symlink(
            path.join(cursorDirectory, "sdk"),
            path.join(nodeModules, "@cursor/sdk"),
          );
        }
        const helpers = [
          "sdk-darwin-arm64/bin/rg",
          "sdk-darwin-arm64/bin/cursorsandbox",
          "sdk-darwin-arm64/vendor/tree-sitter/index.js",
          "sdk-darwin-arm64/vendor/tree-sitter/binding.node",
          "sdk-darwin-arm64/vendor/tree-sitter-bash/binding.node",
          "sdk-darwin-arm64/package.json",
          "sdk-win32-x64/bin/rg.exe",
        ];
        for (const helper of helpers) {
          const source = path.join(cursorDirectory, helper);
          yield* fs.makeDirectory(path.dirname(source), { recursive: true });
          yield* fs.writeFileString(source, "fixture helper", { mode: 0o755 });
        }
        yield* stageCursorSdkPlatformPackages(nodeModules, destination);
        for (const helper of helpers) {
          assert.equal(yield* fs.readFileString(path.join(destination, helper)), "fixture helper");
          const packagedPath = `node_modules/@cursor/${helper}`;
          assert.isTrue(
            DESKTOP_FILE_EXCLUSIONS.some((glob) =>
              NodePath.matchesGlob(packagedPath, glob.slice(1)),
            ),
          );
          assert.isTrue(
            WINDOWS_SERVER_ASAR_IGNORE_GLOBS.some((glob) =>
              NodePath.matchesGlob(packagedPath, glob),
            ),
          );
        }
      }),
    ),
  );

  it.effect("ships the Builder.io runtime on every platform, so connecting it needs no npm", () =>
    Effect.gen(function* () {
      for (const platform of ["mac", "linux", "win"] as const) {
        const config = yield* createBuildConfig(
          platform,
          "dir",
          "0.1.0",
          false,
          false,
          undefined,
          undefined,
        );
        assert.deepInclude(config.extraResources, BUILDER_RUNTIME_EXTRA_RESOURCE);
      }
    }),
  );

  it.effect("ships agent-desktop in Resources on macOS only, outside app.asar", () =>
    Effect.gen(function* () {
      const bundles = (platform: "mac" | "linux" | "win") =>
        createBuildConfig(platform, "dir", "0.1.0", false, false, undefined, undefined).pipe(
          Effect.map((config) =>
            (config.extraResources as ReadonlyArray<unknown>).some(
              (resource) =>
                JSON.stringify(resource) === JSON.stringify(AGENT_DESKTOP_EXTRA_RESOURCE),
            ),
          ),
        );
      assert.isTrue(yield* bundles("mac"));
      assert.isFalse(yield* bundles("linux"));
      assert.isFalse(yield* bundles("win"));
      for (const file of [
        AGENT_DESKTOP_PROD_RESOURCE_PATH,
        `${AGENT_DESKTOP_PROD_RESOURCE_PATH}/agent-desktop`,
      ]) {
        assert.isTrue(
          DESKTOP_FILE_EXCLUSIONS.some((glob) => NodePath.matchesGlob(file, glob.slice(1))),
          file,
        );
      }
    }),
  );

  it("keeps the third-party notice on the pinned agent-desktop version", () => {
    const notice = thirdPartyLicenseConfig.customNotices.find(
      (entry) => entry.name === "agent-desktop",
    );
    assert.equal(
      (notice as { version?: string } | undefined)?.version,
      agentDesktopVersion.version,
    );
  });

  it.effect(
    "stages only the target architecture's agent-desktop binaries after checking digests",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "agent-desktop-stage-test-" });
          const packageDir = path.join(root, "package");
          const bin = path.join(packageDir, "bin");
          yield* fs.makeDirectory(bin, { recursive: true });
          yield* fs.writeFileString(
            path.join(packageDir, "package.json"),
            JSON.stringify({ name: "agent-desktop", version: "9.9.9", license: "Apache-2.0" }),
          );
          const names = [
            "agent-desktop-darwin-arm64",
            "agent-desktop-darwin-x64",
            "agent-desktop-macos-helper-darwin-arm64",
            "agent-desktop-macos-helper-darwin-x64",
            "agent-desktop-linux-x64",
          ];
          for (const name of names) {
            const contents = `fixture ${name}`;
            yield* fs.writeFileString(path.join(bin, name), contents);
            yield* fs.writeFileString(
              path.join(bin, `${name}.sha256`),
              `${NodeCrypto.createHash("sha256").update(contents).digest("hex")}\n`,
            );
          }
          const licensePath = path.join(root, "LICENSE");
          yield* fs.writeFileString(licensePath, "license text");
          const destination = path.join(root, "resources", "agent-desktop");
          const install = (version: string) =>
            Effect.promise(() =>
              installAgentDesktopFromPackage({
                packageDir,
                version,
                arch: "arm64",
                destination,
                licensePath,
              }),
            );

          yield* install("9.9.9");
          assert.deepStrictEqual((yield* fs.readDirectory(destination)).toSorted(), [
            "LICENSE",
            "agent-desktop",
            "agent-desktop-macos-helper",
          ]);
          assert.equal(
            yield* fs.readFileString(path.join(destination, "agent-desktop")),
            "fixture agent-desktop-darwin-arm64",
          );
          assert.equal(
            yield* fs.readFileString(path.join(destination, "agent-desktop-macos-helper")),
            "fixture agent-desktop-macos-helper-darwin-arm64",
          );
          assert.equal(
            (yield* fs.stat(path.join(destination, "agent-desktop-macos-helper"))).mode & 0o777,
            0o755,
          );

          assert.isTrue(Exit.isFailure(yield* Effect.exit(install("1.0.0"))));
          yield* fs.writeFileString(path.join(bin, "agent-desktop-darwin-arm64"), "tampered");
          assert.isTrue(Exit.isFailure(yield* Effect.exit(install("9.9.9"))));
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it("drops the other architecture's Darwin prebuilds from single-architecture Mac builds", () => {
    const excludes = (arch: "arm64" | "x64" | "universal", file: string) =>
      resolveMacFileExclusions(arch).some((glob) => NodePath.matchesGlob(file, glob.slice(1)));
    const x64 = [
      "node_modules/node-pty/prebuilds/darwin-x64/pty.node",
      "node_modules/objc-js/prebuilds/darwin-x64/node.napi.node",
    ];
    const arm64 = [
      "node_modules/node-pty/prebuilds/darwin-arm64/pty.node",
      "node_modules/objc-js/prebuilds/darwin-arm64/node.napi.armv8.node",
    ];

    for (const file of x64) {
      assert.isTrue(excludes("arm64", file), file);
      assert.isFalse(excludes("x64", file), file);
      assert.isFalse(excludes("universal", file), file);
    }
    for (const file of arm64) {
      assert.isTrue(excludes("x64", file), file);
      assert.isFalse(excludes("arm64", file), file);
      assert.isFalse(excludes("universal", file), file);
    }
  });

  it.effect("bundles the staged Windows dispatcher without changing its hard-linked source", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const stage = path.join(root, "server");
        const dir = path.join(stage, "node_modules/undici");
        const original = path.join(root, "store.js");
        const source = 'module.exports = require("./proxy.js");';
        yield* fs.makeDirectory(dir, { recursive: true });
        yield* fs.writeFileString(original, source);
        yield* fs.link(original, path.join(dir, "index.js"));
        const proxy = path.join(dir, "proxy.js");
        yield* fs.writeFileString(proxy, "module.exports = class EnvHttpProxyAgent {};");

        yield* bundleWindowsUndici(stage, path.join(root, "server.asar"));
        yield* fs.remove(proxy);
        const requireFromStage = NodeModule.createRequire(path.join(stage, "server.cjs"));
        assert.equal(requireFromStage("undici").name, "EnvHttpProxyAgent");
        assert.equal(yield* fs.readFileString(original), source);
      }),
    ),
  );

  it.effect(
    "stages both Windows server workers alongside their entry points and client assets",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped();
          const source = path.join(root, "source");
          const stage = path.join(root, "stage");
          const entries = [
            "bin.mjs",
            "server.mjs",
            "claude-history-worker.mjs",
            "precision-model-worker.mjs",
          ];
          yield* fs.makeDirectory(path.join(source, "client"), { recursive: true });
          yield* fs.writeFileString(path.join(source, "client/index.html"), "client");
          for (const name of entries) {
            yield* fs.writeFileString(
              path.join(source, name),
              `export const entry = ${JSON.stringify(name)};`,
            );
          }
          yield* stageWindowsServerDist(source, stage, path.join(root, "server.asar"));
          for (const name of entries) {
            assert.include(yield* fs.readFileString(path.join(stage, name)), name);
          }
          assert.equal(yield* fs.readFileString(path.join(stage, "client/index.html")), "client");
        }),
      ),
  );

  it.effect("copies an untrusted Windows preview without resolving its imports", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const source = path.join(root, "shared");
        const stage = path.join(root, "stage");
        const archive = path.join(root, "server.asar");
        const code = 'import "../outside-the-bundle.mjs";';
        yield* fs.makeDirectory(source);
        yield* fs.writeFileString(path.join(source, "bin.mjs"), code);
        yield* stageWindowsServerDist(source, stage, archive);
        yield* bundleWindowsUndici(stage, archive);
        assert.equal(yield* fs.readFileString(path.join(stage, "bin.mjs")), code);
      }),
    ).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { T3CODE_DESKTOP_UNTRUSTED_BUNDLE: "true" } }),
        ),
      ),
    ),
  );

  it.effect("unpacks target Windows natives while excluding the other architecture", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({
          prefix: "t3-windows-architecture-test-",
        });
        const sourceDir = path.join(tempDir, "server");
        const nativeFiles = [
          "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
          "node_modules/node-pty/prebuilds/win32-arm64/conpty/OpenConsole.exe",
          "node_modules/node-pty/third_party/conpty/1.0.0/win10-x64/OpenConsole.exe",
          "node_modules/node-pty/third_party/conpty/1.0.0/win10-arm64/OpenConsole.exe",
          "node_modules/node-pty/prebuilds/win32-x64/pty.node",
          "node_modules/node-pty/prebuilds/linux-x64/pty.node",
        ];

        for (const nativeFile of nativeFiles) {
          const nativePath = path.join(sourceDir, nativeFile);
          yield* fs.makeDirectory(path.dirname(nativePath), { recursive: true });
          yield* fs.writeFileString(nativePath, nativeFile.includes("linux") ? "\x7fELF" : "MZ");
        }

        const asarPath = path.join(tempDir, "server.asar");
        yield* packWindowsServerAsar({ sourceDir, asarPath, arch: "x64" });
        const unpackedRoot = `${asarPath}.unpacked`;

        assert.isTrue(
          yield* fs.exists(
            path.join(
              unpackedRoot,
              "node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe",
            ),
          ),
        );
        assert.isTrue(
          yield* fs.exists(
            path.join(unpackedRoot, "node_modules/node-pty/prebuilds/win32-x64/pty.node"),
          ),
        );
        assert.isFalse(
          yield* fs.exists(path.join(unpackedRoot, "node_modules/node-pty/prebuilds/linux-x64")),
        );
        assert.equal(
          extractFile(
            asarPath,
            path.join("node_modules", "node-pty", "prebuilds", "linux-x64", "pty.node"),
          ).toString(),
          "\x7fELF",
        );
        assert.isFalse(
          yield* fs.exists(path.join(unpackedRoot, "node_modules/node-pty/prebuilds/win32-arm64")),
        );
        assert.isFalse(
          yield* fs.exists(
            path.join(unpackedRoot, "node_modules/node-pty/third_party/conpty/1.0.0/win10-arm64"),
          ),
        );
      }),
    ),
  );

  // The fixture's t3code.exe is a text placeholder, not an executable. These
  // cases reach the native-load probe, so pin only that host-platform check to
  // Linux. Host-native paths and the real Windows tar/archive checks still run.
  it.effect("validates every ASAR-unpacked native in the packaged Windows payload", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const result = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
        });

        const secondAsarPath = path.join(path.dirname(fixture.generatedAsarPath), "second.asar");
        yield* packWindowsServerAsar({
          sourceDir: fixture.sourceDir,
          asarPath: secondAsarPath,
          arch: "x64",
        });
        const [firstAsar, secondAsar] = yield* Effect.all([
          fs.readFile(fixture.generatedAsarPath),
          fs.readFile(secondAsarPath),
        ]);

        assert.equal(result.packagedAppDir, fixture.packagedAppDir);
        assert.deepStrictEqual(result.unpackedFiles, ["node_modules/native/addon.node"]);
        assert.isBelow(result.fileCount, WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT);
        assert.deepStrictEqual(secondAsar, firstAsar);
      }),
    ).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each(["x64"] as const)(
    "accepts an embedded archive with the Linux %s node-pty prebuild",
    (targetArch) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeWindowsPayloadFixture({
            copyUnpackedNatives: true,
            wslRuntime: "valid",
            targetArch,
            ptyPrebuildArch: targetArch,
          });
          const result = yield* validateWindowsPackagedPayload({
            stageDistDir: fixture.stageDistDir,
            appExecutableName: fixture.appExecutableName,
            targetArch,
            expectWslRuntime: true,
          });

          assert.equal(result.packagedAppDir, fixture.packagedAppDir);
        }),
      ).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each(["x64"] as const)(
    "rejects a node-pty prebuild for the wrong architecture in a Linux %s archive",
    (targetArch) =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeWindowsPayloadFixture({
            copyUnpackedNatives: true,
            wslRuntime: "valid",
            targetArch,
            ptyPrebuildArch: targetArch === "x64" ? "arm64" : "x64",
          });
          const error = yield* validateWindowsPackagedPayload({
            stageDistDir: fixture.stageDistDir,
            appExecutableName: fixture.appExecutableName,
            targetArch,
            expectWslRuntime: true,
          }).pipe(Effect.flip);

          assert.instanceOf(error, WindowsPackagedPayloadValidationError);
          assert.equal(error.reason, "wsl-runtime-invalid");
        }),
      ),
  );

  it.effect("rejects a Windows package missing its expected WSL runtime", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          expectWslRuntime: true,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "wsl-runtime-missing");
      }),
    ),
  );

  it.effect("rejects an embedded archive without the Linux node-pty binary", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          wslRuntime: "missing-pty",
        });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          expectWslRuntime: true,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "wsl-runtime-invalid");
        assert.deepStrictEqual(error.missingFiles, [
          `${wslRuntimeArchiveStem("x64")}/node_modules/node-pty/build/Release/pty.node`,
          `${wslRuntimeArchiveStem("x64")}/node_modules/node-pty/prebuilds/linux-x64/pty.node`,
        ]);
      }),
    ),
  );

  it.effect("rejects a packaged sidecar whose ASAR-unpacked native is missing", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: false });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "unpacked-native-missing");
        assert.deepStrictEqual(error.missingFiles, [
          "server.asar.unpacked/node_modules/native/addon.node",
        ]);
      }),
    ),
  );

  it.effect("budgets prepared Windows server bytecode separately from loose app files", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const options = {
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          appVersion: WINDOWS_PAYLOAD_FIXTURE_VERSION,
        } as const;
        const { fileCount: fileLimit } = yield* validateWindowsPackagedPayload(options);
        const cache = path.join(fixture.packagedAppDir, "resources", "server-compile-cache");
        yield* fs.makeDirectory(cache);
        yield* fs.writeFileString(
          path.join(cache, "manifest.json"),
          JSON.stringify({
            format: 1,
            runtime: "fixture",
            entries: [{ module: "server.asar/apps/server/dist/bin.mjs", file: "1234abcd" }],
          }),
        );
        yield* fs.writeFileString(path.join(cache, "1234abcd"), "bytecode");
        const result = yield* validateWindowsPackagedPayload({ ...options, fileLimit });
        assert.equal(result.fileCount, fileLimit + 2);

        yield* fs.writeFileString(path.join(cache, "unexpected.js"), "extra");
        const error = yield* validateWindowsPackagedPayload({ ...options, fileLimit }).pipe(
          Effect.flip,
        );
        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "file-limit-exceeded");
      }),
    ).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect("rejects a Windows payload that regresses above the file-count budget", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeWindowsPayloadFixture({ copyUnpackedNatives: true });
        const error = yield* validateWindowsPackagedPayload({
          stageDistDir: fixture.stageDistDir,
          appExecutableName: fixture.appExecutableName,
          targetArch: "x64",
          fileLimit: 2,
        }).pipe(Effect.flip);

        assert.instanceOf(error, WindowsPackagedPayloadValidationError);
        assert.equal(error.reason, "file-limit-exceeded");
        assert.isAbove(error.fileCount ?? 0, 2);
      }),
    ),
  );

  it.effect("rejects a sidecar whose extracted server bundle cannot resolve", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const fixture = yield* makeWindowsPayloadFixture({
          copyUnpackedNatives: true,
          serverEntrySource: 'import "t3code-deliberately-missing-package";\n',
        });
        const error = yield* verifyPackagedBundleIsSelfContained({
          asarPath: path.join(fixture.packagedAppDir, "resources", WINDOWS_SERVER_ASAR_RESOURCE),
          verbose: false,
        }).pipe(Effect.flip);

        assert.instanceOf(error, BundleNotSelfContainedError);
        assert.include(error.output, "t3code-deliberately-missing-package");
      }),
    ),
  );

  it.effect("rejects a Linux x64 app whose unpacked native is an aarch64 ELF", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeLinuxPackagedAppFixture({
          nativeElfMachine: ELF_MACHINE_AARCH64,
        });
        const exit = yield* validateLinuxPackagedPayload({
          stageDistDir: fixture.stageDistDir,
        }).pipe(Effect.exit);

        assert.isTrue(Exit.isFailure(exit), "validation accepted an aarch64 native in the x64 app");
        if (Exit.isFailure(exit)) {
          assert.include(Cause.pretty(exit.cause), "node_modules/native/addon.node");
        }
      }),
    ),
  );

  it.effect("rejects missing or stale capture disclosures in the packaged app", () =>
    Effect.scoped(
      Effect.gen(function* () {
        for (const key of Object.keys(macCapturePermissions)) {
          for (const stale of [false, true]) {
            const permissions: Record<string, string> = { ...macCapturePermissions };
            if (stale) permissions[key] = "Old minimap message";
            else delete permissions[key];
            const { stageDistDir } = yield* makePackagedAppFixture({ permissions });
            const error = yield* validateMacPackagedPayload({ stageDistDir }).pipe(Effect.flip);
            assert.instanceOf(error, BuildCommandFailedError);
            assert.include(error.message, key);
          }
        }
      }),
    ),
  );

  it.effect("rejects a macOS app whose packaged server bundle cannot resolve", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makePackagedAppFixture({
          serverEntrySource: 'import "t3code-deliberately-missing-package";\n',
        });
        const error = yield* validateMacPackagedPayload({
          stageDistDir: fixture.stageDistDir,
        }).pipe(Effect.flip);

        assert.instanceOf(error, BundleNotSelfContainedError);
        assert.include(error.output, "t3code-deliberately-missing-package");
      }),
    ),
  );

  it.effect("never runs an untrusted macOS bundle", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const marker = path.join(yield* fs.makeTempDirectoryScoped(), "ran");
        const fixture = yield* makePackagedAppFixture({
          serverEntrySource: `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "");\n`,
        });
        yield* validateMacPackagedPayload({ stageDistDir: fixture.stageDistDir });
        assert.isFalse(yield* fs.exists(marker));
      }),
    ).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: { T3CODE_DESKTOP_UNTRUSTED_BUNDLE: "true" } }),
        ),
      ),
    ),
  );

  it.effect("packages the macOS preview's PR bundle as untrusted", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workflow = yield* fs.readFileString(
        yield* path.fromFileUrl(
          new URL("../.github/workflows/desktop-macos-preview-publish.yml", import.meta.url),
        ),
      );
      const { jobs } = yield* Schema.decodeEffect(
        fromYaml(
          Schema.Struct({
            jobs: Schema.Record(
              Schema.String,
              Schema.Struct({
                uses: Schema.optional(Schema.String),
                with: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
              }),
            ),
          }),
        ),
      )(workflow);
      const packaging = Object.values(jobs).filter(
        (job) => job.uses === "./.github/workflows/release-desktop.yml",
      );
      assert.isNotEmpty(packaging);
      for (const job of packaging) assert.strictEqual(job.with?.untrusted_bundle, true);
    }),
  );

  it.effect("rejects a packaged Mac app missing staged editor patches", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { stageDistDir } = yield* makePackagedAppFixture({});
        const error = yield* validateMacPackagedPayload({
          stageDistDir,
          stagedEditors: [{ from: "agent-native/upstream/mods", to: "editor-mods" }],
        }).pipe(Effect.flip);
        assert.instanceOf(error, BuildCommandFailedError);
        assert.include(error.message, "editor-mods");
      }),
    ),
  );
  it("derives macOS passkey signing configuration from the Clerk publishable key", () => {
    const configuration = resolveMacPasskeySigningConfiguration({
      T3CODE_APPLE_TEAM_ID: "abc1234567",
      T3CODE_MACOS_PROVISIONING_PROFILE: "/tmp/t3code.provisionprofile",
      T3CODE_CLERK_PUBLISHABLE_KEY: `pk_test_${btoa("example.clerk.accounts.dev$")}`,
    });

    assert.deepStrictEqual(configuration, {
      appId: "com.t3tools.t3code",
      teamId: "ABC1234567",
      rpDomains: ["example.clerk.accounts.dev"],
      provisioningProfilePath: "/tmp/t3code.provisionprofile",
    });
  });

  it("normalizes explicit macOS passkey RP domains and renders required entitlements", () => {
    const configuration = resolveMacPasskeySigningConfiguration({
      T3CODE_APPLE_TEAM_ID: "ABC1234567",
      T3CODE_MACOS_PROVISIONING_PROFILE: "/tmp/t3code.provisionprofile",
      T3CODE_CLERK_PASSKEY_RP_DOMAINS:
        " Clerk.Example.com,example.clerk.accounts.dev,clerk.example.com ",
    });
    const entitlements = renderMacPasskeyEntitlements(configuration, {
      touchIdKeychainAccessGroup: undefined,
      browserPasskeys: false,
    });

    assert.deepStrictEqual(configuration.rpDomains, [
      "clerk.example.com",
      "example.clerk.accounts.dev",
    ]);
    assert.include(entitlements, "<string>ABC1234567.com.t3tools.t3code</string>");
    assert.include(entitlements, "<string>webcredentials:clerk.example.com</string>");
    assert.include(entitlements, "<string>webcredentials:example.clerk.accounts.dev</string>");
    assert.include(entitlements, "<key>com.apple.security.cs.allow-jit</key>");
    assert.match(
      entitlements,
      /<key>com\.apple\.security\.automation\.apple-events<\/key>\s*<true\/>/u,
    );
    assert.match(entitlements, /<key>com\.apple\.security\.device\.camera<\/key>\s*<true\/>/u);
    assert.match(entitlements, /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/u);
    assert.notInclude(entitlements, "keychain-access-groups");
    assert.notInclude(entitlements, "com.apple.developer.web-browser.public-key-credential");
  });

  it("grants in-app browser passkey entitlements only when the provisioning profile does", () => {
    const configuration = { appId: "com.t3tools.t3code", teamId: "ABC1234567" };
    const profile = (entitlements: string, outside = "") =>
      `0\x82\x1f\x9a\x06\t*\x86H<?xml version="1.0"?><plist version="1.0"><dict>${outside}<key>Entitlements</key><dict>${entitlements}</dict></dict></plist>\x00\x01`;
    const teamWildcardGroups = `<key>keychain-access-groups</key>
      <array>
        <string>ABC1234567.*</string>
        <string>com.apple.token</string>
      </array>`;

    assert.deepStrictEqual(resolveMacWebAuthnEntitlements(profile(""), configuration), {
      touchIdKeychainAccessGroup: undefined,
      browserPasskeys: false,
    });
    assert.deepStrictEqual(
      resolveMacWebAuthnEntitlements(
        profile("<key>keychain-access-groups</key><array><string>OTHERTEAM1.*</string></array>"),
        configuration,
      ),
      { touchIdKeychainAccessGroup: undefined, browserPasskeys: false },
    );
    assert.deepStrictEqual(
      resolveMacWebAuthnEntitlements(
        profile(
          `<!-- ${teamWildcardGroups}
          <key>com.apple.developer.web-browser.public-key-credential</key><true/> -->
          <key>com.apple.developer.web-browser.public-key-credential</key><false/>`,
          teamWildcardGroups,
        ),
        configuration,
      ),
      { touchIdKeychainAccessGroup: undefined, browserPasskeys: false },
    );
    assert.deepStrictEqual(
      resolveMacWebAuthnEntitlements(
        profile(
          `${teamWildcardGroups}
          <key>com.apple.developer.web-browser.public-key-credential</key>
          <true/>`,
        ),
        configuration,
      ),
      {
        touchIdKeychainAccessGroup: "ABC1234567.com.t3tools.t3code.webauthn",
        browserPasskeys: true,
      },
    );

    const entitlements = renderMacPasskeyEntitlements(
      { ...configuration, rpDomains: ["clerk.example.com"], provisioningProfilePath: "" },
      resolveMacWebAuthnEntitlements(
        profile(
          `${teamWildcardGroups}<key>com.apple.developer.web-browser.public-key-credential</key><true/>`,
        ),
        configuration,
      ),
    );
    assert.match(
      entitlements,
      /<key>keychain-access-groups<\/key>\s*<array>\s*<string>ABC1234567\.com\.t3tools\.t3code\.webauthn<\/string>\s*<\/array>/u,
    );
    assert.match(
      entitlements,
      /<key>com\.apple\.developer\.web-browser\.public-key-credential<\/key>\s*<true\/>/u,
    );
  });

  it("keeps camera and microphone in Developer ID builds without a provisioning profile", () => {
    const entitlements = renderMacDeveloperIdEntitlements();

    assert.include(entitlements, "com.apple.security.device.audio-input");
    assert.include(entitlements, "com.apple.security.device.camera");
    assert.notInclude(entitlements, "com.apple.application-identifier");
    assert.notInclude(entitlements, "com.apple.developer.");
  });

  it.effect("inherits entitlements only when no provisioning profile is set", () =>
    Effect.gen(function* () {
      const developerId = yield* createBuildConfig("mac", "dmg", "1.2.3", true, false, undefined, {
        entitlementsPath: "/stage/entitlements.mac.plist",
        provisioningProfilePath: undefined,
      });
      const mac = developerId.mac as Record<string, unknown>;
      assert.equal(mac.entitlements, "/stage/entitlements.mac.plist");
      assert.equal(mac.entitlementsInherit, "/stage/entitlements.mac.plist");
      assert.notProperty(mac, "provisioningProfile");
      assert.notProperty(mac, "notarize");

      const passkey = yield* createBuildConfig("mac", "dmg", "1.2.3", true, false, undefined, {
        entitlementsPath: "/stage/entitlements.mac.plist",
        provisioningProfilePath: "/stage/app.provisionprofile",
      });
      const passkeyMac = passkey.mac as Record<string, unknown>;
      assert.equal(passkeyMac.provisioningProfile, "/stage/app.provisionprofile");
      assert.notProperty(passkeyMac, "entitlementsInherit");
    }).pipe(Effect.provideService(HostProcess.Platform, "darwin")),
  );

  it.effect("marks only ad-hoc macOS stage configs for the dev product name", () =>
    Effect.gen(function* () {
      const adHoc = yield* createBuildConfig(
        "mac",
        "dir",
        "1.2.3",
        false,
        false,
        undefined,
        undefined,
      );
      const signed = yield* createBuildConfig("mac", "dmg", "1.2.3", true, false, undefined, {
        entitlementsPath: "/stage/entitlements.mac.plist",
        provisioningProfilePath: undefined,
      });
      assert.equal((adHoc.mac as { identity?: string }).identity, "-");
      assert.notProperty(signed.mac as object, "identity");
      for (const config of [adHoc, signed]) {
        assert.equal(config.appId, "com.agentnative.app");
        assert.notProperty((config.mac as { extendInfo: object }).extendInfo, "CFBundleName");
      }
    }).pipe(Effect.provideService(HostProcess.Platform, "darwin")),
  );
  it.effect("signs Windows builds with signtool on Windows and the jsign hook elsewhere", () =>
    Effect.gen(function* () {
      const unsigned = yield* createBuildConfig(
        "win",
        "nsis",
        "1.2.3",
        false,
        false,
        undefined,
        undefined,
      );
      assert.notProperty(unsigned.win, "azureSignOptions");
      assert.notProperty(unsigned.win, "signtoolOptions");
      assert.notEqual(unsigned.forceCodeSigning, true);
      const signedWinConfig = (hostPlatform: string) =>
        createBuildConfig("win", "nsis", "1.2.3", true, false, undefined, undefined).pipe(
          Effect.map((config) => {
            assert.isTrue(config.forceCodeSigning);
            return config.win as Record<string, unknown>;
          }),
          Effect.provideService(HostProcess.Platform, hostPlatform),
        );

      const onWindows = yield* signedWinConfig("win32");
      assert.equal((onWindows.azureSignOptions as Record<string, unknown>).publisherName, "T3");
      assert.notProperty(onWindows, "signtoolOptions");

      const onLinux = yield* signedWinConfig("linux");
      assert.notProperty(onLinux, "azureSignOptions");
      const signtoolOptions = onLinux.signtoolOptions as Record<string, unknown>;
      assert.match(signtoolOptions.sign as string, /scripts[\\/]lib[\\/]windows-jsign\.ts$/);
      assert.deepStrictEqual(signtoolOptions.signingHashAlgorithms, ["sha256"]);
      assert.deepStrictEqual(signtoolOptions.publisherName, ["T3"]);
    }).pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: {
              AZURE_TRUSTED_SIGNING_PUBLISHER_NAME: "T3",
              AZURE_TRUSTED_SIGNING_ENDPOINT: "https://eus.codesigning.azure.net/",
              AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME: "profile",
              AZURE_TRUSTED_SIGNING_ACCOUNT_NAME: "account",
            },
          }),
        ),
      ),
    ),
  );

  it.effect("stages the Linux CLI archive verbatim with its SHA-256 sidecar", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-wsl-runtime-stage-" });
        const sourceArchivePath = yield* makeLinuxCliArchiveFixture({
          root,
          stem: "t3-1.2.3-linux-x64",
        });
        const stageAppDir = path.join(root, "app");
        const archivePath = path.join(stageAppDir, WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE.from);
        const hashPath = path.join(stageAppDir, WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE.from);

        yield* stageWslRuntimeArchive({ sourceArchivePath, archivePath, hashPath });

        const [source, staged] = yield* Effect.all([
          fs.readFile(sourceArchivePath),
          fs.readFile(archivePath),
        ]);
        assert.deepStrictEqual(staged, source);
        const hash = yield* fs.readFileString(hashPath);
        assert.equal(hash, `${NodeCrypto.createHash("sha256").update(source).digest("hex")}\n`);
      }),
    ),
  );

  it.effect("refuses to prune onnxruntime-node bindings that resolve outside the stage", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-stage-gvs-guard-" });
        const externalStore = path.join(root, "global-virtual-store/onnxruntime-node");
        const stageDir = path.join(root, "stage");

        yield* fs.makeDirectory(path.join(externalStore, "bin/napi-v6/linux/x64"), {
          recursive: true,
        });
        yield* fs.makeDirectory(path.join(externalStore, "bin/napi-v6/darwin/arm64"), {
          recursive: true,
        });
        yield* fs.writeFileString(
          path.join(externalStore, "bin/napi-v6/darwin/arm64/onnxruntime_binding.node"),
          "darwin-binary",
        );
        yield* fs.makeDirectory(path.join(stageDir, "node_modules"), { recursive: true });

        if (symlinksSupported) {
          yield* fs.symlink(externalStore, path.join(stageDir, "node_modules/onnxruntime-node"));

          const exit = yield* Effect.exit(pruneOnnxBindings(stageDir, "linux", "x64"));
          assert.isTrue(Exit.isFailure(exit));
          if (Exit.isFailure(exit)) {
            const err = Cause.squash(exit.cause);
            assert.instanceOf(err, StagePackageMutationOutsideStageError);
          }
          assert.isTrue(
            yield* fs.exists(
              path.join(externalStore, "bin/napi-v6/darwin/arm64/onnxruntime_binding.node"),
            ),
          );

          yield* fs.remove(path.join(stageDir, "node_modules/onnxruntime-node"));
        }

        const localStore = path.join(
          stageDir,
          "node_modules/.pnpm/onnxruntime-node@1.0.0/node_modules/onnxruntime-node",
        );
        yield* fs.makeDirectory(path.join(localStore, "bin/napi-v6/linux/x64"), {
          recursive: true,
        });
        yield* fs.makeDirectory(path.join(localStore, "bin/napi-v6/linux/arm64"), {
          recursive: true,
        });
        yield* fs.makeDirectory(path.join(localStore, "bin/napi-v6/darwin/arm64"), {
          recursive: true,
        });
        if (symlinksSupported) {
          yield* fs.symlink(localStore, path.join(stageDir, "node_modules/onnxruntime-node"));
        } else {
          yield* fs.copy(localStore, path.join(stageDir, "node_modules/onnxruntime-node"));
        }

        yield* pruneOnnxBindings(stageDir, "linux", "x64");
        assert.isTrue(
          yield* fs.exists(
            path.join(stageDir, "node_modules/onnxruntime-node/bin/napi-v6/linux/x64"),
          ),
        );
        assert.isFalse(
          yield* fs.exists(
            path.join(stageDir, "node_modules/onnxruntime-node/bin/napi-v6/linux/arm64"),
          ),
        );
        assert.isFalse(
          yield* fs.exists(path.join(stageDir, "node_modules/onnxruntime-node/bin/napi-v6/darwin")),
        );
      }),
    ),
  );

  it.effect("keeps only the ONNX dylib the macOS binding loads", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const stageDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-stage-onnx-dylib-" });
        const machineDir = path.join(
          stageDir,
          "node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64",
        );
        yield* fs.makeDirectory(machineDir, { recursive: true });
        for (const file of [
          "onnxruntime_binding.node",
          "libonnxruntime.1.dylib",
          "libonnxruntime.1.31.1.dylib",
        ]) {
          yield* fs.writeFileString(path.join(machineDir, file), file);
        }

        yield* pruneOnnxBindings(stageDir, "mac", "arm64");

        assert.deepStrictEqual((yield* fs.readDirectory(machineDir)).toSorted(), [
          "libonnxruntime.1.dylib",
          "onnxruntime_binding.node",
        ]);
      }),
    ),
  );
});
