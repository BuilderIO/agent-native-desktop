// oxlint-disable effecttsgo/node-builtin-import -- Exercise the change files against real, disposable folders.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { createLocalWebEdit, localWebEditGuide } from "./LocalWebEdit.ts";

const join = NodePath.join;
const temp = () => NodeFSP.mkdtempDisposable(join(NodeOS.tmpdir(), "local web edit "));

async function setup(root: string, stylesOnly = false) {
  const slot = join(root, "app", "custom");
  const calls: string[] = [];
  const fail = { on: false };
  // The runner knows the mod only while a slot file exists, so a turn-on without files throws.
  async function setCustom(enabled: boolean) {
    const files = await NodeFSP.readdir(slot).catch(() => []);
    if (!files.some((name) => name === "mod.css" || name === "mod.js"))
      throw new Error("Unknown mod.");
    if (enabled && fail.on) throw new Error("Could not turn the mod on.");
    calls.push(enabled ? "on" : "off");
  }
  const edit = createLocalWebEdit({
    name: "Memos",
    slot,
    store: join(root, "edit"),
    stylesOnly,
    setCustom,
  });
  const { workspace } = await edit.workspace();
  const read = (dir: string, name: string) =>
    NodeFSP.readFile(join(dir, name), "utf8").catch(() => null);
  const write = (name: string, text: string) => NodeFSP.writeFile(join(workspace, name), text);
  // The same two steps the app takes after a turn: review the edits, then apply what was reviewed.
  async function apply() {
    const patch = await edit.diff();
    expect(patch).not.toBe("");
    return edit.apply(patch);
  }
  return { edit, slot, workspace, calls, fail, read, write, apply };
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
  expect(guide).toContain("agent_native_apply_source");
  expect(guide).toContain("app's notes, data or settings folders");
  expect(NodePath.relative(root.path, workspace)).toBe(join("edit", "workspace"));
});

it("applies reviewed edits live, saves them, and brings the earlier version back", async () => {
  await using root = await temp();
  const { edit, slot, workspace, calls, read, write, apply } = await setup(root.path);
  expect(await edit.diff()).toBe("");
  await write("mod.css", "body{zoom:1.1}");
  expect(await edit.status()).toMatchObject({ changed: true, canUndo: false, hasSaved: false });

  expect(await apply()).toMatchObject({ changed: false, canUndo: true, hasSaved: true });
  expect(await read(slot, "mod.css")).toBe("body{zoom:1.1}");
  expect(calls).toEqual(["on"]);
  expect(await edit.diff()).toBe("");

  await write("mod.css", "body{zoom:1.3}");
  await write("mod.js", "(() => {})();");
  await apply();
  expect(await read(slot, "mod.js")).toBe("(() => {})();");

  expect(await edit.rollback()).toMatchObject({ changed: false, canUndo: false });
  expect(await read(slot, "mod.css")).toBe("body{zoom:1.1}");
  expect(await read(slot, "mod.js")).toBeNull();
  expect(await read(workspace, "mod.css")).toBe("body{zoom:1.1}");
  expect(await read(workspace, "mod.js")).toBeNull();
});

it("puts the original app back when the first change is undone", async () => {
  await using root = await temp();
  const { edit, slot, calls, read, write, apply } = await setup(root.path);
  await write("mod.js", "(() => {})();");
  await apply();
  expect(await edit.rollback()).toMatchObject({ hasSaved: false, canUndo: false });
  expect(calls).toEqual(["on", "off"]);
  expect(await read(slot, "mod.js")).toBeNull();
});

it("drops edits that were never applied", async () => {
  await using root = await temp();
  const { edit, slot, workspace, read, write, apply } = await setup(root.path);
  await write("mod.css", "a{}");
  await apply();
  await write("mod.css", "b{}");
  await write("mod.js", "(() => {})();");
  expect(await edit.discard()).toMatchObject({ changed: false, hasSaved: true });
  expect(await read(slot, "mod.css")).toBe("a{}");
  expect(await read(workspace, "mod.css")).toBe("a{}");
  expect(await read(workspace, "mod.js")).toBeNull();
});

it("keeps the earlier live and saved versions when an apply fails", async () => {
  await using root = await temp();
  const { edit, slot, calls, fail, read, write, apply } = await setup(root.path);
  await write("mod.css", "a{}");
  await apply();
  await write("mod.css", "b{}");
  await write("mod.js", "(() => {})();");
  fail.on = true;
  await expect(apply()).rejects.toThrow("Could not turn the mod on.");
  fail.on = false;
  expect(await read(slot, "mod.css")).toBe("a{}");
  expect(await read(slot, "mod.js")).toBeNull();
  expect(calls).toEqual(["on"]);
  expect(await edit.status()).toMatchObject({ changed: true, hasSaved: true, canUndo: true });
  // The workspace still holds the edits, so the next turn can apply them.
  expect(await read(join(root.path, "edit", "workspace"), "mod.css")).toBe("b{}");
  await apply();
  expect(await read(slot, "mod.css")).toBe("b{}");
  expect(await edit.rollback()).toMatchObject({ changed: false });
  expect(await read(slot, "mod.css")).toBe("a{}");
});

