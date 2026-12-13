// @effect-diagnostics nodeBuiltinImport:off -- Probe isolated fake toolchains in a temporary folder.
import { editorSourceById } from "@agent-native/shell/editorSources";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createEditorBuildTools } from "./EditorBuildTools.ts";

const figcraft = editorSourceById("figcraft")!;
const photocraft = editorSourceById("photocraft")!;

async function writeExe(dir: string, name: string, script: string) {
  await NodeFSP.writeFile(NodePath.join(dir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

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

  // PhotoCraft requires Rust >= 1.100 and wasm-bindgen 0.2.130.
  await expect(tools.ensure(photocraft, false, confirm)).rejects.toThrow("cancelled");
  expect(confirm).toHaveBeenCalledWith(
    expect.objectContaining({
      appId: "photocraft",
      tools: ["Rust 1.100.0 (wasm32)", "wasm-bindgen 0.2.130"],
    }),
  );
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

it("asks non-arm64 platforms to install missing tools on PATH instead of auto-downloading", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "editor-tools-plat-"),
  );
  const tools = createEditorBuildTools(root.path, { PATH: "" }, { autoInstall: false });
  const confirm = vi.fn(async () => true);
  await expect(tools.ensure(figcraft, true, confirm)).rejects.toThrow("on this platform");
  expect(confirm).not.toHaveBeenCalled();
});
