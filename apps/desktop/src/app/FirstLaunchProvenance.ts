/** First-launch provenance sampled before the shell writes state: a pre-existing
 * base dir or a recorded marker means the app ran before, so OS login state is
 * authoritative. Unknown/unreadable input and QA profiles are `unknown`; only
 * `fresh` may change OS login state. */

/** Marker written as the shell's first durable packaged write. */
export const FIRST_LAUNCH_MARKER_FILE = "first-launch.json";

export type FirstLaunchProvenance = "fresh" | "existing" | "unknown";

/** Whether the durable first-launch marker could be read. */
export type FirstLaunchMarkerState = "missing" | "present" | "unreadable";

export function resolveFirstLaunchProvenance(input: {
  readonly marker: FirstLaunchMarkerState;
  readonly baseDirPreexisting: boolean | "unknown";
  readonly isolated: boolean;
}): FirstLaunchProvenance {
  // A QA/proof profile is never a real end-user install; preserve everything.
  if (input.isolated) return "unknown";
  if (input.marker === "present") return "existing";
  if (input.marker === "unreadable") return "unknown";
  if (input.baseDirPreexisting === "unknown") return "unknown";
  return input.baseDirPreexisting ? "existing" : "fresh";
}
