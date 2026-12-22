// oxlint-disable effecttsgo/node-builtin-import -- Main owns the scoped local settings file.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";

const defaultServiceBaseUrl = "https://beta.clips.agent-native.com";
type Failure =
  | "invalid"
  | "unavailable"
  | "approval_required"
  | "refused"
  | "session_changed"
  | "unauthenticated"
  | "network"
  | "invalid_response"
  | "operation_failed"
  | "outcome_uncertain";
const messages: Record<Failure, string> = {
  invalid: "Check the setting and try again.",
  unavailable: "This setting is not available yet.",
  approval_required: "This server needs workspace approval.",
  refused: "The request was refused.",
  session_changed: "The active account changed. Try again.",
  unauthenticated: "Sign in to continue.",
  network: "Could not reach the service. Try again.",
  invalid_response: "The service returned an unexpected response.",
  operation_failed: "The operation could not be completed.",
  outcome_uncertain: "This may have been saved. Reload to check.",
};
// oxlint-disable-next-line effecttsgo/extends-native-error -- crosses the settings bridge as a plain Error with a failure code.
export class SettingsError extends Error {
  readonly code: Failure;
  // Source app.tsx:6176-6185/6224 shows the server's own error text for a rejected
  // sign-in or 2FA attempt, falling back to its own sentence only when the body has none.
  // Only the auth endpoints set this; every other action keeps the sanitised sentence,
  // so the renderer's own copy stays authoritative there.
  readonly serverMessage: string | undefined;
  constructor(code: Failure, message?: string) {
    super(message || messages[code]);
    this.code = code;
    this.serverMessage = message;
    this.name = "SettingsError";
  }
}
export interface Cookie {
  domain?: string;
  httpOnly?: boolean;
}
export interface Session {
  fetch(url: string, init?: RequestInit): Promise<Response>;
  cookies: {
    on(event: "changed", listener: (event: unknown, cookie: Cookie) => void): unknown;
    removeListener(event: "changed", listener: (event: unknown, cookie: Cookie) => void): unknown;
  };
}
export type PreferenceKey =
  | "hideWhenInactive"
  | "cameraCutout"
  | "captureMode"
  | "systemAudio"
  | "cameraEnabled"
  | "microphoneEnabled"
  | "cameraId"
  | "microphoneId"
  | "voiceProvider"
  | "voiceInstructions"
  | "voiceShortcut"
  | "voiceMode"
  | "recordShortcut"
  | "cancelShortcut"
  | "pauseShortcut"
  | "popoverShortcut"
  | "voiceCustomShortcut";
export type Preferences = Partial<Record<PreferenceKey, boolean | string>>;
export type NativeOperation =
  | "get_feature_config"
  | "set_feature_config"
  | "screen_memory_status"
  | "choose_rewind_excluded_apps"
  | "resolve_rewind_excluded_apps"
  | "rewind_list_evidence_egress"
  | "screen_memory_install_agent_connection"
  | "screen_memory_export_recent"
  | "screen_memory_open_folder"
  | "screen_memory_delete_all"
  | "rewind_local_ask"
  | "rewind_replay_moment"
  | "show_region_guide_editor"
  | "whisper_model_status"
  | "whisper_models"
  | "whisper_downloaded_models"
  | "whisper_model_download"
  | "whisper_model_delete";
