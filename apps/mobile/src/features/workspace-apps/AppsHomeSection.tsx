import { compactAppName } from "@agent-native/shell/appNames";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { T, useGT } from "gt-react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { setChatBackend, usesPhoneChatShell } from "../agent-native-chat/chatBackend";
import { useAiBrowserFlags } from "../browser/local/useAiBrowserFlags";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { AppArtwork } from "./AppArtwork";
import { useReadyApps, visibleLauncherApps, type CatalogApp } from "./mobileApps";
import {
  openAppsStore,
  useOpenAppIds,
  pinnedAppsStore,
  usePinnedAppIds,
  usePinnedApps,
} from "./pinnedAppsStore";

export function AppTile(props: {
  readonly app: CatalogApp;
  readonly onOpen: (app: CatalogApp) => void;
  readonly macId?: string | undefined;
  readonly onRemove?: () => void;
  readonly deleting?: boolean;
  readonly onDeleteData?: (() => void) | undefined;
  readonly pinned?: boolean;
  readonly onTogglePin?: (app: CatalogApp) => void;
}) {
  const { app } = props;
  const gt = useGT();

  const openIds = useOpenAppIds();
  const runningId = openIds.find((id) => {
    const editor = openAppsStore.getEditor(id)?.editor;
    return editor
      ? editor.id === app.app && editor.macId === props.macId
      : !props.macId && id === app.app;
  });
  const tile = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Open ${{ name: app.name }}`}
      disabled={props.deleting}
      accessibilityState={{ busy: props.deleting }}
      accessibilityHint={
        props.onTogglePin
          ? props.pinned
            ? gt`Hold for options or to unpin`
            : gt`Hold for options or to pin`
          : undefined
      }
      onPress={() => {
        void Haptics.selectionAsync().catch(() => {});
        props.onOpen(app);
      }}
      className={cn("w-[72px] items-center gap-1.5 active:opacity-75")}
    >
      <View className="size-14 items-center justify-center">
        {props.deleting ? (
          <AppActivityIndicator />
        ) : (
          <AppArtwork id={app.app} icon={app.icon} size={54} />
        )}
        {runningId ? (
          <View className="absolute -bottom-1 size-1.5 rounded-full bg-primary" />
        ) : null}
      </View>
      <Text className="text-center text-xs font-t3-medium text-foreground" numberOfLines={2}>
        {compactAppName(app.name, app.workspaceId)}
      </Text>
    </Pressable>
  );

  if (props.deleting || (!props.onTogglePin && !runningId && !props.onRemove)) return tile;

  return (
    <Menu
      shouldOpenOnLongPress
      actions={[
        {
          id: "open",
          title: props.onRemove ? gt`Open` : gt`Open in new chat`,
          image: props.onRemove ? "arrow.up.right" : "square.and.pencil",
        },
        ...(props.onTogglePin
          ? [
              {
                id: "pin",
                title: props.pinned ? gt`Unpin from dock` : gt`Pin to dock`,
                image: props.pinned ? "pin.slash" : "pin",
              },
            ]
          : []),
        ...(runningId
          ? [{ id: "close", title: gt`Close ${{ name: app.name }}`, image: "xmark" }]
          : []),
        ...(props.onRemove
          ? [{ id: "remove", title: gt`Remove from Home`, image: "minus.circle" }]
          : []),
        ...(props.onDeleteData
          ? [
              {
                id: "delete-data",
                title: gt`Delete data`,
                image: "trash",
                attributes: { destructive: true as const },
              },
            ]
          : []),
      ]}
      onPressAction={({ nativeEvent }) => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        if (nativeEvent.event === "open") props.onOpen(app);
        else if (nativeEvent.event === "close" && runningId) openAppsStore.closeOpen(runningId);
        else if (nativeEvent.event === "pin") props.onTogglePin?.(app);
        else if (nativeEvent.event === "remove") props.onRemove?.();
        else if (nativeEvent.event === "delete-data") props.onDeleteData?.();
      }}
    >
      {tile}
    </Menu>
  );
}

/** A phone has one app grid. Its chat list only leads back to it. */
export function ShowAllApps() {
  const gt = useGT();
  const selectTab = useSelectWorkspaceTab();
  return (
    <View className="px-5 py-2">
      <Button
        icon="square.grid.2x2"
        tone="secondary"
        label={gt`Show all apps`}
        onPress={() => selectTab("apps")}
      />
    </View>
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
  const { enabled: browserEnabled } = useAiBrowserFlags();
  const visibleApps = visibleLauncherApps(showAll ? readyApps : pinned, { browserEnabled });

  return (
    <View className="gap-3 px-4 pb-3 pt-1">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Chat with Agent Native`}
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
          {showAll ? gt`All apps` : gt`Apps`}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={showAll ? gt`Show pinned apps` : gt`Show all apps`}
          hitSlop={8}
          onPress={() => setShowAll((value) => !value)}
        >
          <Text className="text-xs font-t3-bold text-foreground-muted">
            {showAll ? gt`Pinned` : gt`All apps`}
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
