// @effect-diagnostics nodeBuiltinImport:off - Temporary directories and a fake child process.
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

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
