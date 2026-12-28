// oxlint-disable effecttsgo/node-builtin-import -- Exercise snapshots against real, disposable user workspaces.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";
import { createLocalApps } from "./LocalApps.ts";
import { createPhoneApps } from "./PhoneApps.ts";

const join = NodePath.join;
const temp = () => NodeFSP.mkdtempDisposable(join(NodeOS.tmpdir(), "launcher apps "));
const origin = "t3code-dev://app";
const launcher = (root: string) => createLocalApps(join(root, "projects"), origin);

async function setup(root: string) {
  const apps = launcher(root);
  const { id, workspace } = await apps.create();
  const index = join(workspace, "public/index.html");
  const metadata = join(workspace, "app.json");
  await NodeFSP.writeFile(index, "first");
  await NodeFSP.writeFile(metadata, '{"name":"Planner"}');
  return { apps, id, workspace, index, metadata };
}

it("keeps the launcher name across saves, restarts and undo without changing the source", async () => {
  await using root = await temp();
  const { apps, id, index, metadata } = await setup(root.path);
  await expect(apps.rename(id, "Calendar")).rejects.toThrow("Save");
  await apps.save(id, await apps.preview(id));
  for (const name of [" ", "A\nB", "x".repeat(101)])
    await expect(apps.rename(id, name)).rejects.toThrow("name");
  await NodeFSP.writeFile(index, "second");
  const preview = await apps.preview(id);
  await apps.rename(id, "  Calendar  ");
  await apps.save(id, preview);
  expect(await launcher(root.path).list()).toMatchObject([{ name: "Calendar" }]);
  await apps.rollback(id);
  expect(await apps.list()).toMatchObject([{ name: "Calendar" }]);
  expect(await NodeFSP.readFile(metadata, "utf8")).toBe('{"name":"Planner"}');
});

it("asks new apps to restore saved data before rendering defaults", async () => {
  await using root = await temp();
  const { workspace } = await launcher(root.path).create();
  const guide = await NodeFSP.readFile(join(workspace, "AGENTS.md"), "utf8");
  expect(guide).toContain("Restore saved data from localStorage before the first render");
  expect(guide).toContain("Preview and saved apps have separate storage");
  expect(await NodeFSP.readFile(join(workspace, "CLAUDE.md"), "utf8")).toContain("@AGENTS.md");
});

it("restores a counter before the first click and continues from the saved value after an edit", async () => {
  await using root = await temp();
  const { workspace } = await launcher(root.path).create();
  const guide = await NodeFSP.readFile(join(workspace, "AGENTS.md"), "utf8");
  const example = guide.match(/(?:^ {4}.+\n)+/m)?.[0] ?? "";
  const stored = new Map<string, string>();
  function open() {
    const output = { textContent: "placeholder" };
    const context = NodeVM.createContext({
      document: { querySelector: (selector: string) => (selector === "output" ? output : null) },
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
      },
    });
    NodeVM.runInContext(example, context);
    return {
      output,
      change: (delta: number) => NodeVM.runInContext(`change(${delta})`, context),
    };
  }
  const first = open();
  expect(first.output.textContent).toBe("0");
  first.change(1);
  first.change(1);
  const reopened = open();
  expect(reopened.output.textContent).toBe("2");
  reopened.change(-1);
  expect(reopened.output.textContent).toBe("1");
  expect(open().output.textContent).toBe("1");
  const key = [...stored.keys()][0]!;
  for (const value of ["0", "saved note"]) {
    stored.set(key, value);
    expect(open().output.textContent).toBe(value);
  }
});

