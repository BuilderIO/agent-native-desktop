import * as NodeTest from "node:test";
import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { CALL_END_GRACE_MS, createMeetingDesktop, meetingSettingsAdapter } from "./desktop.ts";
import { ChunkUploadError } from "./meeting-chunk-recording.ts";
import { MeetingChunkStore } from "./meeting-chunk-store.ts";
import { createMeetingFlow } from "./flow.ts";
import type { CaptureHelperHost } from "./host.ts";
import { defaultMeetingPreferences } from "./preferences.ts";
import type { MeetingAudioLevels } from "./audio-levels.ts";
import type { MeetingTranscriptEvent } from "./meeting-widget-transcript.ts";
import type { DetectionNotice } from "./detection.ts";
import type { RecordingOffer } from "./surfaces.ts";

const scheduledFixtureNow = Date.parse("2027-01-05T17:29:00Z");

const tick = async () => {
  for (let i = 0; i < 32; i++) await Promise.resolve();
};

NodeTest.test(
  "audio levels belong only to the active note and recording and clear on stop",
  async () => {
    let recordingId = "recording-one";
    const observed: (MeetingAudioLevels | null)[] = [];
    const f = fixture({
      testRecordingId: () => recordingId,
      onAudioLevels: (level) => observed.push(level),
    });
    const levels: MeetingAudioLevels = {
      documentId: "qa-recording",
      clientRecordingId: recordingId,
      microphone: 0.5,
      system: 0.25,
      systemEnabled: true,
      microphoneMuted: null,
      systemMuted: null,
    };
    f.emitAudioLevels(levels);
    NodeAssert.equal(observed.length, 0);
    await f.desktop.enable();
    await f.desktop.startRecording();
    observed.length = 0;
    f.emitAudioLevels({ ...levels, documentId: "other-note" });
    f.emitAudioLevels({ ...levels, clientRecordingId: "other-recording" });
    NodeAssert.equal(observed.length, 0);
    f.surfaceLevels.length = 0;
    f.emitAudioLevels(levels);
    NodeAssert.deepEqual(observed, [levels]);
    NodeAssert.deepEqual(f.surfaceLevels, [levels]);
    f.emitAudioLevelsCleared({ documentId: "qa-recording", clientRecordingId: "other-recording" });
    NodeAssert.deepEqual(observed, [levels]);
    f.emitAudioLevelsCleared({ documentId: "qa-recording", clientRecordingId: recordingId });
    NodeAssert.equal(observed.at(-1), null);
    f.emitAudioLevels(levels);
    f.flowState("stopping");
    NodeAssert.equal(observed.at(-1), null);
    const stoppingCount = observed.length;
    f.emitAudioLevels(levels);
    NodeAssert.equal(observed.length, stoppingCount);
    await f.desktop.finish();
    NodeAssert.equal(observed.at(-1), null);
    const stoppedCount = observed.length;
    f.emitAudioLevels(levels);
    NodeAssert.equal(observed.length, stoppedCount);
    recordingId = "recording-two";
    await f.desktop.startRecording();
    observed.length = 0;
    f.emitAudioLevels(levels);
    NodeAssert.equal(observed.length, 0);
    f.emitAudioLevels({ ...levels, clientRecordingId: recordingId });
    NodeAssert.equal(observed.length, 1);
    f.emitAudioLevelsCleared({ documentId: "qa-recording", clientRecordingId: "recording-one" });
    NodeAssert.equal(observed.length, 1);
    await f.desktop.revoke();
    NodeAssert.equal(observed.at(-1), null);
    const revokedCount = observed.length;
    f.emitAudioLevels({ ...levels, clientRecordingId: recordingId });
    NodeAssert.equal(observed.length, revokedCount);
    await f.desktop.dispose();
  },
);

NodeTest.test("a level observer failure cannot prevent recording or its cleanup", async () => {
  const f = fixture({
    testRecordingId: () => "recording-one",
    onAudioLevels: () => {
      throw new Error("Observer unavailable");
    },
  });
  await f.desktop.enable();
  await f.desktop.startRecording();
  f.emitAudioLevels({
    documentId: "qa-recording",
    clientRecordingId: "recording-one",
    microphone: 0,
    system: 0,
    systemEnabled: false,
    microphoneMuted: null,
    systemMuted: null,
  });
  await f.desktop.finish();
  NodeAssert.equal(f.calls.filter((call) => call === "start").length, 1);
  NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
  await f.desktop.revoke();
  await f.desktop.dispose();
});
function fixture(
  input: Partial<import("./desktop.ts").DesktopMeetingOptions> & {
    testRecordingId?: () => string;
    testOrigin?: string;
  } = {},
  productionNoticeTiming = false,
) {
  const { testRecordingId, testOrigin, ...options } = input;
  let account = "one",
    permitted = true;
  let audioLevels: ((levels: MeetingAudioLevels) => void) | undefined;
  let audioLevelsCleared:
    | ((session: { documentId: string; clientRecordingId: string }) => void)
    | undefined;
  const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    request: () => Promise<unknown>;
    stop: () => Promise<void>;
  };
  let calendarOwner = "";
  let hiddenNotices = 0;
  let visibleOffer: RecordingOffer | undefined;
  let calendarHook: (() => Promise<void>) | undefined;
  const snapshots: unknown[] = [];
  let viewHook: (() => void | Promise<void>) | undefined;
  let openHook: (() => void) | undefined;
  const views: Parameters<import("./surfaces.ts").MeetingSurfaces["update"]>[0][] = [];
  let inactivityTimeouts: { warningMs?: number; autoStopMs?: number } | undefined;
  helper.request = async (method?: string, params?: Record<string, unknown>) => {
    if (method === "meetings.detect.updateCalendar") {
      calendarOwner = String(params?.owner);
      snapshots.push(params?.meetings);
      await calendarHook?.();
    }
    return { started: true };
  };
  helper.stop = async () => {};
  const surfaceLevels: (MeetingAudioLevels | null)[] = [];
  let surfaceLevelHook: (() => void) | undefined;
  const openReveals: boolean[] = [];
  const calls: string[] = [],
    notices: string[] = [],
    completedCalls: Array<() => void> = [],
    noticeBodies: (string | undefined)[] = [],
    noticeCalendars: (boolean | undefined)[] = [],
    noticeCallTitles: (string | undefined)[] = [],
    noticeJoinApps: (string | undefined)[] = [],
    noticeJoinUrls: (string | undefined)[] = [],
    noticeDetectedApps: (string | undefined)[] = [],
    autoStartOffers: (boolean | undefined)[] = [],
    startedTitles: string[] = [],
    startedNotes: string[] = [];
  let fetchHook:
    | ((url: string, init?: RequestInit) => Response | Promise<Response> | undefined)
    | undefined;
  let permissionHook: (() => Promise<boolean>) | undefined;
  let noticeHook: (() => Promise<void>) | undefined;
  let policyHook:
    | NonNullable<import("./surfaces.ts").MeetingSurfaces["showTranscribingPolicy"]>
    | undefined;
  const session = {
    fetch: async (url: string, init?: RequestInit) => {
      const response = fetchHook?.(url, init);
      if (!response && url.endsWith("/authorize-meeting-recording"))
        return new Response(null, { status: 404 });
      return (
        response ?? Response.json({ email: "qa@example.invalid", userId: account, orgId: "org" })
      );
    },
  };
  let ownerCheck = () => true;
  let callDetectedFor: ((joinUrl: string) => boolean) | undefined;
  let surfaceCaptureBusy: ((offer?: DetectionNotice) => boolean) | undefined;
  let surfaceActions:
    | Parameters<Parameters<typeof createMeetingDesktop>[0]["createSurfaces"]>[0]["actions"]
    | undefined;
  let flowOptions: Parameters<typeof createMeetingFlow>[0] | undefined;
  let flowState: Parameters<typeof createMeetingFlow>[0]["onState"] | undefined;
  let captureSources: (() => { systemAudio: boolean }) | undefined;
  let cancelHook: (() => Promise<void>) | undefined;
  let startHook: ((startupCurrent?: () => boolean) => Promise<void>) | undefined;
  let stopHook: (() => Promise<void>) | undefined;
  let holdHook: (() => Promise<void>) | undefined;
  let releaseHook: (() => Promise<void>) | undefined;
  let chatHook: ((prompt: string) => Promise<void>) | undefined;
  const prompts: string[] = [];
  const errors: Error[] = [];
  const noticeIdentities: (DetectionNotice | undefined)[] = [];
  const noticePhases: (string | undefined)[] = [];
  const desktop = createMeetingDesktop({
    // Auth and recording lifecycle fixtures isolate timing; dedicated cases below use production defaults.
    ...(productionNoticeTiming ? {} : { callNoticeDelayMs: 0, callNoticeCooldownMs: 0 }),
    inactivityTimeouts: () => inactivityTimeouts,
    calendarNoteFor: async (id) => id,
    ...options,
    executable: "fixture",
    calendarPolling: false,
    stateDir: options.stateDir ?? "",
    origin: testOrigin ?? "http://fixture.invalid",
    session: () => session,
    selectedNoteId: () => null,
    permissionGranted: async () => (permissionHook ? permissionHook() : permitted),
    createDetectionHelper: () => helper,
    createFlow: (options) => {
      flowOptions = options;
      audioLevels = options.onAudioLevels;
      audioLevelsCleared = options.onAudioLevelsCleared;
      captureSources = options.captureSources;
      flowState = options.onState;
      if (input.createFlow) return input.createFlow(options);
      return {
        start: async () => {},
        startForNote: async (
          id,
          _expectedIdentity,
          startupCurrent = () => true,
          _requireOwner,
          verifyForeground,
        ) => {
          calls.push("start-note");
          startedNotes.push(id);
          await startHook?.(startupCurrent);
          if (!startupCurrent()) throw new Error("Meeting session changed");
          await verifyForeground?.();
          options.onRecordingNote?.(id);
          if (testRecordingId)
            options.onRecordingSession?.({ documentId: id, clientRecordingId: testRecordingId() });
          options.onState("recording");
        },
        startNew: async (title, _expectedIdentity, startupCurrent = () => true) => {
          startedTitles.push(title ?? "");
          calls.push("start");
          await startHook?.(startupCurrent);
          if (!startupCurrent()) throw new Error("Meeting session changed");
          options.onRecordingNote?.("qa-recording");
          if (testRecordingId)
            options.onRecordingSession?.({
              documentId: "qa-recording",
              clientRecordingId: testRecordingId(),
            });
          options.onState("recording");
        },
        holdOffRecord: async (id) => {
          calls.push(`hold:${id}`);
          await holdHook?.();
        },
        releaseOffRecord: async (id) => {
          calls.push(`keep:${id}`);
          await releaseHook?.();
        },
        stop: async (reason) => {
          calls.push("stop");
          if (reason) calls.push(reason);
          await stopHook?.();
          options.onState("ready", reason);
        },
        discardRecording: async () => {
          calls.push("discard-recording");
          options.onState("ready", "document_deleted");
        },
        cancel: async () => {
          calls.push("cancel");
          await cancelHook?.();
        },
        dispose: async () => {},
      };
    },
    createSurfaces: (options) => {
      ownerCheck = options.isOwnerCurrent;
      callDetectedFor = options.callDetectedFor;
      surfaceCaptureBusy = options.captureBusy;
      surfaceActions = options.actions;
      return {
        setAudioLevels: (levels) => {
          surfaceLevelHook?.();
          surfaceLevels.push(levels);
        },
        update: async (view) => {
          views.push(view);
          await viewHook?.();
        },
        showAskToRecord: async (offer) => {
          const {
            title,
            phase,
            body,
            calendar,
            callTitle,
            joinApp,
            joinUrl,
            detectedApp,
            notice,
            autoStart,
          } = offer;
          await noticeHook?.();
          notices.push(title);
          noticePhases.push(phase);
          noticeBodies.push(body);
          noticeCalendars.push(calendar);
          noticeCallTitles.push(callTitle);
          noticeJoinApps.push(joinApp);
          noticeJoinUrls.push(joinUrl);
          noticeDetectedApps.push(detectedApp);
          noticeIdentities.push(notice);
          autoStartOffers.push(autoStart);
          visibleOffer = offer;
        },
        showEndPrompt: async () => {
          notices.push("end");
        },
        showTranscribingPolicy: async (decision, signal) => policyHook?.(decision, signal) ?? false,
        showCallEnded: async (openNote) => {
          completedCalls.push(openNote);
        },
        showReminder: async () => {},
        showQuickChat: async () => {},
        showHotCorner: async () => {},
        hideNotice(_preserveConsent, expected) {
          if (expected && expected !== visibleOffer?.notice) return;
          visibleOffer = undefined;
          hiddenNotices++;
        },
        recordingStartFailed: async () => {
          calls.push("offer-retry");
        },
        revoke() {
          calls.push("revoke");
        },
        dispose() {},
        enableHotCorner() {},
        sampleCorner: async () => {},
      };
    },
    openNote: (id, choice) => {
      calls.push(`open:${id}`);
      openReveals.push(choice?.reveal !== false);
      openHook?.();
    },
    openNotes: () => {},
    openSettings: () => {},
    openQuickChat: () => {},
    submitQuickChat: async (prompt) => {
      prompts.push(prompt);
      await chatHook?.(prompt);
    },
    onError: (error) => {
      errors.push(error);
      options.onError?.(error);
    },
  });
  return {
    desktop,
    callDetectedFor: (joinUrl: string) => callDetectedFor?.(joinUrl),
    emitTranscript: (event: MeetingTranscriptEvent) => flowOptions?.onTranscript?.(event),
    emitSilence: (id: string) => flowOptions?.onSilence?.(id),
    emitRemoteSilence: (id: string) => flowOptions?.onRemoteSilence?.(id),
    emitCaptureClosed: () => flowOptions?.onCaptureClosed?.(),
    emitState: (state: Parameters<NonNullable<typeof flowOptions>["onState"]>[0]) =>
      flowOptions?.onState(state),
    emitAudioLevels: (levels: MeetingAudioLevels) => audioLevels?.(levels),
    emitAudioLevelsCleared: (session: { documentId: string; clientRecordingId: string }) =>
      audioLevelsCleared?.(session),
    captureSources: () => captureSources?.(),
    helper,
    setInactivityTimeouts: (value: typeof inactivityTimeouts) => {
      inactivityTimeouts = value;
    },
    setPolicyHook: (hook: typeof policyHook) => {
      policyHook = hook;
    },
    setFetchHook: (hook: typeof fetchHook) => {
      fetchHook = hook;
    },
    setNoticeHook: (hook: typeof noticeHook) => {
      noticeHook = hook;
    },
    setPermissionHook: (hook: typeof permissionHook) => {
      permissionHook = hook;
    },
    calls,
    surfaceLevels,
    setSurfaceLevelHook: (hook: (() => void) | undefined) => {
      surfaceLevelHook = hook;
    },
    notices,
    completedCalls,
    noticeIdentities,
    autoStartOffers,
    noticePhases,
    noticeBodies,
    noticeCalendars,
    noticeCallTitles,
    noticeJoinApps,
    noticeJoinUrls,
    noticeDetectedApps,
    openReveals,
    startedTitles,
    startedNotes,
    prompts,
    errors,
    setStopHook: (hook: typeof stopHook) => {
      stopHook = hook;
    },
    setHoldHook: (hook: typeof holdHook) => {
      holdHook = hook;
    },
    setReleaseHook: (hook: typeof releaseHook) => {
      releaseHook = hook;
    },
    setChatHook: (hook: typeof chatHook) => {
      chatHook = hook;
    },
    snapshots,
    views,
    setViewHook: (hook: typeof viewHook) => {
      viewHook = hook;
    },
    setOpenHook: (hook: () => void) => {
      openHook = hook;
    },
    ownerCheck: () => ownerCheck(),
    calendarOwner: () => calendarOwner,
    hiddenNotices: () => hiddenNotices,
    visibleOffer: () => visibleOffer?.notice,
    presentedOffer: () => visibleOffer,
    acceptOffer: () => {
      NodeAssert.ok(visibleOffer);
      return surfaceActions!.startRecording(visibleOffer);
    },
    surfaceCaptureBusy: (offer?: DetectionNotice) => surfaceCaptureBusy?.(offer),
    setCalendarHook: (hook: typeof calendarHook) => {
      calendarHook = hook;
    },
    actions: () => surfaceActions!,
    flow: () => flowOptions!,
    flowState: (state: import("./flow.ts").MeetingState) => flowState!(state),
    setStartHook: (hook: typeof startHook) => {
      startHook = hook;
    },
    setCancelHook: (hook: typeof cancelHook) => {
      cancelHook = hook;
    },
    switchAccount: () => {
      account = "two";
    },
    deny: () => {
      permitted = false;
    },
  };
}
// Retired contract from 6571b2f41: end alone cannot establish transcription completion.
// Assertions retained; source-aligned regressions below replace this behavior.
NodeTest.skip(
  "call detection asks first and matching end prompts once after explicit start",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", {
      source: "native",
      platform: "call",
      evidence: "strong",
    });
    await tick();
    NodeAssert.equal(f.calls.includes("start"), false);
    NodeAssert.equal(f.notices.length, 1);
    await f.desktop.startRecording();
    f.helper.emit("meetings.detect.ended", { source: "native", platform: "other" });
    await tick();
    NodeAssert.equal(f.notices.includes("end"), false);
    f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
    await tick();
    NodeAssert.equal(f.notices.filter((x) => x === "end").length, 1);
    await f.desktop.finish();
    NodeAssert.equal(f.calls.filter((x) => x === "stop").length, 1);
    await f.desktop.dispose();
  },
);
NodeTest.test(
  "account switch rejects stored notice and revokes surfaces without recording",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    await tick();
    f.switchAccount();
    await NodeAssert.rejects(f.desktop.startRecording(), /session changed/i);
    NodeAssert.equal(f.calls.includes("start"), false);
    NodeAssert.equal(f.ownerCheck(), false);
    await f.desktop.dispose();
  },
);
NodeTest.test("denied permission never enables detection", async () => {
  const f = fixture();
  f.deny();
  await NodeAssert.rejects(f.desktop.enable(), /permission/i);
  await f.desktop.dispose();
});

function barrier<T>() {
  let resolve!: (value: T) => void;
  let enter!: () => void;
  const entered = new Promise<void>((r) => {
    enter = r;
  });
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return {
    entered,
    resolve,
    wait: () => {
      enter();
      return promise;
    },
  };
}
const auth = (userId = "one") =>
  Response.json({ email: "qa@example.invalid", userId, orgId: "org" });

NodeTest.test("old note creation cannot open after re-enable", async () => {
  const f = fixture();
  await f.desktop.enable();
  const b = barrier<Response>();
  f.setFetchHook((url) => (url.includes("create-meeting-note") ? b.wait() : undefined));
  const work = f.desktop.newNote();
  await b.entered;
  await f.desktop.revoke();
  f.switchAccount();
  await f.desktop.enable();
  b.resolve(Response.json({ note: { id: "old" } }));
  await work.catch(() => {});
  NodeAssert.equal(f.calls.includes("open:old"), false);
  await f.desktop.dispose();
});

NodeTest.test("old start action cannot start after re-enable", async () => {
  const f = fixture();
  await f.desktop.enable();
  const b = barrier<boolean>();
  f.setPermissionHook(() => b.wait());
  const work = f.desktop.startRecording();
  await b.entered;
  f.setPermissionHook(undefined);
  await f.desktop.revoke();
  f.switchAccount();
  await f.desktop.enable();
  b.resolve(true);
  await work.catch(() => {});
  NodeAssert.equal(f.calls.includes("start"), false);
  await f.desktop.dispose();
});

NodeTest.test("stale authorization failure cannot revoke a replacement owner", async () => {
  const f = fixture();
  await f.desktop.enable();
  const b = barrier<Response>();
  let once = true;
  f.setFetchHook((url) => {
    if (once && url.includes("auth/session")) {
      once = false;
      return b.wait();
    }
  });
  const work = f.desktop.showQuickChat();
  await b.entered;
  await f.desktop.revoke();
  f.switchAccount();
  await f.desktop.enable();
  b.resolve(auth());
  await work.catch(() => {});
  NodeAssert.equal(f.ownerCheck(), true);
  await f.desktop.dispose();
});

NodeTest.test("an old call-end grace period cannot stop a replacement recording", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  await f.desktop.enable();
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
  await tick();
  await f.desktop.startRecording();
  f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
  await tick();
  await f.desktop.finish();
  await f.desktop.startRecording();
  t.mock.timers.tick(5000);
  await tick();
  NodeAssert.equal(f.notices.includes("end"), false);
  NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
  NodeAssert.equal(f.desktop.recordingState().recording, true);
  await f.desktop.dispose();
});

NodeTest.test(
  "a detected call starts on-device speech for both tracks before the recording asks for it",
  async () => {
    let opened = 0;
    const f = fixture({
      openLocalSpeech: async () => {
        opened++;
        return { send: () => {}, close: () => {} };
      },
    });
    await f.desktop.enable();
    NodeAssert.equal(opened, 0);
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    await tick();
    NodeAssert.equal(opened, 2);
    const handlers = { open() {}, message() {}, closed() {} };
    const { openLocalSpeech, transcriptionLanguage } = f.flow();
    const language = transcriptionLanguage?.();
    NodeAssert.equal(language, "en");
    await openLocalSpeech!(handlers, language);
    await openLocalSpeech!(handlers, language);
    NodeAssert.equal(opened, 2, "the recording takes the warm streams instead of opening more");
    await f.desktop.dispose();
  },
);

NodeTest.test("ended notice cannot start after its authorization was delayed", async () => {
  const f = fixture();
  await f.desktop.enable();
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
  await tick();
  const b = barrier<Response>();
  let count = 0;
  f.setFetchHook((url) => {
    if (url.includes("auth/session") && ++count === 3) return b.wait();
  });
  const work = f.acceptOffer();
  await b.entered;
  f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
  await tick();
  b.resolve(auth());
  await work.catch(() => {});
  NodeAssert.equal(f.calls.includes("start"), false);
  await f.desktop.dispose();
});

// Retired contract from 6571b2f41: end alone cannot establish transcription completion.
// Assertions retained; source-aligned regressions below replace this behavior.
NodeTest.skip("scheduled calendar end prompts for its active recording", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  await f.desktop.enable();
  const meeting = {
    id: "m",
    title: "Meeting",
    scheduled_start: "1999-12-31T23:00:00.000Z",
    scheduled_end: "2000-01-01T00:00:00.000Z",
  };
  await f.desktop.updateCalendar([meeting]);
  f.helper.emit("meetings.detect.detected", {
    source: "calendar",
    owner: f.calendarOwner(),
    meeting,
  });
  await tick();
  await f.desktop.startRecording();
  t.mock.timers.tick(1);
  await tick();
  NodeAssert.equal(f.notices.filter((notice) => notice === "end").length, 1);
  await f.desktop.dispose();
});
NodeTest.test("a calendar ask notice carries the meeting's time range body", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
  const f = fixture();
  await f.desktop.enable();
  const meeting = {
    notificationEligible: true,
    id: "range",
    title: "QA test range",
    scheduled_start: "2027-01-05T17:30:00.000Z",
    scheduled_end: "2027-01-05T18:00:00.000Z",
  };
  await f.desktop.updateCalendar([meeting]);
  f.helper.emit("meetings.detect.detected", {
    source: "calendar",
    owner: f.calendarOwner(),
    meeting,
  });
  await tick();
  NodeAssert.equal(f.notices.length, 1);
  NodeAssert.match(f.noticeBodies[0] ?? "", /\d{1,2}:\d{2}.* - .*\d{1,2}:\d{2}/);
  NodeAssert.equal(f.noticeCalendars[0], true);
  await f.desktop.dispose();
});
NodeTest.test("detected call offers name the app and use the matching heading", async () => {
  for (const [event, title, app] of [
    [{ source: "native", platform: "zoom" }, "Meeting detected", "Zoom"],
    [
      { source: "native", platform: "facetime", bundleId: "com.apple.FaceTime" },
      "Call detected",
      "FaceTime",
    ],
    [{ source: "native", platform: "whatsapp" }, "Call detected", "WhatsApp"],
    [
      { source: "native", platform: "slack", bundleId: "com.tinyspeck.slackmacgap" },
      "Huddle detected",
      "Slack",
    ],
    [
      { source: "browser", platform: "meet", browserBundleId: "com.microsoft.edgemac" },
      "Meeting detected",
      "Microsoft Edge",
    ],
  ] as const) {
    const f = fixture();
    try {
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", event);
      await tick();
      NodeAssert.deepEqual(f.notices, [title]);
      NodeAssert.deepEqual(f.noticeBodies, [app]);
      NodeAssert.deepEqual(f.noticeCalendars, [false]);
    } finally {
      await f.desktop.dispose();
    }
  }
});

// oracle-change: detector unavailability is not account revocation; healthy audio must survive.
NodeTest.test("disconnect preserves recording and permits detection retry", async () => {
  const f = fixture();
  await f.desktop.enable();
  await f.desktop.startRecording();
  f.helper.emit("disconnected");
  await tick();
  NodeAssert.equal(f.ownerCheck(), true);
  NodeAssert.equal(f.calls.includes("cancel"), false);
  NodeAssert.equal(f.calls.includes("revoke"), false);
  await f.desktop.enable();
  await f.desktop.finish();
  NodeAssert.equal(f.calls.filter((x) => x === "stop").length, 1);
  await f.desktop.dispose();
});

// oracle-change 11/4 05:30: quit previously revoked the flow, which discards the
// recording spool; a spool whose chunks never uploaded must survive for recovery.
NodeTest.test("dispose keeps the recording spool instead of discarding it", async () => {
  const f = fixture();
  await f.desktop.enable();
  await f.desktop.startRecording();
  await f.desktop.dispose();
  NodeAssert.equal(f.calls.includes("cancel"), false);
});

// Retired contract from 6571b2f41: matching call exit alone is not a finish decision.
// Assertions retained; the current case below keeps cross-source safety.
NodeTest.skip("browser and native signals on same platform do not end each other", async () => {
  const f = fixture();
  await f.desktop.enable();
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
  await tick();
  await f.desktop.startRecording();
  f.helper.emit("meetings.detect.ended", { source: "browser", platform: "zoom" });
  await tick();
  NodeAssert.equal(f.notices.includes("end"), false);
  f.helper.emit("meetings.detect.ended", { source: "native", platform: "zoom" });
  await tick();
  NodeAssert.equal(f.notices.includes("end"), true);
  await f.desktop.dispose();
});

NodeTest.test("old cleanup state is ignored and enable waits for cancellation", async () => {
  const f = fixture();
  await f.desktop.enable();
  await f.desktop.startRecording();
  const b = barrier<void>();
  f.setCancelHook(() => b.wait());
  const revoking = f.desktop.revoke();
  await b.entered;
  const enabling = f.desktop.enable();
  await tick();
  NodeAssert.equal(f.ownerCheck(), false);
  f.flowState("ready");
  b.resolve();
  await revoking;
  await enabling;
  NodeAssert.equal(f.ownerCheck(), true);
  f.setCancelHook(undefined);
  await f.desktop.dispose();
});

NodeTest.test("stored old surface action cannot create under replacement owner", async () => {
  const f = fixture();
  await f.desktop.enable();
  const old = f.actions();
  await f.desktop.revoke();
  f.switchAccount();
  await f.desktop.enable();
  old.startRecording();
  await tick();
  NodeAssert.equal(f.calls.includes("start"), false);
  await f.desktop.dispose();
});

const calendarRow = {
  notificationEligible: true,
  id: "event",
  title: "Upcoming",
  startTime: "2099-01-01T00:00:00.000Z",
  endTime: "2099-01-01T01:00:00.000Z",
};
const calendarResponse = () => Response.json({ events: [calendarRow], hasMore: false });
NodeTest.test(
  "calendar refresh forwards action rows to detection and upcoming surface",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    f.setFetchHook((url) =>
      url.includes("list-meeting-calendar-events")
        ? Promise.resolve(calendarResponse())
        : undefined,
    );
    await f.desktop.refreshCalendar();
    NodeAssert.deepEqual(f.snapshots.at(-1), [
      {
        id: "event",
        title: "Upcoming",
        scheduledStart: calendarRow.startTime,
        scheduledEnd: calendarRow.endTime,
      },
    ]);
    NodeAssert.deepEqual((f.views.at(-1) as { upcoming: unknown[] }).upcoming, [
      { id: "event", title: "Upcoming", startAt: calendarRow.startTime },
    ]);
    await f.desktop.dispose();
  },
);
NodeTest.test(
  "old calendar refresh cannot replace or clear a replacement account snapshot",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    const b = barrier<Response>();
    f.setFetchHook((url) => (url.includes("list-meeting-calendar-events") ? b.wait() : undefined));
    const old = f.desktop.refreshCalendar();
    await b.entered;
    await f.desktop.revoke();
    f.switchAccount();
    await f.desktop.enable();
    await f.desktop.updateCalendar([
      {
        notificationEligible: true,
        id: "new",
        title: "New",
        scheduledStart: "2099-01-01T00:00:00.000Z",
        scheduledEnd: "2099-01-01T01:00:00.000Z",
      },
    ]);
    b.resolve(calendarResponse());
    await old.catch(() => {});
    NodeAssert.equal((f.snapshots.at(-1) as { id: string }[])[0]?.id, "new");
    NodeAssert.equal((f.views.at(-1) as { upcoming: { id: string }[] }).upcoming[0]?.id, "new");
    await f.desktop.dispose();
  },
);
NodeTest.test(
  "stale calendar surface action cannot open a note in replacement account",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    f.setFetchHook((url) =>
      url.includes("list-meeting-calendar-events")
        ? Promise.resolve(calendarResponse())
        : undefined,
    );
    await f.desktop.refreshCalendar();
    const oldActions = f.actions();
    await f.desktop.revoke();
    f.switchAccount();
    await f.desktop.enable();
    oldActions.openMeeting("event");
    await tick();
    NodeAssert.equal(f.calls.includes("open:event"), false);
    await f.desktop.dispose();
  },
);

// Retired contract from 6571b2f41: end alone cannot establish transcription completion.
// Assertions retained; source-aligned regressions below replace this behavior.
NodeTest.skip(
  "call ending during recording startup still prompts after capture starts",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    await tick();
    const b = barrier<void>();
    f.setStartHook(() => b.wait());
    const starting = f.desktop.startRecording();
    await b.entered;
    f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
    await tick();
    b.resolve();
    await starting;
    await tick();
    NodeAssert.equal(f.notices.includes("end"), true);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "quick chat forwards exact text, rejects invalid input, and propagates provider errors",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    const submit = f.actions().submitQuickChat!;
    const prompt = "  A+B & café?  ";
    await submit(prompt);
    NodeAssert.deepEqual(f.prompts, [prompt]);
    await NodeAssert.rejects(async () => submit("   "), /invalid/i);
    await NodeAssert.rejects(async () => submit("x".repeat(4001)), /invalid/i);
    NodeAssert.equal(f.prompts.length, 1);
    f.setChatHook(async () => {
      throw new Error("provider failed");
    });
    await NodeAssert.rejects(async () => submit("valid"), /provider failed/);
    await f.desktop.dispose();
  },
);
NodeTest.test("stale surface cannot submit quick chat for replacement owner", async () => {
  const f = fixture();
  await f.desktop.enable();
  const submit = f.actions().submitQuickChat!;
  await f.desktop.revoke();
  f.switchAccount();
  await f.desktop.enable();
  await NodeAssert.rejects(async () => submit("old account"), /session changed/i);
  NodeAssert.deepEqual(f.prompts, []);
  await f.desktop.dispose();
});

