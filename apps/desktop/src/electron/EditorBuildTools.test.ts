// oxlint-disable effecttsgo/node-builtin-import -- Probe isolated fake toolchains in a temporary folder.
import { editorSourceById } from "@agent-native/shell/editorSources";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { expect, it, vi } from "vite-plus/test";
import { createEditorBuildTools } from "./EditorBuildTools.ts";
import { launchers, placeTool } from "./OpenDawTools.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const figcraft = editorSourceById("figcraft")!;
const photocraft = editorSourceById("photocraft")!;
const excalidraw = editorSourceById("excalidraw")!;
const hyperframes = editorSourceById("hyperframes")!;
const superProductivity = editorSourceById("super-productivity")!;

async function writeExe(dir: string, name: string, script: string) {
  await NodeFSP.writeFile(NodePath.join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

it("probes unchanged Git once across editor commands and detects replacements", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-git-"),
  );
  const git = NodePath.join(root.path, "git");
  const probes = NodePath.join(root.path, "probes");
  const tools = createEditorBuildTools(root.path, { PATH: root.path });
  const version = (value: string) => `echo probe >> probes\necho "git version ${value}"`;
  await writeExe(root.path, "git", version("2.45.0"));
  expect((await tools.command(excalidraw, "git")).program).toBe(git);
  expect((await tools.command(excalidraw, "git")).program).toBe(git);
  expect(await NodeFSP.readFile(probes, "utf8")).toBe("probe\n");

  // An explicit availability check still probes the tool, even at the same path.
  expect(await tools.hasGit()).toBe(true);
  expect(await NodeFSP.readFile(probes, "utf8")).toBe("probe\nprobe\n");

  // Replacing a binary at the same path must invalidate the earlier result.
  await writeExe(root.path, "replacement", version("2.37.0"));
  await NodeFSP.rename(NodePath.join(root.path, "replacement"), git);
  await expect(tools.command(excalidraw, "git")).rejects.toThrow("install Git");
  await writeExe(root.path, "git", version("2.46.0"));
  expect((await tools.command(excalidraw, "git")).program).toBe(git);
  await NodeFSP.unlink(git);
  await expect(tools.command(excalidraw, "git")).rejects.toThrow("install Git");
});

it("requires exact wasm-bindgen version and wasm32 sysroot before reusing local tools", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-"),
  );
  const bin = NodePath.join(root.path, "bin");
  const sysroot = NodePath.join(root.path, "sysroot");
  await NodeFSP.mkdir(bin, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(sysroot, "lib/rustlib/wasm32-unknown-unknown/lib"), {
    recursive: true,
  });
  const sysrootBin = NodePath.join(sysroot, "bin");
  await NodeFSP.mkdir(sysrootBin, { recursive: true });
  await writeExe(sysrootBin, "rustc", `echo "rustc 1.101.0 (direct)"`);
  await writeExe(sysrootBin, "cargo", `echo "cargo 1.101.0 (direct)"`);

  await writeExe(bin, "git", `echo "git version 2.45.0"`);
  await writeExe(
    bin,
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.101.0 (abc)"; fi`,
  );
  await writeExe(bin, "cargo", `echo "cargo 1.101.0 (abc)"`);
  await writeExe(bin, "trunk", `echo "trunk 0.22.2"`);
  await writeExe(bin, "wasm-bindgen", `echo "wasm-bindgen 0.2.129"`);

  const tools = createEditorBuildTools(
    NodePath.join(root.path, "managed"),
    { PATH: bin },
    { autoInstall: true },
  );
  const confirm = vi.fn(async () => false);

  // FigCraft accepts the pinned Rust 1.101.0 + wasm-bindgen 0.2.129, resolved to the
  // toolchain's direct binaries rather than the proxies on PATH.
  await tools.ensure(figcraft, false, confirm);
  expect(confirm).not.toHaveBeenCalled();
  expect((await tools.command(figcraft, "trunk")).program).toBe(NodePath.join(bin, "trunk"));
  const effectcraft = editorSourceById("effectcraft")!;
  expect((await tools.command(effectcraft, "cargo")).program).toBe(
    NodePath.join(sysrootBin, "cargo"),
  );

  // PhotoCraft requires wasm-bindgen 0.2.130.
  await expect(tools.ensure(photocraft, false, confirm)).rejects.toThrow("cancelled");
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({
      appId: "photocraft",
      tools: ["wasm-bindgen 0.2.130"],
    }),
  );

  confirm.mockClear();
  await NodeFSP.unlink(NodePath.join(bin, "trunk"));
  const filmcraft = editorSourceById("filmcraft")!;
  await tools.ensure(filmcraft, false, confirm);
  expect(confirm).not.toHaveBeenCalled();
  expect((await tools.command(filmcraft, "cargo")).program).toBe(
    NodePath.join(sysrootBin, "cargo"),
  );
  expect((await tools.command(filmcraft, "wasm-bindgen")).program).toBe(
    NodePath.join(bin, "wasm-bindgen"),
  );
  const soundcraft = editorSourceById("soundcraft")!;
  await expect(tools.ensure(soundcraft, false, confirm)).rejects.toThrow("cancelled");
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({ appId: "soundcraft", tools: ["Trunk"] }),
  );
});

