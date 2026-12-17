// @effect-diagnostics nodeBuiltinImport:off -- Exercise the change files against real, disposable folders.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { createLocalWebEdit, localWebEditGuide } from "./LocalWebEdit.ts";

const join = NodePath.join;
const temp = () => NodeFSP.mkdtempDisposable(join(NodeOS.tmpdir(), "local web edit "));

async function setup(root: string) {
  const slot = join(root, "app", "custom");
  const calls: string[] = [];
  // The runner knows the mod only while a slot file exists, so a turn-on without files throws.
  async function setCustom(enabled: boolean) {
    const files = await NodeFSP.readdir(slot).catch(() => []);
    if (!files.some((name) => name === "mod.css" || name === "mod.js"))
      throw new Error("Unknown mod.");
    calls.push(enabled ? "on" : "off");
  }
  const edit = createLocalWebEdit({ name: "Memos", slot, store: join(root, "edit"), setCustom });
  const { workspace } = await edit.workspace();
  const read = (dir: string, name: string) =>
    NodeFSP.readFile(join(dir, name), "utf8").catch(() => null);
  return { edit, slot, workspace, calls, read };
}

it("gives the agent a folder with a guide, a seed prompt and no way out of it", async () => {
  await using root = await temp();
  const { edit, workspace } = await setup(root.path);
  const { prompt } = await edit.workspace();
  expect(prompt).toContain("Read AGENTS.md");
  expect(prompt).toContain("outside this folder");
  expect(await NodeFSP.readFile(join(workspace, "CLAUDE.md"), "utf8")).toContain("@AGENTS.md");
  const guide = await NodeFSP.readFile(join(workspace, "AGENTS.md"), "utf8");
  expect(guide).toBe(localWebEditGuide("Memos"));
  expect(guide).toContain("no fetch");
  expect(guide).toContain("app's notes, data or settings folders");
  expect(NodePath.relative(root.path, workspace)).toBe(join("edit", "workspace"));
});

it("never writes through a link the agent planted in its folder", async () => {
  await using root = await temp();
  const { edit, workspace } = await setup(root.path);
  const outside = join(root.path, "outside.txt");
  await NodeFSP.writeFile(outside, "mine");
  for (const name of ["AGENTS.md", "CLAUDE.md", "mod.css"]) {
    await NodeFSP.rm(join(workspace, name), { force: true });
    await NodeFSP.symlink(outside, join(workspace, name));
  }
  await edit.workspace();
  await edit.discard();
  expect(await NodeFSP.readFile(outside, "utf8")).toBe("mine");
  expect((await NodeFSP.lstat(join(workspace, "AGENTS.md"))).isSymbolicLink()).toBe(false);

  const real = join(root.path, "real-workspace");
  await NodeFSP.rename(workspace, real);
  await NodeFSP.symlink(real, workspace);
  await expect(edit.workspace()).rejects.toThrow("without links");
  await expect(edit.preview()).rejects.toThrow("without links");
});

it("tries changes live, keeps them, and brings back the earlier version", async () => {
  await using root = await temp();
  const { edit, slot, workspace, calls, read } = await setup(root.path);
  await NodeFSP.writeFile(join(workspace, "mod.css"), "body{zoom:1.1}");
  expect(await edit.status()).toMatchObject({ changed: true, previewing: false, hasSaved: false });

  expect(await edit.preview()).toMatchObject({ changed: false, previewing: true, hasSaved: false });
  expect(await read(slot, "mod.css")).toBe("body{zoom:1.1}");
  expect(calls).toEqual(["on"]);

  expect(await edit.keep()).toMatchObject({ previewing: false, hasSaved: true, canUndo: true });

  await NodeFSP.writeFile(join(workspace, "mod.css"), "body{zoom:1.3}");
  await NodeFSP.writeFile(join(workspace, "mod.js"), "(() => {})();");
  await edit.preview();
  expect(await read(slot, "mod.js")).toBe("(() => {})();");
  await edit.keep();

  expect(await edit.rollback()).toMatchObject({ changed: false, previewing: false });
  expect(await read(slot, "mod.css")).toBe("body{zoom:1.1}");
  expect(await read(slot, "mod.js")).toBeNull();
  expect(await read(workspace, "mod.css")).toBe("body{zoom:1.1}");
  expect(await read(workspace, "mod.js")).toBeNull();
  expect((await edit.status()).canUndo).toBe(false);
});