it("promotes only reviewed bytes and keeps the saved app independent of ongoing edits", async () => {
  await using root = await temp();
  const { apps, id, workspace, index, metadata } = await setup(root.path);
  expect(await NodeFSP.readFile(join(workspace, "AGENTS.md"), "utf8")).toContain(
    "prefers-color-scheme: dark",
  );
  const script = join(workspace, "public/app.js");
  await NodeFSP.writeFile(script, "first()");
  const preview = await apps.preview(id);
  expect(await apps.list()).toMatchObject([
    { id, name: "Planner", draft: true, canRollback: false },
  ]);
  const coldDraft = launcher(root.path);
  expect(await coldDraft.list()).toMatchObject([{ id, hasPreview: true }]);
  expect(await coldDraft.openPreview(id)).toBe(preview);
  await expect(apps.open(id)).rejects.toThrow("Save");
  await NodeFSP.writeFile(script, "other()");
  await expect(apps.save(id, preview)).rejects.toThrow("changed");
  expect(await (await apps.serve(new Request(preview + "app.js"))).text()).toBe("first()");
  await NodeFSP.writeFile(script, "first()");
  await NodeFSP.writeFile(metadata, '{"name":"Another app"}');
  await expect(apps.save(id, preview)).rejects.toThrow("changed");
  await NodeFSP.writeFile(metadata, '{"name":"Planner"}');
  await apps.save(id, preview);
  expect((await apps.serve(new Request(preview))).status).toBe(404);
  const reopened = launcher(root.path);
  expect(await reopened.workspace(id)).toBe(workspace);
  expect(await reopened.list()).toEqual([
    { id, name: "Planner", updatedAt: expect.any(Number), canRollback: false },
  ]);
  const production = await reopened.open(id);
  expect(new URL(production).host).not.toBe(new URL(preview).host);
  await NodeFSP.writeFile(index, "second");
  const edit = await reopened.preview(id);
  const read = async (url: string) => (await reopened.serve(new Request(url))).text();
  expect(await read(production)).toBe("first");
  expect(await read(edit)).toBe("second");
  await reopened.save(id, edit);
  expect(await reopened.open(id)).toBe(production);
  expect(await read(production)).toBe("second");
  await NodeFSP.writeFile(index, "unfinished");
  await reopened.remove(id);
  expect(await launcher(root.path).list()).toEqual([]);
  expect((await reopened.serve(new Request(production))).status).toBe(404);
  expect(await NodeFSP.readFile(index, "utf8")).toBe("unfinished");
});

it.each(["source", "before commit", "after commit"])(
  "recovers an interrupted edition swap at %s on first access",
  async (cut) => {
    await using root = await temp();
    const { apps, id, workspace, index } = await setup(root.path);
    const dir = NodePath.dirname(workspace);
    const stage = join(dir, "edition-change");
    const old = join(stage, "old");
    const committed = cut === "after commit";
    const current = committed ? "first" : "second";
    await NodeFSP.writeFile(index, current);
    await apps.save(id, await apps.preview(id));
    await NodeFSP.mkdir(old, { recursive: true });
    // A quit after the final rename leaves backups but no uncommitted state.
    if (!committed) await NodeFSP.writeFile(join(stage, "next"), "{}");
    await NodeFSP.mkdir(join(old, "source"));
    await NodeFSP.writeFile(join(old, "source/feature.txt"), "second");
    await NodeFSP.mkdir(join(workspace, "source"));
    if (cut !== "source") {
      await NodeFSP.mkdir(join(old, "public"));
      await NodeFSP.writeFile(join(old, "public/index.html"), "second");
      await NodeFSP.writeFile(index, "first");
    }
    const cold = launcher(root.path);
    const [url] = await Promise.all([cold.open(id), cold.workspace(id), cold.list()]);
    expect(await (await cold.serve(new Request(url))).text()).toBe(current);
    expect(await NodeFSP.readFile(index, "utf8")).toBe(current);
    expect(await NodeFSP.readdir(join(workspace, "source"))).toEqual(
      committed ? [] : ["feature.txt"],
    );
    await expect(NodeFSP.lstat(stage)).rejects.toThrow();
  },
);

