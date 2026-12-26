import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import {
  addDismissedKeys,
  deriveNeedsYouRequests,
  needsYouRequestKey,
  partitionNeedsYou,
  removeDismissedKeys,
} from "./needsYou.logic";

const environmentId = EnvironmentId.make("env-1");

function shell(
  id: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  return {
    environmentId,
    id: ThreadId.make(id),
    projectId: "project-a",
    title: `Chat ${id}`,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

const input = (requestId: string, createdAt: string) => ({
  requestId,
  createdAt,
  dismissible: true,
  responseCapability: "live",
  questions: [{ question: `Question ${requestId}?` }],
});
const approval = (requestId: string, createdAt: string) => ({
  requestId,
  createdAt,
  requestKind: "command",
  responseCapability: "live",
  detail: `Run ${requestId}`,
});

describe("deriveNeedsYouRequests", () => {
  it("lists a question and an approval on one chat as separate requests, oldest first", () => {
    const pending = {
      approvals: [approval("a1", "2026-12-13T10:05:00Z")],
      userInputs: [input("q1", "2026-12-13T10:00:00Z")],
    };
    const requests = deriveNeedsYouRequests(
      [shell("t1", { hasPendingApprovals: true, hasPendingUserInput: true })],
      () => pending as never,
    );
    expect(requests.map((request) => [request.kind, request.summary])).toEqual([
      ["question", "Question q1?"],
      ["approval", "Run a1"],
    ]);
  });

  it("uses plain-language approval summaries instead of raw JSON in the Needs you sidebar", () => {
    const pending = {
      approvals: [
        {
          ...approval("figcraft-create", "2026-12-13T10:01:00Z"),
          requestKind: "permission",
          detail:
            'Create 1 frame (Winter Cottage) with 12 rectangles, 4 ellipses in the open app.\n\n{\n  "target": "97710479-d4a3",\n  "elements": []\n}',
        },
        {
          ...approval("docs-write", "2026-12-13T10:02:00Z"),
          requestKind: "permission",
          detail: JSON.stringify(
            { app: "content", tool: "update-content-page", arguments: { pageId: "p1" } },
            null,
            2,
          ),
        },
        {
          ...approval("raw-canvas", "2026-12-13T10:03:00Z"),
          requestKind: "command",
          detail: '{\n  "target": "97710479-d4a3",\n  "elements": [\n    { "type": "rectangle"',
        },
      ],
      userInputs: [],
    };
    const requests = deriveNeedsYouRequests(
      [shell("t1", { hasPendingApprovals: true })],
      () => pending as never,
    );
    expect(requests.map((request) => request.summary)).toEqual([
      "Create 1 frame (Winter Cottage) with 12 rectangles, 4 ellipses in the open app.",
      "Content · Update content page",
      "Add editable objects to the canvas.",
    ]);
  });

  it("only uses a project mod workspace for commands that run outside a worktree", () => {
    const pending = {
      approvals: [approval("inspect", "2026-12-13T10:01:00Z")],
      userInputs: [],
    };
    const requests = deriveNeedsYouRequests(
      [
        shell("first", { hasPendingApprovals: true }),
        shell("second", { hasPendingApprovals: true, worktreePath: "/other" }),
      ],
      () => pending as never,
    );
    expect(requests.map((request) => request.projectCommand)).toEqual([true, false]);
  });

  it("skips archived chats and chats with nothing pending", () => {
    const requests = deriveNeedsYouRequests(
      [
        shell("t1", { hasPendingUserInput: true, archivedAt: "2026-12-12T00:00:00Z" }),
        shell("t2"),
        shell("t3", { hasPendingUserInput: true, projectId: "hidden-project" as never }),
      ],
      () => ({ approvals: [], userInputs: [input("q", "2026-12-13T10:00:00Z")] }) as never,
    );
    expect(requests.map((request) => request.projectKey)).toEqual(["env-1:hidden-project"]);
  });
});

describe("dismissal", () => {
  const thread = { environmentId, threadId: ThreadId.make("t1") };
  const first = needsYouRequestKey(thread, "a1");
  const second = needsYouRequestKey(thread, "a2");
  const requests = deriveNeedsYouRequests(
    [shell("t1", { hasPendingApprovals: true })],
    () =>
      ({
        approvals: [approval("a1", "2026-12-13T10:00:00Z"), approval("a2", "2026-12-13T11:00:00Z")],
        userInputs: [],
      }) as never,
  );

  it("hides only the dismissed request, so a new approval on the same chat surfaces", () => {
    const { visible, hidden } = partitionNeedsYou(requests, [first]);
    expect(visible.map((request) => request.key)).toEqual([second]);
    expect(hidden.map((request) => request.key)).toEqual([first]);
  });

  it("restores by removing keys and does not duplicate on repeat dismissal", () => {
    expect(addDismissedKeys([first], [first, second])).toEqual([first, second]);
    expect(removeDismissedKeys([first, second], [first])).toEqual([second]);
  });
});
