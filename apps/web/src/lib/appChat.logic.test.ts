import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { DraftId } from "../composerDraftStore";
import { resolveAppChat } from "./appChat.logic";

const MAIL = '["beta","mail"]';
const CALENDAR = '["beta","calendar"]';
const environmentId = EnvironmentId.make("env-1");
const threadRef: ScopedThreadRef = { environmentId, threadId: ThreadId.make("thread-1") };
const draftId = DraftId.make("draft-1");

const liveThread = { originApp: MAIL, archivedAt: null };

function resolve(input: {
  remembered?: Parameters<typeof resolveAppChat>[0]["remembered"];
  draft?: { originApp?: string | null; promotedTo?: ScopedThreadRef | null } | null;
  thread?: { originApp: string | null; archivedAt: string | null } | null;
}) {
  return resolveAppChat({
    appKey: MAIL,
    remembered: input.remembered,
    readDraft: () => input.draft ?? null,
    readThread: () => input.thread ?? null,
  });
}

describe("resolveAppChat", () => {
  it("starts a fresh chat for an app that has none yet", () => {
    expect(resolve({})).toEqual({ kind: "create" });
  });

  it("returns to the app's remembered thread and draft", () => {
    expect(resolve({ remembered: { kind: "thread", ...threadRef }, thread: liveThread })).toEqual({
      kind: "thread",
      threadRef,
    });
    expect(resolve({ remembered: { kind: "draft", draftId }, draft: { originApp: MAIL } })).toEqual(
      { kind: "draft", draftId },
    );
  });

  it("follows a sent draft to the thread it became", () => {
    expect(
      resolve({
        remembered: { kind: "draft", draftId },
        draft: { originApp: MAIL, promotedTo: threadRef },
        thread: liveThread,
      }),
    ).toEqual({ kind: "thread", threadRef });
  });

  it.each([
    ["the thread was deleted", { remembered: { kind: "thread", ...threadRef }, thread: null }],
    [
      "the thread was archived",
      {
        remembered: { kind: "thread", ...threadRef },
        thread: { originApp: MAIL, archivedAt: "2026-11-17T00:00:00.000Z" },
      },
    ],
    [
      "the thread belongs to another app",
      {
        remembered: { kind: "thread", ...threadRef },
        thread: { originApp: CALENDAR, archivedAt: null },
      },
    ],
    ["the draft was discarded", { remembered: { kind: "draft", draftId }, draft: null }],
    [
      "another app took over the empty draft",
      { remembered: { kind: "draft", draftId }, draft: { originApp: CALENDAR } },
    ],
    [
      "the sent draft's thread was deleted",
      { remembered: { kind: "draft", draftId }, draft: { originApp: MAIL, promotedTo: threadRef } },
    ],
  ] as const)("starts a fresh chat when %s", (_reason, input) => {
    expect(resolve(input)).toEqual({ kind: "create" });
  });
});
