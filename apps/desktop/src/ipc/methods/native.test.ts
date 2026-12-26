import * as Effect from "effect/Effect";
import { it as effectIt } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, vi } from "vite-plus/test";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as Channels from "../channels.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as MacPermissions from "../../permissions/MacPermissions.ts";
import type { MeetingPageRecordingSnapshot } from "../../native/MeetingPageRecording.ts";
import { installNativeIpc, type TrustedNativeRegistry } from "./native.ts";

const electron = vi.hoisted(() => ({
  openExternal: vi.fn(async (_url: string) => {}),
  getMediaAccessStatus: vi.fn((_media: string) => "granted"),
}));
vi.mock("electron", () => ({
  shell: { openExternal: electron.openExternal },
  systemPreferences: {
    getMediaAccessStatus: electron.getMediaAccessStatus,
    isTrustedAccessibilityClient: () => false,
  },
}));

const frame = {} as Electron.WebFrameMain;
const otherFrame = {} as Electron.WebFrameMain;
const window = {
  isDestroyed: () => false,
  webContents: {
    id: 7,
    mainFrame: frame,
    once: vi.fn(),
    removeListener: vi.fn(),
    isDestroyed: () => false,
    send: vi.fn(),
  },
} as unknown as Electron.BrowserWindow;
const valid = { sender: { id: 7 }, senderFrame: frame };

function withIpc(
  registry: TrustedNativeRegistry | undefined,
  run: (
    invoke: (
      channel: string,
      event: DesktopIpc.DesktopIpcInvokeEvent,
      raw?: unknown,
    ) => Promise<unknown>,
  ) => Promise<void>,
  native?: Parameters<typeof installNativeIpc>[1],
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const listeners = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
      const ipc = DesktopIpc.make(
        {
          removeHandler: (channel) => {
            listeners.delete(channel);
          },
          handle: (channel, listener) => {
            listeners.set(channel, listener);
          },
          removeAllListeners: () => {},
          on: () => {},
        },
        // The handlers under test check their own sender.
        () => Effect.succeed(true),
      );
      yield* installNativeIpc(registry, native).pipe(
        Effect.provideService(DesktopIpc.DesktopIpc, ipc),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(ElectronWindow.ElectronWindow, {
          main: Effect.succeedSome(window),
        } as ElectronWindow.ElectronWindow["Service"]),
        Effect.provideService(MacPermissions.MacPermissions, { showHelper: () => Effect.void }),
      );
      yield* Effect.promise(() =>
        run(async (channel, event, raw) => listeners.get(channel)!(event, raw)),
      );
    }),
  );
}

