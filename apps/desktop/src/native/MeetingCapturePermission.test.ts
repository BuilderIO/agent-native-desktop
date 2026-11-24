import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import { meetingCapturePermissionGranted } from "./MeetingPermissionStatus.ts";

NodeTest.test(
  "microphone-only recording requires a mic grant even if screen recording is denied",
  () => {
    const statuses = {
      microphone: "granted",
      "system-audio": "denied",
      accessibility: "denied",
    } as const;
    NodeAssert.equal(meetingCapturePermissionGranted(statuses, { systemAudio: false }), true);
    NodeAssert.equal(meetingCapturePermissionGranted(statuses, { systemAudio: true }), false);
    NodeAssert.equal(meetingCapturePermissionGranted(statuses), false);
    NodeAssert.equal(
      meetingCapturePermissionGranted(
        { ...statuses, microphone: "denied" },
        { systemAudio: false },
      ),
      false,
    );
  },
);
