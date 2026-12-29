import * as Schedule from "effect/Schedule";
import { appMemoryPressure } from "../../window/AppMemoryPressure.ts";
import * as Fiber from "effect/Fiber";
import {
  DesktopVoiceSetupRequestSchema,
  DesktopVoiceSetupResultSchema,
  DesktopVoiceSetupEventSchema,
  type DesktopVoiceSetupCommand,
  type DesktopVoiceSetupResult,
  type DesktopVoiceSetupEvent,
} from "@t3tools/contracts/ipc";
import { companionWarnings } from "../../native/CompanionWarnings.ts";
import * as Electron from "electron";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  DesktopVoicePreferencesSchema,
  DesktopVoiceUnavailableReasonSchema,
} from "@t3tools/contracts/ipc";
import {
  appPermissions,
  PermissionStateAdapter,
  type NativeManifest,
} from "@agent-native/native/server";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as MacPermissions from "../../permissions/MacPermissions.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";
import type {
  MeetingPageRecordingRequest,
  MeetingPageRecordingSnapshot,
} from "../../native/MeetingPageRecording.ts";
import {
  awaitWorkspaceGuestFirstPaint,
  closeWorkspaceGuests,
  closeWorkspaceGuest,
  observeWorkspaceGuestClosed,
} from "../../window/WorkspaceAppClose.ts";

const encodeVoiceSetupEvent = Schema.encodeSync(DesktopVoiceSetupEventSchema);

const Permission = Schema.Literals([
  "screen-recording",
  "accessibility",
  "full-disk-access",
  "microphone",
  "camera",
  "calendar",
  "input-monitoring",
]);
const State = Schema.Literals([
  "granted",
  "denied",
  "not-determined",
  "restricted",
  "write-only",
  "unknown",
  "unavailable",
]);
const List = Schema.Union([
  Schema.Struct({ status: Schema.Literal("unavailable") }),
  Schema.Struct({
    status: Schema.Literal("ok"),
    rows: Schema.Array(
      Schema.Struct({
        appId: Schema.String,
        appName: Schema.String,
        permission: Permission,
        state: State,
      }),
    ),
  }),
  Schema.Struct({ status: Schema.Literal("unreadable") }),
]);
const VoiceResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("unavailable"),
    unavailableReason: Schema.optional(DesktopVoiceUnavailableReasonSchema),
  }),
  Schema.Struct({
    status: Schema.Literal("ok"),
    preferences: DesktopVoicePreferencesSchema,
    state: Schema.String,
    enabled: Schema.Boolean,
    setupRequired: Schema.optional(Schema.Boolean),
    launchAtLogin: Schema.optional(Schema.Boolean),
    error: Schema.optional(Schema.String),
  }),
]);
const VoiceMicrophone = Schema.Struct({ id: Schema.String, name: Schema.String });
const VoiceMicrophonesResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("unavailable"),
    unavailableReason: Schema.optional(DesktopVoiceUnavailableReasonSchema),
  }),
  Schema.Struct({ status: Schema.Literal("ok"), microphones: Schema.Array(VoiceMicrophone) }),
]);
const decodeVoiceMicrophones = Schema.decodeUnknownSync(Schema.Array(VoiceMicrophone));
const MenuBarPreferences = Schema.Struct({
  meetings: Schema.Boolean,
  clips: Schema.Boolean,
  calendar: Schema.Boolean,
});
const decodeVoicePreferences = Schema.decodeUnknownSync(DesktopVoicePreferencesSchema);

/**
 * Exact public static failure messages thrown by the main-owned voice hosts. Only these
 * allow-listed strings are classified; every other throw (including unknown/sensitive
 * errors) collapses to `runtime-unavailable`. Messages are compared, never returned/logged.
 */
const voiceUnavailableReasonByMessage: ReadonlyMap<
  string,
  typeof DesktopVoiceUnavailableReasonSchema.Type
