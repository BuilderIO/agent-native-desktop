// @effect-diagnostics nodeBuiltinImport:off -- Node test fixtures verify the packaged Builder.io runtime layout without running Effect fibers.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { BUILDER_RUNTIME_RESOURCE_DIR } from "@t3tools/shared/builderRuntime";
import {
  BUILDER_RUNTIME_ENTRY,
  BUILDER_RUNTIME_LAUNCHER,
  BUILDER_RUNTIME_LAUNCHER_MARKER,
  BUILDER_RUNTIME_PACKAGE,
  BUILDER_RUNTIME_VERSION,
  assertBuilderRuntimeDestination,
  installBuilderRuntimeFromTarball,
  renderBuilderRuntimeLauncher,
  sha512Base64,
} from "./builder-runtime.ts";

/** A tarball shaped like the published package: package.json plus the self-contained CLI bundle. */
const makeFixtureTarball = async (root: string): Promise<Uint8Array> => {
  const source = NodePath.join(root, "source/package");
  await NodeFSP.mkdir(NodePath.join(source, "dist/bundle"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(source, "package.json"),
    `${JSON.stringify({ name: BUILDER_RUNTIME_PACKAGE, version: BUILDER_RUNTIME_VERSION, bin: { pi: "dist/bundle/cli.js" } })}\n`,
  );
  await NodeFSP.writeFile(NodePath.join(source, "dist/bundle/cli.js"), "console.log('fixture');\n");
  const archive = NodePath.join(root, "fixture.tgz");
  const tar = NodeChildProcess.spawnSync(
    "/usr/bin/tar",
    ["-czf", archive, "-C", NodePath.dirname(source), "package"],
    { encoding: "utf8" },
  );
  expect(tar.status).toBe(0);
  return new Uint8Array(await NodeFSP.readFile(archive));
};

let root: string;
beforeEach(async () => {
  root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "builder-runtime-"));
});
afterEach(async () => {
  await NodeFSP.rm(root, { recursive: true, force: true });
});

describe("the packaged Builder.io runtime", () => {
  it("resolves next to the app with no Node.js or npm on PATH", async () => {
    const app = NodePath.join(root, "Agent-Native.app");
    const resources = NodePath.join(app, "Contents/Resources");
    const macos = NodePath.join(app, "Contents/MacOS");
    // The build stages into the build's resources folder; electron-builder installs it as the app's Resources entry.
    const destination = NodePath.join(
      root,
      "stage/apps/desktop/resources",
      BUILDER_RUNTIME_RESOURCE_DIR,
    );
    await NodeFSP.mkdir(macos, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(app, "Contents/Info.plist"),
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Agent-Native</string></dict></plist>',
    );
    // Stands in for the app's own Electron executable, which is Node under ELECTRON_RUN_AS_NODE.
    await NodeFSP.writeFile(
      NodePath.join(macos, "Agent-Native"),
      '#!/bin/sh\nprintf "run-as-node=%s\\n" "$ELECTRON_RUN_AS_NODE"\nfor argument in "$@"; do printf "arg=%s\\n" "$argument"; done\n',
      { mode: 0o755 },
    );

    assertBuilderRuntimeDestination(destination);
    await installBuilderRuntimeFromTarball({
      tarball: await makeFixtureTarball(root),
      destination,
    });

    const staged = NodePath.join(destination, BUILDER_RUNTIME_LAUNCHER);
    expect((await NodeFSP.stat(staged)).mode & 0o111).not.toBe(0);
    expect(await NodeFSP.readFile(staged, "utf8")).toContain(BUILDER_RUNTIME_LAUNCHER_MARKER);
    expect(
      await NodeFSP.access(NodePath.join(destination, BUILDER_RUNTIME_ENTRY)).then(
        () => true,
        () => false,
      ),
    ).toBe(true);

    const installed = NodePath.join(resources, BUILDER_RUNTIME_RESOURCE_DIR);
    await NodeFSP.cp(destination, installed, { recursive: true });

    // An empty PATH proves resolution never falls back to a system `node`, `npm` or `npx`.
    const probe = NodeChildProcess.spawnSync(
      NodePath.join(installed, BUILDER_RUNTIME_LAUNCHER),
      ["--version"],
      { encoding: "utf8", env: { PATH: "", ELECTRON_RUN_AS_NODE: "0" } },
    );
    expect(probe.status, probe.stderr).toBe(0);
    expect(probe.stdout).toContain("run-as-node=1");
    const entryArgument = probe.stdout
      .split("\n")
      .find((line) => line.startsWith("arg="))!
      .slice("arg=".length);
    expect(NodePath.normalize(entryArgument)).toBe(NodePath.join(installed, BUILDER_RUNTIME_ENTRY));
    expect(probe.stdout).toContain("arg=--version");
  });

  it("cannot replace a destination outside the build's own resources folder", () => {
    for (const destination of [
      "builder-runtime",
      "/",
      NodeOS.tmpdir(),
      "/tmp/other",
      "/tmp/prod-resources/app",
    ])
      expect(() => assertBuilderRuntimeDestination(destination)).toThrow();
    expect(() =>
      assertBuilderRuntimeDestination("/build/stage/apps/desktop/resources/builder-runtime"),
    ).not.toThrow();
    expect(() =>
      assertBuilderRuntimeDestination("/build/app/prod-resources/builder-runtime"),
    ).not.toThrow();
  });

  it("names the same resource folder the server looks in, and hashes with sha512", () => {
    expect(renderBuilderRuntimeLauncher().startsWith("#!/bin/sh")).toBe(true);
    expect(sha512Base64(new Uint8Array([1, 2, 3]))).toMatch(/^sha512-[A-Za-z0-9+/]+=*$/);
    expect(BUILDER_RUNTIME_ENTRY.startsWith(`node_modules/${BUILDER_RUNTIME_PACKAGE}/`)).toBe(true);
  });
});
