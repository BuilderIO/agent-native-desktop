import { useState } from "react";
import { Pressable, View } from "react-native";
import * as Haptics from "expo-haptics";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { setChatBackend } from "../agent-native-chat/chatBackend";
import { AppGlyph } from "./AppGlyph";
import { allApps, type CatalogApp } from "./mobileApps";
import { pinnedAppsStore, usePinnedAppIds, usePinnedApps } from "./pinnedAppsStore";

export function AppTile(props: {
  readonly app: CatalogApp;
  readonly onOpen: (app: CatalogApp) => void;
  readonly pinned?: boolean;
  readonly onTogglePin?: (app: CatalogApp) => void;
}) {
  const { app } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={app.ready ? `Open ${app.name}` : `${app.name}, coming soon`}
      accessibilityHint={
        props.onTogglePin ? (props.pinned ? "Long press to unpin" : "Long press to pin") : undefined
      }
      accessibilityState={{ disabled: !app.ready }}
      disabled={!app.ready}
      onPress={() => props.onOpen(app)}
      onLongPress={
        props.onTogglePin && app.ready
          ? () => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
              props.onTogglePin?.(app);
            }
          : undefined
      }
      className={cn("w-[72px] items-center gap-1.5", !app.ready && "opacity-45")}
    >
      <View className="size-14 items-center justify-center rounded-2xl border border-border bg-subtle">
        <AppGlyph icon={app.icon} size={26} />
        {props.pinned ? (
          <View className="absolute -right-1 -top-1 size-5 items-center justify-center rounded-full border border-border bg-sheet-solid">
            <SymbolView
              name="pin"
              size={10}
              tintColorClassName="accent-primary"
              type="monochrome"
            />
          </View>
        ) : null}
      </View>
      <Text className="text-2xs text-foreground" numberOfLines={1}>
        {app.name}
      </Text>
      {app.ready ? null : <Text className="-mt-1 text-[9px] text-foreground-muted">Soon</Text>}
    </Pressable>
  );
}

/** Your apps above your chats: a few pinned, and the whole catalog as a grid. */
export function AppsHomeSection(props: { readonly onOpenApp: (app: CatalogApp) => void }) {
  const [showAll, setShowAll] = useState(false);
  const pinned = usePinnedApps();
  const pinnedIds = usePinnedAppIds();
  return (
    <View className="gap-3 px-4 pb-3 pt-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Chat with Agent Native"
        onPress={() => setChatBackend("agent-native")}
        className="h-11 flex-row items-center justify-between rounded-2xl border border-border bg-subtle px-4"
      >
        <Text className="text-sm font-t3-bold text-foreground">Chat with Agent Native</Text>
        <Text className="text-sm text-foreground-muted">›</Text>
      </Pressable>
      <View className="flex-row items-center justify-between">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {showAll ? "All apps" : "Apps"}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={showAll ? "Show pinned apps" : "Show all apps"}
          hitSlop={8}
          onPress={() => setShowAll((value) => !value)}
        >
          <Text className="text-xs font-t3-bold text-foreground-muted">
            {showAll ? "Pinned" : "All apps"}
          </Text>
        </Pressable>
      </View>
      <View className="flex-row flex-wrap gap-x-3 gap-y-4">
        {(showAll ? allApps : pinned).map((app) => (
          <AppTile
            key={app.app}
            app={app}
            pinned={showAll && pinnedIds.includes(app.app)}
            onTogglePin={showAll ? (target) => pinnedAppsStore.togglePin(target.app) : undefined}
            onOpen={props.onOpenApp}
          />
        ))}
      </View>
    </View>
  );
}
