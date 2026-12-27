// oxlint-disable effecttsgo/node-builtin-import -- The launcher checks local executables and unpacks pinned tool downloads without system-wide installs.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";
import { gitRelease, intelMac } from "./MacToolReleases.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";

export interface T3SetupPlan {
  tools: string[];
  downloadBytes: number;
  dependencies: boolean;
}

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

// Use the managed directory when available. Before setup, probe from the filesystem
// root so package managers never read a project in the launcher's working directory.
export async function toolProbeCwd(root: string) {
  const directory = await NodeFSP.lstat(root).catch(() => undefined);
  return directory?.isDirectory() ? root : NodePath.parse(process.execPath).root;
}

// OpenDesign's native SQLite module targets Node 24. Keep its verified binary
// separate from the Node 26 release used by T3, PostHog and Univer.
const node24 = intelMac
  ? {
      title: "Node.js 24",
      url: "https://nodejs.org/dist/v24.24.0/node-v24.24.0-darwin-x64.tar.gz",
      bytes: 54_598_457,
      hash: "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272",
      entries: ["node-v24.24.0-darwin-x64/bin/node", "node-v24.24.0-darwin-x64/LICENSE"],
      executable: "2e7ddcf69ddc3c213d7bf1e9d01cfa979e8b2d55473968f74c3f2f8d7de987b1",
    }
  : {
      title: "Node.js 24",
      url: "https://nodejs.org/dist/v24.24.0/node-v24.24.0-darwin-arm64.tar.gz",
      bytes: 53_188_409,
      hash: "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14",
      entries: ["node-v24.24.0-darwin-arm64/bin/node", "node-v24.24.0-darwin-arm64/LICENSE"],
      executable: "83f766c7d54f39f0f8f99bf6ae4364c1db505399c2fb270155d3d975d2789c37",
    };
const defaultReleases = {
  git: gitRelease,
  node: intelMac
    ? {
        title: "Node.js",
        url: "https://nodejs.org/dist/v26.14.0/node-v26.14.0-darwin-x64.tar.gz",
        bytes: 59_814_130,
        hash: "beb83702da2b17cef03a9b714ece776ccdc4cc424c21d6403e4f5d12d9a74ce8",
        entries: ["node-v26.14.0-darwin-x64/bin/node", "node-v26.14.0-darwin-x64/LICENSE"],
        executable: "998e1b673a9e51a4184876add9f49150afb54104b4de9466a4d3ea4ad2c565f9",
      }
    : {
        title: "Node.js",
        url: "https://nodejs.org/dist/v26.14.0/node-v26.14.0-darwin-arm64.tar.gz",
        bytes: 58_318_372,
        hash: "1c65aaa7d4f1a86e3448f09c536ea45f6e23e2ef472390eee080e9a8deb9a1fe",
        entries: ["node-v26.14.0-darwin-arm64/bin/node", "node-v26.14.0-darwin-arm64/LICENSE"],
        executable: "dd4bddbcbdb164dad81b35c610223711f43b3ff77c6c93115eb1dfa54aed1c13",
      },
  pnpm: intelMac
    ? {
        title: "pnpm",
        url: "https://registry.npmjs.org/@pnpm/exe.darwin-x64/-/exe.darwin-x64-12.26.0.tgz",
        bytes: 26_110_869,
        hash: "120ec0e03e0c68fd202ef4b5b560f1695bec29b377542b637593bee4770ef558",
        entries: ["package/pnpm", "package/LICENSE", "package/THIRD-PARTY-NOTICES.md"],
        executable: "b69e3b4c113a7a1853c5d2b55cca5b1aa253430726438d0a82ebfa39c24ba073",
      }
    : {
        title: "pnpm",
        url: "https://registry.npmjs.org/@pnpm/exe.darwin-arm64/-/exe.darwin-arm64-12.26.0.tgz",
        bytes: 23_888_725,
        hash: "e4cf399951d6166e9843bf50c07a9139c5b5f7af023dfcf181b689809c0f8c3a",
        entries: ["package/pnpm", "package/LICENSE", "package/THIRD-PARTY-NOTICES.md"],
        executable: "2f270311bf8fe3ba29dc957fb2705198d444986f769017058e8f0f6d9a6630ee",
      },
};
export const nodeWithNpm = defaultReleases.node;
const helperHash = gitRelease.helperHash;
const names = ["git", "node", "pnpm"] as const;
type Tool = (typeof names)[number];

