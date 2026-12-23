import { Keyboard } from "react-native";

import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useWorkspaceTabControls } from "./WorkspaceTabsContext";
import type { WorkspaceTab } from "./workspace-tabs-state";
import {
  startNewAgentNativeChat,
  useChatBackend,
  usesPhoneChatShell,
} from "../../agent-native-chat/chatBackend";

/** Opens a workspace tab, Settings included, from a tab bar, rail, toolbar or command. */
export function useSelectWorkspaceTab() {
  const dispatch = useWorkspaceTabControls()?.dispatch;
  const { openWorkspaceTab } = useAdaptiveWorkspaceLayout();
  const hostedChat = useChatBackend() === "agent-native";
  /** `fresh` shows what was just chosen on the phone, never the server chat last open. */
  return (tab: WorkspaceTab | "settings", options?: { readonly fresh?: boolean }) => {
    Keyboard.dismiss();
    let fresh = options?.fresh === true;
    if (tab === "apps" && usesPhoneChatShell()) {
      // The grid is Home, from an app and from any chat.
      startNewAgentNativeChat();
      tab = "threads";
      fresh = true;
    }
    openWorkspaceTab(tab, {
      ...(hostedChat && (tab === "threads" || tab === "settings") ? { columns: false } : {}),
      ...(fresh ? { fresh } : {}),
    });
    if (tab !== "settings") dispatch?.({ type: "select", tab });
  };
}
