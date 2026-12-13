// @effect-diagnostics nodeBuiltinImport:off -- Editor source builds probe local toolchains and unpack pinned archives without system-wide installs.
import type { EditorSourceSpec } from "@agent-native/shell/editorSources";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeStreamPromises from "node:stream/promises";
import * as NodeUtil from "node:util";

export interface EditorSetupPlan {
  readonly appId: string;
  readonly appName: string;
  readonly tools: string[];
  readonly downloadBytes: number;
  readonly checkout: boolean;
}

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

const gitRelease = {
  title: "Git",
  url: "https://github.com/desktop/dugite-native/releases/download/v2.56.1/dugite-native-v2.56.1-238326e-macOS-arm64.tar.gz",
  bytes: 63_505_330,
  hash: "a882ec6882416b57d212a22bac845ae27944f96cf73453a864f6a12c17863a79",
  entries: ["./bin/git", "./libexec/git-core/git-remote-http"],
  executable: "af6e97b53f239d948114493c8585788dd2a1e32ddcf4191c55962b3c7e66f11f",
  helperHash: "3e9d306234422f98592c3ebde7e4e934f519b72e913c5220c1d920596508e0f3",
} as const;

const rustRelease = {
  title: "Rust 1.100.0 (wasm32)",
  version: "1.100.0",
  hash: "3fcd7f1709f62dda58bf4db2dcfd630a451e750aadaaa551a21cc4a627a37b4c",
  components: [
    {
      url: "https://static.rust-lang.org/dist/2026-11-12/rustc-1.100.0-aarch64-apple-darwin.tar.xz",
      bytes: 51_389_176,
      hash: "3fcd7f1709f62dda58bf4db2dcfd630a451e750aadaaa551a21cc4a627a37b4c",
      entries: [
        "rustc-1.100.0-aarch64-apple-darwin/rustc/bin",
        "rustc-1.100.0-aarch64-apple-darwin/rustc/lib",
        "rustc-1.100.0-aarch64-apple-darwin/rustc/libexec",
      ],
    },
    {
      url: "https://static.rust-lang.org/dist/2026-11-12/cargo-1.100.0-aarch64-apple-darwin.tar.xz",
      bytes: 8_911_696,
      hash: "7e18265d2d2cda8dec6cac4d0faa3bbafe927b401e5185350abc7d669f9adafb",
      entries: ["cargo-1.100.0-aarch64-apple-darwin/cargo/bin"],
    },
    {
      url: "https://static.rust-lang.org/dist/2026-11-12/rust-std-1.100.0-aarch64-apple-darwin.tar.xz",
      bytes: 30_458_808,
      hash: "9345645b6f56eea28bf8cc2c0f628a61d507a688f91c1bec5ae6bfad216a16c7",
      entries: ["rust-std-1.100.0-aarch64-apple-darwin/rust-std-aarch64-apple-darwin/lib"],
    },
    {
      url: "https://static.rust-lang.org/dist/2026-11-12/rust-std-1.100.0-wasm32-unknown-unknown.tar.xz",
      bytes: 23_018_664,
      hash: "19b7954d650fc0d22767eceb76b8e03d07ce0d6a9f4234f33c32a17ee8d6d7b9",
      entries: ["rust-std-1.100.0-wasm32-unknown-unknown/rust-std-wasm32-unknown-unknown/lib"],
    },
  ],
} as const;

const rustTotalBytes = rustRelease.components.reduce((sum, item) => sum + item.bytes, 0);

const trunkRelease = {
  title: "Trunk",
  url: "https://github.com/trunk-rs/trunk/releases/download/v0.22.2/trunk-aarch64-apple-darwin.tar.gz",
  bytes: 8_272_810,
  hash: "84238ecc7def5ece23c257a392789ead196121adf4e1e7c25302a3d9c475275a",
  entry: "trunk",
} as const;

const wasmBindgenReleases = {
  "0.2.129": {
    title: "wasm-bindgen 0.2.129",
    url: "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.129/wasm-bindgen-0.2.129-aarch64-apple-darwin.tar.gz",
    bytes: 7_925_587,
    hash: "81d4a23d56b3c3eb8187658329116d50e0b228a93b343825fb71f70179051cd1",
    entry: "wasm-bindgen-0.2.129-aarch64-apple-darwin/wasm-bindgen",
  },
  "0.2.130": {
    title: "wasm-bindgen 0.2.130",
    url: "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/wasm-bindgen-0.2.130-aarch64-apple-darwin.tar.gz",
    bytes: 8_034_630,
    hash: "b90ddb9357f584b1af897d58ad77e4cce2b48fc17e2a967bc249a87f72809444",
    entry: "wasm-bindgen-0.2.130-aarch64-apple-darwin/wasm-bindgen",
  },
} as const;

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