it("plans only Intel host tools and the portable wasm target for Intel editor builds", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "intel-editor-"),
  );
  vi.resetModules();
  const HostProcess = await import("@t3tools/shared/HostProcess");
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  using _arch = vi.spyOn(HostProcess.Architecture, "defaultValue").mockReturnValue("x64");
  const { createEditorBuildTools: create } = await import("./EditorBuildTools.ts");
  // Without Apple's tools, a build needs its own linker for Rust's build scripts.
  const clean = create(root.path, { PATH: "" }, { hasAppleTools: async () => false });
  const confirm = vi.fn(async () => false);
  try {
    await expect(clean.ensure(figcraft, true, confirm)).rejects.toThrow("cancelled");
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: expect.arrayContaining(["Zig (Mac linker)"]),
        downloadBytes: 265_707_046,
      }),
    );
    vi.stubEnv("HOME", root.path);
    await expect(clean.ensure(editorSourceById("opendaw")!, true, confirm)).rejects.toThrow(
      "cancelled",
    );
    expect(confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({
        tools: ["Git", "Node.js", "Rust nightly (rust-src, wasm32)", "Zig (Mac linker)"],
        downloadBytes: 314_874_562,
      }),
    );
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});

it("uses the bundled linker only without Apple's tools, and never for apps that need them", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-apple-"),
  );
  let present = true;
  vi.resetModules();
  const HostProcess = await import("@t3tools/shared/HostProcess");
  using _platform = vi.spyOn(HostProcess.Platform, "defaultValue").mockReturnValue("darwin");
  const { createEditorBuildTools: create } = await import("./EditorBuildTools.ts");
  const hasAppleTools = async () => present;
  const tools = create(root.path, { PATH: "" }, { autoInstall: true, hasAppleTools });
  const appsThatNeedAppleTools = [
    editorSourceById("pdfcraft")!,
    editorSourceById("vectorcraft")!,
    editorSourceById("genoffice")!,
  ];
  const zig = "Zig (Mac linker)";
  const confirm = vi.fn(async (_plan: { tools: string[] }) => false);
  try {
    for (const spec of [figcraft, ...appsThatNeedAppleTools])
      await expect(tools.ensure(spec, true, confirm)).rejects.toThrow("cancelled");
    for (const [plan] of confirm.mock.calls) expect(plan.tools).not.toContain(zig);
    confirm.mockClear();
    present = false;
    await expect(tools.ensure(figcraft, true, confirm)).rejects.toThrow("cancelled");
    expect(confirm.mock.calls[0]![0].tools).toContain(zig);
    confirm.mockClear();
    for (const spec of appsThatNeedAppleTools) {
      if (spec.kind !== "rust-trunk" && spec.kind !== "npm-electron") throw new Error(spec.id);
      // A parallel Rust probe can outlive the rejected setup and write into a deleted profile.
      const rustVersion = vi.fn(() => spec.minRustMinor);
      const guarded = {
        ...spec,
        get minRustMinor() {
          return rustVersion();
        },
      };
      await expect(tools.ensure(guarded, true, confirm)).rejects.toThrow("Apple’s developer tools");
      expect(rustVersion).not.toHaveBeenCalled();
    }
    expect(confirm).not.toHaveBeenCalled();
  } finally {
    vi.resetModules();
  }
});

