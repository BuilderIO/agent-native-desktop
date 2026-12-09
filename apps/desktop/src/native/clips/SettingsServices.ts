import { Option, Schema } from "effect";
import { safeFeatureConfig, SettingsError, type Cookie, type Session } from "./SettingsBackend.ts";
import type { SettingsSnapshot, SignInSnapshot } from "./ui/settings/bridge-protocol.ts";

type Rect = { id: string; x: number; y: number; width: number; height: number };
export interface FeatureConfig {
  configVersion?: number;
  clipsEnabled?: boolean;
  meetingsEnabled?: boolean;
  voiceEnabled?: boolean;
  voiceCleanupEnabled?: boolean;
  launchAtLoginEnabled?: boolean;
  autoHidePopoverEnabled?: boolean;
  meetingTranscriptionMode?: "manual" | "ask" | "auto";
  localRecordingMode?: "off" | "composed" | "separate";
  showMeetingWidgetEnabled?: boolean;
  showInScreenCapture?: boolean;
  whisperModelEnabled?: boolean;
  whisperModelId?: string;
  regionGuides?: { enabled?: boolean; alwaysVisible?: boolean; rects?: Rect[] };
  screenMemory?: {
    enabled?: boolean;
    paused?: boolean;
    retentionHours?: number;
    maxBytes?: number;
    segmentSeconds?: number;
    sampleIntervalSeconds?: number;
    captureMode?: "visuals" | "visuals-audio";
    reviewBeforeSending?: boolean;
    autoPreviewBeforeSending?: boolean;
    agentClipRetention?: "forever" | "24-hours" | "7-days" | "30-days";
    excludedBundleIds?: string[];
    excludePrivateWindows?: boolean;
  };
}
export type NativeCommand =
  | {
      command: "screen_memory_install_agent_connection";
      payload: { client: "codex" | "claude-code" };
    }
  | { command: "screen_memory_export_recent"; payload: { minutes: number } }
  | { command: "whisper_model_delete"; payload: { modelId: string } }
  | {
      command:
        | "screen_memory_open_folder"
        | "screen_memory_delete_all"
        | "show_region_guide_editor"
        | "whisper_model_download";
      payload?: never;
    };
export type ServiceAction =
  | "provider.connect"
  | "rewind.docs"
  | "rewind.prompt.copy"
  | "rewind.open"
  | "drafts.open"
  | "logs.open";
/** Methods must perform real operations. setFeatureConfig must be atomic on rejection. */
export interface SettingsServices {
  readSnapshot(session: Session): Promise<Omit<SettingsSnapshot, "preferences">>;
  readSignIn(session: Session): Promise<SignInSnapshot>;
  getFeatureConfig(session: Session): Promise<FeatureConfig>;
  setFeatureConfig(session: Session, config: FeatureConfig): Promise<void>;
  chooseRewindExcludedApps(session: Session): Promise<string[]>;
  native(session: Session, input: NativeCommand): Promise<void>;
  update(session: Session, action: "check" | "install"): Promise<void>;
  action(session: Session, action: ServiceAction): Promise<void>;
}
const obj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).every((k) => keys.includes(k));
const ids = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length <= 1000 &&
  v.every((x) => typeof x === "string" && x.length > 0 && x.length <= 512);
