// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalConsole:off -- Packaging downloads and verifies the pinned Builder.io runtime; it holds no credentials and reads only the public registry.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  BUILDER_RUNTIME_ENTRY,
  BUILDER_RUNTIME_PACKAGE,
  BUILDER_RUNTIME_PACKAGE_DIR,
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

const downloadTarball = async (): Promise<Uint8Array> => {
  const response = await fetch(BUILDER_RUNTIME_TARBALL_URL);
  if (!response.ok)
    throw new Error(
      `Could not download ${BUILDER_RUNTIME_PACKAGE}@${BUILDER_RUNTIME_VERSION} (HTTP ${response.status})`,
    );
  const body = new Uint8Array(await response.arrayBuffer());
  if (sha512Base64(body) !== BUILDER_RUNTIME_INTEGRITY)
    throw new Error(
      `Downloaded ${BUILDER_RUNTIME_PACKAGE}@${BUILDER_RUNTIME_VERSION} does not match the pinned integrity`,
    );
  return body;
};

/**
 * Lays out the runtime tree from an already verified tarball, ready to be copied into the app's
 * Resources by electron-builder. The server writes the launcher beside the app's data at runtime.
 */
export async function installBuilderRuntimeFromTarball(input: {
  readonly tarball: Uint8Array;
  readonly destination: string;
  readonly verbose?: boolean;
}): Promise<void> {
  const { destination } = input;
  assertBuilderRuntimeDestination(destination);
  const work = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "builder-runtime-"));
  try {
    const archive = NodePath.join(work, `${BUILDER_RUNTIME_VERSION}.tgz`);
    await NodeFSP.writeFile(archive, input.tarball, { mode: 0o600 });
    const packageDir = NodePath.join(destination, BUILDER_RUNTIME_PACKAGE_DIR);
    await NodeFSP.rm(destination, { recursive: true, force: true });
    await NodeFSP.mkdir(destination, { recursive: true });
    const untar = NodeChildProcess.spawnSync(
      "/usr/bin/tar",
      ["-xzf", archive, "-C", destination, "package/package.json", "package/dist/bundle"],
      { encoding: "utf8", timeout: 120_000, maxBuffer: 4 * 1024 * 1024 },
    );
    if (untar.status !== 0)
      throw new Error(`Could not unpack ${BUILDER_RUNTIME_PACKAGE}: ${untar.stderr.trim()}`);
    await NodeFSP.mkdir(NodePath.dirname(packageDir), { recursive: true });
    await NodeFSP.rename(NodePath.join(destination, "package"), packageDir);
    await NodeFSP.writeFile(
      NodePath.join(destination, "package.json"),
      `${JSON.stringify({ name: BUILDER_RUNTIME_RESOURCE_DIR, private: true }, null, 2)}\n`,
    );
    if (
      !(await NodeFSP.access(NodePath.join(destination, BUILDER_RUNTIME_ENTRY)).then(
        () => true,
        () => false,
      ))
    )
      throw new Error("Staged Builder.io runtime is missing its CLI entry");
  } finally {
    await NodeFSP.rm(work, { recursive: true, force: true });
  }
}

/** Downloads the pinned runtime, verifies it against the registry integrity, and stages it. */
export async function stageBuilderRuntime(input: {
  readonly destination: string;
  readonly verbose?: boolean;
}): Promise<void> {
  const tarball = await downloadTarball();
  await installBuilderRuntimeFromTarball({
    tarball,
    destination: input.destination,
    ...(input.verbose === undefined ? {} : { verbose: input.verbose }),
  });
  if (input.verbose ?? false)
    console.log(`[builder-runtime] staged ${BUILDER_RUNTIME_PACKAGE}@${BUILDER_RUNTIME_VERSION}`);
}
