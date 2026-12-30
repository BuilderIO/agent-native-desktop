// oxlint-disable effecttsgo/node-builtin-import -- Editor source builds probe local toolchains and unpack pinned archives without system-wide installs.
import { fetchStoreDownload } from "./StoreDownload.ts";
import {
  isPnpmEditorSource,
  type EditorSourceSpec,
  type RustTrunkEditorSourceSpec,
} from "@agent-native/shell/editorSources";
import {
  installRuntime,
  placeTool,
  managedLinker,
  linkerRelease,
  nightlyRelease,
  prepareNightly,
  verifyNightly,
} from "./OpenDawTools.ts";
import { createT3BuildTools, nodeWithNpm, downloadPinned, verifyTool } from "./T3BuildTools.ts";
import { gitRelease, intelMac } from "./MacToolReleases.ts";
import { hasAppleTools } from "./AppleTools.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";

// oxlint-disable-next-line effecttsgo/extends-native-error -- Thrown by the imperative build tool check and converted to a setupError at the launcher boundary.
export class EditorPrerequisiteError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "EditorPrerequisiteError";
  }
}

/** The mod list translates this exact text. */
export const appleToolsNeeded = "This needs Apple’s developer tools.";

export interface EditorSetupPlan {
  readonly appId: string;
  readonly appName: string;
  readonly tools: string[];
  readonly downloadBytes: number;
  readonly checkout: boolean;
}

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const rustTarget = intelMac ? "x86_64-apple-darwin" : "aarch64-apple-darwin";

const rustCompilerHash = intelMac
  ? "d61902508b0d27d80202540b96326879125dbb2c64c87094f095b471d6084f13"
  : "363255fc6383e76914f449499d3262fffa7cedbd1f3141f43a042656372ed1f4";
const rustRelease = {
  title: "Rust 1.101.0 (wasm32)",
  version: "1.101.0",
  hash: rustCompilerHash,
  components: [
    {
      url: `https://static.rust-lang.org/dist/2026-12-24/rustc-1.101.0-${rustTarget}.tar.xz`,
      bytes: intelMac ? 61_116_088 : 51_290_368,
      hash: rustCompilerHash,
      entries: [
        `rustc-1.101.0-${rustTarget}/rustc/bin`,
        `rustc-1.101.0-${rustTarget}/rustc/lib`,
        `rustc-1.101.0-${rustTarget}/rustc/libexec`,
      ],
    },
    {
      url: `https://static.rust-lang.org/dist/2026-12-24/cargo-1.101.0-${rustTarget}.tar.xz`,
      bytes: intelMac ? 9_425_172 : 8_791_704,
      hash: intelMac
        ? "af6b1252140c0588bb43a0e443844dc7969996afc3212ffcccee4a2fc3d28fa9"
        : "b0605e3bfa84d23e6566f91c8b7451b75f45ea20bb43ebb86c646c48ddfc6d37",
      entries: [`cargo-1.101.0-${rustTarget}/cargo/bin`],
    },
    {
      url: `https://static.rust-lang.org/dist/2026-12-24/rust-std-1.101.0-${rustTarget}.tar.xz`,
      bytes: intelMac ? 30_928_796 : 31_103_460,
      hash: intelMac
        ? "7ba6198488cbb87776cabcb0b711f885a2f3e7fa8ec33b121c48f52c880a01f3"
        : "7122678529507c84881fe191fa2be6d28014b9cbf73723853d161680bffe2b0d",
      entries: [`rust-std-1.101.0-${rustTarget}/rust-std-${rustTarget}/lib`],
    },
    {
      url: "https://static.rust-lang.org/dist/2026-12-24/rust-std-1.101.0-wasm32-unknown-unknown.tar.xz",
      bytes: 23_380_576,
      hash: "1ab16d107993f17138ce172dcb414fa9d382b05e937e6467847008dff3bf801a",
      entries: ["rust-std-1.101.0-wasm32-unknown-unknown/rust-std-wasm32-unknown-unknown/lib"],
    },
  ],
} as const;

const rustTotalBytes = rustRelease.components.reduce((sum, item) => sum + item.bytes, 0);

const trunkRelease = {
  title: "Trunk",
  version: "0.22.2",
  url: `https://github.com/trunk-rs/trunk/releases/download/v0.22.2/trunk-${rustTarget}.tar.gz`,
  bytes: intelMac ? 9_206_909 : 8_272_810,
  hash: intelMac
    ? "2d8fadad6f9ef3fd363474f6eaeb0bb3b92a3e17f4e4c06fa1b786184189fa2e"
    : "84238ecc7def5ece23c257a392789ead196121adf4e1e7c25302a3d9c475275a",
  entry: "trunk",
} as const;

const wasmBindgenReleases = {
  "0.2.129": {
    title: "wasm-bindgen 0.2.129",
    url: `https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.129/wasm-bindgen-0.2.129-${rustTarget}.tar.gz`,
    bytes: intelMac ? 8_374_457 : 7_925_587,
    hash: intelMac
      ? "7e028879a68ec53dae14048b55cc5215f6df75b17a9c1426fac8fa086d3202fd"
      : "81d4a23d56b3c3eb8187658329116d50e0b228a93b343825fb71f70179051cd1",
    entry: `wasm-bindgen-0.2.129-${rustTarget}/wasm-bindgen`,
  },
  "0.2.130": {
    title: "wasm-bindgen 0.2.130",
    url: `https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/wasm-bindgen-0.2.130-${rustTarget}.tar.gz`,
    bytes: intelMac ? 8_509_490 : 8_034_630,
    hash: intelMac
      ? "eb209c115b7cb95832423c1aa3f4d06d6c53f63ef74fc4b6fb79ef0b2eea5f10"
      : "b90ddb9357f584b1af897d58ad77e4cce2b48fc17e2a967bc249a87f72809444",
    entry: `wasm-bindgen-0.2.130-${rustTarget}/wasm-bindgen`,
  },
} as const;

const node22Release = intelMac
  ? ({
      title: "Node.js 22.24.0",
      version: "22.24.0",
      url: "https://nodejs.org/dist/v22.24.0/node-v22.24.0-darwin-x64.tar.gz",
      bytes: 51_311_203,
      hash: "c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741",
      entries: ["node-v22.24.0-darwin-x64/bin/node", "node-v22.24.0-darwin-x64/LICENSE"],
      executable: "87ba859040228b40d4c9ed4d909a7eab498480c1eb731b4f2eb8f1576221469e",
    } as const)
  : ({
      title: "Node.js 22.24.0",
      version: "22.24.0",
      url: "https://nodejs.org/dist/v22.24.0/node-v22.24.0-darwin-arm64.tar.gz",
      bytes: 50_034_294,
      hash: "3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b",
      entries: ["node-v22.24.0-darwin-arm64/bin/node", "node-v22.24.0-darwin-arm64/LICENSE"],
      executable: "4f84c06153e97c218e58201e9730761b0b7490aabc7eb176b3c358eca045ea92",
    } as const);

const yarnRelease = {
  title: "Yarn 1.22.22",
  version: "1.22.22",
  url: "https://registry.npmjs.org/yarn/-/yarn-1.22.22.tgz",
  bytes: 1_238_429,
  hash: "c17d3797fb9a9115bf375e31bfd30058cac6bc9c3b8807a3d8cb2094794b51ca",
  files: [
    {
      entry: "package/bin/yarn.js",
      dest: "bin/yarn.js",
      hash: "148e19db309ec9eaf7720b28df811337906eea8a1758deaa54afee60a6305e04",
    },
    {
      entry: "package/lib/cli.js",
      dest: "lib/cli.js",
      hash: "443ed69e76443b89afddccfc9faec1ff16eb5e500979cc079c696dec4c3d94ee",
    },
    {
      entry: "package/lib/v8-compile-cache.js",
      dest: "lib/v8-compile-cache.js",
      hash: "ec1d7229ff64232637f255f2f042daf9aeb59b3dd3c66db64e2c2b75cb4562d6",
    },
    {
      entry: "package/package.json",
      dest: "package.json",
      hash: "9533b84eaaeea708ab99bcf92772bc81c7389f90a04f8b0188c163f9b3b621c3",
    },
    {
      entry: "package/LICENSE",
      dest: "LICENSE",
      hash: "ae09761b5d27e237571245437653b483bbb85de3cc64b802e8ef47d03aabec1e",
    },
  ],
} as const;

