import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  RECENT_APP_THREAD_WINDOW_MS,
  startNewThreadFromContext,
  startNewChatFromContext,
  resolveAppChatTarget,
  resolveAppChatThread,
  resolveConfiguredDefaultModelSelection,
  resolveNewThreadModelSelectionOverride,
  threadOriginForApp,
} from "./chatThreadActions";

const PROJECT_DEFAULT_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "project-default",
};
const CARRIED_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "carried-model",
};
const ENVIRONMENT_DEFAULT_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "environment-default",
};

describe("chatThreadActions", () => {
  it("does not carry a non-explicit model from the destination draft back into itself", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: null,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-a",
      }),
    ).toBeNull();
  });

  it("keeps the project default above any carried selection", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: PROJECT_DEFAULT_SELECTION,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-b",
      }),
    ).toEqual(PROJECT_DEFAULT_SELECTION);
  });

  it("falls back to the environment default when a project override masks it with null", () => {
    expect(resolveConfiguredDefaultModelSelection(null, ENVIRONMENT_DEFAULT_SELECTION)).toEqual(
      ENVIRONMENT_DEFAULT_SELECTION,
    );
    expect(
      resolveConfiguredDefaultModelSelection(
        PROJECT_DEFAULT_SELECTION,
        ENVIRONMENT_DEFAULT_SELECTION,
      ),
    ).toEqual(PROJECT_DEFAULT_SELECTION);
    expect(resolveConfiguredDefaultModelSelection(null, null)).toBeNull();
  });
});

describe("resolveAppChatTarget", () => {
  const now = Date.parse("2026-11-04T12:00:00.000Z");
  const threads = [
    { id: "hello", originApp: null },
    { id: "mail-1", originApp: "mail", latestUserAuthoredMessageAt: "2026-11-04T11:00:00.000Z" },
    {
      id: "calendar-1",
      originApp: "calendar",
      latestUserAuthoredMessageAt: "2026-11-04T11:30:00.000Z",
    },
  ];

  it("reopens the app's most recent thread", () => {
    expect(resolveAppChatTarget({ appId: "mail", threads, nowMs: now })).toEqual({
      kind: "reuse",
      threadId: "mail-1",
    });
  });

  it("creates an app thread instead of reusing a plain chat or another app's thread", () => {
    expect(resolveAppChatTarget({ appId: "voice", threads, nowMs: now })).toEqual({
      kind: "create",
      originApp: "voice",
    });
    const onlyPlain = [{ id: "hello", originApp: null }, { id: "legacy" }];
    expect(resolveAppChatTarget({ appId: "mail", threads: onlyPlain, nowMs: now })).toEqual({
      kind: "create",
      originApp: "mail",
    });
  });
});

describe("resolveAppChatTarget recency window", () => {
  const now = Date.parse("2026-11-04T12:00:00.000Z");

  it("reopens an app thread that was active within the window", () => {
    const threads = [
      {
        id: "mail-recent",
        originApp: "mail",
        latestUserAuthoredMessageAt: "2026-11-04T09:30:00.000Z",
      },
    ];
    expect(resolveAppChatTarget({ appId: "mail", threads, nowMs: now })).toEqual({
      kind: "reuse",
      threadId: "mail-recent",
    });
  });

  it("creates a new app thread when the old one is older than the window", () => {
    const stale = new Date(now - RECENT_APP_THREAD_WINDOW_MS - 60_000).toISOString();
    const threads = [{ id: "mail-stale", originApp: "mail", latestUserAuthoredMessageAt: stale }];
    expect(resolveAppChatTarget({ appId: "mail", threads, nowMs: now })).toEqual({
      kind: "create",
      originApp: "mail",
    });
  });
});

describe("threadOriginForApp", () => {
  it("stamps the open app and nothing when no app is open", () => {
    expect(threadOriginForApp("mail")).toBe("mail");
    expect(threadOriginForApp(null)).toBeNull();
    expect(threadOriginForApp(undefined)).toBeNull();
    expect(threadOriginForApp("   ")).toBeNull();
  });
});

describe("startNewThreadFromContext origin", () => {
  const projectRef = { environmentId: "env", projectId: "project" } as never;

  it("hands the open app to the new-thread handler", async () => {
    const handleNewThread = vi.fn(async () => ({}));
    const started = await startNewThreadFromContext({
      activeDraftThread: null,
      activeThread: undefined,
      defaultProjectRef: projectRef,
      originApp: "mail-2",
      handleNewThread,
    });
    expect(started).toBe(true);
    expect(handleNewThread).toHaveBeenCalledWith(projectRef, { originApp: "mail-2" });
  });

  it("passes no origin in plain chat", async () => {
    const handleNewThread = vi.fn(async () => ({}));
    await startNewThreadFromContext({
      activeDraftThread: null,
      activeThread: undefined,
      defaultProjectRef: projectRef,
      originApp: null,
      handleNewThread,
    });
    expect(handleNewThread).toHaveBeenCalledWith(projectRef, undefined);
  });
});

describe("resolveAppChatThread", () => {
  const now = Date.parse("2026-11-04T12:00:00.000Z");
  const threads = [
    { id: "hello", environmentId: "env-1", originApp: null, latestUserAuthoredMessageAt: null },
    {
      id: "mail-1",
      environmentId: "env-1",
      originApp: "mail-2",
      latestUserAuthoredMessageAt: "2026-11-04T11:00:00.000Z",
    },
  ];

  it("returns the app's recent thread so the caller can navigate to it", () => {
    expect(resolveAppChatThread({ appId: "mail-2", threads, nowMs: now })?.id).toBe("mail-1");
  });

  it("returns nothing when the app has no qualifying thread, so a new one is created", () => {
    expect(resolveAppChatThread({ appId: "calendar-2", threads, nowMs: now })).toBeNull();
  });
});

describe("plain new chat project selection", () => {
  it.each([
    [
      "current thread",
      { environmentId: "remote", projectId: "current" },
      { environmentId: "local", projectId: "draft" },
      { environmentId: "local", projectId: "default" },
      { environmentId: "remote", projectId: "current" },
    ],
    [
      "current draft",
      undefined,
      { environmentId: "remote", projectId: "draft" },
      { environmentId: "local", projectId: "default" },
      { environmentId: "remote", projectId: "draft" },
    ],
    [
      "default project",
      undefined,
      null,
      { environmentId: "local", projectId: "default" },
      { environmentId: "local", projectId: "default" },
    ],
    ["scratch", undefined, null, null, null],
  ] as const)(
    "uses %s without a picker or app origin",
    async (_, activeThread, activeDraftThread, defaultProjectRef, expected) => {
      const handleNewThread = vi.fn(async () => ({}));
      const startScratch = vi.fn(async () => undefined);
      await startNewChatFromContext(
        {
          activeThread,
          activeDraftThread,
          defaultProjectRef,
          originApp: "mail",
          handleNewThread,
        } as unknown as Parameters<typeof startNewChatFromContext>[0],
        startScratch,
      );
      if (expected) {
        expect(handleNewThread).toHaveBeenCalledExactlyOnceWith(expected, { fresh: true });
        expect(startScratch).not.toHaveBeenCalled();
      } else {
        expect(handleNewThread).not.toHaveBeenCalled();
        expect(startScratch).toHaveBeenCalledOnce();
      }
    },
  );
});
