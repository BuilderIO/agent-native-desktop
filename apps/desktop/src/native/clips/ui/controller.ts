import { useSyncExternalStore } from "react";
import { loadCaptureSetup } from "./lib/capture-preferences.ts";
import { compactVoiceShortcutLabel } from "./lib/voice-shortcut.ts";
import { isMacPlatform } from "./lib/platform.ts";
import {
  getUpdateStore,
  installUpdateStore,
  subscribeUpdateStore,
  type UpdatesBridge,
} from "./lib/update-store.ts";

export const element = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
export const click = (id: string) => element(id).click();
export function change(id: string, value: string) {
  const input = element<HTMLSelectElement>(id);
  input.value = value;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  refresh();
}
const options = (id: string) =>
  Array.from(element<HTMLSelectElement>(id).options)
    .filter((item) => item.value)
    .map((item) => ({ id: item.value, label: item.textContent || "" }));
export function readRecorderState() {
  return {
    camera: element("camera").getAttribute("aria-pressed") === "true",
    mic: element("mic").getAttribute("aria-pressed") === "true",
    cameraId: element<HTMLSelectElement>("camera-device").value,
    micId: element<HTMLSelectElement>("mic-device").value,
    cameras: options("camera-device"),
    mics: options("mic-device"),
    sources: options("source"),
    sourceId: element<HTMLSelectElement>("source").value,
    capture: element<HTMLSelectElement>("mode").value,
    disabled: element<HTMLButtonElement>("start").disabled,
    phase:
      element("popover").getAttribute("data-recorder-phase") ||
      element("start").getAttribute("data-recorder-phase") ||
      "idle",
    label: element("start-label").textContent || "Start recording",
    confirm: element("mic-off").hasAttribute("open"),
    retry: element("error").getAttribute("data-retry") || "sources",
    error: element("error").hidden ? "" : element("error").textContent || "",
    message: element("message").hidden ? "" : element("message").textContent || "",
    recovery: !element("recovery").hidden,
    recoveryRetained: element("recovery").getAttribute("data-retained") === "true",
    retryUpload: !element("retry").hidden,
    copy: !element("copy").hidden,
    save: !element("save").hidden,
    region: !element("region").hidden,
    localRecordingMode: featureConfig?.localRecordingMode ?? "off",
    // Source authStatus === "authed" (app.tsx 1263). The host answers from the real session;
    // until it does we keep the source's optimistic default so a signed-in popover does not
    // flash a disabled start button.
    authed,
    // Source voiceDictationEnabled: the Clips voice lab (which defaults on) plus
    // featureConfig.voiceEnabled !== false (app.tsx 1363).
    voiceDictationEnabled: featureConfig?.voiceEnabled !== false,
    // Source app.tsx:5544: the Dictate hint names the user's configured voice shortcut.
    voiceShortcutLabel: compactVoiceShortcutLabel(
      voiceShortcutConfig?.voiceShortcut ?? "fn",
      voiceShortcutConfig?.voiceCustomShortcut ?? "",
      voiceShortcutConfig?.isMac ?? isMacPlatform(),
    ),
    // Source StorageConnectionBanner gate (app.tsx 5518): local mode off + signed in (the popover
    // only shows when signed in) + storage not configured.
    storageMissing:
      (featureConfig?.localRecordingMode ?? "off") === "off" && storageConfigured === false,
    // Source app.tsx:5342 renders <UpdateBanner /> in the recorder home; the shell's update
    // state is mapped onto the source's UpdateStatus union (ui/lib/update-status.ts).
    update: getUpdateStore().status,
  };
}
// The current Clips app keeps local recording mode in the local feature config (source
// config.rs feature-config.json); the host serves it over the recorder bridge.
let featureConfig: { localRecordingMode?: string; voiceEnabled?: boolean } | undefined;
let voiceShortcutConfig:
  | { voiceShortcut?: string; voiceCustomShortcut?: string; isMac?: boolean }
  | undefined;