const bunRelease = intelMac
  ? ({
      title: "Bun 1.4.5",
      version: "1.4.5",
      url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-darwin-x64-baseline.zip",
      bytes: 43_473_877,
      hash: "fb0121739a7e80e7511b6bfe4d2116422b48ba18a013acadef0c425348e95891",
      entry: "bun-darwin-x64-baseline/bun",
      executable: "88f97645b270aef20f9f9442f1658461cab3e7128e658af4615144e3396f084a",
    } as const)
  : ({
      title: "Bun 1.4.5",
      version: "1.4.5",
      url: "https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-darwin-aarch64.zip",
      bytes: 39_827_261,
      hash: "b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10",
      entry: "bun-darwin-aarch64/bun",
      executable: "e2984124f1514e1e6bbda20adedbf07a02c443c6a5828853a15c7c7abf78e19f",
    } as const);

async function exists(path: string) {
  return NodeFSP.lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
}

async function verifyHash(path: string, expected: string) {
  if (!(await NodeFSP.lstat(path)).isFile()) throw new Error("Invalid editor build tool.");
  const hash = NodeCrypto.createHash("sha256");
  await NodeStreamPromises.pipeline(NodeFS.createReadStream(path), hash);
  if (hash.digest("hex") !== expected)
    throw new Error("The editor build tool checksum did not match.");
}

export async function downloadVerified(
  url: string,
  maxBytes: number,
  expectedHash: string,
  dest: string,
  signal = AbortSignal.timeout(300_000),
  onProgress?: () => void,
) {
  const response = await fetchStoreDownload(url, { credentials: "omit", signal });
  if (!response.ok || !response.body)
    throw new Error(`Could not download build tool (${response.status}).`);
  let bytes = 0;
  await NodeStreamPromises.pipeline(
    response.body,
    async function* (chunks) {
      for await (const chunk of chunks) {
        if (chunk.byteLength) onProgress?.();
        bytes += chunk.byteLength;
        if (bytes > maxBytes) throw new Error("The editor build tool download is too large.");
        yield chunk;
      }
    },
    NodeFS.createWriteStream(dest, { flags: "wx", mode: 0o600 }),
    { signal },
  );
  await verifyHash(dest, expectedHash);
}

function compatibleGit(version: string) {
  const match = /^git version (\d+)\.(\d+)\./.exec(version);
  return !!match && (Number(match[1]) > 2 || (Number(match[1]) === 2 && Number(match[2]) >= 38));
}

function matchesPinnedRust(version: string) {
  return /^rustc (\d+\.\d+\.\d+)\b/.exec(version)?.[1] === rustRelease.version;
}

function compatibleRust(version: string, minMinor: number) {
  const match = /^rustc (\d+)\.(\d+)\./.exec(version);
  return (
    !!match && (Number(match[1]) > 1 || (Number(match[1]) === 1 && Number(match[2]) >= minMinor))
  );
}

function requiresTrunk(spec: RustTrunkEditorSourceSpec) {
  return (
    !spec.native &&
    spec.build !== "xtask-web" &&
    spec.id !== "effectcraft" &&
    spec.id !== "filmcraft"
  );
}

function compatibleTrunk(version: string, expected: string) {
  return /^trunk (\d+\.\d+\.\d+)\b/.exec(version)?.[1] === expected;
}

function compatibleTrunkFloor(version: string) {
  const match = /^trunk (\d+)\.(\d+)\./.exec(version);
  return !!match && (Number(match[1]) > 0 || Number(match[2]) >= 21);
}

function compatibleWasmBindgen(version: string, expected: string) {
  return version.trim() === `wasm-bindgen ${expected}`;
}

function compatibleNode(version: string, major: number) {
  return new RegExp(`^v${major}\\.\\d+\\.\\d+$`).test(version.trim());
}

// pnpm switches itself to the version a repository pins, so any current major can start the build.
function compatiblePnpm(version: string) {
  const major = /^(\d+)\.\d+\.\d+$/.exec(version.trim())?.[1];
  return major !== undefined && Number(major) >= 10;
}

// Skyline's upstream accepts Node 24.15 and newer even releases. Only an installed Node is used.
function compatibleSkylineNode(version: string, minMinor: number) {
  const match = /^v(\d+)\.(\d+)\.\d+$/.exec(version.trim());
  if (!match) return false;
  const major = Number(match[1]);
  return (major === 24 && Number(match[2]) >= minMinor) || (major >= 26 && major % 2 === 0);
}

function compatibleYarn(version: string, expected: string) {
  return version.trim() === expected;
}

function compatibleBun(version: string) {
  const match = /^1\.(\d+)\.\d+$/.exec(version.trim());
  return !!match && Number(match[1]) >= 3;
}