it("drops only the compiler arguments that Zig rejects", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-linker-"),
  );
  const linker = NodePath.join(root.path, "cc");
  await NodeFSP.writeFile(linker, launchers.cc, { mode: 0o755 });
  await writeExe(root.path, "zig", `printf '%s\\n' "$@"`);
  const list = "-exported_symbols_list";
  const { stdout } = await execFile(
    linker,
    [
      ["1.0", "12abc.o", "a b.o", "", `-Wl,${list}`, "-Wl,/tmp/list 1", "1:x"],
      ["-Xlinker", list, "-Xlinker", "/tmp/list", "-Xlinker", "-dead_strip"],
      [`-Wl,${list},/tmp/list`, "$HOME", "path:x", "-o", "out"],
    ].flat(),
  );
  expect(stdout.split("\n").slice(3, -1)).toEqual(
    [
      ["1.0", "12abc.o", "a b.o", "", "1:x", "-Xlinker", "-dead_strip"],
      ["$HOME", "path:x", "-o", "out"],
    ].flat(),
  );
  const compiler = NodePath.join(root.path, "c++");
  await NodeFSP.writeFile(compiler, launchers["compile-c++"], { mode: 0o755 });
  const compiled = await execFile(
    compiler,
    [
      ["--target=arm64-apple-macosx11.0", "-mmacosx-version-min=11.0", "-arch", "arm64"],
      ["-isysroot", "/tmp/SDK", "-DNAME=a b", "-c", "arch.cc"],
    ].flat(),
  );
  expect(compiled.stdout.split("\n").slice(3, -1)).toEqual(["-DNAME=a b", "-c", "arch.cc"]);
});

it("keeps a tool that another setup finished first", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-race-"),
  );
  const destination = NodePath.join(root.path, "tool");
  const marker = NodePath.join(destination, "owner");
  const place = async (owner: string) => {
    const out = NodePath.join(root.path, owner);
    await NodeFSP.mkdir(out);
    await NodeFSP.writeFile(NodePath.join(out, "owner"), owner);
    await placeTool(out, destination, () => NodeFSP.readFile(marker));
  };
  await NodeFSP.mkdir(destination);
  await Promise.all([place("first"), place("second")]);
  const kept = await NodeFSP.readFile(marker, "utf8");
  await place("third");
  expect(await NodeFSP.readFile(marker, "utf8")).toBe(kept);
});

it("rejects tampered tool downloads and leaves the managed folder clean", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-bad-"),
  );
  const tools = createEditorBuildTools(root.path, { PATH: "" }, { autoInstall: true });
  const request = vi.fn(async () => new Response("corrupted archive"));
  vi.stubGlobal("fetch", request);
  try {
    await expect(tools.ensure(figcraft, true, async () => false)).rejects.toThrow("cancelled");
    expect(request).not.toHaveBeenCalled();
    await expect(tools.ensure(figcraft, true, async () => true)).rejects.toThrow("checksum");
    expect(await NodeFSP.readdir(root.path)).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("asks unsupported platforms to install missing tools on PATH instead of auto-downloading", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-plat-"),
  );
  const tools = createEditorBuildTools(root.path, { PATH: "" }, { autoInstall: false });
  const confirm = vi.fn(async () => true);
  await expect(tools.ensure(figcraft, true, confirm)).rejects.toThrow("on this platform");
  expect(confirm).not.toHaveBeenCalled();
});

it("probes Node 22 and Yarn 1.22.22 for node-vite editors and requests missing tools explicitly", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-node-"),
  );
  const bin = NodePath.join(root.path, "bin");
  await NodeFSP.mkdir(bin, { recursive: true });
  await writeExe(bin, "git", `echo "git version 2.45.0"`);
  await writeExe(bin, "node", `echo "v22.24.0"`);
  await writeExe(
    bin,
    "yarn",
    `if [ "$1" = "--version" ]; then echo 1.22.22; else exec node -v; fi`,
  );

  const tools = createEditorBuildTools(
    NodePath.join(root.path, "managed"),
    { PATH: bin },
    { autoInstall: true },
  );
  const confirm = vi.fn(async () => false);
  await tools.ensure(excalidraw, false, confirm);
  expect(confirm).not.toHaveBeenCalled();
  expect((await tools.command(excalidraw, "node")).program).toBe(NodePath.join(bin, "node"));
  expect((await tools.command(excalidraw, "yarn")).program).toBe(NodePath.join(bin, "yarn"));

  // Wrong Yarn version triggers explicit setup confirmation for Yarn 1.22.22.
  await writeExe(bin, "yarn", `echo "4.1.0"`);
  await expect(tools.ensure(excalidraw, false, confirm)).rejects.toThrow("cancelled");
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({
      appId: "excalidraw",
      tools: ["Yarn 1.22.22"],
    }),
  );
});