it("retains edits made between interrupted Undo and restart without changing the saved app", async () => {
  await using root = await temp();
  const { apps, id, workspace, index, metadata } = await setup(root.path);
  const dir = NodePath.dirname(workspace);
  const stage = join(dir, "edition-change");
  const old = join(stage, "old");
  const custom = join(workspace, "public/custom.txt");
  const feature = join(workspace, "public/feature.txt");
  await NodeFSP.writeFile(custom, "first edit");
  await apps.save(id, await apps.preview(id));
  const first = await NodeFSP.readFile(join(dir, "editions.json"));
  await NodeFSP.writeFile(index, "second");
  await NodeFSP.writeFile(custom, "second edit");
  await NodeFSP.writeFile(feature, "second only");
  await apps.save(id, await apps.preview(id));

  // The replacement is visible on disk, but the edition commit has not happened.
  await NodeFSP.mkdir(old, { recursive: true });
  await NodeFSP.writeFile(join(stage, "next"), first);
  await NodeFSP.rename(metadata, join(old, "app.json"));
  await NodeFSP.rename(join(workspace, "public"), join(old, "public"));
  await NodeFSP.mkdir(join(workspace, "public"));
  await NodeFSP.writeFile(index, "first");
  await NodeFSP.writeFile(metadata, '{"name":"Later"}');
  await NodeFSP.writeFile(custom, "later edit");
  await NodeFSP.writeFile(join(workspace, "public/new.txt"), "new file");
  await NodeFSP.mkdir(feature);
  await NodeFSP.writeFile(join(feature, "draft.txt"), "conflicting folder");

  const cold = launcher(root.path);
  const url = await cold.open(id);
  expect(await (await cold.serve(new Request(url + "custom.txt"))).text()).toBe("second edit");
  expect(await NodeFSP.readFile(index, "utf8")).toBe("second");
  expect(await NodeFSP.readFile(feature, "utf8")).toBe("second only");
  expect(await NodeFSP.readFile(custom, "utf8")).toBe("later edit");
  expect(await NodeFSP.readFile(metadata, "utf8")).toBe('{"name":"Later"}');
  expect(await NodeFSP.readFile(join(workspace, "public/new.txt"), "utf8")).toBe("new file");
  const recovered = (await NodeFSP.readdir(workspace)).find((name) =>
    name.endsWith("-feature.txt"),
  );
  expect(await NodeFSP.readFile(join(workspace, recovered!, "draft.txt"), "utf8")).toBe(
    "conflicting folder",
  );
  await expect(cold.rollback(id)).rejects.toThrow("Discard or save");
});

it("rejects a previous preview even when another window has previewed the latest draft", async () => {
  await using root = await temp();
  const { apps, id, index } = await setup(root.path);
  const first = await apps.preview(id);
  await NodeFSP.writeFile(index, "second");
  const second = await apps.preview(id);
  await expect(apps.save(id, first)).rejects.toThrow("Preview");
  expect(await apps.list()).toMatchObject([
    { id, name: "Planner", draft: true, canRollback: false },
  ]);
  await apps.save(id, second);
  expect(await (await apps.serve(new Request(await apps.open(id)))).text()).toBe("second");
});

it("refuses Discard when another window attached a build after the dialog opened", async () => {
  await using root = await temp();
  const { apps, id } = await setup(root.path);
  await apps.startBuild(id, "local:building");
  await expect(apps.remove(id, true)).rejects.toThrow("conversation changed");
  expect(await apps.list()).toMatchObject([{ id, buildThread: "local:building" }]);
});

it("can remove a blocked draft using metadata without opening its preview", async () => {
  await using root = await temp();
  const { apps, id } = await setup(root.path);
  const preview = await apps.preview(id);
  const reopened = launcher(root.path);
  const draft = await reopened.draftState(id);
  expect(draft.reviewedUrl).toBe(preview);
  await reopened.remove(id, true, draft.buildThread, draft.reviewedUrl);
  expect(await reopened.list()).toEqual([]);
});

it("only discards the preview confirmed in this window", async () => {
  await using root = await temp();
  const { apps, id, index } = await setup(root.path);
  await apps.startBuild(id, "local:build");
  const first = await apps.preview(id);
  await NodeFSP.writeFile(index, "another window");
  const second = await apps.preview(id);
  await expect(apps.remove(id, true, "local:build", first)).rejects.toThrow("preview changed");
  await expect(apps.remove(id, true, "local:build")).rejects.toThrow("preview changed");
  expect(await apps.openPreview(id)).toBe(second);
  await apps.remove(id, true, "local:build", second);
  expect(await apps.list()).toEqual([]);
});

it("refuses a stale draft deletion queued behind Keep in another window", async () => {
  await using root = await temp();
  const { apps, id } = await setup(root.path);
  const preview = await apps.preview(id);
  const keep = apps.save(id, preview);
  await expect(apps.remove(id, true)).rejects.toThrow("saved");
  await keep;
  expect(await apps.open(id)).toBeTruthy();
});

