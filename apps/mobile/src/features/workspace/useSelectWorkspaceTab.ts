import { Keyboard } from "react-native";

import { signalAppsTabTapped } from "../workspace-apps/appsTabSignal";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";
import type { WorkspaceTab } from "./workspace-tabs-state";

/** Opens a workspace tab, Settings included, from a tab bar, rail, toolbar or command. */
export function useSelectWorkspaceTab() {
  const workspace = useWorkspaceTabs();
  const dispatch = workspace?.dispatch;
  const { openWorkspaceTab } = useAdaptiveWorkspaceLayout();
  return (tab: WorkspaceTab | "settings") => {
    Keyboard.dismiss();
    if (tab === "apps" && workspace?.state.selectedTab === "apps" && !workspace.settingsOpen) {
      signalAppsTabTapped();
    }
    openWorkspaceTab(tab);
    if (tab !== "settings") dispatch?.({ type: "select", tab });
  };
}