NodeTest.test("failed finish exposes retry and keeps the same capture owner", async () => {
  const f = fixture();
  await f.desktop.enable();
  await f.desktop.startRecording();
  f.setStopHook(async () => {
    throw new Error("finish unavailable");
  });
  await NodeAssert.rejects(f.desktop.finish(), /finish unavailable/);
  NodeAssert.equal((f.views.at(-1) as { pendingFinish: boolean }).pendingFinish, true);
  await NodeAssert.rejects(f.desktop.startRecording(), /Retry finishing/);
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "other" });
  await tick();
  NodeAssert.equal(f.notices.length, 0);
  f.setStopHook(undefined);
  await f.desktop.finish();
  NodeAssert.equal((f.views.at(-1) as { pendingFinish: boolean }).pendingFinish, false);
  NodeAssert.equal(f.calls.filter((x) => x === "start").length, 1);
  await f.desktop.dispose();
});
NodeTest.test("failed recording start restores an unexpired ask notice", async () => {
  const f = fixture();
  await f.desktop.enable();
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
  await tick();
  f.setStartHook(async () => {
    throw new Error("start unavailable");
  });
  await f.acceptOffer();
  NodeAssert.match(f.errors.at(-1)?.message ?? "", /start unavailable/);
  NodeAssert.equal(f.notices.length, 2);
  f.setStartHook(undefined);
  await f.acceptOffer();
  await f.desktop.finish();
  await f.desktop.dispose();
});
NodeTest.test("note-page permission invalidation prevents native start", async () => {
  const f = fixture();
  await f.desktop.enable();
  const permission = Promise.withResolvers<boolean>();
  const entered = Promise.withResolvers<void>();
  f.setPermissionHook(() => {
    entered.resolve();
    return permission.promise;
  });
  let current = true;
  const starting = f.desktop.startRecordingNote("qa-note", undefined, () => current);
  await entered.promise;
  NodeAssert.equal(f.desktop.isCaptureBusy(), true);
  current = false;
  permission.resolve(true);
  await NodeAssert.rejects(starting, /session changed/);
  NodeAssert.equal(f.calls.includes("start-note"), false);
  await f.desktop.dispose();
});
NodeTest.test(
  "note-page invalidation during helper startup cleans up without publishing",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    const entered = Promise.withResolvers<() => boolean>();
    const release = Promise.withResolvers<void>();
    let published = false;
    f.setStartHook(async (startupCurrent) => {
      if (!startupCurrent) throw new Error("Missing startup guard");
      entered.resolve(startupCurrent);
      await release.promise;
      if (!startupCurrent()) throw new Error("Meeting session changed");
      published = true;
    });
    let current = true;
    const starting = f.desktop.startRecordingNote("qa-note", undefined, () => current);
    const startupCurrent = await entered.promise;
    NodeAssert.equal(startupCurrent(), true);
    current = false;
    release.resolve();
    await NodeAssert.rejects(starting, /session changed/);
    NodeAssert.equal(published, false);
    NodeAssert.equal(f.calls.filter((call) => call === "start-note").length, 1);
    await f.desktop.dispose();
  },
);
NodeTest.test("navigation after a completed note-page start does not stop recording", async () => {
  const f = fixture();
  await f.desktop.enable();
  let current = true;
  await f.desktop.startRecordingNote("qa-note", undefined, () => current);
  current = false;
  NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 0);
  await f.desktop.finish();
  NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
  await f.desktop.dispose();
});
NodeTest.test(
  "desktop calendar note startup forwards the foreground recheck to capture",
  async () => {
    const f = fixture();
    try {
      await f.desktop.enable();
      await NodeAssert.rejects(
        f.desktop.startRecordingNote("qa-note", undefined, undefined, false, async () => {
          throw new Error("Meeting note is not visible");
        }),
        /Meeting note is not visible/,
      );
      NodeAssert.deepEqual(f.startedNotes, ["qa-note"]);
      NodeAssert.equal(f.views.at(-1)?.recording, false);
    } finally {
      await f.desktop.dispose();
    }
  },
);
NodeTest.test(
  "replaces capture only on explicit owned-note intent after the old recording finishes",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    await f.desktop.startRecordingNote("old");
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    NodeAssert.deepEqual(f.calls, ["start-note"]);
    await NodeAssert.rejects(f.desktop.startRecordingNote("next"), /already recording/);
    await f.desktop.startRecordingNote("old", undefined, undefined, true);
    NodeAssert.deepEqual(f.calls, ["start-note"]);

    let role = "viewer";
    f.setFetchHook((url) =>
      url.includes("get-meeting-note") ? Response.json({ note: { id: "next" }, role }) : undefined,
    );
    await NodeAssert.rejects(
      f.desktop.startRecordingNote("next", undefined, undefined, true),
      /note unavailable/,
    );
    NodeAssert.deepEqual(f.calls, ["start-note"]);

    role = "owner";
    f.setPermissionHook(async () => false);
    await NodeAssert.rejects(
      f.desktop.startRecordingNote("next", undefined, undefined, true),
      /permission required/,
    );
    NodeAssert.deepEqual(f.calls, ["start-note"]);
    f.setPermissionHook(undefined);

    const finish = barrier<void>();
    f.setStopHook(async () => {
      await finish.wait();
      f.calls.push("finished:old");
    });
    const replacement = f.desktop.startRecordingNote("next", undefined, undefined, true);
    NodeAssert.equal(await Promise.race([finish.entered.then(() => "stop"), replacement]), "stop");
    NodeAssert.deepEqual(f.calls, ["start-note", "stop"]);
    finish.resolve(undefined);
    await replacement;
    NodeAssert.deepEqual(f.calls, ["start-note", "stop", "finished:old", "start-note"]);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "does not start a replacement after finish fails or the target page leaves",
  async () => {
    for (const failure of ["finish", "navigation"] as const) {
      const f = fixture();
      await f.desktop.enable();
      await f.desktop.startRecordingNote("old");
      f.setFetchHook((url) =>
        url.includes("get-meeting-note")
          ? Response.json({ note: { id: "next" }, role: "owner" })
          : undefined,
      );
      let pageCurrent = true;
      f.setStopHook(async () => {
        if (failure === "finish") throw new Error("Upload unavailable");
        pageCurrent = false;
      });
      await NodeAssert.rejects(
        f.desktop.startRecordingNote("next", undefined, () => pageCurrent, true),
        failure === "finish" ? /Upload unavailable/ : /session changed/,
      );
      NodeAssert.deepEqual(f.calls, ["start-note", "stop"]);
      NodeAssert.equal(f.desktop.recordingState().pendingFinish, failure === "finish");
      await f.desktop.dispose();
    }
  },
);

for (const timing of [
  "before the deadline",
  "after a successful finish",
  "after a failed finish",
]) {
  const finishFails = timing === "after a failed finish";
  NodeTest.test(
    `call end stops capture after two seconds during replacement permission that resolves ${timing}`,
    async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const f = fixture();
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
      await tick();
      await f.desktop.startRecordingNote("old");
      f.setFetchHook((url) =>
        url.includes("get-meeting-note")
          ? Response.json({ note: { id: "next" }, role: "owner" })
          : undefined,
      );
      const permission = barrier<boolean>();
      f.setPermissionHook(() => permission.wait());
      f.setStopHook(async () => {
        if (finishFails) throw new Error("Upload unavailable");
      });
      const replacing = f.desktop.startRecordingNote("next", undefined, undefined, true);
      const cancelled = NodeAssert.rejects(
        replacing,
        finishFails ? /Retry finishing the previous recording first/ : /call ended/,
      );
      await permission.entered;
      const finished = Promise.withResolvers<void>();
      f.setViewHook(() => {
        if (!f.desktop.recordingState().recording) finished.resolve();
      });
      f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
      await tick();
      t.mock.timers.tick(1999);
      if (timing === "before the deadline") {
        permission.resolve(true);
        await cancelled;
      }
      NodeAssert.deepEqual(f.calls, ["start-note"]);
      t.mock.timers.tick(1);
      NodeAssert.deepEqual(f.calls, ["start-note", "stop"]);
      await finished.promise;
      permission.resolve(true);
      await cancelled;
      NodeAssert.deepEqual(f.calls, ["start-note", "stop"]);
      NodeAssert.equal(f.desktop.recordingState().pendingFinish, finishFails);
      await f.desktop.dispose();
    },
  );
}

NodeTest.test("call end cancels a replacement whose target is still starting", async () => {
  const f = fixture();
  await f.desktop.enable();
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
  await tick();
  await f.desktop.startRecordingNote("old");
  f.setFetchHook((url) =>
    url.includes("get-meeting-note")
      ? Response.json({ note: { id: "next" }, role: "owner" })
      : undefined,
  );
  const startup = barrier<void>();
  f.setStartHook(() => startup.wait());
  const replacing = f.desktop.startRecordingNote("next", undefined, undefined, true);
  const cancelled = NodeAssert.rejects(replacing, /session changed/);
  await startup.entered;
  f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
  await tick();
  startup.resolve();
  await cancelled;
  NodeAssert.equal(f.desktop.recordingState().recording, false);
  await f.desktop.dispose();
});

NodeTest.test("a changed account cannot replace the same note", async () => {
  const f = fixture();
  await f.desktop.enable();
  await f.desktop.startRecordingNote("same");
  f.switchAccount();
  await NodeAssert.rejects(
    f.desktop.startRecordingNote("same", undefined, undefined, true),
    /session changed/,
  );
  NodeAssert.deepEqual(
    f.calls.filter((call) => call === "start-note" || call === "stop"),
    ["start-note"],
  );
  await f.desktop.dispose();
});

for (const action of ["status", "stop"]) {
  NodeTest.test(`page ${action} requires the live recording account`, async () => {
    const f = fixture();
    await f.desktop.enable();
    await f.desktop.startRecordingNote("same");
    NodeAssert.ok(await f.desktop.captureSnapshot("same"));
    NodeAssert.equal(await f.desktop.captureSnapshot("other"), undefined);
    f.switchAccount();
    await NodeAssert.rejects(
      action === "status"
        ? f.desktop.captureSnapshot("same")
        : f.desktop.finishRecordingNote("same", () => true),
      /session changed/,
    );
    NodeAssert.equal(f.calls.includes("stop"), false);
    await f.desktop.dispose();
  });
}

NodeTest.test("only identical starts share pending capture permission", async () => {
  const f = fixture();
  await f.desktop.enable();
  const permission = barrier<boolean>();
  f.setPermissionHook(() => permission.wait());
  const fresh = f.desktop.startFreshRecording();
  await permission.entered;
  const selected = NodeAssert.rejects(
    f.desktop.startRecordingNote("selected"),
    /capture operation is already in progress/,
  );
  permission.resolve(true);
  await fresh;
  await selected;
  NodeAssert.deepEqual(f.calls, ["start"]);

  await f.desktop.finish();
  const selectedPermission = barrier<boolean>();
  f.setPermissionHook(() => selectedPermission.wait());
  const first = f.desktop.startRecordingNote("fresh");
  await selectedPermission.entered;
  const duplicate = f.desktop.startRecordingNote("fresh");
  const other = NodeAssert.rejects(
    f.desktop.startRecordingNote("other"),
    /capture operation is already in progress/,
  );
  const freshConflict = NodeAssert.rejects(
    f.desktop.startFreshRecording(),
    /capture operation is already in progress/,
  );
  selectedPermission.resolve(true);
  await Promise.all([first, duplicate, other, freshConflict]);
  NodeAssert.deepEqual(f.calls, ["start", "stop", "start-note"]);
  await f.desktop.dispose();
});

NodeTest.test("new-note creation never swallows a requested stop", async () => {
  const f = fixture();
  await f.desktop.enable();
  await f.desktop.startRecording();
  const b = barrier<Response>();
  f.setFetchHook((url) => (url.includes("create-meeting-note") ? b.wait() : undefined));
  const creating = f.desktop.newNote();
  await b.entered;
  await f.desktop.finish();
  NodeAssert.equal(f.calls.filter((x) => x === "stop").length, 1);
  b.resolve(Response.json({ note: { id: "draft" } }));
  await creating;
  await f.desktop.dispose();
});

NodeTest.test(
  "a stop reaches local capture during an identity outage without revoking the owner",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    await f.desktop.startRecording();
    f.setFetchHook((url) =>
      url.includes("auth/session")
        ? Promise.resolve(new Response("unavailable", { status: 503 }))
        : undefined,
    );
    await f.desktop.finish();
    NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
    NodeAssert.equal(f.ownerCheck(), true);
    NodeAssert.equal(f.calls.includes("cancel"), false);
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    await tick();
    NodeAssert.equal(f.ownerCheck(), true);
    NodeAssert.equal(f.calls.includes("cancel"), false);
    f.setFetchHook(undefined);
    await f.desktop.enable();
    await f.desktop.finish();
    await f.desktop.dispose();
  },
);

NodeTest.test("replacement owner does not inherit an old parked operation", async () => {
  const f = fixture();
  await f.desktop.enable();
  const b = barrier<boolean>();
  f.setPermissionHook(() => b.wait());
  const old = f.desktop.startRecording();
  await b.entered;
  await f.desktop.revoke();
  f.switchAccount();
  f.setPermissionHook(undefined);
  await f.desktop.enable();
  await f.desktop.startRecording();
  NodeAssert.equal(f.calls.filter((x) => x === "start").length, 1);
  b.resolve(true);
  await NodeAssert.rejects(old, /session changed/i);
  NodeAssert.equal(f.ownerCheck(), true);
  await f.desktop.finish();
  await f.desktop.dispose();
});

NodeTest.test("QA calendar actions preserve the configured test title", async () => {
  const f = fixture({ newNoteTitle: "QA test meeting desktop-r1" });
  let title = "";
  await f.desktop.enable();
  f.setFetchHook((url, init) => {
    if (url.includes("list-meeting-calendar-events")) return Promise.resolve(calendarResponse());
    if (url.includes("create-meeting-note")) {
      title = JSON.parse(init!.body as string).title;
      return Promise.resolve(Response.json({ note: { id: "own-qa" } }));
    }
    return undefined;
  });
  await f.desktop.refreshCalendar();
  f.actions().openMeeting("event");
  await tick();
  NodeAssert.equal(title, "QA test meeting desktop-r1");
  await f.desktop.dispose();
});

NodeTest.test(
  "live recording reads its own note, retries a failed transcript and clears stale content on revoke",
  async () => {
    const f = fixture();
    let unavailable = true;
    f.setFetchHook((url) => {
      const u = new URL(url);
      if (u.pathname.endsWith("get-meeting-note")) {
        NodeAssert.equal(u.searchParams.get("id"), "qa-recording");
        return Response.json({ note: { id: "qa-recording", title: "QA test live" } });
      }
      if (u.pathname.endsWith("list-transcript-segments"))
        return unavailable
          ? new Response(null, { status: 503 })
          : Response.json({
              segments: [
                { documentId: "qa-recording", speaker: "Me", content: "QA test transcript" },
              ],
              hasMore: false,
              nextOffset: null,
            });
      return undefined;
    });
    let shown!: () => void;
    const unavailableShown = new Promise<void>((resolve) => {
      shown = resolve;
    });
    f.setViewHook(() => {
      if (f.views.at(-1)?.liveNote?.phase === "unavailable") shown();
    });
    await f.desktop.enable();
    await f.desktop.startRecording();
    await unavailableShown;
    await f.desktop.refreshLiveNote();
    NodeAssert.ok(f.views.some((v) => v.liveNote?.phase === "unavailable"));
    unavailable = false;
    await f.desktop.refreshLiveNote();
    NodeAssert.equal(f.views.at(-1)?.liveNote?.segments[0]?.content, "QA test transcript");
    const opened = new Promise<void>((resolve) => f.setOpenHook(resolve));
    f.actions().openNotes();
    await opened;
    NodeAssert.ok(f.calls.includes("open:qa-recording"));
    await f.desktop.revoke();
    const count = f.views.length;
    await f.desktop.refreshLiveNote();
    NodeAssert.equal(f.views.length, count);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "the live widget marks the first preview and drops events after switching recordings",
  async () => {
    let recordingId = "recording-one";
    const logs: string[] = [];
    const f = fixture({ testRecordingId: () => recordingId, log: (line) => logs.push(line) });
    const preview = {
      kind: "interim" as const,
      documentId: "qa-recording",
      clientRecordingId: recordingId,
      track: "microphone" as const,
      seq: 0,
      startMs: 0,
      text: "preview",
    };
    try {
      await f.desktop.enable();
      await f.desktop.startRecording();
      f.emitTranscript(preview);
      f.emitTranscript({ ...preview, startMs: 3000 });
      const marks = () => logs.filter((line) => line.includes('"event":"transcript.interim"'));
      NodeAssert.equal(marks().length, 1);
      NodeAssert.deepEqual(
        f.views.at(-1)?.liveNote?.segments.map((line) => line.interim),
        [true, true],
      );
      f.emitTranscript({ ...preview, kind: "final", segments: [{ startMs: 100, text: "saved" }] });
      NodeAssert.deepEqual(f.views.at(-1)?.liveNote?.segments, [
        { speaker: "You", source: "microphone", startMs: 100, content: "saved" },
      ]);
      await f.desktop.finish();
      recordingId = "recording-two";
      await f.desktop.startRecordingNote("next-note");
      f.emitTranscript(preview);
      NodeAssert.equal(f.views.at(-1)?.liveNote?.segments.length, 0);
      NodeAssert.equal(marks().length, 1);
      f.emitTranscript({ ...preview, documentId: "next-note", clientRecordingId: recordingId });
      NodeAssert.equal(marks().length, 2);
      NodeAssert.equal(f.views.at(-1)?.liveNote?.segments[0]?.content, "preview");
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "live timing 403 is latched only for its recording and polling still reads the note",
  async () => {
    let recordingId = "recording-one";
    const f = fixture({ testRecordingId: () => recordingId });
    const timingIds: string[] = [];
    let timingCalled!: () => void;
    const firstTiming = new Promise<void>((resolve) => (timingCalled = resolve));
    f.setFetchHook((url) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("get-meeting-note"))
        return Response.json({ note: { id: "qa-recording", title: "QA test live" } });
      if (parsed.pathname.endsWith("list-transcript-segments"))
        return Response.json({ segments: [], hasMore: false, nextOffset: null });
      if (parsed.pathname.endsWith("get-recording-transcript-timing")) {
        timingIds.push(parsed.searchParams.get("clientRecordingId") ?? "");
        timingCalled();
        return new Response(null, { status: 403 });
      }
      return undefined;
    });
    await f.desktop.enable();
    await f.desktop.startRecording();
    await firstTiming;
    await tick();
    await f.desktop.refreshLiveNote();
    NodeAssert.deepEqual(timingIds, ["recording-one"]);
    NodeAssert.equal(f.views.at(-1)?.liveNote?.phase, "ready");

    await f.desktop.finish();
    recordingId = "recording-two";
    await f.desktop.startRecording();
    await f.desktop.refreshLiveNote();
    NodeAssert.deepEqual(timingIds, ["recording-one", "recording-two"]);
    await f.desktop.dispose();
  },
);

NodeTest.test("transient and malformed timing failures preserve transcript and retry", async () => {
  const f = fixture({ testRecordingId: () => "recording-retry" });
  let timingCalls = 0;
  f.setFetchHook((url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("get-meeting-note"))
      return Response.json({ note: { id: "qa-recording", title: "QA test live" } });
    if (parsed.pathname.endsWith("list-transcript-segments"))
      return Response.json({
        segments: [{ documentId: "qa-recording", speaker: "Me", content: "Fresh transcript" }],
        hasMore: false,
        nextOffset: null,
      });
    if (parsed.pathname.endsWith("get-recording-transcript-timing")) {
      timingCalls++;
      if (timingCalls === 1) return new Response(null, { status: 503 });
      if (timingCalls === 2)
        return Response.json({
          clientRecordingId: "recording-retry",
          captureStartedAtUnixMs: 1_700_000_000_000,
          firstSystemStartMs: 250,
          firstSystemTranscriptAtUnixMs: 1_700_000_000_251,
          basis: "native-capture-start-acknowledged",
        });
      return Response.json({
        clientRecordingId: "recording-retry",
        captureStartedAtUnixMs: 1_700_000_000_000,
        firstSystemStartMs: null,
        firstSystemTranscriptAtUnixMs: null,
        basis: "native-capture-start-acknowledged",
      });
    }
    return undefined;
  });
  const published = Promise.withResolvers<void>();
  f.setViewHook(() => {
    if (f.views.at(-1)?.liveNote?.segments[0]?.content === "Fresh transcript") published.resolve();
  });
  await f.desktop.enable();
  await f.desktop.startRecording();
  await published.promise;
  NodeAssert.equal(timingCalls, 1);
  NodeAssert.equal(f.views.at(-1)?.liveNote?.phase, "ready");
  NodeAssert.equal(f.views.at(-1)?.liveNote?.segments[0]?.content, "Fresh transcript");
  NodeAssert.equal(f.views.at(-1)?.liveNote?.recordingTiming?.basis, "unknown");
  await f.desktop.refreshLiveNote();
  await f.desktop.refreshLiveNote();
  NodeAssert.equal(timingCalls, 2);
  NodeAssert.equal(f.views.at(-1)?.liveNote?.segments[0]?.content, "Fresh transcript");
  NodeAssert.equal(f.views.at(-1)?.liveNote?.recordingTiming?.basis, "unknown");
  await f.desktop.refreshLiveNote();
  NodeAssert.equal(timingCalls, 3);
  NodeAssert.equal(f.views.at(-1)?.liveNote?.recordingTiming?.clientRecordingId, "recording-retry");
  await f.desktop.dispose();
});

NodeTest.test(
  "timing failure after transcript read cannot publish across owner replacement",
  async () => {
    const f = fixture({ testRecordingId: () => "recording-stale" });
    let release!: () => void;
    let timingEntered!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const entered = new Promise<void>((resolve) => (timingEntered = resolve));
    f.setFetchHook(async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("get-meeting-note"))
        return Response.json({ note: { id: "qa-recording", title: "QA test live" } });
      if (parsed.pathname.endsWith("list-transcript-segments"))
        return Response.json({
          segments: [{ documentId: "qa-recording", speaker: null, content: "Stale transcript" }],
          hasMore: false,
          nextOffset: null,
        });
      if (parsed.pathname.endsWith("get-recording-transcript-timing")) {
        timingEntered();
        await gate;
        return new Response(null, { status: 503 });
      }
      return auth();
    });
    await f.desktop.enable();
    await f.desktop.startRecording();
    await entered;
    await f.desktop.revoke();
    f.switchAccount();
    await f.desktop.enable();
    release();
    await tick();
    NodeAssert.equal(
      f.views.some((view) =>
        view.liveNote?.segments.some((segment) => segment.content === "Stale transcript"),
      ),
      false,
    );
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "desktop timing reads preserve the configured app base and recording scope",
  async () => {
    const f = fixture({
      testOrigin: "https://fixture.invalid/notes",
      testRecordingId: () => "recording-scoped",
    });
    const paths: string[] = [];
    let timingRead!: () => void;
    const timingCalled = new Promise<void>((resolve) => (timingRead = resolve));
    f.setFetchHook((url) => {
      const parsed = new URL(url);
      paths.push(parsed.pathname);
      if (parsed.pathname.endsWith("get-meeting-note"))
        return Response.json({ note: { id: "qa-recording", title: "QA test live" } });
      if (parsed.pathname.endsWith("list-transcript-segments"))
        return Response.json({ segments: [], hasMore: false, nextOffset: null });
      if (parsed.pathname.endsWith("get-recording-transcript-timing")) {
        NodeAssert.equal(
          parsed.pathname,
          "/notes/_agent-native/actions/get-recording-transcript-timing",
        );
        NodeAssert.equal(parsed.searchParams.get("documentId"), "qa-recording");
        NodeAssert.equal(parsed.searchParams.get("clientRecordingId"), "recording-scoped");
        timingRead();
        return Response.json({
          clientRecordingId: "recording-scoped",
          captureStartedAtUnixMs: 1_700_000_000_000,
          firstSystemStartMs: null,
          firstSystemTranscriptAtUnixMs: null,
          basis: "native-capture-start-acknowledged",
        });
      }
      return undefined;
    });
    await f.desktop.enable();
    await f.desktop.startRecording();
    await timingCalled;
    await tick();
    NodeAssert.ok(paths.includes("/_agent-native/actions/get-meeting-note"));
    NodeAssert.ok(paths.includes("/_agent-native/actions/list-transcript-segments"));
    NodeAssert.equal(
      f.views.at(-1)?.liveNote?.recordingTiming?.clientRecordingId,
      "recording-scoped",
    );
    await f.desktop.dispose();
  },
);

NodeTest.test("a delayed live transcript cannot redraw after recording ends", async () => {
  const f = fixture();
  let release!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    entered = new Promise<void>((r) => (reached = r));
  f.setFetchHook(async (url) => {
    if (url.includes("get-meeting-note"))
      return Response.json({ note: { id: "qa-recording", title: "QA test" } });
    if (url.includes("list-transcript-segments")) {
      reached();
      await gate;
      return Response.json({
        segments: [{ documentId: "qa-recording", speaker: null, content: "stale" }],
        hasMore: false,
        nextOffset: null,
      });
    }
    return Response.json({ email: "qa@example.invalid", userId: "one", orgId: "org" });
  });
  await f.desktop.enable();
  await f.desktop.startRecording();
  await entered;
  await f.desktop.finish();
  release();
  await tick();
  NodeAssert.equal(f.views.at(-1)?.recording, false);
  NodeAssert.equal(f.views.at(-1)?.liveNote, undefined);
  await f.desktop.dispose();
});

NodeTest.test(
  "disabling automatic detection preserves an active recording and persists for the next runtime",
  async () => {
    let stored = {
      version: 1 as const,
      autoDetect: true,
      notificationLeadSeconds: 60,
      systemAudio: true,
      transcriptionLanguage: "en" as const,
      calendarIds: null as string[] | null,
    };
    const storage = {
      load: async () => structuredClone(stored),
      save: async (input: unknown, valid: () => Promise<void>) => {
        await valid();
        stored = structuredClone(input as typeof stored);
      },
    };
    const f = fixture({ preferencesStore: () => storage });
    await f.desktop.enable();
    await f.desktop.startRecording();
    await f.desktop.updatePreferences({
      ...stored,
      autoDetect: false,
      systemAudio: false,
      notificationLeadSeconds: 300,
    });
    NodeAssert.equal(f.calls.filter((call) => call === "cancel").length, 0);
    NodeAssert.equal(f.desktop.isDetecting(), true);
    NodeAssert.equal((await f.desktop.preferences()).autoDetect, false);
    NodeAssert.equal(f.captureSources()?.systemAudio, false);
    await f.desktop.finish();
    await tick();
    NodeAssert.equal(f.desktop.isDetecting(), false);
    await f.desktop.dispose();
    const second = fixture({ preferencesStore: () => storage });
    await second.desktop.enable();
    NodeAssert.equal(second.desktop.isDetecting(), false);
    await second.desktop.updatePreferences({ ...stored, autoDetect: true });
    NodeAssert.equal(second.desktop.isDetecting(), true);
    await second.desktop.dispose();
  },
);

NodeTest.test(
  "explicit calendar selection never forwards events without an allowed calendar id",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    await f.desktop.updateCalendar([
      {
        notificationEligible: true,
        id: "one",
        title: "QA test allowed",
        calendarId: "a",
        scheduledStart: "2026-11-03T12:00:00Z",
      },
      {
        notificationEligible: true,
        id: "two",
        title: "QA test other",
        calendarId: "b",
        scheduledStart: "2026-11-03T12:00:00Z",
      },
      { id: "three", title: "QA test missing id", scheduledStart: "2026-11-03T12:00:00Z" },
    ]);
    await f.desktop.updatePreferences({
      ...(await f.desktop.preferences()),
      calendarIds: ["a"],
      notificationLeadSeconds: 300,
    });
    NodeAssert.deepEqual(
      (f.snapshots.at(-1) as { id: string }[]).map((event) => event.id),
      ["one"],
    );
    await f.desktop.updatePreferences({ ...(await f.desktop.preferences()), calendarIds: [] });
    NodeAssert.deepEqual(f.snapshots.at(-1), []);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "legacy desktop settings updates preserve the chosen transcription language",
  async (t) => {
    const f = fixture();
    t.after(() => f.desktop.dispose());
    await f.desktop.enable();
    await f.desktop.updatePreferences({
      ...(await f.desktop.preferences()),
      transcriptionLanguage: "multi",
    });
    const updated = await f.desktop.updatePreferences({
      version: 1,
      autoDetect: true,
      notificationLeadSeconds: 60,
      systemAudio: false,
      calendarIds: null,
    });
    NodeAssert.equal(updated.systemAudio, false);
    NodeAssert.equal(updated.transcriptionLanguage, "multi");
  },
);

NodeTest.test("a settings save cannot change a replacement account's runtime", async () => {
  let release!: () => void;
  let started!: () => void;
  const saving = new Promise<void>((resolve) => {
    started = resolve;
  });
  const f = fixture({
    preferencesStore: () => ({
      load: async () => ({
        version: 1,
        autoDetect: true,
        systemAudio: true,
        transcriptionLanguage: "en",
        notificationLeadSeconds: 60,
        calendarIds: null,
      }),
      save: async (_input, valid = async () => {}) => {
        started();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        await valid();
      },
    }),
  });
  await f.desktop.enable();
  const pending = f.desktop.updatePreferences({
    ...(await f.desktop.preferences()),
    systemAudio: false,
  });
  const rejected = NodeAssert.rejects(pending);
  await saving;
  f.switchAccount();
  release();
  await rejected;
  NodeAssert.equal(f.desktop.isEnabled(), false);
  await f.desktop.dispose();
});

NodeTest.test("failed upcoming recording start retains its scheduled notice phase", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
  const f = fixture();
  await f.desktop.enable();
  const scheduledStart = "2027-01-05T18:00:00Z";
  const meeting = {
    notificationEligible: true,
    id: "qa-phase",
    title: "QA test planning",
    scheduledStart,
    joinUrl: "https://meet.google.com/abc-defg-hij",
  };
  await f.desktop.updateCalendar([meeting]);
  f.helper.emit("meetings.detect.detected", {
    source: "calendar",
    owner: f.calendarOwner(),
    meeting,
  });
  await tick();
  NodeAssert.deepEqual(f.noticePhases, ["upcoming"]);
  const offer = f.presentedOffer();
  NodeAssert.equal(offer?.joinUrl, meeting.joinUrl);
  NodeAssert.equal(offer?.joinApp, "Meet");
  f.setStartHook(async () => {
    throw new Error("start unavailable");
  });
  await f.acceptOffer();
  NodeAssert.match(f.errors.at(-1)?.message ?? "", /start unavailable/);
  NodeAssert.deepEqual(f.noticePhases, ["upcoming", "upcoming"]);
  NodeAssert.strictEqual(f.presentedOffer(), offer);
  await f.desktop.dispose();
});

NodeTest.test(
  "settings adapter reads, guards an update before and after the await, and routes calendars only while current",
  async () => {
    const calls: string[] = [];
    const adapter = meetingSettingsAdapter({
      read: async () => {
        calls.push("read");
        return defaultMeetingPreferences();
      },
      update: async (input) => {
        calls.push(`update:${(input as { systemAudio?: boolean }).systemAudio}`);
        return input as import("./preferences.ts").MeetingPreferences;
      },
      openCalendars: () => {
        calls.push("calendars");
      },
    });
    NodeAssert.deepEqual(await adapter.read(), defaultMeetingPreferences());
    // A stale owner must not run the write at all.
    await NodeAssert.rejects(
      adapter.update(defaultMeetingPreferences(), () => false),
      /Meeting session changed/,
    );
    const saved = await adapter.update(
      { ...defaultMeetingPreferences(), systemAudio: false },
      () => true,
    );
    NodeAssert.equal(saved.systemAudio, false);
    // Ownership lost during the write must reject the result as well.
    let checks = 0;
    await NodeAssert.rejects(
      adapter.update(defaultMeetingPreferences(), () => ++checks === 1),
      /Meeting session changed/,
    );
    adapter.openCalendars(() => false);
    adapter.openCalendars(() => true);
    NodeAssert.deepEqual(calls, ["read", "update:false", "update:true", "calendars"]);
  },
);

