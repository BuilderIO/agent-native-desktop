import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

/** Build times use the viewer's local timezone, matching the rest of the app's timestamps. */
export function formatBuildVersion(version: string, builtAt?: string | null): string {
  if (!builtAt) return version;
  const date = DateTime.make(builtAt);
  if (Option.isNone(date)) return version;
  const built = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(DateTime.toEpochMillis(date.value))
    .replace(",", "");
  return `${version} · built ${built}`;
}
