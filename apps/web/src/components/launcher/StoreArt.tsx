import { hasOpenAppIcon, OpenAppIcon } from "./openAppIcons";
import { WorkspaceIcon } from "./WorkspaceIcon";
import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { BoxesIcon, ClapperboardIcon } from "lucide-react";
import { artcraftIcons } from "./icons";
import { cn } from "~/lib/utils";
import markmapPreview from "./previews/markmap.png";
import opencutPreview from "./previews/opencut.png";
import photoArt from "./featured-photocraft.webp";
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
  if ("appId" in app) return <WorkspaceIcon entry={app} small={small} />;
  const image = artcraftIcons[app.id];
  if (!image && hasOpenAppIcon(app.id)) return <OpenAppIcon id={app.id} small={small} />;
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
        styles.editorIcon,
        small ? "size-[22px] rounded-md" : "size-11 rounded-xl",
      )}
    >
      {app.id === "hyperframes" ? (
        <ClapperboardIcon className={small ? "size-3" : "size-6"} />
      ) : (
        <BoxesIcon className={small ? "size-3" : "size-6"} />
      )}
    </span>
  );
}

const previews = new Map([
  ["markmap", markmapPreview],
  ["opencut", opencutPreview],
]);

export function AppPreview({ app }: { readonly app: ArtcraftApp }) {
  const src = previews.get(app.id);
  return src ? <img alt="" src={src} className="w-full max-w-2xl rounded-xl border" /> : null;
}

export function FeatureArt({ photo }: { readonly photo: boolean }) {
  return (
    <img
      alt=""
      src={photo ? photoArt : featuredArt}
      className="absolute inset-0 size-full object-cover object-left"
    />
  );
}

export function ModArt({ id }: { readonly id: string }) {
  const art = id === "alignment-grid" ? gridArt : id === "layout-guides" ? guidesArt : frameArt;
  return <img alt="" src={art} className="w-full rounded-xl" />;
}