> = new Map([
  // DesktopNative.selectSession
  ["Meeting session unavailable", "session-not-open"],
  ["Desktop window unavailable", "session-not-open"],
  ["Close the other app workspace before using native controls", "session-ambiguous"],
  ["Open this app and sign in first", "session-not-open"],
  // VoiceRuntimeOwner
  ["Sign in to Voice first", "authentication-required"],
  ["Voice session unavailable", "session-not-open"],
  ["Open an authenticated Voice workspace first", "authentication-required"],
  ["Voice session changed", "session-changed"],
  ["Voice unavailable", "session-not-open"],
  // dictation/preferences
  ["Invalid voice preferences", "settings-invalid"],
  ["A workspace and account are required for voice preferences", "authentication-required"],
  // dictation/setup-store
  ["Invalid voice setup completion", "settings-invalid"],
  ["A workspace and account are required for voice setup", "authentication-required"],
]);

const classifyVoiceUnavailableReason = (
  error: unknown,
): typeof DesktopVoiceUnavailableReasonSchema.Type =>
  (error instanceof Error ? voiceUnavailableReasonByMessage.get(error.message) : undefined) ??
  "runtime-unavailable";

export interface TrustedNativeRegistry {
  list(): Promise<readonly { id: string; name: string; manifest: NativeManifest }[]>;
}

class NativeIpcUnauthorized extends Schema.TaggedError<NativeIpcUnauthorized>()(
  "NativeIpcUnauthorized",
  {},
) {}
class NativeIpcOperationError extends Schema.TaggedError<NativeIpcOperationError>()(
  "NativeIpcOperationError",
  { operation: Schema.String, cause: Schema.Defect() },
) {}
const trustedSender = Effect.fn("desktop.ipc.native.trustedSender")(function* (
  event: DesktopIpc.DesktopIpcInvokeEvent | undefined,
) {
  const main = yield* (yield* ElectronWindow.ElectronWindow).main;
  if (
    !event ||
    Option.isNone(main) ||
    main.value.isDestroyed() ||
    main.value.webContents.id !== event.sender.id ||
    !event.senderFrame ||
    event.senderFrame !== main.value.webContents.mainFrame
  )
    return yield* new NativeIpcUnauthorized();
  return main.value;
});

