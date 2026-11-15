import type { FirstLaunchProvenance } from "../app/FirstLaunchProvenance.ts";

/**
 * Startup-scoped status for the launch-at-login default. It must never be routed
 * through the voice status (QA #46): only a `voice`-sourced error is a voice
 * error, so startup failures stay `other`-scoped and separate.
 */
export type StartupLoginStatus =
  | { readonly state: "enabled" | "disabled" | "unknown" }
  | { readonly state: "error"; readonly message: string };

export const STARTUP_LOGIN_SAVE_FAILED = "Launch at login could not be saved";
export const STARTUP_LOGIN_ENABLE_FAILED = "Launch at login could not be enabled";
export const STARTUP_LOGIN_STATUS_UNAVAILABLE = "Launch at login status is unavailable";

/** Launch-at-login default for a packaged install: read OS state first (a read
 * failure is `unknown`, no write), only `fresh` provenance may enable it, and the
 * durable marker is persisted before the OS call so a failed save cannot
 * re-register after a later external disable. */
export function resolveStartupLogin(input: {
  readonly provenance: FirstLaunchProvenance;
  readonly isPackaged: boolean;
  readonly read: () => boolean;
  readonly persistMarker: (launchAtLogin: boolean) => void;
  readonly enable: () => void;
}): { readonly enabled: boolean; readonly status: StartupLoginStatus } {
  let current: boolean;
  try {
    current = input.read();
  } catch {
    return { enabled: false, status: { state: "unknown" } };
  }
  const preserved = (): { readonly enabled: boolean; readonly status: StartupLoginStatus } => ({
    enabled: current,
    status: { state: current ? "enabled" : "disabled" },
  });
  if (!input.isPackaged || input.provenance !== "fresh") return preserved();
  try {
    input.persistMarker(true);
  } catch {
    return {
      enabled: current,
      status: { state: "error", message: STARTUP_LOGIN_SAVE_FAILED },
    };
  }
  if (current) return { enabled: true, status: { state: "enabled" } };
  try {
    input.enable();
  } catch {
    return {
      enabled: false,
      status: { state: "error", message: STARTUP_LOGIN_ENABLE_FAILED },
    };
  }
  let enabled: boolean;
  try {
    enabled = input.read();
  } catch {
    return {
      enabled: false,
      status: { state: "error", message: STARTUP_LOGIN_ENABLE_FAILED },
    };
  }
  return enabled
    ? { enabled: true, status: { state: "enabled" } }
    : { enabled: false, status: { state: "error", message: STARTUP_LOGIN_ENABLE_FAILED } };
}
