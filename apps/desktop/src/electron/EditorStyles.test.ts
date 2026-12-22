// oxlint-disable effecttsgo/node-builtin-import -- Exercise isolated editor workspaces in disposable profiles.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { createEditorStyles } from "./EditorStyles.ts";

const temp = () => NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "editor-styles-"));
const id = "figcraft";
const css = '@media (prefers-color-scheme: dark) { [role="toolbar"] { padding: 4px } }';
const other = ":root { --accent: rebeccapurple }";

it("provides a previewable inset outline for PhotoCraft's inline outline reset", async () => {
  await using tmp = await temp();
  const styles = createEditorStyles(tmp.path);
  const dir = await styles.workspace("photocraft", "0.24.6");
  const guide = await NodeFSP.readFile(NodePath.join(dir, "AGENTS.md"), "utf8");
  const rule = guide.split("\n").find((line) => line.startsWith("canvas {"))!;
  expect(rule).toMatch(/outline: .* !important; outline-offset: -/);
  await NodeFSP.writeFile(NodePath.join(dir, "mod.css"), rule);
  expect(await styles.preview("photocraft", "0.24.6")).toBe(rule);
});

it("keeps editable drafts separate from approved styles across editors and restarts", async () => {
  await using tmp = await temp();
  const store = createEditorStyles(tmp.path);
  const dir = await store.workspace(id, "1");
  const file = NodePath.join(dir, "mod.css");
  expect((await NodeFSP.readdir(dir)).sort()).toEqual(["AGENTS.md", "CLAUDE.md", "mod.css"]);
  await NodeFSP.writeFile(file, css);
  expect(await store.workspace(id, "1")).toBe(dir);
  expect(await store.preview(id, "1")).toBe(css);
  expect(await store.status(id, "1")).toEqual({
    css: "",
    saved: false,
    styleDraft: true,
    enabled: false,
    needsReview: false,
  });
  await store.save(id, "1", css);
  await NodeFSP.writeFile(file, other);
  const reopened = createEditorStyles(tmp.path);
  expect(await reopened.status(id, "1")).toEqual({
    css,
    saved: true,
    enabled: true,
    needsReview: false,
  });
  const second = await reopened.workspace("photocraft", "1");
  expect(await NodeFSP.readFile(NodePath.join(second, "mod.css"), "utf8")).toBe("");
  expect((await reopened.status("photocraft", "1")).saved).toBe(false);
  await reopened.enable(id, "1", false);
  expect(await createEditorStyles(tmp.path).status(id, "1")).toMatchObject({
    css: "",
    enabled: false,
    saved: true,
  });
  await reopened.enable(id, "1", true);
  expect((await reopened.status(id, "1")).css).toBe(css);
  const reviewed = await reopened.preview(id, "1");
  await expect(reopened.discard(id, "1", css)).rejects.toThrow("changed");
  expect(await NodeFSP.readFile(file, "utf8")).toBe(other);
  await reopened.discard(id, "1", reviewed);
  expect(await NodeFSP.readFile(file, "utf8")).toBe(css);
  await expect(reopened.save(id, "1", css)).rejects.toThrow("Preview");
});

it("requires a fresh review on a new release even when the CSS is unchanged", async () => {
  await using tmp = await temp();
  const store = createEditorStyles(tmp.path);
  const dir = await store.workspace(id, "1");
  await NodeFSP.writeFile(NodePath.join(dir, "mod.css"), css);
  await store.save(id, "1", await store.preview(id, "1"));
  await store.preview(id, "1");
  await expect(store.save(id, "2", css)).rejects.toThrow("Preview");
  await expect(store.enable(id, "2", true)).rejects.toThrow("Preview");
  expect(await store.status(id, "2")).toEqual({
    css: "",
    enabled: false,
    saved: true,
    needsReview: true,
  });
  await store.save(id, "2", await store.preview(id, "2"));
  expect((await createEditorStyles(tmp.path).status(id, "2")).css).toBe(css);
  expect((await store.status(id, "1")).needsReview).toBe(true);
});

it("rejects stale saves from another window and consumes each preview once", async () => {
  await using tmp = await temp();
  const store = createEditorStyles(tmp.path);
  const file = NodePath.join(await store.workspace(id, "1"), "mod.css");
  await NodeFSP.writeFile(file, css);
  await expect(store.save(id, "1", css)).rejects.toThrow("Preview");
  const first = await store.preview(id, "1");
  await NodeFSP.writeFile(file, other);
  await expect(store.save(id, "1", other)).rejects.toThrow("changed");
  const second = await store.preview(id, "1");
  await expect(store.save(id, "1", first)).rejects.toThrow("changed");
  await expect(createEditorStyles(tmp.path).save(id, "1", second)).rejects.toThrow("Preview");
  const results = await Promise.allSettled([
    store.save(id, "1", second),
    store.save(id, "1", second),
  ]);
  expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
  expect((await store.status(id, "1")).css).toBe(other);
});

