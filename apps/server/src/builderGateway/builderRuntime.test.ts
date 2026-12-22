// oxlint-disable effecttsgo/node-builtin-import -- Temporary directories and a fake child process.
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  BUILDER_RUNTIME_ENTRY,
  BUILDER_RUNTIME_PACKAGE,
  BUILDER_RUNTIME_RESOURCE_DIR,
  BUILDER_RUNTIME_VERSION,
} from "@t3tools/shared/builderRuntime";

import {
  builderRuntimeBinaryPath,
  bundledBuilderRuntimeEntry,
  ensureBuilderRuntime,
} from "./builderRuntime.ts";

let dir: string;
beforeEach(async () => {
  dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "builder-runtime-"));
});
afterEach(async () => {
  await NodeFSP.rm(dir, { recursive: true, force: true });
});

const fakeNpm = (outcome: { code: number; stderr?: string; error?: NodeJS.ErrnoException }) => {
  const calls: string[][] = [];
  const spawn = (args: ReadonlyArray<string>) => {
    calls.push([...args]);
    const child = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
      stderr: NodeEvents.EventEmitter & { setEncoding: () => void };
      kill: () => void;
    };
    child.stderr = Object.assign(new NodeEvents.EventEmitter(), { setEncoding: () => undefined });
    child.kill = () => undefined;
    setImmediate(async () => {
      if (outcome.error) {
        child.emit("error", outcome.error);
        return;
      }
      if (outcome.stderr) child.stderr.emit("data", outcome.stderr);
      if (outcome.code === 0) {
        const binary = builderRuntimeBinaryPath(dir, "darwin");
        await NodeFSP.mkdir(NodePath.dirname(binary), { recursive: true });
        await NodeFSP.writeFile(binary, "#!/bin/sh\n");
      }
      child.emit("close", outcome.code);
    });
    return child as never;
  };
  return { spawn, calls };
};

