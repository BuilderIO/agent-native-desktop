import {
  NativeErrorCode,
  nativeMethodParams,
  NativeCapabilities,
  type NativeCapability,
  type NativeEvent,
  type NativeRequest,
} from "@t3tools/contracts/nativeBridge";
import * as Schema from "effect/Schema";
import * as Haptics from "expo-haptics";
import * as Network from "expo-network";
import * as Notifications from "expo-notifications";
import { Alert, AppState, Platform } from "react-native";

import { nativeBridgeModule as native, validateUpload } from "./native";
import { BridgeError, isHostedAppUrl, type NativeBridgeAdapter } from "./protocol";

const isErrorCode = Schema.is(NativeErrorCode);
const decodeCapabilities = Schema.decodeUnknownSync(NativeCapabilities);
const capabilityNames = [
  "audio",
  "liveActivity",
  "notifications",
  "haptics",
  "device",
  "share",
  "files",
  "storage",
  "lifecycle",
] as const;
const sensitive = new Set<NativeCapability>(["audio", "liveActivity", "notifications"]);

export function createMobileBridgeAdapter(
  baseUrl: string,
  returnPath: string,
): NativeBridgeAdapter & {
  reset(): void;
  subscribe(listener: (event: NativeEvent) => void): () => void;
} {
  const owner = new URL(baseUrl).origin + new URL(baseUrl).pathname.replace(/\/$/, "");
  const grants = new Set<NativeCapability>();
  const notifications = new Set<string>();
  const prompts = new Map<NativeCapability, Promise<"unavailable" | "denied" | "granted">>();
  let generation = 0;
  const supported = async () => {
    const caps = await native?.capabilities();
    const capabilities = new Set<NativeCapability>([
      "haptics",
      "notifications",
      "device",
      "lifecycle",
    ]);
    if (caps?.audio) capabilities.add("audio");
    if (caps?.liveActivity) capabilities.add("liveActivity");
    return capabilities;
  };
  const foreground = () => {
    if (AppState.currentState !== "active")
      throw new BridgeError("NOT_FOREGROUND", "Open the shell to use this capability.");
  };
  const consent = async (capability: NativeCapability) => {
    const current = generation;
    if (!(await supported()).has(capability)) return "unavailable" as const;
    if (!sensitive.has(capability)) return "granted" as const;
    if (
      capability === "notifications" &&
      (await Notifications.getPermissionsAsync()).status === "denied"
    )
      return "denied" as const;
    const os = await native?.capabilities();
    if (current !== generation) throw new BridgeError("CANCELLED", "The app document changed.");
    if (
      (capability === "audio" && os?.microphoneDenied) ||
      (capability === "liveActivity" && !os?.liveActivityAllowed)
    )
      return "denied" as const;
    foreground();
    if (grants.has(capability)) return "granted" as const;
    const copy =
      capability === "audio"
        ? "Record microphone audio for this app? Recording continues when you switch apps or lock your phone. Stop recording from this app. If configured, audio is sent to this app's server."
        : capability === "liveActivity"
          ? "Allow this app to show its status and actions on your lock screen and Dynamic Island?"
          : "Allow this app to send local notifications?";
    const accepted = await new Promise<boolean>((resolve) =>
      Alert.alert(
        `Allow ${capability === "audio" ? "microphone recording" : capability === "liveActivity" ? "Live Activity" : "notifications"}?`,
        `${new URL(owner).pathname}\n\n${copy}`,
        [
          { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
          { text: "Allow", onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      ),
    );
    if (current !== generation) throw new BridgeError("CANCELLED", "The app document changed.");
    if (!accepted) return "denied" as const;
    if (capability === "audio" && !(await native?.requestMicrophone())) return "denied" as const;
    if (capability === "notifications") {
      if (Platform.OS === "android")
        await Notifications.setNotificationChannelAsync("hosted-apps", {
          name: "Hosted apps",
          importance: Notifications.AndroidImportance.DEFAULT,
        });
      if (!(await Notifications.requestPermissionsAsync()).granted) return "denied" as const;
    }
    if (current !== generation) throw new BridgeError("CANCELLED", "The app document changed.");
    grants.add(capability);
    return "granted" as const;
  };
  const requestPermission = (capability: NativeCapability) => {
    const existing = prompts.get(capability);
    if (existing) return existing;
    const pending = consent(capability).finally(() => {
      if (prompts.get(capability) === pending) prompts.delete(capability);
    });
    prompts.set(capability, pending);
    return pending;
  };
  const requirePermission = async (capability: NativeCapability) => {
    foreground();
    if ((await requestPermission(capability)) !== "granted")
      throw new BridgeError("PERMISSION_DENIED", "Permission was denied.");
  };
  const execute = async (request: NativeRequest): Promise<unknown> => {
    switch (request.method) {
      case "permissions.request":
        return { permission: await requestPermission(request.params.capability) };
      case "permissions.revoke": {
        generation++;
        grants.delete(request.params.capability);
        if (request.params.capability === "audio" && native) {
          const status = await native.audioStatus(owner);
          if (status.id && ["recording", "paused", "interrupted", "error"].includes(status.state))
            await native.audioCommand(owner, "stop", status.id);
        }
        if (request.params.capability === "liveActivity") await native?.liveEnd(owner, null);
        if (request.params.capability === "notifications") {
          await Promise.all(
            [...notifications].map((id) => Notifications.cancelScheduledNotificationAsync(id)),
          );
          notifications.clear();
        }
        return { ok: true };
      }
      case "audio.start": {
        if (!native) throw new BridgeError("UNSUPPORTED", "Native audio is unavailable.");
        if (!validateUpload(request.params, owner))
          throw new BridgeError(
            "INVALID_REQUEST",
            "Upload endpoint must belong to this HTTPS app mount.",
          );
        await requirePermission("audio");
        return native.audioStart(owner, JSON.stringify(request.params));
      }
      case "audio.resume":
        await requirePermission("audio");
        return native?.audioCommand(owner, "resume", request.params.id);
      case "audio.pause":
      case "audio.stop":
      case "audio.delete":
        return native?.audioCommand(owner, request.method.split(".")[1]!, request.params.id);
      case "audio.status":
        return native?.audioStatus(owner);
      case "liveActivity.start": {
        if (request.params.state.actions.some((action) => !isHostedAppUrl(action.url, owner)))
          throw new BridgeError("INVALID_REQUEST", "Activity actions must belong to this app.");
        await requirePermission("liveActivity");
        return {
          id: await native?.liveStart(owner, returnPath, JSON.stringify(request.params.state)),
        };
      }
      case "liveActivity.update":
        if (request.params.state.actions.some((action) => !isHostedAppUrl(action.url, owner)))
          throw new BridgeError("INVALID_REQUEST", "Activity actions must belong to this app.");
        await native?.liveUpdate(owner, request.params.id, JSON.stringify(request.params.state));
        return { ok: true };
      case "liveActivity.end":
        await native?.liveEnd(owner, request.params.id);
        return { ok: true };
      case "haptics.impact":
        foreground();
        await Haptics.impactAsync(
          {
            light: Haptics.ImpactFeedbackStyle.Light,
            medium: Haptics.ImpactFeedbackStyle.Medium,
            heavy: Haptics.ImpactFeedbackStyle.Heavy,
          }[request.params.style],
        );
        return { ok: true };
      case "notifications.schedule": {
        await requirePermission("notifications");
        const id = await Notifications.scheduleNotificationAsync({
          content: { title: request.params.title, body: request.params.body },
          trigger: {
            type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
            seconds: request.params.seconds,
            ...(Platform.OS === "android" ? { channelId: "hosted-apps" } : {}),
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
  };
  return {
    reset() {
      generation++;
      grants.clear();
      prompts.clear();
    },
    subscribe(listener) {
      const audio = native?.addListener("onAudioStatus", (event) => {
        if (event.owner === owner && AppState.currentState === "active")
          listener({ capability: "audio", value: event.status });
      });
      const appState = AppState.addEventListener("change", (state) => {
        if (state === "active")
          void native
            ?.audioStatus(owner)
            .then((value) => listener({ capability: "audio", value }))
            .catch(() => undefined);
      });
      return () => {
        audio?.remove();
        appState.remove();
      };
    },
    async capabilities() {
      const available = await supported();
      const os = await native?.capabilities();
      const notificationPermission = await Notifications.getPermissionsAsync();
      const capabilities = Object.fromEntries(
        capabilityNames.map((capability) => [
          capability,
          {
            supported: available.has(capability),
            permission: !available.has(capability)
              ? "unavailable"
              : (capability === "audio" && os?.microphoneDenied) ||
                  (capability === "liveActivity" && !os?.liveActivityAllowed) ||
                  (capability === "notifications" && notificationPermission.status === "denied")
                ? "denied"
                : sensitive.has(capability) && !grants.has(capability)
                  ? "prompt"
                  : "granted",
          },
        ]),
      );
      return decodeCapabilities({
        version: 1,
        platform: Platform.OS === "ios" ? "ios" : "android",
        capabilities,
        methods: Object.keys(nativeMethodParams).filter((method) => {
          if (
            [
              "notifications.registerPush",
              "share.open",
              "files.pick",
              "storage.get",
              "storage.set",
              "storage.remove",
            ].includes(method)
          )
            return false;
          const capability = method.split(".")[0] as NativeCapability;
          return !capabilityNames.includes(capability) || available.has(capability);
        }),
      });
    },
    async execute(request) {
      try {
        return await execute(request);
      } catch (error) {
        if (error instanceof BridgeError) throw error;
        const code =
          error instanceof Error
            ? error.message.match(
                /\b(UNSUPPORTED|PERMISSION_DENIED|NOT_FOREGROUND|BUSY|NOT_FOUND|INVALID_STATE|INVALID_REQUEST|FORBIDDEN_ORIGIN)\b/,
              )?.[1]
            : undefined;
        throw new BridgeError(
          isErrorCode(code) ? code : "IO_ERROR",
          code ?? "Native operation failed.",
        );
      }
    },
  };
}
