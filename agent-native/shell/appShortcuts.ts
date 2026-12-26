import type {
  AppShortcutBinding,
  AppShortcutConfig,
  AppShortcutRow,
  AppShortcutState,
} from "@t3tools/contracts/appShortcuts";

/**
 * Pure-TS controller for per-app global shortcuts.
 *
 * The controller owns no Electron primitives: the host supplies a registrar
 * (globalShortcut), a port (window visibility/focus), and durable storage. Only
 * accelerators that this controller registered are ever released.
 */

export interface ShortcutApp {
  readonly appKey: string;
  readonly appId: string;
  readonly name: string;
  readonly workspaceName: string;
}

export interface ShortcutRegistrar {
  register(accelerator: string, handler: () => void): boolean;
  unregister(accelerator: string): void;
  isRegistered(accelerator: string): boolean;
}

export interface ShortcutPortSnapshot {
  readonly visible: boolean;
  readonly frontmost: boolean;
  readonly appKey: string | null;
}

export interface ShortcutPort {
  activateNative?(appKey: string): Promise<boolean>;
  snapshot(): ShortcutPortSnapshot;
  open(appKey: string): Promise<boolean>;
  reveal(): Promise<void>;
  hide(): void;
}

export interface ShortcutStorage {
  load(): Promise<string | null>;
  replace(value: string): Promise<void>;
}

export interface AppShortcutControllerOptions {
  readonly catalog: readonly ShortcutApp[];
  readonly platform: "darwin" | "win32" | "linux";
  readonly storage: ShortcutStorage;
  readonly registrar: ShortcutRegistrar;
  readonly port: ShortcutPort;
  readonly loadLegacy: () => Promise<{ current: unknown; backup: unknown }>;
  readonly onChanged?: () => void;
}

type Platform = "darwin" | "win32" | "linux";

type Status = AppShortcutRow["status"];

const MODIFIER_ORDER = ["Control", "Alt", "Shift", "Command"] as const;
type Modifier = (typeof MODIFIER_ORDER)[number];

const MODIFIER_ALIASES: Record<string, Modifier> = {
  ctrl: "Control",
  control: "Control",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
  cmd: "Command",
  command: "Command",
  meta: "Command",
  super: "Command",
};

const KEY_ALIASES: Record<string, string> = {
  esc: "Escape",
  escape: "Escape",
  return: "Enter",
  enter: "Enter",
  " ": "Space",
  space: "Space",
  spacebar: "Space",
  arrowup: "Up",
  up: "Up",
  arrowdown: "Down",
  down: "Down",
  arrowleft: "Left",
  left: "Left",
  arrowright: "Right",
  right: "Right",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  comma: ",",
  period: ".",
  dot: ".",
  slash: "/",
  backslash: "\\",
  semicolon: ";",
  quote: "'",
  bracketleft: "[",
  bracketright: "]",
  minus: "-",
  equal: "=",
  equals: "=",
  backquote: "`",
  plus: "Plus",
  tab: "Tab",
};

function normalizeKey(token: string): string | null {
  const trimmed = token.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length === 1) {
    if (/[A-Za-z]/.test(trimmed)) return trimmed.toUpperCase();
    if (/[0-9]/.test(trimmed)) return trimmed;
    if (trimmed === "+") return "Plus";
    if ("`~!@#$%^&*()_-={}[]|\\:;\"'<,>.?/".includes(trimmed)) return trimmed;
  }
  const functionKey = /^f([1-9]|1[0-9]|2[0-4])$/i.exec(trimmed);
  if (functionKey) return `F${functionKey[1]}`;
  const alias = KEY_ALIASES[trimmed.toLowerCase()];
  if (alias) return alias;
  return null;
}

/**
 * Canonicalizes an accelerator string. Aliases Ctrl/Control, Option/Alt,
 * Cmd/Command/CommandOrControl, orders modifiers consistently, requires exactly
 * one supported key, and rejects modifier-only input and unmodified single
 * letters/digits (which would hijack typing).
 */
