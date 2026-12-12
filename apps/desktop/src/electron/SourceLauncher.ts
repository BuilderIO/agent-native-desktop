// @effect-diagnostics nodeBuiltinImport:off -- managed editions live inside this launcher's isolated desktop profile.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { createT3Updates } from "./T3Updates.ts";
import { createT3Host, version } from "./T3Host.ts";
import { createT3View } from "./T3View.ts";
import { createSourceEditions } from "./SourceEditions.ts";
import { createModCatalog } from "./ModCatalog.ts";
import { createSourceModStore, validate, type SourceMod } from "./SourceModStore.ts";
import { installT3Shortcut, listenForT3Shortcut } from "./T3Shortcut.ts";
import * as Schema from "effect/Schema";

const appGuide = `# Local app

Build the user's app locally with Agent Native by default. For a new project, create a
standalone app in a subfolder here using https://agent-native.com/docs/getting-started.
Reuse the existing project on later requests. Implement the main workflow as reusable
actions that the UI and agent can both call.

Run the app locally, verify the main workflow and show the user the local preview.
Keep the project private. Do not publish, push or deploy it.
`;

const text = Schema.String.check(Schema.isMaxLength(4194304));
export const sourceRequest = Schema.Struct({
  action: Schema.Literals([
    "updates",
    "create",
    "open",
    "close",
    "prepare",
    "status",
    "review",
    "preview",
    "save",
    "discard",
    "rollback",
    "apply",
    "submit",
    "sync",
    "export",
    "import",
    "pop",
    "shortcut",
    "catalog",
    "bounds",
  ]),
  frequency: Schema.optional(Schema.Literals(["weekly", "daily", "manual", "now"])),
  reviewedPatch: Schema.optional(text),
  rect: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        x: Schema.Finite,
        y: Schema.Finite,
        width: Schema.Finite,
        height: Schema.Finite,
      }),
    ),
  ),
  mod: Schema.optional(
    Schema.Struct({
      version: Schema.Literal(1),
      app: Schema.Literal("t3"),
      base: Schema.String,
      name: Schema.String,
      instructions: text,
      patch: text,
    }),
  ),
});
export function createSourceLauncher(root: string) {
  const updates = createT3Updates(NodePath.join(root, "t3-host"));
  const host = createT3Host(NodePath.join(root, "t3-host"));
  const editions = createSourceEditions(NodePath.join(root, "t3-source"));
  const store = createSourceModStore();
  const team = createModCatalog();
  let reviewed: SourceMod[] = [];
  let view: ReturnType<typeof createT3View> | undefined;
  let previewing = false;
  let loaded = false;
  let busy = false;
  let closeRequested = false;
  async function close() {
    loaded = false;
    view?.dispose();
    view = undefined;
    previewing = false;
    await host.stop();
  }
  async function load(path?: string) {
    if (closeRequested) return;
    view ??= createT3View();
    loaded = false;
    try {
      const url = await host.open(path);
      if (closeRequested) return;
      await view.load(url);
      loaded = true;
    } catch (error) {
      await host.stop();
      throw error;
    }
  }
  async function production() {
    await load(await editions.current());
    previewing = false;
  }
  async function details() {
    return { ...(await editions.status()), previewing };
  }
  function catalog() {
    const mods = store.list();
    const seen = new Set(mods.map((item) => item.patch));
    for (const item of reviewed) {
      if (item.base === mods[0]!.base && !seen.has(item.patch)) {
        mods.push(item);
        seen.add(item.patch);
      }
    }
    return { mods };
  }
  function requireMod(mod: SourceMod | undefined) {
    if (!mod || mod.base !== "38bf07b48706076ac2138b0cb508312acc2feb15")
      throw new Error("This mod targets another version of T3 Code.");
    return validate(mod);
  }
  async function handle(
    { action, rect, mod, reviewedPatch, frequency }: typeof sourceRequest.Type,
    owner?: Electron.WebContents,
  ) {
    if (action === "bounds") {
      if (owner) view?.bounds(owner, rect ?? null);
      return {};
    }
    if (action === "updates") {
      const result =
        frequency === "now"
          ? await updates.check()
          : frequency
            ? await updates.setSchedule(frequency)
            : await updates.status();
      return { ...result, version };
    }
    if (action === "status") return details();
    if (action === "catalog") return catalog();
    if (busy && action === "close") {
      closeRequested = true;
      view?.dispose();
      view = undefined;
      return {};
    }
    if (busy) throw new Error("Another T3 Code operation is in progress.");
    busy = true;
    try {
      switch (action) {
        case "create": {
          const apps = NodePath.join(root, "projects");
          await NodeFSP.mkdir(apps, { recursive: true, mode: 0o700 });
          const workspace = await NodeFSP.mkdtemp(NodePath.join(apps, "app-"));
          await NodeFSP.writeFile(NodePath.join(workspace, "AGENTS.md"), appGuide, { flag: "wx" });
          await NodeFSP.writeFile(NodePath.join(workspace, "CLAUDE.md"), "@AGENTS.md\n", {
            flag: "wx",
          });
          return { workspace };
        }
        case "open":
          await production();
          updates.onOpen();
          return { version };
        case "close":
          await close();
          return {};
        case "prepare":
          return { workspace: await editions.prepare() };
        case "review":
          return { patch: await editions.diff(), savedPatch: await editions.latestDiff() };
        case "apply": {
          const item = requireMod(mod);
          await editions.prepare();
          if (previewing) await production();
          await editions.apply(item.patch);
          return { patch: await editions.diff() };
        }
        case "preview": {
          if (!reviewedPatch) throw new Error("Review the changes before building.");
          if (previewing) await production();
          const candidate = await editions.preview(reviewedPatch);
          try {
            await load(candidate);
            previewing = true;
          } catch (error) {
            await production();
            throw error;
          }
          break;
        }
        case "save":
          if (!previewing) throw new Error("Preview this change before saving.");
          await editions.save();
          await production();
          break;
        case "rollback":
          await editions.rollback();
          await production();
          break;
        case "discard":
          await editions.discard();
          if (previewing) await production();
          break;
        case "pop":
          view?.popOut();
          break;
        case "shortcut":
          return { path: await installT3Shortcut() };
        case "sync":
          reviewed = await team.list();
          return catalog();
        case "submit": {
          const item = requireMod(mod);
          if (item.patch !== (await editions.latestDiff()))
            throw new Error("The saved mod changed. Open Share mod again.");
          return { location: await team.submit(item) };
        }
        case "export":
          await store.exportFile(requireMod(mod));
          return {};
        case "import":
          return { item: await store.importFile() };
      }
      return details();
    } finally {
      try {
        if (closeRequested) await close();
      } finally {
        closeRequested = false;
        busy = false;
      }
    }
  }
  const unsubscribe = listenForT3Shortcut(() => {
    if (busy) return;
    if (view && loaded) {
      view.popOut();
      return;
    }
    void handle({ action: "open" })
      .then(() => view?.popOut())
      .catch(() => {
        void import("electron").then(({ dialog }) =>
          dialog.showErrorBox("T3 Code", "Could not open standalone T3 Code."),
        );
      });
  });
  return {
    handle,
    async dispose() {
      unsubscribe();
      closeRequested = true;
      await close();
    },
  };
}
