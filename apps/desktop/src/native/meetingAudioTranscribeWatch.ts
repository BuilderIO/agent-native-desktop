/**
 * Observes the page's POST to the transcribe route. Purely a listener: it registers on the session's
 * webRequest and never answers a permission, rewrites a request or changes a response, so a diagnostic here
 * cannot alter the capture it describes. The filter is deliberately narrow - only the transcribe endpoint -
 * and it is asserted in the test rather than trusted.
 */
import { transcribePostDiagnostic } from "./meetingAudioDiagnostics.ts";
import type { MeetingAudioRecorder } from "./meetingAudioDiagnostics.ts";

type CompletedListener = (details: { url: string; statusCode: number }) => void;
type ErrorListener = (details: { url: string }) => void;

/** The slice of Electron's webRequest this module needs, narrowed so a fake can implement it faithfully. */
export type WebRequestObserverSession = {
  webRequest: {
    onCompleted(filter: { urls: string[] }, listener: CompletedListener): void;
    onErrorOccurred(filter: { urls: string[] }, listener: ErrorListener): void;
  };
};

/**
 * Match pattern for the transcribe endpoint only. Electron applies its own pattern matching, so a URL that
 * does not end in the route is never delivered to the listener.
 */
export const TRANSCRIBE_REQUEST_FILTER = ["*://*/_agent-native/transcribe-voice*"] as const;

export function observeTranscribePosts(
  session: WebRequestObserverSession,
  record: MeetingAudioRecorder,
): void {
  const emit = (diagnostic: ReturnType<typeof transcribePostDiagnostic>) => {
    try {
      record(diagnostic);
    } catch {
      // A listener that throws inside webRequest is a request-pipeline failure, not a diagnostic.
    }
  };
  session.webRequest.onCompleted({ urls: [...TRANSCRIBE_REQUEST_FILTER] }, (details) =>
    emit(transcribePostDiagnostic({ status: details.statusCode, url: details.url })),
  );
  session.webRequest.onErrorOccurred({ urls: [...TRANSCRIBE_REQUEST_FILTER] }, (details) =>
    emit(transcribePostDiagnostic({ status: 0, url: details.url })),
  );
}
