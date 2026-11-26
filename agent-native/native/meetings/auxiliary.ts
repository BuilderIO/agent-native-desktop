import {
  DEFAULT_REMINDER_LEAD_SECONDS,
  isMeetingTranscriptionLanguage,
  parseMeetingPreferences,
  type MeetingPreferences,
} from "./preferences.ts";
import { listNotificationApplications } from "./notification-applications.ts";
import type {
  NotificationPreferencesSnapshot,
  NotificationPreferencesUpdate,
  NotificationSettings,
} from "./notification-preferences.ts";
import { surfaceStyles } from "./surface-styles.ts";
import {
  configureMeetingPanel,
  meetingPanelOptions,
  type SurfaceWindow,
  type SurfaceWindowOptions,
} from "./surfaces.ts";

export type { SurfaceWindow, SurfaceWindowOptions } from "./surfaces.ts";

export type AuxiliaryWindow = SurfaceWindow & {
  setContentProtection?: ((value: boolean) => void) | undefined;
  setIgnoreMouseEvents?: ((value: boolean, options?: { forward: boolean }) => void) | undefined;
};

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PermissionKind = "microphone" | "system-audio" | "accessibility" | "calendar";
export type PermissionStatus = "granted" | "denied" | "unknown";
export type PermissionStatuses = Record<PermissionKind, PermissionStatus>;
/** Calendar connection is workspace state, not an EventKit permission grant. */
export type MeetingSetupState = {
  calendar: "connected" | "not-connected" | "unavailable";
  notifications: PermissionStatus;
};

export type AuxiliaryKind =
  | "permissions"
  | "settings"
  | "presence"
  | "privacy"
  | "preview"
  | "accessibility"
  | "status";

export interface PresenceParticipant {
  name: string;
}

export interface PresenceState {
  contextId?: string;
  participants: readonly PresenceParticipant[];
  allowRequestNotes?: boolean;
  permissionNeeded?: boolean;
  /** Host override; otherwise expand when access or notes actions are available. */
  expanded?: boolean;
}

export interface NotesRequestResult {
  success: boolean;
  error?: string;
}

export interface PrivacyState {
  screenSharing: boolean;
  captureProtected: boolean;
  message?: string;
}

export interface PreviewState {
  title: string;
  body: string;
}

export interface AccessibilityState {
  title: string;
  body: string;
  bounds?: Rect;
}

export interface StatusState {
  title: string;
  body: string;
}

export interface AuxiliaryActions {
  openPermissionSettings(permission: PermissionKind): void | Promise<void>;
  speakerTagsPermission?(): PermissionStatus;
  setupSpeakerTags?(): void | Promise<void>;
  recheckPermissions?(): void | Promise<void>;
  connectCalendar?(): void | Promise<void>;
  enableNotifications?(): void | Promise<void>;
  updateMeetingPreferences?(input: MeetingPreferences): Promise<MeetingPreferences>;
  notificationSettings?: NotificationSettings;
  openNotes?(): void | Promise<void>;
  requestNotes?(contextId?: string): NotesRequestResult | Promise<NotesRequestResult>;
  snoozePresence?(hours: number): void | Promise<void>;
  dismissPrivacy?(): void | Promise<void>;
}

export interface MeetingAuxiliaryOptions {
  permissionKinds?: readonly PermissionKind[];
  platform?: string;
  createWindow(options: SurfaceWindowOptions): AuxiliaryWindow;
  workArea: Rect | (() => Rect);
  /** Revocation is rechecked when any stored callback fires and when an async action settles. */
  isOwnerCurrent(): boolean;
  backgroundProof?: boolean;
  actions: AuxiliaryActions;
  onHide?(kind: AuxiliaryKind): void;
}

export interface MeetingAuxiliary {
  refreshSpeakerTags(): Promise<void>;
  showSettings(
    preferences: MeetingPreferences,
    notifications?: NotificationPreferencesSnapshot,
  ): Promise<void>;
  /** Explicit status views remain visible after repair is complete. */
  showPermissions(
    statuses: PermissionStatuses,
    focusPermission?: PermissionKind,
    setup?: MeetingSetupState,
    display?: "repair" | "status",
    sources?: { systemAudio: boolean },
  ): Promise<void>;
  showPresence(state: PresenceState): Promise<void>;
  showPrivacy(state: PrivacyState): Promise<void>;
  showPreview(state: PreviewState): Promise<void>;
  showAccessibility(state: AccessibilityState): Promise<void>;
  showStatus(state: StatusState): Promise<void>;
  hide(kind: AuxiliaryKind): void;
  revoke(): void;
  dispose(): void;
}

const defaultPermissionKinds: readonly PermissionKind[] = [
  "microphone",
  "system-audio",
  "accessibility",
];
const permissionLabels: Record<PermissionKind, string> = {
  microphone: "Microphone",
  "system-audio": "System audio",
  accessibility: "Accessibility",
  calendar: "Calendar",
};
const statusLabels: Record<PermissionStatus, string> = {
  granted: "Allowed",
  denied: "Denied",
  unknown: "Not set",
};
const snoozeHours: readonly number[] = [1, 2, 6, 24];
const dimensions: Record<AuxiliaryKind, { width: number; height: number }> = {
  permissions: { width: 264, height: 280 },
  settings: { width: 360, height: 440 },
  presence: { width: 52, height: 52 },
  privacy: { width: 440, height: 300 },
  preview: { width: 360, height: 220 },
  accessibility: { width: 558, height: 124 },
  status: { width: 360, height: 200 },
};
const expandedPresence = { width: 416, height: 376 };
const skipRequest = Symbol("skipRequest");

interface RenderSpec {
  html: string;
  allowed: readonly string[];
  bounds: Rect;
  clickThrough?: boolean;
  protection?: boolean;
  run(id: string, arg: string | undefined, live: () => boolean): void;
}

type RenderBuild = (token: number, window: AuxiliaryWindow) => RenderSpec;

interface Controller {
  version: number;
  token: number;
  window: AuxiliaryWindow;
  allowed: Set<string>;
  run(id: string, arg: string | undefined): void;
}

