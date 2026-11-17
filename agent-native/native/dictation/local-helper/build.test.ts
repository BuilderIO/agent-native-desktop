import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  statfs: vi.fn(async () => ({ bavail: 16 * 1024 ** 3, bsize: 1 })),
}));
import {
  buildLocalVoiceHelper,
  LOCAL_VOICE_NOTICES,
  LOCAL_VOICE_RUNTIME_REVISION,
} from "./build.ts";

const fixtures: string[] = [];
afterEach(async () => {
  await Promise.all(
    fixtures.splice(0).map((path) => NodeFSP.rm(path, { recursive: true, force: true })),
  );
});

async function fixture() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "voice-helper-build-test-"));
  fixtures.push(root);
  const output = NodePath.join(root, "resources", "native");
  const temporaryRoot = NodePath.join(root, "scratch");
  await NodeFSP.mkdir(temporaryRoot);
  return { output, temporaryRoot, source: NodePath.join(root, "transcribe.cpp") };
}

const inspect = () => ({ revision: LOCAL_VOICE_RUNTIME_REVISION, dirty: false });

it("keeps CMake output outside packaged resources and removes scratch after staging", async () => {
  const paths = await fixture();
  let buildDirectory: string | undefined;
  const run = vi.fn(async (_command: string, args: string[]) => {
    if (args[0] === "-S") {
      const buildIndex = args.indexOf("-B");
      buildDirectory = args[buildIndex + 1];
      if (!buildDirectory) throw new Error("CMake build path missing");
      await NodeFSP.mkdir(buildDirectory, { recursive: true });
    } else if (args[0] === "--build") {
      const build = args[1];
      if (!build) throw new Error("CMake build path missing");
      await NodeFSP.writeFile(NodePath.join(build, "local-voice-helper"), "helper", {
        mode: 0o700,
      });
    } else {
      throw new Error("Unexpected CMake invocation");
    }
  });

  await buildLocalVoiceHelper({ ...paths, inspect, run });

  expect(buildDirectory).toBeDefined();
  expect(buildDirectory?.startsWith(paths.temporaryRoot)).toBe(true);
  expect(await NodeFSP.readdir(paths.output)).toEqual(["licenses", "local-voice-helper"]);
  expect(await NodeFSP.readdir(paths.temporaryRoot)).toEqual([]);
  const helper = await NodeFSP.stat(NodePath.join(paths.output, "local-voice-helper"));
  expect(helper.size).toBe(6);
  expect(helper.mode & 0o111).toBeGreaterThan(0);
  const helperSource = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
  for (const file of LOCAL_VOICE_NOTICES) {
    const copied = NodePath.join(paths.output, "licenses", "local-voice", file);
    expect(await NodeFSP.readFile(copied, "utf8")).toBe(
      await NodeFSP.readFile(
        NodePath.join(helperSource, file === "MODEL-LICENSES.md" ? ".." : ".", file),
        "utf8",
      ),
    );
  }
});

it("removes only its temporary build directory when CMake fails", async () => {
  const paths = await fixture();
  const run = vi.fn(async (_command: string, args: string[]) => {
    if (args[0] === "-S") {
      const buildIndex = args.indexOf("-B");
      const build = args[buildIndex + 1];
      if (!build) throw new Error("CMake build path missing");
      await NodeFSP.mkdir(build, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(build, "intermediate.o"), "object");
      return;
    }
    throw new Error("Synthetic CMake failure");
  });

  await expect(buildLocalVoiceHelper({ ...paths, inspect, run })).rejects.toThrow(
    "Synthetic CMake failure",
  );

  expect(await NodeFSP.readdir(paths.temporaryRoot)).toEqual([]);
  expect(await NodeFSP.readdir(paths.output)).toEqual([]);
});

it("refuses to build below the disk floor before invoking CMake", async () => {
  vi.mocked(NodeFSP.statfs).mockResolvedValueOnce({ bavail: 0, bsize: 1 } as never);
  const paths = await fixture();
  const run = vi.fn();
  await expect(buildLocalVoiceHelper({ ...paths, inspect, run })).rejects.toThrow(
    "Not enough disk space to build speech helper",
  );
  expect(run).not.toHaveBeenCalled();
  expect(await NodeFSP.readdir(paths.output)).toEqual([]);
});
