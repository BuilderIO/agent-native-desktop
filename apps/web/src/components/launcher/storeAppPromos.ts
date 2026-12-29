import promos from "../../../../../agent-native/upstream/store-promos.json";
import type { StoreClip } from "./StoreVideo";

type Credit = { text: string; href?: string; license?: { name: string; href: string } };
type AppPromo = StoreClip & {
  poster: string;
  alt: string;
  credits: Credit[];
  note?: string;
};

const media = import.meta.glob<string>(
  "../../../../../agent-native/upstream/packages/docs/public/store-preview/**/*.{mp4,webp,png,jpg}",
  { eager: true, query: "?url", import: "default" },
);
function bundled(url: string) {
  const path = url.split("?")[0];
  const asset = media["../../../../../agent-native/upstream/packages/docs/public" + path];
  if (!asset) throw new Error(`Missing Store promo asset: ${path}`);
  return asset;
}

const clips = new Map<string, AppPromo>();
for (const [id, clip] of Object.entries(promos)) {
  clips.set(id === "mail" ? "mail-2" : id, {
    ...clip,
    src: bundled(clip.src),
    poster: bundled(clip.poster),
  });
}

export function appPromo(id: string) {
  return clips.get(id);
}
