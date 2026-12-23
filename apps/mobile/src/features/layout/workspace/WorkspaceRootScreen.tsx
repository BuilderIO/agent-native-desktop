import { WorkspaceNoTabs } from "./WorkspaceNoTabs";
import { isSharedSlotTab } from "./navigation-tab-order";
import { SharedSlotTitle } from "./SharedSlotTitle";
import { WORKSPACE_TAB_LABELS, useEnabledNavigationTabs } from "./navigation-tabs";
import { WorkspaceExtraTab } from "./WorkspaceExtraTab";
import { WorkspaceSettingsList } from "../../settings/SettingsRouteScreen";
import { WorkspaceSectionToolbar, useSectionHeaderCompose } from "./WorkspaceSectionToolbar";
import { Toolbar } from "../../../components/ui/Toolbar";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { use } from "react";
import { View, useWindowDimensions } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";

import { CompactBrandTitle } from "../../../components/CompactBrandTitle";
import { HeaderItemsWidthContext } from "../../../native/header-items-width";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import {
  NativePrimaryColumnContext,
  NativeWorkspaceTabActivityContext,
} from "../../../native/v5-workspace-context";
import { isDuoDevice } from "../../../lib/device-type";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../../native/native-glass";
import {
  useDeviceType,
  useNativeColumnLayoutMetrics,
  useNativeLayoutMetrics,
} from "../../../native/native-layout-metrics";
import {
  AGENT_NATIVE_ENVIRONMENT_ID,
  useActiveAgentNativeThread,
  useChatBackend,
  usesPhoneChatShell,
} from "../../agent-native-chat/chatBackend";
import { ChatsTab } from "../../agent-native-chat/ChatsTab";
import { launcherEnabled } from "../../workspace-apps/launcherEnabled";
import { CompanionWorkspace } from "../../workspace-apps/CompanionWorkspace";
import { companionKey } from "../../workspace-apps/companionStore";
import { WorkspaceConnectionTitle } from "../../home/WorkspaceConnectionTitle";
import { useAdaptiveWorkspaceLayout } from "../AdaptiveWorkspaceLayout";
import { PullRequestsScreen } from "../../pull-requests/PullRequestsScreen";
import { IssuesScreen } from "../../issues/IssuesScreen";
import {
  WorkspaceTabsContext,
  WorkspaceTabsProvider,
  useWorkspaceTabControls,
  useWorkspaceTabs,
} from "./WorkspaceTabsContext";
import { WorkspaceToolbar } from "./WorkspaceToolbar";
import {
  WORKSPACE_DOCK,
  workspaceDockBottomClearance,
  workspaceUsesColumns,
} from "./workspace-tabs-state";
import { WorkspaceTabDock } from "./WorkspaceTabDock";
import {
  useCompactWorkspaceTabs,
  useSidebarWorkspaceTabs,
  useSystemWorkspaceTabBar,
} from "./useSystemWorkspaceTabBar";
import { openSettings } from "../../settings/settings-navigation";
import { useControlTheme } from "../../../components/ui/useControlTheme";
import { useBottomRowEnabled, useBottomRowHeight } from "../../bottom-row/bottomRow";
import {
  hasDarkStatusBackground,
  useActiveAppBackgroundColor,
} from "../../workspace-apps/appViewSurface";
import { holdLaunchSplashForHomeRows } from "../../home/home-launch-splash";

const TAB_TITLES = WORKSPACE_TAB_LABELS;
// The iOS splash shows art and fades out, so it waits until Home has drawn something to fade into.
const releaseLaunchSplash = holdLaunchSplashForHomeRows();

