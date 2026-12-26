import type { ComputerUseSession, ComputerUseStatus } from "@t3tools/contracts/computerUse";
import { describe, expect, it } from "vite-plus/test";

import {
  COMPUTER_USE_PROMPT_PREFIX,
  computerUseBannerKind,
  computerUseHostReadiness,
  nextFrameDelayMs,
  startsWithComputerUsePrompt,
  withComputerUsePrompt,
} from "./computerUsePresentation";

function session(overrides: Partial<ComputerUseSession>): ComputerUseSession {
  return {
    threadId: "thread-1",
    status: "idle",
    armed: true,
    actionCount: 0,
    lastActionAt: null,
    lastAction: null,
    app: null,
    frameSeq: 0,
    pending: null,
    ...overrides,
  } as ComputerUseSession;
}

function status(overrides: Partial<ComputerUseStatus>): ComputerUseStatus {
  return {
    enabled: true,
    availability: "ready",
    platform: "darwin",
    permissions: { accessibility: "granted", screenRecording: "granted" },
    ...overrides,
  };
}

describe("computerUseBannerKind", () => {
  it("shows nothing without a session", () => {
    expect(computerUseBannerKind(null)).toBeNull();
  });

  it("asks while an approval is pending, armed or not", () => {
    const pending = {
      requestId: "r1",
      kind: "arm",
      summary: "Allow computer use",
      requestedAt: "2026-11-29T00:00:00.000Z",
    } as ComputerUseSession["pending"];
    expect(computerUseBannerKind(session({ armed: false, status: "waiting", pending }))).toBe(
      "approval",
    );
  });

  it("shows control while armed and not stopped", () => {
    for (const next of ["idle", "active", "waiting"] as const) {
      expect(computerUseBannerKind(session({ status: next }))).toBe("controlling");
    }
  });

  it("clears after Stop or when unarmed", () => {
    expect(computerUseBannerKind(session({ status: "stopped", armed: false }))).toBeNull();
    expect(computerUseBannerKind(session({ status: "idle", armed: false }))).toBeNull();
  });
});

describe("computer use prompt prefix", () => {
  it("adds the prefix once", () => {
    const once = withComputerUsePrompt("open Notes");
    expect(once).toBe(`${COMPUTER_USE_PROMPT_PREFIX}open Notes`);
    expect(withComputerUsePrompt(once)).toBe(once);
    expect(startsWithComputerUsePrompt(once)).toBe(true);
    expect(startsWithComputerUsePrompt("open Notes")).toBe(false);
  });
});

describe("nextFrameDelayMs", () => {
  it("shows the first frame immediately and spaces later ones", () => {
    expect(nextFrameDelayMs(5_000, null)).toBe(0);
    expect(nextFrameDelayMs(5_300, 5_000)).toBe(700);
    expect(nextFrameDelayMs(6_500, 5_000)).toBe(0);
  });
});

describe("computerUseHostReadiness", () => {
  it("is ready only when both permissions are granted", () => {
    expect(computerUseHostReadiness(status({})).kind).toBe("ready");
  });

  it("names every permission that is not confirmed granted", () => {
    expect(
      computerUseHostReadiness(
        status({ permissions: { accessibility: "unknown", screenRecording: "denied" } }),
      ),
    ).toEqual({ kind: "needs-permissions", missing: ["accessibility", "screenRecording"] });
  });

  it("reports a broken or unsupported host before permissions", () => {
    expect(computerUseHostReadiness(status({ availability: "unavailable" })).kind).toBe(
      "unavailable",
    );
    expect(computerUseHostReadiness(status({ availability: "unsupported" })).kind).toBe(
      "unsupported",
    );
  });
});
