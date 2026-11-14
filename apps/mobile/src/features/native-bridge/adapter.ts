import type {
  NativeCapabilities,
  NativeCapability,
  NativeRequest,
} from "@t3tools/contracts/nativeBridge";
import * as Haptics from "expo-haptics";
import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import { Alert, AppState, Platform } from "react-native";

import { BridgeError, type NativeBridgeAdapter } from "./protocol";

export function createMobileBridgeAdapter(
  baseUrl: string,
): NativeBridgeAdapter & { reset(): void } {
  const grants = new Set<NativeCapability>();
  let generation = 0;
  const notifications = new Set<string>();
  const supported = new Set<NativeCapability>(["haptics", "notifications", "device", "lifecycle"]);
  const requestPermission = async (capability: NativeCapability) => {
    const current = generation;
    if (!supported.has(capability)) return "unavailable" as const;
    if (capability !== "notifications") return "granted" as const;
    if (AppState.currentState !== "active")
      throw new BridgeError("NOT_FOREGROUND", "Open the shell to grant permission.");
    const accepted = await new Promise<boolean>((resolve) =>
      Alert.alert(
        "Allow app notifications?",
        `${new URL(baseUrl).pathname} wants to send local notifications.`,
        [
          { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
          { text: "Allow", onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      ),
    );
    if (!accepted) return "denied" as const;
    if (generation !== current) throw new BridgeError("CANCELLED", "The app document changed.");
    const permission = await Notifications.requestPermissionsAsync();
    if (!permission.granted) return "denied" as const;
    if (generation !== current) throw new BridgeError("CANCELLED", "The app document changed.");
    grants.add(capability);
    return "granted" as const;
  };
  return {
    reset() {
      generation++;
      grants.clear();
    },
    async capabilities() {
      const capabilities = Object.fromEntries(
        (
          [
            "audio",
            "liveActivity",
            "notifications",
            "haptics",
            "device",
            "share",
            "files",
            "storage",
            "lifecycle",
          ] as const
        ).map((capability) => [
          capability,
          {
            supported: supported.has(capability),
            permission: !supported.has(capability)
              ? "unavailable"
              : capability === "notifications" && !grants.has(capability)
                ? "prompt"
                : "granted",
          },
        ]),
      );
      return {
        version: 1,
        platform: Platform.OS === "ios" ? "ios" : "android",
        capabilities,
      } as NativeCapabilities;
    },
    async execute(request: NativeRequest) {
      switch (request.method) {
        case "permissions.request":
          return { permission: await requestPermission(request.params.capability) };
        case "permissions.revoke":
          grants.delete(request.params.capability);
          return { ok: true };
        case "haptics.impact":
          if (AppState.currentState !== "active")
            throw new BridgeError("NOT_FOREGROUND", "Haptics require the foreground.");
          await Haptics.impactAsync(
            {
              light: Haptics.ImpactFeedbackStyle.Light,
              medium: Haptics.ImpactFeedbackStyle.Medium,
              heavy: Haptics.ImpactFeedbackStyle.Heavy,
            }[request.params.style],
          );
          return { ok: true };
        case "notifications.schedule": {
          if (
            !grants.has("notifications") &&
            (await requestPermission("notifications")) !== "granted"
          )
            throw new BridgeError("PERMISSION_DENIED", "Notifications were denied.");
          const id = await Notifications.scheduleNotificationAsync({
            content: { title: request.params.title, body: request.params.body },
            trigger: {
              type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
              seconds: request.params.seconds,
            },
          });
          notifications.add(id);
          return { id };
        }
        case "notifications.cancel":
          if (!notifications.has(request.params.id))
            throw new BridgeError("NOT_FOUND", "This document does not own that notification.");
          await Notifications.cancelScheduledNotificationAsync(request.params.id);
          notifications.delete(request.params.id);
          return { ok: true };
        case "device.status": {
          const network = await Network.getNetworkStateAsync();
          return {
            network: network.type ?? null,
            appState: AppState.currentState,
            locked: null,
            battery: null,
          };
        }
        default:
          throw new BridgeError("UNSUPPORTED", "This method is reserved for a later release.");
      }
    },
  };
}
