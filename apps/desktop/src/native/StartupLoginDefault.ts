import type { FirstLaunchProvenance } from "../app/FirstLaunchProvenance.ts";

/**
 * Startup-scoped status for the launch-at-login default. It must never be routed
 * through the voice status (QA #46): only a `voice`-sourced error is a voice
 * error, so startup failures stay `other`-scoped and separate.
 */
export type StartupLoginStatus =
  | { readonly state: "enabled" | "disabled" | "unknown" }
  | { readonly state: "error"; readonly message: string };

export const STARTUP_LOGIN_SAVE_FAILED = "Could not record the first launch";
export const STARTUP_LOGIN_STATUS_UNAVAILABLE = "Launch at login status is unavailable";

/** macOS can refuse a write without throwing. Never infer the current state from a prior request. */
export function createLoginItem(input: {
  readonly read: () => boolean;
  readonly write: (enabled: boolean) => void;
}) {
  const read = () => {
    try {
      return input.read();
    } catch {
      return undefined;
    }
  };
  const set = (enabled: boolean) => {
    try {
      input.write(enabled);
      return read() === enabled;
    } catch {
      return false;
    }
  };
  return {
    read,
    set,
    toggle() {
      const current = read();
      return current !== undefined && set(!current);
    },
  };
}

/** Read the OS choice even on first run. Only an explicit user action can change it. */
export function resolveStartupLogin(input: {
  readonly provenance: FirstLaunchProvenance;
  readonly isPackaged: boolean;
  readonly read: () => boolean;
  readonly persistMarker: (launchAtLogin: boolean) => void;
}): { readonly enabled: boolean; readonly status: StartupLoginStatus } {
  let current: boolean;
  try {
    current = input.read();
  } catch {
    return { enabled: false, status: { state: "unknown" } };
  }
  if (input.isPackaged && input.provenance === "fresh") {
    try {
      input.persistMarker(current);
    } catch {
      return {
        enabled: current,
        status: { state: "error", message: STARTUP_LOGIN_SAVE_FAILED },
      };
    }
  }
  return { enabled: current, status: { state: current ? "enabled" : "disabled" } };
}