describe("native IPC", () => {
  effectIt.effect(
    "routes note-page recording to the native helper without a browser capture",
    () => {
      const meetingRecording = vi.fn(async (): Promise<MeetingPageRecordingSnapshot> => ({
        state: "recording",
        active: true,
      }));
      return withIpc(
        undefined,
        async (invoke) => {
          await expect(
            invoke("desktop:meeting-page-recording", valid, {
              command: "start",
              noteId: "qa-note",
            }),
          ).resolves.toEqual({ state: "recording", active: true });
          expect(meetingRecording).toHaveBeenCalledOnce();
          await expect(
            invoke("desktop:meeting-page-recording", valid, {
              command: "replace",
              noteId: "other-note",
            }),
          ).resolves.toEqual({ state: "recording", active: true });
          expect(meetingRecording).toHaveBeenLastCalledWith(
            { command: "replace", noteId: "other-note" },
            valid,
          );
          await expect(
            invoke("desktop:meeting-page-recording", valid, {
              command: "start-calendar",
              noteId: "qa-note",
            }),
          ).resolves.toEqual({ state: "recording", active: true });
          expect(meetingRecording).toHaveBeenLastCalledWith(
            { command: "start-calendar", noteId: "qa-note" },
            valid,
          );
          await expect(
            invoke("desktop:meeting-page-recording", valid, {
              command: "start",
              noteId: "",
            }),
          ).rejects.toThrow();
          expect(meetingRecording).toHaveBeenCalledTimes(3);

          const outcome = { id: "recording-1", minutes: 15 };
          meetingRecording.mockResolvedValueOnce({
            state: "ready",
            active: false,
            inactivity: outcome,
          });
          await expect(
            invoke(Channels.MEETING_PAGE_RECORDING_CHANNEL, valid, {
              command: "status",
              noteId: "qa-note",
            }),
          ).resolves.toEqual({ state: "ready", active: false, inactivity: outcome });
          const resume = { command: "inactivity-resume", noteId: "qa-note", outcomeId: outcome.id };
          await invoke(Channels.MEETING_PAGE_RECORDING_CHANNEL, valid, resume);
          expect(meetingRecording).toHaveBeenLastCalledWith(resume, valid);
          const prompt = { kind: "prompt", id: "capture-prompt", keepsAt: 30_000 } as const;
          const clientRecordingId = "recording-2";
          const offRecordRequest = {
            command: "off-record-request",
            noteId: "qa-note",
            expectedClientRecordingId: clientRecordingId,
          };
          meetingRecording.mockResolvedValueOnce({
            state: "recording",
            active: true,
            clientRecordingId,
            offRecord: prompt,
          });
          await expect(
            invoke(Channels.MEETING_PAGE_RECORDING_CHANNEL, valid, offRecordRequest),
          ).resolves.toEqual({
            state: "recording",
            active: true,
            clientRecordingId,
            offRecord: prompt,
          });
          expect(meetingRecording).toHaveBeenLastCalledWith(offRecordRequest, valid);
          const pause = {
            command: "off-record-respond",
            noteId: "qa-note",
            outcomeId: prompt.id,
            offRecordAction: "pause",
          };
          const paused = { kind: "paused", id: prompt.id, dismissed: true } as const;
          meetingRecording.mockResolvedValueOnce({
            state: "paused",
            active: false,
            offRecord: paused,
          });
          await expect(
            invoke(Channels.MEETING_PAGE_RECORDING_CHANNEL, valid, pause),
          ).resolves.toEqual({ state: "paused", active: false, offRecord: paused });
          expect(meetingRecording).toHaveBeenLastCalledWith(pause, valid);
          await expect(
            invoke(Channels.MEETING_PAGE_RECORDING_CHANNEL, valid, {
              ...pause,
              offRecordAction: "other",
            }),
          ).rejects.toThrow();
        },
        {
          meetingRecording,
          calendarStatus: async () => "granted",
          requestCalendarAccess: async () => {},
          inputMonitoringStatus: async () => "granted",
          requestInputMonitoringAccess: async () => {},
        },
      );
    },
  );
  effectIt.effect("creates a titled note only from the trusted root main frame", () => {
    const newMeetingNote = vi.fn(async (_title: string) => {});
    return withIpc(
      undefined,
      async (invoke) => {
        for (const event of [
          { sender: { id: 8 }, senderFrame: frame },
          { sender: { id: 7 }, senderFrame: otherFrame },
        ]) {
          await expect(
            invoke(Channels.NATIVE_NEW_MEETING_NOTE_CHANNEL, event, {
              title: "QA-capture-20261104 QA test",
            }),
          ).rejects.toBeDefined();
        }
        expect(newMeetingNote).not.toHaveBeenCalled();
        await expect(
          invoke(Channels.NATIVE_NEW_MEETING_NOTE_CHANNEL, valid, {
            title: "QA-capture-20261104 QA test",
          }),
        ).resolves.toBeUndefined();
        expect(newMeetingNote).toHaveBeenCalledWith("QA-capture-20261104 QA test");
        await expect(
          invoke(Channels.NATIVE_NEW_MEETING_NOTE_CHANNEL, valid, { title: "" }),
        ).rejects.toBeDefined();
        await expect(
          invoke(Channels.NATIVE_NEW_MEETING_NOTE_CHANNEL, valid, { title: `bad\nname` }),
        ).rejects.toBeDefined();
        expect(newMeetingNote).toHaveBeenCalledOnce();
      },
      {
        calendarStatus: async () => "granted",
        requestCalendarAccess: async () => {},
        inputMonitoringStatus: async () => "granted",
        requestInputMonitoringAccess: async () => {},
        newMeetingNote,
      },
    );
  });
  effectIt.effect("sets voice enable intent only for the trusted main frame", () => {
    let enabled = false;
    const setVoiceEnabled = vi.fn(async (value: boolean) => {
      enabled = value;
    });
    const preferences = {
      version: 1,
      mode: "local",
      modelId: "cohere",
      allowCloudFallback: false,
      cleanupEnabled: false,
      dictionary: [],
      language: "en",
    };
    return withIpc(
      undefined,
      async (invoke) => {
        for (const event of [
          { sender: { id: 8 }, senderFrame: frame },
          { sender: { id: 7 }, senderFrame: otherFrame },
        ]) {
          await expect(invoke("desktop:native-voice-enabled", event, true)).rejects.toBeDefined();
        }
        expect(setVoiceEnabled).not.toHaveBeenCalled();
        await expect(invoke("desktop:native-voice-enabled", valid, "true")).rejects.toBeDefined();
        expect(await invoke("desktop:native-voice-enabled", valid, true)).toMatchObject({
          status: "ok",
          enabled: true,
        });
        expect(await invoke("desktop:native-voice-enabled", valid, false)).toMatchObject({
          status: "ok",
          enabled: false,
        });
        expect(setVoiceEnabled.mock.calls.map(([value]) => value)).toEqual([true, false]);
      },
      {
        calendarStatus: async () => null,
        requestCalendarAccess: async () => {},
        inputMonitoringStatus: async () => true,
        requestInputMonitoringAccess: async () => {},
        voicePreferences: async () => preferences,
        updateVoicePreferences: async () => preferences,
        voiceStatus: () => ({ enabled, state: enabled ? "ready" : "disabled" }),
        setVoiceEnabled,
      },
    );
  });
  effectIt.effect("exposes the microphone list for the trusted frame", () => {
    const microphones = [{ id: "mic-1", name: "Built-in Microphone" }];
    return withIpc(
      undefined,
      async (invoke) => {
        await expect(
          invoke(Channels.NATIVE_VOICE_MICROPHONES_CHANNEL, {
            sender: { id: 7 },
            senderFrame: otherFrame,
          }),
        ).rejects.toBeDefined();
        expect(await invoke(Channels.NATIVE_VOICE_MICROPHONES_CHANNEL, valid, undefined)).toEqual({
          status: "ok",
          microphones,
        });
      },
      {
        calendarStatus: async () => null,
        requestCalendarAccess: async () => {},
        inputMonitoringStatus: async () => true,
        requestInputMonitoringAccess: async () => {},
        voiceMicrophones: async () => microphones,
      },
    );
  });
  describe("launch at login", () => {
    const preferences = {
      version: 1,
      mode: "local",
      modelId: "cohere",
      allowCloudFallback: false,
      cleanupEnabled: false,
      dictionary: [],
      language: "en",
    };
    const setup = () => {
      const mac = { enabled: false as boolean | undefined, refuses: false };
      const set = vi.fn((value: boolean) => {
        if (!mac.refuses) mac.enabled = value;
        return mac.enabled === value;
      });
      const native: NonNullable<Parameters<typeof installNativeIpc>[1]> = {
        calendarStatus: async () => null,
        requestCalendarAccess: async () => {},
        inputMonitoringStatus: async () => true,
        requestInputMonitoringAccess: async () => {},
        voicePreferences: async () => preferences,
        updateVoicePreferences: async () => preferences,
        voiceStatus: () => ({ enabled: true, state: "ready" }),
        loginItem: { read: () => mac.enabled, set },
      };
      return { mac, set, native };
    };

    effectIt.effect("answers older frontends with a Voice result", () => {
      const { mac, set, native } = setup();
      // Literal names: a released frontend depends on them.
      const change = "desktop:native-voice-launch-at-login";
      const read = "desktop:native-voice-preferences";
      const voice = (launchAtLogin: boolean) => ({
        status: "ok",
        preferences,
        state: "ready",
        enabled: true,
        launchAtLogin,
      });
      return withIpc(
        undefined,
        async (invoke) => {
          expect(await invoke(read, valid)).toEqual(voice(false));
          for (const raw of ["true", null])
            await expect(invoke(change, valid, raw)).rejects.toBeDefined();
          await expect(
            invoke(change, { sender: { id: 7 }, senderFrame: otherFrame }, true),
          ).rejects.toBeDefined();
          expect(set).not.toHaveBeenCalled();

          expect(await invoke(change, valid, true)).toEqual(voice(true));
          mac.enabled = false; // Changed in System Settings.
          expect(await invoke(read, valid)).toEqual(voice(false));

          mac.refuses = true;
          expect(await invoke(change, valid, true)).toEqual(voice(false));
        },
        native,
      );
    });

    effectIt.effect("reads and changes the login item without a Voice session", () => {
      const { mac, set, native } = setup();
      const channel = Channels.NATIVE_LOGIN_ITEM_CHANNEL;
      const voicePreferences = vi.fn(async () => preferences);
      return withIpc(
        undefined,
        async (invoke) => {
          expect(await invoke(channel, valid, null)).toBe(false);
          await expect(invoke(channel, valid, "true")).rejects.toBeDefined();
          await expect(
            invoke(channel, { sender: { id: 7 }, senderFrame: otherFrame }, true),
          ).rejects.toBeDefined();
          expect(set).not.toHaveBeenCalled();

          expect(await invoke(channel, valid, true)).toBe(true);
          mac.enabled = false; // Changed in System Settings.
          expect(await invoke(channel, valid, null)).toBe(false);

          mac.refuses = true;
          expect(await invoke(channel, valid, true)).toBe(false);
          mac.enabled = undefined;
          expect(await invoke(channel, valid, null)).toBeNull();
          expect(voicePreferences).not.toHaveBeenCalled();
        },
        { ...native, voicePreferences },
      );
    });
  });
  effectIt.effect("closes only host-selected workspace guests for the trusted main frame", () =>
    withIpc(undefined, async (invoke) => {
      expect(await invoke(Channels.WORKSPACE_APPS_CLOSE_CHANNEL, valid)).toBe(true);
      for (const event of [
        { sender: { id: 7 } },
        { sender: { id: 8 }, senderFrame: frame },
        { sender: { id: 7 }, senderFrame: otherFrame },
      ]) {
        await expect(invoke(Channels.WORKSPACE_APPS_CLOSE_CHANNEL, event)).rejects.toThrow();
      }
      await expect(
        invoke(Channels.WORKSPACE_APPS_CLOSE_CHANNEL, valid, { guestId: 9 }),
      ).rejects.toThrow();
      expect(await invoke(Channels.WORKSPACE_APP_CLOSE_CHANNEL, valid, 999)).toBe(false);
      for (const event of [
        { sender: { id: 7 } },
        { sender: { id: 8 }, senderFrame: frame },
        { sender: { id: 7 }, senderFrame: otherFrame },
      ])
        await expect(invoke(Channels.WORKSPACE_APP_CLOSE_CHANNEL, event, 9)).rejects.toThrow();
      for (const raw of [-1, 0, "9", { guestId: 9 }])
        await expect(invoke(Channels.WORKSPACE_APP_CLOSE_CHANNEL, valid, raw)).rejects.toThrow();
      expect(await invoke(Channels.WORKSPACE_APP_FIRST_PAINT_CHANNEL, valid, 999)).toBe(false);
      await expect(
        invoke(Channels.WORKSPACE_APP_FIRST_PAINT_CHANNEL, { sender: { id: 8 } }, 9),
      ).rejects.toThrow();
    }),
  );
  effectIt.effect("guards voice preferences by the main frame and rejects invalid inputs", () =>
    Effect.gen(function* () {
      const preferences = {
        version: 1,
        mode: "local",
        modelId: "cohere",
        allowCloudFallback: false,
        cleanupEnabled: false,
        dictionary: [],
        language: "en",
      };
      const update = vi.fn(async (value: unknown) => value);
      const menuBar = { meetings: true, clips: true, calendar: false };
      const updateMenuBar = vi.fn(async (value: typeof menuBar) => value);
      const native = {
        menuBarPreferences: () => menuBar,
        updateMenuBarPreferences: updateMenuBar,
        calendarStatus: async () => null,
        requestCalendarAccess: async () => {},
        inputMonitoringStatus: async () => null,
        requestInputMonitoringAccess: async () => {},
        voicePreferences: async () => preferences,
        updateVoicePreferences: update,
        voiceStatus: () => ({ state: "Voice disabled", enabled: false }),
      };
      yield* withIpc(
        undefined,
        async (invoke) => {
          expect(await invoke(Channels.NATIVE_MENU_BAR_GET_CHANNEL, valid)).toEqual(menuBar);
          for (const event of [
            { sender: { id: 8 }, senderFrame: frame },
            { ...valid, senderFrame: otherFrame },
          ]) {
            await expect(
              invoke(Channels.NATIVE_MENU_BAR_SET_CHANNEL, event, menuBar),
            ).rejects.toBeDefined();
            await expect(invoke(Channels.NATIVE_MENU_BAR_GET_CHANNEL, event)).rejects.toBeDefined();
          }
          await expect(
            invoke(Channels.NATIVE_MENU_BAR_SET_CHANNEL, valid, { ...menuBar, clips: "true" }),
          ).rejects.toBeDefined();
          expect(updateMenuBar).not.toHaveBeenCalled();
          expect(
            await invoke(Channels.NATIVE_MENU_BAR_SET_CHANNEL, valid, {
              ...menuBar,
              calendar: true,
            }),
          ).toEqual({ ...menuBar, calendar: true });
          expect(await invoke(Channels.NATIVE_VOICE_PREFERENCES_CHANNEL, valid)).toEqual({
            status: "ok",
            preferences,
            state: "Voice disabled",
            enabled: false,
          });
          await expect(
            invoke(
              Channels.NATIVE_VOICE_UPDATE_CHANNEL,
              { ...valid, senderFrame: otherFrame },
              preferences,
            ),
          ).rejects.toBeDefined();
          await expect(
            invoke(Channels.NATIVE_VOICE_UPDATE_CHANNEL, valid, {
              ...preferences,
              mode: "invalid",
            }),
          ).rejects.toBeDefined();
          expect(update).not.toHaveBeenCalled();
          expect(
            await invoke(Channels.NATIVE_VOICE_UPDATE_CHANNEL, valid, {
              ...preferences,
              mode: "cloud",
            }),
          ).toMatchObject({ status: "ok", preferences: { mode: "cloud" } });
        },
        native,
      );
      yield* withIpc(undefined, async (invoke) =>
        expect(await invoke(Channels.NATIVE_VOICE_PREFERENCES_CHANNEL, valid)).toEqual({
          status: "unavailable",
        }),
      );
      yield* withIpc(
        undefined,
        async (invoke) => {
          expect(await invoke(Channels.NATIVE_VOICE_PREFERENCES_CHANNEL, valid)).toEqual({
            status: "unavailable",
            unavailableReason: "runtime-unavailable",
          });
          expect(await invoke(Channels.NATIVE_VOICE_UPDATE_CHANNEL, valid, preferences)).toEqual({
            status: "unavailable",
            unavailableReason: "runtime-unavailable",
          });
        },
        {
          ...native,
          voicePreferences: async () => {
            throw new Error("No authenticated scope");
          },
          updateVoicePreferences: async () => {
            throw new Error("No authenticated scope");
          },
        },
      );
    }),
  );
  effectIt.effect(
    "classifies only exact known voice failure messages and redacts everything else",
    () => {
      const preferences = {
        version: 1,
        mode: "local",
        modelId: "cohere",
        allowCloudFallback: false,
        cleanupEnabled: false,
        dictionary: [],
        language: "en",
      };
      const base = {
        calendarStatus: async () => null,
        requestCalendarAccess: async () => {},
        inputMonitoringStatus: async () => null,
        requestInputMonitoringAccess: async () => {},
        updateVoicePreferences: async (value: unknown) => value,
        voiceStatus: () => ({ state: "Voice disabled", enabled: false }),
      };
      const known: ReadonlyArray<readonly [string, string]> = [
        ["Meeting session unavailable", "session-not-open"],
        ["Desktop window unavailable", "session-not-open"],
        ["Close the other app workspace before using native controls", "session-ambiguous"],
        ["Open this app and sign in first", "session-not-open"],
        ["Sign in to Voice first", "authentication-required"],
        ["Voice session unavailable", "session-not-open"],
        ["Open an authenticated Voice workspace first", "authentication-required"],
        ["Voice session changed", "session-changed"],
        ["Voice unavailable", "session-not-open"],
        ["Invalid voice preferences", "settings-invalid"],
        ["A workspace and account are required for voice preferences", "authentication-required"],
        ["Invalid voice setup completion", "settings-invalid"],
        ["A workspace and account are required for voice setup", "authentication-required"],
      ];
      return Effect.gen(function* () {
        for (const [message, unavailableReason] of known) {
          yield* withIpc(
            undefined,
            async (invoke) => {
              expect(await invoke(Channels.NATIVE_VOICE_PREFERENCES_CHANNEL, valid)).toEqual({
                status: "unavailable",
                unavailableReason,
              });
              expect(
                await invoke(Channels.NATIVE_VOICE_UPDATE_CHANNEL, valid, preferences),
              ).toEqual({ status: "unavailable", unavailableReason });
            },
            {
              ...base,
              voicePreferences: async () => {
                throw new Error(message);
              },
              updateVoicePreferences: async () => {
                throw new Error(message);
              },
            },
          );
        }
        const sensitive = "opaque credential marker: fixture-value";
        yield* withIpc(
          undefined,
          async (invoke) => {
            const result = await invoke(Channels.NATIVE_VOICE_PREFERENCES_CHANNEL, valid);
            expect(result).toEqual({
              status: "unavailable",
              unavailableReason: "runtime-unavailable",
            });
            expect(JSON.stringify(result)).not.toContain("credential");
            expect(JSON.stringify(result)).not.toContain("opaque");
            expect(JSON.stringify(result)).not.toContain("fixture-value");
          },
          {
            ...base,
            voicePreferences: async () => {
              throw new Error(sensitive);
            },
          },
        );
      });
    },
  );
  effectIt.effect("returns unavailable without a registry and unreadable on registry failure", () =>
    Effect.gen(function* () {
      yield* withIpc(undefined, async (invoke) =>
        expect(await invoke(Channels.NATIVE_LIST_PERMISSIONS_CHANNEL, valid)).toEqual({
          status: "unavailable",
        }),
      );
      yield* withIpc(
        {
          list: async () => {
            throw new Error("unreadable");
          },
        },
        async (invoke) =>
          expect(await invoke(Channels.NATIVE_LIST_PERMISSIONS_CHANNEL, valid)).toEqual({
            status: "unreadable",
          }),
      );
    }),
  );

  effectIt.effect("returns actual permission rows and reports failed reads", () =>
    Effect.gen(function* () {
      const registry: TrustedNativeRegistry = {
        list: async () => [
          {
            id: "app",
            name: "App",
            manifest: { uses: ["capture.audio@1", "capture.camera@1", "capture.audio@1"] },
          },
        ],
      };
      electron.getMediaAccessStatus.mockReturnValue("granted");
      yield* withIpc(registry, async (invoke) => {
        expect(await invoke(Channels.NATIVE_LIST_PERMISSIONS_CHANNEL, valid)).toEqual({
          status: "ok",
          rows: [
            {
              appId: "app",
              appName: "App",
              permission: "microphone",
              state: "granted",
            },
            {
              appId: "app",
              appName: "App",
              permission: "camera",
              state: "granted",
            },
          ],
        });
        electron.getMediaAccessStatus.mockImplementation(() => {
          throw new Error("read failed");
        });
        expect(await invoke(Channels.NATIVE_LIST_PERMISSIONS_CHANNEL, valid)).toEqual({
          status: "unreadable",
        });
      });
    }),
  );

  effectIt.effect("rejects malformed permissions and untrusted senders", () =>
    withIpc(undefined, async (invoke) => {
      await expect(
        invoke(Channels.NATIVE_PERMISSION_HELP_CHANNEL, valid, "not-a-permission"),
      ).rejects.toThrow();
      await expect(
        invoke(
          Channels.NATIVE_LIST_PERMISSIONS_CHANNEL,
          undefined as unknown as DesktopIpc.DesktopIpcInvokeEvent,
        ),
      ).rejects.toThrow();
      for (const event of [
        { sender: { id: 7 } },
        { sender: { id: 8 }, senderFrame: frame },
        { sender: { id: 9 }, senderFrame: otherFrame },
        { sender: { id: 7 }, senderFrame: otherFrame },
      ])
        await expect(invoke(Channels.NATIVE_LIST_PERMISSIONS_CHANNEL, event)).rejects.toThrow();
      await expect(
        invoke(
          Channels.NATIVE_PERMISSION_HELP_CHANNEL,
          { sender: { id: 7 }, senderFrame: otherFrame },
          "microphone",
        ),
      ).rejects.toThrow();
      await expect(
        invoke(Channels.NATIVE_OPEN_CLIPS_CHANNEL, {
          sender: { id: 7 },
          senderFrame: otherFrame,
        }),
      ).rejects.toThrow();
      expect(await invoke(Channels.NATIVE_LIST_PERMISSIONS_CHANNEL, valid)).toEqual({
        status: "unavailable",
      });
    }),
  );

  effectIt.effect("opens only the literal Clips URL and propagates opener failures", () =>
    Effect.gen(function* () {
      electron.openExternal.mockReset().mockResolvedValue(undefined);
      yield* withIpc(undefined, async (invoke) => {
        await invoke(Channels.NATIVE_OPEN_CLIPS_CHANNEL, valid);
        expect(electron.openExternal).toHaveBeenCalledExactlyOnceWith("clips://open", {
          activate: false,
        });
        electron.openExternal.mockRejectedValueOnce(new Error("open failed"));
        await expect(invoke(Channels.NATIVE_OPEN_CLIPS_CHANNEL, valid)).rejects.toThrow();
      });
    }),
  );
  effectIt.effect(
    "keeps the legacy opener when the native service has no recorder capability",
    () =>
      Effect.gen(function* () {
        electron.openExternal.mockReset().mockResolvedValue(undefined);
        yield* withIpc(
          undefined,
          async (invoke) => {
            await invoke(Channels.NATIVE_OPEN_CLIPS_CHANNEL, valid);
            expect(electron.openExternal).toHaveBeenCalledExactlyOnceWith("clips://open", {
              activate: false,
            });
          },
          {
            calendarStatus: async () => null,
            requestCalendarAccess: async () => {},
            inputMonitoringStatus: async () => null,
            requestInputMonitoringAccess: async () => {},
          },
        );
      }),
  );
  effectIt.effect("prefers the native recorder capability and never falls back after failure", () =>
    Effect.gen(function* () {
      electron.openExternal.mockReset().mockResolvedValue(undefined);
      const openRecorder = vi.fn(async () => {});
      yield* withIpc(
        undefined,
        async (invoke) => {
          await invoke(Channels.NATIVE_OPEN_CLIPS_CHANNEL, valid);
          expect(openRecorder).toHaveBeenCalledOnce();
          expect(electron.openExternal).not.toHaveBeenCalled();
          openRecorder.mockRejectedValueOnce(new Error("recorder failed"));
          await expect(invoke(Channels.NATIVE_OPEN_CLIPS_CHANNEL, valid)).rejects.toThrow();
          expect(openRecorder).toHaveBeenCalledTimes(2);
          expect(electron.openExternal).not.toHaveBeenCalled();
        },
        {
          calendarStatus: async () => null,
          requestCalendarAccess: async () => {},
          inputMonitoringStatus: async () => null,
          requestInputMonitoringAccess: async () => {},
          openRecorder,
        },
      );
    }),
  );
  effectIt.effect("denies untrusted senders before the native recorder host call", () =>
    Effect.gen(function* () {
      const openRecorder = vi.fn(async () => {});
      yield* withIpc(
        undefined,
        async (invoke) => {
          await expect(
            invoke(Channels.NATIVE_OPEN_CLIPS_CHANNEL, {
              sender: { id: 7 },
              senderFrame: otherFrame,
            }),
          ).rejects.toThrow();
          await expect(
            invoke(Channels.NATIVE_OPEN_CLIPS_CHANNEL, {
              sender: { id: 8 },
              senderFrame: frame,
            }),
          ).rejects.toThrow();
          expect(openRecorder).not.toHaveBeenCalled();
        },
        {
          calendarStatus: async () => null,
          requestCalendarAccess: async () => {},
          inputMonitoringStatus: async () => null,
          requestInputMonitoringAccess: async () => {},
          openRecorder,
        },
      );
    }),
  );
  effectIt.effect("uses the permission helper only for the trusted main frame", () =>
    Effect.gen(function* () {
      const calendar = vi.fn(async () => {});
      const input = vi.fn(async () => {});
      yield* withIpc(
        {
          list: async () => [
            {
              id: "app",
              name: "App",
              manifest: {
                uses: ["calendar.read@1", "hotkeys@1"],
                hotkeys: [{ id: "hold", default: "Fn", action: "hold" }],
              },
            },
          ],
        },
        async (invoke) => {
          expect(await invoke(Channels.NATIVE_LIST_PERMISSIONS_CHANNEL, valid)).toEqual({
            status: "ok",
            rows: [
              { appId: "app", appName: "App", permission: "input-monitoring", state: "granted" },
            ],
          });
          await expect(
            invoke(
              Channels.NATIVE_PERMISSION_HELP_CHANNEL,
              { sender: { id: 7 }, senderFrame: otherFrame },
              "input-monitoring",
            ),
          ).rejects.toThrow();
          expect(input).not.toHaveBeenCalled();
          await invoke(Channels.NATIVE_PERMISSION_HELP_CHANNEL, valid, "input-monitoring");
          await expect(
            invoke(Channels.NATIVE_PERMISSION_HELP_CHANNEL, valid, "calendar"),
          ).rejects.toThrow();
          expect(input).toHaveBeenCalledOnce();
          expect(calendar).not.toHaveBeenCalled();
        },
        {
          calendarStatus: async () => ({ status: "ok", granted: false, permission: "denied" }),
          requestCalendarAccess: calendar,
          inputMonitoringStatus: async () => true,
          requestInputMonitoringAccess: input,
        },
      );
    }),
  );
});