// The shared sheet brings the surface palette (--surface/--ink/--muted/--hairline and the dark equivalents); this module
// keeps only the tokens it owns. --border used to be its own name for the same hairline.
const styles = `${surfaceStyles}
:root{--border:var(--hairline);--fill:#f1efe7;--accent:#4a5b16;--accent-ink:#fff;--warn:#9c3d18;--good:#2f6b2f}
@media (prefers-color-scheme:dark){:root{--surface:#302f2c;--ink:#f5f4ef;--muted:#a7a59c;--border:#ffffff1f;--fill:#232220;--accent:#8ea125;--accent-ink:#1c1c17;--warn:#e0906d;--good:#bdd8b5}}
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;background:transparent;color:var(--ink);font:12px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}body{padding:6px}
.card{display:flex;flex-direction:column;gap:8px;height:100%;padding:10px;border:1px solid var(--border);border-radius:14px;background:var(--surface);box-shadow:0 6px 24px #00000026}
.head{display:flex;align-items:center;justify-content:space-between;gap:8px}.title{margin:0;font-size:13px;font-weight:600}
.sub{margin:0;color:var(--muted);font-size:11.5px;white-space:pre-wrap;overflow-wrap:anywhere}.error{margin:0;color:var(--warn);font-size:11.5px}
.list{display:flex;flex-direction:column;gap:4px;margin:0;padding:0;list-style:none}
.row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:26px;padding:0 8px;border-radius:8px;color:inherit;text-decoration:none}
a.row{background:var(--fill)}a.row[aria-selected=true]{outline:2px solid var(--accent);outline-offset:-2px}
.badge{font-size:10px;padding:1px 6px;border-radius:999px;background:var(--fill);color:var(--muted);white-space:nowrap}
.badge[data-state=granted]{color:var(--good)}.badge[data-state=denied]{color:var(--warn)}
.actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:auto}
a.button{display:inline-flex;align-items:center;justify-content:center;min-height:28px;padding:0 10px;border-radius:8px;background:var(--fill);color:var(--ink);text-decoration:none;font-weight:600;font-size:11.5px}
a.button.primary{background:var(--accent);color:var(--accent-ink)}a.button:hover{filter:brightness(.96)}a.button:focus-visible,a.icon:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.head .icons{display:flex;gap:4px}
a.icon{display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:6px;background:var(--fill);color:var(--muted);text-decoration:none;font-size:13px;line-height:1}
.people{display:flex;flex-direction:column;gap:4px;margin:0;padding:0;list-style:none}.people li{display:flex;align-items:center;gap:8px;min-height:28px;overflow-wrap:anywhere}
.avatar{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;flex:none;border-radius:50%;background:var(--fill);color:var(--muted);font-weight:600;font-size:10px}
.chooser{display:flex;gap:4px;flex-wrap:wrap}.chooser a{min-height:24px;padding:0 8px;font-size:11px}
.settings .card{overflow-y:auto}.settings-apps{max-height:132px;overflow-y:auto;margin-top:4px}
.settings summary{cursor:pointer}.settings [role=switch]{flex:none}
.presence{color-scheme:dark;font-family:'Inter','Inter Variable',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;--surface:#282827;--ink:#f5f5f1;--muted:#adada8;--border:#555551;--fill:#3a3a38;--accent:#b4c546;--accent-ink:#282827;--warn:#f2b8b5;--good:#b4c546}
.presence .card{position:relative;overflow-y:auto;gap:0;padding:14px;border:1px solid #555551;border-radius:24px;background:#282827;box-shadow:0 10px 30px #00000059;color:#f5f5f1}
.presence.perm .card{border-radius:36px;padding:22px}
.presence .tile{display:inline-flex;align-items:center;justify-content:center;width:48px;height:48px;flex:none;border-radius:18px;background:#b4c546;color:#282827;font-size:20px;font-weight:700;letter-spacing:.04em}
.presence .perm-title{margin:12px 0 4px;font-size:19px;line-height:24px;font-weight:600;letter-spacing:-.4px}
.presence .perm-body{margin:0;font-size:19px;line-height:24px;color:#adada8}
.presence .perm-hint{display:flex;align-items:center;gap:8px;margin:24px 0 0;font-size:19px;line-height:24px;color:#adada8}
.presence .hint-mark{display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;flex:none;border-radius:50%;border:2px solid #b4c546}
.presence .hint-mark:after{content:"";width:8px;height:8px;border-radius:50%;background:#b4c546}
.presence .presence-head{padding-right:64px;display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 10px}
.presence .presence-title{margin:0;font-size:14px;line-height:18px;font-weight:600;letter-spacing:-.2px}
.presence .people{display:flex;flex-direction:column;gap:0;margin:0;padding:0;border-radius:24px;background:#3a3a38;overflow:hidden;list-style:none}
.presence .people li{display:flex;align-items:center;gap:10px;min-height:0;padding:5px 12px;font-size:14px;line-height:18px;overflow-wrap:anywhere}
.presence .peer-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.presence .peer-more{margin:0;color:#adada8}
.presence .avatar{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;border-radius:50%;background:#4b4b49;color:#f5f5f1;font-weight:600;font-size:10px}
.presence .people .avatar{width:24px;height:24px}
.presence .presence-status{margin:12px 0 0;font-size:14px;line-height:18px;color:#adada8}
.presence .presence-status.alert{color:#f2b8b5}
.presence .presence-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:auto;padding-top:12px}
.presence .cta{display:flex;align-items:center;justify-content:center;flex:1 1 100%;min-height:58px;border-radius:999px;background:#b4c546;color:#282827;font-size:20px;font-weight:500;text-decoration:none}
.presence .cta:hover{background:#c1cf61}
.presence .ghost{display:inline-flex;align-items:center;justify-content:center;min-height:28px;padding:0 10px;border-radius:999px;color:#f5f5f1;text-decoration:none;font-size:14px}
.presence .ghost:hover{background:#3f3f3c}
.presence .presence-controls{position:absolute;top:14px;right:14px;display:flex;gap:4px}.presence .control{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;color:#adada8;text-decoration:none;font-size:20px}.presence .control:hover{background:#3f3f3c;color:#f5f5f1}
.presence .presence-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:6px;margin-top:10px;font-size:14px;color:#adada8}
.presence .remind{position:relative}
.presence .remind summary{display:inline-flex;align-items:center;min-height:28px;padding:0 10px;border-radius:999px;cursor:pointer;list-style:none}
.presence .remind summary::-webkit-details-marker{display:none}
.presence .remind summary:hover{background:#3f3f3c}
.presence .remind-menu{position:absolute;bottom:100%;left:50%;transform:translateX(-50%);display:flex;flex-direction:column;gap:2px;margin-bottom:6px;padding:6px;border:1px solid #555551;border-radius:14px;background:#232322;box-shadow:0 8px 20px #00000066}
.presence .remind-menu a{display:block;padding:6px 10px;border-radius:8px;color:#f5f5f1;text-decoration:none;white-space:nowrap}
.presence .remind-menu a:hover{background:#3f3f3c}
.presence :focus-visible{outline:2px solid #b4c546;outline-offset:2px}
.presence .rail{display:flex;align-items:stretch;justify-content:center;gap:0;height:100%;padding:0;border:0;border-radius:0;background:transparent;box-shadow:none}
.presence .rail-handle{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;height:100%;padding:4px 0;border:1px solid #62625e;border-radius:18px;background:#282827;color:#d5d5d3;text-decoration:none;box-shadow:0 2px 6px #00000040}
.presence .monogram{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;flex:none;border-radius:9px;background:#b4c546;color:#282827;font-size:11px;font-weight:700}
.presence .rail .avatar{margin-top:-4px}`;

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts
    .slice(0, 2)
    .map((part) => part[0] ?? "")
    .join("");
  return (letters || "?").toUpperCase().slice(0, 2);
}

