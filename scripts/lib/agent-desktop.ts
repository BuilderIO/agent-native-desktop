// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Packaging unpacks the pinned agent-desktop npm tarball; it holds no credentials and reads only the public registry.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const AGENT_DESKTOP_RESOURCE_DIR = "agent-desktop";
export const AGENT_DESKTOP_PROD_RESOURCE_PATH = `apps/desktop/prod-resources/${AGENT_DESKTOP_RESOURCE_DIR}`;
/** Lands in Resources/ so the signed app, not a launcher, owns the binary that macOS attributes TCC grants to. */
export const AGENT_DESKTOP_EXTRA_RESOURCE = {
  from: AGENT_DESKTOP_PROD_RESOURCE_PATH,
  to: AGENT_DESKTOP_RESOURCE_DIR,
} as const;
export const AGENT_DESKTOP_EXECUTABLE_NAME = "agent-desktop";
/** The CLI refuses a helper under any other name or outside its own folder. */
export const AGENT_DESKTOP_HELPER_NAME = "agent-desktop-macos-helper";
export const AGENT_DESKTOP_LICENSE_SOURCE = "third-party-licenses/agent-desktop/LICENSE";

type AgentDesktopArch = "arm64" | "x64" | "universal";

const AGENT_DESKTOP_RESOURCE_PARENTS = ["resources", "prod-resources"] as const;

/** Staging only replaces its own agent-desktop folder inside the build's resources directory. */
export const assertAgentDesktopDestination = (destination: string): void => {
  const normalized = NodePath.normalize(destination);
  const parent = NodePath.basename(NodePath.dirname(normalized));
  if (
    !NodePath.isAbsolute(destination) ||
    NodePath.basename(normalized) !== AGENT_DESKTOP_RESOURCE_DIR ||
    !(AGENT_DESKTOP_RESOURCE_PARENTS as ReadonlyArray<string>).includes(parent)
  )
    throw new Error(
      "agent-desktop staging destination must be an <build>/resources/agent-desktop folder",
    );
};

const sha256Hex = (buffer: Uint8Array): string =>
  NodeCrypto.createHash("sha256").update(buffer).digest("hex");

const archSuffixes = (arch: AgentDesktopArch): ReadonlyArray<"arm64" | "x64"> =>
  arch === "universal" ? ["arm64", "x64"] : [arch];

/** Reads a binary from the unpacked package and fails unless it matches the digest published beside it. */
const readVerifiedBinary = async (packageDir: string, fileName: string): Promise<Uint8Array> => {
  const binary = new Uint8Array(await NodeFSP.readFile(NodePath.join(packageDir, "bin", fileName)));
  const digestFile = await NodeFSP.readFile(
    NodePath.join(packageDir, "bin", `${fileName}.sha256`),
    "utf8",
  );
  const expected = /^[0-9a-f]{64}/iu.exec(digestFile.trim())?.[0]?.toLowerCase();
  if (expected === undefined) throw new Error(`agent-desktop ${fileName}.sha256 is not a digest`);
  if (sha256Hex(binary) !== expected)
    throw new Error(`agent-desktop ${fileName} does not match its published sha256`);
  return binary;
};

const buildBinary = async (input: {
  readonly packageDir: string;
  readonly baseName: string;
  readonly arch: AgentDesktopArch;
  readonly destination: string;
  readonly work: string;
}): Promise<void> => {
  const slices: string[] = [];
  for (const suffix of archSuffixes(input.arch)) {
    const fileName = `${input.baseName}-darwin-${suffix}`;
    const slice = NodePath.join(input.work, fileName);
    await NodeFSP.writeFile(slice, await readVerifiedBinary(input.packageDir, fileName));
    slices.push(slice);
  }
  if (slices.length === 1) {
    await NodeFSP.copyFile(slices[0]!, input.destination);
  } else {
    const lipo = NodeChildProcess.spawnSync(
      "lipo",
      ["-create", ...slices, "-output", input.destination],
      { encoding: "utf8" },
    );
    if (lipo.status !== 0)
      throw new Error(`Could not merge ${input.baseName} slices: ${lipo.stderr.trim()}`);
  }
  await NodeFSP.chmod(input.destination, 0o755);
};