describe("guided voice setup IPC", () => {
  effectIt.effect(
    "keeps commands/events on the trusted main frame and aborts only its pending operation",
    () => {
      let emit:
        | ((event: import("@t3tools/contracts/ipc").DesktopVoiceSetupEvent) => void)
        | undefined;
      let started!: () => void;
      const running = new Promise<void>((resolve) => {
        started = resolve;
      });
      const setup = vi.fn(
        async (
          command: import("@t3tools/contracts/ipc").DesktopVoiceSetupCommand,
          signal: AbortSignal,
        ): Promise<import("@t3tools/contracts/ipc").DesktopVoiceSetupResult> => {
          if (command.type === "preparePractice") {
            started();
            return new Promise((resolve) =>
              signal.addEventListener(
                "abort",
                () => resolve({ status: "error", message: "cancelled" }),
                { once: true },
              ),
            );
          }
          return { status: "ok" };
        },
      );
      return withIpc(
        undefined,
        async (invoke) => {
          const foreign = { sender: { id: 7 }, senderFrame: otherFrame };
          await expect(
            invoke(Channels.NATIVE_VOICE_SETUP_CHANNEL, foreign, {
              operationId: "foreign",
              command: { type: "open" },
            }),
          ).rejects.toThrow();
          expect(setup).not.toHaveBeenCalled();
          expect(
            await invoke(Channels.NATIVE_VOICE_SETUP_CHANNEL, valid, {
              operationId: "open",
              command: { type: "open" },
            }),
          ).toEqual({ status: "ok" });
          expect(
            await invoke(Channels.NATIVE_VOICE_SETUP_CHANNEL, valid, {
              operationId: "progress",
              command: {
                type: "saveProgress",
                value: { version: 1, step: "shortcut", shortcut: "fn" },
              },
            }),
          ).toEqual({ status: "ok" });
          const calls = setup.mock.calls.length;
          await expect(
            invoke(Channels.NATIVE_VOICE_SETUP_CHANNEL, valid, {
              operationId: "forged-completion",
              command: {
                type: "saveProgress",
                value: { version: 1, step: "complete", shortcut: "fn" },
              },
            }),
          ).rejects.toThrow();
          expect(setup.mock.calls.length).toBe(calls);
          const event = { type: "key" as const, shortcut: "fn" as const, phase: "down" as const };
          emit?.(event);
          expect(window.webContents.send).toHaveBeenCalledWith(
            Channels.NATIVE_VOICE_SETUP_EVENT_CHANNEL,
            event,
          );
          const pending = invoke(Channels.NATIVE_VOICE_SETUP_CHANNEL, valid, {
            operationId: "warm",
            command: { type: "preparePractice", shortcut: "fn" },
          });
          await running;
          await expect(
            invoke(Channels.NATIVE_VOICE_SETUP_CHANNEL, foreign, { abortOperationId: "warm" }),
          ).rejects.toThrow();
          expect(
            await invoke(Channels.NATIVE_VOICE_SETUP_CHANNEL, valid, { abortOperationId: "warm" }),
          ).toEqual({ status: "ok" });
          await expect(pending).rejects.toThrow(/interrupt/i);
          await invoke(Channels.NATIVE_VOICE_SETUP_CHANNEL, valid, {
            operationId: "close",
            command: { type: "close" },
          });
          const count = vi.mocked(window.webContents.send).mock.calls.length;
          emit?.(event);
          expect(vi.mocked(window.webContents.send).mock.calls.length).toBe(count);
        },
        {
          calendarStatus: async () => null,
          requestCalendarAccess: async () => {},
          inputMonitoringStatus: async () => null,
          requestInputMonitoringAccess: async () => {},
          voiceSetupCommand: setup,
          onVoiceSetupEvent(listener) {
            emit = listener;
            return () => {
              emit = undefined;
            };
          },
        },
      );
    },
  );
});
