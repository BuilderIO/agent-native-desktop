import assert from "node:assert/strict";
import {
  classifyRecordingRecoveryError,
  pendingUploadsFromRecovery,
} from "./recording-recovery.ts";

const { test } = process.env.VITEST ? await import("vite-plus/test") : await import("node:test");

test("export-only recovery explains why retry is unavailable", () => {
  const base = {
    id: "recording",
    bytes: 10,
    mimeType: "video/webm",
    durationMs: 1000,
    title: "Recording",
    savedAt: "2026-11-20T14:37:04Z",
    phase: "uncertain",
  };
  const [exportOnly, checkStatus, refused, capturing] = pendingUploadsFromRecovery(
    [
      { ...base, recovery: "needs-local-export" },
      { ...base, id: "check", recovery: "check-status" },
      { ...base, id: "refused", phase: "refused", recovery: "needs-local-export" },
      { ...base, id: "capturing", phase: "capturing", recovery: "needs-local-export" },
    ],
    "",
  );
  assert.equal(exportOnly.lastError, "Retry unavailable. Review recovery files.");
  assert.equal(classifyRecordingRecoveryError(exportOnly.lastError), "reviewFiles");
  assert.equal(checkStatus.lastError, "Upload interrupted");
  assert.equal(refused.lastError, "Upload stopped. Your recording is saved on this device.");
  assert.equal(capturing.corrupt, true);
  assert.equal(capturing.lastError, "Upload interrupted");
  assert.equal(
    classifyRecordingRecoveryError(capturing.lastError, { incomplete: capturing.corrupt }),
    "recordingIncomplete",
  );
});
