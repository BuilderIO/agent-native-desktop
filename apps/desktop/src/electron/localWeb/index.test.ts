// oxlint-disable effecttsgo/node-builtin-import -- Drives the Memos edit steps against a disposable launcher folder.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { createLocalWebApp } from "../LocalWebApp.ts";
import { createLocalWebApps, isLocalWebEditAction } from "./index.ts";
import { memos } from "./memos.ts";

const join = NodePath.join;
const temp = () => NodeFSP.mkdtempDisposable(join(NodeOS.tmpdir(), "local web "));

interface Reply {
  workspace?: string;
  patch?: string;
  draftDigest?: string;
  applied?: boolean;
  localWebEdit?: { changed: boolean; canUndo: boolean; hasSaved: boolean };
}

function memosApps(root: string) {
  const apps = createLocalWebApps((id) => join(root, id));
  const step = (action: string, workspace?: string, reviewedPatch?: string) =>
    apps.edit(action, "memos", { workspace, reviewedPatch }) as Promise<Reply>;
  const mods = async () => {
    const reply = await apps.handle("localWebMods", "memos");
    return "localWebMods" in reply ? reply.localWebMods : [];
  };
  return { step, mods };
}

it("changes Memos from a prompt, keeps it, and undoes it through the shared source steps", async () => {
  await using root = await temp();
  const { step, mods } = memosApps(root.path);

  const { workspace = "" } = await step("localWebEditWorkspace");
  expect(workspace).toBe(join(root.path, "local-web-edit", "memos", "workspace"));
  expect(await NodeFSP.readFile(join(workspace, "AGENTS.md"), "utf8")).toContain(
    "Memos is a note app",
  );

  expect(await step("sourceDraft", workspace)).toEqual({ draftDigest: "" });
  await NodeFSP.writeFile(join(workspace, "mod.css"), "textarea{font-size:1.2em}");
  const { patch = "" } = await step("editorReview", workspace);
  const { draftDigest } = await step("sourceDraft", workspace);
  expect(draftDigest).toBe(NodeCrypto.hash("sha256", patch));

  await expect(step("sourceDraft", join(root.path, "elsewhere"))).rejects.toThrow(
    "Source workspace unavailable.",
  );
  await expect(step("editorApplyDraft", workspace)).rejects.toThrow("Review the changes");

  expect(await step("editorApplyDraft", workspace, patch)).toEqual({ applied: true });
  const slot = join(root.path, "memos", "custom", "mod.css");
  expect(await NodeFSP.readFile(slot, "utf8")).toBe("textarea{font-size:1.2em}");
  expect((await mods()).find((mod) => mod.id === "custom")).toMatchObject({ enabled: true });
  expect(await step("sourceDraft", workspace)).toEqual({ draftDigest: "" });

  // Quit and reopen: nothing lives in memory, so a fresh runner sees the same saved change.
  const reopened = memosApps(root.path);
  expect((await reopened.mods()).find((mod) => mod.id === "custom")).toMatchObject({
    enabled: true,
  });
  expect(await reopened.step("localWebEditStatus")).toEqual({
    localWebEdit: { changed: false, canUndo: true, hasSaved: true },
  });

  await step("editorRollback");
  await expect(NodeFSP.readFile(slot, "utf8")).rejects.toThrow();
  expect((await mods()).map((mod) => mod.id)).toEqual(["carry-unfinished", "split-headings"]);
});

it("answers the edit steps only for local web apps", () => {
  expect(isLocalWebEditAction("memos", "editorApplyDraft")).toBe(true);
  expect(isLocalWebEditAction("memos", "sourceDraft")).toBe(true);
  expect(isLocalWebEditAction("memos", "editorSave")).toBe(false);
  expect(isLocalWebEditAction("figcraft", "editorApplyDraft")).toBe(false);
  expect(isLocalWebEditAction(undefined, "sourceDraft")).toBe(false);
});

it("ignores retired starter mods from older local app profiles", async () => {
  await using root = await temp();
  const apps = createLocalWebApps((id) => join(root.path, id));
  for (const [id, enabled] of [
    ["code-server", ["focus-workbench", "modern-workbench"]],
    ["open-webui", ["prompt-starters", "answer-style"]],
  ] as const) {
    await NodeFSP.mkdir(join(root.path, id));
    await NodeFSP.writeFile(join(root.path, id, "mods.json"), JSON.stringify(enabled));
  }

  expect(await apps.handle("localWebMods", "code-server")).toEqual({
    localWebMods: [
      expect.objectContaining({ id: "ask-selection", enabled: false }),
      expect.objectContaining({ id: "route-comments", enabled: false }),
      expect.objectContaining({ id: "modern-workbench", enabled: true }),
      expect.objectContaining({ id: "vertical-tabs", enabled: false }),
    ],
  });
  expect(await apps.handle("localWebMods", "open-webui")).toEqual({
    localWebMods: [
      expect.objectContaining({ id: "compare-answers", enabled: false }),
      expect.objectContaining({ id: "collect-code", enabled: false }),
    ],
  });
});

it("ignores a script in a style-only app's changes when it starts", async () => {
  await using root = await temp();
  const base = join(root.path, "memos");
  await NodeFSP.mkdir(join(base, "custom"), { recursive: true });
  await NodeFSP.writeFile(join(base, "custom", "mod.js"), "alert(1)");
  const open = createLocalWebApp(base, memos);
  const styled = createLocalWebApp(base, { ...memos, stylesOnly: true });
  expect((await open.mods()).map((mod) => mod.id)).toContain("custom");
  expect((await styled.mods()).map((mod) => mod.id)).not.toContain("custom");
  await NodeFSP.writeFile(join(base, "custom", "mod.css"), "a{}");
  expect((await styled.mods()).map((mod) => mod.id)).toContain("custom");
});

it("persists both Memos choices independently across launches", async () => {
  await using root = await temp();
  const apps = createLocalWebApps((id) => join(root.path, id));
  for (const [id, on, expected] of [
    ["carry-unfinished", true, ["carry-unfinished"]],
    ["split-headings", true, ["carry-unfinished", "split-headings"]],
    ["carry-unfinished", false, ["split-headings"]],
    ["split-headings", false, []],
  ] as const) {
    await apps.handle("localWebSetMod", "memos", id, on);
    expect(
      (await memosApps(root.path).mods()).filter((mod) => mod.enabled).map((mod) => mod.id),
    ).toEqual(expected);
  }
});

it.each([
  ["svgedit", "select-matching-paint", "merge-shades"],
  ["graphviz", "trace-branch", "shortest-route"],
  ["jsoncrack", "create-patch", "find-outliers"],
] as const)(
  "persists %s mod choices independently across A/B/both/neither",
  async (appId, a, b) => {
    await using root = await temp();
    const apps = createLocalWebApps((id) => join(root.path, id));
    const enabledOf = async () => {
      const fresh = createLocalWebApps((id) => join(root.path, id));
      const reply = await fresh.handle("localWebMods", appId);
      return ("localWebMods" in reply ? reply.localWebMods : [])
        .filter((mod) => mod.enabled)
        .map((mod) => mod.id);
    };
    expect(await enabledOf()).toEqual([]);
    await apps.handle("localWebSetMod", appId, a, true);
    expect(await enabledOf()).toEqual([a]);
    await apps.handle("localWebSetMod", appId, b, true);
    expect(await enabledOf()).toEqual([a, b]);
    await apps.handle("localWebSetMod", appId, a, false);
    expect(await enabledOf()).toEqual([b]);
    await apps.handle("localWebSetMod", appId, b, false);
    expect(await enabledOf()).toEqual([]);
  },
);
