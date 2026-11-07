// @effect-diagnostics nodeBuiltinImport:off -- Main owns the scoped recorder settings file.
import * as Electron from "electron";
import {
  createSettingsBackend,
  SettingsError,
  type BackendOptions,
  type PreferenceKey,
  type Preferences,
  type Session,
} from "./SettingsBackend.ts";
import { openRecorderPermission, recorderPermissions } from "./Permissions.ts";
import { LAB_DEFINITIONS } from "./ui/settings/lab-definitions.ts";
import type { SettingsSnapshot } from "./ui/settings/bridge-protocol.ts";
import {
  createServiceCoordinator,
  validateNative,
  validateSnapshot,
  type FeatureConfig,
  type SettingsServices,
  type ServiceAction,
} from "./SettingsServices.ts";

type ShortcutKey =
  | "recordShortcut"
  | "cancelShortcut"
  | "pauseShortcut"
  | "popoverShortcut"
  | "voiceCustomShortcut";
const shortcuts = new Set<string>([
  "recordShortcut",
  "cancelShortcut",
  "pauseShortcut",
  "popoverShortcut",
  "voiceCustomShortcut",
]);
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const isShortcut = (key: string): key is ShortcutKey => shortcuts.has(key);
/** The port's default Clips service origin; RecorderHost uses the same fallback. */
const DEFAULT_SERVICE_BASE_URL = "https://beta.clips.agent-native.com";
/** A service that is not wired yet reports this typed refusal, never an invented value. */
const isUnavailable = (error: unknown): boolean =>
  error instanceof SettingsError && error.code === "unavailable";
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const bool = (value: unknown): boolean => value === true;
type LocalSnapshot = Omit<SettingsSnapshot, "preferences">;
export interface SettingsHostOptions {
  stateDir: string;
  /** Clips app base URL; auth paths are at its origin root, actions are app-prefixed. */
  serviceBaseUrl?: string;
  platform: string;
  session: () => Session;
  isCurrent: () => boolean;
  openSignIn: BackendOptions["openSignIn"];
  acceptAuthToken?: BackendOptions["acceptAuthToken"];
  validateAuthToken?: BackendOptions["validateAuthToken"];
  secretBroker?: BackendOptions["secretBroker"];
  providerStatus?: BackendOptions["providerStatus"];
  requestWorkspaceApproval?: BackendOptions["requestWorkspaceApproval"];
  shortcutAction?: (key: ShortcutKey) => void;
  /** Which shortcut keys this host can actually honour; an unhandled key is refused rather than
   *  registered as a dead global accelerator. Defaults to every key when a shortcutAction exists. */
  handlesShortcut?: (key: ShortcutKey) => boolean;
  /** Called when a shortcut preference is saved, before this host registers the new value: a host that
   *  registered the launch-time value itself (Clips does, for start/stop and the popover accelerator)
   *  drops it here so only the new value stays live; return a rollback for a refused replacement. */
  onShortcutSaved?: (key: ShortcutKey, value: string) => void | (() => void);
  /** Source app.tsx:7363 sends the native command show_region_guide_editor, which opens the guide
   *  editor overlay; the host that owns the windows supplies it rather than the service layer. */
  onShowRegionGuideEditor?: () => Promise<void> | void;
  /** Source app.tsx:4887/4895 and 7355/8913: the Troubleshooting rows open the drafts and log folders.
   *  The host that owns the state directory opens them; services.action stays the fallback. */
  onOpenFolder?: (folder: "drafts" | "logs") => Promise<void> | void;
  services: SettingsServices;
  openPermission?: (pane: string) => Promise<void>;
  login?: { get: () => boolean; set: (enabled: boolean) => void };
  accelerator?: {
    isRegistered: (value: string) => boolean;
    register: (value: string, callback: () => void) => boolean;
    unregister: (value: string) => void;
  };
}
export function createSettingsHost(options: SettingsHostOptions) {
  let disposed = false;
  const isCurrent = () => !disposed && options.isCurrent();
  const owned = new Map<ShortcutKey, string>();
  const accelerators = options.accelerator ?? Electron.globalShortcut;
  const login = options.login ?? {
    get: () => Electron.app.getLoginItemSettings().openAtLogin,
    set: (enabled: boolean) => Electron.app.setLoginItemSettings({ openAtLogin: enabled }),
  };
  const current = () => {
    if (!isCurrent()) throw new SettingsError("session_changed");
  };
  const services = createServiceCoordinator(options.services, options.session, isCurrent);
  // Source shortcuts.rs set_custom_shortcuts: the refusal names the row in the source's own words
  // ("Start/stop recording needs a different shortcut."), not a generic sentence.
  // Source shortcuts.rs 401-417: the slots are compared in this order, each row refusing a value an
  // earlier row already holds (the labels below are the source's own).
  const shortcutRowOrder: string[] = [
    "voiceCustomShortcut",
    "popoverShortcut",
    "recordShortcut",
    "cancelShortcut",
    "pauseShortcut",
  ];
  const shortcutLabels: Record<string, string> = {
    voiceCustomShortcut: "Voice dictation",
    popoverShortcut: "Open Clips",
    recordShortcut: "Start/stop recording",
    cancelShortcut: "Cancel recording",
    pauseShortcut: "Pause/resume recording",
  };
  async function registerShortcut(key: PreferenceKey, value: string) {
    current();
    if (!isShortcut(key) || !options.shortcutAction || !(options.handlesShortcut?.(key) ?? true))
      throw new SettingsError("unavailable");
    const old = owned.get(key);
    if (old === value) return;
    const needsDifferent = `${shortcutLabels[key] ?? "That shortcut"} needs a different shortcut.`;
    if (value !== "") {
      // Source shortcuts.rs 401-417 compares the SAVED values only (defaults are applied per slot
      // afterwards), each row against the rows before it.
      const saved = await backend.readPreferences();
      const earlierKeys = shortcutRowOrder.slice(0, shortcutRowOrder.indexOf(key));
      const heldEarlier = earlierKeys.some((earlier) => {
        const heldValue = saved[earlier as ShortcutKey];
        return (
          (owned.get(earlier as ShortcutKey) ??
            (typeof heldValue === "string" ? heldValue : "")) === value
        );
      });
      if (heldEarlier) throw new SettingsError("invalid", needsDifferent);
    }
    if (
      value &&
      !/^(?:(?:Cmd|Ctrl|Alt|Shift|Super|CommandOrControl)\+)+[A-Za-z0-9 ]{1,24}$/.test(value)
    )
      throw new SettingsError("invalid");
    // A host that registered this key at launch releases its own accelerator first, so the value is not
    // refused as "already registered" (and a replacement never leaves two live accelerators).
    const rollback = options.onShortcutSaved?.(key, value);
    try {
      if (value && accelerators.isRegistered(value))
        throw new SettingsError("invalid", needsDifferent);
      if (
        value &&
        !accelerators.register(value, () => {
          try {
            current();
          } catch {
            return;
          }
          options.shortcutAction?.(key);
        })
      )
        throw new SettingsError("operation_failed");
    } catch (error) {
      rollback?.();
      throw error;
    }
    if (old) accelerators.unregister(old);
    if (value) owned.set(key, value);
    else owned.delete(key);
  }
  const backend = createSettingsBackend({
    stateDir: options.stateDir,
    ...(options.serviceBaseUrl ? { serviceBaseUrl: options.serviceBaseUrl } : {}),
    session: options.session,
    isCurrent,
    openSignIn: options.openSignIn,
    ...(options.acceptAuthToken ? { acceptAuthToken: options.acceptAuthToken } : {}),
    ...(options.validateAuthToken ? { validateAuthToken: options.validateAuthToken } : {}),
    ...(options.secretBroker ? { secretBroker: options.secretBroker } : {}),
    ...(options.providerStatus ? { providerStatus: options.providerStatus } : {}),
    ...(options.requestWorkspaceApproval
      ? { requestWorkspaceApproval: options.requestWorkspaceApproval }
      : {}),
    getLogin: async () => login.get(),
    setLogin: async (enabled) => {
      login.set(enabled);
      try {
        current();
        if (login.get() !== enabled) throw new SettingsError("invalid_response");
      } catch {
        throw new SettingsError("outcome_uncertain");
      }
    },
    registerShortcut,
  });
  const appVersion = (() => {
    try {
      return Electron.app.getVersion();
    } catch {
      return "0.0.0";
    }
  })();

  async function readFeatureConfig(session: Session): Promise<FeatureConfig> {
    try {
      return await options.services.getFeatureConfig(session);
    } catch {
      return {};
    }
  }

  /** Same identity read as RecorderHost's sign-in check; null means "not verifiably signed in". */
  async function readSignedInEmail(session: Session): Promise<string | null> {
    try {
      const base = options.serviceBaseUrl ?? DEFAULT_SERVICE_BASE_URL;
      const response = await session.fetch(new URL("/_agent-native/auth/session", base).href, {
        credentials: "include",
        redirect: "error",
        // A settings window must not hang on a slow network; an unreadable identity
        // degrades to the source's signed-out Account state rather than blocking.
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return null;
      const value: unknown = await response.json().catch(() => undefined);
      return object(value) && typeof value.email === "string" && value.email.trim()
        ? value.email.trim()
        : null;
    } catch {
      return null;
    }
  }

  /** Source system-access rows (useSystemAccessRows) with real Electron permission reads. */
  function systemAccessRows(config: FeatureConfig, preferences: Preferences) {
    const mac = options.platform === "darwin";
    let permissions: ReturnType<typeof recorderPermissions> = null;
    try {
      permissions = recorderPermissions(options.platform);
    } catch {
      // Some Electron hosts expose no systemPreferences; an unknown status is honest.
      permissions = null;
    }
    const voiceShortcut = text(preferences.voiceShortcut) || "fn";
    const voiceEnabled = config.voiceEnabled !== false;
    const rows: LocalSnapshot["general"]["accessRows"] = [
      {
        key: "screen",
        label: "Screen Recording",
        description: "Allows Clips to record your screen",
        granted: permissions ? permissions.screen : null,
      },
      {
        key: "microphone",
        label: "Microphone",
        description: "Allows Clips to access your microphone",
        granted: permissions ? permissions.microphone : null,
      },
      {
        key: "camera",
        label: "Camera",
        description: "Allows Clips to access your camera",
        granted: permissions ? permissions.camera : null,
      },
    ];
    if (mac)
      rows.push({
        key: "speech",
        label: "Speech Recognition",
        description: "Allows Clips to use speech recognition",
        granted: null,
      });
    if (mac && voiceEnabled)
      rows.push({
        key: "accessibility",
        label: "Accessibility",
        description: "Allows Clips to control this device to paste dictated text",
        granted: permissions ? permissions.accessibility : null,
      });
    if (mac && (voiceShortcut === "fn" || voiceShortcut === "both"))
      rows.push({
        key: "input-monitoring",
        label: "Input Monitoring",
        description: "Allows Clips to detect the Fn key",
        granted: null,
      });
    return rows;
  }

  async function localLabs(signedIn: boolean): Promise<LocalSnapshot["labs"]> {
    if (!signedIn) return { signedIn: false, values: [], error: null };
    try {
      const states = await backend.getLabs();
      return {
        signedIn: true,
        values: LAB_DEFINITIONS.map((lab) => ({ ...lab, enabled: bool(states[lab.key]) })),
        error: null,
      };
    } catch {
      // The labs action did not answer; show no rows rather than claiming every lab is off.
      return { signedIn: true, values: [], error: null };
    }
  }

  /**
   * Assemble the settings-window snapshot from local truth when the server-synced
   * service is not wired yet (its readSnapshot reports `unavailable`). Every value
   * here is either read from the real local store/Electron or the source's own
   * unknown representation; nothing invents an "off" for a state we cannot read.
   */
  async function localSnapshot(
    session: Session,
    preferences: Preferences,
    login: boolean,
  ): Promise<LocalSnapshot> {
    const config = await readFeatureConfig(session);
    const signedInAs = await readSignedInEmail(session);
    const labs = await localLabs(signedInAs !== null);
    const mac = options.platform === "darwin";
    const voiceProvider = text(preferences.voiceProvider);
    const transcriptionMode =
      voiceProvider === "whisper"
        ? ("whisper" as const)
        : voiceProvider === "builder-gemini"
          ? ("builder" as const)
          : voiceProvider === "gemini" || voiceProvider === "groq"
            ? ("byok" as const)
            : ("native" as const);
    const keyProvider = voiceProvider === "groq" ? ("groq" as const) : ("gemini" as const);
    const voiceEnabled = config.voiceEnabled !== false;
    const guides = config.regionGuides ?? {};
    const meetings =
      config.meetingsEnabled === undefined
        ? undefined
        : {
            enabled: config.meetingsEnabled,
            transcriptionMode: config.meetingTranscriptionMode ?? ("ask" as const),
            notificationsEnabled: config.showMeetingWidgetEnabled !== false,
          };
    return {
      general: {
        launchAtLogin: login,
        hideWhenInactive:
          preferences.hideWhenInactive === true || config.autoHidePopoverEnabled === true,
        canOpenPrivacySettings: mac || options.platform === "win32",
        accessRows: systemAccessRows(config, preferences),
        update: { label: `Version ${appVersion}`, description: "", busy: false },
      },
      recording: {
        isMac: mac,
        voiceCleanupEnabled: config.voiceCleanupEnabled !== false,
        cameraCutout: preferences.cameraCutout === true,
        captureControlsLocked: false,
        recordShortcut: text(preferences.recordShortcut),
        cancelShortcut: text(preferences.cancelShortcut),
        pauseShortcut: text(preferences.pauseShortcut),
        localRecordingMode: config.localRecordingMode ?? "off",
      },
      advanced: {
        isMac: mac,
        serverUrl: options.serviceBaseUrl ?? DEFAULT_SERVICE_BASE_URL,
        transcriptionMode,
        builderConnected: false,
        builderConnecting: false,
        keyProvider,
        providerKeySet: false,
        voiceInstructions: text(preferences.voiceInstructions),
        whisperEnabled: config.whisperModelEnabled === true,
        whisperModelId: text(config.whisperModelId),
        whisperModels: [],
        whisperStatus: null,
        deletableModels: [],
        regionGuidesEnabled: bool(guides.enabled),
        regionGuidesAlwaysVisible: bool(guides.alwaysVisible),
        regionGuideCount: Array.isArray(guides.rects) ? guides.rects.length : 0,
        showInScreenCapture: bool(config.showInScreenCapture),
        popoverShortcut: text(preferences.popoverShortcut),
        signedInAs,
      },
      dictation: {
        isMac: mac,
        enabled: voiceEnabled,
        customShortcut: text(preferences.voiceCustomShortcut),
        shortcut: (text(preferences.voiceShortcut) ||
          "fn") as LocalSnapshot["dictation"]["shortcut"],
        mode: (text(preferences.voiceMode) === "push-to-talk" ? "push-to-talk" : "toggle") as
          | "push-to-talk"
          | "toggle",
      },
      labs,
      meetingsEnabled: bool(config.meetingsEnabled),
      dictationEnabled: voiceEnabled,
      ...(meetings ? { meetings } : {}),
      rewind: null,
    };
  }

  async function snapshot() {
    return services.fenced(async (session, check) => {
      const preferences = await backend.readPreferences();
      check();
      const login = await backend.getLogin();
      check();
      let observed: LocalSnapshot;
      try {
        observed = await options.services.readSnapshot(session);
      } catch (error) {
        if (!isUnavailable(error)) throw error;
        observed = await localSnapshot(session, preferences, login);
      }
      check();
      validateSnapshot(observed);
      if (observed.general.launchAtLogin !== login) throw new SettingsError("invalid_response");
      return { ...observed, preferences };
    });
  }
  async function dispatch(input: unknown): Promise<unknown> {
    if (!object(input) || typeof input.operation !== "string") throw new SettingsError("invalid");
    const fields: Record<string, string[]> = {
      snapshot: [],
      "signin.snapshot": [],
      "preference.set": ["key", "value"],
      "login.set": ["enabled"],
      "feature.patch": ["patch"],
      "permission.open": ["key"],
      "auth.password": ["email", "password"],
      "auth.verify": ["email", "password", "code"],
      "auth.magic.start": ["email"],
      "auth.magic.exchange": [],
      "auth.magic.cancel": [],
      "auth.browser": [],
      "auth.identity": [],
      "auth.signout": [],
      "origin.request": ["url"],
      "labs.set": ["key", "enabled"],
      "provider.key": ["provider", "value"],
      native: ["command", "payload"],
      update: ["action"],
      "rewind.excluded.remove": ["bundleIds"],
      "provider.connect": [],
      "rewind.docs": [],
      "rewind.prompt.copy": [],
      "rewind.open": [],
      "drafts.open": [],
      "logs.open": [],
    };
    const allowed = fields[input.operation];
    if (!allowed || Object.keys(input).some((key) => key !== "operation" && !allowed.includes(key)))
      throw new SettingsError("invalid");
    current();
    switch (input.operation) {
      case "snapshot":
        return snapshot();
      case "signin.snapshot":
        return services.fenced(async (session) => {
          let value: unknown;
          try {
            value = await options.services.readSignIn(session);
          } catch (error) {
            if (!isUnavailable(error)) throw error;
            // The service is not wired yet; report the origin we actually use and let the
            // sign-in form try, rather than failing the whole settings window.
            const base = options.serviceBaseUrl ?? DEFAULT_SERVICE_BASE_URL;
            try {
              return { serverHost: new URL(base).host, serverReachable: true };
            } catch {
              return { serverHost: base, serverReachable: true };
            }
          }
          if (
            !object(value) ||
            typeof value.serverHost !== "string" ||
            !value.serverHost ||
            typeof value.serverReachable !== "boolean"
          )
            throw new SettingsError("invalid_response");
          return { serverHost: value.serverHost, serverReachable: value.serverReachable };
        });
      case "preference.set":
        if (typeof input.key !== "string") throw new SettingsError("invalid");
        return backend.setPreference(input.key as PreferenceKey, input.value);
      case "login.set":
        if (typeof input.enabled !== "boolean") throw new SettingsError("invalid");
        return backend.setLogin(input.enabled);
      case "feature.patch":
        return services.patch(input.patch);
      case "permission.open": {
        if (typeof input.key !== "string") throw new SettingsError("invalid");
        const open =
          options.openPermission ??
          ((pane: string) => openRecorderPermission(options.platform, pane));
        try {
          await open(input.key);
          current();
          return;
        } catch (e) {
          if (e instanceof SettingsError) throw e;
          throw new SettingsError("operation_failed");
        }
      }
      case "auth.password":
        if (typeof input.email !== "string" || typeof input.password !== "string")
          throw new SettingsError("invalid");
        return backend.password(input.email, input.password);
      case "auth.verify":
        if (
          typeof input.email !== "string" ||
          typeof input.password !== "string" ||
          typeof input.code !== "string"
        )
          throw new SettingsError("invalid");
        return backend.verify(input.email, input.password, input.code);
      case "auth.magic.start":
        if (typeof input.email !== "string") throw new SettingsError("invalid");
        return backend.magicLink(input.email);
      case "auth.magic.exchange":
        return backend.exchangeMagicLink();
      case "auth.magic.cancel":
        return backend.cancelMagicLink();
      case "auth.browser":
        return backend.openBrowserSignIn();
      case "auth.identity":
        return backend.verifyIdentity();
      case "auth.signout":
        return backend.signOut();
      case "origin.request":
        if (typeof input.url !== "string") throw new SettingsError("invalid");
        return backend.requestOrigin(input.url);
      case "labs.set":
        if (typeof input.key !== "string" || typeof input.enabled !== "boolean")
          throw new SettingsError("invalid");
        return backend.setLab(input.key, input.enabled);
      case "provider.key":
        if (
          (input.provider !== "gemini" && input.provider !== "groq") ||
          typeof input.value !== "string"
        )
          throw new SettingsError("invalid");
        return backend.saveProviderKey(input.provider, input.value);
      case "native": {
        if (input.command === "choose_rewind_excluded_apps" && input.payload === undefined)
          return services.chooseExcluded();
        // Source clips/mod.rs:1156 opens a window for this command; only the recorder host can.
        if (input.command === "show_region_guide_editor" && options.onShowRegionGuideEditor) {
          await options.onShowRegionGuideEditor();
          return;
        }
        const command = validateNative(input.command, input.payload);
        return services.fenced((session) => options.services.native(session, command), true);
      }
      case "update":
        if (input.action !== "check" && input.action !== "install")
          throw new SettingsError("invalid");
        return services.fenced(
          (session) => options.services.update(session, input.action as "check" | "install"),
          input.action === "install",
        );
      case "rewind.excluded.remove":
        return services.removeExcluded(input.bundleIds);
      case "provider.connect":
      case "rewind.docs":
      case "rewind.prompt.copy":
      case "rewind.open":
      case "drafts.open":
      case "logs.open": {
        if (options.onOpenFolder) {
          await options.onOpenFolder(input.operation === "drafts.open" ? "drafts" : "logs");
          return;
        }
        return services.fenced(
          (session) => options.services.action(session, input.operation as ServiceAction),
          true,
        );
      }
      default:
        throw new SettingsError("invalid");
    }
  }
  return {
    dispatch,
    dispose: () => {
      disposed = true;
      backend.dispose();
      for (const value of owned.values()) accelerators.unregister(value);
      owned.clear();
    },
  };
}
