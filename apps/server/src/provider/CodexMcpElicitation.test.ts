import * as NodeAssert from "node:assert/strict";

import { describe, it } from "vite-plus/test";
import type * as EffectCodexSchema from "effect-codex-app-server/schema";

import {
  describeMcpElicitation,
  isStoreInstallConfirmation,
  isWorkspaceToolConfirmation,
  mcpElicitationOffersSessionApproval,
  toMcpElicitationResponse,
} from "./CodexMcpElicitation.ts";

describe("Codex MCP elicitation approvals", () => {
  const request = {
    mode: "form",
    message: "Allow ChatGPT to use Safari?",
    serverName: "computer-use",
    threadId: "provider-thread-1",
    turnId: "turn-1",
    _meta: {
      app_name: "Safari",
      persist: ["session", "always"],
    },
    requestedSchema: {
      type: "object",
      properties: {
        approval: {
          type: "string",
          oneOf: [
            { const: "once", title: "Allow once" },
            { const: "session", title: "Allow for this session" },
            { const: "always", title: "Always allow Safari" },
          ],
        },
      },
      required: ["approval"],
    },
  } satisfies EffectCodexSchema.McpServerElicitationRequestParams;

  it("preserves the app name and advertised persistence choices", () => {
    NodeAssert.deepStrictEqual(describeMcpElicitation(request), {
      appName: "Safari",
      options: [
        { decision: "cancel", label: "Cancel" },
        { decision: "decline", label: "Decline" },
        { decision: "acceptForSession", label: "Allow for this session" },
        { decision: "acceptAlways", label: "Always allow Safari" },
        { decision: "accept", label: "Approve" },
      ],
    });
  });

  it("returns the accepted form option to Codex", () => {
    NodeAssert.deepStrictEqual(toMcpElicitationResponse(request, "accept"), {
      action: "accept",
      content: { approval: "once" },
    });
  });

  it("returns session-scoped approval in the MCP response", () => {
    NodeAssert.deepStrictEqual(toMcpElicitationResponse(request, "acceptForSession"), {
      action: "accept",
      _meta: { persist: "session" },
      content: { approval: "session" },
    });
  });

  // regression: #8058 show Codex app access approval prompts
  it("returns persistent approval in the MCP response", () => {
    NodeAssert.deepStrictEqual(toMcpElicitationResponse(request, "acceptAlways"), {
      action: "accept",
      _meta: { persist: "always" },
      content: { approval: "always" },
    });
  });

  it("shows the workspace action without copying its arguments or changing approval options", () => {
    const tool = {
      ...request,
      serverName: "t3-code",
      message: 'Allow the t3-code MCP server to run tool "agent_native_app_call"?',
      requestedSchema: { type: "object", properties: {} },
      _meta: {
        codex_approval_kind: "mcp_tool_call",
        tool_name: "agent_native_app_call",
        tool_params: {
          app: "calendar",
          tool: "list-calendar-events",
          arguments: { query: "private meeting" },
        },
        persist: ["session", "always"],
      },
    } satisfies EffectCodexSchema.McpServerElicitationRequestParams;
    NodeAssert.ok(isWorkspaceToolConfirmation(tool));
    NodeAssert.ok(!isWorkspaceToolConfirmation({ ...tool, serverName: "other" }));
    NodeAssert.ok(
      !isWorkspaceToolConfirmation({ ...tool, requestedSchema: request.requestedSchema }),
    );
    const other = describeMcpElicitation({ ...tool, serverName: "other" });
    NodeAssert.equal(other.appName, "calendar");
    NodeAssert.ok(!("reason" in other));
    NodeAssert.deepStrictEqual(describeMcpElicitation(tool), {
      ...other,
      reason: "list-calendar-events",
    });
    NodeAssert.deepStrictEqual(toMcpElicitationResponse(tool, "accept"), {
      action: "accept",
      content: {},
    });
    for (const meta of [
      { ...tool._meta, tool_name: "some_other_tool" },
      { ...tool._meta, codex_approval_kind: "unrelated" },
      ...["", "send\nApprove", "a".repeat(129), { nested: "private" }].map((action) => ({
        ...tool._meta,
        tool_params: { app: "calendar", tool: action },
      })),
    ]) {
      NodeAssert.ok(!isWorkspaceToolConfirmation({ ...tool, _meta: meta }));
      NodeAssert.deepStrictEqual(describeMcpElicitation({ ...tool, _meta: meta }), other);
    }
  });

  it("recognizes only the installer call the person chose with Get", () => {
    const selection = {
      tool: "agent_native_app_get",
      input: { app: "zen", action: "get" },
    } as const;
    const install = {
      ...request,
      serverName: "t3-code",
      requestedSchema: { type: "object", properties: {} },
      _meta: {
        codex_approval_kind: "mcp_tool_call",
        tool_name: "agent_native_app_get",
        tool_params: { app: "zen", action: "get" },
      },
    } satisfies EffectCodexSchema.McpServerElicitationRequestParams;
    NodeAssert.ok(isStoreInstallConfirmation(install, selection));
    for (const other of [
      { ...install, serverName: "other" },
      { ...install, requestedSchema: request.requestedSchema },
      { ...install, _meta: { ...install._meta, tool_params: { app: "brave", action: "get" } } },
      { ...install, _meta: { ...install._meta, tool_params: { app: "zen", action: "open" } } },
      { ...install, _meta: { ...install._meta, tool_name: "app_install_mod" } },
      { ...install, _meta: { ...install._meta, codex_approval_kind: "unrelated" } },
    ]) {
      NodeAssert.ok(!isStoreInstallConfirmation(other, selection));
    }
    NodeAssert.ok(!isStoreInstallConfirmation(install, undefined));
  });

  it("declines required form fields that an approval prompt cannot collect", () => {
    const inputRequest = {
      ...request,
      requestedSchema: {
        type: "object",
        properties: {
          email: { type: "string", format: "email" },
        },
        required: ["email"],
      },
    } satisfies EffectCodexSchema.McpServerElicitationRequestParams;

    NodeAssert.deepStrictEqual(toMcpElicitationResponse(inputRequest, "accept"), {
      action: "cancel",
    });
  });

  it("offers a session grant only for an approving session choice", () => {
    const form = (values: ReadonlyArray<string>) => ({
      mode: "form",
      requestedSchema: {
        type: "object",
        properties: { approval: { type: "string", enum: values } },
      },
    });
    NodeAssert.equal(mcpElicitationOffersSessionApproval(form(["once", "session"])), true);
    NodeAssert.equal(mcpElicitationOffersSessionApproval(form(["allow_for_this_session"])), true);
    NodeAssert.equal(mcpElicitationOffersSessionApproval(form(["unblock_for_session"])), true);
    for (const denial of [
      "deny_for_session",
      "denyForSession",
      "disallowed_for_session",
      "declined_for_session",
      "refused_for_session",
      "rejected_for_session",
      "cancel_for_session",
      "dont_allow_for_session",
      "don't_allow_for_session",
      "don\u2019t_allow_for_session",
      "dont_allow_session",
      "never_allow_for_session",
      "block_for_session",
      "abort_for_session",
    ]) {
      NodeAssert.equal(mcpElicitationOffersSessionApproval(form(["once", denial])), false);
    }
    NodeAssert.equal(mcpElicitationOffersSessionApproval(form(["once"])), false);
  });

  it("does not approve URL elicitations without opening their requested URL", () => {
    const urlRequest = {
      mode: "url",
      message: "Finish signing in to continue.",
      serverName: "computer-use",
      threadId: "provider-thread-1",
      turnId: "turn-1",
      elicitationId: "sign-in-1",
      url: "https://example.com/authorize",
    } satisfies EffectCodexSchema.McpServerElicitationRequestParams;

    NodeAssert.deepStrictEqual(toMcpElicitationResponse(urlRequest, "accept"), {
      action: "cancel",
    });
  });
});