export function normalizeAccelerator(input: string, platform?: string): string | null {
  if (typeof input !== "string") return null;
  const parts = input
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  const plat: Platform =
    platform === "darwin" || platform === "win32" || platform === "linux" ? platform : "darwin";
  const modifiers = new Set<Modifier>();
  let key: string | null = null;
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === "commandorcontrol" || lower === "cmdorctrl" || lower === "cmdorcontrol") {
      modifiers.add(plat === "darwin" ? "Command" : "Control");
      continue;
    }
    const modifier = MODIFIER_ALIASES[lower];
    if (modifier) {
      modifiers.add(modifier);
      continue;
    }
    if (key !== null) return null;
    const normalized = normalizeKey(part);
    if (!normalized) return null;
    key = normalized;
  }
  if (key === null) return null;
  if (modifiers.size === 0 && !/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return null;
  const ordered = MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier));
  return [...ordered, key].join("+");
}

function eventKeyToken(key: string, code: string | undefined): string | null {
  const direct = normalizeKey(key);
  if (direct) return direct;
  if (code) return normalizeKey(code.replace(/^Key/, "").replace(/^Digit/, ""));
  return null;
}

/**
 * Builds a canonical accelerator from a keydown-like event for the recorder.
 * Modifier-only presses and Escape are handled by the UI and return null.
 */
export function acceleratorFromKeyEvent(event: {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}): string | null {
  const lower = event.key.toLowerCase();
  if (
    lower === "control" ||
    lower === "alt" ||
    lower === "shift" ||
    lower === "meta" ||
    lower === "command" ||
    lower === "cmd" ||
    lower === "option"
  ) {
    return null;
  }
  if (lower === "escape" || lower === "esc") return null;
  const token = eventKeyToken(event.key, event.code);
  if (!token) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Control");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Command");
  parts.push(token);
  return normalizeAccelerator(parts.join("+"));
}

interface LegacyBinding {
  app?: unknown;
  accelerator?: unknown;
  enabled?: unknown;
  behavior?: unknown;
}

const LEGACY_APP_ALIASES: Record<string, { appId: string; workspace: string }> = {
  "mail-2-beta": { appId: "mail", workspace: "beta" },
  mail: { appId: "mail", workspace: "beta" },
  "content-2-beta": { appId: "content", workspace: "beta" },
  content: { appId: "content", workspace: "beta" },
  "calendar-2-beta": { appId: "calendar", workspace: "beta" },
  calendar: { appId: "calendar", workspace: "beta" },
};

const KNOWN_SHORTCUT_KEYS: Record<string, string> = {
  mail: "V",
  content: "D",
  calendar: "A",
};

const DEFAULT_KNOWN: ReadonlyArray<readonly [string, string]> = [
  ["mail", "V"],
  ["content", "D"],
  ["calendar", "A"],
];

function parseLegacy(value: unknown): readonly LegacyBinding[] | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== 1 || !Array.isArray(record.bindings)) return null;
  return record.bindings as readonly LegacyBinding[];
}

function workspaceIdOf(app: ShortcutApp): string | null {
  try {
    const parsed: unknown = JSON.parse(app.appKey);
    if (Array.isArray(parsed) && typeof parsed[0] === "string") return parsed[0];
  } catch {
    // not a composite key
  }
  return null;
}

function workspaceMatches(app: ShortcutApp, workspace: string): boolean {
  const workspaceId = workspaceIdOf(app);
  if (workspaceId && workspaceId.toLowerCase() === workspace) return true;
  return app.workspaceName.toLowerCase().includes(workspace);
}

