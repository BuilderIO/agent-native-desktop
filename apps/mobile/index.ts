// Must stay first: the render counter and behavior probe wrap the DevTools hook before any React commit.
import "./src/features/development/render-counter-entry";
import "./src/features/development/behavior-probe-entry";
// Crash reporting loads preferences, which can load GT and capture Hermes's Intl constructors.
import "./src/i18n/intl-polyfills";
import "./src/features/files/text-decoder-polyfill";
// Record errors thrown while the rest of the app loads.
import "./src/features/observability/observe";
import { registerRootComponent } from "expo";
import { isDevice } from "expo-device";
import "react-native-gesture-handler";
import { LogBox, Platform } from "react-native";
import { featureFlags } from "react-native-screens";

import App from "./src/App";
import { configureSimulatorQaCatalog } from "./src/features/workspace-apps/mobileApps";

// Enables iOS FormSheet sizing for nested native stacks in non-fitToContents sheets.
featureFlags.experiment.synchronousScreenUpdatesEnabled = true;

if (process.env.EXPO_PUBLIC_SHOWCASE === "1") {
  LogBox.ignoreAllLogs();
}

if (
  __DEV__ &&
  Platform.OS === "ios" &&
  !isDevice &&
  (process.env.EXPO_PUBLIC_IOS_QA_MAIL_URL || process.env.EXPO_PUBLIC_IOS_QA_CALENDAR_URL)
) {
  configureSimulatorQaCatalog(
    process.env.EXPO_PUBLIC_IOS_QA_MAIL_URL,
    process.env.EXPO_PUBLIC_IOS_QA_CALENDAR_URL,
  );
}

registerRootComponent(App);
