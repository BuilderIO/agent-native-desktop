// oxlint-disable effecttsgo/node-builtin-import -- The edit store sits beside the app folders, so its path is built from the launcher root.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";
import { isLocalWebId, isStaticEditor, type LocalWebId } from "@t3tools/shared/localWebApps";
import { createAppTab } from "../AppTab.ts";
import type { GetStage } from "../BackgroundGet.ts";
import { createImmichApp } from "../ImmichApp.ts";
import { immichCompose, installImmich } from "../ImmichRuntime.ts";
import {
  createLocalWebApp,
  installLocalWebRuntime,
  type LocalWebAppOptions,
} from "../LocalWebApp.ts";
import { createLocalWebEdit } from "../LocalWebEdit.ts";
import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { codeServer } from "./codeServer.ts";
import { comfyui } from "./comfyui.ts";
import { dbgate } from "./dbgate.ts";
import { graphviz } from "./graphviz.ts";
import { jsoncrack } from "./jsoncrack.ts";
import { memos } from "./memos.ts";
import { openclaw } from "./openclaw.ts";
import { openWebui } from "./openWebui.ts";
import { staticEditors } from "./staticEditors.ts";
import { createStaticEditor, installStaticEditor } from "./staticRuntime.ts";
import { svgedit } from "./svgedit.ts";
import { syncthing } from "./syncthing.ts";

// One line per app. A manifest is all a new local web app needs.
const localWebManifests: readonly LocalWebManifest[] = [
  memos,
  codeServer,
  syncthing,
  openclaw,
  openWebui,
  comfyui,
  svgedit,
  graphviz,
  jsoncrack,
  dbgate,
];

/** The pinned release a Get of this app installs. */
export function localWebRelease(id: string) {
  // The images are pinned in the compose file. The library name does not matter here.
  if (id === "immich") return immichCompose("an-immich-" + "0".repeat(32));
  return (
    localWebManifests.find((manifest) => manifest.id === id) ??
    staticEditors.find((editor) => editor.id === id)
  );
}

// A local web app answers the same review and apply steps as every source-edited app, so the
// app's own chat and the agent's apply tool reach it without a second path.
const editActions = new Set([
  "localWebEditWorkspace",
  "localWebEditStatus",
  "sourceDraft",
  "editorReview",
  "editorApplyDraft",
  "editorDiscard",
  "editorRollback",
]);

export type LocalWebAction =
  | "localWebMods"
  | "localWebSetMod"
  | "localWebRemove"
  | "localWebHealth";

export const isLocalWebEditAction = (id: string | undefined, action: string) =>
  isLocalWebId(id) && id !== "immich" && !isStaticEditor(id) && editActions.has(action);

export function createLocalWebApps(
  root: (id: string) => string,
  options?: Partial<Record<LocalWebId, LocalWebAppOptions>>,
  immichOptions?: { modsRoot: string | undefined },
) {
  const apps = new Map(
    localWebManifests.map((manifest) => [
      manifest.id,
      createLocalWebApp(root(manifest.id), manifest, options?.[manifest.id]),
    ]),
  );
  for (const editor of staticEditors) {
    apps.set(editor.id, createStaticEditor(editor, root(editor.id)));
  }
  const immich = immichOptions && createImmichApp(root("immich"), immichOptions);
  if (immich) apps.set(immich.id, { ...immich, tab: createAppTab(immich) });
  // Assistant changes sit beside the app folders, never inside one next to the app's notes.
  const edits = new Map(
    localWebManifests.map((manifest) => {
      const base = root(manifest.id);
      return [
        manifest.id,
        createLocalWebEdit({
          name: manifest.name,
          slot: NodePath.join(base, "custom"),
          store: NodePath.join(NodePath.dirname(base), "local-web-edit", manifest.id),
          hint: manifest.promptHint,
          stylesOnly: manifest.stylesOnly,
          setCustom: (enabled) => apps.get(manifest.id)!.setMod("custom", enabled),
        }),
      ] as const;
    }),
  );
  const app = (id: string | undefined) => {
    const found = id === undefined ? undefined : apps.get(id as LocalWebId);
    if (!found) throw new Error("Unknown app.");
    return found;
  };
  return {
    tabs: new Map([...apps].map(([id, entry]) => [id, entry.tab] as const)),
    installs: new Map([
      ...localWebManifests.map(
        (manifest) =>
          [
            manifest.id,
            (
              base: string,
              signal: AbortSignal,
              beforePublish: () => void,
              report?: (stage: GetStage) => void,
            ) => installLocalWebRuntime(manifest, base, signal, beforePublish, report),
          ] as const,
      ),
      ...staticEditors.map(
        (editor) =>
          [
            editor.id,
            (base: string, signal: AbortSignal, beforePublish: () => void) =>
              installStaticEditor(editor, base, signal, beforePublish),
          ] as const,
      ),
      ...(immich ? [[immich.id, installImmich] as const] : []),
    ]),
    async edit(
      action: string,
      id: string | undefined,
      request: { workspace?: string | undefined; reviewedPatch?: string | undefined },
    ) {
      app(id);
      const edit = edits.get(id as LocalWebId)!;
      if (action === "localWebEditWorkspace") return edit.workspace();
      if (action === "localWebEditStatus") return { localWebEdit: await edit.status() };
      if (action === "editorDiscard") return { localWebEdit: await edit.discard() };
      if (action === "editorRollback") return { localWebEdit: await edit.rollback() };
      if (request.workspace !== edit.workspacePath)
        throw new Error("Source workspace unavailable.");
      if (action === "editorApplyDraft") {
        if (!request.reviewedPatch) throw new Error("Review the changes before building.");
        await edit.apply(request.reviewedPatch);
        return { applied: true };
      }
      const patch = await edit.diff();
      if (action === "editorReview") return { patch };
      return { draftDigest: patch ? NodeCrypto.hash("sha256", patch) : "" };
    },
    async handle(
      action: LocalWebAction,
      id: string | undefined,
      modId?: string,
      enabled?: boolean,
    ) {
      const entry = app(id);
      if (action === "localWebRemove") {
        await entry.tab.remove();
        return {};
      }
      if (action === "localWebHealth") return { localWebHealth: await entry.tab.health() };
      if (action === "localWebSetMod") {
        if (!modId) throw new Error("Choose a mod.");
        await entry.setMod(modId, enabled === true);
      }
      return { localWebMods: await entry.mods() };
    },
  };
}
