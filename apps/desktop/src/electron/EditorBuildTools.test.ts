// oxlint-disable effecttsgo/node-builtin-import -- Probe isolated fake toolchains in a temporary folder.
import { editorSourceById } from "@agent-native/shell/editorSources";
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

  await writeExe(bin, "git", `echo "git version 2.45.0"`);
  await writeExe(
    bin,
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.99.1 (abc)"; fi`,
  );
  await writeExe(bin, "cargo", `echo "cargo 1.99.1 (abc)"`);
  await writeExe(bin, "trunk", `echo "trunk 0.22.2"`);
  await writeExe(bin, "wasm-bindgen", `echo "wasm-bindgen 0.2.129"`);

  const tools = createEditorBuildTools(
    NodePath.join(root.path, "managed"),
    { PATH: bin },
    { autoInstall: true },
  );
  const confirm = vi.fn(async () => false);

  // FigCraft accepts Rust 1.99.1 + wasm-bindgen 0.2.129.
  await tools.ensure(figcraft, false, confirm);
  expect(confirm).not.toHaveBeenCalled();
  expect((await tools.command(figcraft, "trunk")).program).toBe(NodePath.join(bin, "trunk"));
  const effectcraft = editorSourceById("effectcraft")!;
  expect((await tools.command(effectcraft, "cargo")).program).toBe(NodePath.join(bin, "cargo"));

  // PhotoCraft requires Rust >= 1.100 and wasm-bindgen 0.2.130.
  await expect(tools.ensure(photocraft, false, confirm)).rejects.toThrow("cancelled");
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({
      appId: "photocraft",
      tools: ["Rust 1.100.0 (wasm32)", "wasm-bindgen 0.2.130"],
    }),
  );

  confirm.mockClear();
  await NodeFSP.unlink(NodePath.join(bin, "trunk"));
  const filmcraft = editorSourceById("filmcraft")!;
  await tools.ensure(filmcraft, false, confirm);
  expect(confirm).not.toHaveBeenCalled();
  expect((await tools.command(filmcraft, "cargo")).program).toBe(NodePath.join(bin, "cargo"));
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
  const clean = create(root.path, {
    PATH: "",
    DEVELOPER_DIR: NodePath.join(root.path, "absent"),
  });
  const confirm = vi.fn(async () => false);
  try {
    await expect(clean.ensure(figcraft, true, confirm)).rejects.toThrow("cancelled");
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        tools: expect.arrayContaining(["Zig (Mac linker)"]),
        downloadBytes: 265_961_078,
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
  const appsThatNeedAppleTools = [editorSourceById("pdfcraft")!, editorSourceById("vectorcraft")!];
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
    for (const spec of appsThatNeedAppleTools)
      await expect(tools.ensure(spec, true, confirm)).rejects.toThrow("Apple’s developer tools");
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