it("skips a Yarn Classic launcher that ignores the selected Node 22", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-yarn-"),
  );
  const bin = NodePath.join(root.path, "default");
  const compatible = NodePath.join(root.path, "compatible");
  await NodeFSP.mkdir(bin);
  await NodeFSP.mkdir(compatible);
  await writeExe(bin, "git", `echo "git version 2.45.0"`);
  await writeExe(bin, "node", `echo v24.14.0`);
  await writeExe(compatible, "node", `echo v22.24.0`);
  await writeExe(
    bin,
    "yarn",
    `if [ "$1" = "--version" ]; then echo 1.22.22; else exec "${bin}/node" -v; fi`,
  );
  const tools = createEditorBuildTools(
    root.path,
    { PATH: [bin, compatible].join(NodePath.delimiter) },
    { autoInstall: true },
  );
  const confirm = vi.fn(async () => false);
  await expect(tools.ensure(excalidraw, false, confirm)).rejects.toThrow("cancelled");
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ tools: ["Yarn 1.22.22"] }));
  await expect(tools.command(excalidraw, "yarn")).rejects.toThrow("Set up Excalidraw");
  await writeExe(
    compatible,
    "yarn",
    `if [ "$1" = "--version" ]; then echo 1.22.22; else exec node -v; fi`,
  );
  expect((await tools.command(excalidraw, "yarn")).program).toBe(NodePath.join(compatible, "yarn"));
});

it("keeps the openDAW toolchain in the private build environment and requires the wasm target", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "daw-tools-"));
  const bin = NodePath.join(root.path, "bin");
  const npm = NodePath.join(root.path, "lib/node_modules/npm/bin");
  await NodeFSP.mkdir(bin);
  await NodeFSP.mkdir(npm, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(npm, "npm-cli.js"), "");
  await writeExe(bin, "node", 'if [ "$1" = "-v" ]; then echo v24.1.0; else echo 11.5.0; fi');
  await writeExe(bin, "git", 'echo "git version 2.45.0"');
  await writeExe(bin, "npm", "exit 0");
  await writeExe(bin, "npx", "exit 0");
  await writeExe(bin, "cargo", 'echo "cargo 1.99.0-nightly"');
  await writeExe(bin, "rustc", 'echo "rustc 1.99.0-nightly"');
  await writeExe(bin, "rustup", "echo rust-src");
  const spec = editorSourceById("opendaw")!;
  const rustup = NodePath.join(root.path, "rustup");
  await NodeFSP.mkdir(NodePath.join(rustup, "toolchains/nightly-aarch64-apple-darwin"), {
    recursive: true,
  });
  const cargo = NodePath.join(root.path, "private");
  const tools = createEditorBuildTools(
    root.path,
    {
      PATH: bin,
      RUSTUP_HOME: rustup,
      CARGO_HOME: cargo,
      CI: "1",
    },
    { autoInstall: true },
  );
  using request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
  const decline = vi.fn(async () => false);
  await expect(tools.ensure(spec, true, decline)).rejects.toThrow("cancelled");
  expect(decline).toHaveBeenCalledWith(
    expect.objectContaining({
      tools: [expect.stringMatching(/Rust nightly.*rust-src.*wasm32/)],
      downloadBytes: expect.any(Number),
    }),
  );
  await expect(tools.command(spec, "npm")).rejects.toThrow("Rust nightly");
  expect(request).not.toHaveBeenCalled();
  await expect(tools.ensure(spec, true, async () => true)).rejects.toThrow("internet connection");
  expect(request).toHaveBeenCalledWith(
    expect.stringMatching(/static\.rust-lang\.org.*rustc-nightly/),
    expect.objectContaining({ credentials: "omit" }),
  );
  request.mockResolvedValueOnce(new Response("bad archive"));
  await expect(tools.ensure(spec, true, async () => true)).rejects.toMatchObject({
    cause: expect.objectContaining({ message: expect.stringContaining("checksum") }),
  });
  const controller = new AbortController();
  const stopped = new Error("stopped");
  let pending: AbortSignal | null | undefined;
  request.mockImplementationOnce(async (_, options) => {
    pending = options?.signal;
    controller.abort(stopped);
    throw stopped;
  });
  await expect(tools.ensure(spec, true, async () => true, controller.signal)).rejects.toBe(stopped);
  expect(pending?.reason).toBe(stopped);
  expect((await NodeFSP.readdir(root.path)).toSorted()).toEqual(["bin", "lib", "rustup"]);
  await writeExe(bin, "rustup", "echo rust-src\necho rust-std-wasm32-unknown-unknown");
  await tools.ensure(spec, true, async () => true);
  const command = await tools.command(spec, "npm");
  expect(command.prefixArgs).toEqual([NodePath.join(npm, "npm-cli.js")]);
  expect(command.env).toMatchObject({
    RUSTUP_HOME: rustup,
    CARGO_HOME: cargo,
    RUSTUP_AUTO_INSTALL: "0",
  });
  expect(command.env.CI).toBeUndefined();
  vi.stubEnv("HOME", root.path);
  try {
    await NodeFSP.unlink(NodePath.join(bin, "npx"));
    await expect(tools.ensure(spec, false, decline)).rejects.toThrow("cancelled");
    expect(decline).toHaveBeenLastCalledWith(expect.objectContaining({ tools: ["Node.js"] }));
  } finally {
    vi.unstubAllEnvs();
  }
});

