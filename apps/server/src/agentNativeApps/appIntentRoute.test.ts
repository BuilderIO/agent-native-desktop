import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { AgentNativeAppError } from "./AgentNativeAppClient.ts";
import { routeActionArgs, routeResultFromCall, routeResultFromError } from "./appIntentRoute.ts";

describe("routeResultFromCall", () => {
  it.each([
    [
      "structured ok",
      {
        isError: false,
        text: "",
        structured: { status: "ok", app: "mail", cached: true, confidence: 0.85 },
      },
      { status: "ok", app: "mail", cached: true },
    ],
    [
      "low confidence defers opening the pane",
      { isError: false, text: "", structured: { status: "ok", app: "mail", confidence: 0.84 } },
      { status: "ok", app: "none" },
    ],
    [
      "a legacy proposal without confidence defers opening the pane",
      { isError: false, text: "", structured: { status: "ok", app: "mail" } },
      { status: "ok", app: "none" },
    ],
    [
      "ok with the answer only in text",
      { isError: false, text: JSON.stringify({ status: "ok", app: "none", latencyMs: 210 }) },
      { status: "ok", app: "none", latencyMs: 210 },
    ],
    [
      "the hosted side says it is not configured",
      { isError: false, text: JSON.stringify({ status: "not_configured", reason: "no_key" }) },
      { status: "not_configured", reason: "no_key" },
    ],
    [
      "an action Dispatch does not have yet",
      { isError: true, text: "Unknown tool: route-app-intent" },
      { status: "not_configured", reason: "action_missing" },
    ],
    [
      "any other action error",
      { isError: true, text: "model timeout" },
      { status: "failed", reason: "model timeout" },
    ],
    [
      "an answer that is not the contract",
      { isError: false, text: "mail" },
      { status: "failed", reason: "invalid_response" },
    ],
    [
      "an ok without an app",
      { isError: false, text: "", structured: { status: "ok" } },
      { status: "failed", reason: "invalid_response" },
    ],
  ])("%s", (_name, call, expected) => {
    expect(routeResultFromCall(call)).toEqual(expected);
  });
});

describe("routeResultFromError", () => {
  it.each([
    ["protocol", "Tool not found: route-app-intent", "not_configured", "action_missing"],
    ["unavailable", "The app returned HTTP 404.", "not_configured", "action_missing"],
    ["unauthorized", "The app's sign-in expired or was revoked.", "failed", "unauthorized"],
    [
      "unavailable",
      "The app did not answer within 4s.",
      "failed",
      "The app did not answer within 4s.",
    ],
  ] as const)("%s: %s", (kind, message, status, reason) => {
    expect(routeResultFromError(new AgentNativeAppError({ kind, message }))).toEqual({
      status,
      reason,
    });
  });
});

describe("routeActionArgs", () => {
  it("sends the request as the hosted action's `text` field", () => {
    expect(
      routeActionArgs({
        threadId: ThreadId.make("thread"),
        message: "any urgent emails?",
        openApp: "calendar",
      }),
    ).toEqual({
      text: "any urgent emails?",
      openApp: "calendar",
    });
  });
});