it("can discard malformed CSS after a restart without overwriting a new agent edit", async () => {
  await using tmp = await temp();
  const store = createEditorStyles(tmp.path);
  const file = NodePath.join(await store.workspace(id, "1"), "mod.css");
  await NodeFSP.writeFile(file, css);
  await store.save(id, "1", await store.preview(id, "1"));
  await NodeFSP.writeFile(file, "body {");
  await expect(store.preview(id, "1")).rejects.toThrow();
  const again = createEditorStyles(tmp.path);
  const digest = await again.draftDigest(id, "1");
  await NodeFSP.writeFile(file, other);
  await expect(again.discard(id, "1", undefined, digest)).rejects.toThrow("changed");
  expect(await NodeFSP.readFile(file, "utf8")).toBe(other);
  await NodeFSP.writeFile(file, "body {");
  await again.discard(id, "1", undefined, digest);
  expect(await NodeFSP.readFile(file, "utf8")).toBe(css);
});

it("lets a confirmed reset recover an unreadable draft without undoing a concurrent change", async () => {
  await using tmp = await temp();
  const store = createEditorStyles(tmp.path);
  const dir = await store.workspace(id, "1");
  const file = NodePath.join(dir, "mod.css");
  await NodeFSP.writeFile(file, css);
  await store.save(id, "1", await store.preview(id, "1"));
  for (const bytes of [Buffer.from([0xff, 0xfe, 0x7b]), Buffer.alloc(70_000, "x")]) {
    await NodeFSP.writeFile(file, bytes);
    await expect(store.preview(id, "1")).rejects.toThrow();
    expect(await store.workspace(id, "1")).toBe(dir);
    const digest = await store.draftDigest(id, "1");
    await NodeFSP.writeFile(file, Buffer.from(bytes).fill(0x61));
    await expect(store.discard(id, "1", undefined, digest)).rejects.toThrow("changed");
    await store.discard(id, "1", undefined, await store.draftDigest(id, "1"));
    expect(await NodeFSP.readFile(file, "utf8")).toBe(css);
  }
});

it("rejects resource loads, incomplete rules, non-text and oversized drafts", async () => {
  await using tmp = await temp();
  const store = createEditorStyles(tmp.path);
  const file = NodePath.join(await store.workspace(id, "1"), "mod.css");
  for (const input of [
    '@IMPORT "remote.css"; body {}',
    'body { background: UrL("remote.png") }',
    'body { background: u\\72l("remote.png") }',
    'body { background: -webkit-image-set("remote.png" 1x) }',
    'body { background: src("remote.png") }',
    "body { color: blue",
    "body { color: blue }\0",
    "body { " + " ".repeat(64 * 1024) + "}",
    Buffer.from([0xff, 0x7b, 0x7d]),
  ]) {
    await NodeFSP.writeFile(file, input);
    await expect(store.preview(id, "1")).rejects.toThrow();
  }
  await store.discard(id, "1");
  expect(await NodeFSP.readFile(file, "utf8")).toBe("");
});

it("rejects invalid IDs and links without touching their targets", async () => {
  await using tmp = await temp();
  const root = NodePath.join(tmp.path, "editor-styles");
  const store = createEditorStyles(root);
  for (const bad of ["", "..", "../app", "app/file", "app\\file"])
    await expect(store.workspace(bad, "1")).rejects.toThrow();
  const dir = await store.workspace(id, "1");
  const target = NodePath.join(tmp.path, "installed.css");
  const file = NodePath.join(dir, "mod.css");
  await NodeFSP.writeFile(target, css);
  await NodeFSP.unlink(file);
  await NodeFSP.symlink(target, file);
  await expect(store.preview(id, "1")).rejects.toThrow();
  await NodeFSP.unlink(file);
  await NodeFSP.link(target, file);
  await expect(store.preview(id, "1")).rejects.toThrow();
  await store.discard(id, "1");
  await NodeFSP.symlink(dir, NodePath.join(root, "photocraft"), "dir");
  await expect(store.workspace("photocraft", "1")).rejects.toThrow();
  expect(await NodeFSP.readFile(target, "utf8")).toBe(css);
});
