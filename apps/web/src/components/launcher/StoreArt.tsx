import { hasOpenAppIcon, OpenAppIcon } from "./openAppIcons";
import { WorkspaceIcon } from "./WorkspaceIcon";
import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { BoxesIcon, ClapperboardIcon, PanelsTopLeftIcon } from "lucide-react";
import { artcraftIcons } from "./icons";
import { cn } from "~/lib/utils";
import { galleryImages, StoreGallery } from "./StoreGallery";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import gridArt from "./grid.svg";
import guidesArt from "./guides.svg";
import frameArt from "./frame.svg";
import styles from "./launcher-art.module.css";

// Publisher links are for discovery only. A catalog entry always takes precedence.
export const publisherApps = [
  {
    id: "hyperframes",
    name: "HyperFrames",
    source: "https://github.com/heygen-com/hyperframes",
    url: "",
    website: "https://hyperframes.studio/studio/download",
    get category() {
      return m(msg("Video", { $context: "application category" }));
    },
    get summary() {
      return m(msg("Edit video compositions on a timeline."));
    },
  },
  {
    id: "orca",
    name: "Orca",
    source: "https://github.com/stablyai/orca",
    url: "",
    website: "https://orca.dev/download",
    get category() {
      return m(msg("Developer tools"));
    },
    get summary() {
      return m(msg("Work with agents in parallel worktrees."));
    },
  },
];
export const publisherLink = (app: ArtcraftApp) =>
  publisherApps.find((entry) => entry === app)?.website;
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
  const Icon =
    app.id === "hyperframes" ? ClapperboardIcon : app.id === "orca" ? PanelsTopLeftIcon : BoxesIcon;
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
        publisherLink(app)
          ? app.id === "orca"
            ? styles.orcaIcon
            : styles.studioIcon
          : styles.editorIcon,
        small ? "size-[22px] rounded-md" : "size-11 rounded-xl",
      )}
    >
      <Icon className={small ? "size-3" : "size-[55%]"} />
    </span>
  );
}

export function AppPreview({ app }: { readonly app: ArtcraftApp }) {
  return <StoreGallery id={app.id} name={app.name} />;
}

export function FeatureArt({ app }: { readonly app: ArtcraftApp }) {
  return <img className={styles.screen} src={galleryImages(app.id)?.[0]} alt="" />;
}

export function ModArt({ id }: { readonly id: string }) {
  const art = id === "alignment-grid" ? gridArt : id === "layout-guides" ? guidesArt : frameArt;
  return <img alt="" src={art} className="w-full rounded-xl" />;
}
