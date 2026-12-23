// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-console -- Packaging downloads and verifies the pinned Builder.io runtime; it holds no credentials and reads only the public registry.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  BUILDER_RUNTIME_DEPS_DIR,
  BUILDER_RUNTIME_ENTRY,
  BUILDER_RUNTIME_PACKAGE,
  BUILDER_RUNTIME_RESOURCE_DIR,
  BUILDER_RUNTIME_VERSION,
} from "@t3tools/shared/builderRuntime";

export {
  BUILDER_RUNTIME_ENTRY,
  BUILDER_RUNTIME_PACKAGE,
  BUILDER_RUNTIME_RESOURCE_DIR,
  BUILDER_RUNTIME_VERSION,
};

/** Registry integrity of the pinned tarball; a mismatch fails the build instead of shipping a substitute. */
export const BUILDER_RUNTIME_INTEGRITY =
  "sha512-xNDZ5kqowO6Z03FS2gwAkPEGk1ssxVcYKQ6qZId84mFEvwACvvyc2l0vAMOS+c5zvxLRMLBE9r4y44IGYkMJaQ==";
/** The runtime's `jiti` dependency, which its bundle leaves out; the version its package.json pins. */
export const BUILDER_RUNTIME_JITI_VERSION = "2.7.0";
export const BUILDER_RUNTIME_JITI_INTEGRITY =
  "sha512-AC/7JofJvZGrrneWNaEnJeOLUx+JlGt7tNa0wZiRPT4MY1wmfKjt2+6O2p2uz2+skll8OZZmJMNqeke7kKbNgQ==";
const BUILDER_RUNTIME_JITI_TARBALL_URL = `https://registry.npmjs.org/jiti/-/jiti-${BUILDER_RUNTIME_JITI_VERSION}.tgz`;
export const BUILDER_RUNTIME_TARBALL_URL = `https://registry.npmjs.org/${BUILDER_RUNTIME_PACKAGE}/-/${BUILDER_RUNTIME_PACKAGE.split("/").pop()}-${BUILDER_RUNTIME_VERSION}.tgz`;

export const BUILDER_RUNTIME_PROD_RESOURCE_PATH = `apps/desktop/prod-resources/${BUILDER_RUNTIME_RESOURCE_DIR}`;
/** electron-builder extra resource: the runtime lands inside the app before it is signed and notarized. */
export const BUILDER_RUNTIME_EXTRA_RESOURCE = {
  from: BUILDER_RUNTIME_PROD_RESOURCE_PATH,
  to: BUILDER_RUNTIME_RESOURCE_DIR,
} as const;

export const sha512Base64 = (buffer: Uint8Array): string =>
  `sha512-${NodeCrypto.createHash("sha512").update(buffer).digest("base64")}`;

/** Parents the build's resources directory can legitimately have. */
const BUILDER_RUNTIME_RESOURCE_PARENTS = ["resources", "prod-resources"] as const;

/**
 * Staging only ever replaces its own builder-runtime folder inside the build's resources directory,
 * so a loose or empty path can never wipe a checkout. The build stages into `resources` and copies
 * that whole folder to `prod-resources`, so both parents are legitimate.
 */
export const assertBuilderRuntimeDestination = (destination: string): void => {
  const normalized = NodePath.normalize(destination);
  const parent = NodePath.basename(NodePath.dirname(normalized));
  if (
    !NodePath.isAbsolute(destination) ||
    NodePath.basename(normalized) !== BUILDER_RUNTIME_RESOURCE_DIR ||
    !(BUILDER_RUNTIME_RESOURCE_PARENTS as ReadonlyArray<string>).includes(parent) ||
    normalized === NodePath.parse(normalized).root
  )
    throw new Error(
      "Builder.io runtime staging destination must be an <build>/resources/builder-runtime folder",
    );
};