function compatible(name: Tool, version: string, nodeMajor: 24 | 26) {
  if (name === "pnpm") return version === "12.26.0";
  if (name === "node") return /^v(24|26)\.\d+\.\d+$/.exec(version)?.[1] === String(nodeMajor);
  const match = /^git version (\d+)\.(\d+)\./.exec(version);
  return !!match && (Number(match[1]) > 2 || (Number(match[1]) === 2 && Number(match[2]) >= 38));
}

export async function verifyTool(path: string, expected: string, signal?: AbortSignal) {
  if (!(await NodeFSP.lstat(path)).isFile()) throw new Error("Invalid tool.");
  const hash = NodeCrypto.createHash("sha256");
  await NodeStreamPromises.pipeline(NodeFS.createReadStream(path), hash, { signal });
  if (hash.digest("hex") !== expected) throw new Error("The tool checksum did not match.");
}

// Streams one public, size-capped download to `destination` and checks its SHA-256.
export async function downloadPinned(
  spec: { title: string; url: string; bytes: number; hash: string },
  destination: string,
  signal: AbortSignal,
  headers?: Record<string, string>,
) {
  // oxlint-disable-next-line effecttsgo/global-fetch -- Public, SHA-pinned binaries independent of Electron sessions.
  const response = await fetch(spec.url, {
    credentials: "omit",
    signal,
    ...(headers && { headers }),
  });
  if (!response.ok || !response.body) throw new Error(`Could not download ${spec.title}.`);
  let bytes = 0;
  await NodeStreamPromises.pipeline(
    response.body,
    async function* (chunks) {
      for await (const chunk of chunks) {
        bytes += chunk.byteLength;
        if (bytes > spec.bytes) throw new Error("The tool download is too large.");
        yield chunk;
      }
    },
    NodeFS.createWriteStream(destination, { flags: "wx", mode: 0o600 }),
    { signal },
  );
  await verifyTool(destination, spec.hash, signal);
}

export async function unpackPinnedTool(
  stage: string,
  spec: { title: string; url: string; bytes: number; hash: string },
  entries: string[],
  signal: AbortSignal,
) {
  const archive = NodePath.join(stage, "archive");
  await downloadPinned(spec, archive, signal);
  await extractPinnedArchive(archive, stage, entries, signal);
}

export async function extractPinnedArchive(
  archive: string,
  stage: string,
  entries: readonly string[],
  signal: AbortSignal,
) {
  const windows = HostProcess.Platform.defaultValue() === "win32";
  const systemRoot = process.env.SystemRoot;
  if (windows && !systemRoot) throw new Error("Missing Windows system directory.");
  const tar = windows ? NodePath.join(systemRoot!, "System32", "tar.exe") : "/usr/bin/tar";
  await execFile(tar, ["-xf", archive, "-C", stage, ...entries], {
    env: windows ? { SystemRoot: systemRoot } : { PATH: "/usr/bin:/bin" },
    windowsHide: true,
    timeout: 60_000,
    signal,
  });
}

export async function unpackNodeWithNpm(stage: string, signal: AbortSignal) {
  const spec = defaultReleases.node;
  const prefix = NodePath.dirname(NodePath.dirname(spec.entries[0]!));
  await unpackPinnedTool(stage, spec, [...spec.entries, prefix + "/lib/node_modules/npm"], signal);
  const distribution = NodePath.join(stage, prefix);
  await verifyTool(NodePath.join(distribution, "bin/node"), spec.executable, signal);
  return distribution;
}

