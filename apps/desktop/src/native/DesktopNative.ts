import * as Electron from "electron";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as Channels from "../ipc/channels.ts";
import type { CalendarEvent } from "@agent-native/native/calendar";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { privateFileStorage } from "@agent-native/workspaces/host";
import { fixtureCapture } from "@agent-native/native/testing";
import { CaptureHelperHost } from "@agent-native/native/capture";
import { appAuthOrigin } from "@agent-native/shell/authPolicy";
import { createVoiceFlow, createVoiceRuntime } from "@agent-native/native/voice";
import { createMeetingDesktopHost } from "./MeetingDesktopHost.ts";
import { MacPermissionHelper } from "../permissions/MacPermissionHelper.ts";
import { watchMacSettingsWindow } from "../permissions/MacSettingsWindow.ts";
import { MAC_PERMISSION_SETTINGS_URLS } from "./MeetingPermissionStatus.ts";
import {
  readMeetingCapturePermissions,
  readMeetingPermissionStatuses,
} from "./MeetingPermissionStatus.ts";
import { createVoiceRuntimeOwner } from "./VoiceRuntimeOwner.ts";
import { createStatusOverlay } from "@agent-native/native/overlay";
import { createMeetingFlow } from "@agent-native/native/meetings";
import { bootMeetingDesktopElectron } from "@agent-native/native/meeting-desktop-electron";
import { bootCalendarForSession } from "@agent-native/native/calendar";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