function findCatalogApp(appId: string, catalog: readonly ShortcutApp[]): ShortcutApp | undefined {
  const alias = LEGACY_APP_ALIASES[appId];
  if (alias) {
    const withWorkspace = catalog.find(
      (app) => app.appId === alias.appId && workspaceMatches(app, alias.workspace),
    );
    if (withWorkspace) return withWorkspace;
    const byAppId = catalog.find((app) => app.appId === alias.appId);
    if (byAppId) return byAppId;
  }
  return catalog.find((app) => app.appId === appId);
}

function defaultBetaBindings(
  catalog: readonly ShortcutApp[],
  platform: Platform,
): AppShortcutBinding[] {
  const bindings: AppShortcutBinding[] = [];
  for (const [appId, key] of DEFAULT_KNOWN) {
    const app = findCatalogApp(appId, catalog);
    if (!app) continue;
    bindings.push({
      appKey: app.appKey,
      accelerator: normalizeAccelerator(`Control+Alt+${key}`, platform),
    });
  }
  return bindings;
}

/** Import legacy app keys; prefer the known Ctrl+Option backup over Command+Control. */
export function migrateLegacyShortcuts(
  current: unknown,
  backup: unknown,
  catalog: readonly ShortcutApp[],
  platform?: string,
): AppShortcutConfig {
  const plat: Platform =
    platform === "darwin" || platform === "win32" || platform === "linux" ? platform : "darwin";
  const currentBindings = parseLegacy(current);
  const backupBindings = parseLegacy(backup);
  if (!currentBindings && !backupBindings) {
    return { version: 1, bindings: defaultBetaBindings(catalog, plat) };
  }
  const primary = currentBindings ?? backupBindings ?? [];
  const secondaryByKey = new Map<string, LegacyBinding>();
  if (currentBindings && backupBindings) {
    for (const entry of backupBindings) {
      if (!entry || typeof entry.app !== "string") continue;
      const app = findCatalogApp(entry.app, catalog);
      if (app && !secondaryByKey.has(app.appKey)) secondaryByKey.set(app.appKey, entry);
    }
  }
  const bindings: AppShortcutBinding[] = [];
  const seen = new Set<string>();
  for (const entry of primary) {
    if (!entry || typeof entry.app !== "string") continue;
    const app = findCatalogApp(entry.app, catalog);
    if (!app || seen.has(app.appKey)) continue;
    seen.add(app.appKey);
    let accelerator: string | null = null;
    if (entry.enabled !== false) {
      const known = KNOWN_SHORTCUT_KEYS[app.appId];
      const currentAccelerator = normalizeAccelerator(
        typeof entry.accelerator === "string" ? entry.accelerator : "",
        plat,
      );
      const legacyCommandControl =
        known !== undefined &&
        currentAccelerator === normalizeAccelerator(`Command+Control+${known}`, plat);
      if (legacyCommandControl) {
        const backupEntry = secondaryByKey.get(app.appKey);
        const backupAccelerator =
          backupEntry && backupEntry.enabled !== false
            ? normalizeAccelerator(
                typeof backupEntry.accelerator === "string" ? backupEntry.accelerator : "",
                plat,
              )
            : null;
        const fallback = normalizeAccelerator(`Control+Alt+${known}`, plat);
        accelerator = backupAccelerator === fallback ? backupAccelerator : fallback;
      } else {
        accelerator = currentAccelerator;
      }
    }
    bindings.push({ appKey: app.appKey, accelerator });
  }
  return { version: 1, bindings };
}

function parseSavedConfig(text: string): AppShortcutConfig {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("invalid saved shortcut config");
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== 1 || !Array.isArray(record.bindings)) {
    throw new Error("invalid saved shortcut config");
  }
  const bindings: AppShortcutBinding[] = [];
  for (const entry of record.bindings) {
    if (typeof entry !== "object" || entry === null) {
      throw new Error("invalid saved shortcut binding");
    }
    const binding = entry as Record<string, unknown>;
    if (typeof binding.appKey !== "string") {
      throw new Error("invalid saved shortcut binding");
    }
    const accelerator = binding.accelerator;
    if (accelerator !== null && accelerator !== undefined && typeof accelerator !== "string") {
      throw new Error("invalid saved shortcut binding");
    }
    bindings.push({ appKey: binding.appKey, accelerator: accelerator ?? null });
  }
  return { version: 1, bindings };
}

