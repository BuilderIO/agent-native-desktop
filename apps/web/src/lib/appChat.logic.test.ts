import { ALWAYS_ON_DEFAULT_THREAD_ID } from "@t3tools/shared/alwaysOnPolicy";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { describe, expect, it } from "vite-plus/test";

import { DraftId } from "../composerDraftStore";
import { resolveAppChat, resolveReopenAppChat } from "./appChat.logic";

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

describe("resolveReopenAppChat", () => {
  const DOCS = '["beta","docs"]';
  const assistantRef: ScopedThreadRef = {
    environmentId,
    threadId: ThreadId.make(ALWAYS_ON_DEFAULT_THREAD_ID),
  };

  function reopen(input: {
    appKey?: string;
    current: Parameters<typeof resolveReopenAppChat>[0]["current"];
    remembered?: Parameters<typeof resolveReopenAppChat>[0]["remembered"];
    draft?: { originApp?: string | null; promotedTo?: ScopedThreadRef | null } | null;
    promotedRedirect?: ScopedThreadRef | null;
    hasDraftForThread?: boolean;
    thread?: {
      originApp: string | null;
      archivedAt: string | null;
      deletedAt?: string | null;
    } | null;
    readThread?: Parameters<typeof resolveReopenAppChat>[0]["readThread"];
  }) {
    return resolveReopenAppChat({
      appKey: input.appKey ?? DOCS,
      current: input.current,
      remembered: input.remembered,
      readDraft: () => input.draft ?? null,
      readPromotedDraftRedirect: () => input.promotedRedirect ?? null,
      hasDraftForThread: () => input.hasDraftForThread ?? false,
      readThread: input.readThread ?? (() => input.thread ?? null),
    });
  }

  it.each([
    [
      "Assistant beside Docs",
      {
        appKey: DOCS,
        current: { kind: "thread", ...assistantRef } as const,
        thread: { originApp: null, archivedAt: null },
      },
    ],
    [
      "a Mail-started thread viewed beside Docs",
      {
        appKey: DOCS,
        current: { kind: "thread", ...threadRef } as const,
        thread: { originApp: MAIL, archivedAt: null },
      },
    ],
    [
      "a general chat with no originApp beside Calendar",
      {
        appKey: CALENDAR,
        current: { kind: "thread", ...threadRef } as const,
        thread: { originApp: null, archivedAt: null },
      },
    ],
    [
      "an unsent general draft",
      {
        appKey: DOCS,
        current: { kind: "draft", draftId } as const,
        draft: { originApp: null },
      },
    ],
    [
      "an unsent draft started from another app",
      {
        appKey: DOCS,
        current: { kind: "draft", draftId } as const,
        draft: { originApp: MAIL },
      },
    ],
    [
      "a thread whose draft is still finalizing before its shell arrives",
      {
        appKey: DOCS,
        current: { kind: "thread", ...threadRef } as const,
        thread: null,
        hasDraftForThread: true,
      },
    ],
  ] as const)("keeps the same chat for %s", (_label, input) => {
    expect(reopen(input)).toEqual({ kind: "keep" });
  });

  it("follows a draft that was promoted to a live thread while the sidebar was closed", () => {
    expect(
      reopen({
        current: { kind: "draft", draftId },
        draft: { originApp: MAIL, promotedTo: threadRef },
        thread: { originApp: MAIL, archivedAt: null },
      }),
    ).toEqual({ kind: "thread", threadRef });
    expect(
      reopen({
        current: { kind: "draft", draftId },
        draft: null,
        promotedRedirect: threadRef,
        thread: { originApp: null, archivedAt: null },
      }),
    ).toEqual({ kind: "thread", threadRef });
  });

  it("falls back to the app's remembered chat or a new chat when the previous chat is gone", () => {
    const docsThreadRef: ScopedThreadRef = { environmentId, threadId: ThreadId.make("docs-1") };
    expect(
      reopen({
        appKey: DOCS,
        current: { kind: "thread", ...threadRef },
        remembered: { kind: "thread", ...docsThreadRef },
        readThread: (ref) =>
          ref.threadId === docsThreadRef.threadId
            ? { originApp: DOCS, archivedAt: null }
            : { originApp: MAIL, archivedAt: "2026-12-09T00:00:00.000Z" },
      }),
    ).toEqual({ kind: "thread", threadRef: docsThreadRef });

    expect(
      reopen({
        appKey: DOCS,
        current: { kind: "thread", ...threadRef },
        thread: { originApp: MAIL, archivedAt: null, deletedAt: "2026-12-09T00:00:00.000Z" },
      }),
    ).toEqual({ kind: "create" });

    expect(
      reopen({
        appKey: DOCS,
        current: { kind: "draft", draftId },
        draft: null,
      }),
    ).toEqual({ kind: "create" });

    expect(reopen({ appKey: DOCS, current: null })).toEqual({ kind: "create" });
  });
});