/** The provider the person chose on the sign-in panel; the hosted sign-in page starts that provider on arrival. */
export type SignInProvider = "google" | "chatgpt";
export interface BackendOptions {
  stateDir: string;
  /** Clips app base URL; auth paths are at its origin root, actions are app-prefixed. */
  serviceBaseUrl?: string;
  session: () => Session;
  isCurrent: () => boolean;
  // Broker must honor the signal and call assertCurrent immediately before any session write.
  openSignIn: (
    session: Session,
    context: { signal: AbortSignal; assertCurrent(): void; provider?: SignInProvider },
  ) => Promise<void>;
  // Read-only: reject unless the token belongs to expectedEmail in this session; never install it.
  validateAuthToken?: (session: Session, token: string, expectedEmail: string) => Promise<void>;
  acceptAuthToken?: (session: Session, token: string) => Promise<void>;
  requestWorkspaceApproval?: (origin: string) => Promise<void>;
  native?: (operation: NativeOperation, payload: unknown) => Promise<unknown>;
  secretBroker?: (session: Session, provider: "gemini" | "groq", value: string) => Promise<void>;
  providerStatus?: (
    session: Session,
  ) => Promise<{ native: boolean; builder: boolean; gemini: boolean; groq: boolean }>;
  getLogin?: () => Promise<boolean>;
  setLogin?: (enabled: boolean) => Promise<void>;
  registerShortcut?: (
    key: PreferenceKey,
    value: string,
    previous?: string,
  ) => Promise<void | (() => void)>;
}
const nativeOperations = new Set<NativeOperation>([
  "get_feature_config",
  "set_feature_config",
  "screen_memory_status",
  "choose_rewind_excluded_apps",
  "resolve_rewind_excluded_apps",
  "rewind_list_evidence_egress",
  "screen_memory_install_agent_connection",
  "screen_memory_export_recent",
  "screen_memory_open_folder",
  "screen_memory_delete_all",
  "rewind_local_ask",
  "rewind_replay_moment",
  "show_region_guide_editor",
  "whisper_model_status",
  "whisper_models",
  "whisper_downloaded_models",
  "whisper_model_download",
  "whisper_model_delete",
]);
const featureKeys = new Set([
  "configVersion",
  "clipsEnabled",
  "meetingsEnabled",
  "voiceEnabled",
  "voiceCleanupEnabled",
  "launchAtLoginEnabled",
  "autoHidePopoverEnabled",
  "meetingTranscriptionMode",
  "localRecordingMode",
  "showMeetingWidgetEnabled",
  "showInScreenCapture",
  "regionGuides",
  "screenMemory",
  "whisperModelEnabled",
  "whisperModelId",
]);
export function safeFeatureConfig(value: unknown): boolean {
  if (!record(value) || !Object.keys(value).every((key) => featureKeys.has(key))) return false;
  const flags = [
    "clipsEnabled",
    "meetingsEnabled",
    "voiceEnabled",
    "voiceCleanupEnabled",
    "launchAtLoginEnabled",
    "autoHidePopoverEnabled",
    "showMeetingWidgetEnabled",
    "showInScreenCapture",
    "whisperModelEnabled",
  ];
  if (!flags.every((key) => value[key] === undefined || typeof value[key] === "boolean"))
    return false;
  if (
    value.configVersion !== undefined &&
    (!Number.isInteger(value.configVersion) || (value.configVersion as number) < 0)
  )
    return false;
  if (
    value.localRecordingMode !== undefined &&
    !["off", "composed", "separate"].includes(String(value.localRecordingMode))
  )
    return false;
  if (
    value.meetingTranscriptionMode !== undefined &&
    !["manual", "ask", "auto"].includes(String(value.meetingTranscriptionMode))
  )
    return false;
  if (
    value.whisperModelId !== undefined &&
    (typeof value.whisperModelId !== "string" ||
      !/^[A-Za-z0-9._-]{0,128}$/.test(value.whisperModelId) ||
      value.whisperModelId.includes(".."))
  )
    return false;
  if (
    value.regionGuides !== undefined &&
    (!record(value.regionGuides) ||
      !Object.keys(value.regionGuides).every((k) =>
        ["enabled", "alwaysVisible", "rects"].includes(k),
      ))
  )
    return false;
  if (
    value.screenMemory !== undefined &&
    (!record(value.screenMemory) ||
      !Object.keys(value.screenMemory).every((k) =>
        [
          "enabled",
          "paused",
          "retentionHours",
          "maxBytes",
          "segmentSeconds",
          "sampleIntervalSeconds",
          "captureMode",
          "reviewBeforeSending",
          "autoPreviewBeforeSending",
          "agentClipRetention",
          "excludedBundleIds",
          "excludePrivateWindows",
        ].includes(k),
      ))
  )
    return false;
  if (record(value.regionGuides)) {
    const g = value.regionGuides;
    if (["enabled", "alwaysVisible"].some((k) => g[k] !== undefined && typeof g[k] !== "boolean"))
      return false;
    if (
      g.rects !== undefined &&
      (!Array.isArray(g.rects) ||
        g.rects.length > 100 ||
        !g.rects.every(
          (r) =>
            record(r) &&
            Object.keys(r).every((k) => ["id", "x", "y", "width", "height"].includes(k)) &&
            typeof r.id === "string" &&
            r.id.length <= 128 &&
            [r.x, r.y, r.width, r.height].every(
              (n) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1,
            ),
        ))
    )
      return false;
  }
  if (record(value.screenMemory)) {
    const m = value.screenMemory;
    if (
      [
        "enabled",
        "paused",
        "reviewBeforeSending",
        "autoPreviewBeforeSending",
        "excludePrivateWindows",
      ].some((k) => m[k] !== undefined && typeof m[k] !== "boolean")
    )
      return false;
    if (
      ["retentionHours", "maxBytes", "segmentSeconds", "sampleIntervalSeconds"].some(
        (k) =>
          m[k] !== undefined &&
          (typeof m[k] !== "number" || !Number.isFinite(m[k]) || (m[k] as number) < 0),
      )
    )
      return false;
    if (
      m.captureMode !== undefined &&
      !["visuals", "visuals-audio"].includes(String(m.captureMode))
    )
      return false;
    if (
      m.agentClipRetention !== undefined &&
      !["forever", "24-hours", "7-days", "30-days"].includes(String(m.agentClipRetention))
    )
      return false;
    if (
      m.excludedBundleIds !== undefined &&
      (!Array.isArray(m.excludedBundleIds) ||
        m.excludedBundleIds.length > 1000 ||
        !m.excludedBundleIds.every(
          (x) =>
            typeof x === "string" &&
            x.length <= 512 &&
            /^[A-Za-z0-9._-]+$/.test(x) &&
            !x.includes(".."),
        ))
    )
      return false;
  }
  return JSON.stringify(value).length <= 100000;
}
const shortcutKeys = new Set<PreferenceKey>([
  "recordShortcut",
  "cancelShortcut",
  "pauseShortcut",
  "popoverShortcut",
  "voiceCustomShortcut",
]);
const boolKeys = new Set<PreferenceKey>([
  "hideWhenInactive",
  "cameraCutout",
  "systemAudio",
  "cameraEnabled",
  "microphoneEnabled",
]);
const stringKeys = new Set<PreferenceKey>([
  "captureMode",
  "cameraId",
  "microphoneId",
  "voiceProvider",
  "voiceInstructions",
  "voiceShortcut",
  "voiceMode",
  ...shortcutKeys,
]);
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
function validatePreference(key: PreferenceKey, value: unknown): asserts value is boolean | string {
  if (boolKeys.has(key) && typeof value === "boolean") return;
  if (
    stringKeys.has(key) &&
    typeof value === "string" &&
    value.length <= (key === "voiceInstructions" ? 10000 : 512)
  ) {
    if (key === "captureMode" && !["screen", "region", "window", "camera"].includes(value))
      throw new SettingsError("invalid");
    if (key === "voiceMode" && !["push-to-talk", "toggle"].includes(value))
      throw new SettingsError("invalid");
    if (
      key === "voiceShortcut" &&
      !["fn", "cmd-shift-space", "ctrl-shift-space", "custom", "both"].includes(value)
    )
      throw new SettingsError("invalid");
    return;
  }
  throw new SettingsError("invalid");
}
function refused(value: unknown) {
  return (
    record(value) &&
    (value.approvalRequired === true ||
      value.approved === false ||
      ["refused", "denied", "approval_required", "approval-required"].includes(
        String(value.status),
      ) ||
      [value.error, value.errorCode].some(
        (v) => typeof v === "string" && /refused|denied|approval/i.test(v),
      ))
  );
}
function identity(v: unknown): string {
  if (!record(v) || typeof v.email !== "string" || !v.email.trim())
    throw new SettingsError("unauthenticated");
  return JSON.stringify([
    v.email.trim().toLowerCase(),
    v.userId ?? v.authUserId ?? null,
    v.orgId ?? null,
  ]);
}
export function createSettingsBackend(options: BackendOptions) {
  const appBase = (options.serviceBaseUrl ?? defaultServiceBaseUrl).replace(/\/+$/, "");
  const origin = new URL(appBase).origin;
  const appHost = new URL(appBase).hostname;
  // Labs keeps the workspace auth session at the origin root while app actions sit under the path.
  const auth = (path: string) => new URL(path, origin).href;
  const app = (path: string) => `${appBase}/${path.replace(/^\/+/, "")}`;
  const isAuthCookieChange = (cookie: Cookie) => {
    if (!cookie.httpOnly) return false;
    const domain = cookie.domain?.replace(/^\./, "").toLowerCase();
    return (
      !domain ||
      domain === appHost ||
      domain === "clips.agent-native.com" ||
      domain === "beta.clips.agent-native.com" ||
      domain === "agent-native.com"
    );
  };
  const prefsFile = NodePath.join(options.stateDir, "clips-recorder", "settings.json");
  let prefsTail: Promise<unknown> = Promise.resolve();
  let authGeneration = 0;
  let magicAccepting = 0;
  let browserController: AbortController | undefined;
  let disposed = false;
  const abortBrowser = () => {
    browserController?.abort();
    browserController = undefined;
  };
  let authFlow: { session: Session; flowId: string; verifier: string; email: string } | undefined;
  const session = (): Session => {
    if (disposed || !options.isCurrent()) throw new SettingsError("session_changed");
    try {
      return options.session();
    } catch {
      throw new SettingsError("unavailable");
    }
  };
  const current = (expected: Session) => {
    if (!options.isCurrent() || session() !== expected) throw new SettingsError("session_changed");
  };
  async function request(
    s: Session,
    url: string,
    init: RequestInit = {},
    mutating = false,
    signedOutOn401 = false,
    // Source app.tsx:6176-6185/6224 shows the server's own text for a rejected sign-in or 2FA
    // attempt. Other actions deliberately sanitise backend text (see the refusal test), so only
    // the auth endpoints opt in.
    showServerError = false,
  ): Promise<unknown> {
    current(s);
    let res: Response;
    try {
      res = await s.fetch(url, {
        ...init,
        credentials: "include",
        redirect: "error",
      });
    } catch {
      if (mutating) throw new SettingsError("outcome_uncertain");
      current(s);
      throw new SettingsError("network");
    }
    try {
      current(s);
    } catch (error) {
      if (mutating) throw new SettingsError("outcome_uncertain");
      throw error;
    }
    let value: unknown;
    try {
      value = await res.json();
    } catch {
      value = undefined;
    }
    try {
      current(s);
    } catch (error) {
      if (mutating) throw new SettingsError("outcome_uncertain");
      throw error;
    }
    const serverError =
      showServerError && record(value) && typeof value.error === "string" && value.error.trim()
        ? value.error.trim()
        : undefined;
    if ([403, 409].includes(res.status) || refused(value))
      throw new SettingsError("refused", serverError);
    if (signedOutOn401 && res.status === 401)
      throw new SettingsError("unauthenticated", serverError);
    if (res.status === 401) throw new SettingsError("refused", serverError);
    if (!res.ok) throw new SettingsError("operation_failed", serverError);
    if (!record(value)) throw new SettingsError("invalid_response");
    return value;
  }
  const authSession = async (s: Session, signedOutOn401 = false) =>
    identity(await request(s, auth("/_agent-native/auth/session"), {}, false, signedOutOn401));
  async function transaction<T>(
    fn: (s: Session, check: () => void) => Promise<T>,
    mutating = false,
  ): Promise<T> {
    const s = session();
    let changed = false;
    const watcher = (_event: unknown, cookie: Cookie) => {
      if (isAuthCookieChange(cookie)) changed = true;
    };
    const check = () => {
      current(s);
      if (changed) throw new SettingsError("session_changed");
    };
    s.cookies.on("changed", watcher);
    try {
      const before = await authSession(s);
      check();
      const result = await fn(s, check);
      try {
        check();
        const after = await authSession(s);
        check();
        if (before !== after) throw new SettingsError("session_changed");
      } catch (error) {
        if (mutating) throw new SettingsError("outcome_uncertain");
        throw error;
      }
      return result;
    } finally {
      s.cookies.removeListener("changed", watcher);
    }
  }
  async function readPreferencesFile(): Promise<Preferences> {
    let raw: string;
    try {
      raw = await NodeFSP.readFile(prefsFile, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw new SettingsError("operation_failed");
    }
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new SettingsError("invalid_response");
    }
    if (!record(data)) throw new SettingsError("invalid_response");
    const out: Preferences = {};
    for (const [key, value] of Object.entries(data)) {
      if (!boolKeys.has(key as PreferenceKey) && !stringKeys.has(key as PreferenceKey))
        throw new SettingsError("invalid_response");
      try {
        validatePreference(key as PreferenceKey, value);
      } catch {
        throw new SettingsError("invalid_response");
      }
      out[key as PreferenceKey] = value;
    }
    return out;
  }
  async function writePreferences(value: Preferences, check: () => void = () => {}) {
    const dir = NodePath.join(options.stateDir, "clips-recorder"),
      tmp = NodePath.join(dir, `settings-${NodeCrypto.randomUUID()}.tmp`);
    let renamed = false;
    try {
      await NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 });
      const file = await NodeFSP.open(tmp, "wx", 0o600);
      try {
        await file.writeFile(JSON.stringify(value));
        await file.sync();
      } finally {
        await file.close();
      }
      check();
      await NodeFSP.rename(tmp, prefsFile);
      renamed = true;
      const directory = await NodeFSP.open(dir, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch (error) {
      await NodeFSP.unlink(tmp).catch(() => {});
      if (renamed) throw new SettingsError("outcome_uncertain");
      if (error instanceof SettingsError) throw error;
      throw new SettingsError("operation_failed");
    }
  }

  async function localOperation<T>(fn: () => Promise<T>, mutating = false): Promise<T> {
    const s = session();
    let changed = false;
    const watcher = (_event: unknown, cookie: Cookie) => {
      if (isAuthCookieChange(cookie)) changed = true;
    };
    const check = () => {
      current(s);
      if (changed) throw new SettingsError("session_changed");
    };
    s.cookies.on("changed", watcher);
    try {
      check();
      const result = await fn();
      try {
        check();
      } catch (error) {
        if (mutating) throw new SettingsError("outcome_uncertain");
        throw error;
      }
      return result;
    } finally {
      s.cookies.removeListener("changed", watcher);
    }
  }
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = prefsTail.then(work, work);
    prefsTail = result.catch(() => {});
    return result;
  }
  async function setPreference(key: PreferenceKey, value: unknown): Promise<void> {
    validatePreference(key, value);
    await enqueue(async () => {
      const s = session();
      let changed = false;
      const watcher = (_event: unknown, cookie: Cookie) => {
        if (isAuthCookieChange(cookie)) changed = true;
      };
      const check = () => {
        current(s);
        if (changed) throw new SettingsError("session_changed");
      };
      s.cookies.on("changed", watcher);
      try {
        const previous = await readPreferencesFile();
        check();
        let rollbackShortcut: void | (() => void) = undefined;
        if (shortcutKeys.has(key)) {
          if (!options.registerShortcut) throw new SettingsError("unavailable");
          try {
            rollbackShortcut = await options.registerShortcut(
              key,
              value as string,
              typeof previous[key] === "string" ? (previous[key] as string) : "",
            );
          } catch (error) {
            if (error instanceof SettingsError) throw error;
            throw new SettingsError("operation_failed");
          }
        }
        let written = false;
        try {
          check();
          await writePreferences({ ...previous, [key]: value }, check);
          written = true;
          check();
        } catch (error) {
          // Never write or re-register through a revoked host. Once renamed, do not
          // claim rollback: another owner may already observe or update the file.
          if (written || (error instanceof SettingsError && error.code === "outcome_uncertain"))
            throw new SettingsError("outcome_uncertain");
          if (rollbackShortcut) {
            try {
              rollbackShortcut();
            } catch {
              /* Preserve the original failure. */
            }
          } else if (
            shortcutKeys.has(key) &&
            options.registerShortcut &&
            options.isCurrent() &&
            options.session() === s
          ) {
            try {
              await options.registerShortcut(
                key,
                typeof previous[key] === "string" ? (previous[key] as string) : "",
              );
            } catch {
              /* Preserve the original failure. */
            }
          }
          throw error;
        }
      } finally {
        s.cookies.removeListener("changed", watcher);
      }
    });
  }
  async function native(operation: NativeOperation, payload?: unknown): Promise<unknown> {
    if (!nativeOperations.has(operation)) throw new SettingsError("invalid");
    if (
      operation === "set_feature_config" &&
      (!record(payload) || !safeFeatureConfig(payload.config))
    )
      throw new SettingsError("invalid");
    if (!options.native) throw new SettingsError("unavailable");
    const mutating = ![
      "get_feature_config",
      "screen_memory_status",
      "resolve_rewind_excluded_apps",
      "rewind_list_evidence_egress",
      "whisper_model_status",
      "whisper_models",
      "whisper_downloaded_models",
    ].includes(operation);
    return transaction(async (_s, check) => {
      let completed = false;
      try {
        const result = await options.native!(operation, payload);
        completed = true;
        check();
        if (operation === "get_feature_config" && !safeFeatureConfig(result))
          throw new SettingsError("invalid_response");
        return result;
      } catch (error) {
        if (mutating && completed) throw new SettingsError("outcome_uncertain");
        if (error instanceof SettingsError) throw error;
        check();
        throw new SettingsError("operation_failed");
      }
    }, mutating);
  }
  async function callLab(
    action: "get-lab-states" | "set-lab",
    body?: { key: string; enabled: boolean },
  ) {
    return transaction(async (s, check) => {
      const value = await request(
        s,
        app(`_agent-native/actions/${action}`),
        body
          ? {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            }
          : { method: "GET" },
        Boolean(body),
      );
      try {
        check();
      } catch (error) {
        if (body) throw new SettingsError("outcome_uncertain");
        throw error;
      }
      const result = record(value) && record(value.result) ? value.result : value;
      if (!record(result)) throw new SettingsError("invalid_response");
      return result;
    }, Boolean(body));
  }
  async function accept(
    s: Session,
    value: unknown,
    expectedEmail: string,
    stillValid: () => void = () => {},
    onAcceptStart: () => void = () => {},
  ) {
    if (!record(value)) throw new SettingsError("invalid_response");
    if (typeof value.token === "string" && value.token) {
      if (!options.validateAuthToken || !options.acceptAuthToken)
        throw new SettingsError("unavailable");
      await options.validateAuthToken(s, value.token, expectedEmail);
      current(s);
      stillValid();
      onAcceptStart();
      try {
        await options.acceptAuthToken(s, value.token);
      } catch (error) {
        try {
          current(s);
          stillValid();
        } catch {
          throw new SettingsError("outcome_uncertain");
        }
        if (error instanceof SettingsError) throw error;
        throw new SettingsError("outcome_uncertain");
      }
      try {
        current(s);
        stillValid();
        const id = await authSession(s);
        current(s);
        stillValid();
        return id;
      } catch {
        throw new SettingsError("outcome_uncertain");
      }
    }
    const id = await authSession(s);
    stillValid();
    return id;
  }
  async function password(
    email: string,
    passwordValue: string,
  ): Promise<"signed-in" | "two-factor"> {
    if (!email.trim() || !passwordValue) throw new SettingsError("invalid");
    abortBrowser();
    const generation = ++authGeneration;
    authFlow = undefined;
    const checkFlow = () => {
      if (authGeneration !== generation) throw new SettingsError("session_changed");
    };
    const s = session();
    const response = await request(
      s,
      auth("/_agent-native/auth/login"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password: passwordValue }),
      },
      false,
      false,
      true,
    ).catch((error: unknown) => {
      // Source app.tsx:6224: a refused password sign-in shows the server's own text when the
      // body carries one, otherwise this sentence.
      if (
        error instanceof SettingsError &&
        !error.serverMessage &&
        ["refused", "unauthenticated", "operation_failed"].includes(error.code)
      )
        throw new SettingsError(error.code, "Couldn't sign you in. Check your email and password.");
      throw error;
    });
    current(s);
    checkFlow();
    if (record(response) && response.twoFactorRedirect === true) return "two-factor";
    const id = await accept(s, response, email.trim().toLowerCase(), checkFlow);
    current(s);
    if (JSON.parse(id)[0] !== email.trim().toLowerCase())
      throw new SettingsError("session_changed");
    return "signed-in";
  }
  async function verify(email: string, passwordValue: string, code: string): Promise<void> {
    if (!email.trim() || !passwordValue || !/^\d{6,8}$/.test(code))
      throw new SettingsError("invalid");
    abortBrowser();
    const generation = ++authGeneration;
    authFlow = undefined;
    const checkFlow = () => {
      if (authGeneration !== generation) throw new SettingsError("session_changed");
    };
    const s = session();
    const value = await request(
      s,
      auth("/_agent-native/auth/two-factor/verify"),
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password: passwordValue, code }),
      },
      false,
      false,
      true,
    ).catch((error: unknown) => {
      // Source app.tsx:6174-6185: a verification reply that arrives but cannot be read, or a
      // rejection without its own text, gets this sentence rather than the generic one.
      if (
        error instanceof SettingsError &&
        !error.serverMessage &&
        error.code === "invalid_response"
      )
        throw new SettingsError(
          error.code,
          "Couldn't complete verification. Try signing in again.",
        );
      throw error;
    });
    checkFlow();
    if (!record(value) || value.ok !== true || typeof value.token !== "string")
      throw new SettingsError(
        "invalid_response",
        "Couldn't complete verification. Try signing in again.",
      );
    const id = await accept(s, value, email.trim().toLowerCase(), checkFlow);
    current(s);
    if (JSON.parse(id)[0] !== email.trim().toLowerCase())
      throw new SettingsError("session_changed");
  }
  async function magicLink(email: string) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) throw new SettingsError("invalid");
    abortBrowser();
    const generation = ++authGeneration;
    authFlow = undefined;
    const s = session();
    const value = await request(s, auth("/_agent-native/auth/magic-link"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: email.trim(),
        callbackURL: "/_agent-native/auth/magic-link/desktop-callback",
      }),
    });
    if (
      !record(value) ||
      typeof value.flowId !== "string" ||
      typeof value.verifier !== "string" ||
      !value.flowId ||
      !value.verifier
    )
      throw new SettingsError("invalid_response");
    current(s);
    if (generation !== authGeneration) throw new SettingsError("session_changed");
    authFlow = {
      session: s,
      flowId: value.flowId,
      verifier: value.verifier,
      email: email.trim().toLowerCase(),
    };
  }
  async function exchangeMagicLink(): Promise<"pending" | "signed-in"> {
    const flow = authFlow;
    if (!flow) throw new SettingsError("invalid");
    current(flow.session);
    const params = new URLSearchParams({ flow_id: flow.flowId });
    const value = await request(
      flow.session,
      auth(`/_agent-native/auth/desktop-exchange?${params}`),
      {
        headers: { "X-Agent-Native-Desktop-Verifier": flow.verifier },
      },
    );
    const checkFlow = () => {
      if (authFlow !== flow) throw new SettingsError("session_changed");
    };
    checkFlow();
    if (!record(value)) throw new SettingsError("invalid_response");
    if (value.error) throw new SettingsError("operation_failed");
    if (!value.token) return "pending";
    let started = false;
    try {
      const id = await accept(flow.session, value, flow.email, checkFlow, () => {
        started = true;
        magicAccepting++;
      });
      current(flow.session);
      if (JSON.parse(id)[0] !== flow.email) throw new SettingsError("session_changed");
      authFlow = undefined;
      return "signed-in";
    } finally {
      if (started) magicAccepting--;
    }
  }
  return {
    readPreferences: () => localOperation(readPreferencesFile),
    setPreference,
    getLogin: async () => {
      if (!options.getLogin) throw new SettingsError("unavailable");
      return localOperation(async () => {
        try {
          return await options.getLogin!();
        } catch {
          throw new SettingsError("operation_failed");
        }
      });
    },
    setLogin: async (enabled: boolean) => {
      if (typeof enabled !== "boolean") throw new SettingsError("invalid");
      if (!options.setLogin) throw new SettingsError("unavailable");
      return localOperation(async () => {
        try {
          await options.setLogin!(enabled);
        } catch (error) {
          if (error instanceof SettingsError) throw error;
          throw new SettingsError("operation_failed");
        }
      }, true);
    },
    native,
    getLabs: () => callLab("get-lab-states"),
    setLab: async (key: string, enabled: boolean) => {
      if (
        ![
          "clips.video-editing",
          "clips.meetings",
          "clips.wisprflow",
          "clips.resilient-recording",
          "clips.lookback-context",
          "clips.screenshots",
        ].includes(key) ||
        typeof enabled !== "boolean"
      )
        throw new SettingsError("invalid");
      return callLab("set-lab", { key, enabled });
    },
    saveProviderKey: async (provider: "gemini" | "groq", value: string) => {
      if (!["gemini", "groq"].includes(provider) || !value.trim())
        throw new SettingsError("invalid");
      if (!options.secretBroker) throw new SettingsError("unavailable");
      return transaction(async (s, check) => {
        try {
          await options.secretBroker!(s, provider, value);
          try {
            check();
          } catch {
            throw new SettingsError("outcome_uncertain");
          }
        } catch (e) {
          if (e instanceof SettingsError) throw e;
          throw new SettingsError("outcome_uncertain");
        }
      }, true);
    },
    getProviderStatus: async () => {
      if (!options.providerStatus) throw new SettingsError("unavailable");
      return transaction(async (s, check) => {
        try {
          const result = await options.providerStatus!(s);
          check();
          if (
            !record(result) ||
            !(["native", "builder", "gemini", "groq"] as const).every(
              (k) => typeof result[k] === "boolean",
            )
          )
            throw new SettingsError("invalid_response");
          return result;
        } catch (e) {
          if (e instanceof SettingsError) throw e;
          check();
          throw new SettingsError("operation_failed");
        }
      });
    },
    signOut: async () => {
      abortBrowser();
      authGeneration++;
      authFlow = undefined;
      const s = session();
      let logout: Response;
      try {
        logout = await s.fetch(auth("/_agent-native/auth/logout"), {
          method: "POST",
          credentials: "include",
          redirect: "error",
        });
      } catch {
        current(s);
        throw new SettingsError("network");
      }
      current(s);
      let result: unknown;
      try {
        result = await logout.json();
      } catch {
        result = undefined;
      }
      current(s);
      if ([401, 403, 409].includes(logout.status) || refused(result))
        throw new SettingsError("refused");
      if (!logout.ok) throw new SettingsError("operation_failed");
      let response: Response;
      try {
        response = await s.fetch(auth("/_agent-native/auth/session"), {
          credentials: "include",
          redirect: "error",
        });
      } catch {
        current(s);
        throw new SettingsError("network");
      }
      current(s);
      if (response.status !== 401) throw new SettingsError("operation_failed");
      authFlow = undefined;
    },
    password,
    verify,
    magicLink,
    exchangeMagicLink,
    cancelMagicLink: async () => {
      abortBrowser();
      authGeneration++;
      authFlow = undefined;
      if (magicAccepting > 0) throw new SettingsError("outcome_uncertain");
    },
    openBrowserSignIn: async (provider?: SignInProvider) => {
      abortBrowser();
      const generation = ++authGeneration;
      authFlow = undefined;
      const s = session();
      const controller = new AbortController();
      browserController = controller;
      const assertCurrent = () => {
        current(s);
        if (controller.signal.aborted || generation !== authGeneration)
          throw new SettingsError("session_changed");
      };
      try {
        await options.openSignIn(s, {
          signal: controller.signal,
          assertCurrent,
          ...(provider ? { provider } : {}),
        });
        assertCurrent();
      } catch (error) {
        try {
          assertCurrent();
        } finally {
          if (browserController === controller) abortBrowser();
        }
        if (error instanceof SettingsError) throw error;
        throw new SettingsError("outcome_uncertain");
      }
    },
    dispose: () => {
      disposed = true;
      abortBrowser();
      authGeneration++;
      authFlow = undefined;
    },
    verifyIdentity: async () => {
      const controller = browserController;
      try {
        const s = session();
        const result = await authSession(s, true);
        current(s);
        if (controller && browserController === controller) {
          abortBrowser();
          authGeneration++;
        }
        return result;
      } catch (error) {
        if (
          controller &&
          browserController === controller &&
          error instanceof SettingsError &&
          ["refused", "approval_required", "session_changed"].includes(error.code)
        ) {
          abortBrowser();
          authGeneration++;
        }
        throw error;
      }
    },
    requestOrigin: async (raw: string) => {
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        throw new SettingsError("invalid");
      }
      if (
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash ||
        !["http:", "https:"].includes(url.protocol)
      )
        throw new SettingsError("invalid");
      if (url.origin === origin) return;
      if (!options.requestWorkspaceApproval) throw new SettingsError("approval_required");
      try {
        await options.requestWorkspaceApproval(url.origin);
      } catch {
        throw new SettingsError("approval_required");
      }
      throw new SettingsError("approval_required");
    },
  };
}
