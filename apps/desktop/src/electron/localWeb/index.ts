import type { LocalWebId } from "@t3tools/shared/localWebApps";
import {
  createLocalWebApp,
  installLocalWebRuntime,
  type LocalWebAppOptions,
} from "../LocalWebApp.ts";
import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { comfyui } from "./comfyui.ts";
import { memos } from "./memos.ts";
import { openWebui } from "./openWebui.ts";

// One line per app. A manifest is all a new local web app needs.
const localWebManifests: readonly LocalWebManifest[] = [memos, openWebui, comfyui];

export type LocalWebAction = "localWebMods" | "localWebSetMod" | "localWebRemove";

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
