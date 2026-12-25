// oxlint-disable effecttsgo/node-builtin-import -- Use a disposable Studio export without starting npm or Rust.
import { editorSourceById } from "@agent-native/shell/editorSources";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { buildOpenDaw, type OpenDawBuild } from "./OpenDawBuild.ts";

it("requires Studio's worklet, the Rust engine, all device modules and separate mastering build", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "open daw-"));
  const spec = editorSourceById("opendaw")!;
  const workspace = tmp.path;
  const webDir = NodePath.join(workspace, spec.webDir);
  const dist = NodePath.join(webDir, "dist");
  const outDir = NodePath.join(workspace, "edition");
  const engine = NodePath.join(dist, "wasm-engine/wasm");
  const plugins = NodePath.join(engine, "plugins");
  const mastering = NodePath.join(workspace, "packages/studio/matchering/dist");
  const run = vi.fn<OpenDawBuild["run"]>().mockResolvedValue("");
  const build = () => buildOpenDaw({ run, spec, workspace, webDir, outDir });
  const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  await NodeFSP.mkdir(plugins, { recursive: true });
  await NodeFSP.mkdir(mastering, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(workspace, "LICENSE"), "AGPL");
  for (const name of [
    "index.html",
    "build-info.json",
    "wasm-processor.id.js",
    "processors.id.js",
    ".htaccess",
    "index.html.br",
    "wasm-engine/file.js.map",
  ]) {
    await NodeFSP.writeFile(NodePath.join(dist, name), name);
  }
  for (const name of ["stretch_wasm", "opendrum_wasm"]) {
    await NodeFSP.writeFile(NodePath.join(engine, name + ".wasm"), wasm);
  }
  await expect(build()).rejects.toThrow("device bundle");
  expect(
    run.mock.calls.map(([, cwd, program, args, options]) => [cwd, program, args, options.env.CI]),
  ).toEqual([
    [workspace, "npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], undefined],
    [
      workspace,
      "npm",
      ["run", "build", "--", "--filter=@opendaw/app-studio", "--env-mode=loose"],
      undefined,
    ],
  ]);
  for (let i = 0; i < 53; i++) {
    await NodeFSP.writeFile(NodePath.join(plugins, `device_${i}.wasm`), wasm);
  }
  await NodeFSP.writeFile(NodePath.join(engine, "engine.wasm"), "broken");
  await expect(build()).rejects.toThrow("engine.wasm");
  await NodeFSP.writeFile(NodePath.join(engine, "engine.wasm"), wasm);
  await expect(build()).rejects.toThrow("device_mastering.wasm");
  await NodeFSP.writeFile(NodePath.join(mastering, "device_mastering.wasm"), wasm);
  await build();
  const published = await NodeFSP.readdir(outDir, { recursive: true });
  expect(published).toContain("wasm-engine/wasm/engine.wasm");
  expect(published).toContain("wasm-processor.id.js");
  expect(published.some((path) => /\.htaccess$|\.(br|map)$/.test(path))).toBe(false);
  expect(await NodeFSP.readFile(NodePath.join(outDir, "LICENSE"), "utf8")).toBe("AGPL");
});

it.each([
  [{}, "--max-old-space-size=4096"],
  [{ NODE_OPTIONS: "--enable-source-maps" }, "--enable-source-maps --max-old-space-size=4096"],
  [{ NPM_CONFIG_NODE_OPTIONS: "--no-warnings" }, "--no-warnings --max-old-space-size=4096"],
  [{ NODE_OPTIONS: "--max_old_space_size=6144" }, "--max_old_space_size=6144"],
  [{ npm_config_node_options: "--max-old-space-size=3072" }, "--max-old-space-size=3072"],
  [
    { NPM_CONFIG_NODE_OPTIONS: "--max-old-space-size-percentage=60" },
    "--max-old-space-size-percentage=60",
  ],
] as const)(
  "limits the heap override to the Studio build and respects %j",
  async (baseEnv, expected) => {
    const run = vi
      .fn<OpenDawBuild["run"]>()
      .mockResolvedValueOnce("")
      .mockRejectedValueOnce(new Error("stop"));
    await expect(
      buildOpenDaw({
        run,
        baseEnv,
        spec: editorSourceById("opendaw")!,
        workspace: "root",
        webDir: "web",
        outDir: "out",
      }),
    ).rejects.toThrow("stop");
    const [ci, build] = run.mock.calls;
    expect(ci![4].env).not.toHaveProperty("npm_config_node_options");
    const merged: NodeJS.ProcessEnv = { ...baseEnv, ...build![4].env };
    expect(merged.NPM_CONFIG_NODE_OPTIONS).toBeUndefined();
    expect(merged.npm_config_node_options).toBe(expected);
  },
);

it("builds with a temporary folder short enough for a socket and removes it", async () => {
  const run = vi
    .fn<OpenDawBuild["run"]>()
    .mockResolvedValueOnce("")
    .mockRejectedValueOnce(new Error("stop"));
  const long = "/Users/" + "a-long-account-name/".repeat(5);
  await expect(
    buildOpenDaw({
      run,
      baseEnv: { TMPDIR: long },
      spec: editorSourceById("opendaw")!,
      workspace: "root",
      webDir: "web",
      outDir: "out",
    }),
  ).rejects.toThrow("stop");
  const temp = { TMPDIR: long, ...run.mock.calls[1]![4].env }.TMPDIR!;
  // macOS allows 103 characters. tsx adds its own folder and the process number.
  expect(`${temp}/tsx-501/4194304.pipe`.length).toBeLessThanOrEqual(103);
  await expect(NodeFSP.stat(temp)).rejects.toThrow("ENOENT");
});
