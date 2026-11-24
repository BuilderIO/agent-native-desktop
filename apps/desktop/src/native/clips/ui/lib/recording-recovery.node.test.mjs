import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyRecordingRecoveryError,
  pendingUploadsFromRecovery,
} from "./recording-recovery.ts";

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
  const [exportOnly, checkStatus] = pendingUploadsFromRecovery(
    [
      { ...base, recovery: "needs-local-export" },
      { ...base, id: "check", recovery: "check-status" },
    ],
    "",
  );
  assert.equal(exportOnly.lastError, "Upload cannot be resumed. Review recovery files.");
  assert.equal(classifyRecordingRecoveryError(exportOnly.lastError), "localRecoveryRequired");
  assert.equal(checkStatus.lastError, "Upload interrupted");
  assert.equal(
    classifyRecordingRecoveryError("Upload cannot be resumed. Review recovery files.", {
      actionError: true,
    }),
    "localRecoveryRequired",
  );
});