describe("ensureBuilderRuntime", () => {
  it("installs the pinned package once and returns its executable", async () => {
    const npm = fakeNpm({ code: 0 });
    const binary = await ensureBuilderRuntime(dir, "darwin", npm.spawn);
    expect(binary).toBe(builderRuntimeBinaryPath(dir, "darwin"));
    expect(npm.calls[0]).toContain(`${BUILDER_RUNTIME_PACKAGE}@${BUILDER_RUNTIME_VERSION}`);
    expect(npm.calls[0]).toContain("--ignore-scripts");

    await ensureBuilderRuntime(dir, "darwin", npm.spawn);
    expect(npm.calls).toHaveLength(1);
  });

  it("explains a missing Node.js without naming the runtime", async () => {
    const error = Object.assign(new Error("spawn npm ENOENT"), {
      code: "ENOENT",
    }) as NodeJS.ErrnoException;
    const npm = fakeNpm({ code: 1, error });
    await expect(ensureBuilderRuntime(dir, "darwin", npm.spawn)).rejects.toThrow(
      "Builder.io needs Node.js 22 or newer on this computer.",
    );
  });

  it("reports the end of npm's output when the install fails", async () => {
    const npm = fakeNpm({ code: 1, stderr: "npm error network timeout" });
    await expect(ensureBuilderRuntime(dir, "darwin", npm.spawn)).rejects.toThrow(
      "npm error network timeout",
    );
  });

  // The app carries the runtime in its own bundle, so a packaged install never needs npm or Node.js.
  it("runs the runtime the app already ships, without installing anything", async () => {
    const runtimeDir = NodePath.join(dir, "state");
    const bundled = NodePath.join(
      dir,
      "Resources",
      BUILDER_RUNTIME_RESOURCE_DIR,
      BUILDER_RUNTIME_ENTRY,
    );
    await NodeFSP.mkdir(NodePath.dirname(bundled), { recursive: true });
    await NodeFSP.writeFile(bundled, "console.log('fixture');\n");
    const npm = fakeNpm({ code: 1 });

    const binary = await ensureBuilderRuntime(runtimeDir, "darwin", npm.spawn, bundled);

    expect(binary).toBe(builderRuntimeBinaryPath(runtimeDir, "darwin"));
    expect(npm.calls).toHaveLength(0);
    // The launcher lives beside the user's data and runs the bundled entry on the app's own Node.
    const launcher = await NodeFSP.readFile(binary, "utf8");
    expect(launcher).toContain("ELECTRON_RUN_AS_NODE=1");
    expect(launcher).toContain(bundled);
    expect((await NodeFSP.stat(binary)).mode & 0o111).not.toBe(0);
  });

  it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "offers only packaged rg when managed Pi has no search tool",
    async () => {
      const resources = NodePath.join(dir, "Builder's App", "Contents", "Resources");
      const entry = bundledBuilderRuntimeEntry(resources, "darwin");
      if (!entry) throw new Error("Expected a packaged entry");
      const sdk = NodePath.join(
        resources,
        "node_modules",
        "@cursor",
        `sdk-darwin-${HostProcess.Architecture.defaultValue()}`,
        "bin",
      );
      const rg = NodePath.join(sdk, "rg");
      const state = NodePath.join(dir, "app state");
      await NodeFSP.mkdir(NodePath.dirname(entry), { recursive: true });
      await NodeFSP.mkdir(sdk, { recursive: true });
      await NodeFSP.writeFile(
        entry,
        `
      const run = (tool) => require("node:child_process").spawnSync(tool, ["--version"], { encoding: "utf8" });
      const search = run("rg");
      console.log(JSON.stringify([search.stdout?.trim() ?? search.error.code, run("cursorsandbox").error?.code, process.env.PATH]));
    `,
      );
      await NodeFSP.writeFile(NodePath.join(sdk, "cursorsandbox"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755,
      });
      const install = () =>
        ensureBuilderRuntime(state, "darwin", fakeNpm({ code: 1 }).spawn, entry);
      const binary = await install();
      const agentDir = NodePath.join(dir, "builder-pi");
      const probe = (path: string) =>
        JSON.parse(
          NodeChildProcess.execFileSync(binary, [], {
            env: { PATH: path, HOME: dir, PI_CODING_AGENT_DIR: agentDir },
            encoding: "utf8",
          }),
        );
      expect(probe("")).toEqual(["ENOENT", "ENOENT", ""]);
      await NodeFSP.writeFile(rg, "#!/bin/sh\necho packaged\n", { mode: 0o644 });
      await install();
      expect(probe("")).toEqual(["ENOENT", "ENOENT", ""]);
      await NodeFSP.chmod(rg, 0o755);
      await install();
      expect(probe("")).toEqual(["packaged", "ENOENT", expect.any(String)]);
      await NodeFSP.writeFile(NodePath.join(dir, "rg"), "#!/bin/sh\necho explicit\n", {
        mode: 0o755,
      });
      expect(probe(dir)).toEqual(["explicit", "ENOENT", dir]);
      const cache = NodePath.join(agentDir, "bin");
      await NodeFSP.mkdir(cache, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(cache, "rg"), "#!/bin/sh\necho cached\n", {
        mode: 0o755,
      });
      // Pi checks its own cache first. Leave the launcher environment alone in that case.
      expect(probe("")).toEqual(["ENOENT", "ENOENT", ""]);
      await NodeFSP.unlink(NodePath.join(cache, "rg"));
      await NodeFSP.unlink(rg);
      expect(probe("")).toEqual(["ENOENT", "ENOENT", ""]);
    },
  );

  describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("after the app moves", () => {
    const arch = HostProcess.Architecture.defaultValue();
    const sdkBin = (resources: string, sdkArch: string = arch) =>
      NodePath.join(resources, "node_modules", "@cursor", `sdk-darwin-${sdkArch}`, "bin");

    const writeApp = async (location: string, options: { rg?: boolean; sdkArch?: string } = {}) => {
      const resources = NodePath.join(dir, location, "Contents", "Resources");
      const entry = bundledBuilderRuntimeEntry(resources, "darwin");
      if (!entry) throw new Error("Expected a packaged entry");
      const sdk = sdkBin(resources, options.sdkArch);
      await NodeFSP.mkdir(NodePath.dirname(entry), { recursive: true });
      await NodeFSP.mkdir(sdk, { recursive: true });
      await NodeFSP.writeFile(
        entry,
        `
          const run = (tool) => require("node:child_process").spawnSync(tool, ["--version"], { encoding: "utf8" });
          const search = run("rg");
          console.log(JSON.stringify([search.stdout?.trim() ?? search.error.code, run("cursorsandbox").error?.code]));
        `,
      );
      await NodeFSP.writeFile(NodePath.join(sdk, "cursorsandbox"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755,
      });
      if (options.rg !== false) {
        await NodeFSP.writeFile(NodePath.join(sdk, "rg"), "#!/bin/sh\necho packaged\n", {
          mode: 0o755,
        });
      }
      return { entry, rg: NodePath.join(sdk, "rg"), root: NodePath.join(dir, location) };
    };

    const install = (entry: string) =>
      ensureBuilderRuntime(
        NodePath.join(dir, "app state"),
        "darwin",
        fakeNpm({ code: 1 }).spawn,
        entry,
      );
    const link = () => NodePath.join(dir, "app state", "search-bin", "rg");
    const probe = (binary: string, path: string) =>
      JSON.parse(
        NodeChildProcess.execFileSync(binary, [], {
          env: { PATH: path, HOME: dir, PI_CODING_AGENT_DIR: NodePath.join(dir, "builder-pi") },
          encoding: "utf8",
        }),
      );

    it("repoints a dangling rg link at the app's new location", async () => {
      const before = await writeApp("Location A");
      await install(before.entry);
      await NodeFSP.rm(before.root, { recursive: true });
      const after = await writeApp(`Builder's "Café アプリ" $HOME`);

      const binary = await install(after.entry);

      expect(await NodeFSP.readlink(link())).toBe(after.rg);
      expect(probe(binary, "")).toEqual(["packaged", "ENOENT"]);
      // A system rg, where one exists, still wins over the packaged one.
      const systemRg = await NodeFSP.access("/usr/bin/rg").then(
        () => true,
        () => false,
      );
      expect(probe(binary, "/usr/bin:/bin")).toEqual([
        systemRg ? expect.any(String) : "packaged",
        "ENOENT",
      ]);
    });

    it("replaces the link a build for the other architecture left", async () => {
      const otherArch = arch === "arm64" ? "x64" : "arm64";
      const before = await writeApp("Other", { sdkArch: otherArch });
      const state = NodePath.dirname(link());
      await NodeFSP.mkdir(state, { recursive: true });
      await NodeFSP.symlink(before.rg, link());
      const after = await writeApp("Native");

      const binary = await install(after.entry);

      expect(await NodeFSP.readlink(link())).toBe(after.rg);
      expect(probe(binary, "")).toEqual(["packaged", "ENOENT"]);
    });

    it.each(["regular file", "foreign symlink"])("never replaces a %s", async (kind) => {
      const app = await writeApp("App");
      const foreign = NodePath.join(dir, "elsewhere", "rg");
      await NodeFSP.mkdir(NodePath.dirname(link()), { recursive: true });
      if (kind === "regular file") {
        await NodeFSP.writeFile(link(), "#!/bin/sh\necho mine\n", { mode: 0o755 });
      } else {
        await NodeFSP.symlink(foreign, link());
      }

      const binary = await install(app.entry);

      expect(await NodeFSP.readFile(binary, "utf8")).not.toContain("search_bin");
      expect(probe(binary, "")).toEqual(["ENOENT", "ENOENT"]);
      if (kind === "regular file") {
        expect(await NodeFSP.readFile(link(), "utf8")).toContain("echo mine");
      } else {
        expect(await NodeFSP.readlink(link())).toBe(foreign);
      }
    });

    it("drops the search fallback when the new bundle has no rg", async () => {
      const before = await writeApp("With rg");
      await install(before.entry);
      const after = await writeApp("Without rg", { rg: false });

      // The old copy is still on disk, so the stale link would resolve if it were exported.
      const binary = await install(after.entry);

      expect(await NodeFSP.readFile(binary, "utf8")).not.toContain("search_bin");
      expect(probe(binary, "")).toEqual(["ENOENT", "ENOENT"]);
    });
  });

  it("ignores a bundled entry that the app does not actually carry", async () => {
    const npm = fakeNpm({ code: 0 });
    const bundled = NodePath.join(
      dir,
      "Resources",
      BUILDER_RUNTIME_RESOURCE_DIR,
      BUILDER_RUNTIME_ENTRY,
    );

    const binary = await ensureBuilderRuntime(dir, "darwin", npm.spawn, bundled);

    expect(binary).toBe(builderRuntimeBinaryPath(dir, "darwin"));
    expect(npm.calls).toHaveLength(1);
  });
});
describe("bundledBuilderRuntimeEntry", () => {
  it("points at the runtime entry inside the app's Resources", () => {
    expect(
      bundledBuilderRuntimeEntry("/Applications/Agent-Native.app/Contents/Resources", "darwin"),
    ).toBe(
      `/Applications/Agent-Native.app/Contents/Resources/${BUILDER_RUNTIME_RESOURCE_DIR}/${BUILDER_RUNTIME_ENTRY}`,
    );
    expect(bundledBuilderRuntimeEntry(undefined, "darwin")).toBeUndefined();
    expect(bundledBuilderRuntimeEntry("", "darwin")).toBeUndefined();
    // Only macOS carries the runtime today, so every other platform keeps the per-user install.
    expect(bundledBuilderRuntimeEntry("/Resources", "win32")).toBeUndefined();
    expect(bundledBuilderRuntimeEntry("/Resources", "linux")).toBeUndefined();
  });
});
