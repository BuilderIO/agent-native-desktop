import type { TelemetryTrackInput } from "@t3tools/contracts/telemetry";

/**
 * Only the Desktop renderer runs the recorder, so no other client surface attributes events to a
 * replay. `AnalyticsService.record` still checks the pair against this install's `distinct_id`.
 */
export function replaySessionOptions(
  clientSurface: unknown,
  input: Pick<TelemetryTrackInput, "replaySession">,
) {
  return clientSurface === "desktop" && input.replaySession !== undefined
    ? { replaySession: input.replaySession }
    : undefined;
}