export function page(inner: string, variant = ""): string {
  const body = variant ? ` class="${variant}"` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>${styles}</style></head><body${body}>${inner}</body></html>`;
}

function clampToWorkArea(desired: Rect, area: Rect): Rect {
  const width = Math.min(
    Math.max(1, Math.round(desired.width)),
    Math.max(1, Math.round(area.width)),
  );
  const height = Math.min(
    Math.max(1, Math.round(desired.height)),
    Math.max(1, Math.round(area.height)),
  );
  return {
    x: Math.round(Math.min(Math.max(desired.x, area.x), area.x + area.width - width)),
    y: Math.round(Math.min(Math.max(desired.y, area.y), area.y + area.height - height)),
    width,
    height,
  };
}

function anchoredBounds(
  kind: AuxiliaryKind,
  area: Rect,
  placement: "center" | "top" | "bottom" = "center",
): Rect {
  const { width, height } = dimensions[kind];
  const y =
    placement === "top"
      ? area.y
      : placement === "bottom"
        ? area.y + area.height - height
        : area.y + Math.round((area.height - height) / 2);
  return { x: area.x + area.width - width, y, width, height };
}

function railBounds(state: PresenceState, area: Rect): Rect {
  const count = state.participants.length;
  return {
    x: area.x + area.width - 52,
    y:
      area.y + Math.round((area.height - (52 + (count > 0 ? 8 : 0) + Math.min(count, 3) * 24)) / 2),
    width: 52,
    height: 52 + (count > 0 ? 8 : 0) + Math.min(count, 3) * 24,
  };
}

function expandedBounds(area: Rect): Rect {
  return {
    x: area.x + area.width - expandedPresence.width,
    y: area.y + Math.round((area.height - expandedPresence.height) / 2),
    width: expandedPresence.width,
    height: expandedPresence.height,
  };
}

/** Strict, local-only action scheme: aux-action://<kind>/<capability>/<action>[/<argument>]. */
function parseAction(
  url: string,
): { kind: string; token: number; id: string; arg?: string } | undefined {
  const match = /^aux-action:\/\/([a-z-]+)\/(\d+)\/([a-z-]+)(?:\/([A-Za-z0-9-]+))?$/.exec(url);
  if (!match) return undefined;
  const kind = match[1];
  const tokenText = match[2];
  const id = match[3];
  if (!kind || !tokenText || !id) return undefined;
  const token = Number(tokenText);
  if (!Number.isSafeInteger(token)) return undefined;
  const arg = match[4];
  return arg === undefined ? { kind, token, id } : { kind, token, id, arg };
}

/**
 * Local auxiliary window manager: background-only, focus-free, escaped local content, torn down
 * on hide/revoke/dispose. Hosts supply permissions, presence, and capture facts. Every render
 * embeds a fresh capability token in its action URLs, so a stale href cannot act on a later
 * snapshot.
 */
export function bootMeetingAuxiliary(options: MeetingAuxiliaryOptions): MeetingAuxiliary {
  const configuredPermissionKinds = (options.permissionKinds ?? defaultPermissionKinds).filter(
    (kind) => kind !== "calendar",
  );
  let permissionKinds = configuredPermissionKinds;
  let disposed = false;
  let generation = 0;
  let renderToken = 0;
  let presenceToken = 0;
  let presenceRequestToken: number | undefined;
  let presenceExpandedOverride: boolean | undefined;
  let permissionsStatuses: PermissionStatuses = {
    microphone: "unknown",
    "system-audio": "unknown",
    accessibility: "unknown",
    calendar: "unknown",
  };
  let permissionsSelected: PermissionKind | undefined;
  let presenceState: PresenceState = { participants: [] };
  let presenceNotice: { pending?: boolean; error?: string; requested?: boolean } = {};
  const windows = new Map<AuxiliaryKind, AuxiliaryWindow>();
  const versions = new Map<AuxiliaryKind, number>();
  const pending = new Map<AuxiliaryKind, Promise<void>>();
  const controllers = new Map<AuxiliaryKind, Controller>();
  const tokens = new Map<AuxiliaryKind, number>();

  const current = () => !disposed && options.isOwnerCurrent();
  const resolveWorkArea = (): Rect =>
    typeof options.workArea === "function" ? options.workArea() : options.workArea;

  function hide(kind: AuxiliaryKind): void {
    if (kind === "settings") {
      settingsAttempt++;
      settingsBusy = false;
    }
    if (kind === "permissions") {
      setupAttempt++;
      setupBusy = false;
    }
    if (kind === "presence") {
      presenceToken++;
      presenceRequestToken = undefined;
      presenceNotice = {};
      presenceExpandedOverride = undefined;
    }
    versions.set(kind, (versions.get(kind) ?? 0) + 1);
    controllers.delete(kind);
    const window = windows.get(kind);
    if (window && !window.isDestroyed()) window.hide();
    options.onHide?.(kind);
  }

  function dispatch(kind: AuxiliaryKind, window: AuxiliaryWindow, url: string): void {
    if (!current()) {
      revoke();
      return;
    }
    const controller = controllers.get(kind);
    if (!controller || controller.window !== window) return;
    const parsed = parseAction(url);
    if (!parsed || parsed.kind !== kind) return;
    const expected = tokens.get(kind);
    if (expected === undefined || parsed.token !== expected || parsed.token !== controller.token) {
      return;
    }
    if (!controller.allowed.has(parsed.id)) return;
    controller.run(parsed.id, parsed.arg);
  }

  function getWindow(kind: AuxiliaryKind): AuxiliaryWindow {
    const existing = windows.get(kind);
    if (existing && !existing.isDestroyed()) return existing;
    const { width, height } = dimensions[kind];
    const window = options.createWindow({
      ...meetingPanelOptions(options.platform),
      ...(kind === "presence" ? { acceptFirstMouse: true } : {}),
      ...(kind === "privacy" ? { enableLargerThanScreen: true } : {}),
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      focusable: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: {
        devTools: false,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        focusOnNavigation: false,
      },
    });
    configureMeetingPanel(
      window,
      kind === "permissions"
        ? "pop-up-menu"
        : kind === "privacy" || kind === "status"
          ? "screen-saver"
          : "floating",
      options.platform,
    );
    window.setFocusable(false);
    window.webContents.setWindowOpenHandler?.(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => {
      event.preventDefault();
      dispatch(kind, window, url);
    });
    windows.set(kind, window);
    return window;
  }

  function runAction(fn: () => unknown, live: () => boolean, after?: () => void): void {
    if (!live()) {
      if (!current()) revoke();
      return;
    }
    let result: unknown;
    try {
      result = fn();
    } catch {
      if (!current()) revoke();
      return;
    }
    const succeed = () => {
      if (!current()) {
        revoke();
        return;
      }
      if (after && live()) after();
    };
    const fail = () => {
      if (!current()) revoke();
    };
    if (result && typeof (result as Promise<unknown>).then === "function") {
      void Promise.resolve(result).then(succeed, fail);
    } else succeed();
  }

  function render(kind: AuxiliaryKind, build: RenderBuild): Promise<void> {
    if (!current()) {
      revoke();
      return Promise.resolve();
    }
    const version = (versions.get(kind) ?? 0) + 1;
    versions.set(kind, version);
    const token = ++renderToken;
    tokens.set(kind, token);
    const epoch = generation;
    const task = (pending.get(kind) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (!current()) {
          revoke();
          return;
        }
        if (epoch !== generation || versions.get(kind) !== version) return;
        const window = getWindow(kind);
        const spec = build(token, window);
        const live = () =>
          current() &&
          controllers.get(kind) === controller &&
          controllers.get(kind)?.token === token &&
          versions.get(kind) === version &&
          !window.isDestroyed();
        let controller!: Controller;
        controller = {
          version,
          token,
          window,
          allowed: new Set(spec.allowed),
          run(id, arg) {
            if (!live()) return;
            if (!spec.allowed.includes(id)) return;
            spec.run(id, arg, live);
          },
        };
        controllers.set(kind, controller);
        window.setBounds(clampToWorkArea(spec.bounds, resolveWorkArea()));
        if (spec.protection !== undefined && typeof window.setContentProtection === "function") {
          window.setContentProtection(spec.protection);
        }
        if (typeof window.setIgnoreMouseEvents === "function") {
          window.setIgnoreMouseEvents(spec.clickThrough ?? false, { forward: true });
        }
        try {
          await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(spec.html)}`);
        } catch {
          if (!current()) {
            revoke();
            return;
          }
          const stillLive = live();
          if (stillLive) controllers.delete(kind);
          if (!stillLive) return;
          window.hide();
          throw new Error("Could not display meeting surface");
        }
        if (!current()) {
          revoke();
          return;
        }
        if (!live()) return;
        if (options.backgroundProof) window.hide();
        else window.showInactive();
      });
    pending.set(kind, task);
    return task;
  }

  function presenceLive(token: number): boolean {
    return current() && token === presenceToken && controllers.has("presence");
  }

  function settlePresenceRequest(token: number, result: NotesRequestResult | undefined): void {
    if (presenceRequestToken === token) presenceRequestToken = undefined;
    if (!current()) {
      revoke();
      return;
    }
    if (!presenceLive(token)) return;
    presenceNotice =
      result?.success === true
        ? { requested: true }
        : { error: result?.error ?? "Could not request notes. Try again." };
    void renderPresence().catch(() => {});
  }

  function requestNotes(): void {
    if (presenceRequestToken !== undefined || !options.actions.requestNotes) return;
    const token = presenceToken;
    const contextId = presenceState.contextId;
    presenceRequestToken = token;
    presenceNotice = { pending: true };
    void renderPresence().catch(() => {});
    void Promise.resolve()
      .then(() => {
        if (!current()) {
          if (presenceRequestToken === token) presenceRequestToken = undefined;
          revoke();
          return skipRequest;
        }
        if (
          presenceRequestToken !== token ||
          !presenceLive(token) ||
          !presenceState.allowRequestNotes ||
          presenceState.permissionNeeded ||
          presenceState.participants.length === 0
        ) {
          if (presenceRequestToken === token) {
            presenceRequestToken = undefined;
            presenceNotice = {};
            if (presenceLive(token)) void renderPresence().catch(() => {});
          }
          return skipRequest;
        }
        return options.actions.requestNotes!(contextId);
      })
      .then(
        (result) => {
          if (result === skipRequest) return;
          settlePresenceRequest(token, result);
        },
        () => settlePresenceRequest(token, undefined),
      );
  }

  function shouldExpandPresence(state: PresenceState): boolean {
    if (presenceExpandedOverride !== undefined) return presenceExpandedOverride;
    if (presenceNotice.pending || presenceNotice.requested || presenceNotice.error !== undefined) {
      return true;
    }
    if (state.expanded !== undefined) return state.expanded;
    return state.permissionNeeded === true || state.allowRequestNotes === true;
  }

  function renderPresence(): Promise<void> {
    const state = presenceState;
    const notice = presenceNotice;
    const expanded = shouldExpandPresence(state);
    const area = resolveWorkArea();
    return render("presence", (token) => {
      const base = `aux-action://presence/${token}`;
      const participants = state.participants
        .map((participant) => (typeof participant.name === "string" ? participant.name : ""))
        .filter((name) => name.length > 0);
      if (!expanded) {
        const shownRail =
          participants.length > 3 ? participants.slice(0, 2) : participants.slice(0, 3);
        const avatars = shownRail
          .map(
            (name) =>
              `<span class="avatar" aria-hidden="true">${escapeHtml(initials(name))}</span>`,
          )
          .join("");
        const extra =
          participants.length > shownRail.length
            ? `<span class="avatar more" aria-hidden="true">${participants.length - shownRail.length}</span>`
            : "";
        const count = participants.length;
        const label = `${count} ${count === 1 ? "person is" : "people are"} taking notes. Expand.`;
        const html = page(
          `<div class="rail"><a class="rail-handle" href="${base}/expand" aria-label="${escapeHtml(label)}" aria-expanded="false"><span class="monogram" aria-hidden="true">MN</span>${avatars}${extra}</a></div>`,
          "presence rail",
        );
        return {
          html,
          allowed: ["expand"],
          bounds: railBounds(state, area),
          clickThrough: false,
          run(id, _arg, live) {
            if (id !== "expand") return;
            if (!live()) return;
            presenceExpandedOverride = true;
            void renderPresence().catch(() => {});
          },
        };
      }
      const allowed: string[] = ["collapse", "dismiss"];
      const actions: string[] = [];
      const foot: string[] = [];
      if (state.permissionNeeded) {
        allowed.push("open");
        actions.push(`<a class="cta" href="${base}/open/accessibility">Allow accessibility</a>`);
        if (options.actions.recheckPermissions) {
          allowed.push("refresh");
          foot.push(`<a class="ghost" href="${base}/refresh">Check again</a>`);
        }
        if (options.actions.snoozePresence) {
          allowed.push("snooze");
          foot.push(
            `<details class="remind"><summary>Remind me later</summary><div class="remind-menu">${snoozeHours
              .map(
                (hours) =>
                  `<a href="${base}/snooze/${hours}">${hours === 24 ? "24 hours (tomorrow)" : hours === 1 ? "1 hour" : `${hours} hours`}</a>`,
              )
              .join("")}</div></details>`,
          );
        }
      } else {
        if (
          participants.length > 0 &&
          state.allowRequestNotes &&
          options.actions.requestNotes &&
          !notice.pending
        ) {
          allowed.push("request-notes");
          actions.push(`<a class="cta" href="${base}/request-notes">Request notes</a>`);
        }
        if (options.actions.openNotes) {
          allowed.push("open-notes");
          foot.push(`<a class="ghost" href="${base}/open-notes">Open notes</a>`);
        }
      }
      const controls = `<div class="presence-controls"><a class="control" href="${base}/collapse" aria-label="Collapse">‹</a><a class="control" href="${base}/dismiss" aria-label="Close">×</a></div>`;
      const shown = participants.slice(0, 4);
      const people = shown.length
        ? `<ul class="people" role="list" aria-label="${escapeHtml("People taking notes")}">${shown
            .map(
              (name) =>
                `<li><span class="avatar" aria-hidden="true">${escapeHtml(initials(name))}</span><span class="peer-name">${escapeHtml(name)}</span></li>`,
            )
            .join("")}${
            participants.length > shown.length
              ? `<li class="peer-more">${escapeHtml(`and ${participants.length - shown.length} more`)}</li>`
              : ""
          }</ul>`
        : `<p class="presence-status">${escapeHtml("People will appear here when they start taking notes.")}</p>`;
      const count = participants.length;
      const heading =
        count === 0
          ? "No one is taking notes yet"
          : count === 1
            ? "1 person is taking notes"
            : `${count} people are taking notes`;
      const content = state.permissionNeeded
        ? `<span class="tile" aria-hidden="true">MN</span><h1 class="perm-title">${escapeHtml("See who is taking notes")}</h1><p class="perm-body">${escapeHtml("Allow accessibility access to see who is taking notes in your meetings.")}</p><p class="perm-hint"><span class="hint-mark" aria-hidden="true"></span>${escapeHtml("Set up in System Settings")}</p>`
        : `<div class="presence-head"><h1 class="presence-title">${escapeHtml(heading)}</h1></div>${people}`;
      const status = notice.pending
        ? `<p class="presence-status" role="status">${escapeHtml("Requesting notes\u2026")}</p>`
        : notice.requested
          ? `<p class="presence-status" role="status">${escapeHtml("Notes requested. You can try again if needed.")}</p>`
          : notice.error !== undefined
            ? `<p class="presence-status alert" role="alert">${escapeHtml(notice.error)}</p>`
            : "";
      const html = page(
        `<div class="card">${controls}${content}${status}<div class="presence-actions">${actions.join("")}</div><div class="presence-foot">${foot.join("")}</div></div>`,
        state.permissionNeeded ? "presence perm" : "presence peer",
      );
      return {
        html,
        allowed,
        bounds: expandedBounds(area),
        clickThrough: false,
        run(id, arg, live) {
          if (id === "collapse") {
            if (!live()) return;
            presenceExpandedOverride = false;
            void renderPresence().catch(() => {});
            return;
          }
          if (id === "open") {
            if (arg !== "accessibility") return;
            runAction(() => options.actions.openPermissionSettings("accessibility"), live);
            return;
          }
          if (id === "refresh") {
            if (!options.actions.recheckPermissions) return;
            runAction(() => options.actions.recheckPermissions!(), live);
            return;
          }
          if (id === "request-notes") {
            if (!options.actions.requestNotes || presenceNotice.pending) return;
            requestNotes();
            return;
          }
          if (id === "open-notes") {
            if (!options.actions.openNotes) return;
            runAction(() => options.actions.openNotes!(), live);
            return;
          }
          if (id === "snooze") {
            const hours = Number(arg);
            if (!Number.isInteger(hours) || !snoozeHours.includes(hours)) return;
            if (!options.actions.snoozePresence) return;
            runAction(
              () => options.actions.snoozePresence!(hours),
              live,
              () => hide("presence"),
            );
            return;
          }
          if (id === "dismiss" && live()) hide("presence");
        },
      };
    });
  }

  let setupState: MeetingSetupState | undefined;
  let setupAttempt = 0;
  let setupBusy = false;
  let setupFailed = false;
  function runSetupAction(action: () => void | Promise<void>) {
    if (setupBusy || !current()) return;
    const attempt = ++setupAttempt;
    setupBusy = true;
    setupFailed = false;
    void renderPermissions().catch(() => {});
    void Promise.resolve()
      .then(() => {
        if (current() && attempt === setupAttempt) return action();
      })
      .then(
        () => settle(false),
        () => settle(true),
      );
    function settle(failed: boolean) {
      if (!current() || attempt !== setupAttempt) return;
      setupBusy = false;
      setupFailed = failed;
      void renderPermissions().catch(() => {});
    }
  }
  function renderPermissions(): Promise<void> {
    const setup = setupState;
    const statuses = permissionsStatuses;
    const selected = permissionsSelected;
    const kinds = permissionKinds;
    return render("permissions", (token) => {
      const base = `aux-action://permissions/${token}`;
      const rows = kinds
        .map((kind, index) => {
          const status = statuses[kind];
          const content = `<span>${escapeHtml(permissionLabels[kind])}</span><span class="badge" data-state="${status}">${escapeHtml(statusLabels[status])}</span>`;
          if (status === "granted") return `<li class="row">${content}</li>`;
          return `<li><a class="row" href="${base}/select/${index}" aria-selected="${kind === selected}">${content}</a></li>`;
        })
        .join("");
      const allowed: string[] = ["dismiss", "select"];
      const actions: string[] = [];
      if (selected !== undefined && statuses[selected] !== "granted") {
        allowed.push("open");
        actions.push(
          `<a class="button primary" href="${base}/open/${selected}">Open ${escapeHtml(permissionLabels[selected])} settings</a>`,
        );
      }
      if (options.actions.recheckPermissions) {
        allowed.push("refresh");
        actions.push(`<a class="button" href="${base}/refresh">Check again</a>`);
      }
      const setupRows = setup
        ? `<li class="row"><span>Calendar connection</span><span class="badge" data-state="${setup.calendar === "connected" ? "granted" : "unknown"}">${setup.calendar === "connected" ? "Connected" : setup.calendar === "unavailable" ? "Unavailable" : "Not connected"}</span></li><li class="row"><span>Notifications</span><span class="badge" data-state="${setup.notifications}">${statusLabels[setup.notifications]}</span></li>`
        : "";
      if (
        setup &&
        !setupBusy &&
        setup.calendar !== "connected" &&
        options.actions.connectCalendar
      ) {
        allowed.push("connect-calendar");
        actions.push(`<a class="button" href="${base}/connect-calendar">Connect calendar</a>`);
      }
      if (
        setup &&
        !setupBusy &&
        setup.notifications !== "granted" &&
        options.actions.enableNotifications
      ) {
        allowed.push("enable-notifications");
        actions.push(
          `<a class="button" href="${base}/enable-notifications">Enable notifications</a>`,
        );
      }
      const ready =
        setup &&
        setup.calendar === "connected" &&
        setup.notifications === "granted" &&
        kinds.every((kind) => statuses[kind] === "granted");
      const summary = ready
        ? "Ready to take notes. Recording starts only when you choose it."
        : !setup && kinds.every((kind) => statuses[kind] === "granted")
          ? "All requested device permissions are allowed."
          : "Select a permission, then open settings.";
      const html = page(
        `<div class="card"><div class="head"><h1 class="title">${escapeHtml(setup ? "Set up Meeting Notes" : "Meeting access")}</h1><span class="icons"><a class="icon" href="${base}/dismiss" aria-label="Close">\u00d7</a></span></div><p class="sub">${escapeHtml(summary)}</p><ul class="list">${rows}${setupRows}</ul>${setupBusy ? '<p class="sub" role="status">Checking access…</p>' : setupFailed ? '<p class="error" role="alert">Could not update setup. Try again.</p>' : ""}<div class="actions">${actions.join("")}</div></div>`,
      );
      return {
        html,
        allowed,
        bounds: setup
          ? {
              ...anchoredBounds("permissions", resolveWorkArea()),
              height: Math.min(440, resolveWorkArea().height),
              y:
                resolveWorkArea().y + Math.max(0, Math.round((resolveWorkArea().height - 440) / 2)),
            }
          : anchoredBounds("permissions", resolveWorkArea()),
        clickThrough: false,
        run(id, arg, live) {
          if (id === "connect-calendar" && setup && options.actions.connectCalendar) {
            if (live()) runSetupAction(() => options.actions.connectCalendar!());
            return;
          }
          if (id === "enable-notifications" && setup && options.actions.enableNotifications) {
            if (live()) runSetupAction(() => options.actions.enableNotifications!());
            return;
          }
          if (id === "select") {
            const index = Number(arg);
            if (!Number.isInteger(index)) return;
            const kind = kinds[index];
            if (!kind || statuses[kind] === "granted") return;
            if (!live()) return;
            permissionsSelected = kind;
            void renderPermissions().catch(() => {});
            return;
          }
          if (id === "open") {
            if (!selected || arg !== selected || statuses[selected] === "granted") return;
            runAction(() => options.actions.openPermissionSettings(selected), live);
            return;
          }
          if (id === "refresh") {
            if (!options.actions.recheckPermissions) return;
            runAction(() => options.actions.recheckPermissions!(), live);
            return;
          }
          if (id === "dismiss" && live()) hide("permissions");
        },
      };
    });
  }

  let meetingSettings: MeetingPreferences | undefined;
  let notificationSettings: NotificationPreferencesSnapshot | undefined;
  let settingsAttempt = 0;
  let settingsBusy = false;
  let settingsFailed = false;
  function renderSettings(): Promise<void> {
    const snapshot = meetingSettings;
    if (!snapshot) return Promise.resolve();
    return render("settings", (token) => {
      const base = `aux-action://settings/${token}`;
      const allowed = ["dismiss"];
      const speakerPermission = options.actions.speakerTagsPermission?.();
      if (speakerPermission === "denied" && options.actions.setupSpeakerTags)
        allowed.push("speaker-tags");
      const speakerTags =
        speakerPermission === undefined
          ? ""
          : `<div class="row"><div><strong>Speaker tags</strong><p class="sub">Identify who is speaking in your calls</p></div>${
              speakerPermission === "granted"
                ? '<span class="badge">Enabled</span>'
                : allowed.includes("speaker-tags")
                  ? `<a class="button" href="${base}/speaker-tags">Set up</a>`
                  : '<span class="badge">Off</span>'
            }</div>`;
      const notifications = notificationSettings;
      const adapter = options.actions.notificationSettings;
      const apps = listNotificationApplications();
      const leadSeconds =
        snapshot.notificationLeadSeconds === DEFAULT_REMINDER_LEAD_SECONDS
          ? 60
          : snapshot.notificationLeadSeconds;
      const notificationControls = !notifications
        ? ""
        : (
            [
              [
                "scheduled",
                "Scheduled meetings",
                leadSeconds === 0
                  ? "Show notifications when meetings start based on your Calendar"
                  : `Show notifications ${leadSeconds / 60} ${leadSeconds === 60 ? "minute" : "minutes"} before meetings start based on your Calendar`,
                notifications.scheduledNotifications,
              ],
              [
                "detected",
                "Auto-detected meetings",
                "Show notifications when a call is detected. You can mute specific apps below.",
                notifications.detectedNotifications,
              ],
              [
                "auto-start",
                "Auto-start detected meetings",
                "When Meeting Notes detects a call, start transcribing with Meeting Notes by default",
                notifications.autoStartDetectedMeetings,
              ],
            ] as const
          )
            .map(([id, label, description, checked]) => {
              if (adapter && !settingsBusy) allowed.push(id);
              const toggle = allowed.includes(id)
                ? `<a class="button" role="switch" aria-label="${label}" aria-checked="${checked}" href="${base}/${id}">${checked ? "On" : "Off"}</a>`
                : `<span role="switch" aria-label="${label}" aria-checked="${checked}" aria-disabled="true">${checked ? "On" : "Off"}</span>`;
              return `<div class="row"><div><strong>${label}</strong><p class="sub">${description}</p></div>${toggle}</div>`;
            })
            .join("");
      const mutableApps = !!(notifications?.detectedNotifications && adapter && !settingsBusy);
      if (mutableApps) allowed.push("app");
      const selected = apps
        .flatMap(({ id, label }, index) => {
          if (!notifications?.silencedAppIds.includes(id)) return [];
          const name = escapeHtml(label);
          return [
            mutableApps
              ? `<a class="button" aria-label="Remove ${name}" href="${base}/app/${index}">${name} ×</a>`
              : `<span class="badge">${name}</span>`,
          ];
        })
        .join("");
      const appChoices = mutableApps
        ? apps
            .flatMap(({ id, label }, index) =>
              notifications?.silencedAppIds.includes(id)
                ? []
                : [`<a class="row" href="${base}/app/${index}">${escapeHtml(label)}</a>`],
            )
            .join("")
        : "";
      const appPicker = !notifications
        ? ""
        : `<div class="chooser">${selected}</div>${
            mutableApps
              ? `<details><summary>Select apps...</summary><div class="list settings-apps">${appChoices || "All apps are muted."}</div></details>`
              : ""
          }`;
      const control = (id: string, label: string) => {
        if (!options.actions.updateMeetingPreferences || settingsBusy)
          return `<span>${label}</span>`;
        allowed.push(id.split("/")[0]!);
        return `<a class="button" href="${base}/${id}">${label}</a>`;
      };
      const timing = [0, 60, 300, 600]
        .map((seconds) =>
          control(
            `timing/${seconds}`,
            `${seconds === 0 ? "At start" : `${seconds / 60} min before`}${seconds === leadSeconds ? " ✓" : ""}`,
          ),
        )
        .join("");
      const canChangeLanguage = options.actions.updateMeetingPreferences && !settingsBusy;
      if (canChangeLanguage) allowed.push("language");
      const languages = (
        [
          ["en", "English (best quality)"],
          ["multi", "Multi-language"],
        ] as const
      )
        .map(([value, label]) => {
          const selected = snapshot.transcriptionLanguage === value;
          const current = `aria-current="${selected}"`;
          return canChangeLanguage
            ? `<a class="button${selected ? " primary" : ""}" ${current} href="${base}/language/${value}">${label}</a>`
            : `<span class="badge" ${current}>${label}</span>`;
        })
        .join("");
      if (options.actions.connectCalendar && !settingsBusy) allowed.push("calendars");
      const html = page(
        `<div class="card"><div class="head"><h1 class="title">Meeting settings</h1><a class="icon" href="${base}/dismiss" aria-label="Close">×</a></div><div class="row"><div><strong id="language-label">Transcription language</strong><p class="sub">Select the language you speak in meetings.</p></div><div class="chooser" role="group" aria-labelledby="language-label">${languages}</div></div>${speakerTags}${notificationControls}${appPicker}<div class="row"><span>Audio sources</span>${control("audio", snapshot.systemAudio ? "Microphone + system" : "Microphone only")}</div><p class="sub">Audio changes apply to the next recording.</p><p class="sub">Notification timing</p><div class="actions" style="margin-top:0">${timing}</div><div class="row"><span>Calendars: ${snapshot.calendarIds === null ? "All available" : snapshot.calendarIds.length === 0 ? "None" : `${snapshot.calendarIds.length} selected`}</span>${allowed.includes("calendars") ? `<a class="button" href="${base}/calendars">Choose calendars</a>` : ""}</div>${settingsBusy ? '<p class="sub" role="status">Saving…</p>' : settingsFailed ? '<p class="error" role="alert">Could not save settings. Try again.</p>' : ""}</div>`,
        "settings",
      );
      return {
        html,
        allowed,
        bounds: anchoredBounds("settings", resolveWorkArea()),
        run(id: string, arg: string | undefined, live: () => boolean) {
          if (!live()) return;
          if (id === "dismiss") {
            hide("settings");
            return;
          }
          if (id === "calendars") {
            if (options.actions.connectCalendar)
              runAction(() => options.actions.connectCalendar!(), live);
            return;
          }
          if (id === "speaker-tags") {
            if (options.actions.setupSpeakerTags)
              runAction(() => options.actions.setupSpeakerTags!(), live);
            return;
          }
          if (settingsBusy) return;
          let next: MeetingPreferences | undefined;
          let patch: NotificationPreferencesUpdate | undefined;
          if (adapter && notifications) {
            const expectedRevision = notifications.revision;
            if (id === "scheduled")
              patch = {
                expectedRevision,
                scheduledNotifications: !notifications.scheduledNotifications,
              };
            if (id === "detected")
              patch = {
                expectedRevision,
                detectedNotifications: !notifications.detectedNotifications,
              };
            if (id === "auto-start")
              patch = {
                expectedRevision,
                autoStartDetectedMeetings: !notifications.autoStartDetectedMeetings,
              };
            if (id === "app" && mutableApps && arg !== undefined) {
              const app = apps[Number(arg)];
              if (app) {
                const muted = notifications.silencedAppIds;
                patch = {
                  expectedRevision,
                  silencedAppIds: muted.includes(app.id)
                    ? muted.filter((item) => item !== app.id)
                    : [...muted, app.id],
                };
              }
            }
          }
          const update = options.actions.updateMeetingPreferences;
          if (update && id === "audio") next = { ...snapshot, systemAudio: !snapshot.systemAudio };
          if (update && id === "language" && isMeetingTranscriptionLanguage(arg))
            next = { ...snapshot, transcriptionLanguage: arg };
          if (update && id === "timing" && ["0", "60", "300", "600"].includes(arg ?? ""))
            next = { ...snapshot, notificationLeadSeconds: Number(arg) };
          if (!next && !patch) return;
          const attempt = ++settingsAttempt;
          const saving = () => current() && attempt === settingsAttempt;
          settingsBusy = true;
          settingsFailed = false;
          void renderSettings().catch(() => {});
          void Promise.resolve()
            .then(async () => {
              if (!saving()) return;
              if (patch && adapter) {
                let result = await adapter.update(patch, saving);
                if (result.status === "stale_revision" && saving())
                  result = await adapter.read(saving);
                if (!saving()) return;
                if (result.status === "ok") notificationSettings = result.snapshot;
                else settingsFailed = result.status !== "authentication_cancelled";
              } else if (next && update) {
                const result = await update(parseMeetingPreferences(next));
                if (saving()) meetingSettings = parseMeetingPreferences(result);
                if (adapter && saving()) {
                  const refreshed = await adapter.read(saving);
                  if (saving() && refreshed.status === "ok")
                    notificationSettings = refreshed.snapshot;
                }
              }
            })
            .catch(() => {
              if (saving()) settingsFailed = true;
            })
            .finally(() => {
              if (!saving()) return;
              settingsBusy = false;
              void renderSettings().catch(() => {});
            });
        },
      };
    });
  }

  function revoke(): void {
    if (disposed) return;
    disposed = true;
    settingsAttempt++;
    setupAttempt++;
    generation++;
    controllers.clear();
    for (const window of windows.values()) {
      if (!window.isDestroyed()) {
        window.hide();
        window.destroy();
      }
    }
    windows.clear();
  }

  return {
    refreshSpeakerTags() {
      return controllers.has("settings") ? renderSettings() : Promise.resolve();
    },
    showSettings(preferences, notifications) {
      settingsAttempt++;
      settingsBusy = false;
      settingsFailed = false;
      meetingSettings = parseMeetingPreferences(preferences);
      notificationSettings = notifications;
      return renderSettings();
    },
    showPermissions(statuses, focusPermission, setup, display = "repair", sources) {
      setupAttempt++;
      setupBusy = false;
      setupFailed = false;
      setupState = setup ? { ...setup } : undefined;
      permissionsStatuses = { ...statuses };
      permissionKinds =
        sources?.systemAudio === false
          ? configuredPermissionKinds.filter((kind) => kind !== "system-audio")
          : configuredPermissionKinds;
      const firstOpen = permissionKinds.find((kind) => permissionsStatuses[kind] !== "granted");
      permissionsSelected =
        focusPermission &&
        permissionKinds.some((kind) => kind === focusPermission) &&
        permissionsStatuses[focusPermission] !== "granted"
          ? focusPermission
          : firstOpen;
      if (firstOpen === undefined && !setupState && display === "repair") {
        hide("permissions");
        return Promise.resolve();
      }
      return renderPermissions();
    },
    showPresence(state) {
      const snapshot: PresenceState = {
        ...(state.contextId === undefined ? {} : { contextId: state.contextId }),
        participants: state.participants.map((participant) => ({ name: participant.name })),
        ...(state.allowRequestNotes === undefined
          ? {}
          : { allowRequestNotes: state.allowRequestNotes }),
        ...(state.permissionNeeded === undefined
          ? {}
          : { permissionNeeded: state.permissionNeeded }),
        ...(state.expanded === undefined ? {} : { expanded: state.expanded }),
      };
      const sameContext =
        snapshot.contextId !== undefined && snapshot.contextId === presenceState.contextId;
      if (!sameContext && JSON.stringify(snapshot) !== JSON.stringify(presenceState)) {
        presenceToken++;
        presenceRequestToken = undefined;
        presenceExpandedOverride = undefined;
        presenceNotice = {};
      }
      presenceState = snapshot;
      return renderPresence();
    },
    showPrivacy(state) {
      const snapshot = {
        screenSharing: state.screenSharing,
        captureProtected: state.captureProtected,
        ...(state.message === undefined ? {} : { message: state.message }),
      };
      return render("privacy", (token, window) => {
        const interactive = !!options.actions.dismissPrivacy;
        const allowed = interactive ? ["dismiss"] : [];
        const protectionSupported = typeof window.setContentProtection === "function";
        const protection = protectionSupported
          ? snapshot.captureProtected
            ? "Capture protection requested."
            : "Capture protection off."
          : "Capture protection unavailable.";
        const message = snapshot.message
          ? `<p class="sub">${escapeHtml(snapshot.message)}</p>`
          : "";
        const dismiss = interactive
          ? `<div class="actions"><a class="button" href="aux-action://privacy/${token}/dismiss">Dismiss</a></div>`
          : "";
        const html = page(
          `<div class="card"><h1 class="title">${escapeHtml("Screen privacy")}</h1><p class="sub">${escapeHtml(snapshot.screenSharing ? "Your screen is being shared." : "Screen sharing is off.")}</p>${message}<p class="sub">${escapeHtml(protection)}</p>${dismiss}</div>`,
        );
        return {
          html,
          allowed,
          bounds: anchoredBounds("privacy", resolveWorkArea(), "top"),
          clickThrough: !interactive,
          protection: snapshot.captureProtected,
          run(id, _arg, live) {
            if (id !== "dismiss" || !options.actions.dismissPrivacy) return;
            runAction(
              () => options.actions.dismissPrivacy!(),
              live,
              () => hide("privacy"),
            );
          },
        };
      });
    },
    showPreview(state) {
      const snapshot = { title: state.title, body: state.body };
      return render("preview", () => ({
        html: page(
          `<div class="card"><h1 class="title">${escapeHtml(snapshot.title)}</h1><p class="sub">${escapeHtml(snapshot.body)}</p></div>`,
        ),
        allowed: [],
        bounds: anchoredBounds("preview", resolveWorkArea(), "bottom"),
        clickThrough: true,
        run() {},
      }));
    },
    showAccessibility(state) {
      const snapshot = {
        title: state.title,
        body: state.body,
        ...(state.bounds === undefined ? {} : { bounds: { ...state.bounds } }),
      };
      return render("accessibility", () => ({
        html: page(
          `<div class="card"><h1 class="title">${escapeHtml(snapshot.title)}</h1><p class="sub">${escapeHtml(snapshot.body)}</p></div>`,
        ),
        allowed: [],
        bounds: snapshot.bounds
          ? { ...snapshot.bounds }
          : anchoredBounds("accessibility", resolveWorkArea(), "bottom"),
        clickThrough: true,
        run() {},
      }));
    },
    showStatus(state) {
      const snapshot = { title: state.title, body: state.body };
      return render("status", () => ({
        html: page(
          `<div class="card"><h1 class="title">${escapeHtml(snapshot.title)}</h1><p class="sub">${escapeHtml(snapshot.body)}</p></div>`,
        ),
        allowed: [],
        bounds: anchoredBounds("status", resolveWorkArea()),
        clickThrough: true,
        run() {},
      }));
    },
    hide,
    revoke,
    dispose: revoke,
  };
}
