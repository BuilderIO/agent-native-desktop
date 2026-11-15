import { describe, expect, it } from "vite-plus/test";
import {
  pendingUploadsFromRecovery,
  shouldShowRecordingRecoveryBanner,
} from "./recording-recovery.ts";
import type { RecoveryEntry } from "../../RecoveryStore.ts";

// Source serverUrlForPendingUpload (app.tsx 564): a recovery row names the server the recorder
// currently uploads to, not a fixed origin.
describe("recovery pending uploads", () => {
  it("names the recorder's current server and skips completed rows", () => {
    const entries: RecoveryEntry[] = [
      {
        id: "a",
        bytes: 10,
        mimeType: "video/webm",
        durationMs: 1000,
        title: "t",
        savedAt: "2026-11-04T00:00:00Z",
        phase: "capturing",
        recovery: "resume-available",
      },
      {
        id: "b",
        bytes: 20,
        mimeType: "video/webm",
        durationMs: 2000,
        title: "t",
        savedAt: "2026-11-04T00:00:00Z",
        phase: "completed",
        recovery: "completed",
      },
    ];
    const uploads = pendingUploadsFromRecovery(entries, "https://labs.agent-native.com/clips");
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.serverUrl).toBe("https://labs.agent-native.com/clips");
    expect(uploads[0]?.recordingId).toBe("a");
    expect(uploads[0]?.corrupt).toBe(true);
    expect(uploads[0]?.lastError).toBe("Upload interrupted");
  });

  it("shows the recovery entry only on the recorder view when signed in or with local files", () => {
    // Source shouldShowRecordingRecoveryBanner (lib/recording-recovery.ts:65).
    expect(shouldShowRecordingRecoveryBanner("recorder", true)).toBe(true);
    expect(shouldShowRecordingRecoveryBanner("recorder", false, true)).toBe(true);
    expect(shouldShowRecordingRecoveryBanner("recorder", false)).toBe(false);
    expect(shouldShowRecordingRecoveryBanner("recovery", true)).toBe(false);
  });
});
