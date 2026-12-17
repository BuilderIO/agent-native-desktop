import { connectedAppArtwork } from "@agent-native/shell/workspaceArtwork";
import { Image } from "expo-image";

import { AppGlyph } from "./AppGlyph";
import { launcherArtwork } from "./launcherArtwork";

/** The publisher's own icon where we have one, otherwise the catalog glyph. */
export function AppArtwork(props: {
  readonly id: string;
  readonly icon?: string;
  readonly size: number;
}) {
  const separator = props.id.indexOf(":");
  const source =
    separator < 0
      ? launcherArtwork[props.id]
      : connectedAppArtwork(props.icon, props.id.slice(separator + 1));
  if (!source) {
    return (
      <AppGlyph
        icon={props.icon}
        size={Math.round(props.size * 0.57)}
        variant="badge"
        badgeSize={props.size}
      />
    );
  }
  return (
    <Image
      source={source}
      accessibilityIgnoresInvertColors
      contentFit="contain"
      style={{ width: props.size, height: props.size, borderRadius: Math.round(props.size * 0.22) }}
    />
  );
}
