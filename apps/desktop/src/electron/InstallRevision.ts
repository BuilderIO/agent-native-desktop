import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { runtimeMods } from "@agent-native/shell/runtimeMods";
import { localWebModListings } from "@t3tools/shared/storeModListings";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Digest of pinned builds, outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import { APPFLOWY_RELEASE } from "./AppFlowyApp.ts";
import { BLENDER_RELEASE } from "./BlenderApp.ts";
import { DBEAVER_RELEASE } from "./DBeaverApp.ts";
import { localWebRelease } from "./localWeb/index.ts";
import { MAILSPRING_RELEASE } from "./MailspringApp.ts";
import { isNativeExternalAppId, NATIVE_EXTERNAL_APP_MANIFESTS } from "./NativeExternalApp.ts";

const releases: Readonly<Record<string, object>> = {
  appflowy: APPFLOWY_RELEASE,
  blender: BLENDER_RELEASE,
  dbeaver: DBEAVER_RELEASE,
  mailspring: MAILSPRING_RELEASE,
};

const nativeApp = (id: string) =>
  isNativeExternalAppId(id) ? NATIVE_EXTERNAL_APP_MANIFESTS[id] : undefined;

/** Mods that ship inside this build. A reviewed mod has a patch of its own instead. */
function builtInMod(appId: string, modId: string) {
  return (
    Object.values(runtimeMods).find((mod) => mod.id === modId && mod.supports(appId)) ??
    nativeApp(appId)?.mods?.find((mod) => mod.id === modId) ??
    localWebModListings.find((mod) => mod.appId === appId && mod.id === modId)
  );
}

/**
 * Names exactly what a Get of this app, or of this mod in it, would install: the pinned build
 * with its digests and the mod's patch. Undefined when either is unknown here.
 */
export function installRevision(
  appId: string,
  modId: string | undefined,
  { patchDigest, t3Base }: { patchDigest?: string | undefined; t3Base?: string | undefined } = {},
) {
  const app = [
    artcraftCatalog.find((entry) => entry.id === appId)?.web,
    editorSourceById(appId),
    nativeApp(appId),
    localWebRelease(appId),
    releases[appId],
    appId === "t3" ? t3Base : undefined,
  ].filter((pin) => pin !== undefined);
  const mod = modId === undefined ? null : (patchDigest ?? builtInMod(appId, modId));
  if (!app.length || mod === undefined) return;
  return NodeCrypto.hash("sha256", JSON.stringify([appId, app, modId ?? null, mod]));
}