it("keeps the original chat through Keep, restart and rollback without sharing it with phones", async () => {
  await using root = await temp();
  const { apps, id, index } = await setup(root.path);
  await apps.startBuild(id, "local:original");
  await apps.save(id, await apps.preview(id));
  const cold = launcher(root.path);
  expect(await cold.list()).toMatchObject([{ id, buildThread: "local:original" }]);
  expect((await cold.list(true))[0]).not.toHaveProperty("buildThread");
  await NodeFSP.writeFile(index, "second");
  await cold.save(id, await cold.preview(id));
  await cold.rollback(id);
  expect(await launcher(root.path).list()).toMatchObject([{ id, buildThread: "local:original" }]);
});

it("keeps the first build chat discoverable across restarts even before the first file", async () => {
  await using root = await temp();
  const apps = launcher(root.path);
  const { id, workspace } = await apps.create();
  await apps.create();
  await apps.startBuild(id, "local:daymark");
  const reopened = launcher(root.path);
  expect(await reopened.list()).toMatchObject([{ id, draft: true, buildThread: "local:daymark" }]);
  expect(await reopened.list(true)).toEqual([]);
  const file = join(workspace, "public/partial.js");
  await NodeFSP.writeFile(file, "unfinished");
  expect(await launcher(root.path).list()).toMatchObject([{ id, buildThread: "local:daymark" }]);
  const index = join(workspace, "public/index.html");
  await NodeFSP.writeFile(index, "working");
  const preview = await reopened.preview(id);
  await NodeFSP.writeFile(index, "unfinished");
  const cold = launcher(root.path);
  expect(await cold.openPreview(id)).toBe(preview);
  expect(await (await cold.serve(new Request(preview))).text()).toBe("working");
  await reopened.startBuild(id, "local:replacement");
  expect(await apps.list()).toMatchObject([{ id, buildThread: "local:replacement" }]);
  await reopened.remove(id);
  expect(await apps.list()).toEqual([]);
  expect(await NodeFSP.readFile(file, "utf8")).toBe("unfinished");
});

it("recovers unfinished work after a failed first save, without reviving removed drafts", async () => {
  await using root = await temp();
  const { apps, id, index, workspace } = await setup(root.path);
  await apps.create();
  expect(await apps.list()).toMatchObject([{ id, draft: true }]);
  const preview = await apps.preview(id);
  await NodeFSP.writeFile(index, "new work");
  await expect(apps.save(id, preview)).rejects.toThrow("changed");
  const reopened = launcher(root.path);
  expect(await reopened.list()).toMatchObject([{ id, draft: true }]);
  expect(await reopened.workspace(id)).toBe(workspace);
  await reopened.save(id, await reopened.preview(id));
  expect(await (await reopened.serve(new Request(await reopened.open(id)))).text()).toBe(
    "new work",
  );
  const other = await setup(root.path);
  await other.apps.remove(other.id);
  expect(await launcher(root.path).list()).toMatchObject([{ id }]);
  expect(await NodeFSP.readFile(other.index, "utf8")).toBe("first");
});

it("lists saved apps by most recent save even when a neighboring project is damaged", async () => {
  await using root = await temp();
  let time = 1;
  const apps = createLocalApps(join(root.path, "projects"), origin, () => time++);
  const first = await apps.create();
  const second = await apps.create();
  const draft = await apps.create();
  const broken = await apps.create();
  await NodeFSP.writeFile(join(broken.workspace, "..", "editions.json"), "incomplete");
  for (const app of [first, second]) {
    await NodeFSP.writeFile(join(app.workspace, "public/index.html"), app.id);
    await apps.save(app.id, await apps.preview(app.id));
  }
  expect((await apps.list()).map((item) => item.id)).toEqual([second.id, first.id]);
  await NodeFSP.writeFile(join(first.workspace, "public/index.html"), "updated");
  await apps.save(first.id, await apps.preview(first.id));
  expect((await apps.list()).map((item) => item.id)).toEqual([first.id, second.id]);
  await NodeFSP.writeFile(join(draft.workspace, "public/index.html"), "unfinished");
  await apps.preview(draft.id);
  await apps.preview(second.id);
  expect(await launcher(root.path).list()).toMatchObject([
    { id: draft.id, draft: true },
    { id: first.id },
    { id: second.id },
  ]);
  const url = await apps.open(second.id);
  expect(await (await apps.serve(new Request(url))).text()).toBe(second.id);
});

