import { ModPreviewArt } from "../onboarding/ModPreviewArt";
import { ModScreenshot, modScreenshots } from "./ModScreenshot";

export const guestCrops = new Map([
  ["simple-sidebar", { tile: "0 96 256 266", width: 1024, height: 768, before: "0 310 256 266" }],
  [
    "browser-element-picker",
    { tile: "312 375 380 90", width: 1360, height: 840, before: "888 412 405 96" },
  ],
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
  const src = modScreenshots(modId)[0];
  if (!src)
    return (
      <ModPreviewArt
        modId={modId}
        className={detail ? "h-40 rounded-xl border" : "h-32 rounded-xl"}
      />
    );
  if (detail) return <ModScreenshot id={modId} name={name} />;
  return <img src={src} alt="" className="h-32 w-full rounded-xl bg-muted object-contain" />;
}
