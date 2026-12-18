// @effect-diagnostics nodeBuiltinImport:off -- Stage Vite's static output in the editor edition directory.
import type { EditorSourceSpec } from "@agent-native/shell/editorSources";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

export interface OpenDawBuild {
  readonly workspace: string;
  readonly webDir: string;
  readonly outDir: string;
  readonly spec: EditorSourceSpec;
  readonly run: (
    spec: EditorSourceSpec,
    cwd: string,
    program: "npm",
    args: string[],
    options: { env: NodeJS.ProcessEnv; timeout: number },
  ) => Promise<string>;
}

export async function buildOpenDaw({ run, spec, workspace, webDir, outDir }: OpenDawBuild) {
  const env = { CI: undefined, TURBO_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1" };
  await run(spec, workspace, "npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], {
    env,
    timeout: 600_000,
  });
  // Turbo's strict environment drops the host's private Cargo and rustup paths.
  await run(
    spec,
    workspace,
    "npm",
    ["run", "build", "--", "--filter=@opendaw/app-studio", "--env-mode=loose"],
    { env, timeout: 1_800_000 },
  );

  const dist = NodePath.join(webDir, "dist");
  if (!(await NodeFSP.lstat(dist)).isDirectory()) throw new Error("Missing openDAW studio.");
  const files = new Set<string>();
  for (const entry of await NodeFSP.readdir(dist, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) throw new Error("Unexpected link or special file in openDAW.");
    const file = NodePath.join(entry.parentPath, entry.name);
    if (entry.name === ".htaccess" || /\.(br|map)$/.test(entry.name)) {
      await NodeFSP.unlink(file);
    } else {
      files.add(NodePath.relative(dist, file));
    }
  }

  // The upstream Vite plugin only warns if the engine is absent. Matchering's
  // separate device can be inlined by Vite, so check its original artifact.
  const engine = "wasm-engine/wasm/";
  const names = [...files];
  const devices = names.filter((name) =>
    /^wasm-engine\/wasm\/plugins\/device_\w+\.wasm$/.test(name),
  );
  if (
    !files.has("index.html") ||
    !files.has("build-info.json") ||
    !names.some((name) => /^wasm-processor[.-].+\.js$/.test(name)) ||
    !names.some((name) => /^processors[.-].+\.js$/.test(name)) ||
    devices.length < 53
  ) {
    throw new Error("Incomplete openDAW studio, worklet or device bundle.");
  }
  const modules = [
    ...devices.map((name) => NodePath.join(dist, name)),
    ...["engine", "stretch_wasm", "opendrum_wasm"].map((name) =>
      NodePath.join(dist, engine, name + ".wasm"),
    ),
    NodePath.join(workspace, "packages/studio/matchering/dist/device_mastering.wasm"),
  ];
  for (const path of modules) {
    const bytes = await NodeFSP.readFile(path).catch(() => undefined);
    if (!bytes || !WebAssembly.validate(bytes)) {
      throw new Error(`Missing or invalid openDAW engine module: ${NodePath.basename(path)}`);
    }
  }
  await NodeFSP.copyFile(
    NodePath.join(workspace, "LICENSE"),
    NodePath.join(dist, "LICENSE"),
    NodeFSP.constants.COPYFILE_EXCL,
  );
  await NodeFSP.rename(dist, outDir);
}
