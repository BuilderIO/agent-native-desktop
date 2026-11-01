import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import type { CallerBroker, Credential } from "../../runtime/core.ts";
import {
  NATIVE_HOST_NAME,
  randomNonce,
  validInstallation,
  type Installation,
} from "../protocol/native-auth.ts";

export type InstallConfig = Readonly<{
  extensionId: string;
  installation: Installation;
  endpoint: { port: number; secret: string };
  manifestPath: string;
  launcherPath: string;
  launcherHash: string;
}>;
export async function privateFile(path: string): Promise<string> {
  const file = await NodeFSP.open(path, NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
      throw new Error("Untrusted bootstrap file");
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}
const hash = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** Only the desktop calls this after the root queue's exact-scope one-use approval. */
async function installNativeHost(options: {
  broker: CallerBroker;
  credential: Credential;
  approvalId: string;
  profileRoot: string;
  stateDirectory: string;
  extensionId: string;
  nodeExecutable: string;
  entryFile: string;
  endpoint: { port: number; secret: Buffer };
}) {
  if (
    !/^[a-p]{32}$/.test(options.extensionId) ||
    !Number.isInteger(options.endpoint.port) ||
    options.endpoint.port < 1 ||
    options.endpoint.port > 65535 ||
    options.endpoint.secret.length !== 32
  )
    throw new Error("Invalid installation");
  const created: string[] = [];
  async function write(path: string, text: string, mode: number) {
    const file = await NodeFSP.open(path, "wx", mode);
    created.push(path);
    try {
      await file.writeFile(text);
    } finally {
      await file.close();
    }
  }
  const rollback = async () => {
    for (const path of created.reverse()) await NodeFSP.rm(path, { force: true });
  };
  try {
    const result = await options.broker.execute(
      options.credential,
      "chrome.pair",
      options.approvalId,
      async (_context, signal) => {
        for (const path of [options.profileRoot, options.stateDirectory]) {
          await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
          const stat = await NodeFSP.lstat(path);
          if (
            !stat.isDirectory() ||
            stat.isSymbolicLink() ||
            stat.uid !== process.getuid?.() ||
            (stat.mode & 0o077) !== 0
          )
            throw new Error("Untrusted installation directory");
        }
        const hostDirectory = NodePath.join(options.profileRoot, "NativeMessagingHosts");
        await NodeFSP.mkdir(hostDirectory, { mode: 0o700, recursive: true });
        const directoryStat = await NodeFSP.lstat(hostDirectory);
        if (
          !directoryStat.isDirectory() ||
          directoryStat.isSymbolicLink() ||
          directoryStat.uid !== process.getuid?.() ||
          (directoryStat.mode & 0o077) !== 0
        )
          throw new Error("Untrusted host directory");
        const configPath = NodePath.join(options.stateDirectory, "bootstrap.json");
        const launcherPath = NodePath.join(options.stateDirectory, "native-host");
        const manifestPath = NodePath.join(hostDirectory, `${NATIVE_HOST_NAME}.json`);
        const launcher = `#!/bin/sh\nexec ${quote(options.nodeExecutable)} ${quote(options.entryFile)} ${quote(configPath)} "$@"\n`;
        const config: InstallConfig = {
          extensionId: options.extensionId,
          installation: { id: randomNonce(), key: randomNonce() },
          endpoint: {
            port: options.endpoint.port,
            secret: options.endpoint.secret.toString("hex"),
          },
          manifestPath,
          launcherPath,
          launcherHash: hash(launcher),
        };
        if (signal.aborted) throw new Error("Pairing revoked");
        // Exclusive creation preserves prior installations and fails closed on collisions.
        await write(configPath, JSON.stringify(config), 0o600);
        await write(launcherPath, launcher, 0o700);
        if (signal.aborted) throw new Error("Pairing revoked");
        await write(
          manifestPath,
          JSON.stringify({
            name: NATIVE_HOST_NAME,
            description: "Workspace bridge",
            path: launcherPath,
            type: "stdio",
            allowed_origins: [`chrome-extension://${options.extensionId}/`],
          }),
          0o600,
        );
        if (signal.aborted) throw new Error("Pairing revoked");
        return Object.freeze({ configPath, manifestPath, installationId: config.installation.id });
      },
    );
    if (result.status !== "ok") await rollback();
    return result;
  } catch (error) {
    await rollback();
    throw error;
  }
}

// Installation parameters are captured before the request; a decided approval cannot install another profile or peer.
export async function prepareNativeHostInstall(
  options: Omit<Parameters<typeof installNativeHost>[0], "approvalId">,
) {
  const pending = Object.freeze({
    ...options,
    endpoint: Object.freeze({ ...options.endpoint, secret: Buffer.from(options.endpoint.secret) }),
  });
  const requested = await pending.broker.request(pending.credential, "chrome.pair");
  if (requested.status !== "ok") return requested;
  let consumed = false;
  return {
    status: "ok" as const,
    value: Object.freeze({
      approval: requested.value,
      extensionId: pending.extensionId,
      profileRoot: pending.profileRoot,
      async install() {
        if (consumed) return { status: "denied" as const };
        consumed = true;
        return installNativeHost({ ...pending, approvalId: requested.value.id });
      },
    }),
  };
}

export async function readVerifiedBootstrap(
  configPath: string,
  suppliedOrigin: string | undefined,
): Promise<InstallConfig> {
  const config = JSON.parse(await privateFile(configPath)) as InstallConfig;
  if (
    !/^[a-p]{32}$/.test(config.extensionId) ||
    !validInstallation(config.installation) ||
    !/^[a-f0-9]{64}$/.test(config.endpoint.secret) ||
    !Number.isInteger(config.endpoint.port) ||
    config.endpoint.port < 1 ||
    config.endpoint.port > 65535
  )
    throw new Error("Invalid bootstrap");
  const origin = `chrome-extension://${config.extensionId}/`;
  if (suppliedOrigin !== origin && suppliedOrigin !== origin.slice(0, -1))
    throw new Error("Wrong extension");
  if (hash(await privateFile(config.launcherPath)) !== config.launcherHash)
    throw new Error("Launcher changed");
  const manifest = JSON.parse(await privateFile(config.manifestPath));
  if (
    manifest.name !== NATIVE_HOST_NAME ||
    manifest.path !== config.launcherPath ||
    manifest.type !== "stdio" ||
    JSON.stringify(manifest.allowed_origins) !== JSON.stringify([origin])
  )
    throw new Error("Manifest changed");
  return config;
}

/** Desktop-only renewal of the endpoint for an already approved installation. */
export async function refreshNativeHostEndpoint(
  configPath: string,
  exactOrigin: string,
  endpoint: { port: number; secret: Buffer },
): Promise<InstallConfig> {
  if (
    !Number.isInteger(endpoint.port) ||
    endpoint.port < 1 ||
    endpoint.port > 65535 ||
    !Buffer.isBuffer(endpoint.secret) ||
    endpoint.secret.length !== 32
  )
    throw new Error("Invalid endpoint");
  const directory = NodePath.dirname(configPath);
  const directoryStat = await NodeFSP.lstat(directory);
  if (
    !directoryStat.isDirectory() ||
    directoryStat.isSymbolicLink() ||
    directoryStat.uid !== process.getuid?.() ||
    (directoryStat.mode & 0o077) !== 0
  )
    throw new Error("Untrusted installation directory");
  const originalStat = await NodeFSP.lstat(configPath);
  const config = await readVerifiedBootstrap(configPath, exactOrigin);
  if (exactOrigin !== `chrome-extension://${config.extensionId}/`)
    throw new Error("Wrong extension");
  const updated: InstallConfig = {
    ...config,
    endpoint: { port: endpoint.port, secret: endpoint.secret.toString("hex") },
  };
  const temporary = NodePath.join(
    directory,
    `.bootstrap-${NodeCrypto.randomBytes(16).toString("hex")}.tmp`,
  );
  let created = false;
  try {
    const file = await NodeFSP.open(temporary, "wx", 0o600);
    created = true;
    try {
      await file.writeFile(JSON.stringify(updated));
    } finally {
      await file.close();
    }
    const current = await NodeFSP.lstat(configPath);
    if (
      !current.isFile() ||
      current.isSymbolicLink() ||
      current.dev !== originalStat.dev ||
      current.ino !== originalStat.ino
    )
      throw new Error("Bootstrap changed");
    await NodeFSP.rename(temporary, configPath);
    created = false;
    return updated;
  } finally {
    if (created) await NodeFSP.rm(temporary, { force: true });
  }
}
