// @effect-diagnostics nodeBuiltinImport:off -- Synthetic tool archives and launchers live in temporary directories.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { appFlowyTools } from "./AppFlowyTools.ts";
import type { AppFlowySourceExec } from "./AppFlowySource.ts";

it("pins the toolchain under the app, resumes interrupted setup and reuses completed tools", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "appflowy-tools-"));
  const downloads: string[] = [];
  const commands: string[] = [];
  let abort = new AbortController();
  const tools = appFlowyTools(root, async (url, limit, digest, file) => {
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(limit).toBeGreaterThan(0);
    expect(url).toMatch(/^https:/);
    expect(file.startsWith(root)).toBe(true);
    downloads.push(NodePath.basename(url));
    await NodeFSP.writeFile(file, "fixture");
    if (downloads.length === 2) abort.abort();
  });
  const exec: AppFlowySourceExec = {
    run: async (file, args, { cwd, env }) => {
      expect(env.HOME).toBe(cwd);
      expect(env.DEVELOPER_DIR).toBe("/fixture/Xcode");
      for (const key of ["HOME", "RUSTUP_HOME", "CARGO_HOME", "GEM_HOME", "CP_HOME_DIR"])
        expect(env[key]?.startsWith(root)).toBe(true);
      commands.push([NodePath.basename(file), ...args].join(" "));
      const binary = file.endsWith("rustup-init")
        ? "cargo/bin/cargo"
        : file.endsWith("tar")
          ? "ruby/bin/ruby"
          : file.endsWith("ruby")
            ? "gems/bin/pod"
            : file.endsWith("cargo")
              ? args.includes("cargo-make")
                ? "cargo/bin/cargo-make"
                : "cargo/bin/duck"
              : args.some((arg) => arg.includes("protoc-"))
                ? "protoc/bin/protoc"
                : "flutter/bin/flutter";
      const out = NodePath.join(cwd, binary);
      await NodeFSP.mkdir(NodePath.dirname(out), { recursive: true });
      await NodeFSP.writeFile(out, "stub", { mode: 0o700 });
      return { stdout: "", stderr: "" };
    },
  };
  try {
    await expect(tools.prepare(exec, abort.signal, "/fixture/Xcode")).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(commands).toHaveLength(1);
    expect(commands[0]).toContain("--no-modify-path");
    abort = new AbortController();
    await tools.prepare(exec, abort.signal, "/fixture/Xcode");
    await tools.prepare(exec, abort.signal, "/fixture/Xcode");
    expect(downloads.map((file) => file.split("-")[0])).toEqual([
      "rustup",
      "portable",
      "portable",
      "protoc",
      "flutter_macos_arm64_3.27.4",
    ]);
    expect(commands).toHaveLength(7);
    expect(commands.join("\n")).toContain("install cocoapods --version 1.16.2");
    expect(commands.join("\n")).toContain("install --locked cargo-make --version 0.37.24");
    expect(commands.join("\n")).toContain("install --locked duckscript_cli --version 0.11.1");
    expect(
      (await NodeFSP.readdir(tools.env.HOME!)).some((name) => name.startsWith(".download-")),
    ).toBe(false);
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
