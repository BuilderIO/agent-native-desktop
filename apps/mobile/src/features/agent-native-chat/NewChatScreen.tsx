import * as Haptics from "expo-haptics";
import { Keyboard, Pressable, View, useWindowDimensions } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { msg, T, useGT, useMessages } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { RowPressable } from "../../components/ui/RowPressable";
import { useDeviceType } from "../../native/native-layout-metrics";
import { setComposerDraftText } from "../../state/use-composer-drafts";
import { AGENT_NATIVE_DRAFT_KEY } from "../bottom-row/bottomRow";
import { useAiBrowserFlags } from "../browser/local/useAiBrowserFlags";
import { AppGlyph } from "../workspace-apps/AppGlyph";
import { LOCAL_BROWSER_APP_ID, type CatalogApp } from "../workspace-apps/mobileApps";
import { useOpenAppIds, usePinnedApps } from "../workspace-apps/pinnedAppsStore";

const STARTERS = [
  {
    icon: "mail",
    title: msg("Triage priority emails"),
    subtitle: msg("Unread messages and draft replies"),
    prompt: "Summarize my unread emails and flag anything urgent.",
    sendImmediately: true,
  },
  {
    icon: "calendar",
    title: msg("Prep today's schedule"),
    subtitle: msg("Upcoming meetings and action items"),
    prompt: "What's on my calendar today and what should I prepare?",
    sendImmediately: true,
  },
  {
    icon: "checklist",
    title: msg("Capture a task"),
    subtitle: msg("Start a quick draft in the composer"),
    prompt: "Draft a task: ",
    sendImmediately: false,
  },
] as const;

/** Contextual start canvas above the unified bottom composer — never mounts a second input. */
export function NewChatScreen(props: {
  readonly bottomInset: number;
  readonly onSend: (text: string) => void;
  readonly onOpenApp?: (app: CatalogApp) => void;
  readonly onOpenAllApps?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const deviceType = useDeviceType();
  const isWide = deviceType === "duo-unfolded" || deviceType === "pad" || windowWidth >= 600;
  const { enabled: browserEnabled } = useAiBrowserFlags();
  const allPinned = usePinnedApps();
  const pinned = browserEnabled
    ? allPinned
    : allPinned.filter((app) => app.app !== LOCAL_BROWSER_APP_ID);
  const openIds = useOpenAppIds();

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
        <View className="gap-5" style={{ width: "100%", maxWidth: 480, alignSelf: "center" }}>
          <Text
            className="text-center font-t3-medium text-foreground"
            style={{ fontSize: 28, lineHeight: 34 }}
          >
            <T>What can I help with?</T>
          </Text>

          <View className="overflow-hidden rounded-2xl border border-border bg-card">
            {STARTERS.map((starter, index) => (
              <RowPressable
                key={starter.icon}
                accessibilityRole="button"
                accessibilityLabel={m(starter.title)}
                onPress={() => {
                  void Haptics.selectionAsync().catch(() => {});
                  if (starter.sendImmediately) {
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

          {!isWide && props.onOpenApp ? (
            <View className="flex-row items-start justify-center gap-3 pt-1">
              {pinned.slice(0, 4).map((app) => {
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
                    className="w-15 items-center gap-1.5 active:opacity-70"
                  >
                    <View className="size-12 items-center justify-center rounded-2xl border border-border bg-card">
                      <AppGlyph icon={app.icon} size={20} variant="badge" badgeSize={34} />
                      {warm ? (
                        <View className="absolute -bottom-1 size-1.5 rounded-full bg-primary" />
                      ) : null}
                    </View>
                    <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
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
                  className="w-15 items-center gap-1.5 active:opacity-70"
                >
                  <View className="size-12 items-center justify-center rounded-2xl border border-border bg-card">
                    <SymbolView
                      name="square.grid.2x2"
                      size={18}
                      tintColorClassName="accent-icon-muted"
                      type="monochrome"
                    />
                  </View>
                  <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
                    <T>All</T>
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      </Pressable>
    </Animated.View>
  );
}
