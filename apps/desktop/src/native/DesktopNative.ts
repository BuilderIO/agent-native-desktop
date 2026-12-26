import { observeMeetingWindowFocus } from "./MeetingWindowFocus.ts";
import { createVoiceOverlayActionDispatcher } from "./VoiceOverlayActions.ts";
import { overlayControlPoints } from "./VoiceOverlayControlPoints.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { createVoicePillDocument } from "@agent-native/shell/voice/pill";
import { createVoiceActivation } from "./VoiceActivation.ts";
import { createVoiceControls } from "./VoiceControls.ts";
import { createVoiceSetupOwner } from "./VoiceSetupOwner.ts";
import { PermissionStateAdapter } from "@agent-native/native/server";
import * as MacPermissions from "../permissions/MacPermissions.ts";
import * as DesktopLifecycle from "../app/DesktopLifecycle.ts";
import type {
  DesktopVoiceSetupCommand,
  DesktopVoiceSetupEvent,
  DesktopVoiceSetupResult,
} from "@t3tools/contracts";
type VoiceSetupHost = Awaited<ReturnType<ReturnType<typeof createVoiceSetupOwner>["open"]>>["host"];
import {
  createNativeAppRoutes,
  navigateAppGuest,
  observeNativeAppContents,
  readVisibleAppGuestIds,
} from "./NativeAppRoutes.ts";
import { createNativeCookieFetch } from "./NativeCookieFetch.ts";
import { createRecorderHost } from "./clips/RecorderHost.ts";
import { clipsSignInTarget } from "./clips/signInTarget.ts";
import { createLocalFeatureConfigServices } from "./clips/LocalFeatureConfigServices.ts";
import { bootAppMenuBars, clipsMenuTemplate, menuBarDefaults } from "./AppMenuBars.ts";
import * as BrowserSession from "../preview/BrowserSession.ts";
import {
  currentAppUrlOverrides,
  DESKTOP_NATIVE_WORKSPACES,
  DESKTOP_ORIGIN_ALLOWLIST,
  resolveWorkspaceApps,
  workspaceRpcAppId,
} from "@agent-native/shell/appProfile";
import { parseAppUrlOverrides } from "@agent-native/shell/appUrlOverrides";
const rawSmokeOverrides = process.env.AGENT_NATIVE_APP_URL_OVERRIDES ?? "";
const desktopSmokeEnabled = process.env.AGENT_NATIVE_DESKTOP_SMOKE === "1";
import {
  createAppSessionBindings,
  observeAppSessions,
  resolveBackgroundAppScope,
} from "./AppSessionBindings.ts";
import { createMeetingHostFixture } from "./MeetingHostFixture.ts";
import {
  createQaMeetingProxy,
  isNativeProofBundle,
  qaMeetingOrigin,
  qaMeetingOriginFlag,
} from "./QaMeetingProxy.ts";
import { createMeetingCaptureAccess, prepareCaptureWith } from "./MeetingCaptureAccess.ts";
import { createMeetingPageRecording } from "./MeetingPageRecording.ts";
import { createBackgroundNotePages } from "./BackgroundNotePages.ts";
import { createMeetingPageRecordingOwner } from "./MeetingPageRecordingOwner.ts";
import type { DesktopIpcInvokeEvent } from "../ipc/DesktopIpc.ts";
import * as Electron from "electron";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import { openAppWindow } from "./OpenAppWindow.ts";
import * as Channels from "../ipc/channels.ts";
import type { CalendarEvent } from "@agent-native/native/calendar";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { privateFileStorage } from "@agent-native/workspaces/host";
import { fixtureCapture } from "@agent-native/native/testing";
import { CaptureHelperHost } from "@agent-native/native/capture";
import { appAuthOrigin } from "@agent-native/shell/authPolicy";
import {
  createVoiceSetupStore,
  createVoiceFlow,
  createVoiceRuntime,
  createVoiceRuntimeServer,
} from "@agent-native/native/voice";
import { bootDesktopMeetingCapture, createMeetingDesktopHost } from "./MeetingDesktopHost.ts";
import { type NativeLabs, nativeLabsOff, readNativeLabs } from "./NativeLabs.ts";
import { makeMeetingTimelineFile } from "./MeetingTimelineFile.ts";
import { installFloatingPointerBridge } from "./FloatingPointerBridge.ts";
import { desktopGatewayPortFrom, installGatewayOriginHeader } from "./DesktopGatewayOrigin.ts";
import { floatingSurfaceWindowConfig, openFloatingSurfaceWindow } from "./FloatingSurfaceWindow.ts";
import { MacPermissionHelper } from "../permissions/MacPermissionHelper.ts";
import { watchMacSettingsWindow } from "../permissions/MacSettingsWindow.ts";
import {
  MAC_PERMISSION_SETTINGS_URLS,
  meetingCapturePermissionGranted,
  readMeetingCapturePermissions,
} from "./MeetingPermissionStatus.ts";
import { createVoiceRuntimeOwner } from "./VoiceRuntimeOwner.ts";
import { voiceStatusError, type NativeStatusError } from "./NativeStatusError.ts";
import {
  centeredOverlayX,
  createVoiceStatusOverlay,
  overlayWorkArea,
} from "@agent-native/native/overlay";
import { createMeetingFlow } from "@agent-native/native/meetings";
import {
  createMeetingMenuSession,
  meetingProviderIcon,
  meetingSettingsAdapter,
  meetingTimelineLine,
  meetingAppEndpoint,
  openMeetingJoinLink,
  meetingAppInstalled,
  readMeetingIdentity,
  type MeetingMenuState,
} from "@agent-native/native/meeting-desktop-electron";
import { bootCalendarForSession } from "@agent-native/native/calendar";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import { createMeetingLocalSpeech } from "./MeetingLocalSpeech.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import {
  FIRST_LAUNCH_MARKER_FILE,
  resolveFirstLaunchProvenance,
  type FirstLaunchMarkerState,
} from "../app/FirstLaunchProvenance.ts";
import { resolveStartupLogin, STARTUP_LOGIN_STATUS_UNAVAILABLE } from "./StartupLoginDefault.ts";
import { persistStartupLoginMarker } from "./StartupLoginMarker.ts";
import { setQuitConfirmation } from "../app/QuitConfirmation.ts";
import { trackLocalModWork } from "../electron/LocalModActivity.ts";

const NativePreferences = Schema.fromJsonString(
  Schema.Struct({
    voice: Schema.optional(Schema.Boolean),
    menuBar: Schema.optional(
      Schema.Struct({ meetings: Schema.Boolean, clips: Schema.Boolean, calendar: Schema.Boolean }),
    ),
    calendar: Schema.optional(Schema.Boolean),
    reminders: Schema.optional(Schema.Boolean),
    startAtLogin: Schema.optional(Schema.Boolean),
  }),
);

const decodeNativePreferences = Schema.decodeEffect(NativePreferences);
const encodeNativePreferences = Schema.encodeSync(NativePreferences);

class NativePreferencesError extends Schema.TaggedError<NativePreferencesError>()(
  "NativePreferencesError",
  {},
) {}

/**
 * The menu-bar glyph a recording shows: source src-tauri/src/tray.rs 24-53 `stop_square_icon` draws a filled rounded
 * square at 62% of the icon, centred, with a corner radius of 28% of that square - and the icon is only that square.
 * Drawn here from pixels at the base icon's own size, so nothing ships as artwork.
 */
