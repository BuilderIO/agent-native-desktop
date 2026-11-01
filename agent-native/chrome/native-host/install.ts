import * as NodeFSP from "node:fs/promises";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import type { CallerBroker, Credential } from "@agent-native/runtime/core";
import {
  NATIVE_HOST_NAME,
  randomNonce,
  validInstallation,
  type Installation,
} from "../protocol/native-auth.ts";

export type InstallConfig = Readonly<{
  configPath: string;
  profileRoot: string;
  stateDirectory: string;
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
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

async function assertPrivateDirectory(path: string, forbiddenMode = 0o077): Promise<void> {
  const stat = await NodeFSP.lstat(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & forbiddenMode) !== 0
  )
    throw new Error("Untrusted installation directory");
}

async function ensurePrivateDirectory(path: string, forbiddenMode = 0o077): Promise<void> {
  try {
    await assertPrivateDirectory(path, forbiddenMode);
    return;
  } catch (error) {
    if (!isRecord(error) || error.code !== "ENOENT") throw error;
  }
  await NodeFSP.mkdir(path, { recursive: true, mode: 0o700 });
  await assertPrivateDirectory(path, forbiddenMode);
}

async function replaceAtomically(
  path: string,
  text: string,
  mode: number,
  expectedCurrent?: string,
): Promise<void> {
  const temporary = `${path}.renew-${randomNonce()}`;
  const file = await NodeFSP.open(temporary, "wx", mode);
  try {
    await file.writeFile(text);
    await file.sync();
  } catch (error) {
    await file.close();
    await NodeFSP.rm(temporary, { force: true });
    throw error;
  }
  await file.close();
  try {
    if (expectedCurrent !== undefined && (await privateFile(path)) !== expectedCurrent)
      throw new Error("Installation changed during renewal");
    await NodeFSP.rename(temporary, path);
  } catch (error) {
    await NodeFSP.rm(temporary, { force: true });
    throw error;
  }
}

