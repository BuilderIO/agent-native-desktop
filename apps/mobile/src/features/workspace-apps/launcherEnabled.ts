/** On unless `EXPO_PUBLIC_AGENT_NATIVE_LAUNCHER=0` turns it off explicitly. */
export const launcherEnabled = process.env.EXPO_PUBLIC_AGENT_NATIVE_LAUNCHER !== "0";
