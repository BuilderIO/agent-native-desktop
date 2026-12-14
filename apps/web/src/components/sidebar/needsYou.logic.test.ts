import { EnvironmentId, ThreadId } from "@t3tools/contracts";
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
