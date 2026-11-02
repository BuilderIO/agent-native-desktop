import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  buildLocalVoiceResources,
  LOCAL_VOICE_RESOURCE_FILES,
  LOCAL_VOICE_RUNTIME_REVISION,
} from "./build-local-voice.ts";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => NodeFSP.rm(directory, { recursive: true, force: true })),
  );
});

async function fixture() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-voice-build-"));
  directories.push(root);
  return {
    root,
    output: NodePath.join(root, "resources", "native"),
    source: NodePath.join(root, "transcribe.cpp"),
    builderScript: NodePath.join(root, "build.ts"),
  };
}

const pinnedClean = () => ({ revision: LOCAL_VOICE_RUNTIME_REVISION, dirty: false });

it("fails native resource staging when the explicit pinned source is absent", async () => {
  const paths = await fixture();
  const run = vi.fn();
  await expect(buildLocalVoiceResources({ ...paths, source: undefined, run })).rejects.toThrow(
    "AGENT_NATIVE_VOICE_RUNTIME_SOURCE",
  );
  expect(run).not.toHaveBeenCalled();
});

it("builds and verifies the helper and all license notices in packaged native resources", async () => {
  const paths = await fixture();
  const inspectSource = vi.fn(pinnedClean);
  const run = vi.fn(async (command: string, args: string[]) => {
    expect(command).toBe(process.execPath);
    expect(args).toEqual([
      NodePath.resolve(paths.builderScript),
      NodePath.resolve(paths.source),
      NodePath.resolve(paths.output),
    ]);
    for (const relative of LOCAL_VOICE_RESOURCE_FILES) {
      const destination = NodePath.join(paths.output, relative);
      await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
      await NodeFSP.writeFile(destination, "staged fixture", {
        mode: relative === "local-voice-helper" ? 0o700 : 0o600,
      });
    }
  });

  await buildLocalVoiceResources({
    ...paths,
    source: paths.source,
    inspectSource,
    run,
  });

  expect(run).toHaveBeenCalledTimes(1);
  expect(inspectSource).toHaveBeenCalledTimes(2);
  for (const relative of LOCAL_VOICE_RESOURCE_FILES)
    expect(await NodeFSP.stat(NodePath.join(paths.output, relative))).toMatchObject({
      size: 14,
    });
});

it("rejects a dirty or unpinned runtime instead of reusing stale helper resources", async () => {
  const paths = await fixture();
  const run = vi.fn();
  const inspectSource = vi.fn(() => ({ revision: "wrong-revision", dirty: true }));
  await expect(
    buildLocalVoiceResources({
      ...paths,
      source: paths.source,
      inspectSource,
      run,
    }),
  ).rejects.toThrow("clean at the pinned revision");
  expect(run).not.toHaveBeenCalled();
});

it("rejects resource staging if the helper or any required notice was omitted", async () => {
  const paths = await fixture();
  const run = vi.fn(async (_command: string, _args: string[]) => {
    const notice = NodePath.join(paths.output, LOCAL_VOICE_RESOURCE_FILES[1]);
    await NodeFSP.mkdir(NodePath.dirname(notice), { recursive: true });
    await NodeFSP.writeFile(notice, "notice");
  });
  await expect(
    buildLocalVoiceResources({
      ...paths,
      source: paths.source,
      inspectSource: pinnedClean,
      run,
    }),
  ).rejects.toThrow("Local voice resource is missing or invalid: local-voice-helper");
});
