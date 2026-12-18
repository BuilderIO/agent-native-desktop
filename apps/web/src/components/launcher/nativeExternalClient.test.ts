// @effect-diagnostics nodeBuiltinImport:off -- Resolve the Electron manifest outside the web project.
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { nativeExternalListing } from "./nativeExternalClient";

const source = vi.hoisted(() => vi.fn());
vi.mock("./sourceClient", () => ({ source }));
// Reading the installer manifest must not trigger an Electron download on web runners.
vi.mock("../../../../desktop/src/electron/GhosttyHud.ts", () => ({ createGhosttyHud: vi.fn() }));

it("matches the Ghostty listing and its mod IDs to the desktop installer", async () => {
  const path = NodePath.resolve(
    import.meta.dirname,
    "../../../../desktop/src/electron/NativeExternalApp.ts",
  );
  const { NATIVE_EXTERNAL_APP_MANIFESTS: manifests } = (await import(/* @vite-ignore */ path)) as {
    NATIVE_EXTERNAL_APP_MANIFESTS: Record<
      string,
      {
        id: string;
        name: string;
        version: string;
        sourceUrl: string;
        mods: { id: string }[];
      }
    >;
  };
  const manifest = manifests.ghostty;
  if (!manifest) throw new Error(`Missing native installer for Ghostty`);
  const listing = nativeExternalListing("ghostty");
  expect(listing).toMatchObject({
    id: manifest.id,
    name: manifest.name,
    source: manifest.sourceUrl,
    version: manifest.version,
  });
  expect(listing?.mods.map(({ id }) => id).sort()).toEqual(
    manifest.mods.map(({ id }) => id).sort(),
  );
});
