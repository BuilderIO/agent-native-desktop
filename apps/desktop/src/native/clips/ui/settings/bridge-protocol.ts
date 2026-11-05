import type { PreferenceKey, Preferences, NativeOperation } from "../../SettingsBackend.ts";
import type { UpdatesBridge } from "../lib/update-store.ts";
import type { RecordingSettingsProps } from "./recording-settings.tsx";
import type { AdvancedSettingsProps } from "./advanced-settings.tsx";
import type { DictationSettingsProps } from "./dictation-settings.tsx";
import type { RewindSettingsProps } from "./rewind-settings.tsx";
import type { LabOption } from "./labs-settings.tsx";

type FunctionKeys<T> = {
  [K in keyof T]-?: T[K] extends (...args: never[]) => unknown ? K : never;
}[keyof T];
type SnapshotPart<T> = Omit<T, FunctionKeys<T>>;
export interface SettingsSnapshot {
  preferences: Preferences;
  general: {
    launchAtLogin: boolean;
    hideWhenInactive: boolean;
    canOpenPrivacySettings: boolean;
    accessRows: Array<{ key: string; label: string; description: string; granted: boolean | null }>;
    update: {
      label: string;
      description: string;
      action?: "check" | "install";
      busy: boolean;
      error?: string;
    };
  };
  recording: SnapshotPart<RecordingSettingsProps>;
  advanced: Omit<SnapshotPart<AdvancedSettingsProps>, "builderConnectControl">;
  dictation: SnapshotPart<DictationSettingsProps>;
  rewind:
    | (Omit<SnapshotPart<RewindSettingsProps>, "rewindEgressEvents"> & {
        rewindEgressEvents: Array<{
          requestId: string;
          state: string;
          occurredAt: string | number;
          displayTime: string;
          evidenceCount: number;
        }>;
      })
    | null;
  labs: { signedIn: boolean; values: LabOption[]; error: string | null };
  meetingsEnabled: boolean;
  dictationEnabled: boolean;
  /**
   * Feature-config values behind the Meetings settings pane. Optional so a service that
   * has not been extended yet still validates; the pane falls back to the defaults the
   * source uses (enabled state from meetingsEnabled, "ask", notifications on).
   */
  meetings?: {
    enabled: boolean;
    transcriptionMode: "manual" | "ask" | "auto";
    notificationsEnabled: boolean;
  };
}
export interface SignInSnapshot {
  serverHost: string;
  serverReachable: boolean;
}
export type SettingsOperation =
  | { operation: "snapshot" }
  | { operation: "signin.snapshot" }
  | { operation: "preference.set"; key: PreferenceKey; value: boolean | string }
  | { operation: "login.set"; enabled: boolean }
  | { operation: "feature.patch"; patch: Record<string, unknown> }
  | { operation: "native"; command: NativeOperation; payload?: unknown }
  | { operation: "permission.open"; key: string }
  | { operation: "update"; action: "check" | "install" }
  | { operation: "labs.set"; key: string; enabled: boolean }
  | { operation: "provider.key"; provider: "gemini" | "groq"; value: string }
  | { operation: "provider.connect" }
  | { operation: "origin.request"; url: string }
  | { operation: "auth.password"; email: string; password: string }
  | { operation: "auth.verify"; email: string; password: string; code: string }
  | { operation: "auth.magic.start"; email: string }
  | { operation: "auth.magic.exchange" }
  | { operation: "auth.magic.cancel" }
  | { operation: "auth.browser" }
  | { operation: "auth.identity" }
  | { operation: "auth.signout" }
  | { operation: "rewind.docs" }
  | { operation: "rewind.prompt.copy" }
  | { operation: "rewind.open" }
  | { operation: "rewind.excluded.remove"; bundleIds: string[] }
  | { operation: "drafts.open" }
  | { operation: "logs.open" };
export interface SettingsBridge {
  request(command: "settings", payload: SettingsOperation): Promise<unknown>;
  request(command: "settingsResize", payload: { height: number }): Promise<unknown>;
  /** Source renderUpdateControl: the Updates row checks and installs over the update channels. */
  updates?: UpdatesBridge;
}
export function settingsBridge(): SettingsBridge {
  return (window as unknown as { recorder: SettingsBridge }).recorder;
}
const messages = {
  refused: "The request was refused. No further action was taken.",
  approval_required: "Workspace approval is required before this can continue.",
  session_changed: "The active account changed. Reopen settings to continue.",
  unauthenticated: "Sign in to continue.",
  outcome_uncertain:
    "The change may have been saved. Reload settings to check before trying again.",
};
export class SettingsRequestError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    // Source app.tsx:6224 shows the server's own sentence for a rejected sign-in or 2FA attempt;
    // the host only supplies it for those endpoints, so every other code keeps the copy below.
    super(
      message ||
        (Object.hasOwn(messages, code)
          ? messages[code as keyof typeof messages]
          : "That didn’t work. Please try again."),
    );
    this.code = code;
  }
}
export function settingsErrorMessage(error: unknown, fallback: string) {
  return error instanceof SettingsRequestError ? error.message : fallback;
}
export async function invoke<T>(bridge: SettingsBridge, payload: SettingsOperation): Promise<T> {
  try {
    const result = await bridge.request("settings", payload);
    if (result && typeof result === "object" && "ok" in result) {
      if (result.ok === false && "code" in result && typeof result.code === "string")
        throw new SettingsRequestError(
          result.code,
          "message" in result && typeof result.message === "string" ? result.message : undefined,
        );
      if (result.ok === true && "value" in result) return result.value as T;
    }
    throw new SettingsRequestError("invalid_response");
  } catch (error) {
    if (error instanceof SettingsRequestError) throw error;
    throw new SettingsRequestError("operation_failed");
  }
}
