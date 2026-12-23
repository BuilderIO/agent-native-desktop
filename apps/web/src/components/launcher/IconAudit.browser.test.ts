import { editorSourceSpecs } from "@agent-native/shell/editorSources";
import { guestModListings, nativeToolListings } from "@t3tools/shared/storeModListings";
import { desktopSourcePackages, t3Artwork } from "@agent-native/shell/sourcePackages";
import { nativeExternalCatalog, nativeExternalDiscoveryMods } from "./nativeExternalClient";
import { localWebModListings } from "./developerToolsCatalog";
import { nativeDetailListings } from "./nativeDetailListings";
import { storeStarterMods } from "../mods/modState";
import { modIcon, catalogModIcon } from "./ModArtwork";
import { sidebarListing } from "./SidebarModCard";
import { it, expect } from "vite-plus/test";
import { editorRecommendations } from "./EditorRecommendations";

it("decodes distinct artwork for every Store mod, including editor recommendations", async () => {
  const ids = new Set([
    ...desktopSourcePackages.map(({ manifest }) => manifest.id),
    ...t3Artwork.values(),
    ...Object.keys(guestModListings),
    "appflowy:assistant",
    "mailspring:keyboard-palette",
    "mailspring:local-agents",
    "mailspring:mailspring-smart-followups",
    "mailspring:split-inbox",
    "mailspring:check-recipients",
    ...nativeExternalCatalog.flatMap((app) =>
      nativeExternalDiscoveryMods(app.id).map((mod) => app.id + ":" + mod.id),
    ),
    ...[...localWebModListings, ...nativeDetailListings, ...nativeToolListings].map(
      (m) => m.appId + ":" + m.id,
    ),
    ...storeStarterMods.map((m) => m.id),
    ...editorSourceSpecs.flatMap((spec) =>
      [
        spec.reviewedPatchSha256,
        ...(spec.additionalReviewedPatches ?? []).map((p) => p.sha256),
      ].flatMap((sha) =>
        sha
          ? [
              sidebarListing({
                id: spec.id + ":" + sha,
                appId: spec.id,
                name: "test",
                description: "test",
                installed: false,
                canUndo: false,
                phase: "idle",
              }).promoId,
            ]
          : [],
      ),
    ),
    ...["figcraft", "photocraft"].flatMap((app) =>
      editorRecommendations(app).map(({ mod }) => app + ":" + mod.id),
    ),
    "t3:independent-theme",
  ]);
  for (const id of ids) expect(catalogModIcon(id), id).toBeTruthy();
  const examples = ["community:one", "community:two", "figcraft:custom-source", "figcraft:styles"];
  const sources = Object.fromEntries([...ids, ...examples].map((id) => [id, modIcon(id)]));
  expect(modIcon("community:one")).toBe(sources["community:one"]);
  await checkArtwork(sources);
});

// Also cover packaged assets for platforms and offers absent on this host.
it("does not reuse artwork across bundled mod assets", async () => {
  const sources = import.meta.glob<string>(
    ["./mod-promo/*.svg", "../../../../../agent-native/upstream/mods/*/*/assets/icon.svg"],
    { eager: true, query: "?url", import: "default" },
  );

  await checkArtwork(sources);
});

async function checkArtwork(sources: Record<string, string>) {
  const pixels = new Map<string, string>();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 44;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const blank = canvas.toDataURL();
  for (const [id, src] of Object.entries(sources)) {
    const img = new Image();
    img.src = src;
    await img.decode();
    context.clearRect(0, 0, 44, 44);
    context.drawImage(img, 0, 0, 44, 44);
    const key = canvas.toDataURL();
    expect(key, id).not.toBe(blank);
    expect(pixels.get(key), id).toBeUndefined();
    pixels.set(key, id);
  }
}