let storageConfigured: boolean | undefined;
let authed = true;
type RecorderState = ReturnType<typeof readRecorderState>;
let snapshot: RecorderState;
let key = "";
const listeners = new Set<() => void>();
function refresh() {
  const next = readRecorderState();
  const nextKey = JSON.stringify(next);
  if (key === nextKey) return;
  key = nextKey;
  snapshot = next;
  for (const listener of listeners) listener();
}
// Host-owned values the popover renders (local recording mode/voice, storage, session); re-read on
// show because the host can change them while this window is hidden. `trustUnauthed` is true only
// for the first read: a later false may be a network hiccup, and the engine already refuses a start
// with a session-expired banner, so a refresh must not disable the start control on one.
export function refreshHostState(trustUnauthed: boolean) {
  void bridge()
    .request("featureConfig")
    .then((value) => {
      if (value && typeof value === "object")
        featureConfig = value as { localRecordingMode?: string; voiceEnabled?: boolean };
      refresh();
    })
    .catch(() => {});
  void bridge()
    .request("storageStatus")
    .then((value) => {
      if (value && typeof value === "object")
        storageConfigured = (value as { configured?: boolean }).configured === true;
      refresh();
    })
    .catch(() => {});
  void bridge()
    .request("authStatus")
    .then((value) => {
      const reported =
        value && typeof value === "object" ? (value as { authed?: unknown }).authed : undefined;
      if (reported === true || (reported === false && trustUnauthed)) authed = reported;
      refresh();
    })
    .catch(() => {});
  void bridge()
    .request("preferences")
    .then((value) => {
      if (value && typeof value === "object")
        voiceShortcutConfig = value as {
          voiceShortcut?: string;
          voiceCustomShortcut?: string;
          isMac?: boolean;
        };
      refresh();
    })
    .catch(() => {});
}

/** Source app.tsx:1100: micOn is seeded from storage (default true) and the page enables or disables the
 *  microphone to match. Returns which way the toggle has to move, or null when it already matches; split
 *  out so the decision is testable without a DOM. */
export function micSeedDecision(
  storedMicOn: boolean,
  currentUiState: string | null,
): "on" | "off" | null {
  const on = currentUiState === "checked";
  if (storedMicOn && !on) return "on";
  if (!storedMicOn && on) return "off";
  return null;
}
/** The controller's install is the first thing that runs before a person can interact and it sits
 *  outside React's effect rules, so the stored mic choice is seeded here. */
function seedStoredMic() {
  const toggle = document.getElementById("mic");
  const decision = micSeedDecision(
    loadCaptureSetup(window.localStorage).micOn,
    toggle?.getAttribute("data-state") ?? null,
  );
  if (decision) toggle?.click();
  // An observation point for the harness and for anyone debugging: the seed ran, and what it decided.
  // Without this the click is invisible from outside the page (the row reflects engine state).
  document.documentElement.dataset.clipsMicSeeded = decision ?? "kept";
}
export function installController() {
  refresh();
  refreshHostState(true);
  installUpdateStore();
  seedStoredMic();
  subscribeUpdateStore(() => {
    try {
      refresh();
    } catch {
      // The popover DOM is already gone (window closing); there is nothing to repaint.
    }
  });
  const observer = new MutationObserver(refresh);
  observer.observe(element("popover"), {
    attributes: true,
    childList: true,
    subtree: true,
    characterData: true,
  });
  window.addEventListener("unload", () => observer.disconnect(), { once: true });
}
export function useRecorder() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => snapshot,
  );
}
export type RecorderBridge = {
  request(command: string, payload?: unknown): Promise<unknown>;
  onCommand(listener: (command: string) => void): () => void;
  updates?: UpdatesBridge;
};
export const bridge = () => (window as unknown as { recorder: RecorderBridge }).recorder;
