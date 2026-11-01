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
import { createVoiceFlow } from "@agent-native/native/voice";
import { createStatusOverlay } from "@agent-native/native/overlay";
import { createMeetingFlow } from "@agent-native/native/meetings";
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
  const watched = new Map<
    Electron.Session,
    (_event: Electron.Event, cookie: Electron.Cookie) => void
  >();
  let disposed = false;
  let state = "Voice disabled";
  let meetingState = "Meeting capture idle";
  let enabled = false;
  let calendarEnabled = false;
  let reminders = saved.reminders;
  let startAtLogin = Electron.app.getLoginItemSettings().openAtLogin;
  let wantsVoice = saved.voice;
  let wantsCalendar = saved.calendar;
  let error: string | undefined = saved.unreadable
    ? "Native preferences could not be read"
    : undefined;
  const selectSession = (origin: string): Electron.Session => {
    const candidates = [
      ...new Set(
        Electron.webContents
          .getAllWebContents()
          .filter((contents) => {
            if (contents.isDestroyed() || contents.getType() !== "webview") return false;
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
    const session = candidates[0] ?? cached.get(origin);
    if (!session) throw new Error("Open this app and sign in first");
    cached.set(origin, session);
    if (!watched.has(session)) {
      const changed = (_event: Electron.Event, cookie: Electron.Cookie) => {
        if (!cookie.httpOnly) return;
        void voice.cancel().catch(report);
        void meeting.cancel().catch(report);
        calendar?.logout();
      };
      session.cookies.on("changed", changed);
      watched.set(session, changed);
    }
    return session;
  };
  const selectedNote = () => {
    const matches = Electron.webContents
      .getAllWebContents()
      .filter(
        (contents) =>
          !contents.isDestroyed() &&
          contents.getType() === "webview" &&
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
  const makeVoice = () =>
    createVoiceFlow({
      shortcutHelper: inputHelper,
      captureHelper,
      stateDir: environment.stateDir,
      origin: voiceOrigin,
      session: () => selectSession(voiceOrigin),
      onState(value, message) {
        state = `Voice ${value}`;
        void statusOverlay
          .setVoice(value)
          .catch(() => report(new Error("Native status display unavailable")));
        if (message) error = message;
        draw();
      },
    });
  let voice = makeVoice();
  const meeting = createMeetingFlow({
    executable: captureHelper,
    stateDir: environment.stateDir,
    origin: meetingOrigin,
    session: () => selectSession(meetingOrigin),
    selectedNoteId: selectedNote,
    onState(value, message) {
      meetingState = `Meeting ${value}`;
      void statusOverlay
        .setMeeting(value)
        .catch(() => report(new Error("Native status display unavailable")));
      if (message) error = message;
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
  const readyInput = () => voice.helper.ready();
  const startMeeting = async () => {
    selectSession(meetingOrigin);
    if (
      Electron.systemPreferences.getMediaAccessStatus("microphone") !== "granted" &&
      !(await Electron.systemPreferences.askForMediaAccess("microphone"))
    )
      throw new Error("Allow microphone access in System Settings");
    await readyInput();
    if ((await voice.helper.request("getScreenCaptureStatus")) !== true)
      await voice.helper.request("requestScreenCapture");
    await meeting.start();
  };
  const enableVoice = async () => {
    if (enabled) {
      await voice.dispose();
      voice = makeVoice();
      enabled = false;
      wantsVoice = false;
      persist();
      draw();
      return;
    }
    selectSession(voiceOrigin);
    if (
      Electron.systemPreferences.getMediaAccessStatus("microphone") !== "granted" &&
      !(await Electron.systemPreferences.askForMediaAccess("microphone"))
    )
      throw new Error("Allow microphone access in System Settings");
    await readyInput();
    if (!Electron.systemPreferences.isTrustedAccessibilityClient(false))
      await voice.helper.request("requestAccessibility");
    if ((await voice.helper.request("getInputMonitoringStatus")) !== true)
      await voice.helper.request("requestInputMonitoring");
    await voice.enable();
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
            const input = await voice.helper.request("isReady");
            const audio = await capture.request("health.ping", {});
            return {
              input,
              audio,
              microphone: Electron.systemPreferences.getMediaAccessStatus("microphone"),
              screen: Electron.systemPreferences.getMediaAccessStatus("screen"),
              accessibility: Electron.systemPreferences.isTrustedAccessibilityClient(false),
              inputMonitoring: await voice.helper.request("getInputMonitoringStatus"),
            };
          } finally {
            await capture.stop();
            voice.helper.stop();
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
        { label: state, enabled: false },
        {
          label: enabled ? "Disable voice dictation" : "Enable voice dictation (hold Fn)",
          click: () => {
            void toggleVoice().catch(report);
          },
        },
        { label: meetingState, enabled: false },
        {
          label: "Record the open meeting note",
          click: () => {
            void startMeeting().catch(report);
          },
        },
        {
          label: "Stop meeting recording",
          click: () => {
            void meeting.stop().catch(report);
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
    if (disposed || contents.isDestroyed() || contents.getType() !== "webview") return;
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
          if ((await voice.helper.request("getInputMonitoringStatus")) !== true)
            throw new Error("Enable voice after granting Input Monitoring");
          await voice.enable();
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
  };
  Electron.app.on("web-contents-created", created);
  for (const contents of Electron.webContents.getAllWebContents())
    created({} as Electron.Event, contents);
  draw();
  const permissionHost = new CaptureHelperHost(captureHelper, environment.stateDir, {
    timeoutMs: 120000,
  });
  const close = async () => {
    if (disposed) return;
    disposed = true;
    calendar?.dispose();
    Electron.app.removeListener("web-contents-created", created);
    for (const [contents, listener] of restoredListeners)
      if (!contents.isDestroyed()) contents.removeListener("did-finish-load", listener);
    restoredListeners.clear();
    for (const [session, listener] of watched) session.cookies.removeListener("changed", listener);
    await Promise.allSettled([
      voice.dispose(),
      meeting.dispose(),
      permissionHost.stop(),
      statusOverlay.dispose(),
    ]);
    tray.destroy();
  };
  yield* Effect.addFinalizer(() => Effect.promise(close));
  return {
    calendarStatus: () => permissionHost.request("calendar.read.status", {}),
    inputMonitoringStatus: async () => {
      await readyInput();
      return voice.helper.request("getInputMonitoringStatus");
    },
    requestInputMonitoringAccess: async () => {
      await readyInput();
      await voice.helper.request("requestInputMonitoring");
    },
    requestCalendarAccess: async () => {
      await permissionHost.request("calendar.read.requestAccess", {});
    },
  };
});