it("discards drafts, restores metadata and assets, and protects newer edits on rollback", async () => {
  await using root = await temp();
  const { apps, id, workspace, index, metadata } = await setup(root.path);
  const notes = join(workspace, "notes.txt");
  const asset = join(workspace, "public/added.css");
  await NodeFSP.writeFile(notes, "private");
  const draft = await apps.preview(id);
  await apps.discard(id);
  expect((await apps.serve(new Request(draft))).status).toBe(404);
  await expect(apps.save(id, draft)).rejects.toThrow("Preview");
  expect(await NodeFSP.readFile(index, "utf8")).toBe("first");
  await apps.save(id, await apps.preview(id));
  await NodeFSP.writeFile(index, "second");
  await NodeFSP.writeFile(metadata, '{"name":"Revised"}');
  await NodeFSP.writeFile(asset, "body {}");
  await apps.save(id, await apps.preview(id));
  const reopened = launcher(root.path);
  expect(await reopened.list()).toMatchObject([{ name: "Revised", canRollback: true }]);
  await NodeFSP.writeFile(index, "third");
  await expect(reopened.rollback(id)).rejects.toThrow("Discard");
  await NodeFSP.unlink(asset);
  await reopened.discard(id);
  expect(await NodeFSP.readFile(index, "utf8")).toBe("second");
  expect(await NodeFSP.readFile(asset, "utf8")).toBe("body {}");
  await reopened.rollback(id);
  expect(await launcher(root.path).list()).toMatchObject([{ name: "Planner", canRollback: false }]);
  expect(await NodeFSP.readFile(index, "utf8")).toBe("first");
  expect(await NodeFSP.readFile(metadata, "utf8")).toBe('{"name":"Planner"}');
  await expect(NodeFSP.stat(asset)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await NodeFSP.readFile(notes, "utf8")).toBe("private");
});

it("serves isolated static assets and client routes with no access to the workspace", async () => {
  await using root = await temp();
  const { apps, id, workspace } = await setup(root.path);
  await NodeFSP.mkdir(join(workspace, "public/assets"));
  const bytes = new Uint8Array([0, 127, 255]);
  await NodeFSP.writeFile(join(workspace, "public/assets/icon 1.png"), bytes);
  const [first, second] = await Promise.all([apps.preview(id), apps.preview(id)]);
  expect((await apps.serve(new Request(first))).status).toBe(404);
  const get = (path: string, init?: RequestInit) => apps.serve(new Request(second + path, init));
  expect(new URL(second).protocol).toBe("t3code-dev:");
  const asset = await get("assets/icon%201.png?size=2");
  expect(asset.headers.get("Content-Type")).toBe("image/png");
  expect(new Uint8Array(await asset.arrayBuffer())).toEqual(bytes);
  const route = await get("projects/123/edit");
  expect(route.headers.get("Content-Security-Policy")).toContain("frame-ancestors " + origin);
  const policy = route.headers.get("Content-Security-Policy");
  expect(policy).toContain("allow-forms");
  expect(policy).toContain("form-action 'none'");
  expect(await route.text()).toBe("first");
  expect((await get("", { method: "HEAD" })).body).toBeNull();
  expect((await get("", { method: "POST" })).status).toBe(405);
  expect((await get("%zz")).status).toBe(400);
  for (const path of ["app.json", "AGENTS.md", "assets/missing.js", "%2e%2e%2fapp.json", ".env"])
    expect((await get(path)).status).toBe(404);
  expect((await apps.serve(new Request(second.replace("t3code-dev:", "https:")))).status).toBe(404);
  await expect(apps.workspace("../other")).rejects.toThrow();
});

it("rejects invalid projects and changes to the candidate itself without affecting saved files", async () => {
  await using root = await temp();
  const { apps, id, workspace, index, metadata } = await setup(root.path);
  await apps.save(id, await apps.preview(id));
  await NodeFSP.unlink(index);
  await expect(apps.preview(id)).rejects.toThrow("public/index.html");
  await NodeFSP.symlink(metadata, index);
  await expect(apps.preview(id)).rejects.toThrow("links");
  await NodeFSP.unlink(index);
  await NodeFSP.writeFile(index, "second");
  const preview = await apps.preview(id);
  const version = new URL(preview).hostname.split(".")[0]!.slice(id.length + 1);
  await NodeFSP.writeFile(join(workspace, "..", version, "public/index.html"), "changed");
  await expect(apps.save(id, preview)).rejects.toThrow("changed");
  const response = await apps.serve(new Request(await apps.open(id)));
  expect(await response.text()).toBe("first");
});

