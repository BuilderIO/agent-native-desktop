// @effect-diagnostics nodeBuiltinImport:off -- The edit store sits beside the app folders, so its path is built from the launcher root.
import * as NodePath from "node:path";
import type { LocalWebId } from "@t3tools/shared/localWebApps";
import {
  createLocalWebApp,
  installLocalWebRuntime,
  type LocalWebAppOptions,
} from "../LocalWebApp.ts";
import { createLocalWebEdit } from "../LocalWebEdit.ts";
import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { codeServer } from "./codeServer.ts";
import { memos } from "./memos.ts";

// One line per app. A manifest is all a new local web app needs.
const localWebManifests: readonly LocalWebManifest[] = [memos, codeServer];

export type LocalWebEditAction =
  | "localWebEditWorkspace"
  | "localWebEditStatus"
  | "localWebEditPreview"
  | "localWebEditKeep"
  | "localWebEditDiscard"
  | "localWebEditRollback";

export type LocalWebAction =
  | "localWebMods"
  | "localWebSetMod"
  | "localWebRemove"
  | LocalWebEditAction;

export const isLocalWebEditAction = (action: string): action is LocalWebEditAction =>
  action.startsWith("localWebEdit");

export function createLocalWebApps(
  root: (id: string) => string,
  options?: Partial<Record<LocalWebId, LocalWebAppOptions>>,
) {
  const apps = new Map(
    localWebManifests.map((manifest) => [
      manifest.id,
      createLocalWebApp(root(manifest.id), manifest, options?.[manifest.id]),
    ]),
  );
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
    installs: new Map(
      localWebManifests.map(
        (manifest) =>
          [
            manifest.id,
            (base: string, signal: AbortSignal, beforePublish: () => void) =>
              installLocalWebRuntime(manifest, base, signal, beforePublish),
          ] as const,
      ),
    ),
    async handle(
      action: LocalWebAction,
      id: string | undefined,
      modId?: string,
      enabled?: boolean,
    ) {
      const entry = app(id);
      if (isLocalWebEditAction(action)) {
        const edit = edits.get(id as LocalWebId)!;
        if (action === "localWebEditWorkspace") return edit.workspace();
        const localWebEdit = await (action === "localWebEditPreview"
          ? edit.preview()
          : action === "localWebEditKeep"
            ? edit.keep()
            : action === "localWebEditDiscard"
              ? edit.discard()
              : action === "localWebEditRollback"
                ? edit.rollback()
                : edit.status());
        return { localWebEdit };
      }
      if (action === "localWebRemove") {
        await entry.tab.remove();
        return {};
      }
      if (action === "localWebSetMod") {
        if (!modId) throw new Error("Choose a mod.");
        await entry.setMod(modId, enabled === true);
      }
      return { localWebMods: await entry.mods() };
    },
  };
}
