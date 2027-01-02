import catalog from "../../../../../agent-native/upstream/packages/mods/desktop/store/app-gallery.json";
import rscodeDark from "./gallery/rscode-1.webp";
import rscodeLight from "./gallery/rscode-2.webp";
import type { StoreClip } from "./StoreVideo";

type Credit = { text: string; href?: string; license?: { name: string; href: string } };
const media = import.meta.glob<string>(
  "../../../../../agent-native/upstream/packages/docs/public/store-preview/**/*.{mp4,webp,png,jpg}",
  { eager: true, query: "?url", import: "default" },
);
const localScreenshots = new Map([
  ["/store-preview/apps/rscode.webp", rscodeDark],
  ["/store-preview/apps/rscode-2.webp", rscodeLight],
]);
function bundledAsset(url: string) {
  const path = url.split("?")[0] ?? url;
  return (
    localScreenshots.get(path) ??
    media["../../../../../agent-native/upstream/packages/docs/public" + path]
  );
}
export type AppSlide = {
  src: string;
  alt: string;
  width?: number;
  height?: number;
  clip?: StoreClip & { note?: string };
  credits?: Credit[];
  notes?: string[];
  optionalMod?: string;
};

function assetUrl(url: string) {
  return bundledAsset(url) ?? new URL(url, "https://www.agent-native.com").href;
}

const appGalleries = new Map<string, AppSlide[]>();
const galleries: Record<string, AppSlide[]> = catalog;
for (const [id, slides] of Object.entries(galleries)) {
  const key = id === "mail" ? "mail-2" : id === "calendar" ? "calendar-2" : id;
  appGalleries.set(
    key,
    slides.flatMap((slide, i) => {
      const { clip } = slide;
      if (i === 0 && clip && !bundledAsset(clip.src)) return [];
      return [
        {
          ...slide,
          src: assetUrl(slide.src),
          ...(clip && { clip: { ...clip, src: assetUrl(clip.src) } }),
        },
      ];
    }),
  );
}

export function appSlides(id: string) {
  return appGalleries.get(id);
}

export function appPromo(id: string) {
  const first = appSlides(id)?.[0];
  if (!first?.clip || first.clip.src.startsWith("https://www.agent-native.com/")) return;
  return { ...first.clip, poster: first.src, alt: first.alt, credits: first.credits ?? [] };
}
