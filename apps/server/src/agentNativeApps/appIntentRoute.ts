import { AppIntentRouteResult, type AppIntentRouteInput } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { AgentNativeAppError, AppToolCallResult } from "./AgentNativeAppClient.ts";

/** The hosted Dispatch action that picks an app for a message with one Decisions-API question. */
export const ROUTE_ACTION = "route-app-intent";
/** The route runs beside the agent turn, so a slow answer is dropped rather than waited for. */
export const ROUTE_TIMEOUT_MS = 4_000;

// The hosted action names the request `text`; any other key fails its input schema.
export const routeActionArgs = (input: AppIntentRouteInput) => ({
  text: input.message,
  ...(input.openApp === undefined ? {} : { openApp: input.openApp }),
  ...(input.previousTurn === undefined ? {} : { previousTurn: input.previousTurn }),
});

const decodeResult = Schema.decodeUnknownOption(AppIntentRouteResult);

// A Dispatch that predates the action answers like any app asked for a tool it lacks.
const MISSING_ACTION =
  /unknown (?:tool|action)|not found|no such|not registered|does not exist|HTTP 404/i;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const failed = (reason: string): AppIntentRouteResult => ({ status: "failed", reason });

export function routeResultFromCall(call: AppToolCallResult): AppIntentRouteResult {
  if (call.isError)
    return MISSING_ACTION.test(call.text)
      ? { status: "not_configured", reason: "action_missing" }
      : failed(call.text.slice(0, 200) || "action_error");
  const decoded = decodeResult(call.structured ?? parseJson(call.text));
  return Option.isSome(decoded) ? decoded.value : failed("invalid_response");
}

export function routeResultFromError(error: AgentNativeAppError): AppIntentRouteResult {
  if (MISSING_ACTION.test(error.message))
    return { status: "not_configured", reason: "action_missing" };
  return failed(error.kind === "unauthorized" ? "unauthorized" : error.message.slice(0, 200));
}