NodeTest.test(
  "a matching call end stops two seconds later, while another call end is ignored",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture();
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    await tick();
    NodeAssert.equal(f.calls.includes("start"), false);
    await f.desktop.startRecording();
    f.helper.emit("meetings.detect.ended", { source: "native", platform: "other" });
    await tick();
    t.mock.timers.tick(5000);
    await tick();
    NodeAssert.equal(f.calls.includes("stop"), false);
    f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
    await tick();
    NodeAssert.equal(f.notices.includes("end"), false);
    t.mock.timers.tick(1000);
    f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
    await tick();
    t.mock.timers.tick(999);
    await tick();
    NodeAssert.equal(f.calls.includes("stop"), false);
    NodeAssert.equal(f.completedCalls.length, 0);
    t.mock.timers.tick(1);
    await tick();
    NodeAssert.equal(f.calls.filter((value) => value === "stop").length, 1);
    NodeAssert.equal(f.completedCalls.length, 1);
    f.completedCalls[0]!();
    await tick();
    NodeAssert.ok(f.calls.includes("open:qa-recording"));
    NodeAssert.equal(f.desktop.recordingState().recording, false);
    await f.desktop.dispose();
  },
);
NodeTest.test(
  "a join link reads as already joined only while a call on its platform is detected",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    const meet = "https://meet.google.com/abc-defg-hij";
    NodeAssert.equal(f.callDetectedFor(meet), false);
    f.helper.emit("meetings.detect.detected", { source: "browser", platform: "meet" });
    await tick();
    NodeAssert.equal(f.callDetectedFor(meet), true);
    NodeAssert.equal(f.callDetectedFor("https://us02web.zoom.us/j/123"), false);
    f.helper.emit("meetings.detect.ended", { source: "browser", platform: "meet" });
    await tick();
    NodeAssert.equal(f.callDetectedFor(meet), false);
    await f.desktop.dispose();
  },
);
NodeTest.test(
  "calendar time alone cannot create a finish prompt while the recording continues",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture();
    await f.desktop.enable();
    const meeting = {
      id: "calendar-end",
      title: "Meeting",
      scheduled_start: "1999-12-31T23:00:00.000Z",
      scheduled_end: "2000-01-01T00:00:00.000Z",
    };
    await f.desktop.updateCalendar([meeting]);
    f.helper.emit("meetings.detect.detected", {
      source: "calendar",
      owner: f.calendarOwner(),
      meeting,
    });
    await tick();
    await f.desktop.startRecording();
    t.mock.timers.tick(1);
    await tick();
    NodeAssert.equal(f.notices.includes("end"), false);
    NodeAssert.equal(f.desktop.recordingState().recording, true);
    NodeAssert.equal(f.calls.includes("stop"), false);
    await f.desktop.dispose();
  },
);
NodeTest.test(
  "call exit during startup finishes after capture starts and the grace expires",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture();
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "call" });
    await tick();
    const b = barrier<void>();
    f.setStartHook(() => b.wait());
    const starting = f.desktop.startRecording();
    await b.entered;
    f.helper.emit("meetings.detect.ended", { source: "native", platform: "call" });
    await tick();
    b.resolve();
    await starting;
    await tick();
    NodeAssert.equal(f.notices.includes("end"), false);
    NodeAssert.equal(f.desktop.recordingState().recording, true);
    t.mock.timers.tick(5000);
    await tick();
    NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
    NodeAssert.equal(f.desktop.recordingState().recording, false);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "an unknown browser mic can offer without acquiring a manual recording",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture();
    await f.desktop.enable();
    const call = {
      source: "browser",
      platform: "unknown",
      browserBundleId: "company.thebrowser.Browser",
      episodeId: "browser-call",
    };
    const joinUrl = "https://meet.google.com/abc-defg-hij";
    f.helper.emit("meetings.detect.detected", call);
    await tick();
    NodeAssert.deepEqual(f.notices, ["Meeting detected"]);
    NodeAssert.deepEqual(f.noticeBodies, ["Arc"]);
    NodeAssert.deepEqual(f.noticeJoinUrls, [undefined]);
    NodeAssert.equal(f.callDetectedFor(joinUrl), false);
    await f.desktop.startRecordingNote("manual-note");
    const promoted = { ...call, type: "updated", platform: "meet", joinUrl };
    f.helper.emit("meetings.detect.detected", promoted);
    await tick();
    NodeAssert.equal(f.callDetectedFor(joinUrl), true);
    NodeAssert.equal(f.callDetectedFor("https://meet.google.com/xyz-abcd-efg"), false);
    NodeAssert.deepEqual(f.notices, ["Meeting detected"]);
    f.helper.emit("meetings.detect.ended", promoted);
    await tick();
    t.mock.timers.tick(CALL_END_GRACE_MS);
    await tick();
    NodeAssert.equal(f.calls.includes("stop"), false);
    await f.desktop.finish();
    const accepted = { ...call, episodeId: "accepted-browser-call" };
    f.helper.emit("meetings.detect.detected", accepted);
    await tick();
    await f.acceptOffer();
    NodeAssert.equal(f.desktop.recordingState().recording, true);
    f.helper.emit("meetings.detect.ended", accepted);
    await tick();
    t.mock.timers.tick(CALL_END_GRACE_MS);
    await tick();
    NodeAssert.equal(f.calls.filter((action) => action === "stop").length, 2);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "cancels the deadline on a verified return but not on a different call",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: scheduledFixtureNow });
    const cooldown = 120_000;
    const f = fixture({ callNoticeCooldownMs: cooldown });
    await f.desktop.enable();
    const first = {
      source: "browser",
      platform: "meet",
      browserBundleId: "com.google.chrome",
      episodeId: "first-call",
      joinUrl: "https://meet.google.com/abc-defg-hij",
    };
    const second = {
      ...first,
      episodeId: "second-call",
      joinUrl: "https://meet.google.com/xyz-abcd-efg",
    };
    const detect = async (event: Record<string, unknown>) => {
      f.helper.emit("meetings.detect.detected", event);
      await tick();
    };
    const end = async (event: Record<string, unknown>) => {
      f.helper.emit("meetings.detect.ended", event);
      await tick();
    };
    await detect(first);
    await f.acceptOffer();
    await end(first);
    t.mock.timers.tick(CALL_END_GRACE_MS - 1);
    await detect({ ...first, type: "rejoined" });
    t.mock.timers.tick(1);
    await tick();
    NodeAssert.equal(f.calls.includes("stop"), false);
    NodeAssert.equal(f.desktop.recordingState().recording, true);
    await detect({ ...second, episodeId: "overlapping-call" });
    await end({ ...second, episodeId: "overlapping-call" });
    t.mock.timers.tick(CALL_END_GRACE_MS);
    await tick();
    NodeAssert.equal(f.calls.includes("stop"), false);
    await end(first);
    t.mock.timers.tick(CALL_END_GRACE_MS - 1);
    await detect(second);
    t.mock.timers.tick(1);
    await tick();
    NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
    NodeAssert.equal(f.desktop.recordingState().recording, false);
    NodeAssert.equal(f.notices.length, 1);
    await end(second);
    t.mock.timers.tick(cooldown - 3 * CALL_END_GRACE_MS - 1);
    const withinCooldown = { ...second, episodeId: "another-call" };
    await detect(withinCooldown);
    NodeAssert.equal(f.notices.length, 1);
    t.mock.timers.tick(1);
    await tick();
    NodeAssert.equal(f.notices.length, 1);
    await end(withinCooldown);
    await detect({ ...second, episodeId: "fresh-call" });
    NodeAssert.equal(f.notices.length, 2);
    NodeAssert.equal(f.noticeJoinUrls.at(-1), undefined);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "linked capture prefers the unique browser meeting over a provider-only call",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture();
    const joinUrl = "https://zoom.us/j/123456789";
    const native = { source: "native", platform: "zoom", episodeId: "native-call" };
    const browser = {
      source: "browser",
      platform: "zoom",
      browserBundleId: "com.google.chrome",
      episodeId: "browser-call",
      joinUrl,
    };
    try {
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", native);
      f.helper.emit("meetings.detect.detected", browser);
      await tick();
      await f.desktop.startRecordingNote("linked-note", { joinUrl });
      f.helper.emit("meetings.detect.ended", native);
      await tick();
      t.mock.timers.tick(CALL_END_GRACE_MS);
      await tick();
      NodeAssert.equal(f.desktop.recordingState().recording, true);
      f.helper.emit("meetings.detect.ended", browser);
      await tick();
      t.mock.timers.tick(CALL_END_GRACE_MS);
      await tick();
      NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "ambiguous browser episodes cannot take ownership of a linked recording",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture();
    const joinUrl = "https://meet.google.com/abc-defg-hij";
    const chrome = {
      source: "browser",
      platform: "meet",
      browserBundleId: "com.google.chrome",
      episodeId: "chrome-call",
      joinUrl,
    };
    const pwa = {
      ...chrome,
      browserBundleId: "com.google.chrome.app.kjgfgldnnfoeklkmfkjfagphfepbbdan",
      episodeId: "pwa-call",
    };
    try {
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", chrome);
      f.helper.emit("meetings.detect.detected", pwa);
      await tick();
      await f.desktop.startRecordingNote("linked-note", { joinUrl });
      f.helper.emit("meetings.detect.ended", chrome);
      f.helper.emit("meetings.detect.ended", pwa);
      await tick();
      t.mock.timers.tick(CALL_END_GRACE_MS);
      await tick();
      NodeAssert.equal(f.desktop.recordingState().recording, true);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "an end for the bound call stops locally while the session endpoint is unavailable",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture();
    const call = { source: "native", platform: "zoom", episodeId: "bound-call" };
    const identity = Promise.withResolvers<Response>();
    try {
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      await f.acceptOffer();
      f.setFetchHook((url) => (url.endsWith("/auth/session") ? identity.promise : undefined));
      f.helper.emit("meetings.detect.ended", { ...call, type: "ended" });
      await tick();
      t.mock.timers.tick(CALL_END_GRACE_MS - 1);
      await tick();
      NodeAssert.equal(f.calls.includes("stop"), false);
      t.mock.timers.tick(1);
      await tick();
      NodeAssert.equal(f.calls.filter((action) => action === "stop").length, 1);
    } finally {
      f.setFetchHook(undefined);
      identity.resolve(Response.json({}));
      await f.desktop.dispose();
    }
  },
);

NodeTest.test("a bound call can still end after microphone tracking abstains", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  const call = { source: "native", platform: "zoom", episodeId: "abstaining-call" };
  try {
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", call);
    await tick();
    await f.acceptOffer();
    f.helper.emit("meetings.detect.abstained", { ...call, type: "abstained" });
    await tick();
    NodeAssert.equal(f.desktop.recordingState().recording, true);
    f.helper.emit("meetings.detect.ended", { ...call, type: "ended" });
    await tick();
    t.mock.timers.tick(CALL_END_GRACE_MS);
    await tick();
    NodeAssert.equal(f.calls.filter((action) => action === "stop").length, 1);
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "capture startup cannot open the microphone after its call-end deadline",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture();
    const call = { source: "native", platform: "zoom", episodeId: "startup-call" };
    const b = barrier<void>();
    try {
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      f.setStartHook(() => b.wait());
      const starting = f.desktop.startRecordingNote("manual-note").catch((error: unknown) => error);
      await b.entered;
      f.helper.emit("meetings.detect.ended", { ...call, type: "ended" });
      await tick();
      t.mock.timers.tick(CALL_END_GRACE_MS);
      await tick();
      b.resolve();
      NodeAssert.match(String(await starting), /session changed/);
      NodeAssert.equal(f.desktop.recordingState().recording, false);
    } finally {
      b.resolve();
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "the call-end deadline interrupts local audio during startup validation",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-call-end-"));
    const validation = barrier<Response>();
    const call = { source: "native", platform: "zoom", episodeId: "startup-audio" };
    let captured = false;
    let interrupts = 0;
    let startupSignal: AbortSignal | null | undefined;
    const f = fixture({
      stateDir: directory,
      createFlow: (options) =>
        createMeetingFlow({
          ...options,
          createHost: () =>
            Object.assign(new NodeEvents.EventEmitter(), {
              async request(method: string) {
                if (method === "capture.audio.start") captured = true;
                return { status: "ok" };
              },
              async terminateSession() {
                interrupts++;
              },
              async stop() {},
            }) as unknown as CaptureHelperHost,
        }),
    });
    let starting: Promise<unknown> | undefined;
    try {
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      f.setFetchHook((url, init) => {
        if (new URL(url).pathname.endsWith("/get-meeting-note"))
          return Response.json({ note: { id: "linked-note" } });
        if (captured && url.endsWith("/auth/session")) {
          startupSignal = init?.signal;
          return validation.wait();
        }
      });
      starting = f.desktop.startRecordingNote("linked-note").catch((error: unknown) => error);
      await Promise.race([
        validation.entered,
        starting.then((error) => {
          throw new Error("Capture did not reach post-start validation", { cause: error });
        }),
      ]);
      f.helper.emit("meetings.detect.ended", { ...call, type: "ended" });
      await tick();
      t.mock.timers.tick(CALL_END_GRACE_MS - 1);
      NodeAssert.equal(interrupts, 0);
      t.mock.timers.tick(1);
      await tick();
      NodeAssert.equal(interrupts, 1);
      NodeAssert.equal(startupSignal?.aborted, true);
    } finally {
      f.setFetchHook(undefined);
      validation.resolve(
        Response.json({ email: "qa@example.invalid", userId: "one", orgId: "org" }),
      );
      await starting;
      await f.desktop.dispose();
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  },
);

NodeTest.test("a call returning during the end grace period keeps recording", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lines: string[] = [];
  const f = fixture({ log: (line: string) => lines.push(line) });
  await f.desktop.enable();
  const call = { source: "native", platform: "zoom" };
  f.helper.emit("meetings.detect.detected", call);
  await tick();
  await f.desktop.startRecordingNote("qa-note");
  f.helper.emit("meetings.detect.ended", call);
  await tick();
  t.mock.timers.tick(CALL_END_GRACE_MS - 1);
  f.helper.emit("meetings.detect.detected", call);
  await tick();
  t.mock.timers.tick(1);
  await tick();
  NodeAssert.equal(f.calls.includes("stop"), false);
  NodeAssert.equal(f.desktop.recordingState().recording, true);
  f.helper.emit("meetings.detect.ended", call);
  await tick();
  t.mock.timers.tick(5000);
  await tick();
  NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
  await f.desktop.dispose();
  const timeline = lines
    .filter((line) => line.startsWith("meetings.timeline "))
    .map((line) => JSON.parse(line.slice("meetings.timeline ".length)) as Record<string, unknown>);
  NodeAssert.deepEqual(
    timeline.map(({ event, reason }) => (reason ? `${event}:${reason}` : event)),
    [
      "detection.enabled",
      "call.detected",
      "offer.shown",
      "recording.recording",
      "call.ended",
      "call.detected",
      "offer.suppressed:recording",
      "call.ended",
      "stop.requested:call-ended",
      "recording.ready",
      "shutdown",
      "detection.disabled:shutdown",
    ],
  );
  NodeAssert.ok(timeline.every(({ at }) => typeof at === "number"));
});

const timelineOf = (lines: string[]) =>
  lines
    .filter((line) => line.startsWith("meetings.timeline "))
    .map((line) => JSON.parse(line.slice("meetings.timeline ".length)) as Record<string, unknown>);

NodeTest.test("the timeline says why each detected call was not offered", async () => {
  const lines: string[] = [];
  const f = fixture({ log: (line: string) => lines.push(line), callNoticeCooldownMs: 60_000 });
  await f.desktop.enable();
  const zoom = { source: "native", platform: "zoom" };
  f.helper.emit("meetings.detect.detected", zoom);
  await tick();
  f.actions().offerClosed!("dismissed", f.noticeIdentities[0]);
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "teams" });
  await tick();
  f.actions().silenceDetectedApp!("us.zoom.xos");
  await tick();
  const silenced = await f.desktop.readNotificationPreferences();
  if (silenced.status !== "ok") throw new Error("Missing snapshot");
  NodeAssert.deepEqual(silenced.snapshot.silencedAppIds, ["us.zoom.xos"]);
  f.helper.emit("meetings.detect.ended", zoom);
  await tick();
  f.helper.emit("meetings.detect.detected", zoom);
  await tick();
  await f.desktop.startRecording();
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "webex" });
  await tick();
  await f.desktop.finish();
  const read = await f.desktop.readNotificationPreferences();
  if (read.status !== "ok") throw new Error("Missing snapshot");
  await f.desktop.updateNotificationPreferences(
    { expectedRevision: read.snapshot.revision, detectedNotifications: false },
    () => true,
  );
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "slack" });
  await tick();
  await f.desktop.dispose();
  NodeAssert.deepEqual(
    timelineOf(lines)
      .filter(({ event }) => String(event).startsWith("offer."))
      .map(({ event, reason, source, platform }) => [event, reason, source, platform]),
    [
      ["offer.shown", undefined, "native", "zoom"],
      ["offer.dismissed", undefined, "native", "zoom"],
      ["offer.suppressed", "cooldown", "native", "teams"],
      ["offer.suppressed", "app-silenced", "native", "zoom"],
      ["offer.suppressed", "recording", "native", "webex"],
      ["offer.suppressed", "notices-off", "native", "slack"],
    ],
  );
});

NodeTest.test("the timeline says when call detection starts and why it stops", async () => {
  const lines: string[] = [];
  const f = fixture({ log: (line: string) => lines.push(line) });
  f.setPermissionHook(async () => false);
  await NodeAssert.rejects(f.desktop.enable());
  f.setPermissionHook(undefined);
  await f.desktop.enable();
  f.helper.emit("disconnected");
  await tick();
  await f.desktop.enable();
  await f.desktop.revoke();
  await f.desktop.enable();
  const read = await f.desktop.readNotificationPreferences();
  if (read.status !== "ok") throw new Error("Missing snapshot");
  const detectedOff = await f.desktop.updateNotificationPreferences(
    { expectedRevision: read.snapshot.revision, detectedNotifications: false },
    () => true,
  );
  if (detectedOff.status !== "ok") throw new Error("Missing snapshot");
  await f.desktop.updateNotificationPreferences(
    { expectedRevision: detectedOff.snapshot.revision, scheduledNotifications: false },
    () => true,
  );
  NodeAssert.equal(f.desktop.isDetecting(), false);
  await f.desktop.dispose();
  NodeAssert.deepEqual(
    timelineOf(lines)
      .filter(({ event }) => String(event).startsWith("detection."))
      .map(({ event, reason }) => (reason ? `${event}:${reason}` : event)),
    [
      "detection.disabled:permission",
      "detection.enabled",
      "detection.disabled:unavailable",
      "detection.enabled",
      "detection.disabled:revoked",
      "detection.enabled",
      "detection.disabled:notices-off",
    ],
  );
});

NodeTest.test(
  "browser and native exits preserve recording without an authoritative end decision",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    await f.desktop.startRecording();
    f.helper.emit("meetings.detect.ended", { source: "browser", platform: "zoom" });
    await tick();
    NodeAssert.equal(f.notices.includes("end"), false);
    NodeAssert.equal(f.calls.includes("stop"), false);
    f.helper.emit("meetings.detect.ended", { source: "native", platform: "zoom" });
    await tick();
    NodeAssert.equal(f.notices.includes("end"), false);
    NodeAssert.equal(f.desktop.recordingState().recording, true);
    await f.desktop.finish();
    NodeAssert.equal(f.calls.filter((value) => value === "stop").length, 1);
    await f.desktop.dispose();
  },
);

NodeTest.test("the production call notice waits two seconds before presenting", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture({}, true);
  await f.desktop.enable();
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
  await tick();
  NodeAssert.equal(f.notices.length, 0);
  t.mock.timers.tick(1999);
  await tick();
  NodeAssert.equal(f.notices.length, 0);
  t.mock.timers.tick(1);
  await tick();
  NodeAssert.equal(f.notices.length, 1);
  NodeAssert.equal(f.calls.includes("start"), false);
  await f.desktop.dispose();
});
NodeTest.test("a short call or revoked owner cannot present a delayed call notice", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const reason of ["ended", "revoked"] as const) {
    const f = fixture({}, true);
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    NodeAssert.equal(f.notices.length, 0);
    t.mock.timers.tick(500);
    if (reason === "ended") {
      f.helper.emit("meetings.detect.ended", { source: "native", platform: "zoom" });
      await tick();
    } else await f.desktop.revoke();
    t.mock.timers.tick(2000);
    await tick();
    NodeAssert.equal(f.notices.length, 0);
    NodeAssert.equal(f.calls.includes("start"), false);
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "delayed notice authorization cannot show after an account replacement",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture({}, true);
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    const b = barrier<Response>();
    f.setFetchHook((url) => (url.includes("auth/session") ? b.wait() : undefined));
    t.mock.timers.tick(2000);
    await b.entered;
    await f.desktop.revoke();
    f.setFetchHook(undefined);
    f.switchAccount();
    await f.desktop.enable();
    b.resolve(auth());
    await tick();
    NodeAssert.equal(f.notices.length, 0);
    NodeAssert.equal(f.ownerCheck(), true);
    NodeAssert.equal(f.calls.includes("start"), false);
    await f.desktop.dispose();
  },
);

NodeTest.test("mic offers show the last nearby event title and use its linked note", async (t) => {
  const now = Date.UTC(2026, 10, 4, 17);
  t.mock.timers.enable({ apis: ["Date"], now });
  const f = fixture();
  await f.desktop.enable();
  await f.desktop.updateCalendar([
    {
      notificationEligible: true,
      id: "old",
      title: "Too old",
      scheduledStart: new Date(now - 16 * 60_000).toISOString(),
      scheduledEnd: new Date(now + 60_000).toISOString(),
    },
    {
      notificationEligible: true,
      id: "active",
      title: "Active event",
      scheduledStart: new Date(now - 60_000).toISOString(),
      scheduledEnd: new Date(now + 60_000).toISOString(),
    },
    {
      notificationEligible: true,
      id: "near",
      title: "Upcoming event",
      scheduledStart: new Date(now + 90_000).toISOString(),
      scheduledEnd: new Date(now + 300_000).toISOString(),
    },
    {
      notificationEligible: true,
      id: "far",
      title: "Too far",
      scheduledStart: new Date(now + 90_001).toISOString(),
      scheduledEnd: new Date(now + 300_000).toISOString(),
    },
  ]);
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
  await tick();
  NodeAssert.equal(f.noticeCallTitles.at(-1), "Upcoming event");
  NodeAssert.deepEqual(f.startedTitles, []);
  await f.acceptOffer();
  NodeAssert.deepEqual(f.startedNotes, ["near"]);
  NodeAssert.deepEqual(f.startedTitles, []);
  await f.desktop.dispose();
});

NodeTest.test("mic offer without a nearby event carries no calendar title", async () => {
  const f = fixture();
  await f.desktop.enable();
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
  await tick();
  NodeAssert.equal(f.noticeCallTitles.at(-1), "");
  NodeAssert.deepEqual(f.startedTitles, []);
  await f.desktop.dispose();
});

NodeTest.test(
  "offer start preflight failure restores the offer without starting a capture",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    f.setPermissionHook(async () => false);
    await f.acceptOffer();
    NodeAssert.equal(f.calls.includes("start"), false);
    NodeAssert.equal(f.calls.filter((call) => call === "offer-retry").length, 1);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "production call offers enforce the global cooldown after presentation",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const f = fixture({}, true);
    await f.desktop.enable();
    const native = { source: "native", platform: "zoom" };
    const browser = { source: "browser", platform: "zoom" };
    f.helper.emit("meetings.detect.detected", native);
    await tick();
    t.mock.timers.tick(2000);
    await tick();
    NodeAssert.equal(f.notices.length, 1);
    f.helper.emit("meetings.detect.ended", native);
    await tick();
    f.helper.emit("meetings.detect.detected", browser);
    await tick();
    t.mock.timers.tick(2000);
    await tick();
    NodeAssert.equal(f.notices.length, 1);
    f.helper.emit("meetings.detect.ended", browser);
    await tick();
    t.mock.timers.tick(118_000);
    f.helper.emit("meetings.detect.detected", native);
    await tick();
    t.mock.timers.tick(2000);
    await tick();
    NodeAssert.equal(f.notices.length, 2);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "clears only the dismissed or expired offer and keeps the last-shown cooldown",
  async (t) => {
    const now = 1_000_000;
    const cooldownMs = 120_000;
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
    for (const reason of ["dismissed", "expired"] as const) {
      t.mock.timers.setTime(now);
      const f = fixture({ callNoticeDelayMs: 0 }, true);
      try {
        await f.desktop.enable();
        const zoom = { source: "native", platform: "zoom" };
        const teams = { source: "native", platform: "teams" };
        const detect = async (event: typeof zoom) => {
          f.helper.emit("meetings.detect.detected", event);
          await tick();
        };
        const end = async (event: typeof zoom) => {
          f.helper.emit("meetings.detect.ended", event);
          await tick();
        };
        await f.desktop.updateCalendar([
          {
            id: "old-event",
            title: "Old event",
            scheduledStart: new Date(now).toISOString(),
            scheduledEnd: new Date(now + 600_000).toISOString(),
            notificationEligible: true,
          },
        ]);
        await detect(zoom);
        const closed = f.noticeIdentities[0];
        NodeAssert.equal(f.notices[0], "Old event");
        f.actions().offerClosed!(reason, closed);
        await f.desktop.startRecording();
        NodeAssert.deepEqual(f.startedTitles, [""]);
        await end(zoom);
        t.mock.timers.tick(CALL_END_GRACE_MS);
        await tick();
        NodeAssert.equal(f.desktop.recordingState().recording, false);
        t.mock.timers.tick(cooldownMs - CALL_END_GRACE_MS - 1);
        await detect(zoom);
        NodeAssert.equal(f.notices.length, 1);
        await end(zoom);
        t.mock.timers.tick(1);
        await f.desktop.updateCalendar([
          {
            id: "replacement",
            title: "Replacement event",
            scheduledStart: new Date(now + cooldownMs).toISOString(),
            scheduledEnd: new Date(now + cooldownMs + 600_000).toISOString(),
            notificationEligible: true,
          },
        ]);
        await detect(teams);
        NodeAssert.deepEqual(f.notices, ["Old event", "Replacement event"]);
        f.actions().offerClosed!(reason, closed);
        await f.acceptOffer();
        NodeAssert.deepEqual(f.startedTitles, [""]);
        NodeAssert.deepEqual(f.startedNotes, ["replacement"]);
      } finally {
        await f.desktop.dispose();
      }
    }
  },
);

NodeTest.test(
  "suppresses a detected offer when its linked note becomes visible during the delay",
  async (t) => {
    const now = 1_000_000;
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
    let viewed: string | undefined;
    const f = fixture({ viewedCalendarEvent: () => viewed }, true);
    try {
      await f.desktop.enable();
      await f.desktop.updateCalendar([
        {
          id: "event",
          title: "Planning",
          scheduledStart: new Date(now).toISOString(),
          scheduledEnd: new Date(now + 600_000).toISOString(),
          notificationEligible: true,
        },
      ]);
      const call = { source: "native", platform: "zoom" };
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      t.mock.timers.tick(1999);
      viewed = "event";
      t.mock.timers.tick(1);
      await tick();
      NodeAssert.deepEqual(f.notices, []);
      f.helper.emit("meetings.detect.ended", call);
      await tick();
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      t.mock.timers.tick(1999);
      viewed = "unrelated-event";
      t.mock.timers.tick(1);
      await tick();
      NodeAssert.deepEqual(f.notices, ["Planning"]);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "suppresses the viewed and recording events but presents one fresh unrelated reminder",
  async (t) => {
    const now = 1_000_000;
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now });
    let viewed: string | undefined = "viewed";
    const f = fixture({ viewedCalendarEvent: () => viewed });
    const meeting = (id: string, start = now) => ({
      id,
      title: id,
      scheduledStart: new Date(start).toISOString(),
      notificationEligible: true,
    });
    const viewing = meeting("viewed");
    const recording = meeting("recording");
    const unrelated = meeting("unrelated");
    const expired = meeting("expired", now - 240_000);
    const remind = async (event: typeof viewing) => {
      f.helper.emit("meetings.detect.detected", {
        source: "calendar",
        owner: f.calendarOwner(),
        meeting: event,
      });
      await tick();
    };
    try {
      await f.desktop.enable();
      await f.desktop.updateCalendar([viewing, recording, unrelated, expired]);
      await remind(viewing);
      viewed = undefined;
      await f.desktop.startRecordingNote("recording-note", recording);
      await remind(recording);
      await remind(expired);
      await remind(unrelated);
      await remind(unrelated);
      NodeAssert.deepEqual(f.notices, ["unrelated"]);
      await NodeAssert.rejects(f.desktop.startRecording(), /already recording/);
      NodeAssert.equal(f.calls.filter((call) => call === "start-note").length, 1);
      NodeAssert.equal(f.desktop.recordingState().recording, true);
      const hidden = f.hiddenNotices();
      viewed = unrelated.id;
      await f.desktop.recheckViewedReminder();
      NodeAssert.equal(f.hiddenNotices(), hidden + 1);
      NodeAssert.equal(f.desktop.recordingState().recording, true);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test("failed or stale offer presentation does not consume cooldown", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  for (const mode of ["failed", "stale"] as const) {
    const f = fixture({}, true);
    await f.desktop.enable();
    const native = { source: "native", platform: "zoom" };
    const b = barrier<void>();
    f.setNoticeHook(
      mode === "failed"
        ? async () => {
            throw new Error("failed");
          }
        : () => b.wait(),
    );
    f.helper.emit("meetings.detect.detected", native);
    await tick();
    t.mock.timers.tick(2000);
    if (mode === "stale") {
      await b.entered;
      await f.desktop.revoke();
      b.resolve();
      await tick();
      f.switchAccount();
      await f.desktop.enable();
    } else {
      await tick();
      f.helper.emit("meetings.detect.ended", native);
      await tick();
    }
    f.setNoticeHook(undefined);
    const before = f.notices.length;
    f.helper.emit("meetings.detect.detected", native);
    await tick();
    t.mock.timers.tick(2000);
    await tick();
    NodeAssert.equal(f.notices.length, before + 1, mode);
    await f.desktop.dispose();
  }
});

NodeTest.test("surface level failure does not suppress external observer", async () => {
  const observed: (MeetingAudioLevels | null)[] = [];
  const f = fixture({ testRecordingId: () => "r", onAudioLevels: (level) => observed.push(level) });
  await f.desktop.enable();
  await f.desktop.startRecording();
  f.setSurfaceLevelHook(() => {
    throw new Error("surface unavailable");
  });
  const levels: MeetingAudioLevels = {
    documentId: "qa-recording",
    clientRecordingId: "r",
    microphone: 0.5,
    system: 0,
    systemEnabled: false,
    microphoneMuted: null,
    systemMuted: null,
  };
  f.emitAudioLevels(levels);
  NodeAssert.deepEqual(observed.at(-1), levels);
  f.setSurfaceLevelHook(undefined);
  await f.desktop.dispose();
});

NodeTest.test(
  "calendar notifications reject shared and unclassified events without hiding menu entries",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    const event = {
      scheduledStart: "2099-01-01T00:00:00.000Z",
      scheduledEnd: "2099-01-01T01:00:00.000Z",
    };
    await f.desktop.updateCalendar([
      { ...event, id: "own", title: "Own", notificationEligible: true },
      { ...event, id: "shared", title: "Shared", notificationEligible: false },
      { ...event, id: "unknown", title: "Unknown" },
      { ...event, id: "malformed", title: "Malformed", notificationEligible: "true" },
    ]);
    NodeAssert.deepEqual(
      (f.snapshots.at(-1) as { id: string }[]).map((e) => e.id),
      ["own"],
    );
    NodeAssert.deepEqual(
      (f.views.at(-1) as { upcoming: { id: string }[] }).upcoming.map((e) => e.id),
      ["own", "shared", "unknown", "malformed"],
    );
    await f.desktop.updateCalendar([
      { ...event, id: "own", title: "Own", notificationEligible: false },
    ]);
    NodeAssert.deepEqual(f.snapshots.at(-1), []);
    await f.desktop.dispose();
  },
);
NodeTest.test("a detected call cannot borrow a shared calendar event title", async (t) => {
  const now = Date.UTC(2026, 10, 4, 17);
  t.mock.timers.enable({ apis: ["Date"], now });
  const f = fixture();
  await f.desktop.enable();
  await f.desktop.updateCalendar([
    {
      id: "shared",
      title: "Shared calendar event",
      notificationEligible: false,
      scheduledStart: new Date(now - 60_000).toISOString(),
      scheduledEnd: new Date(now + 60_000).toISOString(),
    },
  ]);
  f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
  await tick();
  NodeAssert.equal(f.noticeCallTitles.at(-1), "");
  await f.desktop.dispose();
});

NodeTest.test("a calendar notification disappears when its event loses eligibility", async () => {
  const f = fixture();
  await f.desktop.enable();
  const meeting = {
    id: "reclassified",
    title: "Own event",
    notificationEligible: true,
    scheduledStart: "2099-01-01T00:00:00Z",
    scheduledEnd: "2099-01-01T01:00:00Z",
  };
  await f.desktop.updateCalendar([meeting]);
  f.helper.emit("meetings.detect.detected", {
    source: "calendar",
    owner: f.calendarOwner(),
    meeting,
  });
  await tick();
  NodeAssert.equal(f.notices.length, 1);
  const hides = f.hiddenNotices();
  await f.desktop.updateCalendar([{ ...meeting, notificationEligible: false }]);
  NodeAssert.ok(f.hiddenNotices() > hides);
  f.helper.emit("meetings.detect.detected", {
    source: "calendar",
    owner: f.calendarOwner(),
    meeting,
  });
  await tick();
  NodeAssert.equal(f.notices.length, 1);
  NodeAssert.deepEqual(f.startedTitles, []);
  await f.desktop.dispose();
});

NodeTest.test(
  "an older same-account calendar update cannot hide or replace a newer eligible notice",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    const b = barrier<void>();
    f.setCalendarHook(() => b.wait());
    const old = f.desktop.updateCalendar([]);
    await b.entered;
    f.setCalendarHook(undefined);
    const meeting = {
      id: "newer",
      title: "Newer event",
      notificationEligible: true,
      scheduledStart: "2099-01-01T00:00:00Z",
      scheduledEnd: "2099-01-01T01:00:00Z",
    };
    await f.desktop.updateCalendar([meeting]);
    f.helper.emit("meetings.detect.detected", {
      source: "calendar",
      owner: f.calendarOwner(),
      meeting,
    });
    await tick();
    NodeAssert.equal(f.notices.length, 1);
    const hides = f.hiddenNotices();
    b.resolve();
    await old;
    NodeAssert.equal(f.hiddenNotices(), hides);
    NodeAssert.deepEqual(
      (f.views.at(-1) as { upcoming: { id: string }[] }).upcoming.map((e) => e.id),
      ["newer"],
    );
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "a calendar ask notice names the meeting app when the event has a join link",
  async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
    const f = fixture();
    await f.desktop.enable();
    const meeting = {
      notificationEligible: true,
      id: "join",
      title: "QA test join link",
      scheduled_start: "2027-01-05T17:30:00.000Z",
      scheduled_end: "2027-01-05T18:00:00.000Z",
      joinUrl: "https://us02web.zoom.us/j/1234567890",
    };
    await f.desktop.updateCalendar([meeting]);
    f.helper.emit("meetings.detect.detected", {
      source: "calendar",
      owner: f.calendarOwner(),
      meeting,
    });
    await tick();
    NodeAssert.equal(f.notices.length, 1);
    // Resolve the conferencing application from the calendar link host.
    NodeAssert.equal(f.noticeJoinApps[0], "Zoom");
    await f.desktop.dispose();
  },
);

