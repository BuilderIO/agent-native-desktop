// oxlint-disable effecttsgo/node-builtin-import -- Private, verified build tools for the Apple silicon source edition.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { AppFlowySourceExec } from "./AppFlowySource.ts";
import type { GetStage } from "./BackgroundGet.ts";
import { buildSlots } from "./buildSlots.ts";
import { downloadVerified } from "./EditorBuildTools.ts";

// Arm64 release checksums from Flutter's releases_macos.json, rustup's archive
// and the portable Ruby and protobuf release manifests. Never run a system installer.
const archives = {
  flutter: {
    url: "https://storage.googleapis.com/flutter_infra_release/releases/stable/macos/flutter_macos_arm64_3.27.4-stable.zip",
    hash: "cc4d6e6c5b1049e9ca8c7e6444430d916ef08eaf2fd8bca059fa79e424051990",
    limit: 2_000_000_000,
  },
  ruby: {
    url: "https://github.com/Homebrew/homebrew-portable-ruby/releases/download/3.4.5/portable-ruby-3.4.5.arm64_big_sur.bottle.tar.gz",
    hash: "20fa657858e44a4b39171d6e4111f8a9716eb62a78ebbd1491d94f90bb7b830a",
    limit: 50_000_000,
  },
  protoc: {
    url: "https://github.com/protocolbuffers/protobuf/releases/download/v32.1/protoc-32.1-osx-aarch_64.zip",
    hash: "a7b51b2113862690fa52c62f8891a6037bafb9db88d4f9924c486de9d9bb89d5",
    limit: 10_000_000,
  },
  rust: {
    url: "https://static.rust-lang.org/rustup/archive/1.28.2/aarch64-apple-darwin/rustup-init",
    hash: "20ef5516c31b1ac2290084199ba77dbbcaa1406c45c1d978ca68558ef5964ef5",
    limit: 30_000_000,
  },
} as const;

export function appFlowyTools(root: string, download = downloadVerified) {
  // Ruby and Cargo write absolute paths into their launchers. Keep this prefix stable.
  const home = NodePath.join(root, "tools-v1");
  const path = (...parts: string[]) => NodePath.join(home, ...parts);
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    CFFIXED_USER_HOME: home,
    PATH: ["flutter/bin", "cargo/bin", "ruby/bin", "gems/bin", "protoc/bin"]
      .map((dir) => path(dir))
      .concat("/usr/bin", "/bin", "/usr/sbin", "/sbin")
      .join(":"),
    CARGO_HOME: path("cargo"),
    RUSTUP_HOME: path("rustup"),
    RUSTUP_TOOLCHAIN: "1.85.1",
    GEM_HOME: path("gems"),
    CP_HOME_DIR: path("cocoapods"),
    COCOAPODS_DISABLE_STATS: "true",
    LANG: "en_US.UTF-8",
    CI: "true",
    FLUTTER_SUPPRESS_ANALYTICS: "true",
    GIT_TERMINAL_PROMPT: "0",
  };

  async function prepare(
    exec: AppFlowySourceExec,
    signal: AbortSignal,
    developerDir?: string,
    report: (stage: GetStage) => void = () => {},
  ) {
    signal.throwIfAborted();
    await NodeFSP.mkdir(home, { recursive: true, mode: 0o700 });
    const options = {
      cwd: home,
      env: { ...env, DEVELOPER_DIR: developerDir },
      timeout: 1_800_000,
      signal,
    };
    const run = (file: string, ...args: string[]) => exec.run(file, args, options);
    async function usable(executable: string) {
      const file = path(executable);
      const stat = await NodeFSP.stat(file).catch(() => null);
      if (!stat?.isFile() || !stat.size) return false;
      return NodeFSP.access(file, NodeFSP.constants.X_OK).then(
        () => true,
        () => false,
      );
    }
    async function ensure(name: string, executable: string, install: () => Promise<void>) {
      signal.throwIfAborted();
      const marker = path("." + name + "-ready");
      if (await NodeFSP.stat(marker).catch(() => null)) {
        if (await usable(executable)) return;
        await NodeFSP.unlink(marker);
      }
      await install();
      signal.throwIfAborted();
      if (!(await usable(executable)))
        throw new Error(`AppFlowy could not prepare ${name}. Please retry.`);
      await NodeFSP.writeFile(marker, "", { mode: 0o600 });
    }
    async function unpack(name: keyof typeof archives, executable: string) {
      await ensure(name, executable, async () => {
        const { url, hash, limit } = archives[name];
        const temp = await NodeFSP.mkdtemp(path(".download-"));
        const file = NodePath.join(temp, NodePath.basename(url));
        try {
          // Flutter can take many minutes on a healthy connection. Bound silence separately.
          const idle = new AbortController();
          // oxlint-disable-next-line effecttsgo/global-timers -- The Node stream refreshes one idle timer on each chunk and clears it on exit.
          const timer = setTimeout(() => idle.abort(), 60_000);
          try {
            await download(
              url,
              limit,
              hash,
              file,
              AbortSignal.any([signal, idle.signal, AbortSignal.timeout(options.timeout)]),
              () => timer.refresh(),
            );
          } catch (error) {
            signal.throwIfAborted();
            if (idle.signal.aborted) {
              throw new Error(
                `AppFlowy stopped receiving ${name}. Check your connection and retry.`,
                { cause: error },
              );
            }
            throw error;
          } finally {
            clearTimeout(timer);
          }
          signal.throwIfAborted();
          if (name === "rust") {
            await NodeFSP.chmod(file, 0o700);
            await run(
              file,
              "-y",
              "--no-modify-path",
              "--profile",
              "minimal",
              "--default-toolchain",
              "1.85.1",
            );
          } else {
            const dest = path(name);
            await NodeFSP.rm(dest, { recursive: true, force: true });
            await NodeFSP.mkdir(dest, { mode: 0o700 });
            if (name === "ruby")
              await run("/usr/bin/tar", "-xzf", file, "--strip-components", "2", "-C", dest);
            else await run("/usr/bin/ditto", "-x", "-k", file, name === "flutter" ? home : dest);
          }
        } finally {
          await NodeFSP.rm(temp, { recursive: true, force: true });
        }
      });
    }
    await unpack("rust", "cargo/bin/cargo");
    await unpack("ruby", "ruby/bin/ruby");
    await ensure("pods", "gems/bin/pod", async () => {
      await run(
        path("ruby/bin/ruby"),
        path("ruby/bin/gem"),
        "install",
        "cocoapods",
        "--version",
        "1.16.2",
        "--no-document",
        "--env-shebang",
      );
    });
    for (const [command, crate, version] of [
      ["cargo-make", "cargo-make", "0.37.24"],
      ["duck", "duckscript_cli", "0.11.1"],
    ] as const) {
      await ensure(command, "cargo/bin/" + command, async () => {
        await buildSlots.run(
          () => {
            report("installing");
            return run(path("cargo/bin/cargo"), "install", "--locked", crate, "--version", version);
          },
          signal,
          () => report("waiting"),
        );
      });
    }
    await unpack("protoc", "protoc/bin/protoc");
    await unpack("flutter", "flutter/bin/flutter");
  }
  return { env, prepare };
}