it("puts the app back when the first change is discarded or undone", async () => {
  await using root = await temp();
  const { edit, slot, workspace, calls, read } = await setup(root.path);
  await NodeFSP.writeFile(join(workspace, "mod.js"), "(() => {})();");
  await edit.preview();
  expect(await edit.discard()).toMatchObject({
    changed: false,
    previewing: false,
    hasSaved: false,
  });
  expect(calls).toEqual(["on", "off"]);
  expect(await read(slot, "mod.js")).toBeNull();
  expect(await read(workspace, "mod.js")).toBeNull();

  await NodeFSP.writeFile(join(workspace, "mod.js"), "(() => {})();");
  await edit.preview();
  await edit.keep();
  await edit.rollback();
  expect(calls).toEqual(["on", "off", "on", "off"]);
  expect(await read(slot, "mod.js")).toBeNull();
  expect((await edit.status()).hasSaved).toBe(false);
});

it("discards edits made after the last kept version", async () => {
  await using root = await temp();
  const { edit, slot, workspace, read } = await setup(root.path);
  await NodeFSP.writeFile(join(workspace, "mod.css"), "a{}");
  await edit.preview();
  await edit.keep();
  await NodeFSP.writeFile(join(workspace, "mod.css"), "b{}");
  await NodeFSP.writeFile(join(workspace, "mod.js"), "(() => {})();");
  await edit.preview();
  await edit.discard();
  expect(await read(slot, "mod.css")).toBe("a{}");
  expect(await read(slot, "mod.js")).toBeNull();
  expect(await read(workspace, "mod.css")).toBe("a{}");
  expect(await read(workspace, "mod.js")).toBeNull();
});

it("refuses to keep or undo while there is something unsaved", async () => {
  await using root = await temp();
  const { edit, workspace } = await setup(root.path);
  await expect(edit.keep()).rejects.toThrow("Preview your changes");
  await expect(edit.rollback()).rejects.toThrow("no previous version");
  await NodeFSP.writeFile(join(workspace, "mod.css"), "a{}");
  await edit.preview();
  await edit.keep();
  await NodeFSP.writeFile(join(workspace, "mod.css"), "b{}");
  await edit.preview();
  await expect(edit.rollback()).rejects.toThrow("Save or discard");
  await NodeFSP.writeFile(join(workspace, "mod.css"), "c{}");
  await expect(edit.keep()).rejects.toThrow("Preview them again");
  expect(await edit.status()).toMatchObject({ changed: true, previewing: true });
});

it("rejects files the page should never receive", async () => {
  await using root = await temp();
  const { edit, workspace, slot, read } = await setup(root.path);
  await expect(edit.preview()).rejects.toThrow("write mod.css or mod.js");

  await NodeFSP.writeFile(join(workspace, "mod.js"), "(() => {");
  await expect(edit.preview()).rejects.toThrow("syntax error");
  await NodeFSP.writeFile(join(workspace, "mod.js"), "x".repeat(256 * 1024 + 1));
  await expect(edit.preview()).rejects.toThrow("over 256 KB");
  await NodeFSP.writeFile(join(workspace, "mod.js"), "a\0b");
  await expect(edit.preview()).rejects.toThrow("not text");

  await NodeFSP.rm(join(workspace, "mod.js"));
  await NodeFSP.writeFile(join(root.path, "secret.txt"), "private");
  await NodeFSP.symlink(join(root.path, "secret.txt"), join(workspace, "mod.css"));
  await expect(edit.preview()).rejects.toThrow("without links");
  expect(await read(slot, "mod.css")).toBeNull();
  expect((await edit.status()).previewing).toBe(false);
});

it("repairs a live copy that fell behind the saved one", async () => {
  await using root = await temp();
  const { edit, slot, workspace, read } = await setup(root.path);
  await NodeFSP.writeFile(join(workspace, "mod.css"), "a{}");
  await edit.preview();
  await edit.keep();
  await NodeFSP.writeFile(join(slot, "mod.css"), "tampered{}");
  await NodeFSP.writeFile(join(slot, "mod.js"), "alert(1)");
  await edit.status();
  expect(await read(slot, "mod.css")).toBe("a{}");
  expect(await read(slot, "mod.js")).toBeNull();
});

it("starts a fresh workspace from the kept version", async () => {
  await using root = await temp();
  const { edit, workspace } = await setup(root.path);
  await NodeFSP.writeFile(join(workspace, "mod.css"), "a{}");
  await edit.preview();
  await edit.keep();
  await NodeFSP.rm(workspace, { recursive: true });
  const again = await edit.workspace();
  expect(await NodeFSP.readFile(join(again.workspace, "mod.css"), "utf8")).toBe("a{}");
});
