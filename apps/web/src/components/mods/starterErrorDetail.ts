import type { DispatchStarterSetupFailure } from "@agent-native/shell";
import { msg, type M } from "gt-react";

export function formatWorkspaceModFailure(
  resolve: M,
  failure: DispatchStarterSetupFailure | undefined,
): string {
  switch (failure?.code) {
    case "timeout":
      return resolve(msg("The workspace service timed out. Try again in a moment."));
    case "network":
      return failure.netError
        ? resolve(
            msg`Could not reach the workspace service (${{ code: failure.netError }}). Check your connection and try again.`,
          )
        : resolve(msg("Check your connection and try again."));
    case "http":
      if (failure.httpStatus === 403) {
        return resolve(msg("Access was denied (HTTP 403). Sign out and back in, then try again."));
      }
      if (failure.httpStatus !== undefined) {
        return resolve(
          msg`The workspace service returned HTTP ${{ status: String(failure.httpStatus) }}.`,
        );
      }
      return resolve(msg("The workspace service returned an error. Try again in a moment."));
    case "invalid-response":
      return resolve(msg("The workspace service returned an unexpected response."));
    case "load-failed":
      return failure.netError
        ? resolve(msg`Could not load the workspace session (${{ code: failure.netError }}).`)
        : resolve(msg("Could not load the workspace session."));
    case "session-unavailable":
      return resolve(msg("The desktop workspace session is unavailable. Restart and try again."));
    default:
      return resolve(msg("Check your connection and try again."));
  }
}