async function install(
  root: string,
  name: Tool,
  destination: string,
  spec: (typeof defaultReleases)[Tool],
) {
  const stage = await NodeFSP.mkdtemp(NodePath.join(root, "tool-"));
  try {
    await unpackPinnedTool(stage, spec, spec.entries, AbortSignal.timeout(180_000));
    await NodeFSP.mkdir(destination, { mode: 0o700, recursive: true });
    if (!(await NodeFSP.lstat(destination)).isDirectory())
      throw new Error("Invalid T3 tools folder.");
    for (const entry of spec.entries) {
      const file = NodePath.join(stage, entry);
      const target =
        NodePath.basename(entry) === "git-remote-http"
          ? "git-remote-https"
          : NodePath.basename(entry);
      if (target === name) await verifyTool(file, spec.executable);
      if (target === "git-remote-https") await verifyTool(file, helperHash);
      await NodeFSP.rename(file, NodePath.join(destination, target));
    }
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}

export function createT3BuildTools(
  root: string,
  env: NodeJS.ProcessEnv,
  findLocal?: (name: Tool) => Promise<string | undefined>,
  nodeMajor: 24 | 26 = 26,
) {
  const releases = nodeMajor === 24 ? { ...defaultReleases, node: node24 } : defaultReleases;
  const directory = (name: Tool) =>
    NodePath.join(root, `tool-${name}-${releases[name].hash.slice(0, 12)}`);
  const search = [...new Set(env.PATH?.split(NodePath.delimiter).filter(NodePath.isAbsolute))];
  const resolved = new Map<Tool, string>();
  const checksums = new Map<string, string>();

  async function checkTool(file: string, expected: string) {
    const stat = await NodeFSP.lstat(file, { bigint: true });
    if (!stat.isFile() || !(stat.mode & 0o111n)) throw new Error("Invalid T3 executable.");
    const stamp = [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(":");
    if (checksums.get(file) !== stamp) {
      await verifyTool(file, expected);
      checksums.set(file, stamp);
    }
  }

  async function find(name: Tool) {
    const cached = resolved.get(name);
    const managed = NodePath.join(directory(name), name);
    if (cached && cached !== managed) return cached;
    try {
      if ((await NodeFSP.lstat(directory(name))).isDirectory()) {
        await checkTool(managed, releases[name].executable);
        if (name === "git")
          await checkTool(NodePath.join(directory(name), "git-remote-https"), helperHash);
        resolved.set(name, managed);
        return managed;
      }
    } catch {
      // A missing or damaged installation can be replaced after consent.
    }
    if (findLocal) return findLocal(name);
    const probe = {
      timeout: 4_000,
      cwd: await toolProbeCwd(root),
      env: { ...env, COREPACK_ENABLE_NETWORK: "0" },
    };
    for (const bin of search) {
      const file = NodePath.join(bin, name);
      try {
        await NodeFSP.access(file, NodeFS.constants.X_OK);
        // A bare macOS Git shim would otherwise prompt to install Xcode.
        if (
          HostProcess.Platform.defaultValue() === "darwin" &&
          name === "git" &&
          (await NodeFSP.realpath(file)) === "/usr/bin/git"
        )
          await execFile("/usr/bin/xcode-select", ["-p"], probe);
        const { stdout } = await execFile(file, ["--version"], probe);
        if (!compatible(name, stdout.trim(), nodeMajor)) continue;
        resolved.set(name, file);
        return file;
      } catch {
        continue;
      }
    }
    return undefined;
  }

  async function ensure(dependencies: boolean, confirm?: (plan: T3SetupPlan) => Promise<boolean>) {
    resolved.clear();
    const found = await Promise.all(names.map(find));
    const missing = names.filter((_, i) => !found[i]);
    if (!missing.length && !dependencies) return;
    const plan = {
      tools: missing.map((name) => releases[name].title),
      downloadBytes: missing.reduce((total, name) => total + releases[name].bytes, 0),
      dependencies,
    };
    if (!confirm) return plan;
    if (!(await confirm(plan))) throw new Error("T3 setup was cancelled.");
    if (missing.length) await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
    const results = await Promise.allSettled(
      missing.map((name) => install(root, name, directory(name), releases[name])),
    );
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }

  async function command(program: string) {
    const git = await find("git");
    const node = program === "git" ? undefined : await find("node");
    const pnpm = program === "pnpm" ? await find("pnpm") : undefined;
    if (!git || (program !== "git" && !node) || (program === "pnpm" && !pnpm))
      throw new Error("Open the editor to finish setting up T3.");
    const path = [node && NodePath.dirname(node), NodePath.dirname(git), env.PATH]
      .filter(Boolean)
      .join(NodePath.delimiter);
    return {
      program: program === "git" ? git : (pnpm ?? program),
      env: {
        ...env,
        PATH: path,
        ...(NodePath.dirname(git) === directory("git")
          ? { GIT_EXEC_PATH: directory("git"), GIT_TEMPLATE_DIR: "" }
          : {}),
      },
    };
  }
  return { ensure, command, find, hasGit: async () => !!(await find("git")) };
}
