import { type NavigationTab } from "./navigation-tab-order";
import { NativeStackScreenOptions } from "../../native/StackHeader";
import { UsageRouteScreen } from "../usage/UsageRouteScreen";
import { AppsTabScreen } from "../workspace-apps/AppsTabScreen";
import { BuilderChatScreen } from "../workspace-apps/BuilderChatScreen";

export function WorkspaceExtraTab(props: {
  tab: Exclude<NavigationTab, "threads" | "pullRequests">;
}) {
  if (props.tab === "builder") return <BuilderChatScreen />;
  if (props.tab === "apps") return <AppsTabScreen />;
  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      <UsageRouteScreen workspace />
    </>
  );
}