it("probes Node 22 and Bun 1.4.x for bun-vite editors and requires explicit consent when missing", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-bun-"),
  );
  const bin = NodePath.join(root.path, "bin");
  await NodeFSP.mkdir(bin, { recursive: true });
  await writeExe(bin, "git", `echo "git version 2.45.0"`);
  await writeExe(bin, "node", `echo "v22.24.0"`);
  await writeExe(bin, "bun", `echo "1.4.5"`);

  const tools = createEditorBuildTools(
    NodePath.join(root.path, "managed"),
    { PATH: bin },
    { autoInstall: true },
  );
  const confirm = vi.fn(async () => false);
  await tools.ensure(hyperframes, false, confirm);
  expect(confirm).not.toHaveBeenCalled();
  expect((await tools.command(hyperframes, "node")).program).toBe(NodePath.join(bin, "node"));
  expect((await tools.command(hyperframes, "bun")).program).toBe(NodePath.join(bin, "bun"));
  await expect(tools.command(hyperframes, "yarn")).rejects.toThrow("not used");

  // Outdated Bun triggers explicit setup confirmation for Bun 1.4.5 (never silent).
  await writeExe(bin, "bun", `echo "1.1.0"`);
  await expect(tools.ensure(hyperframes, false, confirm)).rejects.toThrow("cancelled");
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({
      appId: "hyperframes",
      tools: ["Bun 1.4.5"],
    }),
  );
});

it("probes Node 22 with npm for node-angular editors and requests Node 22 with npm when missing", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-angular-"),
  );
  vi.stubEnv("HOME", root.path);
  try {
    const bin = NodePath.join(root.path, "bin");
    const npmBinDir = NodePath.join(root.path, "lib/node_modules/npm/bin");
    await NodeFSP.mkdir(bin, { recursive: true });
    await NodeFSP.mkdir(npmBinDir, { recursive: true });
    await writeExe(bin, "git", `echo "git version 2.45.0"`);
    await writeExe(bin, "node", `echo "v22.24.0"`);
    await NodeFSP.writeFile(NodePath.join(npmBinDir, "npm-cli.js"), "// fake npm cli\n");

    const tools = createEditorBuildTools(
      NodePath.join(root.path, "managed"),
      { PATH: bin },
      { autoInstall: true },
    );
    const confirm = vi.fn(async () => false);
    await tools.ensure(superProductivity, false, confirm);
    expect(confirm).not.toHaveBeenCalled();
    expect((await tools.command(superProductivity, "node")).program).toBe(
      NodePath.join(bin, "node"),
    );
    const npmCmd = await tools.command(superProductivity, "npm");
    expect(npmCmd.program).toBe(NodePath.join(bin, "node"));
    expect(npmCmd.prefixArgs).toEqual([NodePath.join(npmBinDir, "npm-cli.js")]);
    await expect(tools.command(superProductivity, "yarn")).rejects.toThrow("not used");

    await NodeFSP.rm(NodePath.join(npmBinDir, "npm-cli.js"));
    await expect(tools.ensure(superProductivity, false, confirm)).rejects.toThrow("cancelled");
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: "super-productivity",
        tools: ["Node.js 22.24.0 with npm"],
      }),
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

