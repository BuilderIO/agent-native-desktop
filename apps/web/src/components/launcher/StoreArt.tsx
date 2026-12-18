import { hasOpenAppIcon, OpenAppIcon } from "./openAppIcons";
import { AppMark, workspaceAppArtwork } from "@agent-native/shell";
import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { BoxesIcon, PanelsTopLeftIcon } from "lucide-react";
import brandArt from "../../../../../agent-native/brand/assets/icon-on-light.svg";
import { artcraftIcons } from "./icons";
import { cn } from "~/lib/utils";
import { galleryImages, StoreGallery } from "./StoreGallery";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import gitArt from "./previews/agent-native-git.webp";
import styles from "./launcher-art.module.css";

// Publisher links are for discovery only. A catalog entry always takes precedence.
const publisherApps = [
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

function catalogIcon(id: string, small: boolean) {
  const image = id === "dispatch" ? brandArt : (artcraftIcons[id] ?? workspaceAppArtwork(id));
  if (image)
    return (
      <img
        alt=""
        src={image}
        className={cn("shrink-0 object-contain", small ? "size-[22px]" : "size-11")}
      />
    );
  return hasOpenAppIcon(id) ? <OpenAppIcon id={id} small={small} /> : null;
}

export function modAppBadge(id: string) {
  const icon = catalogIcon(id, true);
  return (
    icon && (
      <span className={styles.appBadge} aria-hidden="true">
        {icon}
      </span>
    )
  );
}

export function AppTile({
  app,
  small = false,
}: {
  readonly app: ArtcraftApp | ShellAppEntry;
  readonly small?: boolean;
}) {
  if ("appId" in app) return <AppMark entry={app} size={small ? 22 : 44} />;
  const icon = catalogIcon(app.id, small);
  if (icon) return icon;
  const Icon = app.id === "orca" ? PanelsTopLeftIcon : BoxesIcon;
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center text-white shadow-xs",
        publisherLink(app) ? styles.orcaIcon : styles.editorIcon,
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

// Original illustrations stay out of the screenshot gallery on a detail page.
const illustrations = new Map([["agent-native-git", gitArt]]);

export const featureImage = (id: string) =>
  // The stock start screen precedes the batch mod. Keep the split-photo slider in app detail.
  id === "squoosh"
    ? galleryImages("squoosh-batch")?.[0]
    : (galleryImages(id)?.[0] ?? illustrations.get(id));
