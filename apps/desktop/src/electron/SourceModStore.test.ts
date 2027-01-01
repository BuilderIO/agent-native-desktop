// oxlint-disable effecttsgo/node-builtin-import -- Exercise real catalog files and links in disposable profiles.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { createSourceModStore, type SourceMod } from "./SourceModStore.ts";

const temp = () => NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "source-mod-"));
const mod: SourceMod = {
  version: 1,
  app: "t3",
  base: "38bf07b48706076ac2138b0cb508312acc2feb15",
  name: "Quiet sidebar",
  instructions: "Reduce the sidebar margin.",
  patch: `diff --git a/apps/web/src/index.css b/apps/web/src/index.css
--- a/apps/web/src/index.css
+++ b/apps/web/src/index.css
@@ -1 +1 @@
-.sidebar { margin: 8px }
+.sidebar { margin: 4px }
`,
};

it("round-trips all starter diffs via chosen files without publishing or replacing files", async () => {
  await using tmp = await temp();
  const starters = createSourceModStore().list();
  expect(starters.map((item) => item.name)).toEqual([
    "New Chat in Last Project",
    "J3 Code",
    "Foyer",
    "Foyer Fleet",
    "Live Activity",
    "Workspace Panel",
    "Image Switcher",
    "Captains",
    "Thread Compaction Mode",
    "Thread Notifications",
  ]);
  for (const starter of starters) {
    expect(starter.base).toEqual(mod.base);
    const file = NodePath.join(tmp.path, starter.name + ".json");
    const writer = createSourceModStore({ save: async () => file });
    const reader = createSourceModStore({
      open: async () => file,
    });
    await writer.exportFile(starter);
    await expect(writer.exportFile(mod)).rejects.toThrow("already exists");
    expect(await reader.importFile()).toEqual(starter);
    expect(reader.list()).toEqual(starters);
  }
  const cancel = createSourceModStore({
    save: async () => undefined,
    open: async () => undefined,
  });
  await cancel.exportFile(mod);
  expect(await cancel.importFile()).toBeUndefined();
});

it("rejects invalid envelopes and mismatched paths, modes and hunk bodies on import and export", async () => {
  await using tmp = await temp();
  const file = NodePath.join(tmp.path, "untrusted.json");
  const store = createSourceModStore({ open: async () => file });
  const { patch } = mod;
  const invalid = [
    { ...mod, base: mod.base.toUpperCase() },
    { ...mod, base: mod.base.slice(1) },
    { ...mod, name: " " },
    { ...mod, instructions: "" },
    { ...mod, extra: true },
    {
      ...mod,
      patch: patch.replace("+++ b/apps/web/src/index.css", "+++ b/apps/server/src/index.ts"),
    },
    { ...mod, patch: patch.replace("@@ -1 +1 @@", "@@ -4,2 +4,2 @@") },
    { ...mod, patch: patch.replace("--- a/", "new file mode 120000\n--- a/") },
    { ...mod, patch: patch + "GIT binary patch\n" },
    { ...mod, patch: patch.replace("margin", "\0") },
    ...[
      "../foo.ts",
      "x/../foo.ts",
      "package.json",
      "branding.logic.ts",
      "node_modules/a.ts",
      "a.sh",
      "a\\b.ts",
    ].map((path) => ({ ...mod, patch: patch + patch.replaceAll("index.css", path) })),
  ];
  for (const item of invalid) {
    await expect(store.exportFile(item)).rejects.toThrow();
    await NodeFSP.writeFile(file, JSON.stringify(item));
    await expect(store.importFile()).rejects.toThrow();
  }
  await NodeFSP.writeFile(file, JSON.stringify(mod));
  await NodeFSP.truncate(file, 4 * 1024 * 1024 + 1);
  await expect(store.importFile()).rejects.toThrow("Invalid mod file");
  const added = `diff --git a/apps/web/src/Note.tsx b/apps/web/src/Note.tsx
new file mode 100644
index 0000000..0123456
--- /dev/null
+++ b/apps/web/src/Note.tsx
@@ -0,0 +1 @@
+export const Note = () => null;
`;
  await NodeFSP.writeFile(file, JSON.stringify({ ...mod, patch: patch + added }));
  expect((await store.importFile())?.patch).toEqual(patch + added);
});

it("rejects linked files on import and export", async () => {
  await using tmp = await temp();
  const team = NodePath.join(tmp.path, "team");
  const outside = NodePath.join(tmp.path, "outside");
  const linked = NodePath.join(team, "link.t3mod.json");
  await NodeFSP.mkdir(team);
  await NodeFSP.mkdir(outside);
  const store = createSourceModStore({
    open: async () => linked,
    save: async () => linked,
  });
  const target = NodePath.join(outside, "mod.json");
  await NodeFSP.writeFile(target, JSON.stringify(mod));
  await NodeFSP.symlink(target, linked);
  await expect(store.importFile()).rejects.toThrow();
  await expect(store.exportFile({ ...mod, name: "Other" })).rejects.toThrow();
  expect(await NodeFSP.readFile(target, "utf8")).toEqual(JSON.stringify(mod));
  expect(await NodeFSP.readdir(outside)).toEqual(["mod.json"]);
});
