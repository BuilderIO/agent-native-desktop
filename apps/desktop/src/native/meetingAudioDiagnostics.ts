/**
 * Typed, redaction-safe records for the meeting audio path: one line per stage and outcome, with a redacted
 * URL and the POST status only. Never a query, header, token, body or transcript text. A recording with zero
 * audio level events reports no-audio instead of a plain success.
 */

export type MeetingAudioStage = "media-grant" | "capture" | "transcribe-post" | "response-shape";

export type MeetingAudioOutcome = "ok" | "failed" | "no-audio";

export type MeetingAudioDiagnostic = {
  event: "desktop.meeting.audio";
  stage: MeetingAudioStage;
  outcome: MeetingAudioOutcome;
  at: number;
  detail: string;
};

/** Anything that can receive a diagnostic (an Effect logger, a trace sink, a test array). */
export type MeetingAudioRecorder = (diagnostic: MeetingAudioDiagnostic) => void;

const DETAIL_LIMIT = 120;

/**
 * Origin + path only. A query string can carry a flow id or a token, so it is dropped entirely rather than
 * clipped, and userinfo never survives.
 */
export function redactMeetingAudioUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "<not-http>";
    return `${url.origin}${url.pathname}`;
  } catch {
    return "<unparseable-url>";
  }
}

function detail(value: string): string {
  // Control characters would let a detail break the one-line trace format; trim before bounding.
  const flat = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return flat.length > DETAIL_LIMIT ? `${flat.slice(0, DETAIL_LIMIT - 1)}…` : flat;
}

function record(
  stage: MeetingAudioStage,
  outcome: MeetingAudioOutcome,
  text: string,
  now: () => number,
): MeetingAudioDiagnostic {
  return { event: "desktop.meeting.audio", stage, outcome, at: now(), detail: detail(text) };
}

/**
 * The app-session media decision. `permission` is the Electron permission name, `decision` is what we
 * answered; a denial here is the difference between "the page never got a microphone" and every later stage.
 */
export function mediaGrantDiagnostic(
  input: { permission: string; decision: "granted" | "denied"; url: string; reason?: string },
  now: () => number = Date.now,
): MeetingAudioDiagnostic {
  const where = redactMeetingAudioUrl(input.url);
  const reason = input.reason ? ` (${input.reason})` : "";
  return record(
    "media-grant",
    input.decision === "granted" ? "ok" : "failed",
    `${input.permission} ${input.decision} for ${where}${reason}`,
    now,
  );
}

/**
 * Capture start/stop. `frames` is the count of audio level events the helper delivered; zero frames while
 * recording is `no-audio`, which is what a "plain success" hid before this existed.
 */
export function captureDiagnostic(
  input: { phase: string; frames: number; failed?: boolean; reason?: string },
  now: () => number = Date.now,
): MeetingAudioDiagnostic {
  const frames = Number.isFinite(input.frames) && input.frames > 0 ? Math.floor(input.frames) : 0;
  // A command that threw is a failure even before frames exist, and must not read as "no audio".
  const outcome: MeetingAudioOutcome = input.failed ? "failed" : frames > 0 ? "ok" : "no-audio";
  const reason = input.reason ? ` (${input.reason})` : "";
  return record("capture", outcome, `${input.phase}: ${frames} audio level event(s)${reason}`, now);
}

/**
 * The page's POST to the transcribe route. Only the status and the redacted path are kept: the body is
 * audio and the headers carry the session.
 */
export function transcribePostDiagnostic(
  input: { status: number; url: string },
  now: () => number = Date.now,
): MeetingAudioDiagnostic {
  const status = Number.isFinite(input.status) ? Math.floor(input.status) : 0;
  // A POST that never got an answer arrives as status 0 from the webRequest layer.
  const outcome: MeetingAudioOutcome = status >= 200 && status < 300 ? "ok" : "failed";
  const where = redactMeetingAudioUrl(input.url);
  return record("transcribe-post", outcome, `${where} -> ${status || "no response"}`, now);
}

/**
 * The answer parsed but did not look like a transcript (`{ text: string }`), which the page reports as
 * "Invalid transcription response" - a different bug from a non-2xx status.
 */
export function responseShapeDiagnostic(
  input: { reason: string; url?: string },
  now: () => number = Date.now,
): MeetingAudioDiagnostic {
  const where = input.url ? ` at ${redactMeetingAudioUrl(input.url)}` : "";
  return record("response-shape", "failed", `${input.reason}${where}`, now);
}

/** Emits at most once per stage+outcome pair, so a 100 ms level stream cannot flood the trace. */
export function createMeetingAudioDiagnostics(options: {
  record: MeetingAudioRecorder;
  now?: () => number;
}) {
  const seen = new Set<string>();
  const now = options.now ?? Date.now;
  return {
    mediaGrant: (input: Parameters<typeof mediaGrantDiagnostic>[0]) => {
      const diagnostic = mediaGrantDiagnostic(input, now);
      if (diagnostic.stage === "media-grant" && seen.has("media-grant")) return diagnostic;
      seen.add("media-grant");
      options.record(diagnostic);
      return diagnostic;
    },
    capture: (input: Parameters<typeof captureDiagnostic>[0]) => {
      // start/stop both matter, and so does graduating from no-audio to audio, so key on the outcome too.
      const diagnostic = captureDiagnostic(input, now);
      const key = `capture:${input.phase}:${diagnostic.outcome}`;
      if (seen.has(key)) return diagnostic;
      seen.add(key);
      options.record(diagnostic);
      return diagnostic;
    },
    transcribePost: (input: Parameters<typeof transcribePostDiagnostic>[0]) => {
      const diagnostic = transcribePostDiagnostic(input, now);
      // Status matters: a 401 that later becomes a 200 is new information.
      const key = `transcribe-post:${diagnostic.detail}`;
      if (seen.has(key)) return diagnostic;
      seen.add(key);
      options.record(diagnostic);
      return diagnostic;
    },
    responseShape: (input: Parameters<typeof responseShapeDiagnostic>[0]) => {
      const diagnostic = responseShapeDiagnostic(input, now);
      const key = `response-shape:${diagnostic.detail}`;
      if (seen.has(key)) return diagnostic;
      seen.add(key);
      options.record(diagnostic);
      return diagnostic;
    },
    reset: () => seen.clear(),
  };
}
