import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts";
import {
  beginPhoneEditSend,
  dismissPhoneEditSetup,
  editSessionKey,
  ensurePhoneEditRequestId,
  failPhoneEditSend,
  getPhoneEditSession,
  isMacAppEditable,
  markPhoneEditSaved,
  markPhoneEditWorking,
  notePhoneEditReopened,
  notePhoneEditRunOutcome,
  notePhoneEditStopped,
  recordPhoneEditAttempt,
  requirePhoneEditSetup,
} from "./phoneEditor";

describe("phoneEditor session state", () => {
  it("reuses requestId on retries of the same prompt and rotates for new prompts", () => {
    const key = editSessionKey("mac-1", "excalidraw");
    const id1 = ensurePhoneEditRequestId(key, "Make it warm");
    recordPhoneEditAttempt(key, { requestId: id1, prompt: "Make it warm", baseVersion: "v1" });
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

  it("credits Saved only for this phone's own messageId, distinguishes no-save/question, and clears prompt on Reopen", () => {
    const key = editSessionKey("mac-1", "t3");
    const id = ensurePhoneEditRequestId(key, "Compact sidebar");
    beginPhoneEditSend(key, { requestId: id, prompt: "Compact sidebar", baseVersion: "v1" });
    markPhoneEditWorking(key, { threadId: "thread-1", messageId: "m-1", baseVersion: "v1" });
    expect(getPhoneEditSession(key)?.phase).toBe("working");

    // Unrelated Mac/other-phone save does NOT falsely claim Saved for this message.
    markPhoneEditSaved(key, "v2", "someone-elses-msg");
    expect(getPhoneEditSession(key)?.phase).toBe("working");
    markPhoneEditSaved(key, "v2", undefined);
    expect(getPhoneEditSession(key)?.phase).toBe("working");

    // Matching messageId marks saved; reopening clears prompt so a later offline send cannot repeat it.
    markPhoneEditSaved(key, "v2", "m-1");
    expect(getPhoneEditSession(key)?.phase).toBe("saved");
    notePhoneEditReopened(key, "v2");
    expect(getPhoneEditSession(key)?.phase).toBe("idle");
    expect(getPhoneEditSession(key)?.prompt).toBeUndefined();

    // Setup sheet flow.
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

    // Waiting for input and no-save outcomes are shown explicitly.
    markPhoneEditWorking(key, { threadId: "thread-1", messageId: "m-2", baseVersion: "v2" });
    notePhoneEditRunOutcome(key, { kind: "waiting_input" });
    expect(getPhoneEditSession(key)?.phase).toBe("waiting_input");
    notePhoneEditRunOutcome(key, { kind: "no_save", summary: "I need clarification first." });
    expect(getPhoneEditSession(key)?.phase).toBe("no_save");
    expect(getPhoneEditSession(key)?.summary).toBe("I need clarification first.");

    // Stop and failure outcomes.
    markPhoneEditWorking(key, { threadId: "thread-1", messageId: "m-3", baseVersion: "v2" });
    notePhoneEditStopped(key);
    expect(getPhoneEditSession(key)?.phase).toBe("idle");

    markPhoneEditWorking(key, { threadId: "thread-1", messageId: "m-4", baseVersion: "v2" });
    notePhoneEditRunOutcome(key, {
      kind: "failed",
      error: {
        reason: "failed",
        message: "Turn failed",
        nextStep: "open_chat",
      },
    });
    expect(getPhoneEditSession(key)?.phase).toBe("failed");
    expect(getPhoneEditSession(key)?.error?.nextStep).toBe("open_chat");
  });

  it("uses one editability predicate where live target always overrides fallback", () => {
    expect(isMacAppEditable(undefined, true)).toBe(true);
    expect(isMacAppEditable(undefined, false)).toBe(false);
    expect(
      isMacAppEditable(
        {
          environmentId: EnvironmentId.make("mac-1"),
          mac: "Mac",
          appId: "local-only",
          appName: "Local",
          openedVersion: "v1",
          latestVersion: "v1",
          canEdit: false,
          online: true,
          reopen: () => {},
        },
        true,
      ),
    ).toBe(false);
  });
});