function WorkspaceRootTitle(props: {
  readonly columnWidth: number;
  readonly onOpenEnvironments: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { state, settingsOpen } = useWorkspaceTabs()!;
  const maxWidth = Math.max(0, props.columnWidth - (use(HeaderItemsWidthContext) ?? 160));
  const enabled = useEnabledNavigationTabs();
  const tabTitle = settingsOpen
    ? gt`Settings`
    : enabled.length
      ? m(TAB_TITLES[state.selectedTab])
      : gt({ context: "screen title when every navigation tab is hidden" })`Navigation`;
  return (
    <View style={{ width: maxWidth, minHeight: 32, justifyContent: "center" }}>
      <WorkspaceConnectionTitle
        brand={
          !settingsOpen && isSharedSlotTab(state.selectedTab) ? (
            <SharedSlotTitle tab={state.selectedTab} />
          ) : (
            <CompactBrandTitle
              accessibilityLabel={gt`${{ product: "Agent-Native" }}, ${{ title: tabTitle }}`}
              fit
            />
          )
        }
        maxWidth={maxWidth}
        onPress={props.onOpenEnvironments}
      />
    </View>
  );
}

function WorkspaceRootContent() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const { width: windowWidth } = useWindowDimensions();
  const { layout, openWorkspaceTab, startNewTask } = useAdaptiveWorkspaceLayout();
  const primaryColumn = use(NativePrimaryColumnContext);
  const columnMetrics = useNativeColumnLayoutMetrics();
  const nativeMetrics = useNativeLayoutMetrics();
  const deviceType = useDeviceType();
  const systemTabBar = useSystemWorkspaceTabBar();
  const compactTabs = useCompactWorkspaceTabs();
  const enabled = useEnabledNavigationTabs();
  const sidebarTabs = useSidebarWorkspaceTabs();
  const sidebarPicker = sidebarTabs === "picker" || (deviceType === "pad" && layout.usesSplitView);
  const sidebarNavigation =
    primaryColumn !== null &&
    (layout.usesSplitView ||
      deviceType === "pad" ||
      (nativeMetrics !== null && nativeMetrics.verticalBarEdge !== "none"));
  const width = columnMetrics?.width ?? windowWidth;
  const insets = useSafeAreaInsets();
  const { colorScheme } = useControlTheme();
  const bottomRow = useBottomRowEnabled();
  const bottomRowHeight = useBottomRowHeight();
  const appBackgroundColor = useActiveAppBackgroundColor(colorScheme);
  const darkStatusBackground = hasDarkStatusBackground(appBackgroundColor, colorScheme);
  const keyboardHeight = useKeyboardState((keyboard) => keyboard.height);
  const workspace = useWorkspaceTabs()!;
  const controls = useWorkspaceTabControls()!;
  const activeAgentNativeThread = useActiveAgentNativeThread();
  const hostedChat =
    useChatBackend() === "agent-native" &&
    !workspace.settingsOpen &&
    workspace.state.selectedTab === "threads";
  const { state } = workspace;
  // Settings is a workspace tab too; its list takes the place of the selected tab's.
  const settingsOpen = workspace.settingsOpen;
  const bottomRowSubView = bottomRow && (settingsOpen || state.selectedTab === "apps");
  const returnToChats = () => {
    workspace.dispatch({ type: "select", tab: "threads" });
    openWorkspaceTab("threads", { columns: false });
  };
  const headerOnly = use(NativeWorkspaceTabActivityContext)?.headerOnly === true;
  const renderHeaderTitle = () => (
    <WorkspaceRootTitle
      columnWidth={width}
      onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
    />
  );
  const tab = state.tabs[settingsOpen ? "settings" : state.selectedTab];
  const bottomClearance = bottomRow
    ? // The one-row bar floats over every tab, and over the keyboard while it is focused.
      bottomRowHeight + 8 + keyboardHeight
    : layout.variant === "medium" && !workspaceUsesColumns(state.selectedTab)
      ? workspaceDockBottomClearance({ bottomInset: insets.bottom, keyboardHeight })
      : isDuoDevice(deviceType)
        ? // The column's safe area holds the Duo's search toolbar, but not the sidebar's own tab bar.
          Math.max(insets.bottom + (sidebarPicker ? 64 : 0), keyboardHeight) + 16
        : compactTabs || deviceType === "pad"
          ? workspaceDockBottomClearance({ bottomInset: insets.bottom, keyboardHeight })
          : Math.max(insets.bottom, keyboardHeight) +
            (systemTabBar || sidebarTabs || tab.searchMode !== "resting"
              ? sidebarPicker
                ? 80
                : 16
              : WORKSPACE_DOCK.height + WORKSPACE_DOCK.bottomGap + 16);
  const sectionCompose = useSectionHeaderCompose();
  const usageComposeButton =
    sectionCompose !== null ? (
      <Toolbar.Button
        identifier="workspace-compose"
        accessibilityLabel={sectionCompose.label}
        icon="square.and.pencil"
        onPress={sectionCompose.onPress}
        separateBackground
      />
    ) : undefined;
  const context = { ...controls, bottomClearance };

  return (
    <WorkspaceTabsContext value={context}>
      <View
        className={sidebarPicker ? "flex-1 bg-drawer" : "flex-1 bg-screen"}
        style={appBackgroundColor ? { backgroundColor: appBackgroundColor } : undefined}
        onLayout={releaseLaunchSplash}
      >
        <NativeStackScreenOptions
          optionsVersion={[
            settingsOpen,
            state.selectedTab,
            width,
            sidebarNavigation,
            enabled.length,
            darkStatusBackground,
          ]}
          options={{
            statusBarStyle: darkStatusBackground ? "light" : "dark",
            title: settingsOpen
              ? gt`Settings`
              : enabled.length
                ? m(TAB_TITLES[state.selectedTab])
                : gt({ context: "screen title when every navigation tab is hidden" })`Navigation`,
            headerShown: !bottomRow || bottomRowSubView,
            headerTransparent: NATIVE_LIQUID_GLASS_SUPPORTED,
            headerStyle: NATIVE_LIQUID_GLASS_SUPPORTED
              ? { backgroundColor: "transparent" }
              : undefined,
            contentStyle: undefined,
            ...(bottomRow || enabled.length === 0
              ? {
                  headerSearchBarOptions: undefined,
                  unstable_headerToolbarItems: () => [],
                  unstable_headerRightItems: () => [],
                }
              : {}),
            unstable_headerLeftItems: () =>
              bottomRowSubView
                ? [
                    {
                      type: "button" as const,
                      label: gt`Chats`,
                      accessibilityLabel:
                        !launcherEnabled || settingsOpen ? gt`Back to chats` : gt`Chats`,
                      icon: {
                        type: "sfSymbol" as const,
                        name: !launcherEnabled || settingsOpen ? "chevron.left" : "text.bubble",
                      },
                      onPress: returnToChats,
                    },
                  ]
                : [],
            // Beside a detail column the tab bar names the tab and the detail header the page,
            // so the sidebar keeps the brand.
            headerTitle:
              sidebarNavigation || (!settingsOpen && workspaceUsesColumns(state.selectedTab))
                ? renderHeaderTitle
                : undefined,
          }}
        />
        <SafeAreaInsetsContext
          value={compactTabs && !bottomRow ? { ...insets, bottom: 0 } : insets}
        >
          {/* Usage draws its own header, and skips its body itself. */}
          {headerOnly && (settingsOpen || state.selectedTab !== "usage") ? null : settingsOpen ? (
            <WorkspaceSettingsList inlineSearch={bottomRow} />
          ) : enabled.length === 0 ? (
            <WorkspaceNoTabs />
          ) : state.selectedTab === "threads" ? (
            hostedChat ? (
              <CompanionWorkspace
                companionKey={companionKey(AGENT_NATIVE_ENVIRONMENT_ID, activeAgentNativeThread)}
              >
                <ChatsTab />
              </CompanionWorkspace>
            ) : (
              <ChatsTab />
            )
          ) : state.selectedTab === "pullRequests" ? (
            <PullRequestsScreen />
          ) : state.selectedTab === "issues" ? (
            <IssuesScreen />
          ) : (
            <WorkspaceExtraTab
              tab={state.selectedTab}
              headerTrailing={state.selectedTab === "usage" ? usageComposeButton : undefined}
            />
          )}
        </SafeAreaInsetsContext>
        {deviceType !== "pad" && deviceType !== "phone" && sidebarPicker ? (
          <WorkspaceTabDock placement="column" />
        ) : null}
        {bottomRow || hostedChat || (enabled.length === 0 && !settingsOpen) ? null : settingsOpen ||
          (state.selectedTab !== "usage" && state.selectedTab !== "workflows") ? (
          <WorkspaceToolbar sidebar={sidebarNavigation} onNewTask={startNewTask} />
        ) : (
          <WorkspaceSectionToolbar showCompose={state.selectedTab !== "usage"} />
        )}
      </View>
    </WorkspaceTabsContext>
  );
}

export function WorkspaceRootScreen() {
  const workspace = useWorkspaceTabControls();
  return workspace ? (
    <WorkspaceRootContent />
  ) : (
    <WorkspaceTabsProvider
      initialTab={launcherEnabled && !usesPhoneChatShell() ? "apps" : "threads"}
    >
      <WorkspaceRootContent />
    </WorkspaceTabsProvider>
  );
}
