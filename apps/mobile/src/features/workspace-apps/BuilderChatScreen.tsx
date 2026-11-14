import { HeaderHeightContext } from "@react-navigation/elements";
import { use } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useWorkspaceTabs } from "../workspace/WorkspaceTabsContext";
import { HostedAppView } from "./HostedAppView";

/** Builder's hosted chat: open it and talk, with no server to set up first. */
export const BUILDER_CHAT_URL = "https://chat.agent-native.com";

export function BuilderChatScreen() {
  const insets = useSafeAreaInsets();
  const headerHeight = use(HeaderHeightContext) ?? insets.top + 44;
  const bottomClearance = useWorkspaceTabs()?.bottomClearance ?? 0;
  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      <View className="flex-1" style={{ paddingTop: headerHeight, paddingBottom: bottomClearance }}>
        <HostedAppView baseUrl={BUILDER_CHAT_URL} name="Builder" />
      </View>
    </>
  );
}
