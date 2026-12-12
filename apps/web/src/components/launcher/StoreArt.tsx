import { OpenAppIcon } from "./openAppIcons";
import { openApps } from "./openApps";
import { AppMark, type ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { BoxesIcon, PencilLineIcon } from "lucide-react";
import { artcraftIcons } from "./icons";
import { cn } from "~/lib/utils";
import t3Icon from "../../../../../assets/prod/t3-black-web-icon-192x192.png";
import featuredArt from "./featured.svg";
import gridArt from "./grid.svg";
import guidesArt from "./guides.svg";
import frameArt from "./frame.svg";
import styles from "./launcher-art.module.css";

export function AppTile({
  app,
  small = false,
}: {
  readonly app: ArtcraftApp | ShellAppEntry;
  readonly small?: boolean;
}) {
  if ("appId" in app) return <AppMark entry={app} size={small ? 22 : 44} />;
  // T3 Tools, Inc. reserves its app icon. Keep it in the private preview only (TRADEMARK.md).
  const previewT3 = app.id === "t3" && import.meta.env.VITE_AGENT_NATIVE_LAUNCHER === "1";
  if (!previewT3 && (app.id === "t3" || openApps.some((item) => item.id === app.id)))
    return <OpenAppIcon id={app.id} small={small} />;
  const image = previewT3 ? t3Icon : artcraftIcons[app.id];
  return image ? (
    <img
      alt=""
      src={image}
      className={cn("shrink-0 object-contain", small ? "size-[22px]" : "size-11")}
    />
  ) : (
    <span
      className={cn(
        "grid shrink-0 place-items-center text-white shadow-xs",
        app.id === "excalidraw" ? styles.sketchIcon : styles.editorIcon,
        small ? "size-[22px] rounded-md" : "size-11 rounded-xl",
      )}
    >
      {app.id === "excalidraw" ? (
        <PencilLineIcon className={small ? "size-3" : "size-6"} />
      ) : (
        <BoxesIcon className={small ? "size-3" : "size-6"} />
      )}
    </span>
  );
}

export function FeatureArt() {
  return (
    <img
      alt=""
      src={featuredArt}
      className="absolute inset-y-0 right-0 hidden h-full w-[56%] object-cover @xl:block"
    />
  );
}

export function ModArt({ id }: { readonly id: string }) {
  const art = id === "alignment-grid" ? gridArt : id === "layout-guides" ? guidesArt : frameArt;
  return <img alt="" src={art} className="w-full rounded-xl" />;
}