async function downloadVerified(url: string, maxBytes: number, expectedHash: string, dest: string) {
  const signal = AbortSignal.timeout(300_000);
  // @effect-diagnostics-next-line globalFetch:off -- Public, SHA-pinned build tool archives independent of Electron sessions.
  const response = await fetch(url, { credentials: "omit", signal });
  if (!response.ok || !response.body)
    throw new Error(`Could not download build tool (${response.status}).`);
  let bytes = 0;
  await NodeStreamPromises.pipeline(
    response.body,
    async function* (chunks) {
      for await (const chunk of chunks) {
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

function compatibleRust(version: string, minMinor: number) {
  const match = /^rustc (\d+)\.(\d+)\./.exec(version);
  return (
    !!match && (Number(match[1]) > 1 || (Number(match[1]) === 1 && Number(match[2]) >= minMinor))
  );
}

function compatibleTrunk(version: string) {
  const match = /^trunk (\d+)\.(\d+)\./.exec(version);
  return !!match && (Number(match[1]) > 0 || Number(match[2]) >= 21);
}

function compatibleWasmBindgen(version: string, expected: string) {
  return version.trim() === `wasm-bindgen ${expected}`;
}

async function installGit(root: string, destination: string) {
  const stage = await NodeFSP.mkdtemp(NodePath.join(root, "tool-git-"));
  try {
    const archive = NodePath.join(stage, "archive.tar.gz");
    await downloadVerified(gitRelease.url, gitRelease.bytes, gitRelease.hash, archive);
    await execFile("/usr/bin/tar", ["-xzf", archive, "-C", stage, ...gitRelease.entries], {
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

async function installRust(root: string, destination: string) {
  const stage = await NodeFSP.mkdtemp(NodePath.join(root, "tool-rust-"));
  try {
    const out = NodePath.join(stage, "sysroot");
    await NodeFSP.mkdir(out, { mode: 0o700, recursive: true });
    for (const [index, component] of rustRelease.components.entries()) {
      const archive = NodePath.join(stage, `component-${index}.tar.xz`);
      await downloadVerified(component.url, component.bytes, component.hash, archive);
      await execFile(
        "/usr/bin/tar",
        ["-xJf", archive, "--strip-components=2", "-C", out, ...component.entries],
        { env: { PATH: "/usr/bin:/bin" }, timeout: 180_000 },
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
    await NodeFSP.rm(destination, { recursive: true, force: true });
    await NodeFSP.rename(out, destination);
  } finally {
    await NodeFSP.rm(stage, { recursive: true, force: true });
  }
}

export function createEditorBuildTools(
  root: string,
  env: NodeJS.ProcessEnv,
  options: { readonly autoInstall?: boolean } = {},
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

  const canAutoInstall = () =>
    options.autoInstall ??
    (HostProcess.Platform.defaultValue() === "darwin" &&
      HostProcess.Architecture.defaultValue() === "arm64");

  async function probeExec(file: string, args: string[]) {
    const { stdout } = await execFile(file, args, { timeout: 6_000, cwd: root, env });
    return stdout.trim();
  }

  async function findGit() {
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
      const file = NodePath.join(bin, "git");
      try {
        await NodeFSP.access(file, NodeFS.constants.X_OK);
        if (
          HostProcess.Platform.defaultValue() === "darwin" &&
          (await NodeFSP.realpath(file)) === "/usr/bin/git"
        ) {
          await execFile("/usr/bin/xcode-select", ["-p"], { timeout: 4_000, cwd: root, env });
        }
        if (compatibleGit(await probeExec(file, ["--version"]))) return file;
      } catch {
        continue;
      }
    }
    return undefined;
  }

  async function validRustPair(rustcPath: string, cargoPath: string, minMinor: number) {
    try {
      await NodeFSP.access(rustcPath, NodeFS.constants.X_OK);
      await NodeFSP.access(cargoPath, NodeFS.constants.X_OK);
      const version = await probeExec(rustcPath, ["--version"]);
      if (!compatibleRust(version, minMinor)) return false;
      await probeExec(cargoPath, ["--version"]);
      const sysroot = await probeExec(rustcPath, ["--print", "sysroot"]);
      return !!(
        await exists(NodePath.join(sysroot, "lib/rustlib/wasm32-unknown-unknown/lib"))
      )?.isDirectory();
    } catch {
      return false;
    }
  }

  async function findRust(minMinor: number): Promise<{ rustc: string; cargo: string } | undefined> {
    const managedRustc = NodePath.join(rustDir(), "bin/rustc");
    const managedCargo = NodePath.join(rustDir(), "bin/cargo");
    if (await validRustPair(managedRustc, managedCargo, minMinor)) {
      return { rustc: managedRustc, cargo: managedCargo };
    }
    for (const bin of search) {
      const rustc = NodePath.join(bin, "rustc");
      const siblingCargo = NodePath.join(bin, "cargo");
      if (await validRustPair(rustc, siblingCargo, minMinor)) {
        return { rustc, cargo: siblingCargo };
      }
    }
    return undefined;
  }

  async function findTrunk() {
    const managed = NodePath.join(trunkDir(), "trunk");
    if ((await exists(managed))?.isFile()) {
      try {
        if (compatibleTrunk(await probeExec(managed, ["--version"]))) return managed;
      } catch {
        // Damaged managed trunk will be replaced after consent.
      }
    }
    for (const bin of search) {
      const file = NodePath.join(bin, "trunk");
      try {
        await NodeFSP.access(file, NodeFS.constants.X_OK);
        if (compatibleTrunk(await probeExec(file, ["--version"]))) return file;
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

  async function ensure(
    spec: EditorSourceSpec,
    checkout: boolean,
    confirm: (plan: EditorSetupPlan) => Promise<boolean>,
  ) {
    await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
    const [git, rust, trunk, bindgen] = await Promise.all([
      findGit(),
      findRust(spec.minRustMinor),
      findTrunk(),
      findWasmBindgen(spec.wasmBindgen),
    ]);
    const missing: Array<"git" | "rust" | "trunk" | "wasm-bindgen"> = [];
    if (!git) missing.push("git");
    if (!rust) missing.push("rust");
    if (!trunk) missing.push("trunk");
    if (!bindgen) missing.push("wasm-bindgen");
    if (!missing.length && !checkout) return;
    if (missing.length && !canAutoInstall()) {
      throw new Error(
        `Install ${missing.join(", ")} (Rust with wasm32-unknown-unknown target, trunk, and wasm-bindgen ${spec.wasmBindgen}) to edit ${spec.name} source on this platform.`,
      );
    }
    const wbSpec = wasmBindgenReleases[spec.wasmBindgen];
    const titles: Record<(typeof missing)[number], string> = {
      git: gitRelease.title,
      rust: rustRelease.title,
      trunk: trunkRelease.title,
      "wasm-bindgen": wbSpec.title,
    };
    const sizes: Record<(typeof missing)[number], number> = {
      git: gitRelease.bytes,
      rust: rustTotalBytes,
      trunk: trunkRelease.bytes,
      "wasm-bindgen": wbSpec.bytes,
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
          return installRust(root, rustDir());
        case "trunk":
          return installSingleBinary(root, trunkRelease, "trunk", trunkDir());
        case "wasm-bindgen":
          return installSingleBinary(root, wbSpec, "wasm-bindgen", bindgenDir(spec.wasmBindgen));
      }
    });
    const results = await Promise.allSettled(tasks);
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
  }

  async function command(spec: EditorSourceSpec, program: "git" | "trunk") {
    const git = await findGit();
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
    const [rust, trunk, bindgen] = await Promise.all([
      findRust(spec.minRustMinor),
      findTrunk(),
      findWasmBindgen(spec.wasmBindgen),
    ]);
    if (!rust || !trunk || !bindgen) {
      throw new Error(`Set up ${spec.name} source editing to finish installing build tools.`);
    }
    const path = [
      NodePath.dirname(bindgen),
      NodePath.dirname(trunk),
      NodePath.dirname(rust.rustc),
      NodePath.dirname(git),
      env.PATH,
    ]
      .filter(Boolean)
      .join(NodePath.delimiter);
    return {
      program: trunk,
      env: {
        ...env,
        PATH: path,
        RUSTC: rust.rustc,
        CARGO: rust.cargo,
        RUSTC_BOOTSTRAP: "1",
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
  };
}
