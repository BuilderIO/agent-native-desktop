import { describe, expect, it } from "vite-plus/test";
import {
  beginPhoneEditSend,
  dismissPhoneEditSetup,
  editSessionKey,
  ensurePhoneEditRequestId,
  failPhoneEditSend,
  getPhoneEditSession,
  markPhoneEditSaved,
  markPhoneEditWorking,
  notePhoneEditReopened,
  notePhoneEditStopped,
  notePhoneEditTurnSettled,
  requirePhoneEditSetup,
} from "./phoneEditor";

describe("phoneEditor session state", () => {
  it("reuses requestId on retries of the same prompt and rotates for new prompts", () => {
    const key = editSessionKey("mac-1", "excalidraw");
    const id1 = ensurePhoneEditRequestId(key, "Make it warm");
    beginPhoneEditSend(key, { requestId: id1, prompt: "Make it warm", baseVersion: "v1" });
    failPhoneEditSend(key, {
      reason: "unavailable",
      message: "Sign in to an AI provider on your Mac to edit apps.",
      nextStep: "retry",
    });
    expect(getPhoneEditSession(key)?.prompt).toBe("Make it warm");
    // Same prompt retry reuses requestId for Mac-side idempotency.
    expect(ensurePhoneEditRequestId(key, "Make it warm")).toBe(id1);
    // Changing the prompt allocates a fresh requestId.
    const id2 = ensurePhoneEditRequestId(key, "Make it cool");
    expect(id2).not.toBe(id1);
  });

  it("tracks sending -> working -> saved -> reopened and clears working when a turn settles without saving", () => {
    const key = editSessionKey("mac-1", "t3");
    const id = ensurePhoneEditRequestId(key, "Compact sidebar");
    beginPhoneEditSend(key, { requestId: id, prompt: "Compact sidebar", baseVersion: "v1" });
    markPhoneEditWorking(key, { threadId: "thread-1", messageId: "m-1", baseVersion: "v1" });
    expect(getPhoneEditSession(key)?.phase).toBe("working");
    expect(getPhoneEditSession(key)?.startedAt).toBeTypeOf("number");

    // Same version does not mark saved.
    markPhoneEditSaved(key, "v1");
    expect(getPhoneEditSession(key)?.phase).toBe("working");

    // Newer version marks saved; reopening clears to idle.
    markPhoneEditSaved(key, "v2");
    expect(getPhoneEditSession(key)?.phase).toBe("saved");
    notePhoneEditReopened(key, "v2");
    expect(getPhoneEditSession(key)?.phase).toBe("idle");

    // Setup sheet flow and stop/settle transitions.
    requirePhoneEditSetup(key, {
      appId: "t3",
      appName: "T3 Code",
      baseVersion: "v2",
      tools: ["Node.js"],
      downloadBytes: 20_000_000,
      diskGB: 1,
      planDigest: "a".repeat(64),
      requiresMacApproval: false,
      approvalId: "appr-1",
    });
    expect(getPhoneEditSession(key)?.phase).toBe("setup_required");
    dismissPhoneEditSetup(key);
    expect(getPhoneEditSession(key)?.phase).toBe("idle");

    markPhoneEditWorking(key, { threadId: "thread-1", baseVersion: "v2" });
    notePhoneEditStopped(key);
    expect(getPhoneEditSession(key)?.phase).toBe("idle");

    markPhoneEditWorking(key, { threadId: "thread-1", baseVersion: "v2" });
    notePhoneEditTurnSettled(key, {
      reason: "failed",
      message: "Turn failed",
      nextStep: "open_chat",
    });
    expect(getPhoneEditSession(key)?.phase).toBe("failed");
    expect(getPhoneEditSession(key)?.error?.nextStep).toBe("open_chat");
  });
});
