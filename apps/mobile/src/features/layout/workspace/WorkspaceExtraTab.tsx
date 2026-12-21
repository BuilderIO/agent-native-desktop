import type { ReactNode } from "react";
import { type NavigationTab } from "./navigation-tab-order";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { UsageRouteScreen } from "../../usage/UsageRouteScreen";
import { AppsTabScreen } from "../../workspace-apps/AppsTabScreen";
import { AgentNativeChatScreen } from "../../agent-native-chat/AgentNativeChatScreen";
import { WorkflowsScreen } from "../../workflows/WorkflowsScreen";

export function WorkspaceExtraTab(props: {
  readonly tab: Exclude<NavigationTab, "threads" | "pullRequests" | "issues">;
  readonly headerTrailing?: ReactNode;
}) {
  if (props.tab === "builder") return <AgentNativeChatScreen />;
  if (props.tab === "apps") return <AppsTabScreen />;
  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      {props.tab === "workflows" ? (
        <WorkflowsScreen />
      ) : (
        <UsageRouteScreen workspace headerTrailing={props.headerTrailing} />
      )}
    </>
  );
}
