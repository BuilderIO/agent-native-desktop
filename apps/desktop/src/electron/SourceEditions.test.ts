// @effect-diagnostics nodeBuiltinImport:off -- Exercise real Git patches and an offline production-builder fixture in disposable directories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createSourceEditions } from "./SourceEditions.ts";

// Substitute a tiny local Git tree for the network checkout. Every diff and apply still runs Git.
const fixture = vi.hoisted(() => ({ tree: "" }));
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const pin = "38bf07b48706076ac2138b0cb508312acc2feb15";
  return {
    ...real,
    execFile(
      command: string,
      args: string[],
      options: NodeChildProcess.ExecFileOptionsWithStringEncoding,
      callback: (
        error: NodeChildProcess.ExecFileException | null,
        stdout: string,
        stderr: string,
      ) => void,
    ) {
      const translated =
        command !== "git"
          ? args
          : args.map((arg) => (arg === pin ? fixture.tree : arg === "HEAD" ? pin : arg));
      return real.execFile(command, translated, options, callback);
    },
  };
});

const file = "apps/web/src/Example.ts";
const addition = (path = file) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1 @@
+export const title = "First";
`;

async function setup(root: string) {
  const cwd = NodePath.join(root, "workspace");
  const git = (...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const web = NodePath.join(cwd, "apps/web");
  await NodeFSP.mkdir(NodePath.join(web, "src"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(web, "src/index.css"), "body {}\n");
  await NodeFSP.writeFile(NodePath.join(web, "vite.config.ts"), "// pinned\n");
  git("init", "--quiet");
  git("add", "apps");
  fixture.tree = git("write-tree");
  const bin = NodePath.join(web, "node_modules/.bin");
  await NodeFSP.mkdir(bin, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(bin, "vp"),
    '#!/bin/sh\nset -eu\nmkdir "$3"\ncat src/index.css > "$3/index.html"\n',
    { mode: 0o755 },
  );
  const engine = createSourceEditions(root);
  expect(await engine.prepare()).toBe(cwd);
  return { engine, cwd, css: NodePath.join(web, "src/index.css") };
}

it("retains the reviewed build and replays added and edited files through discard and rollback", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "t3 editions "),
  );
  const fresh = createSourceEditions(root.path);
  expect(await fresh.diff()).toBe("");
  expect(await fresh.latestDiff()).toBe("");
  expect((await fresh.status()).prepared).toBe(false);
  const { engine, cwd, css } = await setup(root.path);
  expect(await engine.diff()).toBe("");
  await engine.apply(addition());
  await NodeFSP.writeFile(css, "body { color: red; }\n");
  const patch = await engine.diff();
  expect(patch).toContain("Example.ts");
  expect(patch).toContain("color: red");
  await engine.discard();
  expect(await engine.diff()).toBe("");
  await engine.apply(patch);
  await expect(engine.preview("outdated")).rejects.toThrow("Review it again");
  const first = await engine.preview(patch);
  await NodeFSP.appendFile(css, "/* more */\n");
  await expect(engine.save()).rejects.toThrow("changed");
  await expect(engine.current()).resolves.toBeUndefined();
  await NodeFSP.writeFile(css, "body { color: red; }\n");
  expect(await engine.save()).toBe(first);
  const reopened = createSourceEditions(root.path);
  expect(await reopened.current()).toBe(first);
  expect(await reopened.latestDiff()).toBe(patch);
  expect(await reopened.diff()).toBe("");
  await NodeFSP.appendFile(css, "/* new */\n");
  await expect(reopened.rollback()).rejects.toThrow("Discard");
  const second = await reopened.preview();
  await NodeFSP.appendFile(NodePath.join(second, "index.html"), "changed");
  await expect(reopened.save()).rejects.toThrow("changed");
  expect(await reopened.current()).toBe(first);
  const next = await reopened.preview();
  expect(await reopened.save()).toBe(next);
  expect(await reopened.rollback()).toBe(first);
  expect(await reopened.diff()).toBe("");
  expect(await reopened.rollback()).toBeUndefined();
  expect(await reopened.status()).toEqual({
    prepared: true,
    preview: false,
    saved: false,
    canRollback: false,
  });
  expect(await NodeFSP.readFile(css, "utf8")).toBe("body {}\n");
  await expect(NodeFSP.stat(NodePath.join(cwd, file))).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects mixed, out-of-scope and link edits before writing files or executing the builder", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "t3 editions "),
  );
  const { engine, cwd, css } = await setup(root.path);
  for (const patch of [
    "",
    "echo ignored\n" + addition(),
    addition() + "extra command\n",
    addition() + addition("apps/web/build.ts"),
    addition("apps/web/src/branding.logic.ts"),
    addition("apps/web/src/package.json"),
    addition().replace("100644", "120000"),
    addition().replace("100644", "100755"),
  ]) {
    await expect(engine.apply(patch)).rejects.toThrow();
    expect(await engine.diff()).toBe("");
  }
  await NodeFSP.symlink(css, NodePath.join(cwd, file));
  await expect(engine.preview()).rejects.toThrow("regular web source");
  await NodeFSP.unlink(NodePath.join(cwd, file));
  await NodeFSP.writeFile(NodePath.join(cwd, "apps/web/.env.local"), "VITE_MODE=test");
  await expect(engine.preview()).rejects.toThrow("outside");
  await NodeFSP.unlink(NodePath.join(cwd, "apps/web/.env.local"));
  await NodeFSP.writeFile(NodePath.join(cwd, "apps/web/vite.config.ts"), "// not pinned");
  await expect(engine.preview()).rejects.toThrow("outside");
  await expect(engine.save()).rejects.toThrow("Preview");
});
