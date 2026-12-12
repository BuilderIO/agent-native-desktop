// @effect-diagnostics nodeBuiltinImport:off -- Keep the launcher's release metadata beside the isolated host.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { version } from "./T3Host.ts";

const day = 86_400_000;
const intervals = { daily: day, weekly: 7 * day, manual: Infinity };
type Schedule = keyof typeof intervals;
interface Status {
  checkedAt: number;
  available: string | null;
  schedule: Schedule;
}
const feed = "https://api.github.com/repos/pingdotgg/t3code/releases?per_page=10";
const release = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-nightly\.\d{8}\.\d{1,12})?$/;

async function upstream() {
  // @effect-diagnostics-next-line globalFetch:off -- Public metadata only, independent of Electron's session.
  const response = await fetch(feed, {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`T3 Code release check failed (${response.status}).`);
  const releases: unknown = await response.json();
  let newest: string | undefined;
  if (Array.isArray(releases)) {
    for (const item of releases) {
      if (item?.draft !== false || typeof item.tag_name !== "string") continue;
      const tag = item.tag_name.slice(1);
      if (!item.tag_name.startsWith("v") || !release.test(tag)) continue;
      if (item.prerelease !== tag.includes("-nightly.")) continue;
      if (!newest || compareSemverVersions(tag, newest) > 0) newest = tag;
    }
  }
  if (!newest) throw new Error("No valid T3 Code releases found.");
  return compareSemverVersions(newest, version) > 0 ? newest : null;
}

export function createT3Updates(root: string, clock = Date.now) {
  const file = NodePath.join(root, "t3-updates.json");
  type State = Status & { retryAt: number };
  async function load(): Promise<State> {
    const empty: State = { checkedAt: 0, available: null, schedule: "weekly", retryAt: 0 };
    try {
      const { schedule, checkedAt, retryAt, available, pin } = JSON.parse(
        await NodeFSP.readFile(file, "utf8"),
      );
      if (schedule === "manual" || schedule === "daily" || schedule === "weekly")
        empty.schedule = schedule;
      if (pin !== version) return empty;
      if (
        Number.isSafeInteger(checkedAt) &&
        checkedAt >= 0 &&
        checkedAt <= clock() &&
        Number.isSafeInteger(retryAt) &&
        retryAt <= clock() + day &&
        (available === null ||
          (typeof available === "string" &&
            release.test(available) &&
            compareSemverVersions(available, version) > 0))
      )
        return { ...empty, checkedAt, retryAt, available };
    } catch {
      return empty;
    }
    return empty;
  }

  let state = load();
  let pending: Promise<Status> | undefined;
  const snapshot = ({ checkedAt, available, schedule }: State): Status => ({
    checkedAt,
    available,
    schedule,
  });

  // Serialize disk writes only. A slow check must leave status and schedule changes responsive.
  function update(change: Partial<State>) {
    const previous = state;
    const next = previous.then(async (current) => {
      const value = { ...current, ...change };
      await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
      const temp = file + ".tmp";
      await NodeFSP.writeFile(temp, JSON.stringify({ ...value, pin: version }), { mode: 0o600 });
      await NodeFSP.rename(temp, file);
      return value;
    });
    state = next.catch(() => previous);
    return next.then(snapshot);
  }

  function check() {
    pending ??= upstream()
      .then(
        (available) => update({ available, checkedAt: clock(), retryAt: 0 }),
        async (error) => {
          await update({ retryAt: clock() + 3_600_000 });
          throw error;
        },
      )
      .finally(() => {
        pending = undefined;
      });
    return pending;
  }

  return {
    onOpen(onDue?: () => void) {
      void state
        .then(({ schedule, checkedAt, retryAt }) => {
          const now = clock();
          if (schedule === "manual" || now < retryAt) return;
          if (!checkedAt || now - checkedAt >= intervals[schedule]) {
            if (!pending) onDue?.();
            return check();
          }
        })
        .catch(() => undefined);
    },
    status: () => state.then(snapshot),
    check,
    async setSchedule(schedule: Schedule) {
      if (typeof schedule !== "string" || !Object.hasOwn(intervals, schedule))
        throw new Error("Invalid T3 Code update schedule.");
      return update({ schedule });
    },
  };
}