it("resolves direct sysroot rustc and cargo binaries to bypass rustup proxies and disables auto-install", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-rustup-"),
  );
  const proxyBin = NodePath.join(root.path, "cargo-bin");
  const sysroot = NodePath.join(root.path, "rustup/toolchains/1.101.0");
  const sysrootBin = NodePath.join(sysroot, "bin");
  await NodeFSP.mkdir(proxyBin, { recursive: true });
  await NodeFSP.mkdir(sysrootBin, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(sysroot, "lib/rustlib/wasm32-unknown-unknown/lib"), {
    recursive: true,
  });

  await writeExe(proxyBin, "git", 'echo "git version 2.45.0"');
  await writeExe(
    proxyBin,
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.101.0 (proxy)"; fi`,
  );
  await writeExe(proxyBin, "cargo", 'echo "cargo 1.101.0 (proxy)"');
  await writeExe(proxyBin, "trunk", 'echo "trunk 0.22.2"');
  await writeExe(proxyBin, "wasm-bindgen", 'echo "wasm-bindgen 0.2.129"');
  await writeExe(sysrootBin, "rustc", 'echo "rustc 1.101.0 (direct)"');
  await writeExe(sysrootBin, "cargo", 'echo "cargo 1.101.0 (direct)"');

  const managed = NodePath.join(root.path, "managed");
  await NodeFSP.mkdir(managed, { recursive: true });
  const notecraft = editorSourceById("notecraft")!;
  const tools = createEditorBuildTools(managed, { PATH: proxyBin }, { autoInstall: true });
  const cargoCmd = await tools.command(notecraft, "cargo");
  const trunkCmd = await tools.command(notecraft, "trunk");
  expect(cargoCmd.program).toBe(NodePath.join(sysrootBin, "cargo"));
  expect(trunkCmd.env).toMatchObject({
    RUSTC: NodePath.join(sysrootBin, "rustc"),
    CARGO: NodePath.join(sysrootBin, "cargo"),
    RUSTUP_AUTO_INSTALL: "0",
  });
  expect(trunkCmd.env.PATH?.split(NodePath.delimiter)).toContain(sysrootBin);
});

it("requires the pinned Rust and Trunk versions before reusing host cargo-bin tools", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-mismatch-"),
  );
  const cargoBin = NodePath.join(root.path, "home", ".cargo", "bin");
  const sysroot = NodePath.join(root.path, "rustup/toolchains/1.102.0");
  const sysrootBin = NodePath.join(sysroot, "bin");
  await NodeFSP.mkdir(cargoBin, { recursive: true });
  await NodeFSP.mkdir(sysrootBin, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(sysroot, "lib/rustlib/wasm32-unknown-unknown/lib"), {
    recursive: true,
  });
  await writeExe(cargoBin, "git", `echo "git version 2.45.0"`);
  await writeExe(
    cargoBin,
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.102.0 (proxy)"; fi`,
  );
  await writeExe(cargoBin, "cargo", `echo "cargo 1.102.0 (proxy)"`);
  // A developer host with a newer Rust and an older Trunk in ~/.cargo/bin.
  await writeExe(cargoBin, "trunk", `echo "trunk 0.21.0"`);
  await writeExe(cargoBin, "wasm-bindgen", `echo "wasm-bindgen 0.2.129"`);
  await writeExe(sysrootBin, "rustc", `echo "rustc 1.102.0 (direct)"`);
  await writeExe(sysrootBin, "cargo", `echo "cargo 1.102.0 (direct)"`);

  const tools = createEditorBuildTools(
    NodePath.join(root.path, "managed"),
    { PATH: cargoBin },
    { autoInstall: true },
  );
  const confirm = vi.fn(async () => false);
  await expect(tools.ensure(figcraft, false, confirm)).rejects.toThrow("cancelled");
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({
      appId: "figcraft",
      tools: ["Rust 1.101.0 (wasm32)", "Trunk"],
    }),
  );

  // With the pinned versions on the host, its sysroot binaries are reused directly.
  await writeExe(
    cargoBin,
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.101.0 (proxy)"; fi`,
  );
  await writeExe(cargoBin, "trunk", `echo "trunk 0.22.2"`);
  confirm.mockClear();
  await tools.ensure(figcraft, false, confirm);
  expect(confirm).not.toHaveBeenCalled();
  expect((await tools.command(figcraft, "cargo")).program).toBe(NodePath.join(sysrootBin, "cargo"));

  // Without direct sysroot binaries the pair is only a rustup proxy: require managed Rust,
  // whose real binaries cannot trip over a checkout's pinned rust-toolchain.toml.
  await NodeFSP.unlink(NodePath.join(sysrootBin, "cargo"));
  await expect(tools.ensure(figcraft, false, confirm)).rejects.toThrow("cancelled");
  expect(confirm).toHaveBeenLastCalledWith(
    expect.objectContaining({ tools: ["Rust 1.101.0 (wasm32)"] }),
  );
});

