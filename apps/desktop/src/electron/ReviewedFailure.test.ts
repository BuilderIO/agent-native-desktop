import * as Schema from "effect/Schema";
import { ReviewedFailure } from "@t3tools/contracts/reviewedMods";
import { expect, it } from "vite-plus/test";
import {
  reviewedBlock,
  ReviewedError,
  reviewedFailure,
  withFailureEvidence,
} from "./ReviewedFailure.ts";

const timedOutBuild = () =>
  withFailureEvidence(new Error("node failed. private path /Users/someone/app"), {
    stage: "build",
    cause: "timeout",
  });

it("names the step and cause of an unclassified failure without its text", () => {
  expect(reviewedFailure(timedOutBuild())).toEqual({
    kind: "unknown",
    stage: "build",
    cause: "timeout",
  });
  expect(JSON.stringify(reviewedFailure(timedOutBuild()))).not.toContain("someone");
});

it("finds the step through nested causes", () => {
  const wrapped = new Error("outer", { cause: new Error("middle", { cause: timedOutBuild() }) });
  expect(reviewedFailure(wrapped)).toEqual({ kind: "unknown", stage: "build", cause: "timeout" });
});

it("keeps a failure with no evidence exactly as before", () => {
  expect(reviewedFailure(new Error("unclassified"))).toEqual({ kind: "unknown" });
  expect(reviewedFailure("not an error")).toEqual({ kind: "unknown" });
});

it("lets a specific reason win over the step that was running", () => {
  const disk = Object.assign(new Error("write failed"), { code: "ENOSPC" });
  const failed = withFailureEvidence(new Error("pnpm failed.", { cause: disk }), {
    stage: "dependencies",
    cause: "exit",
  });
  expect(reviewedFailure(failed)).toEqual({
    kind: "disk-space",
    stage: "dependencies",
    cause: "exit",
  });
  const offline = Object.assign(new Error("offline"), { code: "ENOTFOUND" });
  expect(
    reviewedFailure(
      withFailureEvidence(new Error("git failed.", { cause: offline }), { stage: "download" }),
    ),
  ).toEqual({ kind: "network", stage: "download" });
  // How fetch and a stream report a download that ran out of time.
  const slow = new Error("aborted", {
    cause: AbortSignal.abort(new DOMException("", "TimeoutError")).reason,
  });
  expect(reviewedFailure(slow)).toEqual({ kind: "network" });
});

it("never lets wrapping hide a typed review reason, nor attaches the step to it", () => {
  const typed = reviewedBlock("stale-revision", { cause: timedOutBuild() });
  expect(reviewedFailure(typed)).toEqual({ kind: "stale-revision" });
  expect(reviewedFailure(new Error("outer", { cause: typed }))).toEqual({ kind: "stale-revision" });
  expect(reviewedFailure(new ReviewedError("draft-changed", "changed"))).toEqual({
    kind: "draft-changed",
  });
});

it("is not a network failure when a tool merely timed out", () => {
  expect(reviewedFailure(timedOutBuild()).kind).toBe("unknown");
});

const decodeBefore = Schema.decodeUnknownSync(Schema.Struct({ kind: ReviewedFailure.fields.kind }));
const decodeFailure = Schema.decodeUnknownSync(ReviewedFailure);

it("stays readable by a host or client that predates stage and cause", () => {
  const next = { kind: "unknown", stage: "patch", cause: "exit" } as const;
  expect(decodeBefore(next)).toEqual({ kind: "unknown" });
  expect(decodeFailure(next)).toEqual(next);
  expect(decodeFailure({ kind: "unknown" })).toEqual({ kind: "unknown" });
  expect(() => decodeFailure({ kind: "unknown", stage: "private text" })).toThrow();
});
