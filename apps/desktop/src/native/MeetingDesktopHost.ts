// oxlint-disable effecttsgo/global-timers -- Read permission changes only while owned native surfaces exist.
import type * as Electron from "electron";
import {
  bootMeetingAuxiliary,
  bootMeetingDesktopElectron,
  bootMeetingImagePreview,
  bootMeetingPermissionSpotlight,
  type PermissionKind,
  type PermissionStatuses,
  type MeetingSetupState,
  type MeetingPreferences,
  type NotificationSettings,
} from "@agent-native/native/meeting-desktop-electron";
import type { SettingsWindow } from "../permissions/MacSettingsWindow.ts";

export function bootDesktopMeetingCapture(
  options: Omit<Parameters<typeof bootMeetingDesktopElectron>[0], "inactivityTimeouts">,
) {
  return bootMeetingDesktopElectron({
    ...options,
    inactivityTimeouts: () => ({ warningMs: 10 * 60_000, autoStopMs: 15 * 60_000 }),
  });
}

type Rect = Electron.Rectangle;
type Owner = {
  contents: Pick<Electron.WebContents, "capturePage">;
  key: string;
  scope: object;
  parent?: Electron.BrowserWindow;
};

export function createMeetingDesktopHost(options: {
  electron: Pick<typeof Electron, "BrowserWindow" | "nativeImage" | "screen">;
  platform: string;
  permissionKinds?: readonly PermissionKind[];
  backgroundProof: boolean;
  owner(): Owner | undefined;
  permissions(): Promise<PermissionStatuses>;
  captureSources?(): { systemAudio: boolean } | undefined;
  setup?: {
    read(): Promise<MeetingSetupState>;
    connectCalendar(isCurrent: () => boolean): void | Promise<void>;
    enableNotifications(isCurrent: () => boolean): Promise<void>;
  };
  settings?: {
    read(): Promise<MeetingPreferences>;
    update(input: MeetingPreferences, isCurrent: () => boolean): Promise<MeetingPreferences>;
    openCalendars(isCurrent: () => boolean): void | Promise<void>;
  };
  notificationSettings?: NotificationSettings;
  capturePermissions(): Omit<PermissionStatuses, "calendar">;
  /**
   * True while a meeting recording is running. A permission flap during a recording must not tear the
   * surfaces and the recording down — the original only reprograms content protection and keeps going.
   */
  recording?(): boolean;
  onPermissionsChanged?(): void;
  openPermissionSettings(kind: PermissionKind, isCurrent: () => boolean): Promise<void>;
  requestAccessibility?(): void;
  closePermissionSettings(): void;
  watchSettings(changed: (value: SettingsWindow) => void, unavailable: () => void): () => void;
  openNotes(): void;
  onRevoked(): void;
  onError(error: unknown): void;
}) {
  let closed = false;
  let generation = 0;
  let observing = false;
  let bound: ReturnType<typeof bind> | undefined;
  const sameOwner = (owner: Owner) => {
    const current = options.owner();
    return (
      !closed &&
      current?.contents === owner.contents &&
      current.key === owner.key &&
      current.scope === owner.scope &&
      current.parent === owner.parent
    );
  };
  const sameScope = (owner: Owner) => {
    const current = options.owner();
    return !closed && current?.scope === owner.scope && current.parent === owner.parent;
  };
  function invalidate() {
    generation++;
    observing = false;
    const old = bound;
    bound = undefined;
    old?.dispose();
  }
  function bind(owner: Owner) {
    const expected = generation;
    const current = () => expected === generation && sameOwner(owner);
    const adapter = options.notificationSettings;
    const notificationSettings: NotificationSettings | undefined = adapter && {
      read: (live = current) => adapter.read(() => current() && live()),
      update: (input, live) => adapter.update(input, () => current() && live()),
    };
    let settingsGeneration = 0;
    let settingsKind: PermissionKind | undefined;
    let stopWatch: (() => void) | undefined;
    let spotlightDeadline: ReturnType<typeof setTimeout> | undefined;
    const stopSettings = () => {
      settingsGeneration++;
      settingsKind = undefined;
      options.closePermissionSettings();
      stopWatch?.();
      stopWatch = undefined;
      if (spotlightDeadline) clearTimeout(spotlightDeadline);
      spotlightDeadline = undefined;
      spotlight.hide();
    };
    const spotlight = bootMeetingPermissionSpotlight({
      platform: options.platform,
      backgroundProof: options.backgroundProof,
      createWindow: (config) =>
        new options.electron.BrowserWindow({
          ...config,
          ...(owner.parent ? { parent: owner.parent } : {}),
        }),
      isOwnerCurrent: current,
    });
    const preview = bootMeetingImagePreview({
      platform: options.platform,
      backgroundProof: options.backgroundProof,
      createWindow: (config) =>
        new options.electron.BrowserWindow({
          ...config,
          ...(owner.parent ? { parent: owner.parent } : {}),
        }),
      nativeImage: options.electron.nativeImage,
      workArea: (anchor) => options.electron.screen.getDisplayMatching(anchor).workArea,
      isOwnerCurrent: current,
    });
    async function openPermissionSettings(kind: PermissionKind) {
      if (!current()) return;
      stopSettings();
      settingsKind = kind;
      const request = settingsGeneration;
      const valid = () => current() && request === settingsGeneration;
      await options.openPermissionSettings(kind, valid);
      if (!valid()) return;
      const stop = options.watchSettings((settings) => {
        if (!valid()) {
          stopSettings();
          return;
        }
        if (!settings?.frontmost) {
          spotlight.hide();
          return;
        }
        const display = options.electron.screen.getDisplayMatching(settings).bounds;
        void spotlight.show(display, settings).catch(options.onError);
      }, stopSettings);
      if (!valid()) {
        stop();
        return;
      }
      stopWatch = stop;
      spotlightDeadline = setTimeout(stopSettings, 120000);
      spotlightDeadline.unref();
    }
    async function setupSpeakerTags() {
      if (!current() || options.capturePermissions().accessibility !== "denied") return;
      options.requestAccessibility?.();
      await openPermissionSettings("accessibility");
    }
    const auxiliary = bootMeetingAuxiliary({
      ...(options.permissionKinds ? { permissionKinds: options.permissionKinds } : {}),
      platform: options.platform,
      backgroundProof: options.backgroundProof,
      createWindow: (config) =>
        new options.electron.BrowserWindow({
          ...config,
          ...(owner.parent ? { parent: owner.parent } : {}),
        }),
      workArea: () =>
        options.electron.screen.getDisplayNearestPoint(
          options.electron.screen.getCursorScreenPoint(),
        ).workArea,
      isOwnerCurrent: current,
      onHide: (kind) => {
        if (kind === "permissions") stopSettings();
      },
      actions: {
        ...(notificationSettings ? { notificationSettings } : {}),
        openPermissionSettings,
        ...(options.platform === "darwin" && options.requestAccessibility
          ? {
              speakerTagsPermission: () => options.capturePermissions().accessibility,
              setupSpeakerTags,
            }
          : {}),
        async recheckPermissions() {
          await showPermissions();
        },
        ...(options.settings
          ? {
              updateMeetingPreferences: async (input: MeetingPreferences) => {
                if (!current()) throw new Error("Meeting session changed");
                const result = await options.settings!.update(input, current);
                if (!current()) throw new Error("Meeting session changed");
                return result;
              },
              connectCalendar: () => {
                if (current()) return options.settings!.openCalendars(current);
              },
            }
          : {}),
        ...(options.setup
          ? {
              connectCalendar: () => {
                if (current()) return options.setup!.connectCalendar(current);
              },
              async enableNotifications() {
                if (!current()) return;
                await options.setup!.enableNotifications(current);
                if (current()) await showPermissions();
              },
            }
          : {}),
        openNotes: () => {
          if (current()) options.openNotes();
        },
      },
    });
    async function showPermissions() {
      const statuses = await options.permissions();
      if (!current()) return;
      let setup: MeetingSetupState | undefined;
      if (options.setup) {
        try {
          setup = await options.setup.read();
        } catch {
          setup = { calendar: "unavailable", notifications: "unknown" };
        }
      }
      if (current()) {
        await auxiliary.showPermissions(
          statuses,
          undefined,
          setup,
          "status",
          options.captureSources?.(),
        );
      }
    }
    let permissions = options.capturePermissions();
    const audioPermissionsChanged = (next: typeof permissions) =>
      next.microphone !== permissions.microphone ||
      next["system-audio"] !== permissions["system-audio"];
    const monitor = setInterval(() => {
      if (!current()) {
        refreshOwner();
        return;
      }
      try {
        const next = options.capturePermissions();
        const audioChanged = audioPermissionsChanged(next);
        const accessibilityChanged = next.accessibility !== permissions.accessibility;
        if (!audioChanged && !accessibilityChanged) return;
        permissions = next;
        if (accessibilityChanged) {
          if (next.accessibility === "granted" && settingsKind === "accessibility") stopSettings();
          void auxiliary.refreshSpeakerTags().catch(options.onError);
        }
        if (!audioChanged || options.recording?.() === true) {
          options.onPermissionsChanged?.();
          return;
        }
        invalidate();
        options.onRevoked();
      } catch (error) {
        invalidate();
        options.onRevoked();
        options.onError(error);
      }
    }, 2000);
    monitor.unref();
    return {
      owner,
      audioPermissionsChanged,
      current,
      setupSpeakerTags,
      auxiliary,
      preview,
      showPermissions,
      async showSettings() {
        if (!options.settings) throw new Error("Meeting settings unavailable");
        const [snapshot, notifications] = await Promise.all([
          options.settings.read(),
          notificationSettings?.read(),
        ]);
        if (!current()) return;
        if (notifications && notifications.status !== "ok")
          throw new Error("Meeting notification preferences unavailable");
        await auxiliary.showSettings(snapshot, notifications?.snapshot);
      },
      dispose() {
        clearInterval(monitor);
        stopSettings();
        auxiliary.dispose();
        preview.dispose();
        spotlight.dispose();
      },
    };
  }
  function refreshOwner() {
    if (!bound || bound.current()) return;
    const scopeChanged = !sameScope(bound.owner);
    let permissionsChanged = true;
    try {
      permissionsChanged = bound.audioPermissionsChanged(options.capturePermissions());
    } catch (error) {
      options.onError(error);
    }
    const revoke = scopeChanged || permissionsChanged;
    const keepObserving = observing && !revoke;
    invalidate();
    if (revoke) options.onRevoked();
    else if (keepObserving) {
      const owner = options.owner();
      if (owner) {
        observing = true;
        bound = bind(owner);
      }
    }
  }
  function get() {
    const owner = options.owner();
    if (closed || !owner) {
      invalidate();
      throw new Error("Open Meeting Notes first");
    }
    refreshOwner();
    bound ??= bind(owner);
    return bound;
  }
  return {
    invalidate,
    observe: () => {
      get();
      observing = true;
    },
    refreshOwner,
    showPermissions: () => get().showPermissions(),
    showSettings: () => get().showSettings(),
    setupSpeakerTags: () => get().setupSpeakerTags(),
    async showPreview(anchor: Rect) {
      const run = get();
      const image = await run.owner.contents.capturePage();
      if (run.current()) await run.preview.show(image.toPNG(), anchor);
    },
    dispose() {
      closed = true;
      invalidate();
    },
  };
}
