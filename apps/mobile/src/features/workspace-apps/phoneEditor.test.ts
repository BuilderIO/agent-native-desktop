import { describe, expect, it } from "vite-plus/test";
import {
  beginPhoneEditSend,
  editSessionKey,
  ensurePhoneEditRequestId,
  failPhoneEditSend,
  getPhoneEditSession,
  markPhoneEditSaved,
  markPhoneEditWorking,
  notePhoneEditReopened,
  notePhoneEditStopped,
  notePhoneEditTurnSettled,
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

    // Stop and turn-settle transitions.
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
