import { describe, expect, it } from "vite-plus/test";

import {
  observeTranscribePosts,
  TRANSCRIBE_REQUEST_FILTER,
  type WebRequestObserverSession,
} from "./meetingAudioTranscribeWatch.ts";
import type { MeetingAudioDiagnostic } from "./meetingAudioDiagnostics.ts";

type CompletedListener = (details: { url: string; statusCode: number }) => void;
type ErrorListener = (details: { url: string }) => void;
type Registration<L> = { urls: string[]; listener: L };

/**
 * A fake that applies the filter the way Electron does (match pattern with a leading wildcard scheme and
 * host), so a listener registered without the transcribe filter would still be reached by an unrelated URL.
 */
function fakeSession() {
  const completed: Registration<CompletedListener>[] = [];
  const errored: Registration<ErrorListener>[] = [];
  const session: WebRequestObserverSession = {
    webRequest: {
      onCompleted: (filter, listener) => completed.push({ urls: filter.urls, listener }),
      onErrorOccurred: (filter, listener) => errored.push({ urls: filter.urls, listener }),
    },
  };
  const matches = (pattern: string, url: string) => {
    const source = pattern
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*");
    return new RegExp(`^${source}$`).test(url);
  };
  const deliver = <D extends { url: string }>(
    registrations: Registration<(details: D) => void>[],
    details: D,
  ) => {
    for (const registration of registrations) {
      if (registration.urls.some((pattern) => matches(pattern, details.url)))
        registration.listener(details);
    }
  };
  return {
    session,
    completed,
    errored,
    complete: (url: string, statusCode: number) =>
      deliver<{ url: string; statusCode: number }>(completed, { url, statusCode }),
    fail: (url: string) => deliver<{ url: string }>(errored, { url }),
  };
}

const transcribe = "https://labs.agent-native.com/meeting-notes-2/_agent-native/transcribe-voice";

describe("transcribe request observer", () => {
  it("registers only on the transcribe route and records the status", () => {
    const fake = fakeSession();
    const seen: MeetingAudioDiagnostic[] = [];
    observeTranscribePosts(fake.session, (diagnostic) => seen.push(diagnostic));

    expect(fake.completed).toHaveLength(1);
    expect(fake.errored).toHaveLength(1);
    expect(fake.completed[0]?.urls).toEqual([...TRANSCRIBE_REQUEST_FILTER]);

    fake.complete(transcribe, 200);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      event: "desktop.meeting.audio",
      stage: "transcribe-post",
      outcome: "ok",
      detail: `${transcribe} -> 200`,
    });
  });

  it("records the transcribe endpoint on any app path and nothing else", () => {
    const fake = fakeSession();
    const seen: MeetingAudioDiagnostic[] = [];
    observeTranscribePosts(fake.session, (diagnostic) => seen.push(diagnostic));

    fake.complete("https://labs.agent-native.com/meeting-notes-2/_agent-native/health", 200);
    // The filter is the route, not one app: the panel is served under an app path that can move.
    fake.complete("https://labs.agent-native.com/mail-2/_agent-native/transcribe-voice", 200);
    expect(seen.map((diagnostic) => diagnostic.detail)).toEqual([
      "https://labs.agent-native.com/mail-2/_agent-native/transcribe-voice -> 200",
    ]);
  });

  it("keeps a 401 as a failure and drops the query string", () => {
    const fake = fakeSession();
    const seen: MeetingAudioDiagnostic[] = [];
    observeTranscribePosts(fake.session, (diagnostic) => seen.push(diagnostic));

    fake.complete(`${transcribe}?flow=secret-token`, 401);
    expect(seen[0]).toMatchObject({ stage: "transcribe-post", outcome: "failed" });
    expect(seen[0]?.detail).toBe(`${transcribe} -> 401`);
    expect(JSON.stringify(seen)).not.toContain("secret-token");
  });

  it("reports a request that never got an answer as status 0", () => {
    const fake = fakeSession();
    const seen: MeetingAudioDiagnostic[] = [];
    observeTranscribePosts(fake.session, (diagnostic) => seen.push(diagnostic));

    fake.fail(transcribe);
    expect(seen[0]).toMatchObject({ stage: "transcribe-post", outcome: "failed" });
    expect(seen[0]?.detail).toBe(`${transcribe} -> no response`);
  });

  it("swallows a recorder that throws so the request pipeline is never broken", () => {
    const fake = fakeSession();
    observeTranscribePosts(fake.session, () => {
      throw new Error("sink unavailable");
    });
    expect(() => fake.complete(transcribe, 200)).not.toThrow();
  });
});