/** Only the desktop calls this after the root queue's exact-scope one-use approval. */
async function installNativeHost(options: {
  broker: CallerBroker;
  credential: Credential;
  approvalId: string;
  profileRoot: string;
  stateDirectory: string;
  extensionId: string;
  /** Trusted desktop-only opt-in after the exact approval has been decided. */
  renew?: boolean;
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
  const created: Array<{ path: string; device: number; inode: number }> = [];
  const replacements: Array<{
    path: string;
    before: string;
    after: string;
    mode: number;
    applied: boolean;
  }> = [];
  async function write(path: string, text: string, mode: number) {
    const file = await NodeFSP.open(path, "wx", mode);
    try {
      const stat = await file.stat();
      created.push({ path, device: stat.dev, inode: stat.ino });
      await file.writeFile(text);
    } finally {
      await file.close();
    }
  }
  const rollback = async () => {
    for (const change of replacements.reverse()) {
      if (!change.applied) continue;
      try {
        if ((await privateFile(change.path)) !== change.after) continue;
        await replaceAtomically(change.path, change.before, change.mode, change.after);
      } catch {
        // Keep any concurrently changed file; rollback never overwrites new content.
      }
    }
    for (const file of created.reverse()) {
      try {
        const stat = await NodeFSP.lstat(file.path);
        if (
          stat.isFile() &&
          !stat.isSymbolicLink() &&
          stat.dev === file.device &&
          stat.ino === file.inode
        )
          await NodeFSP.rm(file.path);
      } catch {
        // Only unlink the exact directory entry created by this attempt.
      }
    }
  };
  try {
    const result = await options.broker.execute(
      options.credential,
      "chrome.pair",
      options.approvalId,
      async (_context, signal) => {
        const profileRoot = NodePath.resolve(options.profileRoot);
        const stateDirectory = NodePath.resolve(options.stateDirectory);
        await ensurePrivateDirectory(profileRoot, 0o022);
        await ensurePrivateDirectory(stateDirectory);
        const hostDirectory = NodePath.join(profileRoot, "NativeMessagingHosts");
        await ensurePrivateDirectory(hostDirectory, 0o022);
        const configPath = NodePath.join(stateDirectory, "bootstrap.json");
        const launcherPath = NodePath.join(stateDirectory, "native-host");
        const manifestPath = NodePath.join(hostDirectory, `${NATIVE_HOST_NAME}.json`);
        const launcher = `#!/bin/sh\nexec env ELECTRON_RUN_AS_NODE=1 ${quote(options.nodeExecutable)} ${quote(options.entryFile)} ${quote(configPath)} "$@"\n`;
        let previous: InstallConfig | undefined;
        if (options.renew === true) {
          try {
            previous = await readVerifiedBootstrap(
              configPath,
              `chrome-extension://${options.extensionId}/`,
            );
          } catch (error) {
            if (!isRecord(error) || error.code !== "ENOENT") throw error;
          }
        }
        if (
          previous &&
          (previous.configPath !== configPath ||
            previous.profileRoot !== profileRoot ||
            previous.stateDirectory !== stateDirectory ||
            previous.manifestPath !== manifestPath ||
            previous.launcherPath !== launcherPath)
        )
          throw new Error("Existing installation binding changed");
        const config: InstallConfig = {
          configPath,
          profileRoot,
          stateDirectory,
          extensionId: options.extensionId,
          installation: previous?.installation ?? { id: randomNonce(), key: randomNonce() },
          endpoint: {
            port: options.endpoint.port,
            secret: options.endpoint.secret.toString("hex"),
          },
          manifestPath,
          launcherPath,
          launcherHash: hash(launcher),
        };
        if (signal.aborted) throw new Error("Pairing revoked");
        const manifest = JSON.stringify({
          name: NATIVE_HOST_NAME,
          description: "Workspace bridge",
          path: launcherPath,
          type: "stdio",
          allowed_origins: [`chrome-extension://${options.extensionId}/`],
        });
        if (previous) {
          for (const [path, after, mode] of [
            [launcherPath, launcher, 0o700],
            [manifestPath, manifest, 0o600],
            [configPath, JSON.stringify(config), 0o600],
          ] as const) {
            if (signal.aborted) throw new Error("Pairing revoked");
            const before = await privateFile(path);
            const change = { path, before, after, mode, applied: false };
            replacements.push(change);
            if (before !== after) {
              await replaceAtomically(path, after, mode, before);
              change.applied = true;
            }
          }
        } else {
          // Exclusive creation preserves prior installations and fails closed on collisions.
          await write(configPath, JSON.stringify(config), 0o600);
          await write(launcherPath, launcher, 0o700);
          if (signal.aborted) throw new Error("Pairing revoked");
          await write(manifestPath, manifest, 0o600);
        }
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
  const parsed: unknown = JSON.parse(await privateFile(configPath));
  if (!isRecord(parsed)) throw new Error("Invalid bootstrap");
  const untrusted = parsed as unknown as InstallConfig;
  if (
    typeof untrusted.extensionId !== "string" ||
    typeof untrusted.installation !== "object" ||
    !validInstallation(untrusted.installation) ||
    !isRecord(untrusted.endpoint) ||
    typeof untrusted.endpoint.secret !== "string" ||
    !/^[a-f0-9]{64}$/.test(untrusted.endpoint.secret) ||
    !Number.isInteger(untrusted.endpoint.port) ||
    untrusted.endpoint.port < 1 ||
    untrusted.endpoint.port > 65535 ||
    typeof untrusted.manifestPath !== "string" ||
    !NodePath.isAbsolute(untrusted.manifestPath) ||
    typeof untrusted.launcherPath !== "string" ||
    !NodePath.isAbsolute(untrusted.launcherPath) ||
    typeof untrusted.launcherHash !== "string" ||
    !/^[a-f0-9]{64}$/.test(untrusted.launcherHash) ||
    !/^[a-p]{32}$/.test(untrusted.extensionId)
  )
    throw new Error("Invalid bootstrap");
  const resolvedConfigPath = NodePath.resolve(configPath);
  const resolvedStateDirectory = NodePath.dirname(resolvedConfigPath);
  const resolvedProfileRoot = NodePath.dirname(NodePath.dirname(untrusted.manifestPath));
  const config: InstallConfig = {
    ...untrusted,
    configPath: untrusted.configPath ?? resolvedConfigPath,
    stateDirectory: untrusted.stateDirectory ?? resolvedStateDirectory,
    profileRoot: untrusted.profileRoot ?? resolvedProfileRoot,
  };
  if (
    configPath !== resolvedConfigPath ||
    config.configPath !== resolvedConfigPath ||
    config.stateDirectory !== resolvedStateDirectory ||
    config.profileRoot !== resolvedProfileRoot ||
    config.manifestPath !==
      NodePath.join(resolvedProfileRoot, "NativeMessagingHosts", `${NATIVE_HOST_NAME}.json`) ||
    config.launcherPath !== NodePath.join(resolvedStateDirectory, "native-host")
  )
    throw new Error("Bootstrap path binding changed");
  await assertPrivateDirectory(config.profileRoot, 0o022);
  await assertPrivateDirectory(config.stateDirectory);
  await assertPrivateDirectory(NodePath.join(config.profileRoot, "NativeMessagingHosts"), 0o022);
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
