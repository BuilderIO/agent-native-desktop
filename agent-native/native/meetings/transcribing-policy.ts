import { meetingAppEndpoint } from "./app-endpoint.ts";
import type { CaptureFetch } from "./meeting-chunk-recording.ts";

export type TranscribingPolicyNotice = {
  outcome: "block" | "confirm" | "override" | "unavailable";
  rule?: string;
  ruleKey?: string;
  always?: boolean;
  calendarActive?: boolean;
  concurrentEvent?: { title?: string };
};

export class TranscribingPolicyRefused extends Error {
  readonly decision: TranscribingPolicyNotice;
  readonly unregisteredDocumentId: string | undefined;

  constructor(decision: TranscribingPolicyNotice, unregisteredDocumentId?: string) {
    super("Meeting transcription is held by workspace policy");
    this.decision = decision;
    this.unregisteredDocumentId = unregisteredDocumentId;
  }
}

export function readTranscribingPolicyNotice(value: unknown): TranscribingPolicyNotice | undefined {
  if (!value || typeof value !== "object" || !("outcome" in value)) return;
  const { outcome } = value;
  if (
    outcome !== "block" &&
    outcome !== "confirm" &&
    outcome !== "override" &&
    outcome !== "unavailable"
  )
    return;
  const event = "concurrentEvent" in value ? value.concurrentEvent : undefined;
  return {
    outcome,
    ...("rule" in value && typeof value.rule === "string" ? { rule: value.rule } : {}),
    ...("ruleKey" in value && typeof value.ruleKey === "string" && value.ruleKey
      ? { ruleKey: value.ruleKey }
      : {}),
    ...("always" in value && value.always === true ? { always: true } : {}),
    ...("calendarActive" in value && value.calendarActive === true ? { calendarActive: true } : {}),
    ...(event && typeof event === "object"
      ? {
          concurrentEvent:
            "title" in event && typeof event.title === "string" ? { title: event.title } : {},
        }
      : {}),
  };
}

export async function readRecordingError(response: Response) {
  const data: unknown = await response.json().catch(() => null);
  const detail =
    data &&
    typeof data === "object" &&
    "error" in data &&
    data.error &&
    typeof data.error === "object"
      ? data.error
      : data;
  if (!detail || typeof detail !== "object") return {};
  const code =
    "code" in detail && typeof detail.code === "string"
      ? detail.code
      : "errorCode" in detail && typeof detail.errorCode === "string"
        ? detail.errorCode
        : undefined;
  return { code, detail };
}

export function transcribingPolicyError(
  status: number,
  { code, detail }: Awaited<ReturnType<typeof readRecordingError>>,
): TranscribingPolicyNotice | undefined {
  const outcome =
    status === 403 && code === "transcribing_blocked"
      ? "block"
      : status === 409 && code === "transcribing_confirmation_required"
        ? "confirm"
        : status === 503 && code === "transcribing_policy_unavailable"
          ? "unavailable"
          : undefined;
  if (!outcome) return;
  const details = detail && "details" in detail ? detail.details : undefined;
  const fields = details && typeof details === "object" ? details : {};
  return readTranscribingPolicyNotice({
    ...fields,
    outcome:
      outcome === "confirm" && "outcome" in fields && fields.outcome === "override"
        ? "override"
        : outcome,
  });
}

type RecordingAttempt = { documentId: string; clientRecordingId: string };

export function postRecordingAction(
  fetch: CaptureFetch,
  baseUrl: string,
  action: string,
  body: RecordingAttempt,
  signal: AbortSignal,
) {
  return fetch(meetingAppEndpoint(baseUrl, "/_agent-native/actions/" + action).href, {
    method: "POST",
    credentials: "include",
    redirect: "error",
    headers: { "Content-Type": "application/json", "X-Agent-Native-CSRF": "1" },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
}

const policyRetryDelaysMs = [5_000, 15_000, 30_000, 60_000];

export async function authorizeMeetingRecording(options: {
  fetch: CaptureFetch;
  baseUrl: string;
  attempt: RecordingAttempt;
  signal: AbortSignal;
  isCurrent(): boolean;
  present(decision: TranscribingPolicyNotice, retryInMs?: number): Promise<boolean>;
  allowLegacy: boolean;
}): Promise<string | undefined> {
  const { fetch, baseUrl, attempt, signal } = options;
  let acknowledgement: string | undefined;
  let retries = 0;
  let policySupported = false;
  for (;;) {
    signal.throwIfAborted();
    if (!options.isCurrent()) throw new Error("Meeting session changed");
    const request = { ...attempt, ...(acknowledgement ? { acknowledgement } : {}) };
    const response = await postRecordingAction(
      fetch,
      baseUrl,
      "authorize-meeting-recording",
      request,
      signal,
    );
    if (response.status === 404 && !policySupported && options.allowLegacy) {
      const body = await response.text();
      if (
        !body.trim() ||
        (body.includes("Cannot find any route matching") &&
          body.includes("/_agent-native/actions/authorize-meeting-recording"))
      )
        return;
      throw new Error("Meeting transcription authorization failed (404)");
    }
    if (response.ok) {
      const result = (await response.json()) as { authorization?: unknown } | null;
      if (typeof result?.authorization === "string" && result.authorization)
        return result.authorization;
      throw new Error("Invalid meeting transcription authorization");
    }
    const error = await readRecordingError(response);
    const decision = transcribingPolicyError(response.status, error);
    if (!decision)
      throw new Error(`Meeting transcription authorization failed (${response.status})`);
    policySupported = true;
    const details = error.detail && "details" in error.detail ? error.detail.details : undefined;
    const challenge =
      details &&
      typeof details === "object" &&
      "challenge" in details &&
      typeof details.challenge === "string" &&
      details.challenge
        ? details.challenge
        : undefined;
    signal.throwIfAborted();
    if (!options.isCurrent()) throw new Error("Meeting session changed");
    if (
      (decision.outcome === "confirm" || decision.outcome === "override") &&
      (!challenge || challenge === acknowledgement)
    )
      throw new TranscribingPolicyRefused(decision);
    const retryInMs =
      decision.outcome === "unavailable"
        ? policyRetryDelaysMs[Math.min(retries++, policyRetryDelaysMs.length - 1)]
        : undefined;
    const accepted = await options.present(decision, retryInMs);
    signal.throwIfAborted();
    if (decision.outcome === "unavailable" && accepted) {
      acknowledgement = undefined;
      continue;
    }
    if (!accepted || decision.outcome === "block") throw new TranscribingPolicyRefused(decision);
    acknowledgement = challenge;
  }
}