const NativePreferences = Schema.fromJsonString(
  Schema.Struct({
    voice: Schema.optional(Schema.Boolean),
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

export const installDesktopNative = Effect.fn("desktop.native.install")(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const args = yield* HostProcess.Arguments;
  const windowOwner = yield* ElectronWindow.ElectronWindow;
  const context = yield* Effect.context<never>();
  const mainWindow = () => Option.getOrNull(Effect.runSyncWith(context)(windowOwner.main));
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (environment.platform !== "darwin") return;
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
      voice: fields.voice === true,
      calendar: fields.calendar === true,
      reminders: fields.reminders === true,
      startAtLogin: fields.startAtLogin === true,
      unreadable: stored.unreadable,
    })),
    Effect.orElseSucceed(() => ({
      voice: false,
      calendar: false,
      reminders: false,
      startAtLogin: false,
      unreadable: true,
    })),
  );
  const voiceOrigin = "https://beta.voice-2.agent-native.com";
  const meetingOrigin = "https://beta.meeting-notes-2.agent-native.com";
  const calendarOrigin = "https://beta.calendar-2.agent-native.com";
  const cached = new Map<string, Electron.Session>();
  const cachedMain = new Map<string, Electron.BrowserWindow>();
  const watched = new Map<
    Electron.Session,
    (_event: Electron.Event, cookie: Electron.Cookie) => void
  >();
  let disposed = false;
  let state = "Voice disabled";
  let meetingState = "Meeting capture idle";
  let enabled = false;
  let voiceLocked = false;
  let calendarEnabled = false;
  let reminders = saved.reminders;
  let startAtLogin = Electron.app.getLoginItemSettings().openAtLogin;
  let wantsVoice = saved.voice;
  let wantsCalendar = saved.calendar;
  let meeting: ReturnType<typeof bootMeetingDesktopElectron> | undefined;
  let meetingHost: ReturnType<typeof createMeetingDesktopHost> | undefined;
  let error: string | undefined = saved.unreadable
    ? "Native preferences could not be read"
    : undefined;
  const selectSession = (origin: string): Electron.Session => {
    const main = mainWindow();
    if (!main || main.isDestroyed()) throw new Error("Desktop window unavailable");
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
              return (
                new URL(contents.getURL()).origin === origin &&
                appAuthOrigin(contents.session) === origin
              );
            } catch {
              return false;
            }
          })
          .map((contents) => contents.session),
      ),
    ];
    if (candidates.length > 1)
      throw new Error("Close the other app workspace before using native controls");
    const session =
      candidates[0] ?? (cachedMain.get(origin) === main ? cached.get(origin) : undefined);
    if (!session) throw new Error("Open this app and sign in first");
    cached.set(origin, session);
    cachedMain.set(origin, main);
    if (!watched.has(session)) {
      const changed = (_event: Electron.Event, cookie: Electron.Cookie) => {
        if (!cookie.httpOnly) return;
        if (cached.get(meetingOrigin) === session) {
          meetingHost?.invalidate();
          void meeting?.revoke().catch(report);
        }
        calendar?.logout();
      };
      session.cookies.on("changed", changed);
      watched.set(session, changed);
    }
    return session;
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
          appAuthOrigin(contents.session) === meetingOrigin,
      )
      .map((contents) => {
        try {
          const url = new URL(contents.getURL());
          return url.origin === meetingOrigin
            ? /^\/meeting\/([^/]+)\/?$/.exec(url.pathname)?.[1]
            : undefined;
        } catch {
          return undefined;
        }
      })
      .filter((id): id is string => !!id);
    if (matches.length !== 1) throw new Error("Open one meeting note before recording");
    return matches[0]!;
  };
  const icon = Electron.nativeImage
    .createFromPath(path.join(resources, "tray.png"))
    .resize({ width: 18, height: 18 });
  icon.setTemplateImage(true);
  const tray = new Electron.Tray(icon);
  const report = (failure: unknown) => {
    error = failure instanceof Error ? failure.message : "Native operation failed";
    draw();
  };
  let overlayWindow: Electron.BrowserWindow | undefined;
  const statusOverlay = createStatusOverlay({
    backgroundProof: args.includes("--agent-native-background-proof"),
    createWindow(options) {
      const area = Electron.screen.getPrimaryDisplay().workArea;
      overlayWindow = new Electron.BrowserWindow({
        ...options,
        x: Math.round(area.x + (area.width - options.width) / 2),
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
        .setVoice(value)
        .catch(() => report(new Error("Native status display unavailable")));
      if (message) error = message;
      draw();
    },
    onLockedChange(locked: boolean) {
      voiceLocked = locked;
      draw();
    },
  };
  // This helper-only flow never enables capture; it serves permission probes.
  const voiceInput = createVoiceFlow({ ...voiceOptions, preRoll: false });
  let voice: Awaited<ReturnType<typeof createVoiceRuntime>> | undefined;
  const voiceOwner = createVoiceRuntimeOwner({
    origin: voiceOrigin,
    session: () => selectSession(voiceOrigin),
    create: (scope, session) =>
      createVoiceRuntime({
        ...voiceOptions,
        session: () => {
          const current = selectSession(voiceOrigin);
          if (current !== session) throw new Error("Voice session changed");
          return current;
        },
        scope,
        localHelper: path.join(resources, "local-voice-helper"),
        onModelProgress(_model, progress) {
          state = `Voice model ${progress}`;
          draw();
        },
      }),
    onInvalidated() {
      voice = undefined;
      enabled = false;
      voiceLocked = false;
      state = "Voice session changed";
      draw();
    },
  });
  let calendar: ReturnType<typeof bootCalendarForSession> | undefined;
  const calendarIcon = path.join(environment.stateDir, "native-calendar-tray.png");
  yield* fs.makeDirectory(environment.stateDir, { recursive: true, mode: 0o700 });
  yield* fs.writeFile(calendarIcon, icon.toPNG(), { mode: 0o600 });
  const pendingPaths = new Map<string, string>();
  const openApp = (appId: "calendar" | "voice" | "meeting-notes", target: URL) => {
    const main = mainWindow();
    if (!main || main.isDestroyed()) throw new Error("Desktop window unavailable");
    pendingPaths.set(target.origin, target.href);
    main.webContents.send(Channels.NATIVE_OPEN_APP_CHANNEL, appId);
    main.showInactive();
    for (const contents of Electron.webContents.getAllWebContents()) {
      if (
        !contents.isDestroyed() &&
        contents.getType() === "webview" &&
        contents.hostWebContents === main.webContents &&
        appAuthOrigin(contents.session) === target.origin
      ) {
        pendingPaths.delete(target.origin);
        void contents.loadURL(target.href).catch(report);
        return;
      }
    }
  };
  const openCalendar = (event?: CalendarEvent) => {
    const target = new URL("/home", calendarOrigin);
    if (event) {
      target.searchParams.set("date", event.startAt.slice(0, 10));
      target.searchParams.set("eventId", event.id);
    }
    openApp("calendar", target);
  };
  const openShell = (target: "chat" | "native-settings") => {
    const main = mainWindow();
    if (!main || main.isDestroyed()) throw new Error("Desktop window unavailable");
    main.webContents.send(Channels.NATIVE_OPEN_APP_CHANNEL, target);
    main.showInactive();
  };
  const meetingPermissionGranted = async () =>
    Electron.systemPreferences.getMediaAccessStatus("microphone") === "granted" &&
    Electron.systemPreferences.getMediaAccessStatus("screen") === "granted" &&
    Electron.systemPreferences.isTrustedAccessibilityClient(false);
  meeting = bootMeetingDesktopElectron({
    electron: Electron as unknown as Parameters<typeof bootMeetingDesktopElectron>[0]["electron"],
    trayIcon: calendarIcon,
    platform: environment.platform,
    executable: captureHelper,
    stateDir: environment.stateDir,
    origin: meetingOrigin,
    session: () => selectSession(meetingOrigin),
    selectedNoteId: selectedNote,
    permissionGranted: () => meetingPermissionGranted(),
    openNote: (id) => {
      const target = new URL(`/meeting/${encodeURIComponent(id)}`, meetingOrigin);
      openApp("meeting-notes", target);
    },
    openNotes: () => openApp("meeting-notes", new URL(meetingOrigin)),
    openSettings: () => openShell("native-settings"),
    openQuickChat: () => openShell("chat"),
    onError: report,
    onState(value) {
      meetingState = `Meeting ${value}`;
      void meetingHost?.setListening(value === "recording" || value === "stopping").catch(report);
      void statusOverlay
        .setMeeting(value)
        .catch(() => report(new Error("Native status display unavailable")));
      draw();
    },
    onRevoked() {
      meetingHost?.invalidate();
      meetingState = "Meeting detection disabled";
      draw();
    },
    backgroundProof: args.includes("--agent-native-background-proof"),
    ...(args.includes("--agent-native-native-fixture") ||
    args.some((arg) => arg.startsWith("--agent-native-proof-profile=qa-"))
      ? { newNoteTitle: "QA test meeting desktop-r1" }
      : {}),
  });
  const persist = () => {
    void preferences
      .replace(
        encodeNativePreferences({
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
      electron: Electron,
      platform: environment.platform,
      icon: calendarIcon,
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
        appAuthOrigin(contents.session) !== meetingOrigin
      )
        return false;
      try {
        return new URL(contents.getURL()).origin === meetingOrigin;
      } catch {
        return false;
      }
    });
    return guests.length === 1 ? guests[0] : undefined;
  };
  meetingHost = createMeetingDesktopHost({
    electron: Electron,
    platform: environment.platform,
    backgroundProof: args.includes("--agent-native-background-proof"),
    owner: () => {
      const guest = meetingGuest();
      if (!guest) return undefined;
      // Registers the cookie watcher before any account-bound surface exists.
      try {
        if (selectSession(meetingOrigin) !== guest.session) return undefined;
      } catch {
        return undefined;
      }
      const parent = mainWindow();
      return {
        contents: guest,
        key: guest.getURL(),
        scope: guest.session,
        ...(parent ? { parent } : {}),
      };
    },
    capturePermissions: () => readMeetingCapturePermissions(Electron.systemPreferences),
    permissions: () =>
      readMeetingPermissionStatuses(Electron.systemPreferences, () =>
        permissionHost.request("calendar.read.status", {}),
      ),
    async openPermissionSettings(kind, isCurrent) {
      if (!isCurrent()) return;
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
    onRevoked: () => {
      meetingPermissionHelper.close();
      void meeting?.revoke().catch(report);
    },
    onError: report,
  });
  const enableMeeting = async () => {
    if (!meeting) throw new Error("Meeting controls unavailable");
    if (!(await meetingPermissionGranted())) {
      await meetingHost!.showPermissions();
      throw new Error("Allow meeting access before enabling detection");
    }
    await meetingHost!.observe();
    await meeting.enable();
  };
  const newMeetingNote = async () => {
    if (!meeting?.isEnabled()) await enableMeeting();
    await meeting?.newNote();
  };
  const applicationMenu = Electron.Menu.getApplicationMenu();
  const meetingMenu = new Electron.MenuItem({
    id: "agent-native-meeting-controls",
    label: "Meeting Notes",
    submenu: [
      {
        label: "New note",
        accelerator: "CommandOrControl+Shift+N",
        click: () => {
          if (!disposed) void newMeetingNote().catch(report);
        },
      },
      {
        label: "Meeting access",
        click: () => {
          if (!disposed) void meetingHost?.showPermissions().catch(report);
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
  const startMeeting = async () => {
    selectSession(meetingOrigin);
    if (!meeting) throw new Error("Meeting controls unavailable");
    if (!meeting.isEnabled()) await enableMeeting();
    await meeting.startRecording();
  };
  const enableVoice = async () => {
    if (enabled) {
      voiceOwner.invalidate();
      voice = undefined;
      enabled = false;
      wantsVoice = false;
      persist();
      draw();
      return;
    }
    const runtime = await voiceOwner.get();
    voice = runtime;
    if (
      Electron.systemPreferences.getMediaAccessStatus("microphone") !== "granted" &&
      !(await Electron.systemPreferences.askForMediaAccess("microphone"))
    )
      throw new Error("Allow microphone access in System Settings");
    await readyInput();
    if (!Electron.systemPreferences.isTrustedAccessibilityClient(false))
      await voiceInput.helper.request("requestAccessibility");
    if ((await voiceInput.helper.request("getInputMonitoringStatus")) !== true)
      await voiceInput.helper.request("requestInputMonitoring");
    await runtime.enable();
    if (voice !== runtime) throw new Error("Voice session changed");
    enabled = true;
    wantsVoice = true;
    persist();
    error = undefined;
    draw();
  };
  let voiceSetup: Promise<void> | undefined;
  const toggleVoice = () => {
    if (voiceSetup) return voiceSetup;
    const pending = enableVoice();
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
        testOpenApp(appId: string) {
          if (appId === "calendar") openCalendar();
          else if (appId === "voice") openApp("voice", new URL(voiceOrigin));
          else if (appId === "meeting-notes") openApp("meeting-notes", new URL(meetingOrigin));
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
            electron: Electron,
            platform: environment.platform,
            icon: calendarIcon,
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
    if (disposed) return;
    tray.setToolTip(`${state}\n${meetingState}`);
    tray.setContextMenu(
      Electron.Menu.buildFromTemplate([
        { label: "Open Voice", click: () => openApp("voice", new URL(voiceOrigin)) },
        {
          label: "Open Meeting Notes",
          click: () => openApp("meeting-notes", new URL(meetingOrigin)),
        },
        { label: voiceLocked ? `${state} (hands-free)` : state, enabled: false },
        {
          label:
            enabled && voice
              ? `Voice mode: ${voice.preferences().mode} (microphone stays warm)`
              : "Voice microphone idle",
          enabled: false,
        },
        {
          label: enabled ? "Disable voice dictation" : "Enable voice dictation (hold Fn)",
          click: () => {
            void toggleVoice().catch(report);
          },
        },
        {
          label: "Paste last dictation",
          enabled: enabled && !!voice,
          click: () => {
            if (voice) void voice.pasteLast().catch(report);
          },
        },
        {
          label: "Cancel dictation",
          enabled: enabled && !!voice,
          click: () => {
            if (voice) void voice.cancel().catch(report);
          },
        },
        { label: meetingState, enabled: false },
        {
          label: "Meeting access",
          click: () => {
            void meetingHost?.showPermissions().catch(report);
          },
        },
        {
          label: "New meeting note",
          click: () => {
            void newMeetingNote().catch(report);
          },
        },
        {
          label: "Preview current meeting note",
          click: () => {
            try {
              selectedNote();
              const main = mainWindow();
              if (!main) throw new Error("Desktop window unavailable");
              void meetingHost?.showPreview(main.getBounds()).catch(report);
            } catch (failure) {
              report(failure);
            }
          },
        },
        {
          label: meeting?.isEnabled() ? "Disable meeting detection" : "Enable meeting detection",
          click: () => {
            if (meeting)
              void (meeting.isEnabled() ? meeting.revoke() : enableMeeting())
                .then(draw)
                .catch(report);
          },
        },
        {
          label: "Start new note recording",
          click: () => {
            void startMeeting().catch(report);
          },
        },
        {
          label: "Stop meeting recording",
          click: () => {
            if (meeting) void meeting.finish().catch(report);
          },
        },
        {
          label: calendarEnabled ? "Disable Calendar tray" : "Enable Calendar tray",
          click: () => {
            try {
              enableCalendar();
            } catch (failure) {
              report(failure);
            }
          },
        },
        {
          label: "Upcoming event reminders",
          type: "checkbox",
          checked: reminders,
          enabled: calendarEnabled,
          click: () => {
            reminders = !reminders;
            persist();
            calendar?.updateSettings({ upcomingMeetingMinutes: reminders ? 1 : "none" });
            draw();
          },
        },
        {
          label: "Launch at login",
          type: "checkbox",
          checked: startAtLogin,
          click: () => {
            const next = !startAtLogin;
            Electron.app.setLoginItemSettings({ openAtLogin: next });
            if (Electron.app.getLoginItemSettings().openAtLogin !== next) {
              report(new Error("Launch at login was not accepted"));
              return;
            }
            startAtLogin = next;
            persist();
            draw();
          },
        },
        ...(error ? [{ label: error.slice(0, 160), enabled: false }] : []),
      ]),
    );
  }
  const restored = new Set<string>();
  const restoreFor = (contents: Electron.WebContents) => {
    meetingHost?.refreshOwner();
    const main = mainWindow();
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
      origin = new URL(contents.getURL()).origin;
    } catch {
      return;
    }
    const pending = pendingPaths.get(origin);
    if (pending && appAuthOrigin(contents.session) === origin) {
      pendingPaths.delete(origin);
      if (contents.getURL() !== pending) void contents.loadURL(pending).catch(report);
    }
    if (restored.has(origin)) return;
    if (origin === calendarOrigin && wantsCalendar) {
      restored.add(origin);
      try {
        enableCalendar();
      } catch (failure) {
        report(failure);
      }
    }
    if (origin === voiceOrigin && wantsVoice) {
      restored.add(origin);
      if (
        Electron.systemPreferences.getMediaAccessStatus("microphone") !== "granted" ||
        !Electron.systemPreferences.isTrustedAccessibilityClient(false)
      ) {
        report(new Error("Enable voice after granting its system permissions"));
        return;
      }
      void readyInput()
        .then(async () => {
          if (disposed) return;
          if ((await voiceInput.helper.request("getInputMonitoringStatus")) !== true)
            throw new Error("Enable voice after granting Input Monitoring");
          const runtime = await voiceOwner.get();
          voice = runtime;
          await runtime.enable();
          if (voice !== runtime) throw new Error("Voice session changed");
          enabled = true;
          draw();
        })
        .catch(report);
    }
  };
  const restoredListeners = new Map<Electron.WebContents, () => void>();
  const created = (_event: Electron.Event, contents: Electron.WebContents) => {
    if (restoredListeners.has(contents)) return;
    const listener = () => restoreFor(contents);
    restoredListeners.set(contents, listener);
    contents.on("did-finish-load", listener);
    contents.on("did-navigate-in-page", listener);
    contents.on("destroyed", listener);
  };
  Electron.app.on("web-contents-created", created);
  for (const contents of Electron.webContents.getAllWebContents())
    created({} as Electron.Event, contents);
  draw();
  const close = async () => {
    if (disposed) return;
    disposed = true;
    calendar?.dispose();
    meetingHost?.dispose();
    meetingMenu.enabled = false;
    meetingMenu.visible = false;
    meetingPermissionHelper.close();
    Electron.app.removeListener("web-contents-created", created);
    for (const [contents, listener] of restoredListeners) {
      contents.removeListener("did-finish-load", listener);
      contents.removeListener("did-navigate-in-page", listener);
      contents.removeListener("destroyed", listener);
    }
    restoredListeners.clear();
    for (const [session, listener] of watched) session.cookies.removeListener("changed", listener);
    await Promise.allSettled([
      voiceOwner.dispose(),
      voiceInput.dispose(),
      meeting?.dispose(),
      permissionHost.stop(),
      statusOverlay.dispose(),
    ]);
    tray.destroy();
  };
  yield* Effect.addFinalizer(() => Effect.promise(close));
  return {
    voicePreferences: async () => (await voiceOwner.get()).preferences(),
    updateVoicePreferences: async (input: unknown) => {
      const runtime = await voiceOwner.get();
      await runtime.updatePreferences(input);
      if ((await voiceOwner.get()) !== runtime) throw new Error("Voice session changed");
      draw();
      return runtime.preferences();
    },
    voiceStatus: () => ({ state, enabled, ...(error ? { error } : {}) }),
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
