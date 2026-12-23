// oxlint-disable effecttsgo/node-builtin-import -- Node test fixtures verify the packaged Builder.io runtime layout without running Effect fibers.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  BUILDER_RUNTIME_DEPS_DIR,
  BUILDER_RUNTIME_ENTRY,
  BUILDER_RUNTIME_LAUNCHER_MARKER,
  BUILDER_RUNTIME_PACKAGE,
  BUILDER_RUNTIME_RESOURCE_DIR,
  BUILDER_RUNTIME_VERSION,
  renderBuilderRuntimeLauncher,
} from "@t3tools/shared/builderRuntime";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  assertBuilderRuntimeDestination,
  installBuilderRuntimeFromTarball,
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

/** A tarball shaped like jiti's published package. */
const makeJitiTarball = async (root: string): Promise<Uint8Array> => {
  const source = NodePath.join(root, "jiti-source/package");
  await NodeFSP.mkdir(NodePath.join(source, "lib"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(source, "package.json"),
    '{"name":"jiti","main":"lib/jiti.cjs"}\n',
  );
  await NodeFSP.writeFile(NodePath.join(source, "lib/jiti.cjs"), "module.exports = () => {};\n");
  const archive = NodePath.join(root, "jiti.tgz");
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
  it("stages the runtime tree, its manifest and its CLI entry from the tarball", async () => {
    // The build stages into the build's resources folder; electron-builder installs it as the app's Resources entry.
    const destination = NodePath.join(
      root,
      "stage/apps/desktop/resources",
      BUILDER_RUNTIME_RESOURCE_DIR,
    );
    await installBuilderRuntimeFromTarball({
      tarball: await makeFixtureTarball(root),
      jitiTarball: await makeJitiTarball(root),
      destination,
    });
    // The bundle require()s jiti to load the desktop's TypeScript Pi extension; without it every turn exits.
    expect(
      JSON.parse(
        await NodeFSP.readFile(
          NodePath.join(destination, BUILDER_RUNTIME_DEPS_DIR, "jiti/package.json"),
          "utf8",
        ),
      ).name,
    ).toBe("jiti");

    expect(
      await NodeFSP.access(NodePath.join(destination, BUILDER_RUNTIME_ENTRY)).then(
        () => true,
        () => false,
      ),
    ).toBe(true);
    // The runtime keeps the tarball's own layout: electron-builder drops a `node_modules` folder.
    expect(BUILDER_RUNTIME_ENTRY.startsWith("package/")).toBe(true);
    expect(
      await NodeFSP.access(NodePath.join(destination, "node_modules")).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    // Nothing inside the app bundle has to be executable: the launcher is written beside the user's data.
    expect(
      await NodeFSP.access(NodePath.join(destination, "package/dist/bundle")).then(
        () => true,
        () => false,
      ),
    ).toBe(true);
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

  it("runs the bundled entry on the app's own executable with no node, npm or npx on PATH", async () => {
    // Stands in for the app's own binary, which is Node under ELECTRON_RUN_AS_NODE.
    const executable = NodePath.join(root, "Agent-Native");
    await NodeFSP.writeFile(
      executable,
      '#!/bin/sh\nprintf "run-as-node=%s\\n" "$ELECTRON_RUN_AS_NODE"\nprintf "node-path=%s\\n" "$NODE_PATH"\nfor argument in "$@"; do printf "arg=%s\\n" "$argument"; done\n',
      { mode: 0o755 },
    );
    const entry = NodePath.join(root, "builder-runtime", BUILDER_RUNTIME_ENTRY);
    await NodeFSP.mkdir(NodePath.dirname(entry), { recursive: true });
    await NodeFSP.writeFile(entry, "console.log('fixture');\n");

    const launcher = NodePath.join(root, "state/node_modules/.bin/pi");
    await NodeFSP.mkdir(NodePath.dirname(launcher), { recursive: true });
    await NodeFSP.writeFile(
      launcher,
      renderBuilderRuntimeLauncher({ executable, entry }, "darwin"),
      {
        mode: 0o755,
      },
    );
    expect(await NodeFSP.readFile(launcher, "utf8")).toContain(BUILDER_RUNTIME_LAUNCHER_MARKER);

    const probe = NodeChildProcess.spawnSync(launcher, ["--version"], {
      encoding: "utf8",
      env: { PATH: "", ELECTRON_RUN_AS_NODE: "0" },
    });
    expect(probe.status, probe.stderr).toBe(0);
    expect(probe.stdout).toContain("run-as-node=1");
    expect(probe.stdout).toContain(
      `node-path=${NodePath.join(root, "builder-runtime", BUILDER_RUNTIME_DEPS_DIR)}\n`,
    );
    expect(probe.stdout.split("\n").filter((line) => line.startsWith("arg="))).toEqual([
      `arg=${entry}`,
      "arg=--version",
    ]);
  });

  it("writes a batch file on Windows that survives cmd.exe's own rules", () => {
    const root = "C:\\Users\\100% José\\Programs (x86)\\Agent-Native";
    const launcher = renderBuilderRuntimeLauncher(
      {
        executable: `${root}\\Agent-Native.exe`,
        entry: `${root}\\resources\\builder-runtime\\package\\dist\\bundle\\cli.js`,
      },
      "win32",
    ).split("\r\n");
    const escaped = root.replace("%", "%%");
    expect(launcher).toContain(
      `"${escaped}\\Agent-Native.exe" "${escaped}\\resources\\builder-runtime\\package\\dist\\bundle\\cli.js" %*`,
    );
    expect(launcher).toContain(
      `set "NODE_PATH=${escaped}\\resources\\builder-runtime\\deps;%NODE_PATH%"`,
    );
    expect(launcher).toContain("chcp 65001 >nul");
    expect(launcher.filter((line) => /^if .*\($/.test(line))).toEqual([]);
  });

  it("hashes with sha512 and names the runtime package's own entry", () => {
    expect(sha512Base64(new Uint8Array([1, 2, 3]))).toMatch(/^sha512-[A-Za-z0-9+/]+=*$/);
    expect(BUILDER_RUNTIME_ENTRY).toBe("package/dist/bundle/cli.js");
  });
});