/**
 * Lays out the CLI, its helper, and the license from an unpacked agent-desktop npm package. Only the
 * requested macOS architecture is copied; the package also carries Linux and Windows binaries.
 */
export async function installAgentDesktopFromPackage(input: {
  readonly packageDir: string;
  readonly version: string;
  readonly arch: AgentDesktopArch;
  readonly destination: string;
  readonly licensePath: string;
}): Promise<void> {
  assertAgentDesktopDestination(input.destination);
  const manifest = JSON.parse(
    await NodeFSP.readFile(NodePath.join(input.packageDir, "package.json"), "utf8"),
  ) as { readonly name?: unknown; readonly version?: unknown; readonly license?: unknown };
  if (manifest.name !== "agent-desktop" || manifest.version !== input.version)
    throw new Error(
      `Unpacked package is ${String(manifest.name)}@${String(manifest.version)}, expected agent-desktop@${input.version}`,
    );
  if (manifest.license !== "Apache-2.0")
    throw new Error(`agent-desktop is licensed ${String(manifest.license)}, expected Apache-2.0`);

  const work = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "agent-desktop-stage-"));
  try {
    await NodeFSP.rm(input.destination, { recursive: true, force: true });
    await NodeFSP.mkdir(input.destination, { recursive: true, mode: 0o755 });
    await buildBinary({
      packageDir: input.packageDir,
      baseName: "agent-desktop",
      arch: input.arch,
      destination: NodePath.join(input.destination, AGENT_DESKTOP_EXECUTABLE_NAME),
      work,
    });
    await buildBinary({
      packageDir: input.packageDir,
      baseName: "agent-desktop-macos-helper",
      arch: input.arch,
      destination: NodePath.join(input.destination, AGENT_DESKTOP_HELPER_NAME),
      work,
    });
    await NodeFSP.copyFile(input.licensePath, NodePath.join(input.destination, "LICENSE"));
  } finally {
    await NodeFSP.rm(work, { recursive: true, force: true });
  }
}

/** Fetches the pinned package through npm, which checks the registry integrity, without running its install script. */
export async function stageAgentDesktop(input: {
  readonly version: string;
  readonly arch: AgentDesktopArch;
  readonly destination: string;
  readonly licensePath: string;
  readonly verbose?: boolean;
}): Promise<void> {
  assertAgentDesktopDestination(input.destination);
  const work = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "agent-desktop-pack-"));
  try {
    const pack = NodeChildProcess.spawnSync(
      "npm",
      [
        "pack",
        `agent-desktop@${input.version}`,
        "--ignore-scripts",
        "--silent",
        "--pack-destination",
        work,
      ],
      { encoding: "utf8", timeout: 300_000, maxBuffer: 4 * 1024 * 1024 },
    );
    if (pack.status !== 0)
      throw new Error(`Could not download agent-desktop@${input.version}: ${pack.stderr.trim()}`);
    const archive = NodePath.join(work, `agent-desktop-${input.version}.tgz`);
    const unpacked = NodePath.join(work, "unpacked");
    await NodeFSP.mkdir(unpacked);
    const untar = NodeChildProcess.spawnSync("/usr/bin/tar", ["-xzf", archive, "-C", unpacked], {
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    if (untar.status !== 0)
      throw new Error(`Could not unpack agent-desktop@${input.version}: ${untar.stderr.trim()}`);
    await installAgentDesktopFromPackage({
      packageDir: NodePath.join(unpacked, "package"),
      version: input.version,
      arch: input.arch,
      destination: input.destination,
      licensePath: input.licensePath,
    });
  } finally {
    await NodeFSP.rm(work, { recursive: true, force: true });
  }
  if (input.verbose ?? false)
    console.log(`[agent-desktop] staged agent-desktop@${input.version} (${input.arch})`);
}