NodeTest.test("a notice without a usable join link names no meeting app", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
  const f = fixture();
  await f.desktop.enable();
  const meeting = {
    notificationEligible: true,
    id: "nojoin",
    title: "QA test no join link",
    scheduled_start: "2027-01-05T17:30:00.000Z",
    scheduled_end: "2027-01-05T18:00:00.000Z",
    joinUrl: "http://insecure.example.test/j/1",
  };
  await f.desktop.updateCalendar([meeting]);
  f.helper.emit("meetings.detect.detected", {
    source: "calendar",
    owner: f.calendarOwner(),
    meeting,
  });
  await tick();
  NodeAssert.equal(f.notices.length, 1);
  NodeAssert.equal(f.noticeJoinApps[0], undefined);
  await f.desktop.dispose();
});

NodeTest.test("recognizes already detected calls for alternate provider domains", async () => {
  const f = fixture();
  try {
    await f.desktop.enable();
    for (const [platform, urls] of [
      ["teams", ["https://teams.live.com/meet/123"]],
      ["zoom", ["https://zoom.com/j/123456789", "https://agency.zoomgov.com./j/123456789"]],
      ["webex", ["https://webex.com/meet/qa", "https://agency.webex.us/meet/qa"]],
    ] as const) {
      const event = { source: "browser", platform };
      f.helper.emit("meetings.detect.detected", event);
      await tick();
      for (const url of urls) NodeAssert.equal(f.callDetectedFor(url), true, url);
      for (const url of [
        "https://teams.live.com.example.invalid/meet/123",
        "https://account@teams.live.com/meet/123",
        "https://zoom.com:444/j/123456789",
        "http://webex.us/meet/qa",
      ])
        NodeAssert.equal(f.callDetectedFor(url), false, url);
      f.helper.emit("meetings.detect.ended", event);
      await tick();
    }
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test("taking notes does not reveal the main window", async () => {
  const f = fixture();
  await f.desktop.enable();
  await f.desktop.startRecording();
  // The flow reporting a created note - the moment "Take notes" starts a note - must navigate the
  // hidden window without revealing it. Throwing the full app over the call is the reported bug.
  f.flow().onNoteCreated?.("qa-note");
  NodeAssert.deepEqual(f.openReveals, [false]);
  f.openReveals.length = 0;
  // A press on "Open note" is the person asking for the app, so it still reveals.
  f.actions().openNotes();
  await tick();
  await tick();
  NodeAssert.deepEqual(f.openReveals, [true]);
  await f.desktop.dispose();
});

NodeTest.test(
  "opens and records the reminder's linked note without opening the conference URL",
  async () => {
    const lookedUp: string[] = [];
    const settings: string[] = [];
    let available = false;
    const f = fixture({
      calendarNoteFor: async (id) => {
        lookedUp.push(id);
        if (!available) throw new Error("Event changed");
        return "linked";
      },
      openNotificationSettings: () => settings.push("notifications"),
    });
    await f.desktop.enable();
    const meeting = {
      notificationEligible: true,
      id: "reminder",
      title: "Calendar call",
      scheduled_start: "2027-01-05T17:30:00.000Z",
      scheduled_end: "2027-01-05T18:00:00.000Z",
      joinUrl: "https://us02web.zoom.us/j/1234567890",
    };
    await f.desktop.updateCalendar([meeting]);
    f.helper.emit("meetings.detect.detected", {
      source: "calendar",
      owner: f.calendarOwner(),
      meeting,
    });
    await tick();
    f.setPermissionHook(async () => false);
    const hidden = f.hiddenNotices();
    await f.actions().openRecordingNotice(f.presentedOffer());
    NodeAssert.equal(f.hiddenNotices(), hidden);
    NodeAssert.deepEqual(lookedUp, []);
    f.setPermissionHook(undefined);

    await f.actions().openRecordingNotice(f.presentedOffer());
    NodeAssert.deepEqual(lookedUp, ["reminder"]);
    NodeAssert.deepEqual(f.calls, []);
    NodeAssert.equal(f.notices.length, 2);

    available = true;
    await f.actions().openRecordingNotice(f.presentedOffer());
    NodeAssert.deepEqual(lookedUp, ["reminder", "reminder"]);
    NodeAssert.deepEqual(f.calls, ["start-note", "open:linked"]);
    NodeAssert.equal(f.visibleOffer(), undefined);
    NodeAssert.deepEqual(f.openReveals, [true]);
    await f.desktop.finish();
    f.calls.length = 0;
    await f.actions().openNotificationSettings();
    NodeAssert.deepEqual(settings, ["notifications"]);
    NodeAssert.deepEqual(f.calls, []);
    await f.desktop.dispose();
  },
);

NodeTest.test("a settings click preserves the newer reminder's Open action", async () => {
  const settings: string[] = [];
  const f = fixture({
    calendarNoteFor: async (id) => id,
    openNotificationSettings: () => settings.push("notifications"),
  });
  await f.desktop.enable();
  const meetings = ["older", "newer"].map((id) => ({
    id,
    title: id,
    notificationEligible: true,
    scheduled_start: "2027-01-05T17:30:00.000Z",
    scheduled_end: "2027-01-05T18:00:00.000Z",
  }));
  await f.desktop.updateCalendar(meetings);
  const detect = (meeting: (typeof meetings)[number]) =>
    f.helper.emit("meetings.detect.detected", {
      source: "calendar",
      owner: f.calendarOwner(),
      meeting,
    });
  detect(meetings[0]!);
  await tick();
  const authorization = barrier<Response>();
  let hold = true;
  f.setFetchHook((url) => {
    if (!hold || !url.includes("auth/session")) return;
    hold = false;
    return authorization.wait();
  });
  const opening = f.actions().openNotificationSettings();
  await authorization.entered;
  detect(meetings[1]!);
  await tick();
  NodeAssert.deepEqual(f.notices, ["older", "newer"]);
  authorization.resolve(
    Response.json({ email: "qa@example.invalid", userId: "one", orgId: "org" }),
  );
  await opening;
  NodeAssert.deepEqual(settings, ["notifications"]);
  await f.actions().openRecordingNotice(f.presentedOffer());
  NodeAssert.deepEqual(f.calls, ["start-note", "open:newer"]);
  await f.desktop.dispose();
});

NodeTest.test("a joinnable notice hands the surface the meeting link itself", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
  const f = fixture();
  await f.desktop.enable();
  const meeting = {
    notificationEligible: true,
    id: "joinlink",
    title: "QA test join link",
    scheduled_start: "2027-01-05T17:30:00.000Z",
    scheduled_end: "2027-01-05T18:00:00.000Z",
    joinUrl: "https://us02web.zoom.us/j/1234567890",
  };
  await f.desktop.updateCalendar([meeting]);
  f.helper.emit("meetings.detect.detected", {
    source: "calendar",
    owner: f.calendarOwner(),
    meeting,
  });
  await tick();
  NodeAssert.equal(f.notices.length, 1);
  // The label says "Join Zoom", so the action has to be able to join: the surface gets the link, and
  // a link that is not https is refused rather than opened.
  NodeAssert.equal(f.noticeJoinApps[0], "Zoom");
  NodeAssert.equal(f.noticeJoinUrls[0], "https://us02web.zoom.us/j/1234567890");
  await f.desktop.dispose();
});

NodeTest.test(
  "a detected notice names the app that triggered it and can turn its notifications off",
  async () => {
    // The original's notice menu row is `Turn off notifications for <app>`, and it appends the trigger to
    // `silencedAppIdsForImpromptuNotifications` (main index.js 157641-157647). Our surface needs the
    // canonical application id for that, not the raw detector platform.
    const f = fixture();
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    NodeAssert.equal(f.notices.length, 1);
    NodeAssert.equal(f.noticeDetectedApps[0], "us.zoom.xos");
    NodeAssert.ok(
      typeof f.actions().silenceDetectedApp === "function",
      "the notice can silence the app it names",
    );
    f.actions().silenceDetectedApp!("us.zoom.xos");
    await tick();
    const read = await f.desktop.readNotificationPreferences();
    if (read.status !== "ok") throw new Error("Missing snapshot");
    NodeAssert.deepEqual(read.snapshot.silencedAppIds, ["us.zoom.xos"]);
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    NodeAssert.equal(f.notices.length, 1, "a silenced app does not offer another note");
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "notification toggles remain independent and CAS fences legacy audio changes",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    const first = await f.desktop.readNotificationPreferences();
    NodeAssert.equal(first.status, "ok");
    if (first.status !== "ok") throw new Error("Missing snapshot");
    const disabled = await f.desktop.updateNotificationPreferences(
      {
        expectedRevision: first.snapshot.revision,
        detectedNotifications: false,
      },
      () => true,
    );
    NodeAssert.equal(disabled.status, "ok");
    if (disabled.status !== "ok") throw new Error("Missing snapshot");
    NodeAssert.equal(disabled.snapshot.scheduledNotifications, true);
    NodeAssert.equal(f.desktop.isDetecting(), true);
    await f.desktop.updateCalendar([
      { id: "allowed", notificationEligible: true, scheduledStart: "2026-11-07T12:00:00Z" },
    ]);
    NodeAssert.deepEqual(
      (f.snapshots.at(-1) as { id: string }[]).map((e) => e.id),
      ["allowed"],
    );
    await f.desktop.updatePreferences({ ...(await f.desktop.preferences()), systemAudio: false });
    const stale = await f.desktop.updateNotificationPreferences(
      { expectedRevision: disabled.snapshot.revision, scheduledNotifications: false },
      () => true,
    );
    NodeAssert.equal(stale.status, "stale_revision");
    const after = await f.desktop.readNotificationPreferences();
    NodeAssert.equal(after.status, "ok");
    if (after.status !== "ok") throw new Error("Missing snapshot");
    NodeAssert.equal(after.snapshot.detectedNotifications, false);
    NodeAssert.equal(after.snapshot.scheduledNotifications, true);
    NodeAssert.equal(f.desktop.captureSources().systemAudio, false);
    const off = await f.desktop.updateNotificationPreferences(
      { expectedRevision: after.snapshot.revision, scheduledNotifications: false },
      () => true,
    );
    NodeAssert.equal(off.status, "ok");
    NodeAssert.equal(f.desktop.isDetecting(), false);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "notification producer matrix gates each source without losing eligible-calendar checks",
  async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
    for (const scheduled of [false, true])
      for (const detected of [false, true]) {
        const f = fixture();
        await f.desktop.enable();
        const patch = async (value: Record<string, unknown>) => {
          const read = await f.desktop.readNotificationPreferences();
          if (read.status !== "ok") throw new Error("Missing snapshot");
          NodeAssert.equal(
            (
              await f.desktop.updateNotificationPreferences(
                { expectedRevision: read.snapshot.revision, ...value },
                () => true,
              )
            ).status,
            "ok",
          );
        };
        await patch({ scheduledNotifications: scheduled });
        await patch({ detectedNotifications: detected });
        const meeting = {
          notificationEligible: true,
          id: "qa-matrix",
          title: "QA test",
          scheduled_start: "2027-01-05T17:30:00.000Z",
        };
        await f.desktop.updateCalendar([
          meeting,
          { ...meeting, id: "ineligible", notificationEligible: false },
        ]);
        if (scheduled || detected)
          NodeAssert.deepEqual(
            (f.snapshots.at(-1) as { id: string }[]).map((e) => e.id),
            scheduled ? ["qa-matrix"] : [],
          );
        f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
        await tick();
        NodeAssert.equal(f.notices.length, detected ? 1 : 0);
        f.helper.emit("meetings.detect.detected", {
          source: "calendar",
          owner: f.calendarOwner(),
          meeting,
        });
        await tick();
        NodeAssert.equal(f.notices.length, (detected ? 1 : 0) + (scheduled ? 1 : 0));
        await f.desktop.dispose();
      }
  },
);

NodeTest.test("a failed meeting operation leaves its reason in the log", async () => {
  // Item 9 of the M5 report: the page only says "Could not record or transcribe audio", so without a reason
  // line the log cannot name the step that failed. Every report() now writes one.
  const lines: string[] = [];
  const f = fixture({ log: (line: string) => lines.push(line) });
  await f.desktop.enable();
  f.deny();
  f.actions().startRecording();
  await tick();
  NodeAssert.ok(
    lines.some((line) => line.startsWith("meeting failed: ")),
    `expected a reason line, got: ${lines.join(" | ")}`,
  );
  NodeAssert.ok(
    lines.some((line) => line.includes("Meeting capture permission required")),
    lines.join(" | "),
  );
  await f.desktop.dispose();
});

NodeTest.test(
  "muting a detected app suppresses its offer while recording and calendar remain independent",
  async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
    const f = fixture();
    await f.desktop.enable();
    const read = await f.desktop.readNotificationPreferences();
    if (read.status !== "ok") throw new Error("Missing snapshot");
    NodeAssert.equal(
      (
        await f.desktop.updateNotificationPreferences(
          { expectedRevision: read.snapshot.revision, silencedAppIds: ["us.zoom.xos"] },
          () => true,
        )
      ).status,
      "ok",
    );
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    NodeAssert.equal(f.notices.length, 0);
    const meeting = {
      notificationEligible: true,
      id: "qa-muted-calendar",
      title: "QA test",
      scheduled_start: "2027-01-05T17:30:00.000Z",
    };
    await f.desktop.updateCalendar([meeting]);
    f.helper.emit("meetings.detect.detected", {
      source: "calendar",
      owner: f.calendarOwner(),
      meeting,
    });
    await tick();
    NodeAssert.equal(f.notices.length, 1);
    await f.desktop.startRecording();
    const active = await f.desktop.readNotificationPreferences();
    if (active.status !== "ok") throw new Error("Missing snapshot");
    NodeAssert.equal(
      (
        await f.desktop.updateNotificationPreferences(
          { expectedRevision: active.snapshot.revision, detectedNotifications: false },
          () => true,
        )
      ).status,
      "ok",
    );
    NodeAssert.equal(f.desktop.recordingState().recording, true);
    NodeAssert.equal(f.calls.includes("cancel"), false);
    await f.desktop.finish();
    const restore = await f.desktop.readNotificationPreferences();
    if (restore.status !== "ok") throw new Error("Missing snapshot");
    const detected = await f.desktop.updateNotificationPreferences(
      { expectedRevision: restore.snapshot.revision, detectedNotifications: true },
      () => true,
    );
    NodeAssert.equal(detected.status, "ok");
    if (detected.status !== "ok") throw new Error("Missing snapshot");
    const restored = await f.desktop.updateNotificationPreferences(
      { expectedRevision: detected.snapshot.revision, silencedAppIds: [] },
      () => true,
    );
    NodeAssert.equal(restored.status, "ok");
    f.helper.emit("meetings.detect.ended", { source: "native", platform: "zoom" });
    await tick();
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    NodeAssert.equal(f.notices.length, 2);
    NodeAssert.equal(f.noticeDetectedApps.at(-1), "us.zoom.xos");
    await f.desktop.dispose();
  },
);

NodeTest.test("an unrelated detected preference does not dismiss a scheduled notice", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
  const f = fixture();
  await f.desktop.enable();
  const meeting = {
    notificationEligible: true,
    id: "qa-pending",
    title: "QA test",
    scheduled_start: "2027-01-05T17:30:00.000Z",
  };
  await f.desktop.updateCalendar([meeting]);
  f.helper.emit("meetings.detect.detected", {
    source: "calendar",
    owner: f.calendarOwner(),
    meeting,
  });
  await tick();
  NodeAssert.equal(f.notices.length, 1);
  const hidden = f.hiddenNotices();
  const read = await f.desktop.readNotificationPreferences();
  if (read.status !== "ok") throw new Error("Missing snapshot");
  NodeAssert.equal(
    (
      await f.desktop.updateNotificationPreferences(
        { expectedRevision: read.snapshot.revision, detectedNotifications: false },
        () => true,
      )
    ).status,
    "ok",
  );
  NodeAssert.equal(f.hiddenNotices(), hidden);
  await f.desktop.dispose();
});