async function installNode22(
  root: string,
  destination: string,
  includeNpm = false,
  signal?: AbortSignal,
) {
  const stage = await NodeFSP.mkdtemp(NodePath.join(root, "tool-node-"));
  try {
    const archive = NodePath.join(stage, "archive.tar.gz");
    await downloadVerified(
      node22Release.url,
      node22Release.bytes,
      node22Release.hash,
      archive,
      signal,
    );
    const npmDir = NodePath.join(
      NodePath.dirname(node22Release.entries[1]),
      "lib/node_modules/npm",
    );
    await execFile(
      "/usr/bin/tar",
      ["-xzf", archive, "-C", stage, ...node22Release.entries, ...(includeNpm ? [npmDir] : [])],
      {
        env: { PATH: "/usr/bin:/bin" },
        timeout: 60_000,
        signal,
      },
    );
    const extracted = NodePath.join(stage, node22Release.entries[0]);
    await verifyHash(extracted, node22Release.executable);
    await NodeFSP.chmod(extracted, 0o755);
    const out = NodePath.join(stage, "out");
    await NodeFSP.mkdir(NodePath.join(out, "bin"), { mode: 0o700, recursive: true });
    await NodeFSP.rename(extracted, NodePath.join(out, "bin/node"));
    if (includeNpm) {
      await NodeFSP.mkdir(NodePath.join(out, "lib/node_modules"), { recursive: true });
      await NodeFSP.rename(
        NodePath.join(stage, npmDir),
        NodePath.join(out, "lib/node_modules/npm"),
      );
    }
    const license = NodePath.join(stage, node22Release.entries[1]);
    if ((await exists(license))?.isFile()) {
      await NodeFSP.rename(license, NodePath.join(out, "LICENSE"));
    }
    signal?.throwIfAborted();
    await NodeFSP.rm(destination, { recursive: true, force: true });
    await NodeFSP.rename(out, destination);
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}

async function installYarn(root: string, destination: string, signal?: AbortSignal) {
  const stage = await NodeFSP.mkdtemp(NodePath.join(root, "tool-yarn-"));
  try {
    const archive = NodePath.join(stage, "archive.tgz");
    await downloadVerified(yarnRelease.url, yarnRelease.bytes, yarnRelease.hash, archive, signal);
    await execFile(
      "/usr/bin/tar",
      ["-xzf", archive, "-C", stage, ...yarnRelease.files.map((item) => item.entry)],
      { env: { PATH: "/usr/bin:/bin" }, timeout: 60_000, signal },
    );
    const out = NodePath.join(stage, "out");
    await NodeFSP.mkdir(out, { mode: 0o700, recursive: true });
    for (const item of yarnRelease.files) {
      const file = NodePath.join(stage, item.entry);
      await verifyHash(file, item.hash);
      const target = NodePath.join(out, item.dest);
      await NodeFSP.mkdir(NodePath.dirname(target), { mode: 0o700, recursive: true });
      await NodeFSP.rename(file, target);
    }
    signal?.throwIfAborted();
    await NodeFSP.rm(destination, { recursive: true, force: true });
    await NodeFSP.rename(out, destination);
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}

async function installBun(root: string, destination: string) {
  const stage = await NodeFSP.mkdtemp(NodePath.join(root, "tool-bun-"));
  try {
    const archive = NodePath.join(stage, "archive.zip");
    await downloadVerified(bunRelease.url, bunRelease.bytes, bunRelease.hash, archive);
    await execFile("/usr/bin/tar", ["-xf", archive, "-C", stage, bunRelease.entry], {
      env: { PATH: "/usr/bin:/bin" },
      timeout: 60_000,
    });
    const extracted = NodePath.join(stage, bunRelease.entry);
    await verifyHash(extracted, bunRelease.executable);
    await NodeFSP.chmod(extracted, 0o755);
    const out = NodePath.join(stage, "out");
    await NodeFSP.mkdir(out, { mode: 0o700, recursive: true });
    await NodeFSP.rename(extracted, NodePath.join(out, "bun"));
    await NodeFSP.rm(destination, { recursive: true, force: true });
    await NodeFSP.rename(out, destination);
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}

async function installGit(
  root: string,
  destination: string,
  signal = AbortSignal.timeout(300_000),
) {
  const stage = await NodeFSP.mkdtemp(NodePath.join(root, "tool-git-"));
  try {
    const archive = NodePath.join(stage, "archive.tar.gz");
    await downloadPinned(gitRelease, archive, signal);
    await execFile("/usr/bin/tar", ["-xzf", archive, "-C", stage, ...gitRelease.entries], {
      signal,
      env: { PATH: "/usr/bin:/bin" },
      timeout: 60_000,
    });
    const out = NodePath.join(stage, "out");
    await NodeFSP.mkdir(out, { mode: 0o700, recursive: true });
    for (const entry of gitRelease.entries) {
      const file = NodePath.join(stage, entry);
      const target =
        NodePath.basename(entry) === "git-remote-http"
          ? "git-remote-https"
          : NodePath.basename(entry);
      if (target === "git") await verifyHash(file, gitRelease.executable);
      if (target === "git-remote-https") await verifyHash(file, gitRelease.helperHash);
      await NodeFSP.rename(file, NodePath.join(out, target));
    }
    signal.throwIfAborted();
    await NodeFSP.rm(destination, { recursive: true, force: true });
    await NodeFSP.rename(out, destination);
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}

async function installSingleBinary(
  root: string,
  spec: { url: string; bytes: number; hash: string; entry: string },
  binaryName: string,
  destination: string,
) {
  const stage = await NodeFSP.mkdtemp(NodePath.join(root, `tool-${binaryName}-`));
  try {
    const archive = NodePath.join(stage, "archive.tar.gz");
    await downloadVerified(spec.url, spec.bytes, spec.hash, archive);
    await execFile("/usr/bin/tar", ["-xzf", archive, "-C", stage, spec.entry], {
      env: { PATH: "/usr/bin:/bin" },
      timeout: 60_000,
    });
    const extracted = NodePath.join(stage, spec.entry);
    if (!(await NodeFSP.lstat(extracted)).isFile())
      throw new Error(`Missing ${binaryName} binary.`);
    const out = NodePath.join(stage, "out");
    await NodeFSP.mkdir(out, { mode: 0o700, recursive: true });
    await NodeFSP.chmod(extracted, 0o755);
    await NodeFSP.rename(extracted, NodePath.join(out, binaryName));
    await NodeFSP.rm(destination, { recursive: true, force: true });
    await NodeFSP.rename(out, destination);
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}

async function installRust(
  root: string,
  destination: string,
  release: typeof rustRelease | typeof nightlyRelease,
  valid: () => Promise<unknown>,
  signal?: AbortSignal,
) {
  const stage = await NodeFSP.mkdtemp(NodePath.join(root, "tool-rust-"));
  try {
    const out = NodePath.join(stage, "sysroot");
    await NodeFSP.mkdir(out, { mode: 0o700, recursive: true });
    for (const [index, component] of release.components.entries()) {
      const archive = NodePath.join(stage, `component-${index}.tar.xz`);
      await downloadPinned(
        { title: release.title, ...component },
        archive,
        signal ?? AbortSignal.timeout(300_000),
      );
      await execFile(
        "/usr/bin/tar",
        ["-xJf", archive, "--strip-components=2", "-C", out, ...component.entries],
        { env: { PATH: "/usr/bin:/bin" }, timeout: 180_000, signal },
      );
      await NodeFSP.rm(archive, { force: true });
    }
    if (
      !(await exists(NodePath.join(out, "bin/rustc")))?.isFile() ||
      !(await exists(NodePath.join(out, "bin/cargo")))?.isFile() ||
      !(await exists(NodePath.join(out, "lib/rustlib/wasm32-unknown-unknown/lib")))?.isDirectory()
    ) {
      throw new Error("Rust toolchain setup did not finish.");
    }
    if (release === nightlyRelease) await prepareNightly(out, signal);
    signal?.throwIfAborted();
    await placeTool(out, destination, valid);
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}

export function createEditorBuildTools(
  root: string,
  env: NodeJS.ProcessEnv,
  options: {
    readonly autoInstall?: boolean;
    readonly hasAppleTools?: typeof hasAppleTools;
  } = {},
) {
  const search = [...new Set(env.PATH?.split(NodePath.delimiter).filter(NodePath.isAbsolute))];
  const gitDir = () => NodePath.join(root, `tool-git-${gitRelease.hash.slice(0, 12)}`);
  const rustDir = () =>
    NodePath.join(root, `tool-rust-${rustRelease.version}-${rustRelease.hash.slice(0, 12)}`);
  const trunkDir = () => NodePath.join(root, `tool-trunk-${trunkRelease.hash.slice(0, 12)}`);
  const bindgenDir = (version: keyof typeof wasmBindgenReleases) =>
    NodePath.join(
      root,
      `tool-wasm-bindgen-${version}-${wasmBindgenReleases[version].hash.slice(0, 12)}`,
    );
  const node22Dir = () =>
    NodePath.join(root, `tool-node-${node22Release.version}-${node22Release.hash.slice(0, 12)}`);
  const yarnDir = () =>
    NodePath.join(root, `tool-yarn-${yarnRelease.version}-${yarnRelease.hash.slice(0, 12)}`);
  const bunDir = () =>
    NodePath.join(root, `tool-bun-${bunRelease.version}-${bunRelease.hash.slice(0, 12)}`);

  const canAutoInstall = () =>
    options.autoInstall ??
    (intelMac ||
      (HostProcess.Platform.defaultValue() === "darwin" &&
        HostProcess.Architecture.defaultValue() === "arm64"));

  async function probeExec(file: string, args: string[], probeEnv = env, signal?: AbortSignal) {
    // Cold first-exec of freshly extracted macOS toolchains (e.g. rustc + librustc_driver)
    // can take several seconds under XProtect/dyld verification; avoid false re-download prompts.
    const { stdout } = await execFile(file, args, {
      timeout: 30_000,
      cwd: root,
      env: probeEnv,
      signal,
    });
    return stdout.trim();
  }

  // A single preview can issue dozens of Git commands. Reuse only a successful
  // local version check, never a managed tool digest or an explicit setup probe.
  let checkedLocalGit: string | undefined;
  async function findGit(usage: "probe" | "command" = "probe", signal?: AbortSignal) {
    if (usage === "probe") checkedLocalGit = undefined;
    const managed = NodePath.join(gitDir(), "git");
    if ((await exists(managed))?.isFile()) {
      try {
        await verifyHash(managed, gitRelease.executable);
        await verifyHash(NodePath.join(gitDir(), "git-remote-https"), gitRelease.helperHash);
        return managed;
      } catch {
        // Damaged managed git will be replaced after consent.
      }
    }
    for (const bin of search) {
      signal?.throwIfAborted();
      const file = NodePath.join(bin, "git");
      try {
        await NodeFSP.access(file, NodeFS.constants.X_OK);
        if (
          HostProcess.Platform.defaultValue() === "darwin" &&
          (await NodeFSP.realpath(file)) === "/usr/bin/git"
        ) {
          await execFile("/usr/bin/xcode-select", ["-p"], {
            timeout: 4_000,
            cwd: root,
            env,
            signal,
          });
          // This shim can point to a different toolchain without changing on disk.
          if (compatibleGit(await probeExec(file, ["--version"], env, signal))) return file;
          continue;
        }
        const { dev, ino, size, mtimeNs, ctimeNs } = await NodeFSP.stat(file, { bigint: true });
        const identity = `${file}:${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
        if (checkedLocalGit === identity) return file;
        if (compatibleGit(await probeExec(file, ["--version"], env, signal))) {
          checkedLocalGit = identity;
          return file;
        }
      } catch {
        continue;
      }
    }
    return undefined;
  }

  async function validRustPair(
    rustcPath: string,
    cargoPath: string,
    minMinor: number,
    wasm = true,
  ): Promise<{ rustc: string; cargo: string } | undefined> {
    // Probe outside any editor checkout and without an inherited toolchain override so a
    // rustup proxy reports the host default, never an editor-pinned toolchain it may lack.
    const probeEnv = { ...env, RUSTUP_TOOLCHAIN: undefined, RUSTUP_AUTO_INSTALL: "0" };
    // Exact pins only where Desktop can download its managed copies; everywhere else the
    // host tools are the only option, so any version meeting the editor's floor is reused.
    const exact = canAutoInstall();
    try {
      await NodeFSP.access(rustcPath, NodeFS.constants.X_OK);
      await NodeFSP.access(cargoPath, NodeFS.constants.X_OK);
      const [version] = await Promise.all([
        probeExec(rustcPath, ["--version"], probeEnv),
        probeExec(cargoPath, ["--version"], probeEnv),
      ]);
      if (!(exact ? matchesPinnedRust(version) : compatibleRust(version, minMinor)))
        return undefined;
      const sysroot = await probeExec(rustcPath, ["--print", "sysroot"], probeEnv);
      if (
        wasm &&
        !(
          await exists(NodePath.join(sysroot, "lib/rustlib/wasm32-unknown-unknown/lib"))
        )?.isDirectory()
      ) {
        return undefined;
      }
      // Prefer the resolved toolchain's direct rustc/cargo binaries over the rustup proxies:
      // a proxy would read the editor checkout's rust-toolchain.toml and fail when the host
      // rustup lacks that pinned toolchain.
      const directRustc = NodePath.join(sysroot, "bin/rustc");
      const directCargo = NodePath.join(sysroot, "bin/cargo");
      try {
        await Promise.all([
          NodeFSP.access(directRustc, NodeFS.constants.X_OK),
          NodeFSP.access(directCargo, NodeFS.constants.X_OK),
        ]);
        return { rustc: directRustc, cargo: directCargo };
      } catch {
        // Without managed downloads a proxy pair at an acceptable version still builds;
        // with them, never fall back to a proxy that reads the checkout's toolchain pin.
        return exact ? undefined : { rustc: rustcPath, cargo: cargoPath };
      }
    } catch {
      return undefined;
    }
  }

  async function managedRust(minMinor: number) {
    const rustc = NodePath.join(rustDir(), "bin/rustc");
    const cargo = NodePath.join(rustDir(), "bin/cargo");
    return validRustPair(rustc, cargo, minMinor);
  }

  async function findRust(
    minMinor: number,
    wasm: boolean,
  ): Promise<{ rustc: string; cargo: string } | undefined> {
    const managed = await managedRust(minMinor);
    if (managed) return managed;
    for (const bin of search) {
      const found = await validRustPair(
        NodePath.join(bin, "rustc"),
        NodePath.join(bin, "cargo"),
        minMinor,
        wasm,
      );
      if (found) return found;
    }
    return undefined;
  }

  async function findTrunk() {
    // Exact Trunk pin only where managed downloads exist; elsewhere trunk 0.21+ builds.
    const trunkOk = (version: string) =>
      canAutoInstall()
        ? compatibleTrunk(version, trunkRelease.version)
        : compatibleTrunkFloor(version);
    const managed = NodePath.join(trunkDir(), "trunk");
    if ((await exists(managed))?.isFile()) {
      try {
        if (trunkOk(await probeExec(managed, ["--version"]))) return managed;
      } catch {
        // Damaged managed trunk will be replaced after consent.
      }
    }
    for (const bin of search) {
      const file = NodePath.join(bin, "trunk");
      try {
        await NodeFSP.access(file, NodeFS.constants.X_OK);
        if (trunkOk(await probeExec(file, ["--version"]))) return file;
      } catch {
        continue;
      }
    }
    return undefined;
  }

  async function findWasmBindgen(version: keyof typeof wasmBindgenReleases) {
    const managed = NodePath.join(bindgenDir(version), "wasm-bindgen");
    if ((await exists(managed))?.isFile()) {
      try {
        if (compatibleWasmBindgen(await probeExec(managed, ["--version"]), version)) return managed;
      } catch {
        // Damaged managed wasm-bindgen will be replaced after consent.
      }
    }
    for (const bin of search) {
      const file = NodePath.join(bin, "wasm-bindgen");
      try {
        await NodeFSP.access(file, NodeFS.constants.X_OK);
        if (compatibleWasmBindgen(await probeExec(file, ["--version"]), version)) return file;
      } catch {
        continue;
      }
    }
    return undefined;
  }

  const nodeNpmDir = () => node22Dir() + "-npm";
  const npmCli = (node: string) =>
    NodePath.resolve(NodePath.dirname(node), "../lib/node_modules/npm/bin/npm-cli.js");
  async function findNode(major: number, withNpm = false) {
    const managed = NodePath.join(withNpm ? nodeNpmDir() : node22Dir(), "bin/node");
    if ((await exists(managed))?.isFile()) {
      try {
        await verifyHash(managed, node22Release.executable);
        if (
          compatibleNode(await probeExec(managed, ["-v"]), major) &&
          (!withNpm || (await exists(npmCli(managed)))?.isFile())
        )
          return managed;
      } catch {
        // Damaged managed node will be replaced after consent.
      }
    }
    const nvmRoot = NodePath.join(NodeOS.homedir(), ".nvm/versions/node");
    const nvmBins: string[] = [];
    if ((await exists(nvmRoot))?.isDirectory()) {
      const entries = await NodeFSP.readdir(nvmRoot).catch(() => [] as string[]);
      for (const entry of entries.sort().reverse()) {
        if (entry.startsWith(`v${major}.`)) nvmBins.push(NodePath.join(nvmRoot, entry, "bin"));
      }
    }
    for (const bin of [...search, ...nvmBins]) {
      const file = NodePath.join(bin, "node");
      try {
        await NodeFSP.access(file, NodeFS.constants.X_OK);
        if (
          compatibleNode(await probeExec(file, ["-v"]), major) &&
          (!withNpm || (await exists(npmCli(file)))?.isFile())
        )
          return file;
      } catch {
        continue;
      }
    }
    return undefined;
  }

  async function findPnpm() {
    const home = NodeOS.homedir();
    const common = [
      NodePath.join(home, "Library/pnpm"),
      NodePath.join(home, ".local/share/pnpm"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
    ];
    for (const bin of [...search, ...common]) {
      const file = NodePath.join(bin, "pnpm");
      try {
        await NodeFSP.access(file, NodeFS.constants.X_OK);
        if (
          compatiblePnpm(
            await probeExec(file, ["--version"], { ...env, COREPACK_ENABLE_NETWORK: "0" }),
          )
        )
          return file;
      } catch {
        continue;
      }
    }
    return undefined;
  }

  // PostHog and Univer use the same verified Mac tool archives as T3. Keep the editor's
  // local discovery (including nvm) and let pnpm honor the checkout's packageManager pin.
  const workspaceTools = (major: 24 | 26) =>
    createT3BuildTools(
      root,
      env,
      (name) => {
        if (name === "git") return findGit();
        if (name === "node") return findNode(major);
        return findPnpm();
      },
      major,
    );
  const pnpmTools = { 24: workspaceTools(24), 26: workspaceTools(26) };

  const openDawNodeDir = NodePath.join(root, "tool-node-npm-" + nodeWithNpm.hash.slice(0, 12));
  const nightlyDir = NodePath.join(root, nightlyRelease.directory);
  const linkerDir = NodePath.join(root, "tool-zig-" + linkerRelease.hash.slice(0, 12));

  async function findNpmNode(
    spec: Extract<EditorSourceSpec, { kind: "npm-vite" | "npm-next-standalone" | "npm-wasm" }>,
    signal?: AbortSignal,
  ) {
    const nvmRoot = NodePath.join(NodeOS.homedir(), ".nvm/versions/node");
    const nvmBins: string[] = [];
    if ((await exists(nvmRoot))?.isDirectory()) {
      const entries = await NodeFSP.readdir(nvmRoot).catch(() => [] as string[]);
      for (const entry of entries.sort().reverse())
        nvmBins.push(NodePath.join(nvmRoot, entry, "bin"));
    }
    const managed = NodePath.join(openDawNodeDir, "bin");
    const bins =
      spec.kind === "npm-wasm" ? [managed, ...search, ...nvmBins] : [...search, ...nvmBins];
    for (const bin of bins) {
      signal?.throwIfAborted();
      const file = NodePath.join(bin, "node");
      try {
        await NodeFSP.access(file, NodeFS.constants.X_OK);
        if (bin === managed) await verifyTool(file, nodeWithNpm.executable, signal);
        if (spec.kind === "npm-wasm") {
          await NodeFSP.access(NodePath.join(bin, "npm"), NodeFS.constants.X_OK);
          await NodeFSP.access(NodePath.join(bin, "npx"), NodeFS.constants.X_OK);
        }
        const version = await probeExec(file, ["-v"], env, signal);
        if (!(await exists(npmCli(file)))?.isFile()) continue;
        if (spec.kind === "npm-vite" || spec.kind === "npm-next-standalone") {
          if (compatibleSkylineNode(version, spec.nodeMinMinor)) return file;
        } else if (
          Number(/^v(\d+)\./.exec(version)?.[1]) >= spec.nodeMajor &&
          /^11\.\d+\.\d+$/.test(await probeExec(file, [npmCli(file), "--version"], env, signal))
        ) {
          return file;
        }
      } catch {
        continue;
      }
    }
    if (spec.kind === "npm-vite" || spec.kind === "npm-next-standalone")
      throw new EditorPrerequisiteError(
        `Install Node.js ${spec.nodeMajor}.${spec.nodeMinMinor} or newer to edit ${spec.name} source.`,
      );
    return undefined;
  }

  async function macLinker(spec: EditorSourceSpec, signal?: AbortSignal) {
    // Rust runs native build scripts even for a WASM target. Avoid invoking Apple's
    // cc shim without the command line tools, which would prompt for a global install.
    const check = options.hasAppleTools ?? hasAppleTools;
    if (HostProcess.Platform.defaultValue() !== "darwin" || (await check(env, signal))) return {};
    if ((spec.kind === "rust-trunk" || spec.kind === "npm-electron") && spec.needsAppleTools)
      throw new EditorPrerequisiteError(appleToolsNeeded);
    return managedLinker(linkerDir, signal).catch(() => {
      signal?.throwIfAborted();
      return undefined;
    });
  }

  async function openDawRust(signal?: AbortSignal) {
    const cargoHome = env.CARGO_HOME ?? NodePath.join(root, "cargo-home");
    const bin = await verifyNightly(nightlyDir, signal).catch(() => undefined);
    signal?.throwIfAborted();
    if (bin) {
      return {
        bin,
        rust: {
          CARGO_HOME: cargoHome,
          RUSTUP_HOME: NodePath.join(root, "rustup-home"),
          RUSTUP_AUTO_INSTALL: "0",
          RUSTC: NodePath.join(bin, "rustc"),
        },
      };
    }
    // The build uses cargo +nightly. Probe the existing rustup installation without
    // allowing the proxy to install a new toolchain or use the user's Cargo home.
    const rust = {
      RUSTUP_HOME:
        env.RUSTUP_HOME ?? process.env.RUSTUP_HOME ?? NodePath.join(NodeOS.homedir(), ".rustup"),
      RUSTUP_AUTO_INSTALL: "0",
      RUSTUP_TOOLCHAIN: "nightly",
      CARGO_HOME: cargoHome,
    };
    // An older rustup can install a missing toolchain while probing a proxy.
    const installed = await NodeFSP.readdir(NodePath.join(rust.RUSTUP_HOME, "toolchains")).catch(
      () => [],
    );
    if (!installed.some((name) => /^nightly-[a-z]/.test(name))) return undefined;
    const probe = { ...env, ...rust };
    for (const bin of search) {
      signal?.throwIfAborted();
      try {
        const rustup = NodePath.join(bin, "rustup");
        await NodeFSP.access(rustup, NodeFS.constants.X_OK);
        const [components, cargo, compiler] = await Promise.all([
          probeExec(
            rustup,
            ["component", "list", "--installed", "--toolchain", "nightly"],
            probe,
            signal,
          ),
          probeExec(NodePath.join(bin, "cargo"), ["+nightly", "--version"], probe, signal),
          probeExec(NodePath.join(bin, "rustc"), ["+nightly", "--version"], probe, signal),
        ]);
        if (
          /^rust-src$/m.test(components) &&
          /^rust-std-wasm32-unknown-unknown$/m.test(components) &&
          cargo.includes("nightly") &&
          compiler.includes("nightly")
        ) {
          return { bin, rust };
        }
      } catch {
        continue;
      }
    }
    return undefined;
  }

  async function pinnedYarn(dir: string) {
    for (const item of yarnRelease.files) {
      await verifyHash(NodePath.join(dir, item.dest), item.hash);
    }
    return { kind: "js" as const, path: NodePath.join(dir, "bin/yarn.js") };
  }

  async function findYarn(
    expectedVersion: string,
    major: number,
    node: string | undefined,
  ): Promise<
    | { readonly kind: "js"; readonly path: string }
    | { readonly kind: "bin"; readonly path: string }
    | undefined
  > {
    const managed = NodePath.join(yarnDir(), "bin/yarn.js");
    if ((await exists(managed))?.isFile()) {
      try {
        return await pinnedYarn(yarnDir());
      } catch {
        // Damaged managed yarn will be replaced after consent.
      }
    }
    const probeEnv = node
      ? {
          ...env,
          PATH: [NodePath.dirname(node), env.PATH].filter(Boolean).join(NodePath.delimiter),
        }
      : env;
    for (const bin of search) {
      const file = NodePath.join(bin, "yarn");
      try {
        await NodeFSP.access(file, NodeFS.constants.X_OK);
        // Classic launchers can prefer a sibling Node over PATH. Run a verified
        // Yarn distribution directly with the same Node that builds the editor.
        const launcher = await NodeFSP.realpath(file);
        const entry = NodePath.join(NodePath.dirname(launcher), "yarn.js");
        const script = await NodeFSP.realpath(entry).catch(() => undefined);
        if (script) {
          const pinned = await pinnedYarn(NodePath.dirname(NodePath.dirname(script))).catch(
            () => undefined,
          );
          if (pinned) return pinned;
        }
        // An opaque wrapper can select its own runtime. Check the actual Node
        // it starts in the build environment before offering to reuse it.
        if (
          compatibleYarn(await probeExec(file, ["--version"], probeEnv), expectedVersion) &&
          compatibleNode(
            await probeExec(file, ["--silent", "node", "-p", "process.version"], probeEnv),
            major,
          )
        ) {
          return { kind: "bin", path: file };
        }
      } catch {
        continue;
      }
    }
    return undefined;
  }

  async function findBun() {
    const managed = NodePath.join(bunDir(), "bun");
    if ((await exists(managed))?.isFile()) {
      try {
        await verifyHash(managed, bunRelease.executable);
        if (compatibleBun(await probeExec(managed, ["--version"]))) return managed;
      } catch {
        // Damaged managed bun will be replaced after consent.
      }
    }
    for (const bin of search) {
      const file = NodePath.join(bin, "bun");
      try {
        await NodeFSP.access(file, NodeFS.constants.X_OK);
        if (compatibleBun(await probeExec(file, ["--version"]))) return file;
      } catch {
        continue;
      }
    }
    return undefined;
  }

  async function ensure(
    spec: EditorSourceSpec,
    checkout: boolean,
    confirm: (plan: EditorSetupPlan) => Promise<boolean>,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
    if (spec.kind === "static") {
      const git = await findGit();
      if (git && !checkout) return;
      if (!git && !canAutoInstall())
        throw new Error(`Install git to edit ${spec.name} source on this platform.`);
      const approved = await confirm({
        appId: spec.id,
        appName: spec.name,
        tools: git ? [] : [gitRelease.title],
        downloadBytes: git ? 0 : gitRelease.bytes,
        checkout,
      });
      if (!approved) throw new Error(`${spec.name} source setup was cancelled.`);
      if (!git) await installGit(root, gitDir());
      return;
    }

    if (
      spec.kind === "npm-vite" ||
      spec.kind === "npm-next-standalone" ||
      spec.kind === "npm-wasm"
    ) {
      const daw = spec.kind === "npm-wasm";
      const [git, node, rust, linker] = await Promise.all([
        findGit("probe", signal),
        findNpmNode(spec, signal),
        daw ? openDawRust(signal) : undefined,
        daw ? macLinker(spec, signal) : undefined,
      ]);
      signal?.throwIfAborted();
      const missing = [];
      if (!git) missing.push(gitRelease);
      if (daw && !node) missing.push(nodeWithNpm);
      if (daw && !rust) missing.push(nightlyRelease);
      if (daw && !linker) missing.push(linkerRelease);
      if (!missing.length && (!checkout || !daw)) return;
      if (missing.length && !canAutoInstall())
        throw new EditorPrerequisiteError(
          `Install ${missing.map((item) => item.title).join(", ")} to edit ${spec.name} source on this platform.`,
        );
      const approved = await confirm({
        appId: spec.id,
        appName: spec.name,
        tools: missing.map((item) => item.title),
        downloadBytes: missing.reduce((sum, item) => sum + item.bytes, 0),
        checkout,
      });
      if (!approved) throw new Error(`${spec.name} source setup was cancelled.`);
      for (const item of missing) {
        signal?.throwIfAborted();
        const timeout = AbortSignal.timeout(300_000);
        const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
        try {
          if (item === gitRelease) await installGit(root, gitDir(), stop);
          else if (item === nightlyRelease)
            await installRust(
              root,
              nightlyDir,
              nightlyRelease,
              () => verifyNightly(nightlyDir),
              stop,
            );
          else if (item === nodeWithNpm)
            await installRuntime(root, openDawNodeDir, nodeWithNpm, stop);
          else await installRuntime(root, linkerDir, linkerRelease, stop);
        } catch (error) {
          signal?.throwIfAborted();
          if (!daw) throw error;
          const hint =
            error instanceof TypeError || stop.aborted
              ? "Check your internet connection and try again."
              : "Retry setup to download a verified copy.";
          throw new EditorPrerequisiteError(`Could not set up ${item.title} for openDAW. ${hint}`, {
            cause: error,
          });
        }
      }
      return;
    }

    if (
      spec.kind === "yarn-workspace" ||
      spec.kind === "node-vite" ||
      spec.kind === "node-rollup" ||
      spec.kind === "node-angular"
    ) {
      const withNpm = spec.kind === "node-rollup" || spec.kind === "node-angular";
      const [git, node] = await Promise.all([
        findGit("probe", signal),
        findNode(spec.nodeMajor, withNpm),
      ]);
      const bundledYarn = spec.kind === "yarn-workspace";
      const yarn =
        withNpm || bundledYarn ? undefined : await findYarn(spec.yarnVersion, spec.nodeMajor, node);
      const missing: Array<"git" | "node" | "yarn"> = [];
      if (!git) missing.push("git");
      if (!node) missing.push("node");
      if (!withNpm && !bundledYarn && !yarn) missing.push("yarn");
      if (!missing.length && !checkout) return;
      if (missing.length && !canAutoInstall()) {
        throw new Error(
          `Install ${missing.join(", ")} (Node.js ${spec.nodeMajor}.x and ${withNpm ? "npm" : bundledYarn ? "bundled Yarn" : "Yarn " + spec.yarnVersion}) to edit ${spec.name} source on this platform.`,
        );
      }
      const titles: Record<(typeof missing)[number], string> = {
        git: gitRelease.title,
        node: withNpm ? node22Release.title + " with npm" : node22Release.title,
        yarn: yarnRelease.title,
      };
      const sizes: Record<(typeof missing)[number], number> = {
        git: gitRelease.bytes,
        node: node22Release.bytes,
        yarn: yarnRelease.bytes,
      };
      const approved = await confirm({
        appId: spec.id,
        appName: spec.name,
        tools: missing.map((name) => titles[name]),
        downloadBytes: missing.reduce((total, name) => total + sizes[name], 0),
        checkout,
      });
      if (!approved) throw new Error(`${spec.name} source setup was cancelled.`);
      const timeout = AbortSignal.timeout(300_000);
      const download = signal ? AbortSignal.any([signal, timeout]) : timeout;
      download.throwIfAborted();
      const tasks = missing.map((name) => {
        switch (name) {
          case "git":
            return installGit(root, gitDir(), download);
          case "node":
            return withNpm
              ? installNode22(root, nodeNpmDir(), true, download)
              : installNode22(root, node22Dir(), false, download);
          case "yarn":
            return installYarn(root, yarnDir(), download);
        }
      });
      const results = await Promise.allSettled(tasks);
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
      }
      return;
    }

    if (isPnpmEditorSource(spec)) {
      await pnpmTools[spec.nodeMajor].ensure(checkout, ({ tools, downloadBytes }) => {
        if (tools.length && !canAutoInstall())
          throw new Error(`Automatic setup for ${spec.name} is unavailable on this platform.`);
        return confirm({ appId: spec.id, appName: spec.name, tools, downloadBytes, checkout });
      });
      return;
    }

    if (spec.kind === "npm-electron") {
      // The native sidecar requires Apple's tools. Reject before spawning any version probes.
      await macLinker(spec, signal);
      signal?.throwIfAborted();
      const [git, node, rust] = await Promise.all([
        findGit("probe", signal),
        findNode(spec.nodeMajor, true),
        findRust(spec.minRustMinor, false),
      ]);
      signal?.throwIfAborted();
      const releases = {
        git: gitRelease,
        node: { ...node22Release, title: node22Release.title + " with npm" },
        rust: { title: rustRelease.title, bytes: rustTotalBytes },
      };
      const missing: Array<keyof typeof releases> = [];
      if (!git) missing.push("git");
      if (!node) missing.push("node");
      if (!rust) missing.push("rust");
      if (!missing.length && !checkout) return;
      if (missing.length && !canAutoInstall())
        throw new Error(
          `Install ${missing.map((name) => releases[name].title).join(", ")} to edit ${spec.name} source on this platform.`,
        );
      const approved = await confirm({
        appId: spec.id,
        appName: spec.name,
        tools: missing.map((name) => releases[name].title),
        downloadBytes: missing.reduce((total, name) => total + releases[name].bytes, 0),
        checkout,
      });
      if (!approved) throw new Error(`${spec.name} source setup was cancelled.`);
      const timeout = AbortSignal.timeout(300_000);
      const download = signal ? AbortSignal.any([signal, timeout]) : timeout;
      download.throwIfAborted();
      const results = await Promise.allSettled(
        missing.map((name) => {
          switch (name) {
            case "git":
              return installGit(root, gitDir(), download);
            case "node":
              return installNode22(root, nodeNpmDir(), true, download);
            case "rust":
              return installRust(root, rustDir(), rustRelease, () =>
                managedRust(spec.minRustMinor),
              );
          }
        }),
      );
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
      }
      return;
    }

    if (spec.kind === "bun-vite") {
      const [git, node, bun] = await Promise.all([findGit(), findNode(spec.nodeMajor), findBun()]);
      const missing: Array<"git" | "node" | "bun"> = [];
      if (!git) missing.push("git");
      if (!node) missing.push("node");
      if (!bun) missing.push("bun");
      if (!missing.length && !checkout) return;
      if (missing.length && !canAutoInstall()) {
        throw new Error(
          `Install ${missing.join(", ")} (Node.js ${spec.nodeMajor}.x and Bun ${spec.bunVersion}) to edit ${spec.name} source on this platform.`,
        );
      }
      const titles: Record<(typeof missing)[number], string> = {
        git: gitRelease.title,
        node: node22Release.title,
        bun: bunRelease.title,
      };
      const sizes: Record<(typeof missing)[number], number> = {
        git: gitRelease.bytes,
        node: node22Release.bytes,
        bun: bunRelease.bytes,
      };
      const approved = await confirm({
        appId: spec.id,
        appName: spec.name,
        tools: missing.map((name) => titles[name]),
        downloadBytes: missing.reduce((total, name) => total + sizes[name], 0),
        checkout,
      });
      if (!approved) throw new Error(`${spec.name} source setup was cancelled.`);
      const tasks = missing.map((name) => {
        switch (name) {
          case "git":
            return installGit(root, gitDir());
          case "node":
            return installNode22(root, node22Dir());
          case "bun":
            return installBun(root, bunDir());
        }
      });
      const results = await Promise.allSettled(tasks);
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
      }
      return;
    }

    // A missing prerequisite rejects immediately. Starting the other probes in parallel
    // would leave them using the editor directory after the caller tears it down.
    const linkerCheck = macLinker(spec, signal);
    if (spec.needsAppleTools) {
      await linkerCheck;
      signal?.throwIfAborted();
    }
    const needsTrunk = requiresTrunk(spec);
    const [git, rust, trunk, bindgen, linker] = await Promise.all([
      findGit(),
      findRust(spec.minRustMinor, !spec.native),
      needsTrunk ? findTrunk() : Promise.resolve(undefined),
      spec.native ? undefined : findWasmBindgen(spec.wasmBindgen),
      linkerCheck,
    ]);
    signal?.throwIfAborted();
    const missing: Array<"git" | "rust" | "trunk" | "wasm-bindgen" | "linker"> = [];
    if (!git) missing.push("git");
    if (!rust) missing.push("rust");
    if (needsTrunk && !trunk) missing.push("trunk");
    if (!spec.native && !bindgen) missing.push("wasm-bindgen");
    if (!linker) missing.push("linker");
    if (!missing.length && !checkout) return;
    if (missing.length && !canAutoInstall()) {
      const needed: Record<(typeof missing)[number], string> = {
        linker: linkerRelease.title,
        git: "git 2.38+",
        rust: spec.native
          ? `Rust 1.${spec.minRustMinor}+`
          : `Rust 1.${spec.minRustMinor}+ with wasm32-unknown-unknown target`,
        trunk: "trunk 0.21+",
        "wasm-bindgen": `wasm-bindgen ${spec.wasmBindgen}`,
      };
      throw new Error(
        `Install ${missing.join(", ")} (${missing.map((name) => needed[name]).join(", ")}) to edit ${spec.name} source on this platform.`,
      );
    }
    const wbSpec = wasmBindgenReleases[spec.wasmBindgen];
    const titles: Record<(typeof missing)[number], string> = {
      git: gitRelease.title,
      rust: rustRelease.title,
      trunk: trunkRelease.title,
      "wasm-bindgen": wbSpec.title,
      linker: linkerRelease.title,
    };
    const sizes: Record<(typeof missing)[number], number> = {
      git: gitRelease.bytes,
      rust: rustTotalBytes,
      trunk: trunkRelease.bytes,
      "wasm-bindgen": wbSpec.bytes,
      linker: linkerRelease.bytes,
    };
    const approved = await confirm({
      appId: spec.id,
      appName: spec.name,
      tools: missing.map((name) => titles[name]),
      downloadBytes: missing.reduce((total, name) => total + sizes[name], 0),
      checkout,
    });
    if (!approved) throw new Error(`${spec.name} source setup was cancelled.`);
    const tasks = missing.map((name) => {
      switch (name) {
        case "git":
          return installGit(root, gitDir());
        case "rust":
          return installRust(root, rustDir(), rustRelease, () => managedRust(spec.minRustMinor));
        case "trunk":
          return installSingleBinary(root, trunkRelease, "trunk", trunkDir());
        case "wasm-bindgen":
          return installSingleBinary(root, wbSpec, "wasm-bindgen", bindgenDir(spec.wasmBindgen));
        case "linker": {
          const timeout = AbortSignal.timeout(300_000);
          return installRuntime(
            root,
            linkerDir,
            linkerRelease,
            signal ? AbortSignal.any([signal, timeout]) : timeout,
          );
        }
      }
    });
    const results = await Promise.allSettled(tasks);
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
  }

  async function command(
    spec: EditorSourceSpec,
    program: "git" | "cargo" | "wasm-bindgen" | "trunk" | "node" | "yarn" | "bun" | "npm" | "pnpm",
  ): Promise<{
    readonly program: string;
    readonly prefixArgs?: readonly string[];
    readonly env: NodeJS.ProcessEnv;
  }> {
    const git = await findGit("command");
    if (!git) throw new Error(`Set up ${spec.name} source editing to install Git.`);
    if (program === "git") {
      return {
        program: git,
        env: {
          ...env,
          PATH: [NodePath.dirname(git), env.PATH].filter(Boolean).join(NodePath.delimiter),
          ...(NodePath.dirname(git) === gitDir()
            ? { GIT_EXEC_PATH: gitDir(), GIT_TEMPLATE_DIR: "" }
            : {}),
        },
      };
    }
    if (
      (spec.kind === "npm-vite" ||
        spec.kind === "npm-next-standalone" ||
        spec.kind === "npm-wasm") &&
      (program === "npm" || program === "node")
    ) {
      const node = await findNpmNode(spec);
      if (!node) throw new EditorPrerequisiteError("Set up Node.js with npm 11 for openDAW.");
      const nightly = spec.kind === "npm-wasm" ? await openDawRust() : undefined;
      if (spec.kind === "npm-wasm" && !nightly)
        throw new EditorPrerequisiteError(
          "Set up Rust nightly with rust-src and wasm32 for openDAW.",
        );
      const linker = nightly ? await macLinker(spec) : {};
      if (!linker) throw new EditorPrerequisiteError("Set up the Mac linker for openDAW.");
      return {
        program: node,
        ...(program === "npm" ? { prefixArgs: [npmCli(node)] } : {}),
        env: {
          ...env,
          ...(nightly ? { ...nightly.rust, ...linker, CI: undefined } : {}),
          PATH: [nightly?.bin, NodePath.dirname(node), NodePath.dirname(git), env.PATH]
            .filter(Boolean)
            .join(NodePath.delimiter),
        },
      };
    }
    if (
      (spec.kind === "node-rollup" || spec.kind === "node-angular") &&
      (program === "npm" || program === "node")
    ) {
      const node = await findNode(spec.nodeMajor, true);
      if (!node)
        throw new Error(`Set up ${spec.name} source editing to finish installing build tools.`);
      return {
        program: node,
        ...(program === "npm" ? { prefixArgs: [npmCli(node)] } : {}),
        env: {
          ...env,
          PATH: [NodePath.dirname(node), NodePath.dirname(git), env.PATH]
            .filter(Boolean)
            .join(NodePath.delimiter),
        },
      };
    }
    if (spec.kind === "npm-electron") {
      const [node, rust] = await Promise.all([
        findNode(spec.nodeMajor, true),
        findRust(spec.minRustMinor, false),
      ]);
      if (!node || !rust || (program !== "node" && program !== "npm"))
        throw new Error(`Set up ${spec.name} source editing to finish installing build tools.`);
      // The downloaded Node carries npm's files but no `npm` command for its scripts to call.
      await NodeFSP.symlink(npmCli(node), NodePath.join(NodePath.dirname(node), "npm")).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "EEXIST") throw error;
        },
      );
      return {
        program: node,
        ...(program === "npm" ? { prefixArgs: [npmCli(node)] } : {}),
        env: {
          ...env,
          // Package scripts start node and cargo by name.
          PATH: [
            NodePath.dirname(node),
            NodePath.dirname(rust.rustc),
            NodePath.dirname(git),
            env.PATH,
          ]
            .filter(Boolean)
            .join(NodePath.delimiter),
          RUSTC: rust.rustc,
          CARGO: rust.cargo,
          RUSTUP_TOOLCHAIN: undefined,
          RUSTUP_AUTO_INSTALL: "0",
          ELECTRON_CACHE: NodePath.join(root, "electron-cache"),
          electron_config_cache: NodePath.join(root, "electron-cache"),
          ELECTRON_BUILDER_CACHE: NodePath.join(root, "electron-builder-cache"),
          DO_NOT_TRACK: "1",
          npm_config_update_notifier: "false",
          ...(NodePath.dirname(git) === gitDir()
            ? { GIT_EXEC_PATH: gitDir(), GIT_TEMPLATE_DIR: "" }
            : {}),
        },
      };
    }
    if (isPnpmEditorSource(spec)) {
      if (program !== "node" && program !== "pnpm") {
        throw new Error(`${program} is not used for ${spec.name}.`);
      }
      const [node, pnpm] = await Promise.all([
        pnpmTools[spec.nodeMajor].find("node"),
        pnpmTools[spec.nodeMajor].find("pnpm"),
      ]);
      if (!node || !pnpm) {
        throw new Error(`Retry setup to finish preparing ${spec.name}.`);
      }
      return {
        program: program === "pnpm" ? pnpm : node,
        env: {
          ...env,
          PATH: [NodePath.dirname(node), NodePath.dirname(pnpm), NodePath.dirname(git), env.PATH]
            .filter(Boolean)
            .join(NodePath.delimiter),
          // Never let upstream tooling prompt, update itself or report usage.
          CI: "1",
          DO_NOT_TRACK: "1",
          npm_config_update_notifier: "false",
          ...(NodePath.dirname(git) === gitDir()
            ? { GIT_EXEC_PATH: gitDir(), GIT_TEMPLATE_DIR: "" }
            : {}),
        },
      };
    }
    if (program === "npm" || program === "pnpm") {
      throw new Error(`${program} is not used for ${spec.name}.`);
    }
    if (program === "node" || program === "yarn" || program === "bun") {
      if (spec.kind === "bun-vite") {
        if (program === "yarn") {
          throw new Error(`${program} is not used for ${spec.name}.`);
        }
        const [node, bun] = await Promise.all([findNode(spec.nodeMajor), findBun()]);
        if (!node || !bun) {
          throw new Error(`Set up ${spec.name} source editing to finish installing build tools.`);
        }
        const path = [
          NodePath.dirname(node),
          NodePath.dirname(bun),
          NodePath.dirname(git),
          env.PATH,
        ]
          .filter(Boolean)
          .join(NodePath.delimiter);
        const sharedEnv: NodeJS.ProcessEnv = {
          ...env,
          PATH: path,
          ...(NodePath.dirname(git) === gitDir()
            ? { GIT_EXEC_PATH: gitDir(), GIT_TEMPLATE_DIR: "" }
            : {}),
        };
        return { program: program === "bun" ? bun : node, env: sharedEnv };
      }
      if ((spec.kind !== "node-vite" && spec.kind !== "yarn-workspace") || program === "bun") {
        throw new Error(`${program} is not used for ${spec.name}.`);
      }
      const node = await findNode(spec.nodeMajor);
      if (!node) {
        throw new Error(`Set up ${spec.name} source editing to finish installing build tools.`);
      }
      const path = [NodePath.dirname(node), NodePath.dirname(git), env.PATH]
        .filter(Boolean)
        .join(NodePath.delimiter);
      const sharedEnv: NodeJS.ProcessEnv = {
        ...env,
        PATH: path,
        ...(NodePath.dirname(git) === gitDir()
          ? { GIT_EXEC_PATH: gitDir(), GIT_TEMPLATE_DIR: "" }
          : {}),
      };
      if (program === "node") {
        return { program: node, env: sharedEnv };
      }
      if (spec.kind === "yarn-workspace") throw new Error("Use Yarn from the pinned checkout.");
      const yarn = await findYarn(spec.yarnVersion, spec.nodeMajor, node);
      if (!yarn) {
        throw new Error(`Set up ${spec.name} source editing to finish installing build tools.`);
      }
      return yarn.kind === "js"
        ? { program: node, prefixArgs: [yarn.path], env: sharedEnv }
        : { program: yarn.path, env: sharedEnv };
    }
    if (spec.kind !== "rust-trunk") {
      throw new Error(`trunk is not used for ${spec.name}.`);
    }
    const needsTrunk = requiresTrunk(spec);
    const [rust, trunk, bindgen, linker] = await Promise.all([
      findRust(spec.minRustMinor, !spec.native),
      needsTrunk ? findTrunk() : Promise.resolve(undefined),
      spec.native ? undefined : findWasmBindgen(spec.wasmBindgen),
      macLinker(spec),
    ]);
    if (
      !rust ||
      (needsTrunk && !trunk) ||
      (!spec.native && !bindgen) ||
      !linker ||
      (program === "trunk" && !trunk)
    ) {
      throw new Error(`Set up ${spec.name} source editing to finish installing build tools.`);
    }
    // The selected Rust binaries come first and every cargo bin directory (rustup proxies)
    // leaves the tail, so trunk and build scripts can never resolve cargo/rustc through a
    // host proxy that would read the editor's rust-toolchain.toml and fail offline.
    const cargoBinDirs = new Set(
      [
        NodePath.join(NodeOS.homedir(), ".cargo", "bin"),
        env.CARGO_HOME ? NodePath.join(env.CARGO_HOME, "bin") : undefined,
      ].filter(Boolean),
    );
    const path = [
      NodePath.dirname(rust.rustc),
      ...(bindgen ? [NodePath.dirname(bindgen)] : []),
      trunk && NodePath.dirname(trunk),
      NodePath.dirname(git),
      ...(env.PATH ?? "").split(NodePath.delimiter).filter((dir) => dir && !cargoBinDirs.has(dir)),
    ]
      .filter(Boolean)
      .join(NodePath.delimiter);
    return {
      program: program === "cargo" ? rust.cargo : program === "wasm-bindgen" ? bindgen! : trunk!,
      env: {
        ...env,
        PATH: path,
        RUSTC: rust.rustc,
        CARGO: rust.cargo,
        RUSTC_BOOTSTRAP: "1",
        RUSTUP_TOOLCHAIN: undefined,
        RUSTUP_AUTO_INSTALL: "0",
        ...linker,
        ...(NodePath.dirname(git) === gitDir()
          ? { GIT_EXEC_PATH: gitDir(), GIT_TEMPLATE_DIR: "" }
          : {}),
      },
    };
  }

  async function gitCommand() {
    const git = await findGit();
    if (!git) return undefined;
    return {
      program: git,
      env: {
        ...env,
        PATH: [NodePath.dirname(git), env.PATH].filter(Boolean).join(NodePath.delimiter),
        ...(NodePath.dirname(git) === gitDir()
          ? { GIT_EXEC_PATH: gitDir(), GIT_TEMPLATE_DIR: "" }
          : {}),
      },
    };
  }

  return {
    ensure,
    command,
    hasGit: async () => !!(await findGit()),
    // For native source editions that need only Git from this shared, hash-pinned set.
    gitCommand,
    installGit: () => installGit(root, gitDir()),
    gitDownload: { title: gitRelease.title, bytes: gitRelease.bytes },
  };
}