it("exports only the saved edition and imports it back as an unsaved draft", async () => {
  await using root = await temp();
  await using target = await temp();
  const { apps, id, index } = await setup(root.path);
  await expect(apps.export(id, target.path)).rejects.toThrow("Save");
  await apps.save(id, await apps.preview(id));
  await NodeFSP.writeFile(index, "unsaved edit");
  const first = await apps.export(id, target.path);
  const second = await apps.export(id, target.path);
  expect([first, second]).toEqual([join(target.path, "planner"), join(target.path, "planner-2")]);
  expect(await NodeFSP.readFile(join(first, "public/index.html"), "utf8")).toBe("first");
  expect((await NodeFSP.readdir(first)).sort()).toEqual(["app.json", "public"]);
  const imported = await apps.create(first);
  expect(await apps.list()).toMatchObject([
    { id: imported.id, name: "Planner", draft: true },
    { id, name: "Planner" },
  ]);
  await expect(apps.open(imported.id)).rejects.toThrow("Save");
  await apps.save(imported.id, await apps.preview(imported.id));
  expect(await (await apps.serve(new Request(await apps.open(imported.id)))).text()).toBe("first");
});

it("refuses to import folders that are not plain, valid apps and leaves nothing behind", async () => {
  await using root = await temp();
  await using source = await temp();
  const apps = launcher(root.path);
  await expect(apps.create(source.path)).rejects.toThrow();
  await NodeFSP.mkdir(join(source.path, "public"));
  await NodeFSP.writeFile(join(source.path, "app.json"), '{"name":"Imported"}');
  await NodeFSP.writeFile(join(source.path, "public/index.html"), "<p>hi</p>");
  await NodeFSP.symlink("/etc/hosts", join(source.path, "public/link"));
  await expect(apps.create(source.path)).rejects.toThrow();
  await NodeFSP.rm(join(source.path, "public/link"));
  await NodeFSP.writeFile(join(source.path, "public/.secret"), "x");
  await expect(apps.create(source.path)).rejects.toThrow("public/.secret");
  expect(await apps.list()).toEqual([]);
  expect(await NodeFSP.readdir(join(root.path, "projects"))).toEqual([]);
});

it("reports exact relative paths and limits on invalid public/ snapshots", async () => {
  await using root = await temp();
  const { apps, id, workspace } = await setup(root.path);

  await NodeFSP.writeFile(join(workspace, "public/.htaccess"), "Header set X-Test 1");
  await expect(apps.preview(id)).rejects.toThrow(
    "public/.htaccess: hidden files are not served. Remove dotfiles when copying.",
  );
  await NodeFSP.rm(join(workspace, "public/.htaccess"));

  await NodeFSP.writeFile(join(workspace, "public/.DS_Store"), "ok");
  await expect(apps.preview(id)).resolves.toContain(".localapp.invalid/");
  await NodeFSP.rm(join(workspace, "public/.DS_Store"));

  await NodeFSP.symlink(join(workspace, "app.json"), join(workspace, "public/bad-link"));
  await expect(apps.preview(id)).rejects.toThrow(
    "public/bad-link is a symlink; copy regular files without links instead.",
  );
  await NodeFSP.rm(join(workspace, "public/bad-link"));
});