function catalogSignature(catalog: readonly ShortcutApp[]): string {
  return catalog
    .map((app) => `${app.appKey}\u0000${app.appId}\u0000${app.name}\u0000${app.workspaceName}`)
    .join("\u0001");
}

export class AppShortcutController {
  private readonly platform: Platform;
  private readonly storage: ShortcutStorage;
  private readonly registrar: ShortcutRegistrar;
  private readonly port: ShortcutPort;
  private readonly loadLegacy: () => Promise<{ current: unknown; backup: unknown }>;
  private readonly onChanged: (() => void) | undefined;

  private catalog: readonly ShortcutApp[];
  private catalogSignatureValue = "";
  private bindings = new Map<string, string | null>();
  private readonly invalid = new Set<string>();
  private readonly owned = new Set<string>();
  private readonly handlers = new Map<string, () => Promise<string>>();
  private readonly unavailable = new Map<string, string>();
  private readonly transient = new Map<string, { status: Status; error: string | null }>();
  private activationQueue: Promise<unknown> = Promise.resolve();
  private mutationQueue: Promise<unknown> = Promise.resolve();
  private disposed = false;
  private recording = false;

  private constructor(options: AppShortcutControllerOptions) {
    this.platform = options.platform;
    this.storage = options.storage;
    this.registrar = options.registrar;
    this.port = options.port;
    this.loadLegacy = options.loadLegacy;
    this.onChanged = options.onChanged;
    this.catalog = [...options.catalog];
  }

  static async open(options: AppShortcutControllerOptions): Promise<AppShortcutController> {
    const controller = new AppShortcutController(options);
    await controller.initialize();
    return controller;
  }

  private async initialize(): Promise<void> {
    const saved = await this.storage.load();
    let migrated = false;
    if (saved !== null) {
      // A saved config of any shape (even empty bindings) suppresses legacy
      // migration permanently; loadLegacy is never called.
      this.loadBindings(parseSavedConfig(saved));
    } else {
      const legacy = await this.loadLegacy();
      this.loadBindings(
        migrateLegacyShortcuts(legacy.current, legacy.backup, this.catalog, this.platform),
      );
      migrated = true;
    }
    this.catalogSignatureValue = catalogSignature(this.catalog);
    if (migrated) {
      try {
        await this.storage.replace(JSON.stringify(this.serialize(this.bindings)));
      } catch {
        for (const app of this.catalog)
          this.transient.set(app.appKey, {
            status: "unavailable",
            error: "Failed to save shortcut settings.",
          });
        return;
      }
    }
    this.reconcile();
  }

  private loadBindings(config: AppShortcutConfig): void {
    for (const binding of config.bindings) {
      if (binding.accelerator === null) {
        this.bindings.set(binding.appKey, null);
        continue;
      }
      const normalized = normalizeAccelerator(binding.accelerator, this.platform);
      if (normalized === null) {
        this.invalid.add(binding.appKey);
        continue;
      }
      this.bindings.set(binding.appKey, normalized);
    }
  }

  private serialize(bindings: Map<string, string | null>): AppShortcutConfig {
    return {
      version: 1,
      bindings: [...bindings.entries()].map(([appKey, accelerator]) => ({ appKey, accelerator })),
    };
  }

  private computeConflicts(): Set<string> {
    const byAccelerator = new Map<string, string[]>();
    for (const app of this.catalog) {
      const accelerator = this.bindings.get(app.appKey);
      if (accelerator === null || accelerator === undefined) continue;
      const keys = byAccelerator.get(accelerator) ?? [];
      keys.push(app.appKey);
      byAccelerator.set(accelerator, keys);
    }
    const conflicts = new Set<string>();
    for (const keys of byAccelerator.values()) {
      if (keys.length > 1) {
        for (const key of keys) conflicts.add(key);
      }
    }
    return conflicts;
  }