it("refuses a script the page cannot load, such as a top-level return or an import", async () => {
  await using root = await temp();
  const { edit, slot, read, write } = await setup(root.path);
  for (const script of ["if (true) return;", 'import x from "./x.js";', "await 1;"]) {
    await write("mod.js", script);
    await expect(edit.apply(await edit.diff())).rejects.toThrow("syntax error");
  }
  expect(await read(slot, "mod.js")).toBeNull();
  await write("mod.js", "(() => { return; })();");
  await edit.apply(await edit.diff());
  expect(await read(slot, "mod.js")).toBe("(() => { return; })();");
});

it("puts the live app back first and says so when the store cannot be restored", async () => {
  await using root = await temp();
  const { edit, slot, calls, read, write, apply } = await setup(root.path);
  await write("mod.css", "a{}");
  await apply();
  await write("mod.css", "b{}");
  await write("mod.js", "(() => {})();");
  const store = join(root.path, "edit");
  await NodeFSP.chmod(store, 0o500);
  try {
    await expect(apply()).rejects.toThrow(
      "could not be restored for: the previous version, the saved version",
    );
    expect(await read(slot, "mod.css")).toBe("a{}");
    expect(await read(slot, "mod.js")).toBeNull();
    expect(calls.at(-1)).toBe("on");
  } finally {
    await NodeFSP.chmod(store, 0o700);
  }
  expect(await edit.status()).toMatchObject({ changed: true, hasSaved: true, canUndo: true });
  expect(await read(join(store, "saved"), "mod.css")).toBe("a{}");
});

it("refuses to apply edits that changed after they were reviewed, and to undo over unsaved edits", async () => {
  await using root = await temp();
  const { edit, write, apply } = await setup(root.path);
  await expect(edit.rollback()).rejects.toThrow("no previous version");
  await write("mod.css", "a{}");
  const reviewed = await edit.diff();
  await write("mod.css", "b{}");
  await expect(edit.apply(reviewed)).rejects.toThrow("The draft changed during the build.");
  await expect(edit.apply("not json")).rejects.toThrow();
  await expect(edit.apply('{"css":1,"js":null}')).rejects.toThrow("Review the changes");
  await apply();
  await write("mod.css", "c{}");
  await expect(edit.rollback()).rejects.toThrow("Save or discard");
  expect(await edit.status()).toMatchObject({ changed: true });
});

it("rejects files the page should never receive", async () => {
  await using root = await temp();
  const { edit, workspace, slot, read, write } = await setup(root.path);
  await write("mod.js", "(() => {");
  await expect(edit.apply(await edit.diff())).rejects.toThrow("syntax error");
  await write("mod.js", "x".repeat(256 * 1024 + 1));
  await expect(edit.diff()).rejects.toThrow("over 256 KB");
  await write("mod.js", "a\0b");
  await expect(edit.diff()).rejects.toThrow("not text");

  await NodeFSP.rm(join(workspace, "mod.js"));
  await NodeFSP.writeFile(join(root.path, "secret.txt"), "private");
  await NodeFSP.symlink(join(root.path, "secret.txt"), join(workspace, "mod.css"));
  await expect(edit.diff()).rejects.toThrow("without links");
  expect(await read(slot, "mod.css")).toBeNull();
  expect(await edit.status()).toMatchObject({ hasSaved: false });
});

it("lets a style-only app keep styles and refuses any script", async () => {
  await using root = await temp();
  const { edit, slot, workspace, read, write, apply } = await setup(root.path, true);
  expect(await NodeFSP.readFile(join(workspace, "AGENTS.md"), "utf8")).toBe(
    localWebEditGuide("Memos", undefined, true),
  );
  await write("mod.js", "(() => {})();");
  await expect(apply()).rejects.toThrow("style changes only");
  expect(await read(slot, "mod.js")).toBeNull();
  await NodeFSP.rm(join(workspace, "mod.js"));
  await write("mod.css", "a{}");
  await apply();

  await NodeFSP.writeFile(join(slot, "mod.js"), "alert(1)");
  await edit.status();
  expect(await read(slot, "mod.js")).toBeNull();
  expect(await read(slot, "mod.css")).toBe("a{}");
});

it("repairs a live copy that fell behind the saved one", async () => {
  await using root = await temp();
  const { edit, slot, read, write, apply } = await setup(root.path);
  await write("mod.css", "a{}");
  await apply();
  await NodeFSP.writeFile(join(slot, "mod.css"), "tampered{}");
  await NodeFSP.writeFile(join(slot, "mod.js"), "alert(1)");
  await edit.status();
  expect(await read(slot, "mod.css")).toBe("a{}");
  expect(await read(slot, "mod.js")).toBeNull();
});

it("starts a fresh workspace from the saved version", async () => {
  await using root = await temp();
  const { edit, workspace, write, apply } = await setup(root.path);
  await write("mod.css", "a{}");
  await apply();
  await NodeFSP.rm(workspace, { recursive: true });
  const again = await edit.workspace();
  expect(await NodeFSP.readFile(join(again.workspace, "mod.css"), "utf8")).toBe("a{}");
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
  await expect(edit.diff()).rejects.toThrow("without links");
});