export function clipsRecordingIcon(
  size: { width: number; height: number },
  nativeImage: {
    createFromBuffer(buffer: Buffer, options: { width: number; height: number }): unknown;
  },
): unknown {
  const w = Math.max(1, Math.round(size.width));
  const h = Math.round(w === size.width ? size.height : (size.height / size.width) * w) || 1;
  const rgba = Buffer.alloc(w * h * 4);
  const side = Math.round(Math.min(w, h) * 0.62);
  const x0 = Math.trunc((w - side) / 2);
  const y0 = (h - side) / 2;
  const radius = Math.max(side * 0.28, 1);
  // The source truncates the radius for the corner centres (`let rx = radius as i32;`) but keeps the float radius for
  // the distance test, which is what rounds the corners away.
  const rx = Math.trunc(radius);
  const insideRounded = (x: number, y: number) => {
    if (x < x0 || y < y0 || x >= x0 + side || y >= y0 + side) return false;
    const corners: [number, number][] = [
      [x0 + rx, y0 + rx],
      [x0 + side - 1 - rx, y0 + rx],
      [x0 + rx, y0 + side - 1 - rx],
      [x0 + side - 1 - rx, y0 + side - 1 - rx],
    ];
    for (const [cx, cy] of corners) {
      const inCornerBox =
        (x < x0 + rx || x > x0 + side - 1 - rx) && (y < y0 + rx || y > y0 + side - 1 - rx);
      if (!inCornerBox) continue;
      const near = Math.abs(x - cx) <= rx && Math.abs(y - cy) <= rx;
      if (near) return (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius;
    }
    return true;
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) if (insideRounded(x, y)) rgba[(y * w + x) * 4 + 3] = 255;
  const image = nativeImage.createFromBuffer(rgba, { width: w, height: h });
  (image as { setTemplateImage?(value: boolean): void }).setTemplateImage?.(true);
  return image;
}

export const installDesktopNative = Effect.fn("desktop.native.install")(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const args = yield* HostProcess.Arguments;
  const windowOwner = yield* ElectronWindow.ElectronWindow;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const browserSessions = yield* BrowserSession.BrowserSession;
  const context = yield* Effect.context<never>();
  const macPermissions = yield* MacPermissions.MacPermissions;
  const backendPool = yield* DesktopBackendPool.DesktopBackendPool;
  // The hosted app is returned to the port this launch bound - never a default one. Read per request: the
  // backend can come up after the first window and can restart on another port, and a header naming a port
  // that is no longer ours sends a finished sign-in nowhere. Anything that is not this machine's plain-http
  // loopback is not a gateway the app can come back to, so no header is sent at all.

  // A lookup that throws fails closed, so it must leave a line; stderr is the desktop log.
  const logGatewayOrigin = (line: string) => {
    process.stderr.write(`[gateway-origin] ${line}\n`);
  };
  const gatewayPort = (): number | null => {
    try {
      const runSync = Effect.runSyncWith(context);
      const primary = runSync(backendPool.list).find(
        (instance) => instance.id === DesktopBackendPool.PRIMARY_INSTANCE_ID,
      );
      if (!primary) return null;
      const config = Option.getOrNull(runSync(primary.currentConfig));
      if (!config) return null;
      // The loopback/port rule lives in DesktopGatewayOrigin.ts so it is covered by tests; here we only
      // read the backend's current URL on each request (it can come up late or restart on another port).
      return desktopGatewayPortFrom(config.httpBaseUrl);
    } catch (failure) {
      logGatewayOrigin(
        `port lookup failed: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
      return null;
    }
  };
  const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
  const lifecycleContext =
    yield* Effect.context<DesktopLifecycle.DesktopLifecycleRuntimeServices>();
  const mainWindow = () => Option.getOrNull(Effect.runSyncWith(context)(windowOwner.main));
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (environment.platform !== "darwin") return;
  const nativeElectron = {
    ...Electron,
    BrowserWindow: class extends Electron.BrowserWindow {
      constructor(options: Electron.BrowserWindowConstructorOptions) {
        super(options);
        ElectronWindow.registerAuxiliaryWindow(this);
      }
    },
  };
  // A floating surface's own renderer says when the pointer is on its card, so the click that
  // follows lands on the button instead of the app underneath. Only registered overlays flip.
  const floatingPointer = installFloatingPointerBridge({
    ipcMain: Electron.ipcMain,
    windowForWebContents: (id) => {
      const contents = Electron.webContents.fromId(id);
      return contents === null || contents === undefined
        ? null
        : (Electron.BrowserWindow.fromWebContents(contents) ?? null);
    },
  });
  const floatingPreload = path.join(
    path.dirname(environment.preloadPath),
    "floating-pointer-preload.cjs",
  );
  const resources = path.join(environment.resourcesPath, "native");
  const inputHelper = path.join(resources, "agent-native-input-helper");
  const captureHelper = path.join(resources, "agent-native-capture-helper");
  if (!(yield* fs.exists(inputHelper)) || !(yield* fs.exists(captureHelper))) return;
  const preferences = privateFileStorage(
    path.join(environment.stateDir, "native-preferences.json"),
  );
  const stored = yield* Effect.tryPromise({
    try: () => preferences.load(),
    catch: () => new NativePreferencesError(),
  }).pipe(
    Effect.match({
      onFailure: () => ({ raw: null as string | null, unreadable: true }),
      onSuccess: (raw) => ({ raw, unreadable: false }),
    }),
  );
  const saved = yield* decodeNativePreferences(stored.raw ?? "{}").pipe(
    Effect.map((fields) => ({
      menuBar: fields.menuBar ?? menuBarDefaults,
      voice: fields.voice === true,
      calendar: fields.calendar === true,
      reminders: fields.reminders === true,
      startAtLogin: fields.startAtLogin === true,
      unreadable: stored.unreadable,
    })),
    Effect.orElseSucceed(() => ({
      menuBar: menuBarDefaults,
      voice: false,
      calendar: false,
      reminders: false,
      startAtLogin: false,
      unreadable: true,
    })),
  );
  const smokeOverrides = desktopSmokeEnabled
    ? parseAppUrlOverrides(rawSmokeOverrides)
    : new Map<string, string>();
  const catalog = resolveWorkspaceApps(
    DESKTOP_NATIVE_WORKSPACES,
    DESKTOP_ORIGIN_ALLOWLIST,
  ).entries.map((entry) => {
    const override =
      smokeOverrides.get(workspaceRpcAppId(entry)) ??
      (entry.appId === "clips"
        ? currentAppUrlOverrides().get(workspaceRpcAppId(entry))
        : undefined);
    return override ? { ...entry, url: override } : entry;
  });
  // Every app the catalog points at, by origin: one host serves all of them, so one filter covers them.
  const hostedOrigins = [...new Set(catalog.map((entry) => new URL(entry.url).origin))];
  const fixture = createMeetingHostFixture(args);
  const packaged = Electron.app.isPackaged;
  const nativeProofBundle =
    packaged && args.some((arg) => arg.startsWith(qaMeetingOriginFlag))
      ? yield* Effect.promise(() =>
          isNativeProofBundle(environment.platform, Electron.app.getPath("exe")),
        )
      : false;
  const qaOrigin = qaMeetingOrigin(args, packaged, nativeProofBundle);
  if (qaOrigin && fixture) throw new Error("QA Meeting Notes cannot use the synthetic fixture");
  const routes = createNativeAppRoutes(
    catalog,
    fixture
      ? {}
      : {
          ...(qaOrigin ? { directSessionFetchAppId: "meeting-notes" } : {}),
          createCookieFetch: (session, origin) =>
            createNativeCookieFetch({
              session,
              origin,
              createWindow: (options) => new nativeElectron.BrowserWindow(options),
            }),
        },
  );
  const voiceOrigin = routes.appUrl("voice");
  const meetingOrigin = routes.appUrl("meeting-notes");
  const qaMeetingProxy = qaOrigin
    ? createQaMeetingProxy(meetingOrigin, qaOrigin, fetch)
    : undefined;
  const calendarOrigin = routes.appUrl("calendar");
  const clipsOrigin = routes.appUrl("clips");
  let bindingsReadable = true;
  const bindingStorage = privateFileStorage(
    path.join(environment.stateDir, "native-app-sessions.json"),
  );
  const profileOrigin = routes.originForProfile;
  const bindings = yield* Effect.promise(async () => {
    try {
      return await createAppSessionBindings(bindingStorage, profileOrigin);
    } catch {
      bindingsReadable = false;
      return createAppSessionBindings(
        { load: async () => null, replace: (value) => bindingStorage.replace(value) },
        profileOrigin,
      );
    }
  });
  const background = new Map<string, Electron.Session>();
  let menuSession: ReturnType<typeof createMeetingMenuSession> | undefined;
  let menuState: MeetingMenuState = { phase: "loading", events: [] };
  let trayMenu: Electron.Menu | undefined;
  let lastMenuAction: Promise<unknown> = Promise.resolve();
  let bindingEpoch = 0;

  const cached = new Map<string, Electron.Session>();
  const cachedMain = new Map<string, Electron.BrowserWindow>();
  const watched = new Map<
    Electron.Session,
    (_event: Electron.Event, cookie: Electron.Cookie) => void
  >();
  // One disposer per session that got the gateway-origin listener, so close() removes it instead of leaving a
  // main-process hop on every Labs request after teardown.
  const gatewayOriginDisposers: Array<() => void> = [];
  let disposed = false;
  let state = "Voice disabled";
  let meetingState = "Meeting capture idle";
  let meetingCapturing = false;
  let meetingRecordingNoteId: string | undefined;
  let enabled = false;
  let voiceLocked = false;
  let voiceSetupOwner: ReturnType<typeof createVoiceSetupOwner> | undefined;
  let voiceSetupHost: VoiceSetupHost | undefined;
  let stopVoiceSetupEvents = () => {};
  const voiceSetupEvents = new Set<(event: DesktopVoiceSetupEvent) => void>();
  let voiceSetupRequired = false;
  let cancelVoiceActivation = () => {};
  const closeVoiceSetup = async () => {
    voiceSetupHost = undefined;
    stopVoiceSetupEvents();
    stopVoiceSetupEvents = () => {};
    await voiceSetupOwner?.close();
  };
  let calendarEnabled = false;
  let reminders = saved.reminders;
  // Launch-at-login default. The provenance is captured before any write: boot.ts
  // samples whether the app base dir already existed, and the durable marker here
  // records the decision. Only a fresh packaged install may enable startup, and the
  // decision is persisted before the OS call so a failed save cannot re-register.
  // oxlint-disable-next-line effecttsgo/process-env-in-effect -- reads the packaged-install marker the launcher sets.
  const baseDirSignal = process.env.AGENT_NATIVE_BASE_DIR_PREEXISTING;
  const baseDirPreexisting: boolean | "unknown" =
    baseDirSignal === "true" ? true : baseDirSignal === "false" ? false : "unknown";
  const firstLaunchMarkerPath = path.join(environment.stateDir, FIRST_LAUNCH_MARKER_FILE);
  const firstLaunchMarker: FirstLaunchMarkerState = (yield* fs.exists(firstLaunchMarkerPath))
    ? yield* fs.readFileString(firstLaunchMarkerPath).pipe(
        Effect.map((raw) =>
          raw.includes("launchAtLogin") ? ("present" as const) : ("unreadable" as const),
        ),
        Effect.orElseSucceed(() => "unreadable" as const),
      )
    : "missing";
  const firstLaunch = resolveFirstLaunchProvenance({
    marker: firstLaunchMarker,
    baseDirPreexisting,
    // oxlint-disable-next-line effecttsgo/process-env-in-effect -- reads the packaged-install marker the launcher sets.
    isolated: process.env.AGENT_NATIVE_ISOLATED === "1",
  });
  const startupLogin = resolveStartupLogin({
    provenance: firstLaunch,
    isPackaged: Electron.app.isPackaged,
    read: () => Electron.app.getLoginItemSettings().openAtLogin,
    persistMarker: (launchAtLogin) =>
      persistStartupLoginMarker(firstLaunchMarkerPath, environment.appVersion, launchAtLogin),
    enable: () => Electron.app.setLoginItemSettings({ openAtLogin: true }),
  });
  let startAtLogin = startupLogin.enabled;
  let startupLoginMessage =
    startupLogin.status.state === "error"
      ? startupLogin.status.message
      : startupLogin.status.state === "unknown"
        ? STARTUP_LOGIN_STATUS_UNAVAILABLE
        : undefined;
  const clearStartupLoginError = () => {
    if (startupLoginMessage !== undefined && error?.message === startupLoginMessage)
      error = undefined;
    startupLoginMessage = undefined;
  };
  let wantsVoice = saved.voice;
  let labs: NativeLabs = nativeLabsOff;
  let wantsCalendar = saved.calendar || saved.menuBar.calendar;
  let meeting: ReturnType<typeof bootDesktopMeetingCapture> | undefined;
  let meetingHost: ReturnType<typeof createMeetingDesktopHost> | undefined;
  let recorder: Awaited<ReturnType<typeof createRecorderHost>> | undefined;
  // Read once the recorder is up, and re-read after the menu's own toggle; the check item is the only consumer.
  let clipsGuidesVisible = false;
  let error: NativeStatusError | undefined = saved.unreadable
    ? { source: "other", message: "Native preferences could not be read" }
    : startupLoginMessage !== undefined
      ? { source: "other", message: startupLoginMessage }
      : undefined;
  const selectSession = (origin: string): Electron.Session => {
    if (origin === meetingOrigin) {
      const session = background.get(origin);
      if (!session) throw new Error("Meeting session unavailable");
      watchSession(session, origin);
      return session;
    }
    const main = mainWindow();
    if (!main || main.isDestroyed()) {
      // Bootstrap enables a saved calendar before any window exists (shell-ux#67: this threw and the app would not
      // start), and the calendar boot takes a lazy accessor, so the background session for this origin is the right one.
      const session = background.get(origin);
      if (session) {
        watchSession(session, origin);
        return session;
      }
      throw new Error("Desktop window unavailable");
    }
    const candidates = [
      ...new Set(
        Electron.webContents
          .getAllWebContents()
          .filter((contents) => {
            if (
              contents.isDestroyed() ||
              contents.getType() !== "webview" ||
              contents.hostWebContents !== main.webContents
            )
              return false;
            try {
              return routes.ownsGuest(contents.getURL(), origin, contents.session);
            } catch {
              return false;
            }
          })
          .map((contents) => routes.session(contents.session, origin)),
      ),
    ];
    if (candidates.length > 1)
      throw new Error("Close the other app workspace before using native controls");
    const session =
      candidates[0] ?? (cachedMain.get(origin) === main ? cached.get(origin) : undefined);
    const selected = background.get(origin);
    if (!session && selected) {
      watchSession(selected, origin);
      return selected;
    }
    if (!session) throw new Error("Open this app and sign in first");
    cached.set(origin, session);
    cachedMain.set(origin, main);
    watchSession(session, origin);
    return session;
  };
  const watchSession = (session: Electron.Session, origin: string) => {
    if (watched.has(session)) return;
    // Additive and narrow: one header on requests to the app host, so a sign-in that leaves the app can be
    // returned to this desktop's own gateway. No other origin, and no other request, is touched.
    try {
      gatewayOriginDisposers.push(
        installGatewayOriginHeader(session, {
          origins: hostedOrigins,
          boundPort: gatewayPort,
          onError: (failure) =>
            logGatewayOrigin(
              `port lookup threw inside the request: ${
                failure instanceof Error ? failure.message : String(failure)
              }`,
            ),
        }),
      );
    } catch (failure) {
      // A session without webRequest still works; it just cannot name its gateway origin, and that has to
      // be visible rather than inferred from a missing header.
      logGatewayOrigin(
        `could not install on a session: ${
          failure instanceof Error ? failure.message : String(failure)
        }`,
      );
    }
    const changed = (_event: Electron.Event, cookie: Electron.Cookie) => {
      if (!cookie.httpOnly) return;
      // Every app on the shared origin rolls httpOnly cookies; only an identity change may end a recording,
      // and refresh() revokes exactly then.
      if (origin === meetingOrigin && background.get(origin) === session)
        void menuSession?.refresh().catch(report);
      if (origin === calendarOrigin && background.get(origin) === session) {
        calendar?.dispose();
        calendar = undefined;
        calendarEnabled = false;
      }
    };
    session.cookies.on("changed", changed);
    watched.set(session, changed);
  };
  const meetingNoteId = (address: string) => {
    try {
      const url = new URL(address);
      if (!routes.matches(url.href, meetingOrigin)) return;
      const prefix = new URL(routes.entryFor(meetingOrigin)!.url).pathname.replace(/\/$/, "");
      const id = /^\/meeting\/([^/]+)\/?$/.exec(url.pathname.slice(prefix.length))?.[1];
      if (id) return decodeURIComponent(id);
    } catch {
      return undefined;
    }
  };
  const selectedNote = () => {
    const main = mainWindow();
    if (!main || main.isDestroyed()) throw new Error("Desktop window unavailable");
    const matches = Electron.webContents
      .getAllWebContents()
      .filter(
        (contents) =>
          !contents.isDestroyed() &&
          contents.getType() === "webview" &&
          contents.hostWebContents === main.webContents &&
          routes.ownsGuest(contents.getURL(), meetingOrigin, contents.session),
      )
      .map((contents) => meetingNoteId(contents.getURL()))
      .filter((id): id is string => !!id);
    if (matches.length !== 1) throw new Error("Open one meeting note before recording");
    return matches[0]!;
  };
  const readNoteEvent = async (
    id: string,
    session: Pick<Electron.Session, "fetch">,
    identity: string,
  ) => {
    const epoch = bindingEpoch;
    const current = () =>
      !disposed && epoch === bindingEpoch && background.get(meetingOrigin) === session;
    if (!current()) return;
    try {
      const signal = AbortSignal.timeout(2000);
      const url = meetingAppEndpoint(meetingOrigin, "/_agent-native/actions/get-meeting-note");
      url.searchParams.set("id", id);
      const response = await session.fetch(url.href, {
        credentials: "include",
        redirect: "error",
        cache: "no-store",
        signal,
      });
      if (!current() || !response.ok) return;
      const data = (await response.json()) as {
        note?: { id?: unknown; calendarContext?: unknown };
      } | null;
      const note = data?.note;
      if (note?.id !== id || typeof note.calendarContext !== "string") return;
      const eventId = (JSON.parse(note.calendarContext) as { eventId?: unknown } | null)?.eventId;
      if (
        typeof eventId === "string" &&
        eventId &&
        current() &&
        (await readMeetingIdentity(session, meetingOrigin, signal)) === identity &&
        current()
      )
        return eventId;
    } catch {
      return undefined;
    }
  };
  const viewedNote = async (session: Pick<Electron.Session, "fetch">) => {
    const main = mainWindow();
    const epoch = bindingEpoch;
    const visible = () =>
      !disposed &&
      epoch === bindingEpoch &&
      background.get(meetingOrigin) === session &&
      main &&
      !main.isDestroyed() &&
      mainWindow() === main &&
      main.isVisible() &&
      !main.isMinimized();
    if (!main || !visible()) return;
    const guestIds = await readVisibleAppGuestIds(main.webContents);
    if (!visible() || !Array.isArray(guestIds)) return;
    for (const id of guestIds) {
      if (!Number.isSafeInteger(id)) continue;
      const contents = Electron.webContents.fromId(id);
      if (
        !contents ||
        contents.isDestroyed() ||
        contents.getType() !== "webview" ||
        contents.hostWebContents !== main.webContents ||
        !routes.ownsGuest(contents.getURL(), meetingOrigin, contents.session) ||
        routes.session(contents.session, meetingOrigin) !== session
      )
        continue;
      const noteId = meetingNoteId(contents.getURL());
      if (noteId) return { contents, noteId };
    }
  };
  // macOS paints a template image from alpha alone, so this must stay the bare glyph.
  const trayIcon = path.join(resources, "meetingsTemplate.png");
  const clipsTrayIcon = path.join(resources, "trayTemplate.png");
  const clipsIdleImage = Electron.nativeImage.createFromPath(clipsTrayIcon);
  let hostReady = false;
  const menuBar = bootAppMenuBars({
    menu: {
      buildFromTemplate: (entries) =>
        Electron.Menu.buildFromTemplate(entries as Electron.MenuItemConstructorOptions[]),
    },
    preferences: saved.menuBar,
    icons: {
      calendar: path.join(resources, "calendarTemplate.png"),
      clips: clipsTrayIcon,
    },
    openCalendar: () => hostReady && openCalendar(),
    openClips: (bounds) => {
      if (hostReady) void recorder?.show(bounds).catch(report);
    },
    // Source src-tauri/src/tray.rs 111-150: idle draws the template icon, a recording draws a stop glyph; the tooltip and
    // the macOS title follow too. The glyph is drawn here (16x16 template pixels) rather than shipped as artwork.
    clipsIcons: {
      idle: clipsIdleImage,
      recording: clipsRecordingIcon(clipsIdleImage.getSize(), Electron.nativeImage),
    },
    // Source tray.rs 421-434: a click while a recording runs stops it, otherwise the popover toggles.
    clipsClick: () => {
      if (!hostReady) return;
      if (recorder?.menuState().recordingActive) recorder.stopFromMenu();
      else recorder?.toggle();
    },
    // Source src-tauri/src/tray.rs build_menu_with_meetings: the Clips menu-bar menu, rebuilt on every right-click so the
    // stop item and the region-guides check show what is true now.
    clipsMenu: (openRecording) =>
      clipsMenuTemplate(
        {
          recordingActive: recorder?.menuState().recordingActive ?? false,
          meetingActive: false,
          guidesVisible: clipsGuidesVisible,
          version: Electron.app.getVersion(),
        },
        {
          openRecording,
          stopRecording: () => recorder?.stopFromMenu(),
          toggleRegionGuides: () => {
            void recorder
              ?.toggleRegionGuides()
              .then((visible) => {
                clipsGuidesVisible = visible;
              })
              .catch(report);
          },
          toggleDevTools: () => recorder?.toggleDevTools(),
          quit: () => Electron.app.quit(),
        },
      ),
    meeting: {
      electron: {
        Tray: Electron.Tray,
        Menu: {
          buildFromTemplate(entries) {
            trayMenu = Electron.Menu.buildFromTemplate(
              entries as Electron.MenuItemConstructorOptions[],
            );
            return trayMenu;
          },
        },
      },
      icon: trayIcon,
      version: Electron.app.getVersion(),
      internalOnly: () => {
        const displays = Electron.screen.getAllDisplays();
        return (
          displays.some((display) => display.internal) &&
          displays.every((display) => display.internal)
        );
      },
      providerIcon: (provider) => meetingProviderIcon(Electron.nativeImage, provider),
      actions: {
        open: () => hostReady && openApp("meeting-notes", new URL(meetingOrigin)),
        login: () => hostReady && openApp("meeting-notes", new URL(meetingOrigin)),
        newNote: () => {
          if (hostReady) return (lastMenuAction = newMeetingNote());
        },
        settings: () =>
          hostReady && openApp("meeting-notes", new URL("/settings/calendar", meetingOrigin)),
        quit: () => {
          if (hostReady) Electron.app.quit();
        },
        retry: () => {
          if (hostReady) return menuSession?.refresh();
        },
        fixPermissions: () => {
          if (hostReady)
            return (lastMenuAction = menuSession?.fixPermissions() ?? Promise.resolve());
        },
        openMeeting: (event, join) => {
          if (hostReady)
            return (lastMenuAction = menuSession?.openMeeting(event, join) ?? Promise.resolve());
        },
        stopRecording: () => {
          if (hostReady) return (lastMenuAction = meeting?.finish() ?? Promise.resolve());
        },
        retryFinish: () => {
          if (hostReady) return (lastMenuAction = meeting?.finish() ?? Promise.resolve());
        },
      },
      onError: () => {
        if (hostReady) report(new Error("Meeting menu action unavailable"));
      },
    },
  });
  const writeMeetingTimeline = yield* makeMeetingTimelineFile(environment.logDir).pipe(
    Effect.catch(() => {
      process.stderr.write("[meeting-notes] meeting timeline file unavailable\n");
      return Effect.succeed((_line: string) => Effect.void);
    }),
  );
  // Lifecycle reasons for the meeting surfaces. They go to the main-process log so a widget that
  // disappears, pauses or revokes always leaves a line saying why.
  const logMeeting = (line: string) => {
    // Main-process stderr lands in the desktop log; the surfaces' reasons belong there.
    process.stderr.write(`[meeting-notes] ${line}\n`);
    Effect.runForkWith(context)(writeMeetingTimeline(line));
  };
  const report = (failure: unknown) => {
    error = {
      source: "other",
      message: failure instanceof Error ? failure.message : "Native operation failed",
    };
    draw();
  };
  // Voice errors are tagged so app/meeting/clips navigation failures never
  // surface as a voice error (QA #46).
  const logVoice = (line: string) => {
    process.stderr.write(`[voice] ${line}\n`);
  };
  const reportVoice = (failure: unknown) => {
    error = {
      source: "voice",
      message: failure instanceof Error ? failure.message : "Native operation failed",
    };
    logVoice(error.message);
    draw();
  };
  let overlayWindow: Electron.BrowserWindow | undefined;
  // The status overlay renders the source-derived dictation pill in main via a
  // static React render (no renderer scripts, CSP locked to inline styles).
  const renderVoiceDocument = createVoicePillDocument(renderToStaticMarkup);
  const statusOverlay = createVoiceStatusOverlay({
    backgroundProof: args.includes("--agent-native-background-proof"),
    platform: environment.platform,
    renderVoiceDocument,
    controls: {
      cursor: () => Electron.screen.getCursorScreenPoint(),
      action: createVoiceOverlayActionDispatcher({
        current: () => (!disposed && enabled ? voice : undefined),
        available: () => voiceLocked,
        // The original's TranscriptionError actions: Retry re-inserts the last
        // transcript, Open History opens the dictation history.
        retry: async () => {
          if (disposed || !enabled || !voice) throw new Error("Voice is unavailable");
          await voice.pasteLast();
          await statusOverlay.setVoice("ready").catch(() => {});
        },
        history: () => openApp("voice", new URL("/history", voiceOrigin)),
        onFailure: () => {
          void statusOverlay.setVoice("error", "Voice controls unavailable").catch(() => {});
          reportVoice(new Error("Voice controls unavailable"));
        },
      }),
      onError: () => {
        if (disposed || !enabled || !voice) return;
        void statusOverlay.setVoice("error", "Voice controls unavailable").catch(() => {});
        reportVoice(new Error("Voice controls unavailable"));
      },
    },
    createWindow(options) {
      // Original positions the indicator on the display under the cursor, not
      // the primary display (main/index.js:220910-220934).
      const area = overlayWorkArea(Electron.screen);
      overlayWindow = new nativeElectron.BrowserWindow({
        ...options,
        x: centeredOverlayX(area, options.width),
        y: area.y + area.height - options.height - 24,
      });
      return overlayWindow;
    },
  });
  const voiceOptions = {
    shortcutHelper: inputHelper,
    captureHelper,
    stateDir: environment.stateDir,
    origin: voiceOrigin,
    session: () => selectSession(voiceOrigin),
    onState(value: import("@agent-native/native/voice").VoiceState, message?: string) {
      state = `Voice ${value}`;
      void statusOverlay
        .setVoice(value, value === "error" ? message : undefined)
        .catch(() => report(new Error("Native status display unavailable")));
      if (message) error = { source: "voice", message };
      if (value === "error") logVoice(message ?? "Voice dictation failed");
      draw();
    },
    onLockedChange(locked: boolean) {
      voiceLocked = locked;
      void statusOverlay
        .setVoiceLocked(locked)
        .catch(() => reportVoice(new Error("Voice status unavailable")));
      draw();
    },
    onLevel(level: number) {
      void statusOverlay
        .setVoiceLevel(level)
        .catch(() => reportVoice(new Error("Voice status unavailable")));
    },
  };
  // This helper-only flow never enables capture; it serves permission probes.
  const voiceInput = createVoiceFlow({ ...voiceOptions, preRoll: false });
  let voice: Awaited<ReturnType<typeof createVoiceRuntime>> | undefined;
  const voiceOwner = createVoiceRuntimeOwner({
    origin: voiceOrigin,
    session: () => selectSession(voiceOrigin),
    create: async (scope, session) => {
      const completion = await createVoiceSetupStore(
        path.join(environment.stateDir, "voice-setup"),
        scope,
      ).load();
      voiceSetupRequired = completion === null;
      const runtime = await createVoiceRuntime({
        ...voiceOptions,
        session: () => {
          const current = selectSession(voiceOrigin);
          if (current !== session) throw new Error("Voice session changed");
          return current;
        },
        scope,
        holdShortcut: completion?.shortcut ?? "fn",
        localHelper: path.join(resources, "local-voice-helper"),
        onModelProgress(_model, progress) {
          state = `Voice model ${progress}`;
          draw();
        },
      });
      // Loopback surface for first-party clients (RUNTIME-INTERFACE.md v1).
      const server = await createVoiceRuntimeServer({
        provider: {
          busy: () => runtime.busy(),
          defaultModel: () => runtime.preferences().modelId,
          models: () => runtime.modelStatus(),
          prepare: (id, signal) => runtime.prepareModel(id, signal),
          transcribe: async (input, signal) => {
            const text = await runtime.transcribe(
              {
                audio: input.audio,
                format: input.format,
                ...(input.sampleRate === undefined ? {} : { sampleRate: input.sampleRate }),
                channels: input.channels,
                language: input.language,
              },
              signal,
            );
            return {
              text,
              model: input.model || runtime.preferences().modelId,
              language: input.language,
            };
          },
        },
        directory: environment.stateDir,
      });
      const disposeRuntime = runtime.dispose.bind(runtime);
      runtime.dispose = async () => {
        await server.close().catch(() => {});
        await disposeRuntime();
      };
      return runtime;
    },
    onInvalidated() {
      voice = undefined;
      enabled = false;
      voiceLocked = false;
      state = "Voice session changed";
      void statusOverlay.setVoice("disabled").catch(() => {});
      draw();
    },
  });
  const setupPermissions = new PermissionStateAdapter({
    platform: environment.platform,
    getMediaAccessStatus: (media) => Electron.systemPreferences.getMediaAccessStatus(media),
    isAccessibilityTrusted: () => Electron.systemPreferences.isTrustedAccessibilityClient(false),
    inputMonitoringStatus: async () => {
      await voiceInput.helper.ready();
      return voiceInput.helper.request("getInputMonitoringStatus");
    },
    requestInputMonitoringAccess: async () => {
      await voiceInput.helper.ready();
      await voiceInput.helper.request("requestInputMonitoring");
    },
    showMacHelper: (permission) =>
      Effect.runPromiseWith(context)(macPermissions.showHelper(permission, mainWindow())),
    openSettings: (url) => Electron.shell.openExternal(url),
  });
  voiceSetupOwner = createVoiceSetupOwner({
    stateDir: path.join(environment.stateDir, "voice-setup"),
    shortcutHelper: inputHelper,
    permissions: {
      state: (permission) => setupPermissions.state(permission),
      openGrantHelp: async (permission) => {
        if (
          permission === "microphone" &&
          Electron.systemPreferences.getMediaAccessStatus("microphone") === "not-determined"
        ) {
          await Electron.systemPreferences.askForMediaAccess("microphone");
          return;
        }
        await setupPermissions.openGrantHelp(permission);
      },
    },
    authorize: (signal) => voiceOwner.authorize(signal),
    runtimeOptions: {
      ...voiceOptions,
      localHelper: path.join(resources, "local-voice-helper"),
      onState(value, message) {
        state = `Voice setup ${value}`;
        if (message) error = { source: "voice", message };
        draw();
      },
      onModelProgress(_model, progress) {
        state = `Voice model ${progress}`;
        draw();
      },
    },
    suspendNormal: async () => {
      cancelVoiceActivation();
      await voiceOwner.suspend();
      voice = undefined;
      enabled = false;
      voiceLocked = false;
      await statusOverlay.setVoice("disabled");
    },
  });
  const voiceSetupCommand = async (
    command: DesktopVoiceSetupCommand,
    signal: AbortSignal,
  ): Promise<DesktopVoiceSetupResult> => {
    try {
      if (command.type === "close") {
        await closeVoiceSetup();
        return { status: "ok" };
      }
      if (disposed || !voiceSetupOwner) return { status: "unavailable" };
      signal.throwIfAborted();
      if (command.type === "open") {
        cancelVoiceActivation();
        await voiceOwner.suspend();
        const result = await voiceSetupOwner.open(signal);
        stopVoiceSetupEvents();
        voiceSetupHost = result.host;
        stopVoiceSetupEvents = result.host.subscribe((event) => {
          for (const listener of voiceSetupEvents) listener(event);
        });
        voiceSetupRequired = result.completion === null;
        const appBundlePath = /^(.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(
          Electron.app.getPath("exe"),
        )?.[1];
        return {
          status: "ok",
          completion: result.completion,
          progress: result.progress,
          ...(appBundlePath ? { appBundlePath } : {}),
        };
      }
      const host = voiceSetupHost;
      if (!host) throw new Error("Open voice setup first");
      switch (command.type) {
        case "saveProgress":
          await voiceSetupOwner.saveProgress(command.value, signal);
          break;
        case "checkPermissions":
          return { status: "ok", permissions: await host.checkPermissions(signal) };
        case "requestPermission":
          await host.requestPermission(command.permission, signal);
          break;
        case "registerShortcut":
          await host.registerShortcut(command.shortcut, signal);
          break;
        case "preparePractice":
          await host.preparePractice(command.shortcut, signal);
          break;
        case "beginPractice":
          await host.beginPractice(command.attempt, signal);
          break;
        case "endPractice":
          await host.endPractice(command.attempt, signal);
          break;
        case "cancelPractice":
          await host.cancelPractice(command.attempt);
          break;
        case "saveCompletion":
          await voiceControls.completeSetup(async () => {
            await host.saveCompletion(command.value, signal);
            voiceSetupRequired = false;
            voiceOwner.invalidate();
          }, signal);
          break;
      }
      signal.throwIfAborted();
      return { status: "ok" };
    } catch (failure) {
      return {
        status: "error",
        message: failure instanceof Error ? failure.message : "Voice setup failed",
      };
    }
  };
  let calendar: ReturnType<typeof bootCalendarForSession> | undefined;
  yield* fs.makeDirectory(environment.stateDir, { recursive: true, mode: 0o700 });
  const pendingPaths = new Map<string, string>();
  const openApp = (
    appId: "calendar" | "voice" | "meeting-notes" | "clips",
    requested: URL,
    choice: { reveal?: boolean } = {},
  ) => {
    const target = routes.route(requested, appId);
    const nativeOrigin = routes.appUrl(appId);
    const activationOnly = routes.activationOnly(appId, target);
    const open = (main: Electron.BrowserWindow) => {
      if (activationOnly) pendingPaths.delete(nativeOrigin);
      else pendingPaths.set(nativeOrigin, target.href);
      main.webContents.send(Channels.NATIVE_OPEN_APP_CHANNEL, appId);
      if (activationOnly) return;
      for (const contents of Electron.webContents.getAllWebContents()) {
        if (
          !contents.isDestroyed() &&
          contents.getType() === "webview" &&
          contents.hostWebContents === main.webContents &&
          routes.ownsGuest(contents.getURL(), nativeOrigin, contents.session)
        ) {
          pendingPaths.delete(nativeOrigin);
          if (contents.getURL() !== target.href)
            void navigateAppGuest(contents, target.href).catch(report);
          return;
        }
      }
    };
    // Starting to take notes from the widget navigates the window without revealing it, so the call
    // keeps the screen. Everything the user actually pressed reveals the app, creating the window when
    // it was closed.
    openAppWindow({
      main: mainWindow(),
      reveal: choice.reveal !== false,
      revealOrCreate: () => Effect.runPromiseWith(context)(desktopWindow.revealOrCreateMain),
      open,
      report,
    });
  };
  const openCalendar = (event?: CalendarEvent) => {
    const target = event ? new URL("/home", calendarOrigin) : new URL(calendarOrigin);
    if (event) {
      target.searchParams.set("date", event.startAt.slice(0, 10));
      target.searchParams.set("eventId", event.id);
    }
    openApp("calendar", target);
  };
  recorder = yield* Effect.promise(() =>
    createRecorderHost({
      stateDir: environment.stateDir,
      platform: environment.platform,
      anchor: () => menuBar.inspectItems().clips?.bounds,
      serviceBaseUrl: clipsOrigin.replace(/\/+$/, ""),
      settings: {
        services: createLocalFeatureConfigServices({ stateDir: environment.stateDir }),
        openSignIn: async (_session, { assertCurrent, provider }) => {
          assertCurrent();
          openApp("clips", clipsSignInTarget(clipsOrigin, provider));
        },
      },
      preload: path.join(path.dirname(environment.preloadPath), "clips/preload.cjs"),
      session: () => selectSession(clipsOrigin),
      openClip: (id) => openApp("clips", new URL(`/r/${encodeURIComponent(id)}`, clipsOrigin)),
      openLibrary: () => openApp("clips", new URL("/", clipsOrigin)),
      openSettings: () => openShell("native-settings"),
      relaunchApp: () =>
        Effect.runPromiseWith(lifecycleContext)(lifecycle.relaunch("clips-screen-permission")),
      registerWindow: ElectronWindow.registerAuxiliaryWindow,
      // Source overlays/record-pill.tsx 1219-1236 liveTrayTitle: "⏸ " while paused, then the elapsed timer.
      onRecordingStatus: (status) => {
        if (!hostReady) return;
        const seconds = Math.max(0, Math.floor(status.elapsedMs / 1000));
        const timer = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
        menuBar.clipsTray.setRecording(
          status.active,
          status.active ? `${status.paused ? "⏸ " : ""}${timer}` : null,
        );
      },
      onError: report,
    }),
  );
  // Source src-tauri/src/tray.rs reads the guides state when it builds the menu; the menu here is built on each
  // right-click, so the check item is read once at boot and after the menu's own toggle.
  void recorder
    .regionGuidesVisible()
    .then((visible) => {
      clipsGuidesVisible = visible;
    })
    .catch(() => {});
  const openShell = (target: "chat" | "native-settings" | "voice-settings") => {
    const main = mainWindow();
    if (!main || main.isDestroyed()) throw new Error("Desktop window unavailable");
    main.webContents.send(Channels.NATIVE_OPEN_APP_CHANNEL, target);
    if (!ElectronWindow.isBackgroundProof()) main.showInactive();
  };
  const captureStatuses = () =>
    fixture?.statuses() ?? {
      ...readMeetingCapturePermissions(Electron.systemPreferences),
      calendar: "unknown" as const,
    };
  const localAuth = yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth;
  const openLocalSpeech = createMeetingLocalSpeech(() =>
    Effect.runPromiseWith(context)(
      Effect.gen(function* () {
        const primary = (yield* backendPool.list).find(
          (instance) => instance.id === DesktopBackendPool.PRIMARY_INSTANCE_ID,
        );
        const config = primary ? Option.getOrUndefined(yield* primary.currentConfig) : undefined;
        if (!primary || !config) return undefined;
        return {
          httpBaseUrl: config.httpBaseUrl,
          token: yield* localAuth.getBearerTokenFor(primary),
        };
      }).pipe(Effect.timeout("15 seconds")),
    ),
  );
  const backgroundNotes = createBackgroundNotePages({
    noteOpen: (id) =>
      Electron.webContents
        .getAllWebContents()
        .some(
          (contents) =>
            !contents.isDestroyed() &&
            contents.getType() === "webview" &&
            routes.ownsGuest(contents.getURL(), meetingOrigin, contents.session) &&
            meetingNoteId(contents.getURL()) === encodeURIComponent(id),
        ),
    open: (id) => {
      const page = new nativeElectron.BrowserWindow({
        show: false,
        webPreferences: {
          session: routes.raw(selectSession(meetingOrigin)),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webviewTag: false,
          // Keeps the hidden page "visible" to the Page Visibility API, which gates the note's status reads.
          backgroundThrottling: false,
        },
      });
      const target = routes.route(
        new URL(`/meeting/${encodeURIComponent(id)}`, meetingOrigin),
        "meeting-notes",
      );
      void page.loadURL(target.href).catch(() => logMeeting("background notes: page did not load"));
      return {
        close: () => {
          if (!page.isDestroyed()) page.destroy();
        },
      };
    },
    panelStatus: async (id, signal) => {
      const url = new URL("/_agent-native/actions/list-meeting-panels", meetingOrigin);
      url.searchParams.set("documentId", id);
      url.searchParams.set("limit", "1");
      url.searchParams.set("offset", "0");
      const response = await selectSession(meetingOrigin).fetch(url.href, {
        credentials: "include",
        redirect: "error",
        cache: "no-store",
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) throw new Error("Meeting notes status unavailable");
      const data = (await response.json()) as { panels?: { status?: string }[] } | null;
      return data?.panels?.[0]?.status;
    },
    onError: (failure) =>
      logMeeting(
        `background notes: ${failure instanceof Error ? failure.message : "status read failed"}`,
      ),
  });
  let quitNote: string | undefined;
  const releaseMeetingWork = trackLocalModWork(
    () => !disposed && (meeting?.captureActive() ?? false),
  );
  const releaseQuitConfirmation = setQuitConfirmation({
    confirm: () => {
      const note = meetingRecordingNoteId;
      return (
        meeting?.confirmQuit()?.then((confirmed) => {
          if (confirmed) quitNote = note;
          return confirmed;
        }) ?? null
      );
    },
    prepareForcedQuit: (source) =>
      Promise.allSettled([
        meeting?.prepareForcedQuit(source).catch(report),
        recorder?.flushUnpersistedForQuit().catch(report),
      ]).then(() => undefined),
    cancelForcedQuit: () => meeting?.cancelForcedQuit().catch(report),
    hold: () => {
      const note = quitNote;
      quitNote = undefined;
      if (!note) return null;
      backgroundNotes.quitting(note);
      for (const window of Electron.BrowserWindow.getAllWindows()) window.hide();
      return backgroundNotes.settled(note).then((settled) => {
        logMeeting(meetingTimelineLine("quit.notes", { ...settled, note }));
      });
    },
  });
  meeting = bootDesktopMeetingCapture({
    log: logMeeting,
    openLocalSpeech,
    calendarNoteFor: async (eventId, expectedStart) => {
      if (!menuSession) throw new Error("Meeting menu unavailable");
      return menuSession.noteForEvent(eventId, expectedStart);
    },
    calendarEventForNote: readNoteEvent,
    async viewedCalendarEvent(session, identity) {
      const viewed = await viewedNote(session);
      if (!viewed) return;
      const eventId = await readNoteEvent(viewed.noteId, session, identity);
      if (!eventId) return;
      const current = await viewedNote(session);
      if (current?.contents === viewed.contents && current.noteId === viewed.noteId) return eventId;
    },
    // Notice times read the way the rest of the app reads them (app locale, not the process locale).
    locale: () => {
      try {
        return nativeElectron.app?.getLocale?.();
      } catch {
        return undefined;
      }
    },
    // Pressing the join control opens the meeting link, then starts the note. On macOS Zoom's call host
    // (CptHost) exists only while Zoom is in a meeting, so for a Zoom link its presence says the person is
    // already in the call and the link must not be reopened. Anything else answers "no".
    meetingClientInCall: async (joinUrl) => {
      if (environment.platform !== "darwin") return false;
      try {
        const host = new URL(joinUrl).hostname;
        if (host !== "zoom.us" && !host.endsWith(".zoom.us")) return false;
      } catch {
        return false;
      }
      try {
        const { execFile } = await import("node:child_process");
        await new Promise<void>((resolve, reject) =>
          execFile("pgrep", ["-f", "CptHost"], (error) => (error ? reject(error) : resolve())),
        );
        return true;
      } catch {
        return false;
      }
    },
    openJoinUrl: async (url, validate, canLaunch) => {
      const target = new URL(url);
      await openMeetingJoinLink(target, {
        installed: meetingAppInstalled,
        authorize: validate,
        canLaunch,
        open: async (href) => {
          if (href !== target.href)
            logMeeting(`notice: handing the meeting to the installed client (${target.host})`);
          await Electron.shell.openExternal(href);
          logMeeting(`notice: opened the meeting link (${target.host})`);
        },
      });
    },
    electron: {
      ...(nativeElectron as unknown as Parameters<typeof bootDesktopMeetingCapture>[0]["electron"]),
      dialog: {
        async showMessageBox(options) {
          const main = mainWindow();
          if (main && !main.isDestroyed() && main.isVisible())
            return Electron.dialog.showMessageBox(main, options);
          // macOS can only cancel an asynchronous message box with a parent.
          const parent = new nativeElectron.BrowserWindow({
            show: false,
            frame: false,
            transparent: true,
            width: 1,
            height: 1,
            alwaysOnTop: true,
          });
          try {
            return await Electron.dialog.showMessageBox(parent, options);
          } finally {
            if (!parent.isDestroyed()) parent.destroy();
          }
        },
      },
    },
    trayIcon,
    trayFeed: menuBar.meetingTray,
    createFloatingWindow: (config) =>
      openFloatingSurfaceWindow(
        {
          preload: floatingPreload,
          pointer: floatingPointer,
          // A press on a floating surface must not activate the app: without the panel style mask a click
          // on the focusable notice brings a visible main window forward (macOS activation, not our code).
          createWindow: (options) =>
            new nativeElectron.BrowserWindow(
              floatingSurfaceWindowConfig(options, environment.platform),
            ),
        },
        config,
      ),
    calendarPolling: false,
    refreshCalendarOnUnlock: async () => {
      await menuSession?.refresh();
    },
    // The detected-call card is the real app's 147x184 / 123x152 offer, not the notification
    // fallback: leaving it off shipped the old notice in every detected-call state.
    compactCallOffers: true,
    platform: environment.platform,
    executable: captureHelper,
    stateDir: environment.stateDir,
    origin: meetingOrigin,
    session: () => selectSession(meetingOrigin),
    selectedNoteId: selectedNote,
    canAutoStartCapture: (sources) => meetingCapturePermissionGranted(captureStatuses(), sources),
    permissionGranted: async (sources, startupCurrent = () => true) => {
      const selectedSources = () => sources ?? meeting?.captureSources() ?? { systemAudio: true };
      const epoch = bindingEpoch;
      const owned = selectSession(meetingOrigin);
      const identity = await readMeetingIdentity(owned, meetingOrigin);
      const current = () =>
        !disposed &&
        epoch === bindingEpoch &&
        background.get(meetingOrigin) === owned &&
        startupCurrent();
      await prepareCaptureWith(captureAccess, selectedSources, current);
      if (
        !current() ||
        (await readMeetingIdentity(owned, meetingOrigin)) !== identity ||
        !current()
      )
        throw new Error("Meeting session changed");
      meetingHost?.invalidate();
      meetingHost?.observe();
      return meetingCapturePermissionGranted(captureStatuses(), selectedSources());
    },
    // The watcher reads calendar/activity metadata; capture grants are checked at recording demand.
    detectionPermissionGranted: async () => true,
    ...(fixture
      ? {
          createDetectionHelper: () => fixture.createDetectionHelper(),
          createHost: (_executable: string, stateDir: string) => {
            const executable = args
              .find((arg) => arg.startsWith("--agent-native-fixture-capture="))
              ?.slice("--agent-native-fixture-capture=".length);
            if (!executable) throw new Error("Synthetic capture binary required");
            return fixtureCapture(executable, stateDir);
          },
        }
      : {}),
    openNote: (id, choice) => {
      const target = new URL(`/meeting/${encodeURIComponent(id)}`, meetingOrigin);
      openApp("meeting-notes", target, choice);
    },
    openNotes: () => openApp("meeting-notes", new URL(meetingOrigin)),
    openSettings: () => void meetingHost?.showSettings().catch(report),
    speakerTagsPermissionNeeded: () =>
      environment.platform === "darwin" && captureStatuses().accessibility === "denied",
    setupSpeakerTags: () => meetingHost?.setupSpeakerTags(),
    openNotificationSettings: () =>
      openApp("meeting-notes", new URL("/settings/notifications", meetingOrigin)),
    onError: report,
    onState(value, reason) {
      if (
        value === "ready" &&
        reason !== "document_deleted" &&
        reason !== "off_record_requested" &&
        meetingState === "Meeting stopping" &&
        meetingRecordingNoteId
      )
        backgroundNotes.recordingStopped(meetingRecordingNoteId);
      meetingState = `Meeting ${value}`;
      meetingCapturing = value === "recording" || value === "stopping";
      if (value === "ready" || value === "disabled") meetingRecordingNoteId = undefined;
      draw();
    },
    onRevoked() {
      meetingHost?.invalidate();
      meetingRecordingNoteId = undefined;
      meetingState = "Meeting detection disabled";
      draw();
    },
    backgroundProof: args.includes("--agent-native-background-proof"),
    onRecordingNote(id) {
      meetingRecordingNoteId = id;
    },
    ...(args.includes("--agent-native-native-fixture") ||
    args.some((arg) => arg.startsWith("--agent-native-proof-profile=qa-"))
      ? { newNoteTitle: "QA test meeting desktop-r1" }
      : {}),
  });
  const persist = () => {
    void preferences
      .replace(
        encodeNativePreferences({
          menuBar: menuBar.preferences(),
          voice: wantsVoice,
          calendar: wantsCalendar,
          reminders,
          startAtLogin,
        }),
      )
      .catch(() => report(new Error("Native preferences could not be saved")));
  };
  const enableCalendar = () => {
    if (calendar) {
      calendar.dispose();
      calendar = undefined;
      calendarEnabled = false;
      wantsCalendar = false;
      persist();
      draw();
      return;
    }
    selectSession(calendarOrigin);
    calendar = bootCalendarForSession({
      electron: nativeElectron,
      platform: environment.platform,
      icon: trayIcon,
      trayFeed: menuBar.calendarTray,
      origin: calendarOrigin,
      session: () => selectSession(calendarOrigin),
      openCalendar,
      onError: report,
      settings: {
        enabled: true,
        shortcut: "CommandOrControl+Alt+C",
        upcomingMeetingMinutes: reminders ? 1 : "none",
      },
    });
    calendarEnabled = true;
    wantsCalendar = true;
    persist();
    draw();
  };
  const permissionHost = new CaptureHelperHost(captureHelper, environment.stateDir, {
    timeoutMs: 120000,
  });
  const meetingPermissionHelper = new MacPermissionHelper();
  const meetingGuest = () => {
    const main = mainWindow();
    if (!main || main.isDestroyed()) return undefined;
    const guests = Electron.webContents.getAllWebContents().filter((contents) => {
      if (
        contents.isDestroyed() ||
        contents.getType() !== "webview" ||
        contents.hostWebContents !== main.webContents ||
        !routes.ownsGuest(contents.getURL(), meetingOrigin, contents.session)
      )
        return false;
      try {
        return routes.matches(contents.getURL(), meetingOrigin);
      } catch {
        return false;
      }
    });
    return guests.length === 1 ? guests[0] : undefined;
  };
  meetingHost = createMeetingDesktopHost({
    electron: nativeElectron,
    permissionKinds: ["microphone", "system-audio", "accessibility"],
    platform: environment.platform,
    backgroundProof: args.includes("--agent-native-background-proof"),
    owner: () => {
      const guest = meetingGuest();
      const parent = mainWindow();
      const owned = background.get(meetingOrigin);
      if (!parent || parent.isDestroyed() || !owned) return undefined;
      watchSession(owned, meetingOrigin);
      return {
        contents: guest ?? parent.webContents,
        key: bindings.scope(meetingOrigin) ?? "default",
        scope: owned,
        parent,
      };
    },
    capturePermissions: () => captureStatuses(),
    recording: () => meetingCapturing,
    // A permission flap mid-recording only re-applies content protection; the surfaces and the
    // recording stay. Nothing to reprogram yet beyond marking the surfaces current.
    onPermissionsChanged: () => {
      meetingHost?.refreshOwner?.();
      void meeting?.refreshSpeakerTags();
      if (meetingCapturing)
        logMeeting(
          "permissions changed during a recording; keeping the surfaces and the recording",
        );
    },
    permissions: async () => captureStatuses(),
    captureSources: () => meeting?.captureSources(),
    requestAccessibility,
    async openPermissionSettings(kind, isCurrent) {
      if (!isCurrent()) return;
      if (fixture) {
        await fixture.request(`settings:${kind}`);
        return;
      }
      const url = MAC_PERMISSION_SETTINGS_URLS[kind];
      await Electron.shell.openExternal(url);
      if (!isCurrent()) return;
      if (kind === "accessibility" || kind === "system-audio")
        await meetingPermissionHelper.show(
          kind === "system-audio" ? "screen-recording" : kind,
          path.join(environment.dirname, "mac-permission-preload.cjs"),
          mainWindow(),
          environment.resolveResourcePathCandidates("icon.png"),
        );
    },
    closePermissionSettings: () => meetingPermissionHelper.close(),
    watchSettings: watchMacSettingsWindow,
    openNotes: () => openApp("meeting-notes", new URL(meetingOrigin)),
    settings: meetingSettingsAdapter({
      read: () => {
        if (!meeting) throw new Error("Meeting settings unavailable");
        return meeting.preferences();
      },
      update: (input) => {
        if (!meeting) throw new Error("Meeting settings unavailable");
        return meeting.updatePreferences(input);
      },
      openCalendars: () => openApp("meeting-notes", new URL("/settings/calendar", meetingOrigin)),
    }),
    notificationSettings: {
      read: (current) =>
        meeting?.readNotificationPreferences(current) ?? Promise.resolve({ status: "unavailable" }),
      update: (input, current) =>
        meeting?.updateNotificationPreferences(input, current) ??
        Promise.resolve({ status: "unavailable" }),
    },
    onRevoked: () => {
      meetingPermissionHelper.close();
      void meeting?.revoke().catch(report);
    },
    onError: report,
  });
  function requestAccessibility() {
    if (fixture) {
      void fixture.request("accessibility");
      return;
    }
    Electron.systemPreferences.isTrustedAccessibilityClient(true);
  }
  const captureAccess = createMeetingCaptureAccess({
    statuses: captureStatuses,
    askMicrophone: () =>
      fixture
        ? fixture.request("microphone").then(() => false)
        : Electron.systemPreferences.askForMediaAccess("microphone"),
    requestScreen: async () => {
      if (fixture) {
        await fixture.request("system-audio");
        return;
      }
      await Electron.desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 0, height: 0 },
      });
    },
    requestAccessibility,
    showGuide: async () => {
      await meetingHost?.showPermissions();
    },
    changed: () => {
      draw();
      void menuSession?.refresh().catch(report);
    },
  });
  let meetingStartPending = false;
  const blockNewMeetingNote = () => {
    if (!meetingStartPending && !meeting?.isCaptureBusy()) return false;
    const title = "Can't create a new note while transcribing";
    const description = "Wrap up your current meeting first, then try again.";
    const guest = meetingGuest();
    if (environment.platform === "darwin" && guest?.isFocused() && mainWindow()?.isVisible())
      guest.send(Channels.MEETING_NEW_NOTE_BLOCKED_CHANNEL, { title, description });
    else new Electron.Notification({ title, body: description, silent: true }).show();
    return true;
  };
  const enableMeeting = async () => {
    if (!meeting) throw new Error("Meeting controls unavailable");
    await meeting.enable();
    if (environment.platform === "darwin" && args.includes("--agent-native-meeting-hot-corner"))
      meeting.setHotCorner(true);
  };
  const newMeetingNote = async (title?: string, isCurrent?: () => boolean) => {
    if (!menuSession) throw new Error("Meeting menu unavailable");
    if (isCurrent && !isCurrent()) throw new Error("Meeting session changed");
    if (blockNewMeetingNote()) return;
    await menuSession.newNote(title, isCurrent);
  };
  const applicationMenu = Electron.Menu.getApplicationMenu();
  const meetingMenu = new Electron.MenuItem({
    id: "agent-native-meeting-controls",
    label: "Meeting Notes",
    submenu: [
      {
        label: "New",
        accelerator: "CommandOrControl+Shift+N",
        click: () => {
          if (!disposed) void newMeetingNote().catch(report);
        },
      },
      {
        label: "Meeting access",
        click: () => {
          if (!disposed) void menuSession?.fixPermissions().catch(report);
        },
      },
      {
        label: "Meeting settings",
        click: () => {
          if (!disposed) void meetingHost?.showSettings().catch(report);
        },
      },
      {
        label: "Open notes",
        click: () => {
          if (!disposed) openApp("meeting-notes", new URL(meetingOrigin));
        },
      },
      {
        label: "Open chat",
        click: () => {
          if (!disposed) openShell("chat");
        },
      },
    ],
  });
  if (applicationMenu && !applicationMenu.getMenuItemById(meetingMenu.id)) {
    applicationMenu.append(meetingMenu);
    Electron.Menu.setApplicationMenu(applicationMenu);
  }
  const readyInput = () => voiceInput.helper.ready();
  const voiceActivation = createVoiceActivation({
    authorize: (signal) => voiceOwner.authorize(signal),
    completion: (scope) =>
      createVoiceSetupStore(path.join(environment.stateDir, "voice-setup"), scope).load(),
    runtime: (key) => voiceOwner.get(key),
    retire: (runtime) => voiceOwner.retire(runtime),
    needsSetup: () => {
      voiceSetupRequired = true;
      // The Voice app owns this setup. Opening the global native settings page left a
      // fresh account with no Voice selection and no guided setup, so ask for the app.
      openShell("voice-settings");
    },
    enabled: (runtime) => {
      voice = runtime;
      enabled = true;
      wantsVoice = true;
      persist();
      error = undefined;
      draw();
    },
  });
  cancelVoiceActivation = () => voiceActivation.cancel();
  const voiceControls = createVoiceControls({
    isEnabled: () => enabled,
    disable: async () => {
      voiceActivation.cancel();
      await voiceOwner.suspend();
      voice = undefined;
      enabled = false;
      wantsVoice = false;
      persist();
      draw();
    },
    enable: async (requestSignal) => {
      requestSignal.throwIfAborted();
      await refreshLabs();
      if (!labs.voice) throw new Error("Turn on Voice dictation in Clips Labs first");
      requestSignal.throwIfAborted();
      await voiceActivation.enable(async (_runtime, activationSignal) => {
        const signal = AbortSignal.any([requestSignal, activationSignal]);
        signal.throwIfAborted();
        if (
          Electron.systemPreferences.getMediaAccessStatus("microphone") !== "granted" &&
          !(await Electron.systemPreferences.askForMediaAccess("microphone"))
        )
          throw new Error("Allow microphone access in System Settings");
        signal.throwIfAborted();
        await readyInput();
        signal.throwIfAborted();
        if (!Electron.systemPreferences.isTrustedAccessibilityClient(false))
          await voiceInput.helper.request("requestAccessibility");
        signal.throwIfAborted();
        if ((await voiceInput.helper.request("getInputMonitoringStatus")) !== true)
          await voiceInput.helper.request("requestInputMonitoring");
        signal.throwIfAborted();
      }, requestSignal);
    },
  });
  let voiceSetup: Promise<void> | undefined;
  const toggleVoice = () => {
    if (voiceSetup) return voiceSetup;
    const pending = voiceControls.setEnabled(!enabled, new AbortController().signal);
    voiceSetup = pending;
    const clear = () => {
      if (voiceSetup === pending) voiceSetup = undefined;
    };
    void pending.then(clear, clear);
    return pending;
  };
  if (args.includes("--agent-native-native-fixture")) {
    Object.defineProperty(globalThis, "__agentNativeNative", {
      value: {
        inspect: () => ({ state, meetingState, enabled, calendarEnabled, helpersPackaged: true }),
        menu: () => ({
          native: menuBar.inspect(),
          items: menuBar.inspectItems(),
          phase: menuState.phase,
          rows: trayMenu?.items.map((item) => ({
            id: item.id,
            label: item.label,
            sublabel: item.sublabel,
            enabled: item.enabled,
            icon: !!item.icon && typeof item.icon !== "string" && !item.icon.isEmpty(),
            submenu: item.submenu?.items.map((child) => child.label),
          })),
          sessionReady: background.has(meetingOrigin),
          sessionScope: bindings.scope(meetingOrigin) ?? null,
          detectionActive: meeting?.isEnabled() ?? false,
          detectingActive: meeting?.isDetecting() ?? false,
          captureState: meetingState,
          meetingGuestOpen: !!meetingGuest(),
          fixture: !!fixture,
          requests: fixture?.requests,
        }),
        emitMenuDetection: (event?: Record<string, unknown>) => {
          if (!fixture) throw new Error("Menu fixture unavailable");
          fixture.detect(event ?? { source: "native", platform: "qa-call" });
        },
        emitMenuDetectionEnded: (event?: Record<string, unknown>) => {
          if (!fixture) throw new Error("Menu fixture unavailable");
          fixture.end(event ?? { source: "native", platform: "qa-call" });
        },
        disconnectMenuDetection: () => {
          if (!fixture) throw new Error("Menu fixture unavailable");
          fixture.disconnect();
        },
        refreshMenu: () => menuSession?.refresh(),
        setMenuPermissions: (
          statuses: Parameters<NonNullable<typeof fixture>["setPermissions"]>[0],
        ) => {
          if (!fixture) throw new Error("Menu fixture unavailable");
          fixture.setPermissions(statuses);
          draw();
        },
        clickMenu: async (id: string) => {
          const item =
            trayMenu?.getMenuItemById(id) ?? trayMenu?.items.find((item) => item.label === id);
          if (!item?.enabled) throw new Error("Menu action unavailable");
          lastMenuAction = Promise.resolve();
          item.click();
          await lastMenuAction;
        },
        newMenuNote: () => newMeetingNote(),
        finishMenuRecording: () => meeting?.finish(),
        async testMeetingSurfaces() {
          if (!args.includes("--agent-native-background-proof") || !meetingHost)
            throw new Error("Hidden proof mode required");
          await meetingHost.showPermissions();
          const area = Electron.screen.getPrimaryDisplay().workArea;
          await meetingHost.showPreview({
            x: area.x + 24,
            y: area.y + 24,
            width: 240,
            height: 180,
          });
        },
        revokeMeetingSurfaces() {
          meetingHost?.invalidate();
        },
        async testOverlay() {
          if (!args.includes("--agent-native-background-proof"))
            throw new Error("Hidden proof mode required");
          try {
            await statusOverlay.setVoice("recording");
            const window = overlayWindow;
            if (!window || window.isDestroyed()) throw new Error("Status window unavailable");
            const image = await window.webContents.capturePage();
            return {
              visible: window.isVisible(),
              focused: window.isFocused(),
              focusable: window.isFocusable(),
              pngBytes: image.toPNG().length,
              text: await window.webContents.executeJavaScript("document.body.textContent"),
            };
          } finally {
            await statusOverlay.setVoice("disabled");
          }
        },
        /**
         * Shows the status overlay in a state that carries action controls and returns each
         * control's global screen rect, so the native-click harness can post a real CGEvent at
         * it. The orchestrator 11/6 rule closes any click fix only on such a receipt.
         */
        async testVoiceOverlayControls(state: "error" | "hands-free") {
          if (state !== "error" && state !== "hands-free") throw new Error("Unknown overlay state");
          if (args.includes("--agent-native-background-proof"))
            throw new Error("Visible overlay required for a real click");
          try {
            if (state === "hands-free") {
              await statusOverlay.setVoice("recording");
              await statusOverlay.setVoiceLocked(true);
            } else {
              await statusOverlay.setVoice("error");
            }
            const window = overlayWindow;
            if (!window || window.isDestroyed()) throw new Error("Status window unavailable");
            const bounds = window.getBounds();
            const rows: unknown = await window.webContents.executeJavaScript(
              "Array.from(document.querySelectorAll('[data-voice-action]')).map(a => { const r = a.getBoundingClientRect(); return { action: a.getAttribute('data-voice-action'), x: r.x, y: r.y, width: r.width, height: r.height }; })",
            );
            if (!Array.isArray(rows)) throw new Error("Overlay controls unavailable");
            return {
              state,
              visible: window.isVisible(),
              focusable: window.isFocusable(),
              window: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
              // Global points (top-left origin), the coordinate space click.swift posts in.
              controls: overlayControlPoints(
                bounds,
                rows as {
                  action: string;
                  x: number;
                  y: number;
                  width: number;
                  height: number;
                }[],
              ),
            };
          } finally {
            await statusOverlay.setVoiceLocked(false);
            await statusOverlay.setVoice("disabled");
          }
        },
        testOpenApp(appId: string) {
          if (appId === "calendar") openCalendar();
          else if (appId === "voice") openApp("voice", new URL(voiceOrigin));
          else if (appId === "meeting-notes") openApp("meeting-notes", new URL(meetingOrigin));
          else if (desktopSmokeEnabled && !smokeOverrides.has(appId)) return;
          else throw new Error("Unknown native app");
        },
        async testVoice(fixtureOrigin: string) {
          const url = new URL(fixtureOrigin);
          if (
            url.protocol !== "http:" ||
            !["127.0.0.1", "[::1]"].includes(url.hostname) ||
            url.username ||
            url.password
          )
            throw new Error("Fixture origin must be loopback");
          const fixtureInput = args
            .find((value) => value.startsWith("--agent-native-fixture-input="))
            ?.slice("--agent-native-fixture-input=".length);
          const fixtureAudio = args
            .find((value) => value.startsWith("--agent-native-fixture-capture="))
            ?.slice("--agent-native-fixture-capture=".length);
          if (!fixtureInput || !fixtureAudio)
            throw new Error("Explicit fixture helper paths required");
          const session = Electron.session.fromPartition("native-qa-fixture");
          const states: string[] = [];
          let failure: string | undefined;
          const fixture = createVoiceFlow({
            shortcutHelper: fixtureInput,
            captureHelper: fixtureAudio,
            stateDir: environment.stateDir,
            origin: url.origin,
            session: () => session,
            createCapture: fixtureCapture,
            preRoll: false,
            onState(value, message) {
              states.push(value);
              if (message) failure = message;
            },
          });
          try {
            await fixture.enable();
            await fixture.down();
            await fixture.up();
          } finally {
            await fixture.dispose();
          }
          if (failure) throw new Error(failure);
          return { states };
        },
        async testMeeting(fixtureOrigin: string) {
          const url = new URL(fixtureOrigin);
          if (
            url.protocol !== "http:" ||
            !["127.0.0.1", "[::1]"].includes(url.hostname) ||
            url.username ||
            url.password
          )
            throw new Error("Fixture origin must be loopback");
          const fixtureAudio = args
            .find((value) => value.startsWith("--agent-native-fixture-capture="))
            ?.slice("--agent-native-fixture-capture=".length);
          if (!fixtureAudio) throw new Error("Explicit fixture capture helper required");
          const session = Electron.session.fromPartition("native-qa-fixture");
          const states: string[] = [];
          let failure: string | undefined;
          const fixture = createMeetingFlow({
            executable: fixtureAudio,
            stateDir: environment.stateDir,
            origin: url.origin,
            session: () => session,
            selectedNoteId: () => "qa-test-note",
            createHost: fixtureCapture,
            onState(value, message) {
              states.push(value);
              if (message) failure = message;
            },
          });
          try {
            await fixture.start();
            await fixture.stop();
          } finally {
            await fixture.dispose();
          }
          if (failure) throw new Error(failure);
          return { states };
        },
        async testCalendar(fixtureOrigin: string) {
          const url = new URL(fixtureOrigin);
          if (
            url.protocol !== "http:" ||
            !["127.0.0.1", "[::1]"].includes(url.hostname) ||
            url.username ||
            url.password
          )
            throw new Error("Fixture origin must be loopback");
          const session = Electron.session.fromPartition("native-qa-fixture");
          const errors: string[] = [];
          const shortcut = "CommandOrControl+Alt+Shift+F10";
          if (Electron.globalShortcut.isRegistered(shortcut))
            throw new Error("Fixture shortcut already registered");
          const fixture = bootCalendarForSession({
            electron: nativeElectron,
            platform: environment.platform,
            icon: trayIcon,
            trayFeed: menuBar.calendarTray,
            origin: url.origin,
            session: () => session,
            openCalendar: () => {},
            onError(failure) {
              errors.push(failure.message);
            },
            settings: { enabled: true, shortcut, upcomingMeetingMinutes: "none" },
          });
          try {
            await fixture.refresh();
            if (!Electron.globalShortcut.isRegistered(shortcut))
              throw new Error("Fixture shortcut was not registered");
          } finally {
            fixture.dispose();
          }
          if (errors.length) throw new Error("Calendar fixture reported an error");
          if (Electron.globalShortcut.isRegistered(shortcut))
            throw new Error("Calendar fixture shortcut was not released");
          return {
            shortcutRegistered: true,
            shortcutReleased: true,
            capabilities: fixture.capabilities,
            errors,
          };
        },
        async probe() {
          await readyInput();
          const capture = new CaptureHelperHost(captureHelper, environment.stateDir);
          try {
            const input = await voiceInput.helper.request("isReady");
            const audio = await capture.request("health.ping", {});
            return {
              input,
              audio,
              microphone: Electron.systemPreferences.getMediaAccessStatus("microphone"),
              screen: Electron.systemPreferences.getMediaAccessStatus("screen"),
              accessibility: Electron.systemPreferences.isTrustedAccessibilityClient(false),
              inputMonitoring: await voiceInput.helper.request("getInputMonitoringStatus"),
            };
          } finally {
            await capture.stop();
            voiceInput.helper.stop();
          }
        },
      },
      configurable: true,
    });
  }
  function draw() {
    if (disposed || !hostReady) return;
    menuBar.setVoiceMenu([
      { label: "Open Voice", click: () => openApp("voice", new URL(voiceOrigin)) },
      { label: voiceLocked ? `${state} (hands-free)` : state, enabled: false },
      {
        label:
          enabled && voice ? `Voice mode: ${voice.preferences().mode}` : "Voice microphone idle",
        enabled: false,
      },
      {
        label: enabled ? "Disable voice dictation" : "Enable voice dictation (hold Fn)",
        click: () => {
          void toggleVoice().catch(reportVoice);
        },
      },
      {
        label: "Paste last dictation",
        enabled: enabled && !!voice,
        click: () => {
          void voice?.pasteLast().catch(reportVoice);
        },
      },
      {
        label: "Cancel dictation",
        enabled: enabled && !!voice,
        click: () => {
          void voice?.cancel().catch(reportVoice);
        },
      },
      {
        label: "Launch at login",
        type: "checkbox",
        checked: startAtLogin,
        click: () => {
          const next = !startAtLogin;
          Electron.app.setLoginItemSettings({ openAtLogin: next });
          startAtLogin = Electron.app.getLoginItemSettings().openAtLogin;
          if (startAtLogin === next) clearStartupLoginError();
          persist();
          draw();
        },
      },
      ...(error ? [{ label: error.message.slice(0, 160), enabled: false }] : []),
    ]);
    const missing = Object.entries(captureStatuses()).some(
      ([key, status]) => key !== "calendar" && status !== "granted",
    );
    const recordingState = meeting?.recordingState() ?? { recording: false, pendingFinish: false };
    const capture = recordingState.pendingFinish
      ? "error"
      : meetingState.endsWith("starting")
        ? "starting"
        : meetingRecordingNoteId && meetingState.endsWith("recording")
          ? "recording"
          : meetingRecordingNoteId && meetingState.endsWith("stopping")
            ? "stopping"
            : meetingRecordingNoteId && meetingState.endsWith("error")
              ? "error"
              : undefined;
    menuBar.update({
      ...menuState,
      ...(capture ? { capture } : {}),
      ...(recordingState.recording ? { recording: true } : {}),
      ...(recordingState.pendingFinish ? { pendingFinish: true } : {}),
      ...((menuState.phase === "ready" || menuState.phase === "disconnected") && missing
        ? { detection: "permission" as const }
        : {}),
    });
  }
  const resolveBackground = async (origin: string) => {
    const entry = routes.entryFor(origin);
    if (!entry) throw new Error("Unknown native app");
    const scope = await resolveBackgroundAppScope(bindings.scope(origin), entry.profileId, () =>
      Effect.runPromiseWith(context)(
        fs.readFileString(path.join(environment.stateDir, "environment-id")),
      ),
    );
    const raw = await Effect.runPromiseWith(context)(
      browserSessions.getSession(scope, true, "agent-native-app"),
    );
    const owned = routes.session(raw, origin);
    if (disposed) throw new Error("Native host closed");
    if (appAuthOrigin(raw) !== new URL(entry.url).origin)
      throw new Error("App session origin mismatch");
    const selected = background.get(origin);
    if (selected) return selected;
    if (origin === meetingOrigin) qaMeetingProxy?.attach(raw);
    if (fixture) await fixture.attach(owned, entry.url);
    if (disposed) {
      fixture?.detach(owned);
      throw new Error("Native host closed");
    }
    background.set(origin, owned);
    watchSession(owned, origin);
    return owned;
  };
  let resolvingBackground = false;
  const resolveMissingBackground = async () => {
    if (!bindingsReadable || resolvingBackground || disposed) return;
    resolvingBackground = true;
    let changed = false;
    try {
      for (const origin of [meetingOrigin, voiceOrigin, calendarOrigin, clipsOrigin]) {
        if (background.has(origin)) continue;
        try {
          await resolveBackground(origin);
          changed = true;
        } catch {
          // First launch waits for the backend to persist its canonical environment identity.
        }
      }
      if (!disposed && wantsCalendar && !calendar && background.has(calendarOrigin)) {
        try {
          enableCalendar();
        } catch (error) {
          // No single background surface may abort startup: a throw here reached desktop.bootstrap and the app never
          // opened (shell-ux#67). It is enabled again once its session resolves or the preference is toggled.
          report(error);
        }
      }
      if (changed && !disposed) {
        await refreshLabs();
        await menuSession?.refresh().catch(report);
      }
    } finally {
      resolvingBackground = false;
    }
  };
  const restored = new Set<string>();
  let labsEpoch = 0;
  const refreshLabs = async () => {
    const epoch = ++labsEpoch;
    let next = nativeLabsOff;
    try {
      next = await readNativeLabs(selectSession(clipsOrigin), clipsOrigin);
    } catch {
      // No signed-in Clips session yet: both features stay off.
    }
    if (disposed || epoch !== labsEpoch) return;
    const previous = labs;
    labs = next;
    menuBar.setMeetingsLab(next.meetings);
    if (hostReady && next.meetings && !previous.meetings) menuSession?.start();
    // With the lab off, the detection permission reads "denied", so a refresh revokes meeting detection.
    if (hostReady && !next.meetings && previous.meetings) void menuSession?.refresh().catch(report);
    if (next.voice && !previous.voice) restored.delete(voiceOrigin);
    if (!next.voice && previous.voice && enabled)
      await voiceControls.setEnabled(false, new AbortController().signal).catch(reportVoice);
  };
  const backgroundResolution = yield* Effect.sleep("1 second").pipe(
    Effect.andThen(Effect.promise(() => resolveMissingBackground().catch(report))),
    Effect.forever,
    Effect.forkScoped,
  );
  const stopBindings = observeAppSessions((scope, raw) => {
    const origin = bindings.origin(scope);
    if (!origin || ![meetingOrigin, voiceOrigin, calendarOrigin, clipsOrigin].includes(origin))
      return;
    if (origin === meetingOrigin) qaMeetingProxy?.attach(raw);
    const session = routes.session(raw, origin);
    const old = background.get(origin);
    if (old !== session) {
      bindingEpoch++;
      if (origin === meetingOrigin) {
        meetingHost?.invalidate();
        menuSession?.invalidate();
      }
      if (origin === voiceOrigin) {
        voiceOwner.invalidate();
        void closeVoiceSetup().catch(reportVoice);
      }
      if (origin === calendarOrigin) {
        calendar?.dispose();
        calendar = undefined;
        calendarEnabled = false;
      }
      background.set(origin, session);
      watchSession(session, origin);
      if (origin === clipsOrigin) {
        cached.delete(origin);
        cachedMain.delete(origin);
        recorder?.reconcileSession();
        void refreshLabs();
      }
    }
    void (fixture?.attach(session, routes.entryFor(origin)!.url) ?? Promise.resolve())
      .then(() => bindings.remember(scope))
      .then(() => menuSession?.refresh())
      .catch(() => report(new Error("App session could not be saved")));
  });
  const startMeetingNote = async (
    id: string,
    event?: Record<string, unknown>,
    pageCurrent: () => boolean = () => true,
    replace = false,
    verifyForeground?: () => Promise<void>,
  ) => {
    const controller = meeting;
    if (!controller) throw new Error("Meeting controls unavailable");
    if (meetingStartPending || (!replace && controller.isCaptureBusy()))
      throw new Error("Finish the current recording first");
    meetingStartPending = true;
    try {
      const epoch = bindingEpoch;
      const owned = selectSession(meetingOrigin);
      const current = () =>
        !disposed &&
        epoch === bindingEpoch &&
        background.get(meetingOrigin) === owned &&
        pageCurrent();
      if (!current()) throw new Error("Meeting session changed");
      if (!controller.isEnabled()) await enableMeeting();
      if (!current()) throw new Error("Meeting session changed");
      await controller.startRecordingNote(id, event, current, replace, verifyForeground);
    } finally {
      meetingStartPending = false;
    }
  };
  menuSession = createMeetingMenuSession({
    origin: meetingOrigin,
    session: () => selectSession(meetingOrigin),
    ...(fixture ? { newNoteTitle: "QA test menu note" } : {}),
    detection: {
      permission: async () => (labs.meetings ? "granted" : "denied"),
      enable: enableMeeting,
      revoke: async () => {
        await meeting?.revoke();
      },
      isEnabled: () => meeting?.isDetecting() ?? false,
      updateCalendar: async (events) => {
        await meeting?.updateCalendar(events);
      },
    },
    publish: (next) => {
      if (next.phase !== menuState.phase || next.detection !== menuState.detection)
        logMeeting(
          meetingTimelineLine("session.state", { phase: next.phase, detection: next.detection }),
        );
      menuState = next;
      draw();
    },
    openNote: (id) =>
      openApp("meeting-notes", new URL(`/meeting/${encodeURIComponent(id)}`, meetingOrigin)),
    joinMeeting: async (url) => {
      if (fixture) {
        await fixture.request("join");
        return;
      }
      const target = new URL(url);
      if (target.protocol !== "https:" || target.username || target.password)
        throw new Error("Meeting link unavailable");
      await Electron.shell.openExternal(target.href);
    },
    requestPermissions: async () => {
      const epoch = bindingEpoch;
      const owned = background.get(meetingOrigin);
      const current = () =>
        !disposed && epoch === bindingEpoch && background.get(meetingOrigin) === owned;
      await captureAccess.fix(current, meeting?.captureSources());
      if (owned && current()) await meetingHost?.showPermissions();
    },
    blockNewNote: blockNewMeetingNote,
    startRecordingNote: startMeetingNote,
    onError: () => report(new Error("Meeting calendar unavailable")),
  });
  const meetingPageRecordingOwner = createMeetingPageRecordingOwner({
    meetingOrigin,
    mainWindow,
    fromId: (id) => Electron.webContents.fromId(id),
    bindingEpoch: () => bindingEpoch,
    isLive: () => !disposed,
    ownsGuest: (url, origin, session) => routes.ownsGuest(url, origin, session),
    sessionFor: (session, origin) => routes.session(session, origin),
    selectSession: () => background.get(meetingOrigin),
    selectedNote,
    noteForUrl: meetingNoteId,
    isWindowVisible: (window) => window.isVisible() && !window.isMinimized(),
    isVisibleGuest: async (contents, noteId) => {
      const session = background.get(meetingOrigin);
      if (!session) return false;
      const viewed = await viewedNote(session);
      return viewed?.contents === contents && viewed.noteId === noteId;
    },
  });
  const meetingRecording = createMeetingPageRecording<DesktopIpcInvokeEvent>({
    authorize: (event, noteId, command) =>
      command === "start-calendar"
        ? meetingPageRecordingOwner.authorizeCalendar(event, noteId)
        : meetingPageRecordingOwner.authorize(event, noteId),
    start: (id, current) => startMeetingNote(id, undefined, current),
    startCalendar: async (id, current, sender) => {
      if (meeting?.hasStoppedCapture(id)) {
        logMeeting(
          "meetings: ignored an automatic calendar start for a note whose capture already stopped",
        );
        return;
      }
      await startMeetingNote(id, undefined, current, false, async () => {
        await meetingPageRecordingOwner.authorizeCalendar(sender, id);
      });
    },
    replace: (id, current) => startMeetingNote(id, undefined, current, true),
    finish: async (id, current) => {
      if (!meeting) throw new Error("Meeting controls unavailable");
      await meeting.finishRecordingNote(id, current);
    },
    captureSnapshot: async (id) => meeting?.captureSnapshot(id),
    requestOffRecord: async (id, expectedClientRecordingId, current) => {
      if (!meeting) throw new Error("Meeting controls unavailable");
      await meeting.requestOffRecord(id, expectedClientRecordingId, current);
    },
    offRecordNotice: async (id) => meeting?.offRecordNotice(id),
    actOnOffRecord: async (action, id, noticeId, current) => {
      await meeting?.actOnOffRecord(action, id, noticeId, current);
    },
    inactivityOutcome: async (id) => meeting?.inactivityOutcome(id),
    actOnInactivityOutcome: async (action, id, outcomeId, current) => {
      await meeting?.actOnInactivityOutcome(action, id, outcomeId, current);
    },
    snapshot: () => ({
      state: meetingState.replace(/^Meeting /, ""),
      noteId: meetingRecordingNoteId,
    }),
  });
  const meetingSystemResumed = () => {
    const session = background.get(meetingOrigin);
    if (!session) return;
    void viewedNote(session)
      .then((visible) => {
        if (visible && !visible.contents.isDestroyed())
          visible.contents.send(Channels.MEETING_SYSTEM_RESUME_CHANNEL);
      })
      .catch(report);
  };
  const stopMeetingWindowFocus = observeMeetingWindowFocus(Electron.app, mainWindow, (focused) => {
    try {
      meeting?.setAppFocused(focused);
      if (focused) {
        void meeting?.recheckViewedReminder().catch(report);
        void refreshLabs();
      }
    } catch (failure) {
      logMeeting(
        `main window focus -> meetings failed: ${failure instanceof Error ? failure.message : "unknown"}`,
      );
    }
  });
  Electron.powerMonitor.on("resume", meetingSystemResumed);
  hostReady = true;
  const releaseMeetingDockMenu = meeting.installDockMenu();
  void refreshLabs();
  const restoreFor = (contents: Electron.WebContents) => {
    meetingHost?.refreshOwner();
    const main = mainWindow();
    if (!disposed && main && !main.isDestroyed() && contents === main.webContents) {
      void meeting?.recheckViewedReminder().catch(report);
      return;
    }
    if (
      disposed ||
      !main ||
      main.isDestroyed() ||
      contents.isDestroyed() ||
      contents.getType() !== "webview" ||
      contents.hostWebContents !== main.webContents
    )
      return;
    let origin: string;
    try {
      origin =
        [calendarOrigin, voiceOrigin, meetingOrigin, clipsOrigin].find((candidate) =>
          routes.matches(contents.getURL(), candidate),
        ) ?? new URL(contents.getURL()).origin;
    } catch {
      return;
    }
    if (!routes.ownsGuest(contents.getURL(), origin, contents.session)) return;
    if (origin === meetingOrigin) void meeting?.recheckViewedReminder().catch(report);
    const pending = pendingPaths.get(origin);
    if (pending) {
      pendingPaths.delete(origin);
      if (contents.getURL() !== pending) void navigateAppGuest(contents, pending).catch(report);
    }
    if (restored.has(origin)) return;
    if (origin === calendarOrigin && wantsCalendar && !calendar) {
      restored.add(origin);
      try {
        enableCalendar();
      } catch (failure) {
        report(failure);
      }
    }
    if (origin === voiceOrigin && wantsVoice && labs.voice) {
      restored.add(origin);
      void voiceActivation
        .enable(async (_runtime, signal) => {
          if (disposed) throw new Error("Voice unavailable");
          if (
            Electron.systemPreferences.getMediaAccessStatus("microphone") !== "granted" ||
            !Electron.systemPreferences.isTrustedAccessibilityClient(false)
          )
            throw new Error("Enable voice after granting its system permissions");
          await readyInput();
          signal.throwIfAborted();
          if ((await voiceInput.helper.request("getInputMonitoringStatus")) !== true)
            throw new Error("Enable voice after granting Input Monitoring");
          signal.throwIfAborted();
        })
        .catch((failure) => {
          restored.delete(origin);
          report(failure);
        });
    }
  };
  const appContents = observeNativeAppContents<Electron.WebContents>({
    changed: restoreFor,
    watchesFocus(contents) {
      const main = mainWindow();
      return !!(
        !disposed &&
        main &&
        !main.isDestroyed() &&
        !contents.isDestroyed() &&
        (contents === main.webContents ||
          (contents.getType() === "webview" &&
            contents.hostWebContents === main.webContents &&
            routes.ownsGuest(contents.getURL(), meetingOrigin, contents.session)))
      );
    },
    focused: () => {
      meetingHost?.refreshOwner();
      void meeting?.recheckViewedReminder().catch(report);
    },
    beforeInput(contents, event, input) {
      const mac = environment.platform === "darwin";
      if (
        disposed ||
        input.type !== "keyDown" ||
        !input.shift ||
        input.alt ||
        input.meta !== mac ||
        input.control === mac ||
        input.key.toLowerCase() !== "n" ||
        meetingGuest() !== contents
      )
        return;
      const current = meetingPageRecordingOwner.bindGuest(contents);
      if (!current()) return;
      event.preventDefault();
      if (!input.isAutoRepeat) void newMeetingNote(undefined, current).catch(report);
    },
  });
  const created = (_event: Electron.Event, contents: Electron.WebContents) =>
    appContents.track(contents);
  Electron.app.on("web-contents-created", created);
  for (const contents of Electron.webContents.getAllWebContents())
    created({} as Electron.Event, contents);
  draw();
  const close = async () => {
    if (disposed) return;
    disposed = true;
    const closingMeeting = meeting?.dispose().catch(report);
    releaseMeetingDockMenu?.();
    Electron.powerMonitor.removeListener("resume", meetingSystemResumed);
    stopMeetingWindowFocus();
    backgroundNotes.dispose();
    routes.dispose();
    cancelVoiceActivation();
    stopBindings();
    await Effect.runPromiseWith(context)(Fiber.interrupt(backgroundResolution));
    await menuSession?.dispose();
    calendar?.dispose();
    recorder?.dispose();
    meetingHost?.dispose();
    meetingMenu.enabled = false;
    meetingMenu.visible = false;
    meetingPermissionHelper.close();
    Electron.app.removeListener("web-contents-created", created);
    appContents.dispose();
    for (const [session, listener] of watched) session.cookies.removeListener("changed", listener);
    for (const dispose of gatewayOriginDisposers.splice(0)) dispose();
    releaseMeetingWork();
    releaseQuitConfirmation();
    await Promise.allSettled([
      voiceSetupOwner?.dispose(),
      voiceOwner.dispose(),
      voiceInput.dispose(),
      closingMeeting,
      permissionHost.stop(),
      statusOverlay.dispose(),
    ]);
    menuBar.dispose();
    if (fixture) for (const session of background.values()) fixture.detach(session);
    qaMeetingProxy?.dispose();
  };
  yield* Effect.addFinalizer(() => Effect.promise(close));
  return {
    meetingRecording,
    newMeetingNote: async (title: string) => {
      if (disposed || !hostReady) throw new Error("Meeting menu unavailable");
      await newMeetingNote(title);
    },
    openRecorder: async () => {
      if (!hostReady || disposed || !recorder) throw new Error("Recorder unavailable");
      await recorder.show(menuBar.inspectItems().clips?.bounds);
    },
    menuBarPreferences: () => menuBar.preferences(),
    updateMenuBarPreferences: async (input: ReturnType<typeof menuBar.preferences>) => {
      await preferences.replace(
        encodeNativePreferences({
          voice: wantsVoice,
          calendar: wantsCalendar || input.calendar,
          reminders,
          startAtLogin,
          menuBar: input,
        }),
      );
      menuBar.setPreferences(input);
      if (input.calendar && !calendar) {
        wantsCalendar = true;
        void resolveMissingBackground().catch(report);
      }
      return menuBar.preferences();
    },
    voiceSetupCommand,
    onVoiceSetupEvent(listener: (event: DesktopVoiceSetupEvent) => void) {
      voiceSetupEvents.add(listener);
      return () => {
        voiceSetupEvents.delete(listener);
      };
    },
    voicePreferences: async () => (await voiceOwner.get()).preferences(),
    setVoiceEnabled: (value: boolean, signal: AbortSignal) =>
      voiceControls.setEnabled(value, signal),
    setLaunchAtLogin: (enabled: boolean) => {
      Electron.app.setLoginItemSettings({ openAtLogin: enabled });
      startAtLogin = Electron.app.getLoginItemSettings().openAtLogin;
      if (startAtLogin === enabled) clearStartupLoginError();
      persist();
      draw();
    },
    voiceMicrophones: async () => (await voiceOwner.get()).microphones(),
    updateVoicePreferences: async (input: unknown) => {
      const runtime = await voiceOwner.get();
      await runtime.updatePreferences(input);
      if ((await voiceOwner.get()) !== runtime) throw new Error("Voice session changed");
      draw();
      return runtime.preferences();
    },
    voiceStatus: () => {
      const voiceError = voiceStatusError(error);
      return {
        state,
        enabled,
        setupRequired: voiceSetupRequired,
        launchAtLogin: startAtLogin,
        ...(voiceError ? { error: voiceError } : {}),
      };
    },
    calendarStatus: () => permissionHost.request("calendar.read.status", {}),
    inputMonitoringStatus: async () => {
      await readyInput();
      return voiceInput.helper.request("getInputMonitoringStatus");
    },
    requestInputMonitoringAccess: async () => {
      await readyInput();
      await voiceInput.helper.request("requestInputMonitoring");
    },
    requestCalendarAccess: async () => {
      await permissionHost.request("calendar.read.requestAccess", {});
    },
  };
});
