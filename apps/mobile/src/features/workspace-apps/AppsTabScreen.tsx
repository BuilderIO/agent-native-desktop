import { Platform, ScrollView, View } from "react-native";

import { NativeStackScreenOptions } from "../../native/StackHeader";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { AppTile } from "./AppsHomeSection";
import { setPendingApp } from "./companionStore";
import { allApps } from "./mobileApps";

/** The Apps tab: every workspace app as a grid; tapping one starts a chat with that app docked. */
export function AppsTabScreen() {
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      <ScrollView
        contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : undefined}
        contentContainerClassName="px-5 pb-32 pt-4"
      >
        <View className="flex-row flex-wrap justify-between gap-y-6">
          {allApps.map((app) => (
            <AppTile
              key={app.app}
              app={app}
              onOpen={(opened) => {
                setPendingApp(opened);
                startNewTask();
              }}
            />
          ))}
        </View>
      </ScrollView>
    </>
  );
}