it("puts managed Rust first and strips host cargo-bin proxies from trunk build paths", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-path-"),
  );
  const managedRoot = NodePath.join(root.path, "managed");
  const rustSlice =
    HostProcess.Platform.defaultValue() === "darwin" &&
    HostProcess.Architecture.defaultValue() === "x64"
      ? "d61902508b0d"
      : "363255fc6383";
  const managedRust = NodePath.join(managedRoot, `tool-rust-1.101.0-${rustSlice}`);
  const managedBin = NodePath.join(managedRust, "bin");
  await NodeFSP.mkdir(managedBin, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(managedRust, "lib/rustlib/wasm32-unknown-unknown/lib"), {
    recursive: true,
  });
  await writeExe(
    managedBin,
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${managedRust}"; else echo "rustc 1.101.0 (managed)"; fi`,
  );
  await writeExe(managedBin, "cargo", `echo "cargo 1.101.0 (managed)"`);

  const cargoHome = NodePath.join(root.path, "home", ".cargo");
  const cargoBin = NodePath.join(cargoHome, "bin");
  await NodeFSP.mkdir(cargoBin, { recursive: true });
  await writeExe(cargoBin, "git", `echo "git version 2.45.0"`);
  // The pinned Trunk is reused from the host cargo bin, but its cargo/rustc proxies must
  // never shadow the managed Rust binaries it drives.
  await writeExe(cargoBin, "trunk", `echo "trunk 0.22.2"`);
  await writeExe(cargoBin, "wasm-bindgen", `echo "wasm-bindgen 0.2.129"`);
  await writeExe(cargoBin, "rustc", `echo "rustc 1.102.0 (proxy)"`);
  await writeExe(cargoBin, "cargo", `echo "cargo 1.102.0 (proxy)"`);

  const tools = createEditorBuildTools(
    managedRoot,
    { PATH: cargoBin, CARGO_HOME: cargoHome, RUSTUP_TOOLCHAIN: "1.102.0" },
    { autoInstall: true },
  );
  expect((await tools.command(figcraft, "cargo")).program).toBe(NodePath.join(managedBin, "cargo"));
  const trunkCmd = await tools.command(figcraft, "trunk");
  expect(trunkCmd.program).toBe(NodePath.join(cargoBin, "trunk"));
  expect(trunkCmd.env).toMatchObject({
    RUSTC: NodePath.join(managedBin, "rustc"),
    CARGO: NodePath.join(managedBin, "cargo"),
    RUSTUP_AUTO_INSTALL: "0",
  });
  expect(trunkCmd.env.RUSTUP_TOOLCHAIN).toBeUndefined();
  const pathDirs = trunkCmd.env.PATH?.split(NodePath.delimiter) ?? [];
  expect(pathDirs[0]).toBe(managedBin);
  expect(pathDirs.indexOf(cargoBin)).toBeGreaterThan(pathDirs.indexOf(managedBin));
});

it("accepts newer host Rust and older Trunk when managed downloads are unavailable", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-floor-"),
  );
  const bin = NodePath.join(root.path, "bin");
  const sysroot = NodePath.join(root.path, "sysroot");
  const sysrootBin = NodePath.join(sysroot, "bin");
  await NodeFSP.mkdir(bin, { recursive: true });
  await NodeFSP.mkdir(sysrootBin, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(sysroot, "lib/rustlib/wasm32-unknown-unknown/lib"), {
    recursive: true,
  });
  await writeExe(bin, "git", `echo "git version 2.45.0"`);
  await writeExe(
    bin,
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.102.0 (proxy)"; fi`,
  );
  await writeExe(bin, "cargo", `echo "cargo 1.102.0 (proxy)"`);
  await writeExe(bin, "trunk", `echo "trunk 0.21.0"`);
  await writeExe(bin, "wasm-bindgen", `echo "wasm-bindgen 0.2.129"`);
  await writeExe(sysrootBin, "rustc", `echo "rustc 1.102.0 (direct)"`);
  await writeExe(sysrootBin, "cargo", `echo "cargo 1.102.0 (direct)"`);

  const tools = createEditorBuildTools(
    NodePath.join(root.path, "managed"),
    { PATH: bin },
    { autoInstall: false },
  );
  const confirm = vi.fn(async () => false);
  await tools.ensure(figcraft, false, confirm);
  expect(confirm).not.toHaveBeenCalled();
  expect((await tools.command(figcraft, "cargo")).program).toBe(NodePath.join(sysrootBin, "cargo"));
  const trunkCmd = await tools.command(figcraft, "trunk");
  expect(trunkCmd.program).toBe(NodePath.join(bin, "trunk"));
  expect(trunkCmd.env).toMatchObject({
    RUSTC: NodePath.join(sysrootBin, "rustc"),
    CARGO: NodePath.join(sysrootBin, "cargo"),
  });
  expect(trunkCmd.env.RUSTUP_TOOLCHAIN).toBeUndefined();
  expect(trunkCmd.env.PATH?.split(NodePath.delimiter)[0]).toBe(sysrootBin);
});

