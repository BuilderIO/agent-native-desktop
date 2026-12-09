import * as Haptics from "expo-haptics";
import { usePreviewAppSettings } from "./usePreviewAppSettings";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { T, useGT } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { setChatBackend, usesPhoneChatShell } from "../agent-native-chat/chatBackend";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { AppGlyph } from "./AppGlyph";
import { useReadyApps, withoutLocalBrowser, type CatalogApp } from "./mobileApps";
import { pinnedAppsStore, usePinnedAppIds, usePinnedApps } from "./pinnedAppsStore";

export function CreateAppComingSoonRow(props: { readonly onOpenDesign: () => void }) {
  const gt = useGT();
  return (
    <View className="overflow-hidden rounded-xl">
      <ListActionRow
        icon="square.grid.2x2"
        label={gt("Create new app")}
        description={gt("Use Design for now")}
        detail={gt("Coming soon")}
        onPress={props.onOpenDesign}
      />
    </View>
  );
}

export function AppTile(props: {
  readonly app: CatalogApp;
  readonly onOpen: (app: CatalogApp) => void;
  readonly pinned?: boolean;
  readonly onTogglePin?: (app: CatalogApp) => void;
}) {
  const { app } = props;
  const gt = useGT();

  const tile = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("Open {name}", { name: app.name })}
      accessibilityHint={
        props.onTogglePin
          ? props.pinned
            ? gt("Hold for options or to unpin")
            : gt("Hold for options or to pin")
          : undefined
      }
      onPress={() => {
        void Haptics.selectionAsync().catch(() => {});
        props.onOpen(app);
      }}
      className={cn("w-[72px] items-center gap-1.5 active:opacity-75")}
    >
      <View className="size-14 items-center justify-center rounded-2xl border border-border bg-card">
        <AppGlyph icon={app.icon} size={22} variant="badge" badgeSize={38} />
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
      <Text className="text-2xs font-t3-medium text-foreground" numberOfLines={1}>
        {app.name}
      </Text>
      {app.preview ? <Chip size="small" label={gt("Preview")} /> : null}
    </Pressable>
  );

  if (!props.onTogglePin) return tile;

  return (
    <Menu
      shouldOpenOnLongPress
      actions={[
        {
          id: "open",
          title: gt("Open in new chat"),
          image: "square.and.pencil",
        },
        {
          id: "pin",
          title: props.pinned ? gt("Unpin from dock") : gt("Pin to dock"),
          image: props.pinned ? "pin.slash" : "pin",
        },
      ]}
      onPressAction={({ nativeEvent }) => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        if (nativeEvent.event === "open") props.onOpen(app);
        else if (nativeEvent.event === "pin") props.onTogglePin?.(app);
      }}
    >
      {tile}
    </Menu>
  );
}

/** Your apps above your chats: pinned apps and the launchable catalog as a grid. */
export function AppsHomeSection(props: { readonly onOpenApp: (app: CatalogApp) => void }) {
  const gt = useGT();
  const selectTab = useSelectWorkspaceTab();
  const [showAll, setShowAll] = useState(false);
  const pinned = usePinnedApps();
  const pinnedIds = usePinnedAppIds();
  const readyApps = useReadyApps();
  const { showPreviewApps } = usePreviewAppSettings();
  const visibleApps = withoutLocalBrowser(showAll ? readyApps : pinned).filter(
    (app) => showPreviewApps || !app.preview,
  );

  return (
    <View className="gap-3 px-4 pb-3 pt-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt("Chat with Agent Native")}
        onPress={() => {
          void Haptics.selectionAsync().catch(() => {});
          if (usesPhoneChatShell()) selectTab("threads");
          else setChatBackend("agent-native");
        }}
        className="h-11 flex-row items-center justify-between rounded-2xl border border-border bg-card px-4 active:opacity-80"
      >
        <Text className="text-sm font-t3-bold text-foreground">
          <T>Chat with Agent Native</T>
        </Text>
        <SymbolView
          name="chevron.right"
          size={12}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      </Pressable>
      <View className="flex-row items-center justify-between">
        <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
          {showAll ? gt("All apps") : gt("Apps")}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={showAll ? gt("Show pinned apps") : gt("Show all apps")}
          hitSlop={8}
          onPress={() => setShowAll((value) => !value)}
        >
          <Text className="text-xs font-t3-bold text-foreground-muted">
            {showAll ? gt("Pinned") : gt("All apps")}
          </Text>
        </Pressable>
      </View>
      <View className="flex-row flex-wrap gap-x-3 gap-y-4">
        {visibleApps.map((app) => (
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
