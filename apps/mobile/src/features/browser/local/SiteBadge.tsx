import { Image } from "expo-image";
import { useState } from "react";
import { View } from "react-native";

import { AppText } from "../../../components/ui/AppText";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import { siteAccent } from "./siteIdentity";

/**
 * Refined site icon badge: shows the domain's favicon with an instant deterministic colored
 * monogram fallback so tiles and rows never flash broken icons or monochrome gray squares.
 */
export function SiteBadge(props: {
  readonly url: string;
  readonly size?: number;
  readonly radius?: number;
}) {
  const { themeAppearance } = useAppearancePreferences();
  const isDark = themeAppearance === "dark";
  const accent = siteAccent(props.url, isDark);
  const size = props.size ?? 32;
  const radius = props.radius ?? Math.round(size * 0.28);
  const [failed, setFailed] = useState(false);

  return (
    <View
      className="items-center justify-center overflow-hidden"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        borderCurve: "continuous",
        backgroundColor: accent.bg,
      }}
    >
      {accent.faviconUrl && !failed ? (
        <Image
          source={{ uri: accent.faviconUrl }}
          // Full-bleed favicons (GitHub's circle) read as clipped at 0.6, so keep an inset.
          style={{
            width: Math.round(size * 0.54),
            height: Math.round(size * 0.54),
            borderRadius: Math.max(3, Math.round(size * 0.12)),
          }}
          contentFit="contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <AppText
          className="font-t3-bold"
          style={{
            color: accent.fg,
            fontSize: Math.max(11, Math.round(size * 0.44)),
            lineHeight: Math.max(13, Math.round(size * 0.52)),
          }}
        >
          {accent.letter}
        </AppText>
      )}
    </View>
  );
}