const downloadTarball = async (
  url: string,
  integrity: string,
  label: string,
): Promise<Uint8Array> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download ${label} (HTTP ${response.status})`);
  const body = new Uint8Array(await response.arrayBuffer());
  if (sha512Base64(body) !== integrity)
    throw new Error(`Downloaded ${label} does not match the pinned integrity`);
  return body;
};

/** The system's own tar; Windows' reads drive-letter paths, which Git's tar takes for a remote host. */
const systemTar = (platform: NodeJS.Platform): string =>
  platform === "win32"
    ? NodePath.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "/usr/bin/tar";

const untar = (
  archive: string,
  destination: string,
  args: ReadonlyArray<string>,
  label: string,
) => {
  const result = NodeChildProcess.spawnSync(
    systemTar(HostProcess.Platform.defaultValue()),
    ["-xzf", archive, "-C", destination, ...args],
    {
      encoding: "utf8",
      timeout: 120_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  if (result.status !== 0)
    throw new Error(`Could not unpack ${label}: ${result.error?.message ?? result.stderr.trim()}`);
};

const exists = (path: string) =>
  NodeFSP.access(path).then(
    () => true,
    () => false,
  );

/**
 * Lays out the runtime tree from an already verified tarball, ready to be copied into the app's
 * Resources by electron-builder. The server writes the launcher beside the app's data at runtime.
 */
export async function installBuilderRuntimeFromTarball(input: {
  readonly tarball: Uint8Array;
  readonly jitiTarball: Uint8Array;
  readonly destination: string;
  readonly verbose?: boolean;
}): Promise<void> {
  const { destination } = input;
  assertBuilderRuntimeDestination(destination);
  const work = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "builder-runtime-"));
  try {
    const archive = NodePath.join(work, `${BUILDER_RUNTIME_VERSION}.tgz`);
    const jitiArchive = NodePath.join(work, `jiti-${BUILDER_RUNTIME_JITI_VERSION}.tgz`);
    await NodeFSP.writeFile(archive, input.tarball, { mode: 0o600 });
    await NodeFSP.writeFile(jitiArchive, input.jitiTarball, { mode: 0o600 });
    await NodeFSP.rm(destination, { recursive: true, force: true });
    await NodeFSP.mkdir(destination, { recursive: true });
    untar(
      archive,
      destination,
      ["package/package.json", "package/dist/bundle"],
      BUILDER_RUNTIME_PACKAGE,
    );
    const jiti = NodePath.join(destination, BUILDER_RUNTIME_DEPS_DIR, "jiti");
    await NodeFSP.mkdir(jiti, { recursive: true });
    untar(jitiArchive, jiti, ["--strip-components=1", "package"], "jiti");
    if (!(await exists(NodePath.join(destination, BUILDER_RUNTIME_ENTRY))))
      throw new Error("Staged Builder.io runtime is missing its CLI entry");
    if (!(await exists(NodePath.join(jiti, "package.json"))))
      throw new Error("Staged Builder.io runtime is missing jiti");
  } finally {
    await NodeFSP.rm(work, { recursive: true, force: true });
  }
}

/** Downloads the pinned runtime, verifies it against the registry integrity, and stages it. */
export async function stageBuilderRuntime(input: {
  readonly destination: string;
  readonly verbose?: boolean;
}): Promise<void> {
  const [tarball, jitiTarball] = await Promise.all([
    downloadTarball(
      BUILDER_RUNTIME_TARBALL_URL,
      BUILDER_RUNTIME_INTEGRITY,
      `${BUILDER_RUNTIME_PACKAGE}@${BUILDER_RUNTIME_VERSION}`,
    ),
    downloadTarball(
      BUILDER_RUNTIME_JITI_TARBALL_URL,
      BUILDER_RUNTIME_JITI_INTEGRITY,
      `jiti@${BUILDER_RUNTIME_JITI_VERSION}`,
    ),
  ]);
  await installBuilderRuntimeFromTarball({
    tarball,
    jitiTarball,
    destination: input.destination,
    ...(input.verbose === undefined ? {} : { verbose: input.verbose }),
  });
  if (input.verbose ?? false)
    console.log(`[builder-runtime] staged ${BUILDER_RUNTIME_PACKAGE}@${BUILDER_RUNTIME_VERSION}`);
}