const same = (a: unknown, b: unknown): boolean => {
  if (obj(a) && obj(b)) return Object.keys(a).every((k) => same(a[k], b[k]));
  return JSON.stringify(a) === JSON.stringify(b);
};
export function validateSnapshot(v: unknown): asserts v is Omit<SettingsSnapshot, "preferences"> {
  if (
    !obj(v) ||
    !obj(v.general) ||
    !obj(v.general.update) ||
    !obj(v.recording) ||
    !obj(v.advanced) ||
    !obj(v.dictation) ||
    !obj(v.labs) ||
    typeof v.meetingsEnabled !== "boolean" ||
    typeof v.dictationEnabled !== "boolean"
  )
    throw new SettingsError("invalid_response");
  const a = v.advanced,
    l = v.labs,
    g = v.general;
  if (!obj(g.update)) throw new SettingsError("invalid_response");
  if (
    typeof g.launchAtLogin !== "boolean" ||
    typeof g.hideWhenInactive !== "boolean" ||
    typeof g.canOpenPrivacySettings !== "boolean" ||
    !Array.isArray(g.accessRows) ||
    typeof g.update.busy !== "boolean" ||
    typeof g.update.label !== "string" ||
    typeof g.update.description !== "string" ||
    typeof v.recording.captureControlsLocked !== "boolean" ||
    typeof a.serverUrl !== "string" ||
    typeof a.builderConnected !== "boolean" ||
    typeof a.builderConnecting !== "boolean" ||
    typeof a.providerKeySet !== "boolean" ||
    !(a.signedInAs === null || typeof a.signedInAs === "string") ||
    !Array.isArray(a.whisperModels) ||
    !Array.isArray(a.deletableModels) ||
    typeof l.signedIn !== "boolean" ||
    !Array.isArray(l.values) ||
    !(l.error === null || typeof l.error === "string") ||
    !(v.rewind === null || obj(v.rewind))
  )
    throw new SettingsError("invalid_response");
  if (
    !l.values.every(
      (x: unknown) =>
        obj(x) &&
        typeof x.key === "string" &&
        typeof x.description === "string" &&
        typeof x.enabled === "boolean",
    )
  )
    throw new SettingsError("invalid_response");
  if (v.meetings !== undefined) {
    const m = v.meetings;
    if (
      !obj(m) ||
      typeof m.enabled !== "boolean" ||
      !["manual", "ask", "auto"].includes(String(m.transcriptionMode)) ||
      typeof m.notificationsEnabled !== "boolean"
    )
      throw new SettingsError("invalid_response");
  }
  const r = v.recording,
    d = v.dictation;
  const hasTypes = (x: Record<string, unknown>, keys: string[], type: string) =>
    keys.every((key) => typeof x[key] === type);
  if (
    !hasTypes(r, ["isMac", "voiceCleanupEnabled", "cameraCutout"], "boolean") ||
    !hasTypes(r, ["recordShortcut", "cancelShortcut", "pauseShortcut"], "string") ||
    !["off", "composed", "separate"].includes(String(r.localRecordingMode)) ||
    !hasTypes(d, ["isMac", "enabled"], "boolean") ||
    !hasTypes(d, ["customShortcut", "shortcut", "mode"], "string") ||
    !["fn", "cmd-shift-space", "ctrl-shift-space", "custom", "both"].includes(String(d.shortcut)) ||
    !["push-to-talk", "toggle"].includes(String(d.mode)) ||
    !hasTypes(
      a,
      [
        "isMac",
        "whisperEnabled",
        "regionGuidesEnabled",
        "regionGuidesAlwaysVisible",
        "showInScreenCapture",
      ],
      "boolean",
    ) ||
    !hasTypes(a, ["voiceInstructions", "whisperModelId", "popoverShortcut"], "string") ||
    typeof a.regionGuideCount !== "number" ||
    !["native", "whisper", "builder", "byok"].includes(String(a.transcriptionMode)) ||
    !["gemini", "groq"].includes(String(a.keyProvider)) ||
    !(a.whisperStatus === null || obj(a.whisperStatus))
  )
    throw new SettingsError("invalid_response");
  if (
    !g.accessRows.every(
      (x: unknown) =>
        obj(x) &&
        hasTypes(x, ["key", "label", "description"], "string") &&
        (typeof x.granted === "boolean" || x.granted === null),
    )
  )
    throw new SettingsError("invalid_response");
  if (
    !a.whisperModels.every((x: unknown) => obj(x) && hasTypes(x, ["id", "label"], "string")) ||
    !a.deletableModels.every(
      (x: unknown) =>
        obj(x) && hasTypes(x, ["id", "title"], "string") && typeof x.sizeMb === "number",
    )
  )
    throw new SettingsError("invalid_response");
  if (v.rewind !== null) {
    const w = v.rewind;
    if (
      !obj(w) ||
      !obj(w.screenMemory) ||
      !obj(w.rewindStatusPresentation) ||
      !hasTypes(
        w,
        [
          "available",
          "screenMemoryConfigBusy",
          "captureControlsLocked",
          "excludedAppsBusy",
          "rewindAgentPromptCopied",
          "screenMemoryBusy",
        ],
        "boolean",
      ) ||
      !Array.isArray(w.excludedAppGroups) ||
      !Array.isArray(w.rewindEgressEvents) ||
      !Array.isArray(w.screenMemorySegments) ||
      typeof w.screenMemoryTotalBytes !== "number" ||
      !hasTypes(
        w.screenMemory,
        ["enabled", "paused", "reviewBeforeSending", "autoPreviewBeforeSending"],
        "boolean",
      ) ||
      typeof w.screenMemory.retentionHours !== "number" ||
      typeof w.screenMemory.maxBytes !== "number" ||
      !["visuals", "visuals-audio"].includes(String(w.screenMemory.captureMode)) ||
      !["forever", "24-hours", "7-days", "30-days"].includes(
        String(w.screenMemory.agentClipRetention),
      ) ||
      !w.rewindEgressEvents.every(
        (x: unknown) =>
          obj(x) &&
          hasTypes(x, ["requestId", "state", "displayTime"], "string") &&
          (typeof x.occurredAt === "string" || typeof x.occurredAt === "number") &&
          typeof x.evidenceCount === "number",
      )
    )
      throw new SettingsError("invalid_response");
  }
}
const decodeInstallTarget = Schema.decodeUnknownOption(
  Schema.Struct({ client: Schema.Literals(["codex", "claude-code"]) }),
);
export function validateNative(command: unknown, payload: unknown): NativeCommand {
  if (
    command === "screen_memory_install_agent_connection" &&
    obj(payload) &&
    exact(payload, ["client"])
  ) {
    const decoded = decodeInstallTarget(payload);
    if (Option.isSome(decoded)) return { command, payload: decoded.value };
  }
  if (
    command === "screen_memory_export_recent" &&
    obj(payload) &&
    exact(payload, ["minutes"]) &&
    typeof payload.minutes === "number" &&
    Number.isInteger(payload.minutes) &&
    payload.minutes > 0 &&
    payload.minutes <= 1440
  )
    return { command, payload: { minutes: payload.minutes } };
  if (
    command === "whisper_model_delete" &&
    obj(payload) &&
    exact(payload, ["modelId"]) &&
    typeof payload.modelId === "string" &&
    payload.modelId.length > 0 &&
    safeFeatureConfig({ whisperModelId: payload.modelId })
  )
    return { command, payload: { modelId: payload.modelId } };
  if (
    (command === "screen_memory_open_folder" ||
      command === "screen_memory_delete_all" ||
      command === "show_region_guide_editor" ||
      command === "whisper_model_download") &&
    payload === undefined
  )
    return { command };
  throw new SettingsError("invalid");
}
export function createServiceCoordinator(
  services: SettingsServices,
  session: () => Session,
  isCurrent: () => boolean,
) {
  let tail: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(fn: () => Promise<T>) => {
    const result = tail.then(fn, fn);
    tail = result.catch(() => {});
    return result;
  };
  async function fenced<T>(
    work: (s: Session, check: () => void) => Promise<T>,
    mutating = false,
  ): Promise<T> {
    if (!isCurrent()) throw new SettingsError("session_changed");
    const s = session();
    let changed = false;
    const listener = (_event: unknown, cookie: Cookie) => {
      // Preference cookies can change while the authenticated account stays the same.
      if (!cookie.httpOnly) return;
      const d = cookie.domain?.replace(/^\./, "").toLowerCase();
      if (!d || d === "agent-native.com" || d.endsWith(".agent-native.com")) changed = true;
    };
    const check = () => {
      if (!isCurrent() || session() !== s || changed) throw new SettingsError("session_changed");
    };
    s.cookies.on("changed", listener);
    let completed = false;
    try {
      check();
      const result = await work(s, check);
      completed = true;
      check();
      return result;
    } catch (e) {
      if (e instanceof SettingsError && e.code === "outcome_uncertain") throw e;
      if (mutating && completed) throw new SettingsError("outcome_uncertain");
      check();
      if (e instanceof SettingsError) throw e;
      throw new SettingsError("operation_failed");
    } finally {
      s.cookies.removeListener("changed", listener);
    }
  }
  async function writeAndVerify(
    s: Session,
    config: FeatureConfig,
    check: () => void,
    expected: unknown,
  ) {
    await services.setFeatureConfig(s, config);
    try {
      check();
      const readback = await services.getFeatureConfig(s);
      check();
      if (!safeFeatureConfig(readback) || !same(expected, readback))
        throw new SettingsError("invalid_response");
    } catch {
      throw new SettingsError("outcome_uncertain");
    }
  }
  async function patch(patch: unknown) {
    if (!obj(patch) || Object.keys(patch).length !== 1 || !safeFeatureConfig(patch))
      throw new SettingsError("invalid");
    const key = Object.keys(patch)[0];
    if (
      !key ||
      ![
        "voiceCleanupEnabled",
        "voiceEnabled",
        "localRecordingMode",
        "showInScreenCapture",
        "whisperModelEnabled",
        "whisperModelId",
        "regionGuides",
        "screenMemory",
      ].includes(key)
    )
      throw new SettingsError("invalid");
    return enqueue(() =>
      fenced(async (s, check) => {
        const previous = await services.getFeatureConfig(s);
        check();
        if (!safeFeatureConfig(previous)) throw new SettingsError("invalid_response");
        const nested = (key === "regionGuides" || key === "screenMemory") && obj(patch[key]);
        const next = {
          ...previous,
          ...patch,
          ...(nested
            ? { [key]: { ...(obj(previous[key]) ? previous[key] : {}), ...(patch[key] as object) } }
            : {}),
        };
        if (!safeFeatureConfig(next)) throw new SettingsError("invalid");
        await writeAndVerify(s, next, check, patch);
      }),
    );
  }
  async function removeExcluded(bundleIds: unknown) {
    if (!ids(bundleIds)) throw new SettingsError("invalid");
    return enqueue(() =>
      fenced(async (s, check) => {
        const old = await services.getFeatureConfig(s);
        check();
        if (
          !safeFeatureConfig(old) ||
          !old.screenMemory ||
          !ids(old.screenMemory.excludedBundleIds)
        )
          throw new SettingsError("invalid_response");
        const next = {
          ...old,
          screenMemory: {
            ...old.screenMemory,
            excludedBundleIds: old.screenMemory.excludedBundleIds.filter(
              (id) => !bundleIds.includes(id),
            ),
          },
        };
        await writeAndVerify(s, next, check, { screenMemory: next.screenMemory });
      }),
    );
  }
  async function chooseExcluded() {
    return enqueue(() =>
      fenced(async (s, check) => {
        const selected = await services.chooseRewindExcludedApps(s);
        check();
        if (!ids(selected)) throw new SettingsError("invalid_response");
        const old = await services.getFeatureConfig(s);
        check();
        if (
          !safeFeatureConfig(old) ||
          !old.screenMemory ||
          !ids(old.screenMemory.excludedBundleIds)
        )
          throw new SettingsError("invalid_response");
        const next = {
          ...old,
          screenMemory: {
            ...old.screenMemory,
            excludedBundleIds: Array.from(
              new Set([...old.screenMemory.excludedBundleIds, ...selected]),
            ),
          },
        };
        await writeAndVerify(s, next, check, { screenMemory: next.screenMemory });
      }),
    );
  }
  return { fenced, patch, removeExcluded, chooseExcluded };
}