it("validates app.json capabilities and serves COOP/COEP/CORP, CSP, and Permissions-Policy headers", async () => {
  await using root = await temp();
  const { apps, id, workspace, metadata } = await setup(root.path);

  // Invalid capabilities are rejected with actionable errors.
  await NodeFSP.writeFile(
    metadata,
    JSON.stringify({ name: "AudioLab", capabilities: { connect: ["http://insecure.example"] } }),
  );
  await expect(apps.preview(id)).rejects.toThrow("https:// origin");

  await NodeFSP.writeFile(
    metadata,
    JSON.stringify({ name: "AudioLab", capabilities: { connect: ["https://*.example.com"] } }),
  );
  await expect(apps.preview(id)).rejects.toThrow("without wildcards");

  await NodeFSP.writeFile(
    metadata,
    JSON.stringify({ name: "AudioLab", capabilities: { permissions: ["usb"] } }),
  );
  await expect(apps.preview(id)).rejects.toThrow('unsupported value "usb"');

  // Valid crossOriginIsolated + permissions + connect + downloads capabilities.
  await NodeFSP.writeFile(
    metadata,
    JSON.stringify({
      name: "AudioLab",
      capabilities: {
        crossOriginIsolated: true,
        permissions: ["midi", "microphone"],
        connect: ["https://assets.opendaw.studio"],
        downloads: true,
      },
    }),
  );
  const preview = await apps.preview(id);
  expect(await apps.capabilities(id, "preview")).toEqual({
    crossOriginIsolated: true,
    permissions: ["midi", "microphone"],
    connect: ["https://assets.opendaw.studio"],
    downloads: true,
  });
  const res = await apps.serve(new Request(preview));
  expect(res.headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
  expect(res.headers.get("Cross-Origin-Embedder-Policy")).toBe("require-corp");
  expect(res.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
  const csp = res.headers.get("Content-Security-Policy") ?? "";
  expect(csp).toContain("script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:");
  expect(csp).toContain("connect-src 'self' blob: data: https://assets.opendaw.studio");
  expect(csp).toContain("allow-modals");
  expect(csp).toContain("allow-downloads");
  expect(csp).toContain("frame-ancestors 'none'");
  const perms = res.headers.get("Permissions-Policy") ?? "";
  expect(perms).toContain("cross-origin-isolated=(self)");
  expect(perms).toContain("midi=(self)");
  expect(perms).toContain("microphone=(self)");
  expect(perms).toContain("camera=()");
  expect(await apps.findByWorkspace(workspace)).toBe(id);

  await apps.save(id, preview);
  expect(await apps.capabilities(id, "saved")).toMatchObject({ crossOriginIsolated: true });
});

it("reports unreadable apps on the first phone list and distinguishes removals", async () => {
  await using root = await temp();
  const { apps, id } = await setup(root.path);
  await apps.save(id, await apps.preview(id));
  const phone = createPhoneApps(
    async (onReadError) =>
      (await apps.list(true, onReadError)).flatMap((entry) =>
        "version" in entry && entry.version
          ? [{ id: entry.id, name: entry.name, version: entry.version }]
          : [],
      ),
    ({ id, version }) => apps.phoneAssets(id, version),
  );
  const file = join(root.path, "projects", id, "editions.json");
  const original = await NodeFSP.readFile(file);
  await NodeFSP.writeFile(file, "{");
  const other = await setup(root.path);
  await apps.save(other.id, await apps.preview(other.id));
  expect(await phone.list()).toEqual({
    phoneApps: [expect.objectContaining({ id: other.id })],
    unreadablePhoneAppIds: [id],
  });
  await apps.remove(other.id);
  expect(await phone.list()).toEqual({ phoneApps: [], unreadablePhoneAppIds: [id] });
  await NodeFSP.unlink(file);
  expect(await phone.list()).toEqual({ phoneApps: [] });
  await NodeFSP.writeFile(file, original);
  expect(await phone.list()).toEqual({ phoneApps: [expect.objectContaining({ id })] });
  await apps.remove(id);
  expect(await phone.list()).toEqual({ phoneApps: [] });
  phone.dispose();
});

it("only offers saved web apps and pins their public files across a later save", async () => {
  await using root = await temp();
  const { apps, id, index } = await setup(root.path);
  expect(await apps.list(true)).toEqual([]);
  await apps.save(id, await apps.preview(id));
  const first = (await apps.list(true))[0]!;
  if (!("version" in first) || !first.version) throw new Error("missing saved app");
  await NodeFSP.writeFile(index, "second");
  const next = await apps.preview(id);
  const saved = await apps.phoneAssets(id, first.version);
  expect([...saved.files.keys()]).toContain("index.html");
  expect(saved.files.has("app.json")).toBe(false);
  await apps.save(id, next);
  expect(saved.files.get("index.html")?.toString()).toBe("first");
  await expect(apps.phoneAssets(id, first.version)).rejects.toThrow("changed");
});