  getState(): AppShortcutState {
    const conflicts = this.computeConflicts();
    const rows: AppShortcutRow[] = this.catalog.map((app) => {
      const accelerator = this.bindings.get(app.appKey) ?? null;
      const transient = this.transient.get(app.appKey);
      let status: Status;
      let error: string | null = null;
      if (transient) {
        status = transient.status;
        error = transient.error;
      } else if (this.invalid.has(app.appKey)) {
        status = "invalid";
        error = "invalid accelerator";
      } else if (conflicts.has(app.appKey)) {
        status = "conflict";
        error = "accelerator already in use";
      } else if (accelerator === null) {
        status = "unbound";
      } else if (this.recording) {
        status = "paused";
      } else if (this.owned.has(accelerator)) {
        status = "registered";
      } else {
        status = "unavailable";
        error = this.unavailable.get(accelerator) ?? "shortcut unavailable";
      }
      return {
        appKey: app.appKey,
        appId: app.appId,
        name: app.name,
        workspaceName: app.workspaceName,
        accelerator,
        status,
        error,
      };
    });
    return { rows };
  }

  setRecording(active: boolean): void {
    if (this.disposed || active === this.recording) return;
    this.recording = active;
    this.reconcile();
    this.onChanged?.();
  }

  private reconcile(): void {
    if (this.disposed) return;
    const conflicts = this.computeConflicts();
    const desired = new Map<string, string>();
    for (const app of this.recording ? [] : this.catalog) {
      if (conflicts.has(app.appKey) || this.invalid.has(app.appKey)) continue;
      const accelerator = this.bindings.get(app.appKey);
      if (accelerator === null || accelerator === undefined) continue;
      if (!desired.has(accelerator)) desired.set(accelerator, app.appKey);
    }
    for (const accelerator of desired.keys()) {
      if (this.owned.has(accelerator)) {
        this.unavailable.delete(accelerator);
        continue;
      }
      // Never steal an accelerator another module registered.
      if (this.registrar.isRegistered(accelerator)) {
        this.unavailable.set(accelerator, "shortcut already in use");
        continue;
      }
      const handler = () => this.runRegistered(accelerator, handler);
      let registered = false;
      try {
        registered = this.registrar.register(accelerator, handler);
      } catch {
        /* Unsupported OS accelerators belong on their settings row. */
      }
      if (registered) {
        this.owned.add(accelerator);
        this.handlers.set(accelerator, handler);
        this.unavailable.delete(accelerator);
      } else {
        this.unavailable.set(accelerator, "registration failed");
      }
    }
    for (const accelerator of this.owned) {
      if (desired.has(accelerator)) continue;
      this.registrar.unregister(accelerator);
      this.owned.delete(accelerator);
      this.handlers.delete(accelerator);
    }
  }

  async setBinding(input: AppShortcutBinding): Promise<AppShortcutState> {
    return this.enqueueMutation(() => this.applyBinding(input));
  }

