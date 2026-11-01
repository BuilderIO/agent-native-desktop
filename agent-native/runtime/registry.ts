import {
  desktopManifest,
  parseNativeManifest,
  type NativeManifest,
} from "@agent-native/native/server";
import type { TrustedDeclarationSource } from "./core.ts";

export type CompiledNativeApp = Readonly<{ id: string; name: string; manifest: NativeManifest }>;
// Only host build inputs call this constructor; downloaded catalogs and renderer input do not.
export function createCompiledAppRegistry(apps: readonly CompiledNativeApp[]) {
  const ids = new Set<string>();
  const entries = apps.map((app) => {
    if (!app.id.trim() || !app.name.trim() || ids.has(app.id))
      throw new Error("Invalid compiled native app");
    ids.add(app.id);
    return {
      id: app.id,
      name: app.name,
      manifest: desktopManifest(parseNativeManifest(app.manifest), true),
    };
  });
  const declarations: TrustedDeclarationSource = {
    async read() {
      return {
        status: "ok",
        value: entries.map((app) => ({ id: app.id, uses: [...app.manifest.uses] })),
      };
    },
  };
  return {
    declarations,
    nativeApps: { list: async () => structuredClone(entries) },
  };
}
