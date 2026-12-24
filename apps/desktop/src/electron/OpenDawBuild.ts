// oxlint-disable effecttsgo/node-builtin-import -- Stage Vite's static output in the editor edition directory.
import type { EditorSourceSpec } from "@agent-native/shell/editorSources";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export interface OpenDawBuild {
  readonly workspace: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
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

// tsx opens a socket in TMPDIR, and macOS limits that path to 103 characters. The app's own
// temporary folder passes the limit under a long home folder. This one is private and removed.
async function shortTemp() {
  const base = NodeOS.tmpdir().length <= 60 ? NodeOS.tmpdir() : "/tmp";
  return NodeFSP.mkdtemp(NodePath.join(base, "anw-"));
}

export async function buildOpenDaw({
  run,
  spec,
  workspace,
  webDir,
  outDir,
  baseEnv = {},
}: OpenDawBuild) {
  const env = { CI: undefined, TURBO_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1" };
  await run(spec, workspace, "npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], {
    env,
    timeout: 600_000,
  });
  // Vite exceeds the default 2 GiB heap on small Macs. npm passes node-options to
  // its scripts, including the nested Studio build. Keep explicit heap settings.
  const options = [
    baseEnv.NODE_OPTIONS,
    baseEnv.npm_config_node_options ?? baseEnv.NPM_CONFIG_NODE_OPTIONS,
  ]
    .filter(Boolean)
    .join(" ");
  const nodeOptions = /(?:^|\s)--max[-_]old[-_]space[-_]size(?:[-_]percentage)?(?:=|\s|$)/.test(
    options,
  )
    ? options
    : `${options} --max-old-space-size=4096`.trim();
  // Turbo's strict environment drops the host's private Cargo and rustup paths.
  const temp = await shortTemp();
  try {
    await run(
      spec,
      workspace,
      "npm",
      ["run", "build", "--", "--filter=@opendaw/app-studio", "--env-mode=loose"],
      {
        env: {
          ...env,
          TMPDIR: temp,
          NPM_CONFIG_NODE_OPTIONS: undefined,
          npm_config_node_options: nodeOptions,
        },
        timeout: 1_800_000,
      },
    );
  } finally {
    await NodeFSP.rm(temp, { recursive: true, force: true });
  }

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
