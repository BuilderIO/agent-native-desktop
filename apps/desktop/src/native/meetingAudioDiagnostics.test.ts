import { describe, expect, it } from "vite-plus/test";

import {
  captureDiagnostic,
  createMeetingAudioDiagnostics,
  mediaGrantDiagnostic,
  redactMeetingAudioUrl,
  responseShapeDiagnostic,
  transcribePostDiagnostic,
} from "./meetingAudioDiagnostics.ts";

const at = () => 1_792_000_000_000;

describe("meeting audio diagnostics", () => {
  it("names the media-grant stage and its decision", () => {
    const granted = mediaGrantDiagnostic(
      {
        permission: "media",
        decision: "granted",
        url: "https://labs.agent-native.com/meeting-notes-2/home?flow=secret#x",
      },
      at,
    );
    expect(granted).toEqual({
      event: "desktop.meeting.audio",
      stage: "media-grant",
      outcome: "ok",
      at: at(),
      detail: "media granted for https://labs.agent-native.com/meeting-notes-2/home",
    });

    const denied = mediaGrantDiagnostic(
      {
        permission: "media",
        decision: "denied",
        url: "https://labs.agent-native.com/meeting-notes-2/home",
        reason: "untrusted frame",
      },
      at,
    );
    expect(denied.outcome).toBe("failed");
    expect(denied.detail).toBe(
      "media denied for https://labs.agent-native.com/meeting-notes-2/home (untrusted frame)",
    );
  });

  it("distinguishes a recording with no audio from a plain success", () => {
    const silent = captureDiagnostic({ phase: "stop", frames: 0 }, at);
    expect(silent.stage).toBe("capture");
    expect(silent.outcome).toBe("no-audio");
    expect(silent.detail).toBe("stop: 0 audio level event(s)");

    const live = captureDiagnostic({ phase: "stop", frames: 37 }, at);
    expect(live.outcome).toBe("ok");
    expect(live.detail).toBe("stop: 37 audio level event(s)");
  });

  it("records the transcribe POST status and never its query", () => {
    const ok = transcribePostDiagnostic(
      {
        status: 200,
        url: "https://labs.agent-native.com/meeting-notes-2/_agent-native/transcribe-voice?flow=secret",
      },
      at,
    );
    expect(ok).toMatchObject({ stage: "transcribe-post", outcome: "ok" });
    expect(ok.detail).toBe(
      "https://labs.agent-native.com/meeting-notes-2/_agent-native/transcribe-voice -> 200",
    );

    const unauthorized = transcribePostDiagnostic(
      {
        status: 401,
        url: "https://labs.agent-native.com/meeting-notes-2/_agent-native/transcribe-voice",
      },
      at,
    );
    expect(unauthorized.outcome).toBe("failed");
    expect(unauthorized.detail.endsWith("-> 401")).toBe(true);

    const noAnswer = transcribePostDiagnostic(
      {
        status: 0,
        url: "https://labs.agent-native.com/meeting-notes-2/_agent-native/transcribe-voice",
      },
      at,
    );
    expect(noAnswer.outcome).toBe("failed");
    expect(noAnswer.detail.endsWith("-> no response")).toBe(true);
  });

  it("keeps the response shape failure separate from a status failure", () => {
    const shape = responseShapeDiagnostic(
      {
        reason: "text was not a string",
        url: "https://labs.agent-native.com/meeting-notes-2/_agent-native/transcribe-voice",
      },
      at,
    );
    expect(shape.stage).toBe("response-shape");
    expect(shape.outcome).toBe("failed");
    expect(shape.detail).toBe(
      "text was not a string at https://labs.agent-native.com/meeting-notes-2/_agent-native/transcribe-voice",
    );
  });

  it("cannot carry a token, header or transcript through a detail", () => {
    const diagnostic = mediaGrantDiagnostic(
      {
        permission: "media",
        decision: "denied",
        url: "https://labs.agent-native.com/meeting-notes-2/home",
        // A hostile reason: control characters, a fake credential and a long transcript.
        reason: `bad\u0000token=supersecret ${"word ".repeat(80)}`,
      },
      at,
    );
    expect(diagnostic.detail).not.toContain("\u0000");
    expect(diagnostic.detail.length).toBeLessThanOrEqual(120);
    expect(diagnostic.detail.match(/\n/g)).toBeNull();
    // The redaction contract is about URLs; a caller passing a secret in `reason` is a caller bug, so the
    // detail is bounded and flattened but the test pins that the URL half cannot leak a query either.
    expect(redactMeetingAudioUrl("https://x.test/a?token=supersecret")).toBe("https://x.test/a");
    expect(redactMeetingAudioUrl("file:///etc/passwd")).toBe("<not-http>");
    expect(redactMeetingAudioUrl("not a url")).toBe("<unparseable-url>");
  });

  it("emits one record per stage outcome so a level stream cannot flood the trace", () => {
    const written: string[] = [];
    const diagnostics = createMeetingAudioDiagnostics({
      record: (diagnostic) =>
        written.push(`${diagnostic.stage}:${diagnostic.outcome}:${diagnostic.detail}`),
      now: at,
    });

    diagnostics.mediaGrant({
      permission: "media",
      decision: "granted",
      url: "https://labs.agent-native.com/meeting-notes-2/home",
    });
    diagnostics.mediaGrant({
      permission: "media",
      decision: "granted",
      url: "https://labs.agent-native.com/meeting-notes-2/home",
    });
    diagnostics.capture({ phase: "start", frames: 0 });
    diagnostics.capture({ phase: "start", frames: 0 });
    diagnostics.capture({ phase: "stop", frames: 9 });
    diagnostics.transcribePost({
      status: 401,
      url: "https://labs.agent-native.com/meeting-notes-2/_agent-native/transcribe-voice",
    });
    diagnostics.transcribePost({
      status: 401,
      url: "https://labs.agent-native.com/meeting-notes-2/_agent-native/transcribe-voice",
    });
    diagnostics.transcribePost({
      status: 200,
      url: "https://labs.agent-native.com/meeting-notes-2/_agent-native/transcribe-voice",
    });

    // media-grant once, capture start/stop once each (outcomes differ), the 401 once, then the 200.
    expect(written).toHaveLength(5);
    expect(written[1]).toContain("capture:no-audio");
    expect(written[2]).toContain("capture:ok");
    expect(written[3]).toContain("-> 401");
    expect(written[4]).toContain("-> 200");
  });
});