/** The registry must be populated by the trusted desktop host, never by renderer input. */
export const installNativeIpc = Effect.fn("desktop.ipc.installNative")(function* (
  registry?: TrustedNativeRegistry,
  native?: {
    calendarStatus(): Promise<unknown>;
    requestCalendarAccess(): Promise<void>;
    inputMonitoringStatus(): Promise<unknown>;
    requestInputMonitoringAccess(): Promise<void>;
    openRecorder?(): Promise<void>;
    meetingRecording?(
      request: MeetingPageRecordingRequest,
      event: DesktopIpc.DesktopIpcInvokeEvent,
    ): Promise<MeetingPageRecordingSnapshot>;
    newMeetingNote?(title: string): Promise<void>;
    menuBarPreferences?(): typeof MenuBarPreferences.Type;
    updateMenuBarPreferences?(
      input: typeof MenuBarPreferences.Type,
    ): Promise<typeof MenuBarPreferences.Type>;
    voiceSetupCommand?(
      command: DesktopVoiceSetupCommand,
      signal: AbortSignal,
    ): Promise<DesktopVoiceSetupResult>;
    onVoiceSetupEvent?(listener: (event: DesktopVoiceSetupEvent) => void): () => void;
    voicePreferences?(): Promise<unknown>;
    setVoiceEnabled?(enabled: boolean, signal: AbortSignal): Promise<void>;
    /** The macOS login item. `read` is undefined when macOS does not answer. */
    loginItem?: { read(): boolean | undefined; set(enabled: boolean): boolean };
    voiceMicrophones?(): Promise<unknown>;
    updateVoicePreferences?(input: unknown): Promise<unknown>;
    voiceStatus?(): {
      state: string;
      enabled: boolean;
      setupRequired?: boolean;
      error?: string;
    };
  },
) {
  const ipc = yield* DesktopIpc.DesktopIpc;
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.MEETING_PAGE_RECORDING_CHANNEL,
      // The meeting note runs in a guest webview; MeetingPageRecordingOwner.authorize checks it.
      authorizesSender: true,
      payload: Schema.Struct({
        command: Schema.Literals([
          "start",
          "start-calendar",
          "replace",
          "stop",
          "status",
          "inactivity-dismiss",
          "inactivity-resume",
          "off-record-request",
          "off-record-respond",
        ]),
        noteId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
        expectedClientRecordingId: Schema.optionalKey(
          Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
        ),
        outcomeId: Schema.optionalKey(
          Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
        ),
        offRecordAction: Schema.optionalKey(
          Schema.Literals(["keep", "pause", "resume", "dismiss"]),
        ),
      }),
      result: Schema.Struct({
        state: Schema.String,
        active: Schema.Boolean,
        clientRecordingId: Schema.optionalKey(Schema.String),
        inactivity: Schema.optionalKey(
          Schema.Struct({ id: Schema.String, minutes: Schema.Number }),
        ),
        offRecord: Schema.optionalKey(
          Schema.Union([
            Schema.Struct({
              kind: Schema.Literal("prompt"),
              id: Schema.String,
              keepsAt: Schema.Number,
            }),
            Schema.Struct({
              kind: Schema.Literal("paused"),
              id: Schema.String,
              dismissed: Schema.optionalKey(Schema.Literal(true)),
            }),
          ]),
        ),
      }),
      handler: Effect.fn("desktop.ipc.native.meetingRecording")(function* (request, event) {
        if (!event || !native?.meetingRecording) return yield* new NativeIpcUnauthorized();
        return yield* Effect.tryPromise({
          try: () => native.meetingRecording!(request, event),
          catch: (cause) => new NativeIpcOperationError({ operation: "meeting-recording", cause }),
        });
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_NEW_MEETING_NOTE_CHANNEL,
      payload: Schema.Struct({
        title: Schema.String.check(
          Schema.isMinLength(1),
          Schema.isMaxLength(200),
          Schema.isPattern(/^[^\u0000-\u001f\u007f-\u009f]*$/),
        ),
      }),
      result: Schema.Void,
      handler: Effect.fn("desktop.ipc.native.newMeetingNote")(function* ({ title }, event) {
        yield* trustedSender(event);
        const create = native?.newMeetingNote;
        if (!create)
          return yield* Effect.tryPromise({
            try: () => Promise.reject(new Error("Meeting menu unavailable")),
            catch: (cause) => new NativeIpcOperationError({ operation: "new-meeting-note", cause }),
          });
        yield* Effect.tryPromise({
          try: () => create.call(native, title),
          catch: (cause) => new NativeIpcOperationError({ operation: "new-meeting-note", cause }),
        });
      }),
    }),
  );
  const permissions = yield* MacPermissions.MacPermissions;
  const context = yield* Effect.context<never>();
  const hostPlatform = yield* HostProcess.Platform;
  const platform = new PermissionStateAdapter({
    platform: hostPlatform,
    ...(native
      ? {
          calendarStatus: native.calendarStatus,
          requestCalendarAccess: native.requestCalendarAccess,
          inputMonitoringStatus: native.inputMonitoringStatus,
          requestInputMonitoringAccess: native.requestInputMonitoringAccess,
        }
      : {}),
    getMediaAccessStatus: (media) => Electron.systemPreferences.getMediaAccessStatus(media),
    isAccessibilityTrusted: () => Electron.systemPreferences.isTrustedAccessibilityClient(false),
    showMacHelper: (permission) =>
      Effect.runPromiseWith(context)(permissions.showHelper(permission, null)),
    openSettings: (url) => Electron.shell.openExternal(url),
  });
  const stopGuestClosed = observeWorkspaceGuestClosed((owner, guestId) => {
    if (owner.isDestroyed() || owner.webContents.isDestroyed()) return;
    try {
      owner.webContents.send(Channels.WORKSPACE_APP_CLOSED_CHANNEL, guestId);
    } catch {
      /* The root window may have closed after the registry event. */
    }
  });
  yield* Effect.addFinalizer(() => Effect.sync(stopGuestClosed));
  yield* Effect.gen(function* () {
    const memory = process.getSystemMemoryInfo?.();
    if (!memory) return;
    if (!appMemoryPressure(memory)) return;
    const owner = yield* (yield* ElectronWindow.ElectronWindow).main;
    if (
      Option.isSome(owner) &&
      !owner.value.isDestroyed() &&
      !owner.value.webContents.isDestroyed()
    )
      owner.value.webContents.send(Channels.WORKSPACE_APP_MEMORY_PRESSURE_CHANNEL);
  }).pipe(Effect.ignoreCause, Effect.repeat(Schedule.spaced("15 seconds")), Effect.forkScoped);
  let setupOwner: { window: Electron.BrowserWindow; frame: Electron.WebFrameMain } | undefined;
  let detachSetupOwner = () => {};
  const setupOperations = new Map<
    string,
    {
      fiber: Fiber.Fiber<DesktopVoiceSetupResult, never>;
      window: Electron.BrowserWindow;
      frame: Electron.WebFrameMain;
    }
  >();
  const closeSetup = async () => {
    detachSetupOwner();
    detachSetupOwner = () => {};
    setupOwner = undefined;
    await Promise.all(
      [...setupOperations.values()].map((operation) =>
        Effect.runPromiseWith(context)(Fiber.interrupt(operation.fiber)),
      ),
    );
    setupOperations.clear();
    return (
      native?.voiceSetupCommand?.({ type: "close" }, new AbortController().signal) ??
      Promise.resolve({ status: "unavailable" as const })
    );
  };
  const detachSetupEvents = native?.onVoiceSetupEvent?.((event) => {
    const owner = setupOwner;
    if (
      !owner ||
      owner.window.isDestroyed() ||
      owner.window.webContents.isDestroyed() ||
      owner.window.webContents.mainFrame !== owner.frame
    )
      return;
    owner.window.webContents.send(
      Channels.NATIVE_VOICE_SETUP_EVENT_CHANNEL,
      encodeVoiceSetupEvent(event),
    );
  });
  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      detachSetupEvents?.();
      await closeSetup();
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_VOICE_SETUP_CHANNEL,
      payload: DesktopVoiceSetupRequestSchema,
      result: DesktopVoiceSetupResultSchema,
      handler: Effect.fn("desktop.ipc.native.voiceSetup")(function* (request, event) {
        const window = yield* trustedSender(event);
        if ("abortOperationId" in request) {
          const operation = setupOperations.get(request.abortOperationId);
          if (operation?.window === window && operation.frame === window.webContents.mainFrame)
            yield* Fiber.interrupt(operation.fiber);
          return { status: "ok" as const };
        }
        if (!native?.voiceSetupCommand) return { status: "unavailable" as const };
        const { command, operationId } = request;
        if (command.type === "close") return yield* Effect.promise(closeSetup);
        if (command.type === "open") {
          detachSetupOwner();
          setupOwner = { window, frame: window.webContents.mainFrame };
          const destroyed = () => {
            void closeSetup();
          };
          window.webContents.once("destroyed", destroyed);
          detachSetupOwner = () => window.webContents.removeListener("destroyed", destroyed);
        } else if (
          !setupOwner ||
          setupOwner.window !== window ||
          setupOwner.frame !== window.webContents.mainFrame
        ) {
          return { status: "error" as const, message: "Open voice setup first" };
        }
        if (setupOperations.has(operationId) || setupOperations.size >= 8)
          return { status: "error" as const, message: "Voice setup is busy" };
        const fiber = yield* Effect.gen(function* () {
          const signal = yield* Effect.abortSignal;
          return yield* Effect.promise(() => native.voiceSetupCommand!(command, signal));
        }).pipe(Effect.forkScoped);
        const operation = { fiber, window, frame: window.webContents.mainFrame };
        setupOperations.set(operationId, operation);
        const result = yield* Fiber.join(fiber).pipe(
          Effect.onExit(() =>
            Effect.sync(() => {
              if (setupOperations.get(operationId) === operation)
                setupOperations.delete(operationId);
            }),
          ),
        );
        yield* trustedSender(event);
        return result;
      }),
    }),
  );

  const voiceResult = async (input?: typeof DesktopVoicePreferencesSchema.Type) => {
    if (!native?.voicePreferences || !native.updateVoicePreferences || !native.voiceStatus)
      return { status: "unavailable" as const };
    try {
      const preferences = input
        ? await native.updateVoicePreferences(input)
        : await native.voicePreferences();
      const validated = decodeVoicePreferences(preferences);
      return {
        status: "ok" as const,
        preferences: validated,
        ...native.voiceStatus(),
        launchAtLogin: native.loginItem?.read(),
      };
    } catch (error) {
      return {
        status: "unavailable" as const,
        unavailableReason: classifyVoiceUnavailableReason(error),
      };
    }
  };
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_MENU_BAR_GET_CHANNEL,
      payload: Schema.Undefined,
      result: Schema.NullOr(MenuBarPreferences),
      handler: Effect.fn("desktop.ipc.native.menuBarGet")(function* (_, event) {
        yield* trustedSender(event);
        return native?.menuBarPreferences?.() ?? null;
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_MENU_BAR_SET_CHANNEL,
      payload: MenuBarPreferences,
      result: Schema.NullOr(MenuBarPreferences),
      handler: Effect.fn("desktop.ipc.native.menuBarSet")(function* (preferences, event) {
        yield* trustedSender(event);
        if (!native?.updateMenuBarPreferences) return null;
        const result = yield* Effect.tryPromise({
          try: () => native.updateMenuBarPreferences!(preferences),
          catch: (cause) =>
            new NativeIpcOperationError({ operation: "menu-bar-preferences", cause }),
        });
        yield* trustedSender(event);
        return result;
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_VOICE_ENABLED_CHANNEL,
      payload: Schema.Boolean,
      result: VoiceResult,
      handler: Effect.fn("desktop.ipc.native.voiceEnabled")(function* (enabled, event) {
        yield* trustedSender(event);
        if (!native?.setVoiceEnabled) return { status: "unavailable" as const };
        yield* Effect.tryPromise({
          try: (signal) => native.setVoiceEnabled!(enabled, signal),
          catch: (cause) => new NativeIpcOperationError({ operation: "voice-enabled", cause }),
        });
        yield* trustedSender(event);
        const result = yield* Effect.promise(() => voiceResult());
        yield* trustedSender(event);
        return result;
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      // Desktop can load an older frontend. Its Voice settings still change the login item here
      // and expect a Voice result, so keep this channel and `launchAtLogin` in that result.
      channel: Channels.NATIVE_VOICE_LAUNCH_AT_LOGIN_CHANNEL,
      payload: Schema.Boolean,
      result: VoiceResult,
      handler: Effect.fn("desktop.ipc.native.voiceLaunchAtLogin")(function* (enabled, event) {
        yield* trustedSender(event);
        if (!native?.loginItem) return { status: "unavailable" as const };
        native.loginItem.set(enabled);
        const result = yield* Effect.promise(() => voiceResult());
        yield* trustedSender(event);
        return result;
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_LOGIN_ITEM_CHANNEL,
      // A null request reads the machine setting without starting a Voice session.
      payload: Schema.NullOr(Schema.Boolean),
      result: Schema.NullOr(Schema.Boolean),
      handler: Effect.fn("desktop.ipc.native.loginItem")(function* (enabled, event) {
        yield* trustedSender(event);
        if (enabled !== null) native?.loginItem?.set(enabled);
        return native?.loginItem?.read() ?? null;
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_VOICE_MICROPHONES_CHANNEL,
      payload: Schema.Undefined,
      result: VoiceMicrophonesResult,
      handler: Effect.fn("desktop.ipc.native.voiceMicrophones")(function* (_, event) {
        yield* trustedSender(event);
        if (!native?.voiceMicrophones) return { status: "unavailable" as const };
        const microphones = yield* Effect.tryPromise({
          try: async () => {
            const rows = await native.voiceMicrophones!();
            return decodeVoiceMicrophones(rows);
          },
          catch: (cause) => new NativeIpcOperationError({ operation: "voice-microphones", cause }),
        }).pipe(Effect.orElseSucceed(() => undefined));
        if (microphones === undefined)
          return {
            status: "unavailable" as const,
            unavailableReason: "runtime-unavailable" as const,
          };
        yield* trustedSender(event);
        return { status: "ok" as const, microphones };
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_VOICE_PREFERENCES_CHANNEL,
      payload: Schema.Undefined,
      result: VoiceResult,
      handler: Effect.fn("desktop.ipc.native.voicePreferences")(function* (_, event) {
        yield* trustedSender(event);
        const result = yield* Effect.promise(() => voiceResult());
        yield* trustedSender(event);
        return result;
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_VOICE_UPDATE_CHANNEL,
      payload: DesktopVoicePreferencesSchema,
      result: VoiceResult,
      handler: Effect.fn("desktop.ipc.native.voiceUpdate")(function* (preferences, event) {
        yield* trustedSender(event);
        const result = yield* Effect.promise(() => voiceResult(preferences));
        yield* trustedSender(event);
        return result;
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_COMPANION_WARNINGS_CHANNEL,
      payload: Schema.Undefined,
      result: Schema.Array(Schema.Literals(["files-retained", "remote-cleanup-unconfirmed"])),
      handler: Effect.fn("desktop.ipc.native.companionWarnings")(function* (_, event) {
        yield* trustedSender(event);
        return companionWarnings.list();
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_LIST_PERMISSIONS_CHANNEL,
      payload: Schema.Undefined,
      result: List,
      handler: Effect.fn("desktop.ipc.native.list")(function* (_, event) {
        yield* trustedSender(event);
        if (!registry) return { status: "unavailable" as const };
        return yield* Effect.tryPromise({
          try: () => registry.list(),
          catch: () => "unreadable" as const,
        }).pipe(
          Effect.flatMap((apps) =>
            Effect.forEach(
              apps.flatMap((app) =>
                appPermissions(app.manifest.uses, app.manifest.hotkeys).map((permission) => ({
                  appId: app.id,
                  appName: app.name,
                  permission,
                })),
              ),
              ({ appId, appName, permission }) =>
                Effect.tryPromise({
                  try: async () => ({
                    appId,
                    appName,
                    permission,
                    state: await platform.state(permission),
                  }),
                  catch: () => "unreadable" as const,
                }),
              { concurrency: 8 },
            ),
          ),
          Effect.map((rows) => ({ status: "ok" as const, rows })),
          Effect.orElseSucceed(() => ({ status: "unreadable" as const })),
        );
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_PERMISSION_HELP_CHANNEL,
      payload: Permission,
      result: Schema.Void,
      handler: Effect.fn("desktop.ipc.native.help")(function* (permission, event) {
        const owner = yield* trustedSender(event);
        if (
          permission === "screen-recording" ||
          permission === "accessibility" ||
          permission === "full-disk-access"
        ) {
          yield* permissions.showHelper(permission, owner);
        } else {
          yield* Effect.tryPromise({
            try: () => platform.openGrantHelp(permission),
            catch: (cause) => new NativeIpcOperationError({ operation: "open-grant-help", cause }),
          });
        }
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.NATIVE_OPEN_CLIPS_CHANNEL,
      payload: Schema.Undefined,
      result: Schema.Void,
      handler: Effect.fn("desktop.ipc.native.openClips")(function* (_, event) {
        yield* trustedSender(event);
        const openRecorder = native?.openRecorder;
        if (openRecorder) {
          yield* Effect.tryPromise({
            try: () => openRecorder.call(native),
            catch: (cause) => new NativeIpcOperationError({ operation: "open-clips", cause }),
          });
          return;
        }
        yield* Effect.tryPromise({
          try: () => Electron.shell.openExternal("clips://open", { activate: false }),
          catch: (cause) => new NativeIpcOperationError({ operation: "open-clips", cause }),
        });
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.WORKSPACE_APP_CLOSE_CHANNEL,
      payload: Schema.Int.check(Schema.isGreaterThan(0)),
      result: Schema.Boolean,
      handler: Effect.fn("desktop.ipc.native.closeWorkspaceApp")(function* (guestId, event) {
        const owner = yield* trustedSender(event);
        return yield* Effect.promise(() => closeWorkspaceGuest(owner, guestId));
      }),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.WORKSPACE_APP_FIRST_PAINT_CHANNEL,
      payload: Schema.Int.check(Schema.isGreaterThan(0)),
      result: Schema.Boolean,
      handler: Effect.fn("desktop.ipc.native.awaitWorkspaceAppFirstPaint")(
        function* (guestId, event) {
          const owner = yield* trustedSender(event);
          return yield* Effect.promise(() => awaitWorkspaceGuestFirstPaint(owner, guestId));
        },
      ),
    }),
  );
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: Channels.WORKSPACE_APPS_CLOSE_CHANNEL,
      payload: Schema.Undefined,
      result: Schema.Boolean,
      handler: Effect.fn("desktop.ipc.native.closeWorkspaceApps")(function* (_, event) {
        const owner = yield* trustedSender(event);
        return yield* Effect.promise(() => closeWorkspaceGuests(owner));
      }),
    }),
  );
});
