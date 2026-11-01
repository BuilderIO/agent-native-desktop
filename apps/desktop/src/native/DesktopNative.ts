import * as Electron from "electron";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Effect from "effect/Effect";
import { appAuthOrigin } from "@agent-native/shell/authPolicy";
import { createVoiceFlow } from "@agent-native/native/voice";
import { createMeetingFlow } from "@agent-native/native/meetings";
import { bootCalendarForSession } from "@agent-native/native/calendar";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

export const installDesktopNative = Effect.fn("desktop.native.install")(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (environment.platform !== "darwin") return;
  const resources = path.join(environment.resourcesPath, "native");
  const inputHelper = path.join(resources, "agent-native-input-helper");
  const captureHelper = path.join(resources, "agent-native-capture-helper");
  if (!(yield* fs.exists(inputHelper)) || !(yield* fs.exists(captureHelper))) return;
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
  let reminders = false;
  let error: string | undefined;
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
  const makeVoice = () =>
    createVoiceFlow({
      shortcutHelper: inputHelper,
      captureHelper,
      stateDir: environment.stateDir,
      origin: voiceOrigin,
      session: () => selectSession(voiceOrigin),
      onState(value, message) {
        state = `Voice ${value}`;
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
      if (message) error = message;
      draw();
    },
  });
  let calendar: ReturnType<typeof bootCalendarForSession> | undefined;
  const calendarIcon = path.join(environment.stateDir, "native-calendar-tray.png");
  yield* fs.makeDirectory(environment.stateDir, { recursive: true, mode: 0o700 });
  yield* fs.writeFile(calendarIcon, icon.toPNG(), { mode: 0o600 });
  const openCalendar = () => {
    for (const contents of Electron.webContents.getAllWebContents()) {
      if (
        !contents.isDestroyed() &&
        contents.getType() === "webview" &&
        appAuthOrigin(contents.session) === calendarOrigin
      ) {
        void contents.loadURL(calendarOrigin).catch(report);
        return;
      }
    }
    report(new Error("Open Calendar from the apps grid first"));
  };
  const enableCalendar = () => {
    if (calendar) {
      calendar.dispose();
      calendar = undefined;
      calendarEnabled = false;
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
    draw();
  };
  const enableVoice = async () => {
    if (enabled) {
      await voice.dispose();
      voice = makeVoice();
      enabled = false;
      draw();
      return;
    }
    selectSession(voiceOrigin);
    if (
      Electron.systemPreferences.getMediaAccessStatus("microphone") !== "granted" &&
      !(await Electron.systemPreferences.askForMediaAccess("microphone"))
    )
      throw new Error("Allow microphone access in System Settings");
    voice.helper.start();
    while (voice.helper.state !== "ready") {
      if (voice.helper.state === "unavailable") throw new Error("Voice helper unavailable");
      await new Promise<void>((resolve) => voice.helper.once("state", () => resolve()));
    }
    if (!Electron.systemPreferences.isTrustedAccessibilityClient(false))
      await voice.helper.request("requestAccessibility");
    if ((await voice.helper.request("getInputMonitoringStatus")) !== true)
      await voice.helper.request("requestInputMonitoring");
    await voice.enable();
    enabled = true;
    error = undefined;
    draw();
  };
  function draw() {
    if (disposed) return;
    tray.setToolTip(`${state}\n${meetingState}`);
    tray.setContextMenu(
      Electron.Menu.buildFromTemplate([
        { label: state, enabled: false },
        {
          label: enabled ? "Disable voice dictation" : "Enable voice dictation (hold Fn)",
          click: () => {
            void enableVoice().catch(report);
          },
        },
        { label: meetingState, enabled: false },
        {
          label: "Record the open meeting note",
          click: () => {
            void meeting.start().catch(report);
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
            calendar?.updateSettings({ upcomingMeetingMinutes: reminders ? 1 : "none" });
            draw();
          },
        },
        ...(error ? [{ label: error.slice(0, 160), enabled: false }] : []),
      ]),
    );
  }
  draw();
  const close = async () => {
    if (disposed) return;
    disposed = true;
    calendar?.dispose();
    for (const [session, listener] of watched) session.cookies.removeListener("changed", listener);
    await Promise.allSettled([voice.dispose(), meeting.dispose()]);
    tray.destroy();
  };
  yield* Effect.addFinalizer(() => Effect.promise(close));
});
