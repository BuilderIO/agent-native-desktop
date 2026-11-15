import { describe, expect, it } from "vite-plus/test";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

describe("WebSocket RPC contracts", () => {
  it.each([
    ["appActionApproval.list", { threadId: "thread-1" }],
    [
      "appActionApproval.decide",
      {
        threadId: "thread-1",
        id: "approval-1",
        app: "calendar",
        tool: "invite-event-participants",
        arguments: {
          eventId: "demo-nonexistent-event-000",
          emails: ["sewell.steve@gmail.com"],
          sendUpdates: "all",
        },
        decision: "deny",
      },
    ],
  ])("registers %s for thread-scoped approval cards", (tag, payload) => {
    const request = WsRpcGroup.requests.get(tag);
    expect(request, `${tag} is not registered`).toBeDefined();
    if (request === undefined) return;
    const decode = Schema.decodeUnknownExit(request.payloadSchema);
    expect(Exit.isSuccess(decode(payload))).toBe(true);
    expect(Exit.isFailure(decode({ ...payload, threadId: undefined }))).toBe(true);
  });

  it("rejects server-internal commands sent to dispatchCommand", () => {
    const dispatchCommand = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
    if (dispatchCommand === undefined) throw new Error("dispatchCommand is not registered");
    const decode = Schema.decodeUnknownExit(dispatchCommand.payloadSchema);

    expect(
      Exit.isFailure(
        decode({
          type: "checkpoint.rollback.fail",
          commandId: "forged-rollback-failure",
          threadId: "thread-1",
          requestId: "rollback-1",
          message: "Forged failure.",
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decode({
          type: "checkpoint.rollback",
          commandId: "rollback-1",
          threadId: "thread-1",
          scopeId: "scope-1",
          checkpointId: "checkpoint-1",
        }),
      ),
    ).toBe(true);
  });

  it("lets the server pick a new worktree's folder", () => {
    const createWorktree = WsRpcGroup.requests.get(WS_METHODS.vcsCreateWorktree);
    if (createWorktree === undefined) throw new Error("vcs.createWorktree is not registered");
    const decode = Schema.decodeUnknownExit(createWorktree.payloadSchema);
    const request = { cwd: "/repo", refName: "main", newRefName: "feature/x" };

    expect(Exit.isSuccess(decode({ ...request, path: null }))).toBe(true);
    expect(Exit.isFailure(decode({ ...request, path: "/repo/.git/hooks" }))).toBe(true);
  });
});
