import * as Haptics from "expo-haptics";
import { usePreviewAppSettings } from "../workspace-apps/usePreviewAppSettings";
import { useMemo, useState } from "react";
import { Keyboard, Pressable, ScrollView, View } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { T, useGT, useMessages } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { RowPressable } from "../../components/ui/RowPressable";
import { setComposerDraftText } from "../../state/use-composer-drafts";
import { AGENT_NATIVE_DRAFT_KEY } from "../bottom-row/bottomRow";
import { useAiBrowserFlags } from "../browser/local/useAiBrowserFlags";
import { AppGlyph } from "../workspace-apps/AppGlyph";
import { useReadyApps, type CatalogApp } from "../workspace-apps/mobileApps";
import { useOpenAppIds, usePinnedApps } from "../workspace-apps/pinnedAppsStore";
import {
  NEW_CHAT_STARTERS,
  VISIBLE_STARTER_COUNT,
  orderAppsWithPinnedFirst,
  selectRotatingStarters,
} from "./newChatHelpers";

let starterRotationCursor = 0;

/** Contextual start canvas above the unified bottom composer - never mounts a second input. */
export function NewChatScreen(props: {
  readonly bottomInset: number;
  readonly onDiscoverWorkflows?: (() => void) | undefined;
  readonly onSend: (text: string) => void;
  readonly onOpenApp?: (app: CatalogApp) => void;
  readonly onOpenAllApps?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const { enabled: browserEnabled } = useAiBrowserFlags();
  const allPinned = usePinnedApps();
  const readyApps = useReadyApps();
  const { showPreviewApps } = usePreviewAppSettings();
  const apps = useMemo(
    () =>
      orderAppsWithPinnedFirst(
        allPinned.filter((app) => showPreviewApps || !app.preview),
        readyApps.filter((app) => showPreviewApps || !app.preview),
        browserEnabled,
      ),
    [allPinned, readyApps, browserEnabled, showPreviewApps],
  );
  const openIds = useOpenAppIds();
  const [rotationOffset] = useState(() => {
    const slot =
      (Math.floor(Date.now() / (1000 * 60 * 30)) + starterRotationCursor) %
      NEW_CHAT_STARTERS.length;
    starterRotationCursor =
      (starterRotationCursor + VISIBLE_STARTER_COUNT) % NEW_CHAT_STARTERS.length;
    return slot;
  });
  const visibleStarters = selectRotatingStarters(
    rotationOffset,
    props.onDiscoverWorkflows !== undefined,
  );

  return (
    <Animated.View
      entering={FadeIn.duration(200).reduceMotion(ReduceMotion.System)}
      exiting={FadeOut.duration(160).reduceMotion(ReduceMotion.System)}
      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
    >
      <Pressable
        accessible={false}
        onPress={() => Keyboard.dismiss()}
        style={{
          flex: 1,
          justifyContent: "center",
          paddingTop: insets.top + 56,
          paddingBottom: props.bottomInset,
          paddingHorizontal: 20,
        }}
      >
        <View className="gap-5" style={{ width: "100%", maxWidth: 520, alignSelf: "center" }}>
          <Text
            className="text-center font-t3-medium text-foreground"
            style={{ fontSize: 28, lineHeight: 34 }}
          >
            <T>What should we do today?</T>
          </Text>

          <View className="overflow-hidden rounded-2xl border border-border bg-card">
            {visibleStarters.map((starter, index) => (
              <RowPressable
                key={starter.id}
                accessibilityRole="button"
                accessibilityLabel={m(starter.title)}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  if (starter.id === "workflow-discovery") {
                    props.onDiscoverWorkflows?.();
                  } else if (starter.sendImmediately) {
                    props.onSend(starter.prompt);
                  } else {
                    setComposerDraftText(AGENT_NATIVE_DRAFT_KEY, starter.prompt);
                  }
                }}
                className={
                  index > 0
                    ? "flex-row items-center gap-3 border-t border-border-subtle px-3.5 py-3"
                    : "flex-row items-center gap-3 px-3.5 py-3"
                }
              >
                <AppGlyph icon={starter.icon} size={17} variant="badge" badgeSize={34} />
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
                    {m(starter.title)}
                  </Text>
                  <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                    {m(starter.subtitle)}
                  </Text>
                </View>
                <SymbolView
                  name="chevron.right"
                  size={12}
                  tintColorClassName="accent-icon-muted"
                  type="monochrome"
                />
              </RowPressable>
            ))}
          </View>

          {props.onOpenApp && apps.length > 0 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{
                gap: 14,
                paddingHorizontal: 2,
                paddingVertical: 4,
              }}
            >
              {apps.map((app) => {
                const warm = openIds.includes(app.app);
                return (
                  <Pressable
                    key={app.app}
                    accessibilityRole="button"
                    accessibilityLabel={gt("Open {name}", { name: app.name })}
                    onPress={() => {
                      void Haptics.selectionAsync().catch(() => {});
                      props.onOpenApp?.(app);
                    }}
                    className="w-[74px] items-center gap-2 active:opacity-70"
                  >
                    <View className="size-16 items-center justify-center rounded-2xl border border-border bg-card">
                      <AppGlyph icon={app.icon} size={28} variant="badge" badgeSize={46} />
                      {warm ? (
                        <View className="absolute -bottom-1 size-1.5 rounded-full bg-primary" />
                      ) : null}
                    </View>
                    <Text
                      className="text-xs font-t3-medium text-foreground-muted"
                      numberOfLines={1}
                    >
                      {app.name}
                    </Text>
                  </Pressable>
                );
              })}
              {props.onOpenAllApps ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt("All apps")}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => {});
                    props.onOpenAllApps?.();
                  }}
                  className="w-[74px] items-center gap-2 active:opacity-70"
                >
                  <View className="size-16 items-center justify-center rounded-2xl border border-border bg-card">
                    <SymbolView
                      name="square.grid.2x2"
                      size={24}
                      tintColorClassName="accent-icon-muted"
                      type="monochrome"
                    />
                  </View>
                  <Text className="text-xs font-t3-medium text-foreground-muted" numberOfLines={1}>
                    <T>All</T>
                  </Text>
                </Pressable>
              ) : null}
            </ScrollView>
          ) : null}
        </View>
      </Pressable>
    </Animated.View>
  );
}
