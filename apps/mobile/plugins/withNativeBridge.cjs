const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod, withInfoPlist, withXcodeProject } = require("expo/config-plugins");

module.exports = function withNativeBridge(config, { liveActivities = false } = {}) {
  config = withInfoPlist(config, (cfg) => {
    cfg.modResults.NSMicrophoneUsageDescription =
      "Record microphone audio for an app you approve, including while you switch apps or lock your phone.";
    cfg.modResults.UIBackgroundModes = [
      ...new Set([...(cfg.modResults.UIBackgroundModes || []), "audio"]),
    ];
    cfg.modResults.AgentNativeLiveActivities = liveActivities;
    if (liveActivities) cfg.modResults.NSSupportsLiveActivities = true;
    return cfg;
  });
  if (!liveActivities) return config;
  // Expo runs mods in reverse: register before expo-widgets so its target exists first.
  config = withDangerousMod(config, [
    "ios",
    (cfg) => {
      const target = path.join(cfg.modRequest.platformProjectRoot, "ExpoWidgetsTarget");
      const sources = path.join(cfg.modRequest.projectRoot, "modules/agent-native-bridge");
      fs.copyFileSync(
        path.join(sources, "ios/BridgeActivityAttributes.swift"),
        path.join(target, "BridgeActivityAttributes.swift"),
      );
      fs.copyFileSync(
        path.join(sources, "widget/BridgeLiveActivity.swift"),
        path.join(target, "BridgeLiveActivity.swift"),
      );
      const index = path.join(target, "index.swift");
      const source = fs.readFileSync(index, "utf8");
      if (!source.includes("BridgeLiveActivity()")) {
        if (!source.includes("WidgetLiveActivity()"))
          throw new Error("expo-widgets bundle entry changed; cannot register native activity");
        fs.writeFileSync(
          index,
          source.replace("WidgetLiveActivity()", "WidgetLiveActivity()\n    BridgeLiveActivity()"),
        );
      }
      const plist = require(
        require.resolve("@expo/plist", { paths: [require.resolve("expo-widgets/package.json")] }),
      );
      const info = path.join(target, "Info.plist");
      const values = plist.default.parse(fs.readFileSync(info, "utf8"));
      values.AgentNativeURLScheme = Array.isArray(cfg.scheme) ? cfg.scheme[0] : cfg.scheme;
      fs.writeFileSync(info, plist.default.build(values));
      return cfg;
    },
  ]);
  return withXcodeProject(config, (cfg) => {
    const project = cfg.modResults;
    const target = Object.entries(project.pbxNativeTargetSection()).find(
      ([key, value]) => !key.endsWith("_comment") && value.name === "ExpoWidgetsTarget",
    );
    if (!target) throw new Error("Native activity requires the ExpoWidgetsTarget extension");
    const group = project.findPBXGroupKey({ name: "ExpoWidgetsTarget" });
    for (const name of ["BridgeActivityAttributes.swift", "BridgeLiveActivity.swift"]) {
      if (!project.hasFile(name)) project.addSourceFile(name, { target: target[0] }, group);
    }
    return cfg;
  });
};
