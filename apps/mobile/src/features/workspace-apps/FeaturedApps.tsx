import { shuffled } from "@agent-native/shell/storeShuffle";
import { Image } from "expo-image";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import excalidraw from "../../../assets/featured/excalidraw-1.webp";
import paint from "../../../assets/featured/jspaint-1.webp";
import t3 from "../../../assets/featured/t3-1.webp";
import { AppText as Text } from "../../components/ui/AppText";
import { AppArtwork } from "./AppArtwork";
import { editors, t3Web, type LauncherApps } from "./launcherEditors";

const artwork: Readonly<Record<string, number>> = { t3, excalidraw, jspaint: paint };

export function FeaturedApps({
  installed,
  disabled,
  onChoose,
}: {
  readonly installed: LauncherApps;
  readonly disabled: boolean;
  readonly onChoose: (id: string) => void;
}) {
  const gt = useGT();
  const [picks] = useState(() =>
    shuffled(
      [...editors, t3Web].filter((app) => artwork[app.id]),
      Math.floor(Math.random() * 2 ** 32),
    ),
  );
  const [width, setWidth] = useState(0);
  const cardWidth = Math.min(440, Math.round(width * 0.9));
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        snapToInterval={cardWidth + 12}
        decelerationRate="fast"
        contentContainerClassName="gap-3"
        keyboardShouldPersistTaps="handled"
      >
        {picks.map((app) => {
          const source = artwork[app.id];
          if (!source) return null;
          const open = app.id === t3Web.id || !!installed[app.id];
          return (
            <Pressable
              key={app.id}
              accessibilityRole="button"
              accessibilityLabel={
                open
                  ? gt("Open featured {name}", { name: app.name })
                  : gt("Get featured {name}", { name: app.name })
              }
              disabled={!open && disabled}
              onPress={() => onChoose(app.id)}
              style={{ width: cardWidth }}
              className="overflow-hidden rounded-2xl border border-border-subtle bg-card active:opacity-80"
            >
              <Image
                source={source}
                contentFit="cover"
                style={{ width: "100%", aspectRatio: 1.8 }}
              />
              <View className="flex-row items-center gap-2.5 p-3">
                <AppArtwork id={app.id} icon={app.icon} size={38} />
                <View className="flex-1">
                  <Text className="text-base font-t3-bold text-foreground">{app.name}</Text>
                  <Text className="text-xs text-foreground-muted">
                    {app.id === "t3"
                      ? "app.t3.codes"
                      : app.id === "excalidraw"
                        ? gt("Sketch a diagram")
                        : gt("Paint with pixels")}
                  </Text>
                </View>
                <Text className="text-sm font-t3-bold text-primary">
                  {open ? gt("Open") : gt("Get")}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