it("refuses too-old host tools without managed downloads and names the needed versions", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-old-"),
  );
  const bin = NodePath.join(root.path, "bin");
  const sysroot = NodePath.join(root.path, "sysroot");
  const sysrootBin = NodePath.join(sysroot, "bin");
  await NodeFSP.mkdir(bin, { recursive: true });
  await NodeFSP.mkdir(sysrootBin, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(sysroot, "lib/rustlib/wasm32-unknown-unknown/lib"), {
    recursive: true,
  });
  await writeExe(bin, "git", `echo "git version 2.45.0"`);
  await writeExe(
    bin,
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.90.0 (proxy)"; fi`,
  );
  await writeExe(bin, "cargo", `echo "cargo 1.90.0 (proxy)"`);
  await writeExe(bin, "trunk", `echo "trunk 0.22.2"`);
  await writeExe(bin, "wasm-bindgen", `echo "wasm-bindgen 0.2.129"`);
  await writeExe(sysrootBin, "rustc", `echo "rustc 1.90.0 (direct)"`);
  await writeExe(sysrootBin, "cargo", `echo "cargo 1.90.0 (direct)"`);

  const tools = createEditorBuildTools(
    NodePath.join(root.path, "managed"),
    { PATH: bin },
    { autoInstall: false },
  );
  const confirm = vi.fn(async () => false);
  await expect(tools.ensure(figcraft, false, confirm)).rejects.toThrow(
    "Rust 1.95+ with wasm32-unknown-unknown target",
  );
  expect(confirm).not.toHaveBeenCalled();

  await writeExe(
    bin,
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.102.0 (proxy)"; fi`,
  );
  await writeExe(bin, "cargo", `echo "cargo 1.102.0 (proxy)"`);
  await writeExe(bin, "trunk", `echo "trunk 0.20.0"`);
  await expect(tools.ensure(figcraft, false, confirm)).rejects.toThrow("trunk 0.21+");
  expect(confirm).not.toHaveBeenCalled();
});

it("falls back to the rustup proxy pair when no direct sysroot binaries exist and downloads are unavailable", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-proxy-"),
  );
  const bin = NodePath.join(root.path, "bin");
  const sysroot = NodePath.join(root.path, "sysroot");
  await NodeFSP.mkdir(bin, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(sysroot, "lib/rustlib/wasm32-unknown-unknown/lib"), {
    recursive: true,
  });
  await writeExe(bin, "git", `echo "git version 2.45.0"`);
  await writeExe(
    bin,
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.102.0 (proxy)"; fi`,
  );
  await writeExe(bin, "cargo", `echo "cargo 1.102.0 (proxy)"`);
  await writeExe(bin, "trunk", `echo "trunk 0.21.0"`);
  await writeExe(bin, "wasm-bindgen", `echo "wasm-bindgen 0.2.129"`);

  const tools = createEditorBuildTools(
    NodePath.join(root.path, "managed"),
    { PATH: bin },
    { autoInstall: false },
  );
  const confirm = vi.fn(async () => false);
  await tools.ensure(figcraft, false, confirm);
  expect(confirm).not.toHaveBeenCalled();
  expect((await tools.command(figcraft, "cargo")).program).toBe(NodePath.join(bin, "cargo"));
  const trunkCmd = await tools.command(figcraft, "trunk");
  expect(trunkCmd.env).toMatchObject({
    RUSTC: NodePath.join(bin, "rustc"),
    CARGO: NodePath.join(bin, "cargo"),
  });
});
