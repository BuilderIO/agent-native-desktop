// @effect-diagnostics nodeBuiltinImport:off -- Main owns the scoped recorder settings file.
import * as Electron from "electron";
import {
  createSettingsBackend,
  SettingsError,
  type BackendOptions,
  type PreferenceKey,
  type Session,
} from "./SettingsBackend.ts";
import { openRecorderPermission } from "./Permissions.ts";
import {
  createServiceCoordinator,
  validateNative,
  validateSnapshot,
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
  async function registerShortcut(key: PreferenceKey, value: string) {
    current();
    if (!isShortcut(key) || !options.shortcutAction) throw new SettingsError("unavailable");
    const old = owned.get(key);
    if (old === value) return;
    if (
      value &&
      (!/^(?:(?:Cmd|Ctrl|Alt|Shift|Super|CommandOrControl)\+)+[A-Za-z0-9 ]{1,24}$/.test(value) ||
        accelerators.isRegistered(value))
    )
      throw new SettingsError("invalid");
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
  async function snapshot() {
    return services.fenced(async (session, check) => {
      const preferences = await backend.readPreferences();
      check();
      const login = await backend.getLogin();
      check();
      const observed = await options.services.readSnapshot(session);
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
          const value = await options.services.readSignIn(session);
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
      case "logs.open":
        return services.fenced(
          (session) => options.services.action(session, input.operation as ServiceAction),
          true,
        );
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
