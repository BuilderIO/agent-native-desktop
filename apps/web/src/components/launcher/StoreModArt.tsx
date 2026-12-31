import storeModOrder from "../../../../../agent-native/upstream/packages/mods/desktop/store/store-mod-order.json";
import { ModPreviewArt } from "../onboarding/ModPreviewArt";
import { modScreenshots } from "./ModScreenshot";
import { modImages, modVideo } from "./ModArtwork";
import { ScreenshotGallery } from "./StoreGallery";

export const guestCrops = new Set([
  ...storeModOrder.byApp.t3.filter((id) => storeModOrder.featured.includes(id)),
  "agent-inbox",
]);

export function StoreModArt({
  modId,
  name,
  detail = false,
}: {
  modId: string;
  name: string;
  detail?: boolean;
}) {
  const curated = modImages(modId);
  const images = curated.length ? curated : modScreenshots(modId);
  const src = images[0];
  if (!src && detail) return null;
  if (!src)
    return (
      <ModPreviewArt modId={modId} className="aspect-[16/10] h-auto max-w-xl rounded-xl border" />
    );
  if (detail) return <ScreenshotGallery video={modVideo(modId)} name={name} images={images} />;
  return <img src={src} alt="" className="h-32 w-full rounded-xl object-contain" />;
}