  private async applyBinding(input: AppShortcutBinding): Promise<AppShortcutState> {
    if (this.disposed) return this.getState();
    this.transient.clear();
    const app = this.catalog.find((entry) => entry.appKey === input.appKey);
    if (!app) return this.getState();
    let canonical: string | null = null;
    if (input.accelerator !== null) {
      if (typeof input.accelerator !== "string") {
        this.transient.set(input.appKey, { status: "invalid", error: "invalid accelerator" });
        return this.getState();
      }
      canonical = normalizeAccelerator(input.accelerator, this.platform);
      if (canonical === null) {
        this.transient.set(input.appKey, { status: "invalid", error: "invalid accelerator" });
        return this.getState();
      }
    }
    if (canonical !== null) {
      const duplicates = this.catalog
        .filter(
          (entry) => entry.appKey !== input.appKey && this.bindings.get(entry.appKey) === canonical,
        )
        .map((entry) => entry.appKey);
      if (duplicates.length > 0) {
        // Reject without touching the persisted config, and mark both sides so
        // the UI can show where the collision is.
        for (const key of duplicates) {
          this.transient.set(key, { status: "conflict", error: "accelerator already in use" });
        }
        this.transient.set(input.appKey, {
          status: "conflict",
          error: "accelerator already in use",
        });
        return this.getState();
      }
    }
    const next = new Map(this.bindings);
    next.set(input.appKey, canonical);
    try {
      // Persist first; only reconcile registrations once storage succeeded.
      await this.storage.replace(JSON.stringify(this.serialize(next)));
    } catch {
      this.transient.set(input.appKey, {
        status: "unavailable",
        error: "failed to save shortcut",
      });
      return this.getState();
    }
    if (this.disposed) return this.getState();
    this.bindings = next;
    this.invalid.delete(input.appKey);
    this.reconcile();
    this.onChanged?.();
    return this.getState();
  }

  setCatalog(catalog: readonly ShortcutApp[]): void {
    const signature = catalogSignature(catalog);
    if (signature === this.catalogSignatureValue) return;
    this.catalog = [...catalog];
    this.catalogSignatureValue = signature;
    this.reconcile();
    this.onChanged?.();
  }

  private enqueueActivation<T>(run: () => Promise<T>): Promise<T> {
    const queued = this.activationQueue.then(run, run);
    this.activationQueue = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  }

  private enqueueMutation<T>(run: () => Promise<T>): Promise<T> {
    const queued = this.mutationQueue.then(run, run);
    this.mutationQueue = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  }

  private appKeyForAccelerator(accelerator: string): string | null {
    for (const app of this.catalog) {
      if (this.bindings.get(app.appKey) === accelerator) return app.appKey;
    }
    return null;
  }

  private runRegistered(accelerator: string, handler: () => Promise<string>): Promise<string> {
    const appKey = this.appKeyForAccelerator(accelerator);
    const current = () =>
      !this.disposed &&
      !this.recording &&
      this.handlers.get(accelerator) === handler &&
      this.appKeyForAccelerator(accelerator) === appKey;
    if (appKey === null || !current()) return Promise.resolve("unavailable");
    return this.enqueueActivation(() =>
      current()
        ? this.performActivation(appKey).catch(() => "unavailable")
        : Promise.resolve("unavailable"),
    );
  }

  async invokeRegistered(accelerator: string): Promise<string> {
    const canonical = normalizeAccelerator(accelerator, this.platform) ?? accelerator;
    if (!this.owned.has(canonical)) throw new Error("unavailable");
    const handler = this.handlers.get(canonical);
    if (!handler) throw new Error("unavailable");
    return handler();
  }

  async activate(appKey: string): Promise<string> {
    return this.enqueueActivation(() => this.performActivation(appKey).catch(() => "unavailable"));
  }

  private async performActivation(appKey: string): Promise<string> {
    if (this.disposed || this.recording) return "unavailable";
    const app = this.catalog.find((entry) => entry.appKey === appKey);
    if (!app) return "unavailable";
    if (await this.port.activateNative?.(appKey)) return "native";
    const snapshot = this.port.snapshot();
    if (snapshot.visible && snapshot.frontmost && snapshot.appKey === appKey) {
      this.port.hide();
      return "hidden";
    }
    const opened = await this.port.open(appKey);
    if (!opened) return "blocked";
    if (this.disposed) return "unavailable";
    if (!snapshot.visible || !snapshot.frontmost) {
      await this.port.reveal();
      return "shown";
    }
    return "switched";
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const accelerator of this.owned) {
      this.registrar.unregister(accelerator);
    }
    this.owned.clear();
    this.handlers.clear();
  }
}
