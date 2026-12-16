import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
  noteSourceSuccess,
  scopeError,
  sourceRecoveryBrief,
  withRecoveryBrief,
} from "./sourceRecovery";

const failure = { app: "t3", workspace: "/w/t3", editDigest: "abcdef1234567890", error: "TS2304" };

describe("source recovery", () => {
  beforeEach(() => noteSourceSuccess("t3", "/w/t3", "good-0"));

  it("turns a failure into structured recovery context", () => {
    const brief = sourceRecoveryBrief(
      { ...failure, goal: "Make buttons flat" },
      "abcdef1234567890",
    );
    for (const part of [
      "App: t3",
      "Goal: Make buttons flat",
      "Workspace: /w/t3",
      "Last good version: good-0",
      "Error: TS2304",
      "retry once, and verify",
    ])
      expect(brief.text).toContain(part);
    expect(brief.attempt).toBe(1);
  });

  it("stops retrying an identical repeated failure", () => {
    sourceRecoveryBrief(failure, failure.editDigest);
    const again = sourceRecoveryBrief(failure, failure.editDigest);
    expect(again).toMatchObject({ attempt: 2, repeated: true });
    expect(again.text).toContain("Do not retry unchanged");
  });

  it("re-reads when the checkout changed after the failure", () => {
    const brief = sourceRecoveryBrief(failure, "other-digest");
    expect(brief.changed).toBe(true);
    expect(brief.text).toContain("Re-read the current edits");
  });

  it("never leaves a raw error: scopes paths and keeps one line", () => {
    const raw = new Error("Build failed in /w/t3/src/a.ts\n    at stack /Users/steve/x");
    expect(scopeError(raw, "/w/t3")).toBe("Build failed in ./src/a.ts");
    expect(scopeError(undefined, "/w/t3")).toBe("The change was not applied.");
    expect(
      sourceRecoveryBrief({ ...failure, error: scopeError(raw, "/w/t3") }, null).text,
    ).toContain("Recovery:");
  });
});

describe("withRecoveryBrief", () => {
  it("keeps an unsent draft, appends once, and fills an empty composer", () => {
    expect(withRecoveryBrief("", "BRIEF")).toBe("BRIEF");
    expect(withRecoveryBrief("my note\n", "BRIEF")).toBe("my note\n\nBRIEF");
    expect(withRecoveryBrief("my note\n\nBRIEF", "BRIEF")).toBe("my note\n\nBRIEF");
  });
});