NodeTest.test(
  "notification fresh controller reads lists and updates without activation",
  async () => {
    const f = fixture();
    f.deny();
    try {
      const [read, apps] = await Promise.all([
        f.desktop.readNotificationPreferences(),
        f.desktop.listNotificationApplications(),
      ]);
      NodeAssert.equal(read.status, "ok");
      NodeAssert.equal(apps.status, "ok");
      if (read.status !== "ok") throw new Error("Missing snapshot");
      NodeAssert.equal(
        (
          await f.desktop.updateNotificationPreferences(
            {
              expectedRevision: read.snapshot.revision,
              detectedNotifications: false,
            },
            () => true,
          )
        ).status,
        "ok",
      );
      const saved = await f.desktop.readNotificationPreferences();
      NodeAssert.equal(saved.status, "ok");
      if (saved.status !== "ok") throw new Error("Missing snapshot");
      NodeAssert.equal(saved.snapshot.detectedNotifications, false);
      NodeAssert.equal(saved.snapshot.scheduledNotifications, true);
      NodeAssert.equal(f.desktop.isEnabled(), false);
      NodeAssert.equal(f.desktop.isDetecting(), false);
      NodeAssert.equal(f.views.length, 0);
      NodeAssert.equal(f.snapshots.length, 0);
      NodeAssert.deepEqual(f.calls, []);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "notification initialization fences owner switch during guarded store load",
  async () => {
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let commits = 0;
    const f = fixture({
      preferencesStore: () => ({
        load: async () => defaultMeetingPreferences(),
        save: async () => {},
        loadV2: async (validate) => {
          enter();
          await released;
          await validate();
          commits++;
          return {
            ...defaultMeetingPreferences(),
            version: 2,
            scheduledNotifications: true,
            detectedNotifications: true,
            autoStartDetectedMeetings: false,
            silencedAppIds: [],
          };
        },
      }),
    });
    const reading = f.desktop.readNotificationPreferences();
    await entered;
    f.switchAccount();
    release();
    NodeAssert.equal((await reading).status, "revoked");
    NodeAssert.equal(commits, 0);
    NodeAssert.equal(f.desktop.isEnabled(), false);
    NodeAssert.equal(f.desktop.isDetecting(), false);
    NodeAssert.equal(f.views.length, 0);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "explicit enable after preference initialization uses the saved notification state",
  async () => {
    const f = fixture();
    try {
      const read = await f.desktop.readNotificationPreferences();
      NodeAssert.equal(read.status, "ok");
      if (read.status !== "ok") throw new Error("Missing snapshot");
      const one = await f.desktop.updateNotificationPreferences(
        {
          expectedRevision: read.snapshot.revision,
          scheduledNotifications: false,
        },
        () => true,
      );
      if (one.status !== "ok") throw new Error("Missing update");
      NodeAssert.equal(
        (
          await f.desktop.updateNotificationPreferences(
            {
              expectedRevision: one.snapshot.revision,
              detectedNotifications: false,
            },
            () => true,
          )
        ).status,
        "ok",
      );
      NodeAssert.equal(f.desktop.isEnabled(), false);
      await f.desktop.enable();
      NodeAssert.equal(f.desktop.isEnabled(), true);
      NodeAssert.equal(f.desktop.isDetecting(), false);
      const after = await f.desktop.readNotificationPreferences();
      NodeAssert.equal(after.status, "ok");
      if (after.status !== "ok") throw new Error("Missing snapshot");
      NodeAssert.equal(after.snapshot.scheduledNotifications, false);
      NodeAssert.equal(after.snapshot.detectedNotifications, false);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "rearms inactivity from transcript progress and lets Keep reset both deadlines",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const f = fixture({ testRecordingId: () => "recording-one" });
    const preview = {
      kind: "interim" as const,
      documentId: "qa-recording",
      clientRecordingId: "recording-one",
      track: "microphone" as const,
      seq: 0,
      startMs: 0,
      text: "Hello there",
    };
    let title = "Daily sync";
    let saved = false;
    f.setFetchHook((url) => {
      if (url.includes("get-meeting-note"))
        return Response.json({ note: { id: "qa-recording", title } });
      if (url.includes("list-transcript-segments"))
        return Response.json({
          segments: saved
            ? [
                {
                  ...preview,
                  chunkSeq: 0,
                  source: "microphone",
                  speaker: null,
                  content: "Hello there.",
                },
              ]
            : [],
          hasMore: false,
        });
      if (url.includes("get-recording-transcript-timing"))
        return new Response(null, { status: 403 });
      return undefined;
    });
    try {
      f.setInactivityTimeouts({ warningMs: 60_000, autoStopMs: 120_000 });
      await f.desktop.enable();
      await f.desktop.startRecording();
      await f.desktop.refreshLiveNote();
      t.mock.timers.tick(45_000);
      f.emitTranscript(preview);
      t.mock.timers.tick(45_000);
      const levels = {
        documentId: preview.documentId,
        clientRecordingId: preview.clientRecordingId,
        microphone: 0.05,
        system: 0,
        systemEnabled: true,
        microphoneMuted: null,
        systemMuted: null,
      };
      f.emitAudioLevels(levels);
      NodeAssert.deepEqual(f.surfaceLevels.at(-1), levels);
      f.emitTranscript({ ...preview, clientRecordingId: "old-recording", text: "Stale" });
      f.emitTranscript({
        ...preview,
        kind: "local",
        revision: 1,
        committed: "Hello ",
        tentative: "there.",
      });
      f.emitTranscript({
        ...preview,
        kind: "final",
        segments: [{ startMs: 0, text: "Hello there." }],
      });
      title = "Renamed";
      saved = true;
      await f.desktop.refreshLiveNote();
      NodeAssert.equal(f.views.at(-1)?.liveNote?.title, "Renamed");
      NodeAssert.deepEqual(f.views.at(-1)?.liveNote?.segments, [
        {
          speaker: "You",
          content: "Hello there.",
          source: "microphone",
          startMs: 0,
          clientRecordingId: preview.clientRecordingId,
          chunkSeq: 0,
        },
      ]);
      t.mock.timers.tick(14_999);
      NodeAssert.equal(f.views.at(-1)?.inactivityWarning, undefined);
      t.mock.timers.tick(1);
      NodeAssert.deepEqual(f.views.at(-1)?.inactivityWarning, { autoStopAt: 1_165_000 });

      f.actions().inactivityKeep?.();
      await tick();
      NodeAssert.equal(f.views.at(-1)?.inactivityWarning, undefined);
      t.mock.timers.tick(59_999);
      NodeAssert.equal(f.views.at(-1)?.inactivityWarning, undefined);
      t.mock.timers.tick(1);
      NodeAssert.deepEqual(f.views.at(-1)?.inactivityWarning, { autoStopAt: 1_225_000 });
      NodeAssert.equal(f.calls.includes("stop"), false);
      f.actions().inactivityStop?.();
      await tick();
      NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
      NodeAssert.equal(f.views.at(-1)?.inactivityStop, undefined);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test("a final transcript during Stop cannot arm an inactivity warning", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const f = fixture({ testRecordingId: () => "recording-one" });
  const upload = barrier<void>();
  f.setStopHook(async () => {
    f.flow().onState("stopping");
    f.emitTranscript({
      kind: "final",
      documentId: "qa-recording",
      clientRecordingId: "recording-one",
      track: "microphone",
      seq: 0,
      segments: [{ startMs: 0, text: "Last words" }],
    });
    await upload.wait();
  });
  let stopping: Promise<void> | undefined;
  try {
    f.setInactivityTimeouts({ warningMs: 60_000, autoStopMs: 120_000 });
    await f.desktop.enable();
    await f.desktop.startRecording();
    stopping = f.desktop.finish();
    await upload.entered;
    NodeAssert.equal(f.views.at(-1)?.stopping, true);
    NodeAssert.equal(f.views.at(-1)?.liveNote?.segments[0]?.content, "Last words");
    t.mock.timers.tick(120_000);
    NodeAssert.equal(
      f.views.some((view) => view.inactivityWarning),
      false,
    );
    NodeAssert.deepEqual(f.calls, ["start", "stop"]);
  } finally {
    upload.resolve();
    await stopping;
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "a stopped note cannot expose its inactivity outcome after an account switch",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const f = fixture();
    try {
      f.setInactivityTimeouts({ autoStopMs: 60_000 });
      await f.desktop.enable();
      await f.desktop.startRecordingNote("qa-recording");
      t.mock.timers.tick(60_000);
      await tick();
      NodeAssert.ok(await f.desktop.inactivityOutcome("qa-recording"));
      NodeAssert.equal(await f.desktop.captureSnapshot("qa-recording"), undefined);
      f.switchAccount();
      NodeAssert.equal(await f.desktop.inactivityOutcome("qa-recording"), undefined);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test("a delayed off-record control cannot hold a newer run on the same note", async () => {
  let recordingId = "capture-one";
  const f = fixture({ testRecordingId: () => recordingId });
  const note = "qa-note";
  const current = () => true;
  try {
    await f.desktop.enable();
    await f.desktop.startRecordingNote(note);
    const first = (await f.desktop.captureSnapshot(note))?.clientRecordingId;
    NodeAssert.equal(first, "capture-one");
    NodeAssert.equal(f.views.at(-1)?.offRecordRecordingId, first);
    const delayedRequest = () => f.desktop.requestOffRecord(note, first, current);

    await f.desktop.finishRecordingNote(note, current);
    recordingId = "capture-two";
    await f.desktop.startRecordingNote(note);
    const second = (await f.desktop.captureSnapshot(note))?.clientRecordingId;
    NodeAssert.equal(second, "capture-two");
    const result = await delayedRequest().catch((error: unknown) => error);
    NodeAssert.deepEqual(
      { notice: await f.desktop.offRecordNotice(note), calls: f.calls },
      { notice: undefined, calls: ["start-note", "stop", "start-note"] },
    );
    NodeAssert.equal(f.views.at(-1)?.offRecord, undefined);
    NodeAssert.match(String(result), /This note is not recording/);

    await f.desktop.requestOffRecord(note, second, current);
    const prompt = await f.desktop.offRecordNotice(note);
    NodeAssert.equal(prompt?.kind, "prompt");
    await f.desktop.requestOffRecord(note, second, current);
    NodeAssert.deepEqual(await f.desktop.offRecordNotice(note), prompt);
    NodeAssert.deepEqual(f.calls, ["start-note", "stop", "start-note", "hold:capture-two"]);
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test("off-record requests recheck the page and run after authorizing", async () => {
  const note = "qa-note";
  const recordingId = "capture";
  for (const change of ["navigation", "replacement", "account"] as const) {
    const f = fixture({ testRecordingId: () => recordingId });
    try {
      await f.desktop.enable();
      await f.desktop.startRecordingNote(note);
      let pageCurrent = true;
      const authorization = barrier<Response>();
      f.setFetchHook((url) => {
        if (!url.endsWith("/auth/session")) return;
        f.setFetchHook(undefined);
        return authorization.wait();
      });
      const request = NodeAssert.rejects(
        f.desktop.requestOffRecord(note, recordingId, () => pageCurrent),
        /Meeting session changed|This note is not recording/,
      );
      await authorization.entered;
      if (change === "navigation") pageCurrent = false;
      if (change === "replacement") {
        await f.desktop.finishRecordingNote(note, () => true);
        await f.desktop.startRecordingNote(note);
      }
      if (change === "account") f.switchAccount();
      authorization.resolve(
        Response.json({
          email: "qa@example.invalid",
          userId: change === "account" ? "two" : "one",
          orgId: "org",
        }),
      );
      await request;
      NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
      NodeAssert.equal(f.calls.includes("hold:capture"), false);
    } finally {
      await f.desktop.dispose();
    }
  }
});

NodeTest.test(
  "off-record responses are scoped to the current note and resume that note once",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let recordingId = "capture-one";
    const f = fixture({ testRecordingId: () => recordingId });
    const note = "qa-note";
    const current = () => true;
    try {
      await f.desktop.enable();
      await f.desktop.startRecordingNote(note);
      await f.desktop.requestOffRecord(note, recordingId, current);
      const first = await f.desktop.offRecordNotice(note);
      NodeAssert.ok(first);
      NodeAssert.equal(first?.kind, "prompt");
      NodeAssert.equal(first.keepsAt, 1_030_000);
      await f.desktop.actOnOffRecord("keep", note, first.id, current);
      await f.desktop.requestOffRecord(note, recordingId, current);
      const second = await f.desktop.offRecordNotice(note);
      NodeAssert.ok(second);
      NodeAssert.equal(second?.kind, "prompt");
      NodeAssert.notEqual(first.id, second.id);
      await f.desktop.actOnOffRecord("pause", note, first.id, current);
      await f.desktop.actOnOffRecord("pause", "other-note", second.id, current);
      await f.desktop.actOnOffRecord("pause", note, second.id, () => false);
      NodeAssert.ok(await f.desktop.captureSnapshot(note));
      await f.desktop.actOnOffRecord("pause", note, second.id, current);
      NodeAssert.deepEqual(await f.desktop.offRecordNotice(note), {
        kind: "paused",
        id: second.id,
      });
      NodeAssert.equal(await f.desktop.captureSnapshot(note), undefined);
      await f.desktop.systemWillSleep();
      await f.desktop.actOnOffRecord("resume", note, second.id, current);
      NodeAssert.deepEqual(f.startedNotes, [note]);
      f.desktop.systemDidWake();
      await f.desktop.actOnOffRecord("dismiss", note, second.id, current);
      NodeAssert.deepEqual(await f.desktop.offRecordNotice(note), {
        kind: "paused",
        id: second.id,
        dismissed: true,
      });
      recordingId = "capture-two";
      await Promise.all([
        f.desktop.actOnOffRecord("resume", note, second.id, current),
        f.desktop.actOnOffRecord("resume", note, second.id, current),
      ]);
      NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
      NodeAssert.deepEqual(f.startedNotes, [note, note]);
      NodeAssert.deepEqual(f.calls, [
        "start-note",
        "hold:capture-one",
        "keep:capture-one",
        "hold:capture-one",
        "stop",
        "off_record_requested",
        "start-note",
      ]);
      NodeAssert.equal(f.views.at(-1)?.offRecordRecordingId, "capture-two");
      await f.desktop.requestOffRecord(note, recordingId, current);
      const third = await f.desktop.offRecordNotice(note);
      NodeAssert.ok(third);
      await f.desktop.actOnOffRecord("pause", note, third.id, current);
      await f.desktop.startRecordingNote("new-note");
      NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
      await f.desktop.actOnOffRecord("resume", note, third.id, current);
      NodeAssert.ok(await f.desktop.captureSnapshot("new-note"));
      NodeAssert.deepEqual(f.startedNotes, [note, note, "new-note"]);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "off-record timeout keeps transcribing and call end expires a paused restart",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const f = fixture({ testRecordingId: () => "capture-one" });
    const call = { source: "native", platform: "zoom" };
    const note = "qa-note";
    const current = () => true;
    try {
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      await f.desktop.startRecordingNote(note);
      await f.desktop.requestOffRecord(note, "capture-one", current);
      t.mock.timers.tick(29_999);
      NodeAssert.equal((await f.desktop.offRecordNotice(note))?.kind, "prompt");
      t.mock.timers.tick(1);
      await tick();
      NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
      NodeAssert.deepEqual(f.calls, ["start-note", "hold:capture-one", "keep:capture-one"]);
      await f.desktop.requestOffRecord(note, "capture-one", current);
      const prompt = await f.desktop.offRecordNotice(note);
      NodeAssert.ok(prompt);
      await f.desktop.actOnOffRecord("pause", note, prompt.id, current);
      f.helper.emit("meetings.detect.ended", call);
      await tick();
      t.mock.timers.tick(CALL_END_GRACE_MS - 1);
      NodeAssert.equal((await f.desktop.offRecordNotice(note))?.kind, "paused");
      await f.desktop.actOnOffRecord("resume", note, prompt.id, current);
      t.mock.timers.tick(1);
      NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
      NodeAssert.deepEqual(f.startedNotes, [note]);
      NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test("Stop and quit clear a paused note without starting another capture", async () => {
  for (const stop of ["note", "user", "quit"] as const) {
    const f = fixture({ testRecordingId: () => "capture" });
    const note = "qa-note";
    const current = () => true;
    try {
      await f.desktop.enable();
      await f.desktop.startRecordingNote(note);
      await f.desktop.requestOffRecord(note, "capture", current);
      const prompt = await f.desktop.offRecordNotice(note);
      NodeAssert.ok(prompt);
      await f.desktop.actOnOffRecord("pause", note, prompt.id, current);
      if (stop === "note") await f.desktop.finishRecordingNote(note, current);
      else await f.desktop.finish(stop);
      NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined, stop);
      await f.desktop.actOnOffRecord("resume", note, prompt.id, current);
      NodeAssert.deepEqual(f.startedNotes, [note], stop);
      NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1, stop);
    } finally {
      await f.desktop.dispose();
    }
  }
});

NodeTest.test("publishes the paused Nub only after the off-record finish succeeds", async () => {
  const f = fixture({ testRecordingId: () => "capture" });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const note = "qa-note";
  const current = () => true;
  try {
    await f.desktop.enable();
    await f.desktop.startRecordingNote(note);
    await f.desktop.requestOffRecord(note, "capture", current);
    const prompt = await f.desktop.offRecordNotice(note);
    NodeAssert.ok(prompt);
    f.setStopHook(async () => {
      f.flowState("stopping");
      entered.resolve();
      await release.promise;
      throw new Error("Could not finish recording");
    });
    const pausing = NodeAssert.rejects(
      f.desktop.actOnOffRecord("pause", note, prompt.id, current),
      /Could not finish recording/,
    );
    await entered.promise;
    try {
      NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
      NodeAssert.equal(f.views.at(-1)?.offRecord, undefined);
    } finally {
      release.resolve();
      await pausing;
    }
    NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
    NodeAssert.equal(f.views.at(-1)?.pendingFinish, true);
    f.setStopHook(undefined);
    await f.desktop.finish();
    NodeAssert.deepEqual(f.views.at(-1)?.offRecord, { kind: "paused", id: prompt.id });
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "ending a different call during a failed start preserves the paused note",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const f = fixture({ testRecordingId: () => "capture" });
    const call = { source: "native", platform: "zoom" };
    const other = { source: "native", platform: "teams" };
    const note = "qa-note";
    const current = () => true;
    try {
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      await f.desktop.startRecordingNote(note);
      await f.desktop.requestOffRecord(note, "capture", current);
      const prompt = await f.desktop.offRecordNotice(note);
      NodeAssert.ok(prompt);
      await f.desktop.actOnOffRecord("pause", note, prompt.id, current);
      f.helper.emit("meetings.detect.detected", other);
      await tick();
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      f.setStartHook(async () => {
        entered.resolve();
        await release.promise;
        throw new Error("Capture failed to start");
      });
      const failedStart = NodeAssert.rejects(
        f.desktop.startRecordingNote("other-note", {
          joinUrl: "https://teams.microsoft.com/l/meetup-join/fixture",
        }),
        /Capture failed to start/,
      );
      await entered.promise;
      f.helper.emit("meetings.detect.ended", other);
      await tick();
      t.mock.timers.tick(CALL_END_GRACE_MS);
      release.resolve();
      await failedStart;
      NodeAssert.equal((await f.desktop.offRecordNotice(note))?.kind, "paused");
      f.helper.emit("meetings.detect.ended", call);
      await tick();
      t.mock.timers.tick(CALL_END_GRACE_MS);
      NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test("rediscovering the paused call does not offer to record it again", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const f = fixture({ testRecordingId: () => "capture" });
  const call = { source: "native", platform: "zoom" };
  const note = "qa-note";
  const current = () => true;
  try {
    await f.desktop.enable();
    await f.desktop.startRecordingNote(note);
    await f.desktop.requestOffRecord(note, "capture", current);
    const prompt = await f.desktop.offRecordNotice(note);
    NodeAssert.ok(prompt);
    f.helper.emit("meetings.detect.detected", call);
    await tick();
    await f.desktop.actOnOffRecord("pause", note, prompt.id, current);
    f.helper.emit("meetings.detect.ended", call);
    await tick();
    f.helper.emit("meetings.detect.detected", call);
    await tick();
    t.mock.timers.tick(CALL_END_GRACE_MS);
    NodeAssert.equal((await f.desktop.offRecordNotice(note))?.kind, "paused");
    NodeAssert.deepEqual(f.notices, []);
    NodeAssert.deepEqual(f.startedNotes, [note]);
    f.helper.emit("meetings.detect.ended", call);
    await tick();
    t.mock.timers.tick(CALL_END_GRACE_MS);
    NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test("resuming a paused note stays bound to the rejoined call episode", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const f = fixture({ testRecordingId: () => "capture" });
  const note = "qa-note";
  const current = () => true;
  const call = {
    source: "browser",
    platform: "meet",
    browserBundleId: "com.google.chrome",
    episodeId: "first-call",
    joinUrl: "https://meet.google.com/abc-defg-hij",
  };
  const other = { ...call, episodeId: "second-call" };
  try {
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", call);
    await tick();
    await f.desktop.startRecordingNote(note, { joinUrl: call.joinUrl });
    await f.desktop.requestOffRecord(note, "capture", current);
    const prompt = await f.desktop.offRecordNotice(note);
    NodeAssert.ok(prompt);
    await f.desktop.actOnOffRecord("pause", note, prompt.id, current);

    f.helper.emit("meetings.detect.ended", call);
    await tick();
    t.mock.timers.tick(CALL_END_GRACE_MS - 1);
    f.helper.emit("meetings.detect.detected", other);
    await tick();
    await f.desktop.actOnOffRecord("resume", note, prompt.id, current);
    NodeAssert.deepEqual(f.startedNotes, [note]);

    f.helper.emit("meetings.detect.detected", { ...call, type: "rejoined" });
    await tick();
    t.mock.timers.tick(1);
    await f.desktop.actOnOffRecord("resume", note, prompt.id, current);
    NodeAssert.deepEqual(f.startedNotes, [note, note]);

    f.helper.emit("meetings.detect.ended", other);
    await tick();
    t.mock.timers.tick(CALL_END_GRACE_MS);
    NodeAssert.equal(f.desktop.recordingState().recording, true);
    f.helper.emit("meetings.detect.ended", call);
    await tick();
    t.mock.timers.tick(CALL_END_GRACE_MS);
    await tick();
    NodeAssert.equal(f.desktop.recordingState().recording, false);
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test("a failed Keep leaves the off-record timeout available", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const f = fixture({ testRecordingId: () => "capture" });
  const note = "qa-note";
  const current = () => true;
  try {
    await f.desktop.enable();
    await f.desktop.startRecordingNote(note);
    await f.desktop.requestOffRecord(note, "capture", current);
    const prompt = await f.desktop.offRecordNotice(note);
    NodeAssert.ok(prompt);
    f.setReleaseHook(async () => {
      throw new Error("Could not save recording journal");
    });
    await NodeAssert.rejects(f.desktop.actOnOffRecord("keep", note, prompt.id, current), /journal/);
    f.setReleaseHook(undefined);
    t.mock.timers.tick(30_000);
    await tick();
    NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test("the off-record timeout waits for an in-flight response", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const f = fixture({ testRecordingId: () => "capture" });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const note = "qa-note";
  const current = () => true;
  try {
    await f.desktop.enable();
    await f.desktop.startRecordingNote(note);
    await f.desktop.requestOffRecord(note, "capture", current);
    const prompt = await f.desktop.offRecordNotice(note);
    NodeAssert.ok(prompt);
    f.setReleaseHook(() => {
      entered.resolve();
      return release.promise;
    });
    const keep = NodeAssert.rejects(
      f.desktop.actOnOffRecord("keep", note, prompt.id, current),
      /journal/,
    );
    await entered.promise;
    t.mock.timers.tick(30_000);
    f.setReleaseHook(undefined);
    release.reject(new Error("Could not save recording journal"));
    await keep;
    await tick();
    NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test("a failed off-record hold stops capture without releasing audio", async () => {
  const f = fixture({ testRecordingId: () => "capture" });
  const note = "qa-note";
  try {
    await f.desktop.enable();
    await f.desktop.startRecordingNote(note);
    f.setHoldHook(async () => {
      throw new Error("Could not save recording journal");
    });
    await NodeAssert.rejects(
      f.desktop.requestOffRecord(note, "capture", () => true),
      /journal/,
    );
    NodeAssert.deepEqual(f.calls, ["start-note", "hold:capture", "stop", "off_record_requested"]);
    NodeAssert.equal(await f.desktop.captureSnapshot(note), undefined);
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test("Keep cannot release an audio hold after the account changes", async () => {
  const f = fixture({ testRecordingId: () => "capture" });
  const note = "qa-note";
  const current = () => true;
  try {
    await f.desktop.enable();
    await f.desktop.startRecordingNote(note);
    await f.desktop.requestOffRecord(note, "capture", current);
    const prompt = await f.desktop.offRecordNotice(note);
    NodeAssert.ok(prompt);
    f.switchAccount();
    await NodeAssert.rejects(f.desktop.actOnOffRecord("keep", note, prompt.id, current));
    NodeAssert.equal(f.calls.includes("keep:capture"), false);
    NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test("resuming a stopped note only follows the original active call", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const call = { source: "native", platform: "zoom" };
  const nextCall = { source: "native", platform: "teams" };
  for (const signal of ["active", "ended", "abstained"]) {
    const f = fixture();
    try {
      f.setInactivityTimeouts({ autoStopMs: 60_000 });
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      await f.desktop.startRecording();
      t.mock.timers.tick(60_000);
      await tick();
      const outcome = await f.desktop.inactivityOutcome("qa-recording");
      NodeAssert.ok(outcome);
      if (signal !== "active") {
        f.helper.emit(`meetings.detect.${signal}`, call);
        await tick();
      }
      if (signal === "ended") {
        f.helper.emit("meetings.detect.detected", call);
        await tick();
      }
      await f.desktop.actOnInactivityOutcome("resume", "qa-recording", outcome.id, () => true);
      NodeAssert.equal(f.views.at(-1)?.recording, true);
      if (signal === "abstained") {
        f.helper.emit("meetings.detect.detected", call);
        await tick();
      }
      f.helper.emit("meetings.detect.ended", call);
      await tick();
      t.mock.timers.tick(1_999);
      await tick();
      NodeAssert.deepEqual(f.calls, ["start", "stop", "start-note"], signal);
      t.mock.timers.tick(1);
      await tick();
      if (signal === "active") {
        NodeAssert.deepEqual(f.calls, ["start", "stop", "start-note", "stop"]);
        continue;
      }
      NodeAssert.deepEqual(f.calls, ["start", "stop", "start-note"], signal);
      f.helper.emit("meetings.detect.detected", nextCall);
      await tick();
      f.helper.emit("meetings.detect.ended", nextCall);
      await tick();
      t.mock.timers.tick(CALL_END_GRACE_MS);
      await tick();
      NodeAssert.deepEqual(f.calls, ["start", "stop", "start-note"], signal);
    } finally {
      await f.desktop.dispose();
    }
  }
});

NodeTest.test("a detached resume ignores later episodes on the same platform", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const f = fixture();
  const original = { source: "native", platform: "zoom", episodeId: "original-call" };
  const replacement = { ...original, episodeId: "replacement-call" };
  const later = { ...original, episodeId: "later-call" };
  try {
    f.setInactivityTimeouts({ autoStopMs: 60_000 });
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", original);
    await tick();
    await f.desktop.startRecording();
    t.mock.timers.tick(60_000);
    await tick();
    const outcome = await f.desktop.inactivityOutcome("qa-recording");
    NodeAssert.ok(outcome);

    f.helper.emit("meetings.detect.ended", original);
    f.helper.emit("meetings.detect.detected", replacement);
    await tick();
    await f.desktop.actOnInactivityOutcome("resume", "qa-recording", outcome.id, () => true);
    NodeAssert.equal(f.desktop.recordingState().recording, true);

    for (const call of [replacement, later]) {
      if (call === later) {
        f.helper.emit("meetings.detect.detected", call);
        await tick();
      }
      f.helper.emit("meetings.detect.ended", call);
      await tick();
      t.mock.timers.tick(CALL_END_GRACE_MS);
      await tick();
      NodeAssert.deepEqual(f.calls, ["start", "stop", "start-note"]);
    }
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "a stopped note keeps its outcome while the next reminder and call offer appear",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: scheduledFixtureNow - 60_000 });
    const f = fixture();
    try {
      f.setInactivityTimeouts({ autoStopMs: 60_000 });
      await f.desktop.enable();
      await f.desktop.startRecording();
      t.mock.timers.tick(60_000);
      await tick();
      const outcome = await f.desktop.inactivityOutcome("qa-recording");
      NodeAssert.ok(outcome);
      const event = scheduledOffer("Next meeting");
      await f.desktop.updateCalendar([event]);
      remind(f, event);
      await tick();
      NodeAssert.deepEqual(f.noticeCalendars, [true]);
      f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
      await tick();
      NodeAssert.deepEqual(f.noticeCalendars, [true, false]);
      NodeAssert.deepEqual(await f.desktop.inactivityOutcome("qa-recording"), outcome);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "publishes the idle-stop notice after finish and resumes its document exactly once",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const f = fixture();
    const finishing = barrier<void>();
    try {
      f.setInactivityTimeouts({ autoStopMs: 120_000 });
      f.setStopHook(finishing.wait);
      await f.desktop.enable();
      await f.desktop.startRecordingNote("qa-recording");
      t.mock.timers.tick(120_000);
      await tick();
      NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
      NodeAssert.equal(f.views.at(-1)?.inactivityStop, undefined);
      finishing.resolve();
      await tick();
      const outcome = await f.desktop.inactivityOutcome("qa-recording");
      NodeAssert.ok(outcome);
      NodeAssert.equal(f.views.at(-1)?.recording, false);
      NodeAssert.deepEqual(f.views.at(-1)?.inactivityStop, outcome);
      NodeAssert.equal(outcome.minutes, 2);

      f.setPermissionHook(async () => false);
      await NodeAssert.rejects(
        f.desktop.actOnInactivityOutcome("resume", "qa-recording", outcome.id, () => true),
        /permission required/,
      );
      NodeAssert.deepEqual(await f.desktop.inactivityOutcome("qa-recording"), outcome);
      f.setPermissionHook(async () => true);
      const resume = f.desktop.actOnInactivityOutcome(
        "resume",
        "qa-recording",
        outcome.id,
        () => true,
      );
      f.actions().inactivityResume?.(outcome.id);
      await resume;
      NodeAssert.deepEqual(
        f.calls.filter((call) => call.startsWith("start")),
        ["start-note", "start-note"],
      );
      NodeAssert.equal(await f.desktop.inactivityOutcome("qa-recording"), undefined);
      NodeAssert.equal(f.views.at(-1)?.recording, true);
    } finally {
      finishing.resolve();
      await f.desktop.dispose();
    }
  },
);

NodeTest.test("call end cancels a same-note resume waiting for permission", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const f = fixture();
  const call = { source: "native", platform: "zoom" };
  const permission = barrier<boolean>();
  try {
    f.setInactivityTimeouts({ autoStopMs: 60_000 });
    await f.desktop.enable();
    f.helper.emit("meetings.detect.detected", call);
    await tick();
    await f.desktop.startRecording();
    t.mock.timers.tick(60_000);
    await tick();
    const outcome = await f.desktop.inactivityOutcome("qa-recording");
    NodeAssert.ok(outcome);

    f.setPermissionHook(permission.wait);
    const cancelled = NodeAssert.rejects(
      f.desktop.actOnInactivityOutcome("resume", "qa-recording", outcome.id, () => true),
      /session changed/,
    );
    await permission.entered;
    f.helper.emit("meetings.detect.ended", call);
    await tick();
    permission.resolve(true);
    await cancelled;
    NodeAssert.deepEqual(f.calls, ["start", "stop"]);
    NodeAssert.deepEqual(await f.desktop.inactivityOutcome("qa-recording"), outcome);
  } finally {
    permission.resolve(true);
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "idle-stop notice dismiss and expiry are scoped to the stopped recording",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const f = fixture();
    try {
      f.setInactivityTimeouts({ autoStopMs: 60_000 });
      await f.desktop.enable();
      await f.desktop.startRecording();
      t.mock.timers.tick(60_000);
      await tick();
      const first = await f.desktop.inactivityOutcome("qa-recording");
      NodeAssert.ok(first);
      f.actions().inactivityDismiss?.(first.id);
      await tick();
      NodeAssert.equal(f.views.at(-1)?.inactivityStop, undefined);

      await f.desktop.startRecording();
      t.mock.timers.tick(60_000);
      await tick();
      const second = await f.desktop.inactivityOutcome("qa-recording");
      NodeAssert.ok(second);
      f.actions().inactivityResume?.(first.id);
      f.actions().inactivityDismiss?.(first.id);
      await tick();
      t.mock.timers.tick(30 * 60_000 - 1);
      NodeAssert.equal(f.views.at(-1)?.inactivityStop?.id, second.id);
      t.mock.timers.tick(1);
      NodeAssert.equal(f.views.at(-1)?.inactivityStop, undefined);
      NodeAssert.deepEqual(
        f.calls.filter((call) => call.startsWith("start")),
        ["start", "start"],
      );
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "transcript inactivity takes precedence over the raw silence safeguard when configured",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    for (const enabled of [true, false]) {
      const f = fixture({ testRecordingId: () => "recording-one" });
      try {
        if (enabled) f.setInactivityTimeouts({ warningMs: 360_000 });
        await f.desktop.enable();
        await f.desktop.startRecording();
        t.mock.timers.tick(300_000);
        f.emitSilence("recording-one");
        await tick();
        NodeAssert.equal(f.calls.includes("stop"), !enabled);
        t.mock.timers.tick(60_000);
        NodeAssert.equal(!!f.views.at(-1)?.inactivityWarning, enabled);
      } finally {
        await f.desktop.dispose();
      }
    }
  },
);

NodeTest.test(
  "a quiet call warns, then stops itself, when the timeouts are configured",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const f = fixture();
    await f.desktop.enable();
    // The timeouts have to be configured before the recording starts: starting is the activity that
    // arms them, which is what the original's s3() does after each transcription event.
    f.setInactivityTimeouts({ warningMs: 60_000, autoStopMs: 120_000 });
    await f.desktop.startRecording();
    t.mock.timers.tick(59_000);
    await tick();
    NodeAssert.equal(
      f.views.some((view) => view.inactivityWarning),
      false,
      "no warning before the configured quiet period",
    );
    t.mock.timers.tick(2_000);
    await tick();
    const warning = f.views.findLast((view) => view.inactivityWarning)?.inactivityWarning;
    NodeAssert.deepEqual(
      warning,
      { autoStopAt: 1_000_000 + 120_000 },
      "the warning carries the epoch it will stop at, so the card can name the countdown",
    );
    t.mock.timers.tick(120_000);
    await tick();
    NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1, "it stopped on its own");
    NodeAssert.deepEqual(
      f.views.at(-1)?.inactivityStop,
      await f.desktop.inactivityOutcome("qa-recording"),
      "and the toast says how long",
    );
    const outcome = await f.desktop.inactivityOutcome("qa-recording");
    NodeAssert.ok(outcome);
    NodeAssert.equal(outcome.minutes, 2);
    await f.actions().inactivityResume?.(outcome.id);
    NodeAssert.deepEqual(
      f.calls.filter((call) => call.startsWith("start")),
      ["start", "start-note"],
      "Resume continues the stopped note instead of creating another",
    );
    await f.desktop.dispose();
  },
);

NodeTest.test("the feature stays off when the account configures no timeouts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 3_000_000 });
  const f = fixture({ testRecordingId: () => "recording-one" });
  await f.desktop.enable();
  f.setInactivityTimeouts(undefined);
  await f.desktop.startRecording();
  t.mock.timers.tick(30 * 60_000);
  await tick();
  NodeAssert.equal(
    f.views.some((view) => view.inactivityWarning || view.inactivityStop),
    false,
    "unconfigured leaves nothing showing, like the original",
  );
  await f.desktop.dispose();
});

NodeTest.test(
  "a missing transcription connection names the fix on the pill and marks the timeline once",
  async () => {
    const lines: string[] = [];
    const f = fixture({ log: (line: string) => lines.push(line) });
    await f.desktop.enable();
    await f.desktop.startRecording();
    const blocked = new ChunkUploadError(
      "Meeting chunk upload failed (400): transcription_not_configured",
      true,
      400,
      "transcription_not_configured",
    );
    f.flow().onUploadWarning?.(true, blocked);
    f.flow().onUploadWarning?.(true, blocked);
    await tick();
    NodeAssert.equal(
      f.views.at(-1)?.transcriptionWarning,
      "Transcription paused — reconnect Builder.io in Settings. Audio is kept.",
    );
    f.flow().onUploadWarning?.(
      true,
      new ChunkUploadError("Meeting chunk upload failed (503)", true, 503),
    );
    await tick();
    NodeAssert.equal(
      f.views.at(-1)?.transcriptionWarning,
      "We're having trouble transcribing your meeting.",
    );
    const marks = lines
      .filter((line) => line.includes('"event":"transcription.blocked"'))
      .map((line) => JSON.parse(line.slice("meetings.timeline ".length)) as { reason: string });
    NodeAssert.deepEqual(
      marks.map((entry) => entry.reason),
      ["transcription_not_configured"],
    );
    f.flow().onUploadWarning?.(false);
    await tick();
    NodeAssert.equal(f.views.at(-1)?.transcriptionWarning, undefined);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "a flow error during a recording reaches the widget as a warning, not a hide",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    await f.desktop.startRecording();
    f.flowState("error");
    await tick();
    const view = f.views.findLast((entry) => entry.transcriptionWarning);
    NodeAssert.equal(
      view?.transcriptionWarning,
      "Transcription stopped",
      "the warning reaches the surfaces",
    );
    NodeAssert.equal(view?.recording, false, "and the state itself says the recording stopped");
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "single 401 during recording does not revoke surfaces or discard recording",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    await f.desktop.startRecording();
    NodeAssert.equal(f.desktop.recordingState().recording, true);
    f.setFetchHook(async () => new Response("Unauthorized", { status: 401 }));
    await NodeAssert.rejects(f.desktop.preferences());
    NodeAssert.equal(f.desktop.isEnabled(), true, "single 401 must not revoke owner");
    NodeAssert.equal(f.desktop.recordingState().recording, true, "recording stays active");
    NodeAssert.equal(f.calls.includes("cancel"), false, "recording was not discarded");
    f.setFetchHook(undefined);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "calendar joinUrl binds call platform so Zoom end stops recording even without prior detected event",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-20T18:00:00Z") });
    const f = fixture();
    await f.desktop.enable();
    const meeting = {
      id: "cal-zoom-1",
      title: "Zoom Sync",
      scheduledStart: "2026-11-20T18:00:00.000Z",
      scheduledEnd: "2026-11-20T18:30:00.000Z",
      joinUrl: "https://us02web.zoom.us/j/123456789",
      notificationEligible: true,
    };
    await f.desktop.updateCalendar([meeting]);
    f.helper.emit("meetings.detect.detected", {
      source: "calendar",
      owner: f.calendarOwner(),
      meeting,
    });
    await tick();
    await f.acceptOffer();
    NodeAssert.equal(f.desktop.recordingState().recording, true);
    // Zoom ends without a prior native detected event (e.g., suppressed by cooldown)
    f.helper.emit("meetings.detect.ended", { source: "native", platform: "zoom" });
    await tick();
    t.mock.timers.tick(5_000);
    await tick();
    NodeAssert.equal(f.calls.includes("stop"), true, "bound Zoom call end stopped recording");
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "re-enabling after detection helper disconnect immediately re-pushes cached calendar notifications",
  async () => {
    const f = fixture();
    await f.desktop.enable();
    const meeting = {
      id: "cal-keep-1",
      title: "Team Sync",
      scheduledStart: "2099-01-01T18:00:00.000Z",
      scheduledEnd: "2099-01-01T18:30:00.000Z",
      notificationEligible: true,
    };
    await f.desktop.updateCalendar([meeting]);
    NodeAssert.equal(f.desktop.isDetecting(), true);
    f.helper.emit("disconnected");
    await tick();
    NodeAssert.equal(f.desktop.isDetecting(), false, "helper disconnect drops isDetecting");
    NodeAssert.equal(f.desktop.isEnabled(), true, "owner remains enabled");
    const before = f.snapshots.length;
    await f.desktop.enable();
    NodeAssert.equal(f.desktop.isDetecting(), true, "re-enable restarts helper");
    NodeAssert.equal(f.snapshots.length, before + 1, "cached calendar snapshot re-pushed");
    NodeAssert.deepEqual(
      (f.snapshots.at(-1) as { id: string }[]).map((e) => e.id),
      ["cal-keep-1"],
    );
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "does not start an unlinked recording when resolving the calendar note fails",
  async (t) => {
    const now = Date.UTC(2026, 10, 4, 17);
    t.mock.timers.enable({ apis: ["Date"], now });
    const expectedStart = new Date(now - 60_000).toISOString();
    const lookups: string[][] = [];
    let available = false;
    const f = fixture({
      calendarNoteFor: async (eventId, start) => {
        lookups.push([eventId, start]);
        if (!available) throw new Error("Meeting changed; refresh the menu");
        return "linked-note";
      },
    });
    await f.desktop.enable();
    await f.desktop.updateCalendar([
      {
        notificationEligible: true,
        id: "standup",
        title: "Standup",
        scheduledStart: expectedStart,
        scheduledEnd: new Date(now + 600_000).toISOString(),
      },
    ]);
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    const offer = f.visibleOffer();
    NodeAssert.ok(offer);
    await f.acceptOffer();
    NodeAssert.match(f.errors.at(-1)?.message ?? "", /Meeting changed/);
    NodeAssert.deepEqual(f.startedNotes, []);
    NodeAssert.deepEqual(f.startedTitles, []);
    NodeAssert.strictEqual(f.visibleOffer(), offer);
    NodeAssert.deepEqual(f.notices, ["Standup", "Standup"]);
    available = true;
    await f.acceptOffer();
    NodeAssert.deepEqual(lookups, [
      ["standup", expectedStart],
      ["standup", expectedStart],
    ]);
    NodeAssert.deepEqual(f.startedNotes, ["linked-note"]);
    NodeAssert.deepEqual(f.startedTitles, []);
    await f.desktop.dispose();
  },
);

NodeTest.test(
  "sleep clears inactivity and stops an active recording while leaving an idle one alone",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const f = fixture({ testRecordingId: () => "recording-one" });
    const upload = barrier<void>();
    const transcript = {
      kind: "interim" as const,
      documentId: "qa-recording",
      clientRecordingId: "recording-one",
      track: "microphone" as const,
      seq: 0,
      startMs: 0,
      text: "Last words",
    };
    f.setInactivityTimeouts({ warningMs: 60_000, autoStopMs: 120_000 });
    f.setStopHook(upload.wait);
    let stopping: Promise<void> | undefined;
    try {
      await f.desktop.enable();
      await f.desktop.systemWillSleep();
      NodeAssert.equal(f.calls.includes("stop"), false);
      await NodeAssert.rejects(f.desktop.startRecording(), /Meeting session changed/);
      f.desktop.systemDidWake();
      await f.desktop.startRecording();
      t.mock.timers.tick(60_000);
      NodeAssert.ok(f.views.at(-1)?.inactivityWarning);

      stopping = f.desktop.systemWillSleep();
      NodeAssert.equal(f.views.at(-1)?.inactivityWarning, undefined);
      f.emitTranscript(transcript);
      await upload.entered;
      f.desktop.systemDidWake();
      f.emitTranscript({ ...transcript, seq: 1, text: "Late transcript" });
      const viewsAfterWake = f.views.length;
      t.mock.timers.tick(120_000);
      await tick();
      NodeAssert.equal(
        f.views.slice(viewsAfterWake).some((view) => view.inactivityWarning),
        false,
      );
      upload.resolve();
      await stopping;
      NodeAssert.deepEqual(
        f.calls.filter((value) => value === "start" || value === "stop"),
        ["start", "stop"],
      );
      NodeAssert.equal(await f.desktop.inactivityOutcome("qa-recording"), undefined);
    } finally {
      upload.resolve();
      await stopping;
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "a failed install resumes journal recovery unless system shutdown has begun",
  async (t) => {
    for (const systemShutdown of [false, true]) {
      await t.test(systemShutdown ? "system shutdown" : "update only", async () => {
        const checkpoint = Promise.withResolvers<void>();
        let recoveries = 0;
        let cancellations = 0;
        const f = fixture({
          createFlow: (flow) => ({
            start: async () => {},
            startNew: async () => flow.onState("recording"),
            stop: async () => {},
            discardRecording: async () => {},
            cancel: async () => {},
            dispose: async () => {},
            prepareForcedQuit: () => checkpoint.promise,
            cancelForcedQuit: () => {
              cancellations++;
            },
            recover: async () => {
              recoveries++;
            },
          }),
        });
        try {
          await f.desktop.enable();
          await f.desktop.startRecording();
          const update = f.desktop.prepareForcedQuit("update");
          const failed = f.desktop.cancelForcedQuit();
          if (systemShutdown) NodeAssert.equal(f.desktop.prepareForcedQuit("system"), update);
          checkpoint.resolve();
          await failed;
          if (systemShutdown) {
            NodeAssert.equal(cancellations, 0);
            NodeAssert.equal(recoveries, 1);
            await NodeAssert.rejects(f.desktop.startRecording(), /Meeting session changed/);
          } else {
            NodeAssert.equal(cancellations, 1);
            NodeAssert.equal(recoveries, 2);
            await f.desktop.startRecording();
          }
        } finally {
          checkpoint.resolve();
          await f.desktop.dispose();
        }
      });
    }
  },
);

NodeTest.test(
  "quitting keeps the teardown that follows from discarding a live recording",
  async () => {
    const f = fixture({ testRecordingId: () => "recording-one" });
    await f.desktop.enable();
    await f.desktop.startRecording();
    const quitting = f.desktop.dispose();
    await f.desktop.revoke();
    NodeAssert.equal(
      f.desktop.dispose(),
      quitting,
      "the app's own shutdown waits for the same finish",
    );
    await quitting;
    NodeAssert.equal(f.calls.includes("cancel"), false);
  },
);

NodeTest.test(
  "enabling after a crash finishes the interrupted recording without starting one",
  { timeout: 5000 },
  async (t) => {
    for (const deleted of [false, true]) {
      await t.test(deleted ? "deleted note" : "interrupted recording", async () => {
        const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-launch-"));
        const id = NodeCrypto.randomUUID();
        const journal = NodePath.join(
          stateDir,
          "capture-recordings",
          NodeCrypto.createHash("sha256").update("meeting-notes-2").digest("hex"),
          id,
        );
        await NodeFSP.mkdir(NodePath.dirname(journal), { recursive: true });
        const chunk = { track: "microphone" as const, seq: 0, samples: 16000, uploaded: false };
        const store = await MeetingChunkStore.create(journal, {
          version: 1,
          id,
          documentId: "crashed-note",
          scope: JSON.stringify(["one", "org"]),
          appId: "meeting-notes-2",
          baseUrl: "http://fixture.invalid",
          finalized: false,
          systemAudio: false,
          chunks: [chunk],
        });
        await NodeFSP.writeFile(store.file(chunk), Buffer.alloc(44 + 32000));
        const requests: string[] = [];
        const finished = Promise.withResolvers<void>();
        const deletionReady = Promise.withResolvers<void>();
        const session = {
          fetch: async (url: string) => {
            const pathname = new URL(url).pathname;
            if (pathname === "/_agent-native/auth/session") return auth();
            requests.push(pathname);
            if (pathname === "/_agent-native/actions/finish-meeting-recording") {
              finished.resolve();
              if (deleted)
                return Response.json({ error: { code: "document_deleted" } }, { status: 404 });
            }
            return Response.json({ ok: true, status: "completed" });
          },
        };
        const helper = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
          request: () => Promise<unknown>;
          stop: () => Promise<void>;
        };
        helper.request = async () => ({ started: true });
        helper.stop = async () => {};
        const states: string[] = [];
        const desktop = createMeetingDesktop({
          executable: "fixture",
          stateDir,
          origin: "http://fixture.invalid",
          calendarPolling: false,
          session: () => session,
          selectedNoteId: () => null,
          permissionGranted: async () => true,
          createDetectionHelper: () => helper,
          createHost: () => {
            throw new Error("capture helper spawned");
          },
          preferencesStore: () => ({
            load: async () => defaultMeetingPreferences(),
            save: async () => {},
          }),
          createSurfaces: () => ({
            update: async () => {},
            showAskToRecord: async () => {},
            showEndPrompt: async () => {},
            showReminder: async () => {},
            showQuickChat: async () => {},
            hideNotice() {},
            revoke() {},
            dispose() {},
            enableHotCorner() {},
            sampleCorner: async () => {},
          }),
          onState: (state, reason) => {
            states.push(reason ? `${state}:${reason}` : state);
            if (state === "ready" && reason === "document_deleted") deletionReady.resolve();
          },
          openNote: () => {},
          openNotes: () => {},
          openSettings: () => {},
          onError: () => {},
        });
        try {
          await desktop.enable();
          await finished.promise;
          NodeAssert.deepEqual(requests, [
            "/api/meeting-recording",
            "/_agent-native/actions/finish-meeting-recording",
          ]);
          if (deleted) {
            await deletionReady.promise;
            await NodeAssert.rejects(NodeFSP.stat(journal), { code: "ENOENT" });
          }
          NodeAssert.deepEqual(states, deleted ? ["ready:document_deleted"] : []);
        } finally {
          await desktop.dispose();
          await NodeFSP.rm(stateDir, { recursive: true, force: true });
        }
      });
    }
  },
);

function scheduledOffer(id: string) {
  return {
    id,
    title: id,
    scheduledStart: new Date(scheduledFixtureNow + 60_000).toISOString(),
    scheduledEnd: new Date(scheduledFixtureNow + 600_000).toISOString(),
    joinUrl: "https://meet.google.com/abc-defg-hij",
    notificationEligible: true,
  };
}

function remind(f: ReturnType<typeof fixture>, meeting: ReturnType<typeof scheduledOffer>) {
  f.helper.emit("meetings.detect.detected", {
    source: "calendar",
    owner: f.calendarOwner(),
    meeting,
  });
}

NodeTest.test(
  "a reminder cannot appear after the account changes during the viewed-note lookup",
  async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
    const lookup = barrier<undefined>();
    const f = fixture({ viewedCalendarEvent: lookup.wait });
    try {
      await f.desktop.enable();
      const event = scheduledOffer("original account");
      await f.desktop.updateCalendar([event]);
      remind(f, event);
      await lookup.entered;
      f.switchAccount();
      lookup.resolve(undefined);
      await tick();
      NodeAssert.deepEqual(f.notices, []);
      NodeAssert.equal(f.desktop.isEnabled(), false);
    } finally {
      lookup.resolve(undefined);
      await f.desktop.dispose();
    }
  },
);

NodeTest.test("a reminder rejects a join URL edit during the viewed-note lookup", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
  for (const source of ["calendar", "native"]) {
    const lookup = barrier<undefined>();
    const f = fixture({ viewedCalendarEvent: lookup.wait });
    const call = { source: "native", platform: "zoom" };
    try {
      await f.desktop.enable();
      const old = scheduledOffer("Calendar event");
      const edited = { ...old, joinUrl: "https://meet.google.com/new-link-now" };
      const detect = (event: typeof old) => {
        if (source === "calendar") remind(f, event);
        else f.helper.emit("meetings.detect.detected", call);
      };
      await f.desktop.updateCalendar([old]);
      detect(old);
      await lookup.entered;
      await f.desktop.updateCalendar([edited]);
      lookup.resolve(undefined);
      await tick();
      NodeAssert.deepEqual(f.notices, [], source);
      if (source === "native") {
        f.helper.emit("meetings.detect.ended", call);
        await tick();
      }
      detect(edited);
      await tick();
      NodeAssert.deepEqual(f.noticeJoinUrls, [edited.joinUrl], source);
    } finally {
      lookup.resolve(undefined);
      await f.desktop.dispose();
    }
  }
});

NodeTest.test(
  "editing the join URL hides the displayed reminder for the same occurrence",
  async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
    const f = fixture();
    try {
      await f.desktop.enable();
      const old = scheduledOffer("Calendar event");
      const edited = { ...old, joinUrl: "https://meet.google.com/new-link-now" };
      await f.desktop.updateCalendar([old]);
      remind(f, old);
      await tick();
      NodeAssert.ok(f.visibleOffer());
      await f.desktop.updateCalendar([edited]);
      NodeAssert.equal(f.visibleOffer(), undefined);
      remind(f, edited);
      await tick();
      NodeAssert.deepEqual(f.noticeJoinUrls, [old.joinUrl, edited.joinUrl]);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "invalidates an already displayed calendar reminder when the same event moves",
  async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
    const f = fixture();
    try {
      await f.desktop.enable();
      const old = scheduledOffer("Planning");
      const moved = {
        ...old,
        scheduledStart: new Date(scheduledFixtureNow + 120_000).toISOString(),
      };
      await f.desktop.updateCalendar([old]);
      remind(f, old);
      await tick();
      const stale = f.presentedOffer();
      NodeAssert.ok(stale?.notice);
      await f.desktop.updateCalendar([moved]);
      NodeAssert.equal(f.visibleOffer(), undefined);
      await NodeAssert.rejects(stale.notice.authorize(), /expired/);
      await f.actions().startRecording(stale);
      NodeAssert.deepEqual(f.startedNotes, []);
      NodeAssert.deepEqual(f.startedTitles, []);
      remind(f, moved);
      await tick();
      NodeAssert.deepEqual(f.notices, [old.title, moved.title]);
      NodeAssert.notStrictEqual(f.presentedOffer(), stale);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test("a settings save completes while the viewed-note recheck is pending", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
  const lookup = barrier<undefined>();
  let stall = false;
  const f = fixture({ viewedCalendarEvent: () => (stall ? lookup.wait() : undefined) });
  let saving: Promise<unknown> | undefined;
  try {
    await f.desktop.enable();
    const event = scheduledOffer("Calendar event");
    await f.desktop.updateCalendar([event]);
    remind(f, event);
    await tick();
    NodeAssert.ok(f.visibleOffer());
    stall = true;
    const preferences = await f.desktop.preferences();
    let saved = false;
    saving = f.desktop.updatePreferences({ ...preferences, systemAudio: false }).then(() => {
      saved = true;
    });
    await lookup.entered;
    await tick();
    NodeAssert.equal(saved, true);
    const next = await f.desktop.updatePreferences({
      ...preferences,
      notificationLeadSeconds: 300,
    });
    NodeAssert.equal(next.notificationLeadSeconds, 300);
  } finally {
    lookup.resolve(undefined);
    await saving;
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "turning off both notification switches preserves call-end tracking and the two-second stop",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const endBeforeSave of [false, true]) {
      const f = fixture();
      try {
        await f.desktop.enable();
        const call = { source: "native", platform: "zoom" };
        f.helper.emit("meetings.detect.detected", call);
        await tick();
        await f.desktop.startRecording();
        if (endBeforeSave) {
          f.helper.emit("meetings.detect.ended", call);
          await tick();
        }
        const snapshot = await f.desktop.readNotificationPreferences();
        if (snapshot.status !== "ok") throw new Error("Missing preferences");
        const scheduledOff = await f.desktop.updateNotificationPreferences(
          { expectedRevision: snapshot.snapshot.revision, scheduledNotifications: false },
          () => true,
        );
        if (scheduledOff.status !== "ok") throw new Error("Could not disable scheduled reminders");
        const detectedOff = await f.desktop.updateNotificationPreferences(
          { expectedRevision: scheduledOff.snapshot.revision, detectedNotifications: false },
          () => true,
        );
        NodeAssert.equal(detectedOff.status, "ok");
        if (!endBeforeSave) {
          f.helper.emit("meetings.detect.ended", call);
          await tick();
        }
        t.mock.timers.tick(CALL_END_GRACE_MS - 1);
        await tick();
        NodeAssert.equal(f.desktop.recordingState().recording, true);
        t.mock.timers.tick(1);
        await tick();
        NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
        NodeAssert.equal(f.desktop.isDetecting(), false);
      } finally {
        await f.desktop.dispose();
      }
    }
  },
);

NodeTest.test("a detector disconnect preserves a call-end deadline already received", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  try {
    await f.desktop.enable();
    const call = { source: "native", platform: "zoom" };
    f.helper.emit("meetings.detect.detected", call);
    await tick();
    await f.desktop.startRecording();
    f.helper.emit("meetings.detect.ended", call);
    await tick();
    f.helper.emit("disconnected");
    await tick();
    t.mock.timers.tick(CALL_END_GRACE_MS);
    await tick();
    NodeAssert.equal(f.desktop.recordingState().recording, false);
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test("a repeated end report does not postpone the two-second stop", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  try {
    await f.desktop.enable();
    const call = { source: "native", platform: "zoom" };
    f.helper.emit("meetings.detect.detected", call);
    await tick();
    await f.desktop.startRecording();
    f.helper.emit("meetings.detect.ended", call);
    await tick();
    t.mock.timers.tick(1000);
    f.helper.emit("meetings.detect.ended", call);
    await tick();
    t.mock.timers.tick(999);
    await tick();
    NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 0);
    t.mock.timers.tick(1);
    await tick();
    NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test("surfaces see a busy capture while startup is awaiting permission", async () => {
  const permission = barrier<boolean>();
  const f = fixture();
  try {
    await f.desktop.enable();
    f.setPermissionHook(permission.wait);
    const starting = f.desktop.startRecording();
    await permission.entered;
    NodeAssert.equal(f.surfaceCaptureBusy(), true);
    permission.resolve(true);
    await starting;
    NodeAssert.equal(f.surfaceCaptureBusy(), true);
    await f.desktop.finish();
    NodeAssert.equal(f.surfaceCaptureBusy(), false);
  } finally {
    permission.resolve(false);
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "a failed start keeps a newer calendar reminder instead of restoring the accepted offer",
  async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
    const startup = barrier<void>();
    const f = fixture();
    try {
      await f.desktop.enable();
      const old = scheduledOffer("Accepted event");
      const next = scheduledOffer("Next event");
      await f.desktop.updateCalendar([old, next]);
      remind(f, old);
      await tick();
      f.setStartHook(async () => {
        await startup.wait();
        throw new Error("Capture unavailable");
      });
      const failed = f.acceptOffer();
      await startup.entered;
      remind(f, next);
      await tick();
      const replacement = f.visibleOffer();
      NodeAssert.ok(replacement);
      startup.resolve();
      await failed;
      NodeAssert.match(f.errors.at(-1)?.message ?? "", /Capture unavailable/);
      NodeAssert.deepEqual(f.notices, [old.title, next.title]);
      NodeAssert.strictEqual(f.visibleOffer(), replacement);
      f.setStartHook(undefined);
      await f.acceptOffer();
      NodeAssert.deepEqual(f.startedNotes, [old.title, next.title]);
    } finally {
      startup.resolve();
      await f.desktop.dispose();
    }
  },
);

NodeTest.test("finishing a capture leaves an unrelated calendar reminder visible", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
  const stop = barrier<void>();
  const f = fixture();
  try {
    await f.desktop.enable();
    const old = scheduledOffer("Accepted event");
    const next = scheduledOffer("Next event");
    await f.desktop.updateCalendar([old, next]);
    remind(f, old);
    await tick();
    await f.acceptOffer();
    f.setStopHook(stop.wait);
    const finishing = f.desktop.finish();
    await stop.entered;
    remind(f, next);
    await tick();
    const replacement = f.visibleOffer();
    NodeAssert.ok(replacement);
    stop.resolve();
    await finishing;
    NodeAssert.strictEqual(f.visibleOffer(), replacement);
    await f.acceptOffer();
    NodeAssert.deepEqual(f.startedNotes, [old.title, next.title]);
  } finally {
    stop.resolve();
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "explicitly accepting a different calendar reminder replaces the active recording after it stops",
  async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
    const stop = barrier<void>();
    const started = barrier<void>();
    let linkedNoteAvailable = true;
    const f = fixture({
      calendarNoteFor: async (id) => {
        if (!linkedNoteAvailable) throw new Error("Meeting changed; refresh the menu");
        return id;
      },
    });
    try {
      await f.desktop.enable();
      const first = scheduledOffer("Current event");
      const next = scheduledOffer("Next event");
      await f.desktop.updateCalendar([first, next]);
      remind(f, first);
      await tick();
      await f.acceptOffer();
      remind(f, next);
      await tick();
      const offer = f.visibleOffer();
      NodeAssert.ok(offer);
      NodeAssert.equal(f.surfaceCaptureBusy(offer), false);
      await NodeAssert.rejects(f.desktop.startRecording(), /already recording/);
      linkedNoteAvailable = false;
      await f.acceptOffer();
      NodeAssert.match(f.errors.at(-1)?.message ?? "", /Meeting changed/);
      NodeAssert.equal(f.calls.includes("stop"), false);
      NodeAssert.equal(f.desktop.recordingState().recording, true);
      NodeAssert.strictEqual(f.visibleOffer(), offer);
      linkedNoteAvailable = true;
      f.setStopHook(stop.wait);
      f.setStartHook(started.wait);
      f.actions().startRecording(f.presentedOffer());
      await stop.entered;
      f.actions().startRecording(f.presentedOffer());
      await NodeAssert.rejects(
        f.desktop.startRecordingNote("owned", undefined, undefined, true),
        /capture operation is already in progress/,
      );
      NodeAssert.deepEqual(f.startedNotes, [first.title]);
      NodeAssert.equal(f.surfaceCaptureBusy(offer), true);
      stop.resolve();
      await started.entered;
      NodeAssert.deepEqual(f.startedNotes, [first.title, next.title]);
      started.resolve();
      await tick();
      NodeAssert.equal(f.desktop.recordingState().recording, true);
      NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
    } finally {
      stop.resolve();
      started.resolve();
      await f.desktop.dispose();
    }
  },
);

const captureFixtureNow = 1_000_000;

async function captureFixture(t: NodeTest.TestContext, onError?: () => void) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: captureFixtureNow });
  const stateDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "meeting-capture-"));
  const lines: string[] = [];
  const helperCalls: string[] = [];
  const sessions: { id: string; directory: string }[] = [];
  const readyAfterDeletion = Promise.withResolvers<void>();
  let failStart = false;
  let capturing = false;
  const f = fixture({
    stateDir,
    createFlow: createMeetingFlow,
    ...(onError && { onError }),
    log: (line) => lines.push(line),
    onState: (state, reason) => {
      if (state === "ready" && reason === "document_deleted") readyAfterDeletion.resolve();
    },
    createHost: () => {
      const host = Object.assign(new NodeEvents.EventEmitter(), {
        async request(method: string, params: { recordingId: string; outputDir: string }) {
          helperCalls.push(method);
          if (method === "capture.audio.start") {
            if (failStart) throw new Error("Capture failed to start");
            sessions.push({ id: params.recordingId, directory: params.outputDir });
            capturing = true;
          }
          if (method === "capture.audio.stop") capturing = false;
          return {};
        },
        async stop() {
          capturing = false;
        },
        async terminateSession() {
          capturing = false;
        },
      });
      return host as unknown as CaptureHelperHost;
    },
  });
  t.after(async () => {
    await f.desktop.dispose();
    await NodeFSP.rm(stateDir, { recursive: true, force: true });
  });
  await f.desktop.enable();
  return {
    ...f,
    lines,
    helperCalls,
    sessions,
    readyAfterDeletion: readyAfterDeletion.promise,
    capturing: () => capturing,
    failStart: (value: boolean) => {
      failStart = value;
    },
  };
}

function fakeCaptureChunk(samples = 16_000): Buffer {
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples * 2, 40);
  return bytes;
}

NodeTest.test(
  "Zoom audio rejoin keeps uploading to the same recording until the call ends",
  async (t) => {
    const f = await captureFixture(t);
    const note = "zoom-continuity-note";
    const call = { source: "native", platform: "zoom", episodeId: "zoom-host" };
    const uploads: (FormDataEntryValue | null)[][] = [];
    const finished = Promise.withResolvers<unknown>();
    f.setFetchHook((url, init) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("get-meeting-note"))
        return Response.json({ note: { id: searchParams.get("id") } });
      if (pathname === "/api/meeting-recording" && init?.body instanceof FormData) {
        const { body } = init;
        if (body.get("track") === "microphone")
          uploads.push(["documentId", "clientRecordingId", "seq"].map((key) => body.get(key)));
        return Response.json({ ok: true });
      }
      if (pathname.endsWith("finish-meeting-recording")) {
        finished.resolve(JSON.parse(String(init?.body)));
        return Response.json({ status: "completed" });
      }
    });
    f.helper.emit("meetings.detect.detected", call);
    await tick();
    await f.desktop.startRecordingNote(note);
    const { id, directory } = f.sessions[0]!;
    await NodeFSP.writeFile(
      NodePath.join(directory, "microphone-0-160000.wav"),
      fakeCaptureChunk(160_000),
    );
    t.mock.timers.tick(CALL_END_GRACE_MS + 10_000);
    await tick();
    NodeAssert.equal(f.capturing(), true);
    await NodeFSP.writeFile(NodePath.join(directory, "microphone-1-16000.wav"), fakeCaptureChunk());
    await NodeFSP.writeFile(NodePath.join(directory, "system-0-16000.wav"), fakeCaptureChunk());
    f.helper.emit("meetings.detect.ended", { ...call, type: "ended" });
    await tick();
    t.mock.timers.tick(CALL_END_GRACE_MS);
    await tick();
    NodeAssert.equal(f.capturing(), false);
    await f.desktop.finish();
    NodeAssert.deepEqual(await finished.promise, {
      documentId: note,
      clientRecordingId: id,
      chunkCounts: { microphone: 2, system: 1 },
    });
    NodeAssert.deepEqual(uploads, [
      [note, id, "0"],
      [note, id, "1"],
    ]);
    NodeAssert.deepEqual(f.helperCalls, ["capture.audio.start", "capture.audio.stop"]);
  },
);

NodeTest.test("sleep preserves the off-record hold while Keep is authorizing", async (t) => {
  const f = await captureFixture(t);
  const note = "sleep-note";
  const current = () => true;
  const keepAuthorization = barrier<Response>();
  const uploads: [FormDataEntryValue | null, FormDataEntryValue | null][] = [];
  const finishes: unknown[] = [];
  let authorizeKeep = false;
  f.setFetchHook((url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("get-meeting-note"))
      return Response.json({ note: { id: searchParams.get("id") } });
    if (pathname === "/_agent-native/auth/session" && authorizeKeep) {
      authorizeKeep = false;
      return keepAuthorization.wait();
    }
    if (pathname === "/api/meeting-recording" && init?.body instanceof FormData) {
      uploads.push([init.body.get("track"), init.body.get("seq")]);
      return Response.json({ ok: true });
    }
    if (pathname.endsWith("finish-meeting-recording")) {
      finishes.push(JSON.parse(String(init?.body)));
      return Response.json({ status: "completed" });
    }
  });
  await f.desktop.startRecordingNote(note);
  await f.desktop.refreshLiveNote();
  const { id, directory } = f.sessions[0]!;
  for (const track of ["microphone", "system"])
    await NodeFSP.writeFile(NodePath.join(directory, `${track}-0.part`), fakeCaptureChunk());
  await f.desktop.requestOffRecord(note, id, current);
  const prompt = await f.desktop.offRecordNotice(note);
  NodeAssert.ok(prompt);
  for (const track of ["microphone", "system"])
    await NodeFSP.writeFile(NodePath.join(directory, `${track}-1-16000.wav`), fakeCaptureChunk());

  authorizeKeep = true;
  const keep = f.desktop.actOnOffRecord("keep", note, prompt.id, current);
  await keepAuthorization.entered;
  const sleep = f.desktop.systemWillSleep();
  keepAuthorization.resolve(auth());
  await Promise.all([keep, sleep]);
  f.desktop.systemDidWake();
  NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
  NodeAssert.deepEqual(uploads, [
    ["microphone", "0"],
    ["system", "0"],
  ]);
  NodeAssert.deepEqual(finishes, [
    {
      documentId: note,
      clientRecordingId: id,
      chunkCounts: { microphone: 1, system: 1 },
      reason: "off_record_requested",
    },
  ]);
  NodeAssert.deepEqual(f.helperCalls, ["capture.audio.start", "capture.audio.stop"]);
});

NodeTest.test(
  "wake finishes the sleep journal without starting the capture helper again",
  async (t) => {
    const f = await captureFixture(t);
    const finished = Promise.withResolvers<void>();
    let online = true;
    let uploads = 0;
    let finishes = 0;
    let offlineIdentityChecks = 0;
    f.setFetchHook((url) => {
      const target = new URL(url);
      if (target.pathname.endsWith("get-meeting-note"))
        return Response.json({ note: { id: target.searchParams.get("id") } });
      if (target.pathname === "/_agent-native/auth/session" && !online) {
        offlineIdentityChecks++;
        return new Response(null, { status: 503 });
      }
      if (target.pathname === "/api/meeting-recording") {
        uploads++;
        return Response.json({ ok: true });
      }
      if (target.pathname.endsWith("finish-meeting-recording")) {
        if (finishes++ === 0) {
          online = false;
          throw new TypeError("Transport unavailable");
        }
        return Response.json({ status: "completed" });
      }
    });
    await f.desktop.startRecordingNote("sleep-note");
    await f.desktop.refreshLiveNote();
    const { directory } = f.sessions[0]!;
    await NodeFSP.writeFile(NodePath.join(directory, "microphone-0.part"), fakeCaptureChunk());
    await NodeFSP.writeFile(NodePath.join(directory, "system-0.part"), fakeCaptureChunk());
    const stopping = f.desktop.systemWillSleep();
    NodeAssert.strictEqual(f.desktop.systemWillSleep(), stopping);
    await NodeAssert.rejects(stopping, /Transport unavailable/);
    NodeAssert.equal(f.capturing(), false);
    NodeAssert.equal((await MeetingChunkStore.load(directory)).manifest.finalized, true);

    const previousChecks = offlineIdentityChecks;
    f.setViewHook(() => {
      if (finishes === 2 && !f.desktop.recordingState().pendingFinish) finished.resolve();
    });
    f.desktop.systemDidWake();
    await tick();
    NodeAssert.equal(offlineIdentityChecks, previousChecks + 1);
    online = true;
    t.mock.timers.tick(500);
    await finished.promise;
    NodeAssert.deepEqual(f.helperCalls, ["capture.audio.start", "capture.audio.stop"]);
    NodeAssert.equal(uploads, 2);
    NodeAssert.equal(finishes, 2);
    await NodeAssert.rejects(NodeFSP.stat(directory), { code: "ENOENT" });
  },
);

NodeTest.test("each desktop recording keeps the language selected at startup", async (t) => {
  const f = await captureFixture(t);
  await f.desktop.updatePreferences({ ...(await f.desktop.preferences()), systemAudio: false });
  const begins: unknown[] = [];
  const uploads: unknown[] = [];
  f.setFetchHook((url, init) => {
    const target = new URL(url);
    if (target.pathname.endsWith("/get-meeting-note"))
      return Response.json({ note: { id: target.searchParams.get("id") } });
    if (target.pathname.endsWith("/begin-meeting-recording")) {
      const { clientRecordingId, transcriptionLanguage } = JSON.parse(String(init?.body));
      begins.push([clientRecordingId, transcriptionLanguage]);
      return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
    }
    if (target.pathname === "/api/meeting-recording" && init?.body instanceof FormData) {
      uploads.push([init.body.get("clientRecordingId"), init.body.get("transcriptionLanguage")]);
      return Response.json({ ok: true });
    }
    if (target.pathname.endsWith("/finish-meeting-recording"))
      return Response.json({ status: "completed" });
  });
  const expected = [];
  for (const [language, next] of [
    ["en", "multi"],
    ["multi", "en"],
  ] as const) {
    await f.desktop.startRecordingNote(`note-${language}`);
    const { id, directory } = f.sessions.at(-1)!;
    expected.push([id, language]);
    await f.desktop.updatePreferences({
      ...(await f.desktop.preferences()),
      transcriptionLanguage: next,
    });
    const journal = await MeetingChunkStore.load(directory);
    NodeAssert.equal(journal.manifest.transcriptionLanguage, language);
    await NodeFSP.writeFile(NodePath.join(directory, "microphone-0-16000.wav"), fakeCaptureChunk());
    await f.desktop.finish();
  }
  NodeAssert.deepEqual(begins, expected);
  NodeAssert.deepEqual(uploads, expected);
});

NodeTest.test("restarts off-record transcription with the current language", async (t) => {
  const f = await captureFixture(t);
  const current = () => true;
  const note = "qa-note";
  const begins: unknown[] = [];
  const uploads: unknown[] = [];
  const setLanguage = async (transcriptionLanguage: "en" | "multi") =>
    f.desktop.updatePreferences({
      ...(await f.desktop.preferences()),
      systemAudio: false,
      transcriptionLanguage,
    });
  f.setFetchHook((url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/get-meeting-note"))
      return Response.json({ note: { id: searchParams.get("id") }, role: "owner" });
    if (pathname.endsWith("/begin-meeting-recording")) {
      const { clientRecordingId, transcriptionLanguage } = JSON.parse(String(init?.body));
      begins.push([clientRecordingId, transcriptionLanguage]);
      return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
    }
    if (pathname === "/api/meeting-recording" && init?.body instanceof FormData) {
      uploads.push([
        init.body.get("clientRecordingId"),
        init.body.get("transcriptionLanguage"),
        init.body.get("seq"),
      ]);
      return Response.json({ ok: true });
    }
    if (pathname.endsWith("/finish-meeting-recording"))
      return Response.json({ status: "completed" });
  });
  await setLanguage("multi");
  await f.desktop.startRecordingNote(note);
  for (const next of ["multi", "en"] as const) {
    const { id, directory } = f.sessions.at(-1)!;
    await NodeFSP.writeFile(NodePath.join(directory, "microphone-0-16000.wav"), fakeCaptureChunk());
    await f.desktop.requestOffRecord(note, id, current);
    const prompt = await f.desktop.offRecordNotice(note);
    NodeAssert.ok(prompt);
    await NodeFSP.writeFile(NodePath.join(directory, "microphone-1-16000.wav"), fakeCaptureChunk());
    await f.desktop.actOnOffRecord("pause", note, prompt.id, current);
    if (next === "en") await setLanguage(next);
    await f.desktop.actOnOffRecord("resume", note, prompt.id, current);
    NodeAssert.ok(await f.desktop.captureSnapshot(note));
  }
  const { directory } = f.sessions.at(-1)!;
  await NodeFSP.writeFile(NodePath.join(directory, "microphone-0-16000.wav"), fakeCaptureChunk());
  await f.desktop.finish();

  const ids = f.sessions.map(({ id }) => id);
  NodeAssert.equal(new Set(ids).size, 3);
  const expected = [
    [ids[0], "multi"],
    [ids[1], "multi"],
    [ids[2], "en"],
  ];
  NodeAssert.deepEqual(begins, expected);
  NodeAssert.deepEqual(
    uploads,
    expected.map(([id, language]) => [id, language, "0"]),
  );
});

NodeTest.test(
  "stops and discards the trashed capture once when status and upload both report deletion",
  async (t) => {
    for (const first of ["upload", "status"] as const) {
      await t.test(first, async (subtest) => {
        const f = await captureFixture(subtest);
        const uploadEntered = Promise.withResolvers<void>();
        const uploadReply = Promise.withResolvers<Response>();
        const rejected = () => Response.json({ errorCode: "document_deleted" }, { status: 404 });
        const statusEntered = Promise.withResolvers<void>();
        const statusReply = Promise.withResolvers<Response>();
        let trashed = false;
        let uploads = 0;
        let finishes = 0;
        f.setFetchHook((url, init) => {
          const target = new URL(url);
          if (target.pathname.endsWith("get-meeting-note")) {
            const id = target.searchParams.get("id");
            return Response.json({ note: { id, title: id } });
          }
          if (target.pathname.endsWith("get-meeting-recording-status")) {
            if (trashed) {
              statusEntered.resolve();
              return statusReply.promise;
            }
            return Response.json({
              clientRecordingId: target.searchParams.get("clientRecordingId"),
              terminationReason: null,
              stopRequestedAt: null,
            });
          }
          if (target.pathname.endsWith("list-transcript-segments"))
            return Response.json({ segments: [], hasMore: false });
          if (target.pathname.endsWith("get-recording-transcript-timing"))
            return new Response(null, { status: 404 });
          if (target.pathname === "/api/meeting-recording" && init?.body instanceof FormData) {
            uploads++;
            uploadEntered.resolve();
            return uploadReply.promise;
          }
          if (target.pathname.endsWith("finish-meeting-recording")) finishes++;
          return undefined;
        });

        await f.desktop.startRecordingNote("trash-me");
        await f.desktop.refreshLiveNote();
        const { id, directory } = f.sessions[0]!;
        await NodeFSP.writeFile(
          NodePath.join(directory, "microphone-0-16000.wav"),
          fakeCaptureChunk(),
        );
        await NodeFSP.writeFile(NodePath.join(directory, "system-0-16000.wav"), fakeCaptureChunk());
        const otherId = NodeCrypto.randomUUID();
        const unrelated = NodePath.join(NodePath.dirname(directory), otherId);
        await MeetingChunkStore.create(unrelated, {
          version: 1,
          id: otherId,
          documentId: "unrelated-note",
          scope: JSON.stringify(["another-owner", "org"]),
          appId: "meeting-notes-2",
          baseUrl: "http://fixture.invalid",
          finalized: false,
          chunks: [],
        });
        subtest.mock.timers.tick(0);
        await uploadEntered.promise;
        const requested = Promise.withResolvers<void>();
        f.setViewHook(() => {
          if (timelineOf(f.lines).some(({ event }) => event === "stop.requested"))
            requested.resolve();
        });
        trashed = true;
        subtest.mock.timers.tick(5000);
        await statusEntered.promise;
        const deletionStatus = Response.json({
          clientRecordingId: id,
          terminationReason: "document_deleted",
          stopRequestedAt: null,
        });
        try {
          if (first === "status") statusReply.resolve(deletionStatus);
          else uploadReply.resolve(rejected());
          await requested.promise;
          NodeAssert.equal(f.views.at(-1)?.liveNote, undefined);
          if (first === "status") uploadReply.resolve(rejected());
          else statusReply.resolve(deletionStatus);
          await f.readyAfterDeletion;
        } finally {
          uploadReply.resolve(rejected());
          statusReply.resolve(deletionStatus);
        }
        const stopMarks = () =>
          timelineOf(f.lines).filter(({ event }) => event === "stop.requested");
        NodeAssert.deepEqual(
          stopMarks().map(({ reason, recordingId }) => [reason, recordingId]),
          [["document_deleted", id]],
        );
        subtest.mock.timers.tick(5000);
        await tick();
        NodeAssert.equal(stopMarks().length, 1);
        NodeAssert.equal(f.helperCalls.filter((call) => call === "capture.audio.stop").length, 1);
        NodeAssert.equal(f.capturing(), false);
        NodeAssert.equal(uploads, 1);
        NodeAssert.equal(finishes, 0);
        await NodeAssert.rejects(NodeFSP.stat(directory), /ENOENT/);
        NodeAssert.equal(
          (await MeetingChunkStore.load(unrelated)).manifest.documentId,
          "unrelated-note",
        );

        trashed = false;
        await f.desktop.startRecordingNote("new-note");
        NodeAssert.equal(f.capturing(), true);
        NodeAssert.notEqual(f.sessions[1]?.id, id);
      });
    }
  },
);

NodeTest.test("a finish-only deletion clears the journal and exits recovery", async (t) => {
  const modes = ["first finish", "retry finishing", "inactivity stop"] as const;
  const cases = [404, 409].flatMap((status) => modes.map((mode) => ({ mode, status })));
  for (const { mode, status } of cases) {
    await t.test(`${mode} (${status})`, async (subtest) => {
      const f = await captureFixture(subtest);
      const retry = mode === "retry finishing";
      if (mode === "inactivity stop") f.setInactivityTimeouts({ autoStopMs: 60_000 });
      let finishes = 0;
      let uploads = 0;
      const uploaded = Promise.withResolvers<void>();
      const commitChunk = MeetingChunkStore.prototype.uploaded;
      let committed = 0;
      subtest.mock.method(
        MeetingChunkStore.prototype,
        "uploaded",
        async function (this: MeetingChunkStore, chunk: Parameters<typeof commitChunk>[0]) {
          await commitChunk.call(this, chunk);
          if (++committed === 2) uploaded.resolve();
        },
      );
      f.setFetchHook((url, init) => {
        const target = new URL(url);
        if (target.pathname.endsWith("get-meeting-note"))
          return Response.json({ note: { id: "trash-me", title: "Call" } });
        if (target.pathname === "/api/meeting-recording" && init?.body instanceof FormData) {
          uploads++;
          return Response.json({ finalSegments: [] });
        }
        if (target.pathname.endsWith("finish-meeting-recording")) {
          finishes++;
          NodeAssert.equal(uploads, 2);
          if (retry && finishes === 1) return new Response(null, { status: 503 });
          return Response.json({ errorCode: "document_deleted" }, { status });
        }
        return undefined;
      });
      await f.desktop.startRecordingNote("trash-me");
      const { directory } = f.sessions[0]!;
      await NodeFSP.writeFile(
        NodePath.join(directory, "microphone-0-16000.wav"),
        fakeCaptureChunk(),
      );
      await NodeFSP.writeFile(NodePath.join(directory, "system-0-16000.wav"), fakeCaptureChunk());
      subtest.mock.timers.tick(0);
      await uploaded.promise;
      if (retry) {
        await NodeAssert.rejects(f.desktop.finish(), /finish failed .503./);
        NodeAssert.equal(f.views.at(-1)?.pendingFinish, true);
        await NodeFSP.stat(directory);
      }
      if (mode === "inactivity stop") subtest.mock.timers.tick(60_000);
      else await f.desktop.finish();
      await f.readyAfterDeletion;
      await tick();
      NodeAssert.equal(finishes, retry ? 2 : 1);
      NodeAssert.equal(f.capturing(), false);
      NodeAssert.equal(f.helperCalls.filter((call) => call === "capture.audio.stop").length, 1);
      NodeAssert.equal(f.views.at(-1)?.pendingFinish, false);
      NodeAssert.equal(f.views.at(-1)?.liveNote, undefined);
      NodeAssert.equal(f.views.at(-1)?.inactivityStop, undefined);
      NodeAssert.equal(await f.desktop.inactivityOutcome("trash-me"), undefined);
      await NodeAssert.rejects(NodeFSP.stat(directory), { code: "ENOENT" });
    });
  }
});

NodeTest.test("a permanent upload conflict preserves the two-second call-end stop", async (t) => {
  const f = await captureFixture(t);
  const conflictShown = Promise.withResolvers<void>();
  const call = { source: "native", platform: "zoom" };
  let uploads = 0;
  f.setViewHook(() => {
    if (f.views.at(-1)?.transcriptionWarning === "Transcription stopped") conflictShown.resolve();
  });
  f.setFetchHook((url, init) => {
    if (new URL(url).pathname.endsWith("/get-meeting-note"))
      return Response.json({ note: { id: "conflicted-note", title: "Call" } });
    if (init?.body instanceof FormData) {
      uploads++;
      return Response.json({ errorCode: "recording_conflict", retryable: false }, { status: 409 });
    }
    return undefined;
  });
  f.helper.emit("meetings.detect.detected", call);
  await tick();
  await f.desktop.startRecordingNote("conflicted-note");
  const { directory } = f.sessions[0]!;
  await NodeFSP.writeFile(NodePath.join(directory, "microphone-0-16000.wav"), fakeCaptureChunk());
  f.helper.emit("meetings.detect.ended", call);
  await tick();
  t.mock.timers.tick(0);
  await conflictShown.promise;

  t.mock.timers.tick(1_999);
  await tick();
  NodeAssert.equal(f.capturing(), true);
  t.mock.timers.tick(1);
  await tick();
  NodeAssert.equal(f.capturing(), false);
  await NodeAssert.rejects(f.desktop.finish(), /recording_conflict/);
  NodeAssert.equal(uploads, 1);
  NodeAssert.equal(f.desktop.recordingState().pendingFinish, false);
});

NodeTest.test(
  "quitting after a temporary auth refusal preserves the stopped journal",
  async (t) => {
    const f = await captureFixture(t);
    let refuse = false;
    let finishes = 0;
    f.setFetchHook((url) => {
      if (new URL(url).pathname.endsWith("/get-meeting-note"))
        return Response.json({ note: { id: "offline-note", title: "Call" } });
      if (url.endsWith("/auth/session") && refuse) return new Response(null, { status: 403 });
      if (url.endsWith("/finish-meeting-recording")) {
        finishes++;
        return new Response(null, { status: 503 });
      }
      return undefined;
    });
    await f.desktop.startRecordingNote("offline-note");
    const { directory } = f.sessions[0]!;
    for (const track of ["microphone", "system"]) {
      await NodeFSP.writeFile(NodePath.join(directory, `${track}-0-16000.wav`), fakeCaptureChunk());
    }
    await NodeAssert.rejects(f.desktop.finish(), /finish failed .503./);
    refuse = true;
    await f.desktop.dispose();
    t.mock.timers.tick(120_000);
    NodeAssert.equal(finishes, 1);
    const { manifest } = await MeetingChunkStore.load(directory);
    NodeAssert.equal(manifest.finalized, true);
    NodeAssert.deepEqual(
      manifest.chunks.map(({ uploaded }) => uploaded),
      [true, true],
    );
  },
);

NodeTest.test(
  "a stopped retry checks for note deletion before posting another finish",
  async (t) => {
    const f = await captureFixture(t);
    let deleted = false;
    let finishes = 0;
    let recordingId: string;
    const synced = Promise.withResolvers<void>();
    f.setFetchHook((url) => {
      const target = new URL(url);
      if (new URL(url).pathname.endsWith("/get-meeting-note"))
        return Response.json({ note: { id: "deleted-note", title: "Call" } });
      if (target.pathname.endsWith("/get-meeting-recording-status") && deleted) {
        NodeAssert.equal(target.searchParams.get("documentId"), "deleted-note");
        NodeAssert.equal(target.searchParams.get("clientRecordingId"), recordingId);
        return Response.json({
          clientRecordingId: recordingId,
          terminationReason: "document_deleted",
        });
      }
      if (target.pathname.endsWith("/finish-meeting-recording")) {
        finishes++;
        return finishes === 1
          ? new Response(null, { status: 503 })
          : Response.json({ status: "completed" });
      }
      return undefined;
    });
    await f.desktop.startRecordingNote("deleted-note");
    const { id, directory } = f.sessions[0]!;
    recordingId = id;
    for (const track of ["microphone", "system"]) {
      await NodeFSP.writeFile(NodePath.join(directory, `${track}-0-16000.wav`), fakeCaptureChunk());
    }
    await NodeAssert.rejects(f.desktop.finish(), /finish failed .503./);
    f.setViewHook(() => {
      if (!f.desktop.recordingState().pendingFinish) synced.resolve();
    });
    deleted = true;
    t.mock.timers.tick(60_000);
    await synced.promise;
    NodeAssert.equal(finishes, 1);
    await f.readyAfterDeletion;
    t.mock.timers.tick(120_000);
    NodeAssert.equal(finishes, 1);
    await NodeAssert.rejects(NodeFSP.stat(directory), /ENOENT/);
  },
);

NodeTest.test("a pending widget update cannot swallow the next transcript retry", async (t) => {
  const f = await captureFixture(t);
  const presenting = barrier<void>();
  const finished = Promise.withResolvers<void>();
  let finishes = 0;
  f.setFetchHook((url) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/get-meeting-note"))
      return Response.json({ note: { id: "sync-note", title: "Call" } });
    if (pathname.endsWith("/finish-meeting-recording")) {
      if (++finishes === 1) return new Response(null, { status: 503 });
      finished.resolve();
      return Response.json({ status: "completed" });
    }
    return undefined;
  });
  await f.desktop.startRecordingNote("sync-note");
  const { directory } = f.sessions[0]!;
  for (const track of ["microphone", "system"]) {
    await NodeFSP.writeFile(NodePath.join(directory, `${track}-0-16000.wav`), fakeCaptureChunk());
  }
  f.setViewHook(() => {
    if (f.views.at(-1)?.pendingFinish) return presenting.wait();
  });
  const first = NodeAssert.rejects(f.desktop.finish(), /finish failed .503./);
  try {
    await presenting.entered;
    await tick();
    const stopMarks = () =>
      timelineOf(f.lines).filter(({ event }) => event === "recording.stopping").length;
    NodeAssert.equal(stopMarks(), 1);
    t.mock.timers.tick(60_000);
    NodeAssert.equal(stopMarks(), 2);
  } finally {
    presenting.resolve();
    await first;
  }
  await finished.promise;
  NodeAssert.equal(finishes, 2);
});

NodeTest.test(
  "retries transient transcript sync every minute without reopening capture or resending acknowledged audio",
  async (t) => {
    const f = await captureFixture(t);
    const ready = Promise.withResolvers<void>();
    const retryScheduled = Promise.withResolvers<void>();
    const setTimer = globalThis.setTimeout;
    let retryTimers = 0;
    t.mock.method(globalThis, "setTimeout", ((callback, delay, ...args) => {
      const timer = setTimer(callback, delay, ...args);
      if (delay === 60_000 && ++retryTimers === 2) retryScheduled.resolve();
      return timer;
    }) as typeof setTimeout);
    const uploads: string[] = [];
    const finishes: unknown[] = [];
    const identityReadWhileOffline = Promise.withResolvers<never>();
    const hungIdentity = Promise.withResolvers<Response>();
    let offline = false;
    f.setFetchHook((url, init) => {
      const target = new URL(url);
      if (offline && target.pathname.endsWith("/auth/session")) {
        identityReadWhileOffline.reject(new Error("Failed sync tried to recheck identity offline"));
        return hungIdentity.promise;
      }
      if (target.pathname.endsWith("get-meeting-note"))
        return Response.json({ note: { id: "sync-note", title: "Call" } });
      if (target.pathname === "/api/meeting-recording" && init?.body instanceof FormData) {
        uploads.push(String(init.body.get("track")));
        return Response.json({ finalSegments: [] });
      }
      if (target.pathname.endsWith("finish-meeting-recording")) {
        finishes.push(JSON.parse(String(init?.body)));
        if (finishes.length === 1) {
          offline = true;
          throw new Error("net::ERR_NETWORK_CHANGED");
        }
        if (finishes.length === 2) return new Response(null, { status: 503 });
        return Response.json({ status: "completed" });
      }
      return undefined;
    });
    await f.desktop.startRecordingNote("sync-note");
    const { id, directory } = f.sessions[0]!;
    for (const track of ["microphone", "system"]) {
      await NodeFSP.writeFile(NodePath.join(directory, `${track}-0-16000.wav`), fakeCaptureChunk());
    }

    try {
      await Promise.race([
        NodeAssert.rejects(f.desktop.finish(), /ERR_NETWORK_CHANGED/),
        identityReadWhileOffline.promise,
      ]);
    } finally {
      offline = false;
      hungIdentity.resolve(new Response(null, { status: 503 }));
    }
    NodeAssert.equal(f.capturing(), false);
    NodeAssert.equal(f.views.at(-1)?.pendingFinish, true);
    NodeAssert.equal(retryTimers, 1);
    const { manifest } = await MeetingChunkStore.load(directory);
    NodeAssert.equal(manifest.finalized, true);
    NodeAssert.equal(manifest.chunks.filter(({ uploaded }) => uploaded).length, 2);
    f.setViewHook(() => {
      if (!f.desktop.recordingState().pendingFinish) ready.resolve();
    });

    t.mock.timers.tick(59_999);
    NodeAssert.equal(finishes.length, 1);
    t.mock.timers.tick(1);
    await retryScheduled.promise;
    NodeAssert.equal(finishes.length, 2);
    await NodeAssert.rejects(f.desktop.finish(), /finish failed .503./);
    t.mock.timers.tick(60_000);
    await ready.promise;

    NodeAssert.deepEqual(uploads, ["microphone", "system"]);
    NodeAssert.deepEqual(
      finishes,
      Array.from({ length: 3 }, () => ({
        documentId: "sync-note",
        clientRecordingId: id,
        chunkCounts: { microphone: 1, system: 1 },
      })),
    );
    NodeAssert.equal(f.helperCalls.filter((call) => call === "capture.audio.stop").length, 1);
    NodeAssert.equal(f.sessions.length, 1);
    NodeAssert.equal(f.views.at(-1)?.pendingFinish, false);
    NodeAssert.equal(retryTimers, 2);
    await NodeAssert.rejects(NodeFSP.stat(directory), /ENOENT/);
  },
);

NodeTest.test("retries a stopped pause without uploading held audio", async (t) => {
  const f = await captureFixture(t);
  const shown = Promise.withResolvers<void>();
  const note = "paused-sync-note";
  const current = () => true;
  const uploads: unknown[] = [];
  const finishes: unknown[] = [];
  let pausing = false;
  f.setFetchHook((url, init) => {
    const { pathname } = new URL(url);
    if (pausing && pathname.endsWith("/auth/session")) NodeAssert.equal(f.capturing(), false);
    if (pathname.endsWith("/get-meeting-note"))
      return Response.json({ role: "owner", note: { id: note, title: "Call" } });
    if (pathname === "/api/meeting-recording" && init?.body instanceof FormData) {
      uploads.push([
        init.body.get("clientRecordingId"),
        init.body.get("track"),
        init.body.get("seq"),
      ]);
      return Response.json({ finalSegments: [] });
    }
    if (pathname.endsWith("/finish-meeting-recording")) {
      finishes.push(JSON.parse(String(init?.body)));
      if (finishes.length === 1) return new Response(null, { status: 503 });
      return Response.json({ status: "completed" });
    }
    return undefined;
  });
  await f.desktop.startRecordingNote(note);
  const { id, directory } = f.sessions[0]!;
  for (const track of ["microphone", "system"])
    await NodeFSP.writeFile(NodePath.join(directory, `${track}-0-16000.wav`), fakeCaptureChunk());
  await f.desktop.requestOffRecord(note, id, current);
  const prompt = await f.desktop.offRecordNotice(note);
  NodeAssert.ok(prompt);
  for (const track of ["microphone", "system"])
    await NodeFSP.writeFile(NodePath.join(directory, `${track}-1-16000.wav`), fakeCaptureChunk());

  pausing = true;
  await NodeAssert.rejects(f.desktop.actOnOffRecord("pause", note, prompt.id, current), /503/);
  NodeAssert.equal(f.capturing(), false);
  NodeAssert.equal(f.desktop.recordingState().pendingFinish, true);
  NodeAssert.equal(await f.desktop.offRecordNotice(note), undefined);
  for (const track of ["microphone", "system"])
    await NodeAssert.rejects(
      NodeFSP.stat(NodePath.join(directory, `${track}-1-16000.wav`)),
      /ENOENT/,
    );
  f.setViewHook(() => {
    if (f.views.at(-1)?.offRecord?.kind === "paused") shown.resolve();
  });
  t.mock.timers.tick(60_000);
  await shown.promise;
  NodeAssert.deepEqual(uploads, [
    [id, "microphone", "0"],
    [id, "system", "0"],
  ]);
  const finish = {
    documentId: note,
    clientRecordingId: id,
    chunkCounts: { microphone: 1, system: 1 },
    reason: "off_record_requested",
  };
  NodeAssert.deepEqual(finishes, [finish, finish]);
  NodeAssert.equal(f.desktop.recordingState().pendingFinish, false);
  NodeAssert.equal(f.sessions.length, 1);
  await NodeAssert.rejects(NodeFSP.stat(directory), /ENOENT/);
});

NodeTest.test(
  "discards an abandoned capture only when its own recording status is terminated",
  async (t) => {
    const f = await captureFixture(t);
    let terminatedId: string | undefined;
    const queried: string[] = [];
    f.setFetchHook((url, init) => {
      const target = new URL(url);
      if (target.pathname.endsWith("get-meeting-note"))
        return Response.json({ note: { id: "abandoned-note", title: "Meeting Notes" } });
      if (target.pathname.endsWith("get-meeting-recording-status")) {
        const id = target.searchParams.get("clientRecordingId");
        queried.push(target.searchParams.get("documentId")!);
        NodeAssert.equal(init?.method ?? "GET", "GET");
        return Response.json({
          clientRecordingId: terminatedId ?? id,
          terminationReason: terminatedId ? "document_deleted" : null,
          stopRequestedAt: null,
        });
      }
      if (target.pathname.endsWith("list-transcript-segments"))
        return Response.json({ segments: [], hasMore: false });
      if (target.pathname.endsWith("get-recording-transcript-timing"))
        return new Response(null, { status: 404 });
      return undefined;
    });
    await f.desktop.startRecordingNote("abandoned-note");
    await f.desktop.refreshLiveNote();
    const capture = f.sessions[0]!;
    terminatedId = "stale-recording";
    t.mock.timers.tick(5000);
    await tick();
    NodeAssert.equal(f.capturing(), true);
    terminatedId = capture.id;
    t.mock.timers.tick(5000);
    await f.readyAfterDeletion;
    NodeAssert.deepEqual(queried, ["abandoned-note", "abandoned-note", "abandoned-note"]);
    NodeAssert.deepEqual(
      timelineOf(f.lines)
        .filter(({ event }) => event === "stop.requested")
        .map(({ reason, recordingId }) => [reason, recordingId]),
      [["document_deleted", capture.id]],
    );
    NodeAssert.equal(f.helperCalls.filter((call) => call === "capture.audio.stop").length, 1);
    NodeAssert.equal(f.capturing(), false);
    NodeAssert.equal(f.views.at(-1)?.liveNote, undefined);
    await NodeAssert.rejects(NodeFSP.stat(capture.directory), /ENOENT/);
    NodeAssert.deepEqual(f.errors, []);
  },
);

NodeTest.test(
  "honors the current capture's remote stop even when its transcript read fails",
  async (t) => {
    const verifyOrder = async (subtest: NodeTest.TestContext, first: "note" | "server") => {
      const f = await captureFixture(subtest);
      const uploadEntered = Promise.withResolvers<void>();
      const uploadReply = Promise.withResolvers<Response>();
      const statusEntered = Promise.withResolvers<void>();
      const statusReply = Promise.withResolvers<Response>();
      const stopAccepted = Promise.withResolvers<void>();
      const stopped = Promise.withResolvers<void>();
      let matching = false;
      let transcriptReads = 0;
      let finishes = 0;
      const postStopChunk = () =>
        Response.json({ errorCode: "recording_stopped" }, { status: 409 });
      f.setFetchHook((url, init) => {
        const action = new URL(url).pathname.split("/").at(-1);
        if (action === "get-meeting-recording-status") {
          if (matching) {
            statusEntered.resolve();
            return statusReply.promise;
          }
          return Response.json({
            clientRecordingId: "foreign",
            stopRequestedAt: "2026-01-01T00:00:00.000Z",
            terminationReason: null,
          });
        }
        if (action === "get-meeting-note")
          return Response.json({ note: { id: "current-note", title: "Current note" } });
        if (action === "list-transcript-segments") {
          transcriptReads++;
          return new Response(null, { status: 503 });
        }
        if (action === "meeting-recording" && init?.body instanceof FormData) {
          if (init.body.get("track") === "microphone") {
            uploadEntered.resolve();
            return uploadReply.promise;
          }
          return Response.json({ finalSegments: [] });
        }
        if (action === "finish-meeting-recording") {
          finishes++;
          return Response.json({ status: "completed" });
        }
        return undefined;
      });
      await f.desktop.startRecordingNote("current-note");
      await f.desktop.refreshLiveNote();
      NodeAssert.equal(transcriptReads, 1);
      NodeAssert.equal(f.capturing(), true);

      const { id, directory } = f.sessions[0]!;
      await NodeFSP.writeFile(
        NodePath.join(directory, "microphone-0-16000.wav"),
        fakeCaptureChunk(),
      );
      await NodeFSP.writeFile(NodePath.join(directory, "system-0-16000.wav"), fakeCaptureChunk());
      subtest.mock.timers.tick(0);
      await uploadEntered.promise;
      f.setViewHook(() => {
        if (timelineOf(f.lines).some(({ event }) => event === "stop.requested"))
          stopAccepted.resolve();
        if (!f.desktop.recordingState().recording) stopped.resolve();
      });
      const status = () =>
        Response.json({
          clientRecordingId: id,
          stopRequestedAt: "2026-01-01T00:00:00.000Z",
          terminationReason: null,
        });
      matching = true;
      subtest.mock.timers.tick(5000);
      await statusEntered.promise;
      try {
        if (first === "note") {
          statusReply.resolve(status());
          await stopAccepted.promise;
          NodeAssert.deepEqual(
            timelineOf(f.lines)
              .filter(({ event }) => event === "stop.requested")
              .map(({ reason }) => reason),
            ["note"],
          );
          uploadReply.resolve(postStopChunk());
        } else {
          uploadReply.resolve(postStopChunk());
          await stopAccepted.promise;
          statusReply.resolve(status());
        }
        await stopped.promise;
        NodeAssert.equal(f.helperCalls.filter((call) => call === "capture.audio.stop").length, 1);
        NodeAssert.equal(finishes, 1);
        NodeAssert.deepEqual(
          timelineOf(f.lines)
            .filter(({ event }) => event === "stop.requested")
            .map(({ reason }) => reason),
          [first],
        );
        NodeAssert.deepEqual(f.errors, []);
      } finally {
        uploadReply.resolve(postStopChunk());
        statusReply.resolve(status());
      }
    };
    await t.test("note", (subtest) => verifyOrder(subtest, "note"));
    await t.test("server", (subtest) => verifyOrder(subtest, "server"));
  },
);

NodeTest.test("a stalled status poll does not block transcript refreshes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const f = fixture({ testRecordingId: () => "current" });
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let transcriptReads = 0;
  let statusReads = 0;
  f.setFetchHook((url, init) => {
    const target = new URL(url);
    if (target.pathname.endsWith("get-meeting-recording-status")) {
      statusReads++;
      return new Promise((_, reject) => {
        const signal = init?.signal;
        NodeAssert.ok(signal);
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    }
    if (target.pathname.endsWith("get-meeting-note"))
      return Response.json({ note: { id: "qa-recording", title: "Call" } });
    if (target.pathname.endsWith("list-transcript-segments")) {
      transcriptReads++;
      return Response.json({
        segments: [
          { documentId: "qa-recording", speaker: "Me", content: "Read " + transcriptReads },
        ],
        hasMore: false,
      });
    }
    return undefined;
  });
  f.setViewHook(() => {
    const text = f.views.at(-1)?.liveNote?.segments[0]?.content;
    if (text === "Read 1") first.resolve();
    if (text === "Read 2") second.resolve();
  });
  try {
    await f.desktop.enable();
    await f.desktop.startRecording();
    await first.promise;
    await f.desktop.refreshLiveNote();
    t.mock.timers.tick(5000);
    await second.promise;
    NodeAssert.equal(statusReads, 1);
    NodeAssert.equal(transcriptReads, 2);
    NodeAssert.equal(f.desktop.recordingState().recording, true);
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "a scoped missing recording cannot stop capture via another capture's flags",
  async () => {
    const f = fixture({ testRecordingId: () => "current" });
    const statusRead = Promise.withResolvers<void>();
    f.setFetchHook((url) => {
      const target = new URL(url);
      if (target.pathname.endsWith("get-meeting-recording-status")) {
        statusRead.resolve();
        return Response.json({ errorCode: "not_found" }, { status: 404 });
      }
      if (target.pathname.endsWith("get-meeting-note"))
        return Response.json({
          note: { id: "qa-recording", title: "Call" },
          recordingActive: false,
          transcriptionPending: true,
        });
      if (target.pathname.endsWith("list-transcript-segments"))
        return Response.json({ segments: [], hasMore: false });
      return undefined;
    });
    try {
      await f.desktop.enable();
      await f.desktop.startRecording();
      await statusRead.promise;
      await f.desktop.refreshLiveNote();
      await f.desktop.refreshLiveNote();
      NodeAssert.equal(f.desktop.recordingState().recording, true);
      NodeAssert.equal(f.calls.includes("stop"), false);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "retains saved text while a live-note read fails and recovers on the same capture",
  async () => {
    const lines: string[] = [];
    const f = fixture({ testRecordingId: () => "current", log: (line) => lines.push(line) });
    const offsets: string[] = [];
    const saved = Array.from({ length: 9 }, (_, index) => ({
      documentId: "qa-recording",
      speaker: "Me",
      content: `Saved text ${index}`,
    }));
    let step: "success" | "transcript" | "timing" | "removed" = "success";
    f.setFetchHook((url) => {
      const target = new URL(url);
      const action = target.pathname.split("/").at(-1);
      if (action === "get-meeting-recording-status") return new Response(null, { status: 404 });
      if (action === "get-meeting-note")
        return step === "removed"
          ? new Response(null, { status: 404 })
          : Response.json({ note: { id: "qa-recording", title: "Current note" } });
      if (action === "list-transcript-segments") {
        const offset = target.searchParams.get("offset")!;
        offsets.push(offset);
        return step === "transcript"
          ? new Response(null, { status: 503 })
          : Response.json({ segments: saved.slice(Number(offset)), hasMore: false });
      }
      if (action === "get-recording-transcript-timing")
        return step === "timing"
          ? new Response(null, { status: 503 })
          : Response.json({
              clientRecordingId: "current",
              captureStartedAtUnixMs: 1_000_000,
              firstSystemStartMs: null,
              firstSystemTranscriptAtUnixMs: null,
              basis: "native-capture-start-acknowledged",
            });
      return undefined;
    });
    try {
      await f.desktop.enable();
      await f.desktop.startRecording();
      await f.desktop.refreshLiveNote();
      const last = () => f.views.at(-1)?.liveNote;
      const savedText = last()?.segments.map(({ content }) => content);
      NodeAssert.equal(savedText?.length, 8);
      step = "transcript";
      await f.desktop.refreshLiveNote();
      NodeAssert.equal(last()?.phase, "unavailable");
      NodeAssert.deepEqual(
        last()?.segments.map(({ content }) => content),
        savedText,
      );
      f.emitTranscript({
        kind: "interim",
        documentId: "qa-recording",
        clientRecordingId: "current",
        track: "microphone",
        seq: 1,
        startMs: 10_000,
        text: "Live preview",
      });
      NodeAssert.equal(last()?.phase, "unavailable");
      NodeAssert.equal(last()?.segments.at(-1)?.content, "Live preview");
      step = "timing";
      await f.desktop.refreshLiveNote();
      NodeAssert.equal(last()?.recordingTiming?.basis, "unknown");
      NodeAssert.equal(last()?.segments.at(-2)?.content, "Saved text 8");
      step = "success";
      await f.desktop.refreshLiveNote();
      NodeAssert.equal(last()?.recordingTiming?.clientRecordingId, "current");
      NodeAssert.equal(last()?.phase, "ready");
      NodeAssert.deepEqual(offsets, ["0", "1", "1", "1"]);
      NodeAssert.equal(
        timelineOf(lines).filter(({ event }) => event === "transcript.first").length,
        1,
      );
      step = "removed";
      await f.desktop.refreshLiveNote();
      NodeAssert.deepEqual(last()?.segments, []);
      NodeAssert.equal(f.calls.includes("stop"), false);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test("a calendar replacement revalidates the reminder after finishing", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
  const stop = barrier<void>();
  const logs: string[] = [];
  const f = fixture({ log: (line) => logs.push(line) });
  try {
    await f.desktop.enable();
    const first = scheduledOffer("Current event");
    const next = scheduledOffer("Next event");
    await f.desktop.updateCalendar([first, next]);
    remind(f, first);
    await tick();
    await f.acceptOffer();
    remind(f, next);
    await tick();
    const offer = f.visibleOffer();
    NodeAssert.ok(offer);
    f.setStopHook(stop.wait);
    const switching = f.actions().startRecording(f.presentedOffer());
    await stop.entered;
    await f.desktop.updateCalendar([first]);
    stop.resolve();
    await switching;
    NodeAssert.deepEqual(f.startedNotes, [first.title]);
    NodeAssert.equal(f.visibleOffer(), undefined);
    NodeAssert.equal(f.desktop.recordingState().recording, false);
    NodeAssert.ok(logs.some((line) => line.includes("Meeting notice expired")));
  } finally {
    stop.resolve();
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "restores one intact offer and retries the same note after capture startup fails",
  async (t) => {
    const f = await captureFixture(t);
    const createBodies: unknown[] = [];
    const noteReads: string[] = [];
    f.setFetchHook((url, init) => {
      const target = new URL(url);
      if (target.pathname.endsWith("create-meeting-note")) {
        if (typeof init?.body !== "string") throw new Error("Missing create body");
        createBodies.push(JSON.parse(init.body));
        return Response.json({ note: { id: "created-note" } });
      }
      if (target.pathname.endsWith("get-meeting-note")) {
        const id = target.searchParams.get("id")!;
        noteReads.push(id);
        return Response.json({ note: { id, title: "Created note" } });
      }
      if (target.pathname.endsWith("list-transcript-segments"))
        return Response.json({ segments: [], hasMore: false });
      return undefined;
    });
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    NodeAssert.deepEqual(f.noticeBodies, ["Zoom"]);
    f.failStart(true);
    await f.acceptOffer();
    NodeAssert.match(f.errors.at(-1)?.message ?? "", /Capture failed to start/);
    NodeAssert.equal(f.capturing(), false);
    NodeAssert.deepEqual(f.notices, ["Meeting detected", "Meeting detected"]);
    NodeAssert.deepEqual(f.noticeBodies, ["Zoom", "Zoom"]);
    NodeAssert.deepEqual(f.noticeDetectedApps, ["us.zoom.xos", "us.zoom.xos"]);
    NodeAssert.equal(f.calls.filter((call) => call === "offer-retry").length, 1);
    f.failStart(false);
    await f.acceptOffer();
    NodeAssert.equal(createBodies.length, 1);
    NodeAssert.match(
      (createBodies[0] as { clientCaptureId: string }).clientCaptureId,
      /^[0-9a-f-]+$/,
    );
    NodeAssert.equal(noteReads[0], "created-note");
    NodeAssert.equal(f.sessions.length, 1);
    NodeAssert.deepEqual(f.openReveals, [false]);
  },
);

NodeTest.test(
  "retrying an offer after a lost create response uses the same capture ID",
  async (t) => {
    const f = await captureFixture(t);
    const captureIds: string[] = [];
    f.setFetchHook((url, init) => {
      const target = new URL(url);
      if (target.pathname.endsWith("create-meeting-note")) {
        NodeAssert.equal(typeof init?.body, "string");
        captureIds.push(JSON.parse(init!.body as string).clientCaptureId);
        if (captureIds.length === 1) return new Response(null, { status: 502 });
        return Response.json({ note: { id: "created-note" } });
      }
      if (target.pathname.endsWith("get-meeting-note")) {
        const id = target.searchParams.get("id");
        return Response.json({ note: { id, title: "Created note" } });
      }
      return undefined;
    });
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    await f.acceptOffer();
    NodeAssert.equal(f.sessions.length, 0);
    await f.acceptOffer();
    NodeAssert.equal(f.sessions.length, 1);
    NodeAssert.equal(captureIds.length, 2);
    NodeAssert.match(captureIds[0] ?? "", /^[0-9a-f-]+$/);
    NodeAssert.equal(captureIds[0], captureIds[1]);
  },
);

NodeTest.test(
  "does not repaint an expired, superseded, or revoked offer after start fails",
  async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1000 });
    for (const stale of ["expired", "superseded", "revoked"] as const) {
      const f = fixture();
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
      await tick();
      const permission = Promise.withResolvers<boolean>();
      const entered = Promise.withResolvers<void>();
      f.setPermissionHook(() => {
        entered.resolve();
        return permission.promise;
      });
      f.presentedOffer()!.expiresAt = 2000;
      const starting = f.acceptOffer();
      await entered.promise;
      if (stale === "expired") t.mock.timers.setTime(2000);
      else if (stale === "superseded") {
        f.helper.emit("meetings.detect.detected", { source: "native", platform: "teams" });
        await tick();
      } else await f.desktop.revoke();
      permission.resolve(false);
      await starting;
      NodeAssert.deepEqual(
        f.noticeBodies,
        stale === "superseded" ? ["Zoom", "Microsoft Teams"] : ["Zoom"],
      );
      await f.desktop.dispose();
      t.mock.timers.setTime(1000);
    }
  },
);

NodeTest.test("manual tray start cannot reuse an expired offer's calendar note", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: scheduledFixtureNow });
  const linked: string[] = [];
  const f = fixture({
    calendarNoteFor: async (event) => {
      linked.push(event);
      return "linked";
    },
  });
  const permission = barrier<boolean>();
  try {
    await f.desktop.enable();
    const event = scheduledOffer("Calendar event");
    await f.desktop.updateCalendar([event]);
    remind(f, event);
    await tick();
    const offer = f.presentedOffer();
    NodeAssert.ok(offer);
    offer.expiresAt = scheduledFixtureNow + 1000;
    f.setPermissionHook(permission.wait);
    const starting = f.acceptOffer();
    await permission.entered;
    t.mock.timers.setTime(offer.expiresAt);
    permission.resolve(false);
    await starting;
    f.setPermissionHook(undefined);

    NodeAssert.equal(f.visibleOffer(), undefined);
    await f.actions().startRecording();
    NodeAssert.deepEqual(linked, []);
    NodeAssert.deepEqual(f.startedTitles, [""]);
    NodeAssert.equal(f.calls.includes("start-note"), false);
    await f.desktop.finish();

    const newer = scheduledOffer("Newer calendar event");
    await f.desktop.updateCalendar([newer]);
    remind(f, newer);
    await tick();
    const newerOffer = f.visibleOffer();
    NodeAssert.ok(newerOffer);
    await f.actions().startRecording();
    NodeAssert.deepEqual(linked, []);
    NodeAssert.deepEqual(f.startedTitles, ["", ""]);
    NodeAssert.equal(f.visibleOffer(), newerOffer);
  } finally {
    permission.resolve(false);
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "automatic acceptance requires an opted-in current call and granted capture policy",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let policyGranted = true;
    const f = fixture({ canAutoStartCapture: () => policyGranted });
    const call = { source: "native", platform: "zoom" };
    const startup = barrier<void>();
    const startupBeforeLock = barrier<void>();
    const setOptIn = async (value: boolean) => {
      const read = await f.desktop.readNotificationPreferences();
      if (read.status !== "ok") throw new Error("Missing notification settings");
      NodeAssert.equal(
        (
          await f.desktop.updateNotificationPreferences(
            { expectedRevision: read.snapshot.revision, autoStartDetectedMeetings: value },
            () => true,
          )
        ).status,
        "ok",
      );
    };
    try {
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      NodeAssert.equal(f.autoStartOffers.at(-1), false);
      f.actions().startRecording(f.presentedOffer(), true);
      await tick();
      NodeAssert.equal(f.calls.includes("start"), false);
      f.helper.emit("meetings.detect.ended", call);
      await tick();

      await setOptIn(true);
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      NodeAssert.equal(f.autoStartOffers.at(-1), true);
      const eligible = f.presentedOffer();
      NodeAssert.ok(eligible);
      policyGranted = false;
      f.actions().startRecording(eligible, true);
      await tick();
      NodeAssert.equal(f.calls.includes("start"), false);

      policyGranted = true;
      await setOptIn(false);
      f.actions().startRecording(eligible, true);
      await tick();
      NodeAssert.equal(f.calls.includes("start"), false);
      f.helper.emit("meetings.detect.ended", call);
      await tick();
      await setOptIn(true);
      f.helper.emit("meetings.detect.detected", call);
      await tick();

      f.setPermissionHook(async () => {
        throw new Error("Automatic capture must not prompt");
      });
      f.setStartHook(startup.wait);
      const cancelled = f.actions().startRecording(f.presentedOffer(), true);
      await startup.entered;
      f.helper.emit("meetings.detect.ended", call);
      await tick();
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      startup.resolve();
      await cancelled;
      NodeAssert.equal(f.desktop.recordingState().recording, false);

      f.helper.emit("meetings.detect.ended", call);
      await tick();
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      f.setStartHook(startupBeforeLock.wait);
      const locked = f.actions().startRecording(f.presentedOffer(), true);
      await startupBeforeLock.entered;
      f.desktop.lockScreen();
      await f.desktop.unlockScreen();
      startupBeforeLock.resolve();
      await locked;
      NodeAssert.equal(f.desktop.recordingState().recording, false);

      f.setStartHook(undefined);
      f.helper.emit("meetings.detect.ended", call);
      await tick();
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      await f.actions().startRecording(f.presentedOffer(), true);
      NodeAssert.equal(f.desktop.recordingState().recording, true);
      f.helper.emit("meetings.detect.ended", call);
      await tick();
      t.mock.timers.tick(1999);
      NodeAssert.equal(f.desktop.recordingState().recording, true);
      t.mock.timers.tick(1);
      await tick();
      NodeAssert.equal(f.desktop.recordingState().recording, false);
    } finally {
      startup.resolve();
      startupBeforeLock.resolve();
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "stops only the current recording when a calendar boundary makes policy deny it",
  async (t) => {
    const f = await captureFixture(t);
    const boundary = captureFixtureNow + 4_000;
    const initial = Promise.withResolvers<void>();
    const staleRead = Promise.withResolvers<void>();
    const staleReply = Promise.withResolvers<Response>();
    const shown = Promise.withResolvers<void>();
    const requests: string[] = [];
    let firstId: string | undefined;
    f.setPolicyHook(async (decision) => {
      NodeAssert.equal(decision.outcome, "block");
      NodeAssert.equal(f.capturing(), false);
      shown.resolve();
      return false;
    });
    f.setFetchHook((url) => {
      const target = new URL(url);
      const action = target.pathname.split("/").at(-1);
      if (action === "get-meeting-note")
        return Response.json({
          note: { id: target.searchParams.get("id"), title: "Calendar note" },
        });
      if (action === "authorize-meeting-recording")
        return Response.json({ authorization: "grant" });
      if (action === "begin-meeting-recording")
        return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
      if (action === "finish-meeting-recording") return Response.json({ status: "completed" });
      if (action === "meeting-recording") return Response.json({ finalSegments: [] });
      if (action !== "get-meeting-recording-status") return;
      const id = target.searchParams.get("clientRecordingId")!;
      firstId ??= id;
      NodeAssert.equal(target.searchParams.get("evaluatePolicy"), "1");
      requests.push(id);
      if (id === firstId && requests.length === 2) {
        staleRead.resolve();
        return staleReply.promise;
      }
      if (requests.length === 4)
        return Response.json({
          clientRecordingId: id,
          policy: { outcome: "block", calendarActive: true },
        });
      initial.resolve();
      const nextBoundaryAtUnixMs = id === firstId ? boundary : boundary + 1_000;
      return Response.json({
        clientRecordingId: id,
        policy: { outcome: "allow", nextBoundaryAtUnixMs },
      });
    });

    const writeAudio = async (index: number) => {
      for (const track of ["microphone", "system"])
        await NodeFSP.writeFile(
          NodePath.join(f.sessions[index]!.directory, `${track}-0-16000.wav`),
          fakeCaptureChunk(),
        );
    };
    await f.desktop.startRecordingNote("first-note");
    await writeAudio(0);
    await initial.promise;
    await tick();
    t.mock.timers.tick(4099);
    await tick();
    NodeAssert.equal(requests.length, 1);
    NodeAssert.equal(f.capturing(), true);
    t.mock.timers.tick(1);
    await tick();
    NodeAssert.equal(requests.length, 2);
    await staleRead.promise;
    await f.desktop.finish();
    await f.desktop.startRecordingNote("second-note");
    await tick();
    const secondId = f.sessions[1]!.id;
    staleReply.resolve(Response.json({ clientRecordingId: firstId, policy: { outcome: "block" } }));
    await tick();
    t.mock.timers.tick(999);
    await tick();
    NodeAssert.equal(f.capturing(), true);
    NodeAssert.equal(requests.length, 3);
    t.mock.timers.tick(1);
    await tick();
    NodeAssert.equal(requests.length, 4);
    await shown.promise;
    NodeAssert.deepEqual(requests.slice(1), [firstId, secondId, secondId]);
    NodeAssert.deepEqual(
      timelineOf(f.lines)
        .filter(({ reason }) => reason === "calendar-policy")
        .map(({ recordingId }) => recordingId),
      [secondId],
    );
    NodeAssert.equal(f.helperCalls.filter((call) => call === "capture.audio.stop").length, 2);
    NodeAssert.deepEqual(f.errors, []);
  },
);

NodeTest.test(
  "a runtime confirmation restarts only through a fresh authorization for the accepted rule",
  async (t) => {
    for (const resume of [
      "approve",
      "changed rule",
      "changed outcome",
      "changed overlap",
      "changed calendar",
      "aborted answer",
      "missing authorization",
      "decline",
    ] as const) {
      await t.test(resume, async (t) => {
        const error = Promise.withResolvers<void>();
        const f = await captureFixture(t, error.resolve);
        const prompt = Promise.withResolvers<void>();
        const answer = Promise.withResolvers<boolean>();
        const restarted = Promise.withResolvers<void>();
        const renewed = Promise.withResolvers<void>();
        const authorizations: Record<string, unknown>[] = [];
        let statusChecks = 0;
        let prompts = 0;
        let recording = false;
        f.setPolicyHook(async (decision) => {
          prompts++;
          NodeAssert.equal(f.capturing(), false);
          if (
            decision.ruleKey === "changed" ||
            decision.outcome === "override" ||
            decision.concurrentEvent?.title === "Another meeting"
          ) {
            renewed.resolve();
            return false;
          }
          prompt.resolve();
          return answer.promise;
        });
        f.setViewHook(() => {
          if (f.sessions.length === 2 && f.desktop.recordingState().recording) restarted.resolve();
          if (f.desktop.recordingState().recording) recording = true;
        });
        f.setFetchHook((url, init) => {
          const target = new URL(url);
          const action = target.pathname.split("/").at(-1);
          if (action === "get-meeting-note")
            return Response.json({ note: { id: target.searchParams.get("id") }, role: "owner" });
          if (action === "finish-meeting-recording") return Response.json({ status: "completed" });
          if (action === "begin-meeting-recording")
            return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
          if (action === "authorize-meeting-recording") {
            const request = JSON.parse(String(init?.body));
            authorizations.push(request);
            if (!recording || request.acknowledgement)
              return Response.json({ authorization: "grant" });
            if (resume === "missing authorization") return new Response(null, { status: 404 });
            return Response.json(
              {
                errorCode: "transcribing_confirmation_required",
                details: {
                  outcome: resume === "changed outcome" ? "override" : "confirm",
                  ruleKey: resume === "changed rule" ? "changed" : "calendar-rule",
                  challenge: "new-attempt",
                  ...(resume === "changed overlap" && {
                    concurrentEvent: { title: "Another meeting" },
                  }),
                },
              },
              { status: 409 },
            );
          }
          if (action === "get-meeting-recording-status") {
            statusChecks++;
            return Response.json({
              clientRecordingId: target.searchParams.get("clientRecordingId"),
              policy:
                statusChecks === 2
                  ? {
                      outcome: "confirm",
                      ruleKey: "calendar-rule",
                      ...(resume === "changed overlap" && {
                        concurrentEvent: { title: "Calendar event" },
                      }),
                    }
                  : { outcome: "allow" },
            });
          }
          return;
        });
        await f.desktop.startRecordingNote("policy-note");
        await tick();
        await f.desktop.updateCalendar([{ id: "overlap", title: "Calendar event" }]);
        await tick();
        NodeAssert.equal(statusChecks, 2);
        await prompt.promise;
        NodeAssert.equal(f.sessions.length, 1);
        NodeAssert.equal(authorizations.length, 1);
        if (resume === "changed calendar") {
          await f.desktop.updateCalendar([{ id: "other-overlap", title: "Another meeting" }]);
        }
        if (resume === "aborted answer") {
          f.desktop.lockScreen();
          await f.desktop.unlockScreen();
        }
        let resumePermissionChecks = 0;
        f.setPermissionHook(async () => {
          resumePermissionChecks++;
          return true;
        });
        answer.resolve(resume !== "decline");
        if (resume === "approve") {
          await restarted.promise;
          NodeAssert.equal(prompts, 1);
          NodeAssert.equal(f.sessions.length, 2);
          const attempt = { documentId: "policy-note", clientRecordingId: f.sessions[1]!.id };
          NodeAssert.deepEqual(authorizations.slice(1), [
            attempt,
            { ...attempt, acknowledgement: "new-attempt" },
          ]);
        } else {
          if (
            resume === "changed rule" ||
            resume === "changed outcome" ||
            resume === "changed overlap"
          ) {
            await Promise.race([renewed.promise, restarted.promise]);
            NodeAssert.equal(prompts, 2);
          }
          if (resume === "missing authorization") {
            await Promise.race([error.promise, restarted.promise]);
            NodeAssert.equal(f.errors.length, 1);
          }
          await tick();
          NodeAssert.equal(f.sessions.length, 1);
          const stillCurrent =
            resume !== "decline" && resume !== "changed calendar" && resume !== "aborted answer";
          NodeAssert.equal(resumePermissionChecks, Number(stillCurrent));
          NodeAssert.equal(authorizations.length, stillCurrent ? 2 : 1);
        }
      });
    }
  },
);

NodeTest.test(
  "refreshes policy on the jittered cadence and holds capture while policy is unavailable",
  async (t) => {
    t.mock.method(Math, "random", () => 0.5);
    const f = await captureFixture(t);
    const held = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    let evaluations = 0;
    let authorizations = 0;
    f.setPolicyHook(async (decision, signal) => {
      NodeAssert.equal(decision.outcome, "unavailable");
      NodeAssert.equal(f.capturing(), false);
      held.resolve();
      return new Promise((resolve) =>
        signal.addEventListener("abort", () => resolve(false), { once: true }),
      );
    });
    f.setViewHook(() => {
      if (f.sessions.length === 2 && f.desktop.recordingState().recording) resumed.resolve();
    });
    f.setFetchHook((url) => {
      const target = new URL(url);
      const action = target.pathname.split("/").at(-1);
      if (action === "get-meeting-note")
        return Response.json({ note: { id: target.searchParams.get("id") }, role: "owner" });
      if (action === "authorize-meeting-recording") {
        authorizations++;
        return Response.json({ authorization: "grant" });
      }
      if (action === "begin-meeting-recording")
        return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
      if (action === "finish-meeting-recording") return Response.json({ status: "completed" });
      if (action !== "get-meeting-recording-status") return;
      const evaluate = target.searchParams.has("evaluatePolicy");
      if (evaluate) evaluations++;
      return Response.json({
        clientRecordingId: target.searchParams.get("clientRecordingId"),
        ...(evaluate ? { policy: { outcome: evaluations === 2 ? "unavailable" : "allow" } } : {}),
      });
    });

    await f.desktop.startRecordingNote("policy-note");
    await tick();
    t.mock.timers.tick(602_499);
    await tick();
    NodeAssert.equal(evaluations, 1);
    NodeAssert.equal(f.capturing(), true);
    t.mock.timers.tick(1);
    await tick();
    NodeAssert.equal(evaluations, 2);
    await held.promise;
    t.mock.timers.tick(4_999);
    await tick();
    NodeAssert.equal(authorizations, 1);
    NodeAssert.equal(f.capturing(), false);
    t.mock.timers.tick(1);
    await resumed.promise;
    NodeAssert.equal(authorizations, 2);
    NodeAssert.equal(f.sessions.length, 2);
  },
);

NodeTest.test(
  "stops before showing a policy change returned by recording registration",
  async (t) => {
    for (const pageStillCurrent of [true, false])
      await t.test(pageStillCurrent ? "same note" : "navigated away", async (t) => {
        const f = await captureFixture(t);
        const shown = Promise.withResolvers<void>();
        const answer = Promise.withResolvers<boolean>();
        let pageCurrent = true;
        let resumePermissionChecks = 0;
        const authorizations: Record<string, unknown>[] = [];
        const registrations: Record<string, unknown>[] = [];
        const restarted = Promise.withResolvers<void>();
        f.setPolicyHook(async (decision) => {
          NodeAssert.equal(decision.outcome, "confirm");
          NodeAssert.equal(f.capturing(), false);
          NodeAssert.equal(f.sessions.length, 1);
          shown.resolve();
          return answer.promise;
        });
        f.setViewHook(() => {
          if (f.sessions.length === 2 && f.desktop.recordingState().recording) restarted.resolve();
        });
        f.setFetchHook((url, init) => {
          const target = new URL(url);
          const action = target.pathname.split("/").at(-1);
          if (action === "get-meeting-note")
            return Response.json({ note: { id: target.searchParams.get("id") }, role: "owner" });
          if (action === "authorize-meeting-recording") {
            const input = JSON.parse(String(init?.body));
            authorizations.push(input);
            if (!registrations.length || input.acknowledgement === "current-rule") {
              return Response.json({ authorization: "grant" });
            }
            return Response.json(
              {
                errorCode: "transcribing_confirmation_required",
                details: { outcome: "confirm", ruleKey: "updated", challenge: "current-rule" },
              },
              { status: 409 },
            );
          }
          if (action === "begin-meeting-recording") {
            registrations.push(JSON.parse(String(init?.body)));
            if (registrations.length === 1)
              return Response.json(
                {
                  errorCode: "transcribing_confirmation_required",
                  details: { outcome: "confirm", ruleKey: "updated" },
                },
                { status: 409 },
              );
            return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
          }
          return;
        });
        await f.desktop.startRecordingNote("policy-note", undefined, () => pageCurrent);
        NodeAssert.equal(f.capturing(), false);
        await shown.promise;
        f.setPermissionHook(async () => {
          resumePermissionChecks++;
          return true;
        });
        pageCurrent = pageStillCurrent;
        answer.resolve(true);
        if (!pageStillCurrent) {
          await tick();
          NodeAssert.equal(resumePermissionChecks, 0);
          NodeAssert.equal(authorizations.length, 1);
          NodeAssert.equal(f.capturing(), false);
          return;
        }
        await restarted.promise;
        NodeAssert.deepEqual(
          authorizations.map((request) => request.clientRecordingId),
          [f.sessions[0]!.id, f.sessions[1]!.id, f.sessions[1]!.id],
        );
        NodeAssert.equal(authorizations[2]!.acknowledgement, "current-rule");
      });
  },
);

NodeTest.test(
  "reads and stops a current Labs recording with the existing status contract",
  async (t) => {
    const f = await captureFixture(t);
    const reads: [string, string][] = [];
    const firstStatus = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    const prompts: string[] = [];
    let stop = false;
    f.setPolicyHook(async ({ outcome }) => {
      prompts.push(outcome);
      return false;
    });
    f.setFetchHook((url, init) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/get-meeting-note"))
        return Response.json({ note: { id: searchParams.get("id") }, role: "owner" });
      if (pathname.endsWith("/authorize-meeting-recording")) {
        return Response.json(
          { statusCode: 404, statusMessage: `Cannot find any route matching [POST] ${url}` },
          { status: 404 },
        );
      }
      if (pathname.endsWith("/begin-meeting-recording"))
        return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
      if (pathname.endsWith("/get-meeting-recording-status")) {
        reads.push(...searchParams);
        firstStatus.resolve();
        return Response.json({
          clientRecordingId: f.sessions[0]!.id,
          stopRequestedAt: stop ? "2026-11-26T12:00:00Z" : null,
          terminationReason: null,
        });
      }
      if (pathname === "/api/meeting-recording") return Response.json({ finalSegments: [] });
      if (pathname.endsWith("/finish-meeting-recording")) {
        NodeAssert.deepEqual(JSON.parse(String(init?.body)), {
          documentId: "legacy",
          clientRecordingId: f.sessions[0]!.id,
          chunkCounts: { microphone: 1, system: 1 },
        });
        finished.resolve();
        return Response.json({
          recording: { status: "completed" },
          missingCount: { microphone: 0, system: 0 },
        });
      }
    });
    await f.desktop.startRecordingNote("legacy");
    await firstStatus.promise;
    for (const track of ["microphone", "system"])
      await NodeFSP.writeFile(
        NodePath.join(f.sessions[0]!.directory, `${track}-0-16000.wav`),
        fakeCaptureChunk(),
      );
    await tick();
    await f.desktop.updateCalendar([{ id: "overlap", title: "Calendar event" }]);
    NodeAssert.equal(f.capturing(), true);
    stop = true;
    t.mock.timers.tick(5_000);
    await finished.promise;
    const scope = [
      ["documentId", "legacy"],
      ["clientRecordingId", f.sessions[0]!.id],
    ];
    NodeAssert.deepEqual(reads, [...scope, ...scope]);
    NodeAssert.deepEqual(prompts, []);
    NodeAssert.equal(f.capturing(), false);
  },
);

NodeTest.test(
  "a scoped policy denial closes capture when identity cannot be refreshed",
  async (t) => {
    const f = await captureFixture(t);
    const denied = Promise.withResolvers<void>();
    const finishing = Promise.withResolvers<void>();
    const shown: string[] = [];
    let allow = true;
    f.setPolicyHook(async ({ outcome }) => {
      shown.push(outcome);
      return true;
    });
    f.setViewHook(() => {
      if (f.views.at(-1)?.pendingFinish) finishing.resolve();
    });
    f.setFetchHook((url) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/auth/session") && !allow) return new Response(null, { status: 503 });
      if (pathname.endsWith("/get-meeting-note"))
        return Response.json({ note: { id: searchParams.get("id") }, role: "owner" });
      if (pathname.endsWith("/authorize-meeting-recording"))
        return Response.json({ authorization: "grant" });
      if (pathname.endsWith("/begin-meeting-recording"))
        return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
      if (pathname.endsWith("/get-meeting-recording-status")) {
        if (!allow) denied.resolve();
        return Response.json({
          clientRecordingId: f.sessions[0]!.id,
          policy: { outcome: allow ? "allow" : "confirm", ruleKey: "calendar-rule" },
        });
      }
    });
    await f.desktop.startRecordingNote("runtime-note");
    await tick();
    allow = false;
    t.mock.timers.tick(5_000);
    await denied.promise;
    await tick();
    NodeAssert.ok(f.views.some(({ stopping }) => stopping));
    await finishing.promise;
    NodeAssert.equal(f.capturing(), false);
    NodeAssert.deepEqual(shown, []);
  },
);

NodeTest.test("a failed calendar boundary check is retried on the next status poll", async (t) => {
  const f = await captureFixture(t);
  const boundary = captureFixtureNow + 4_000;
  const evaluations: (string | null)[] = [];
  const stopped = Promise.withResolvers<void>();
  f.setPolicyHook(async ({ outcome }) => {
    NodeAssert.equal(outcome, "block");
    stopped.resolve();
    return false;
  });
  f.setFetchHook((url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith("/get-meeting-note"))
      return Response.json({ note: { id: searchParams.get("id") }, role: "owner" });
    if (pathname.endsWith("/authorize-meeting-recording"))
      return Response.json({ authorization: "grant" });
    if (pathname.endsWith("/begin-meeting-recording"))
      return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
    if (pathname.endsWith("/finish-meeting-recording"))
      return Response.json({ recording: { status: "completed" } });
    if (pathname.endsWith("/get-meeting-recording-status")) {
      const evaluate = searchParams.get("evaluatePolicy");
      evaluations.push(evaluate);
      if (evaluations.length === 2) return new Response(null, { status: 503 });
      return Response.json({
        clientRecordingId: f.sessions[0]!.id,
        ...(evaluate && {
          policy:
            evaluations.length === 1
              ? { outcome: "allow", nextBoundaryAtUnixMs: boundary }
              : { outcome: "block" },
        }),
      });
    }
  });
  await f.desktop.startRecordingNote("boundary-note");
  await tick();
  t.mock.timers.tick(4_100);
  await tick();
  NodeAssert.equal(f.capturing(), true);
  NodeAssert.deepEqual(evaluations, ["1", "1"]);
  t.mock.timers.tick(5_000);
  await tick();
  NodeAssert.deepEqual(evaluations, ["1", "1", "1"]);
  await stopped.promise;
  NodeAssert.equal(f.capturing(), false);
});

NodeTest.test(
  "keeps the call tracked while policy awaits an answer with notifications off",
  async (t) => {
    const f = await captureFixture(t);
    const prompted = Promise.withResolvers<void>();
    const detectionStopped = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<boolean>();
    let block = false;
    f.helper.stop = async () => detectionStopped.resolve();
    f.setPolicyHook(async () => {
      prompted.resolve();
      return answer.promise;
    });
    f.setFetchHook((url) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/get-meeting-note"))
        return Response.json({ note: { id: searchParams.get("id") }, role: "owner" });
      if (pathname.endsWith("/authorize-meeting-recording"))
        return Response.json({ authorization: "grant" });
      if (pathname.endsWith("/begin-meeting-recording"))
        return Response.json({ recording: { status: "processing", captureStoppedAt: null } });
      if (pathname.endsWith("/finish-meeting-recording"))
        return Response.json({ recording: { status: "completed" } });
      if (pathname.endsWith("/get-meeting-recording-status"))
        return Response.json({
          clientRecordingId: f.sessions[0]!.id,
          policy: block ? { outcome: "confirm", ruleKey: "calendar" } : { outcome: "allow" },
        });
    });
    await f.desktop.startRecordingNote("runtime-note");
    f.helper.emit("meetings.detect.detected", { source: "native", platform: "zoom" });
    await tick();
    await f.desktop.updatePreferences({ ...(await f.desktop.preferences()), autoDetect: false });
    NodeAssert.equal(f.desktop.isDetecting(), true);
    block = true;
    t.mock.timers.tick(5_000);
    try {
      NodeAssert.equal(
        await Promise.race([
          prompted.promise.then(() => "prompted"),
          detectionStopped.promise.then(() => "detection stopped"),
        ]),
        "prompted",
      );
      NodeAssert.equal(f.desktop.isDetecting(), true);
      NodeAssert.equal(f.capturing(), false);
    } finally {
      answer.resolve(false);
    }
    await detectionStopped.promise;
    NodeAssert.equal(f.sessions.length, 1);
  },
);

NodeTest.test(
  "selects the recording's browser meeting and leaves unmatched calls untagged",
  async () => {
    const f = fixture();
    const targets: unknown[] = [];
    f.setStartHook(async () => {
      targets.push(f.flow().speakerTarget?.());
    });
    const event = {
      source: "browser",
      platform: "meet",
      episodeId: "current",
      browserBundleId: "com.google.chrome",
      joinUrl: "https://meet.google.com/abc-defg-hij",
      speakerPid: 123,
      speakerWindowId: "456",
      speakerDocumentId: "654",
    };
    const other = {
      ...event,
      episodeId: "another",
      joinUrl: "https://meet.google.com/xxx-yyyy-zzz",
      speakerDocumentId: undefined,
    };
    const unboundNative = { source: "native", platform: "zoom", episodeId: "native" };
    const boundNative = {
      source: "native",
      platform: "teams",
      episodeId: "bound",
      bundleId: "com.microsoft.teams2",
      speakerPid: 789,
      speakerWindowId: "321",
    };
    try {
      await f.desktop.enable();
      f.helper.emit("meetings.detect.detected", event);
      f.helper.emit("meetings.detect.detected", other);
      f.helper.emit("meetings.detect.detected", unboundNative);
      f.helper.emit("meetings.detect.detected", boundNative);
      await tick();
      await f.desktop.startRecordingNote("note-current", { id: "call", joinUrl: event.joinUrl });
      await f.desktop.finish();
      await f.desktop.startRecordingNote("note-other", {
        id: "call",
        joinUrl: "https://meet.google.com/new-room-xyz",
      });
      await f.desktop.finish();
      await f.desktop.startRecordingNote("note-no-tab", { id: "call", joinUrl: other.joinUrl });
      await f.desktop.finish();
      await f.desktop.startRecordingNote("note-unbound", {
        id: "other-call",
        joinUrl: "https://zoom.us/j/123",
      });
      await f.desktop.finish();
      await f.desktop.startRecordingNote("note-other-teams", {
        id: "another-call",
        joinUrl: "https://teams.microsoft.com/meet/123",
      });
      await f.desktop.finish();
      for (const ended of [event, other, unboundNative]) {
        f.helper.emit("meetings.detect.ended", ended);
      }
      await tick();
      await f.desktop.startRecordingNote("note-teams");
      await f.desktop.finish();
      NodeAssert.deepEqual(targets, [
        {
          platform: "meet",
          bundleId: "com.google.chrome",
          joinUrl: event.joinUrl,
          pid: 123,
          windowId: "456",
          documentId: "654",
        },
        undefined,
        undefined,
        undefined,
        undefined,
        { platform: "teams", bundleId: "com.microsoft.teams2", pid: 789, windowId: "321" },
      ]);
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "remembers a dismissed speaker tags prompt for the same note across desktop sessions",
  async () => {
    const { version: _, ...defaults } = defaultMeetingPreferences();
    let saved: import("./preferences.ts").MeetingPreferencesV2 = {
      ...defaults,
      version: 2,
      scheduledNotifications: true,
      detectedNotifications: true,
      autoStartDetectedMeetings: false,
      silencedAppIds: [],
    };
    const options = {
      speakerTagsPermissionNeeded: () => true,
      preferencesStore: () => ({
        load: async () => defaultMeetingPreferences(),
        async save() {},
        loadV2: async () => structuredClone(saved),
        async saveV2(input: unknown) {
          saved = structuredClone(input as typeof saved);
        },
      }),
    };
    const first = fixture(options);
    try {
      await first.desktop.enable();
      await first.desktop.startRecordingNote("first-note");
      NodeAssert.equal(first.views.at(-1)?.speakerTagsPermissionNeeded, true);
      await first.actions().dismissSpeakerTags?.();
      NodeAssert.equal(first.views.at(-1)?.speakerTagsPermissionNeeded, undefined);
      NodeAssert.deepEqual(saved.speakerTagsDismissedNotes, ["first-note"]);
      await first.desktop.finish();
    } finally {
      await first.desktop.dispose();
    }
    const second = fixture(options);
    try {
      await second.desktop.enable();
      await second.desktop.startRecordingNote("first-note");
      NodeAssert.equal(second.views.at(-1)?.speakerTagsPermissionNeeded, undefined);
      await second.desktop.finish();
      await second.desktop.startRecordingNote("other-note");
      NodeAssert.equal(second.views.at(-1)?.speakerTagsPermissionNeeded, true);
      await second.desktop.finish();
    } finally {
      await second.desktop.dispose();
    }
  },
);

NodeTest.test("speaker tags permission follows the recording's audio sources", async () => {
  const f = fixture({ speakerTagsPermissionNeeded: () => true });
  try {
    await f.desktop.enable();
    await f.desktop.startRecordingNote("note-system");
    NodeAssert.equal(f.views.at(-1)?.speakerTagsPermissionNeeded, true);
    await f.desktop.updatePreferences({ ...(await f.desktop.preferences()), systemAudio: false });
    NodeAssert.equal(f.views.at(-1)?.speakerTagsPermissionNeeded, true);
    await f.desktop.finish();
    await f.desktop.startRecordingNote("note-microphone");
    NodeAssert.equal(f.views.at(-1)?.speakerTagsPermissionNeeded, undefined);
  } finally {
    await f.desktop.dispose();
  }
});

NodeTest.test(
  "an ended call stays stopped: the widget clears once audio closes and calendar cannot reopen the note",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const lines: string[] = [];
    const f = fixture({ log: (line: string) => lines.push(line) });
    try {
      await f.desktop.enable();
      const call = { source: "native", platform: "zoom" };
      f.helper.emit("meetings.detect.detected", call);
      await tick();
      await f.desktop.startRecordingNote("qa-note");
      let whileFinishing: (typeof f.views)[number] | undefined;
      f.setStopHook(async () => {
        f.emitState("stopping");
        f.emitCaptureClosed();
        await tick();
        whileFinishing = f.views.at(-1);
      });
      NodeAssert.equal(f.desktop.hasStoppedCapture("qa-note"), false);
      f.helper.emit("meetings.detect.ended", call);
      await tick();
      t.mock.timers.tick(CALL_END_GRACE_MS);
      await tick();
      NodeAssert.equal(f.calls.filter((call) => call === "stop").length, 1);
      NodeAssert.equal(whileFinishing?.recording, false);
      NodeAssert.equal(whileFinishing?.stopping, false);
      NodeAssert.equal(f.desktop.hasStoppedCapture("qa-note"), true);
      NodeAssert.equal(f.desktop.hasStoppedCapture("other-note"), false);
      NodeAssert.ok(lines.some((line) => line.includes("audio capture closed")));
    } finally {
      await f.desktop.dispose();
    }
  },
);

NodeTest.test(
  "silence from the other side stops a meeting whose call is gone and whose slot is over",
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const joinUrl = "https://zoom.us/j/123456789";
    const cases = [
      {
        name: "slot over, call never detected",
        meeting: { joinUrl, scheduledEnd: new Date(999_000).toISOString() },
        stops: true,
      },
      {
        name: "slot still running",
        meeting: { joinUrl, scheduledEnd: new Date(9_000_000).toISOString() },
        stops: false,
      },
      { name: "in-person note", meeting: undefined, stops: false },
    ];
    for (const { name, meeting, stops } of cases) {
      const f = fixture({ testRecordingId: () => "recording-one" });
      try {
        await f.desktop.enable();
        await f.desktop.startRecordingNote("qa-note", meeting);
        f.emitRemoteSilence("recording-one");
        await tick();
        NodeAssert.equal(f.calls.includes("stop"), stops, name);
        NodeAssert.equal(!!f.views.at(-1)?.inactivityStop, stops, name);
      } finally {
        await f.desktop.dispose();
      }
    }
    const live = fixture({ testRecordingId: () => "recording-one" });
    try {
      await live.desktop.enable();
      const call = {
        source: "browser",
        platform: "zoom",
        browserBundleId: "com.google.chrome",
        joinUrl,
      };
      live.helper.emit("meetings.detect.detected", call);
      await tick();
      await live.desktop.startRecordingNote("qa-note", {
        joinUrl,
        scheduledEnd: new Date(999_000).toISOString(),
      });
      live.emitRemoteSilence("recording-one");
      await tick();
      NodeAssert.equal(live.calls.includes("stop"), false, "a detected call keeps recording");
    } finally {
      await live.desktop.dispose();
    }
  },
);

NodeTest.test(
  "captureActive state table: holds only for live capture and ends cleanly",
  async (t) => {
    const cases = [
      { state: "idle", holds: false, endsBy: "none" },
      { state: "starting", holds: true, endsBy: "startup settles" },
      { state: "recording", holds: true, endsBy: "stop or captureClosed" },
      { state: "stopping-before-close", holds: true, endsBy: "captureClosed" },
      { state: "captureClosed", holds: false, endsBy: "helper closed" },
      { state: "error", holds: false, endsBy: "helper error" },
      { state: "pendingFinish", holds: false, endsBy: "failed pause, journal on disk" },
      { state: "paused", holds: true, endsBy: "dismiss, finish, or call end" },
      { state: "paused-dismissed", holds: false, endsBy: "dismissed pause notice" },
      { state: "forcedQuit", holds: false, endsBy: "prepareForcedQuit" },
      { state: "disposed", holds: false, endsBy: "dispose" },
    ] as const;

    const observed = new Map<string, boolean>();
    const startingFixture = fixture();
    try {
      await startingFixture.desktop.enable();
      observed.set("idle", startingFixture.desktop.captureActive());
      const startup = barrier<void>();
      startingFixture.setStartHook(() => startup.wait());
      const starting = startingFixture.desktop.startRecordingNote("note");
      await startup.entered;
      observed.set("starting", startingFixture.desktop.captureActive());
      startup.resolve();
      await starting;
      observed.set("recording", startingFixture.desktop.captureActive());
      startingFixture.emitState("stopping");
      await tick();
      observed.set("stopping-before-close", startingFixture.desktop.captureActive());
      startingFixture.emitCaptureClosed();
      await tick();
      observed.set("captureClosed", startingFixture.desktop.captureActive());
      startingFixture.emitState("recording");
      await tick();
      startingFixture.emitState("error");
      await tick();
      observed.set("error", startingFixture.desktop.captureActive());
    } finally {
      await startingFixture.desktop.dispose();
      observed.set("disposed", startingFixture.desktop.captureActive());
    }

    const f = await captureFixture(t);
    const note = "table-note";
    const pausedShown = Promise.withResolvers<void>();
    let finishes = 0;
    f.setFetchHook((url, init) => {
      const { pathname } = new URL(url);
      if (pathname.endsWith("/get-meeting-note"))
        return Response.json({ role: "owner", note: { id: note, title: "Call" } });
      if (pathname === "/api/meeting-recording" && init?.body instanceof FormData)
        return Response.json({ finalSegments: [] });
      if (pathname.endsWith("/finish-meeting-recording")) {
        finishes++;
        return finishes === 1
          ? new Response(null, { status: 503 })
          : Response.json({ status: "completed" });
      }
      return undefined;
    });
    await f.desktop.startRecordingNote(note);
    const { id, directory } = f.sessions[0]!;
    for (const track of ["microphone", "system"])
      await NodeFSP.writeFile(NodePath.join(directory, `${track}-0-16000.wav`), fakeCaptureChunk());

    await f.desktop.requestOffRecord(note, id, () => true);
    const prompt = await f.desktop.offRecordNotice(note);
    NodeAssert.ok(prompt);
    await NodeAssert.rejects(
      f.desktop.actOnOffRecord("pause", note, prompt.id, () => true),
      /503/,
    );
    observed.set("pendingFinish", f.desktop.captureActive());

    f.setViewHook(() => {
      if (f.views.at(-1)?.offRecord?.kind === "paused") pausedShown.resolve();
    });
    t.mock.timers.tick(60_000);
    await pausedShown.promise;
    observed.set("paused", f.desktop.captureActive());

    await f.desktop.actOnOffRecord("dismiss", note, prompt.id, () => true);
    observed.set("paused-dismissed", f.desktop.captureActive());

    await f.desktop.finish();
    await f.desktop.startRecordingNote(note);
    await f.desktop.prepareForcedQuit("update");
    observed.set("forcedQuit", f.desktop.captureActive());

    for (const row of cases) {
      NodeAssert.equal(observed.get(row.state), row.holds, `${row.state} (${row.endsBy})`);
    }
  },
);
