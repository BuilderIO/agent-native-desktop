// oxlint-disable effecttsgo/node-builtin-import -- Keep the launcher's release metadata beside the isolated host.
import { t3Guest } from "@agent-native/shell/t3Guest";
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
const release = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-nightly\.\d{8}\.\d{1,12})?$/;

async function github(url: string) {
  // oxlint-disable-next-line effecttsgo/global-fetch -- Public metadata only, independent of Electron's session.
  const response = await fetch(url, {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error(`T3 release check failed (${response.status}).`);
  return response.json() as Promise<unknown>;
}

// The verified client can include fixes after the tag. Never downgrade it to the tag or
// run a newer checkout's build scripts against an unverified native runtime.
async function verifyStable(currentVersion: string) {
  const api = new URL(t3Guest.releases);
  api.pathname += "/latest";
  api.search = "";
  const latest = await github(api.href);
  if (
    !latest ||
    typeof latest !== "object" ||
    !("draft" in latest) ||
    latest.draft !== false ||
    !("prerelease" in latest) ||
    latest.prerelease !== false ||
    !("tag_name" in latest) ||
    typeof latest.tag_name !== "string" ||
    !/^v\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(latest.tag_name)
  )
    throw new Error("Could not verify the latest stable T3 release.");
  if (latest.tag_name !== "v" + currentVersion)
    throw new Error(
      "Latest stable T3 " +
        latest.tag_name +
        " does not match this Desktop's verified runtime. No source changes were made.",
    );
  const comparison = new URL("../compare/" + latest.tag_name + "..." + t3Guest.revision, api);
  comparison.searchParams.set("per_page", "1");
  const result = await github(comparison.href);
  if (
    !result ||
    typeof result !== "object" ||
    !("status" in result) ||
    (result.status !== "identical" && result.status !== "ahead")
  )
    throw new Error(
      "Could not verify that the pinned T3 source includes the latest stable release.",
    );
  return currentVersion;
}

async function upstream(currentVersion: string) {
  const allowPrerelease = currentVersion.includes("-");
  const releases = await github(t3Guest.releases);
  let newest: string | undefined;
  let skippedNightly = false;
  if (Array.isArray(releases)) {
    for (const item of releases) {
      if (item?.draft !== false || typeof item.tag_name !== "string") continue;
      const tag = item.tag_name.slice(1);
      if (!item.tag_name.startsWith("v") || !release.test(tag)) continue;
      if (item.prerelease !== tag.includes("-nightly.")) continue;
      if (!allowPrerelease && item.prerelease) {
        skippedNightly = true;
        continue;
      }
      if (!newest || compareSemverVersions(tag, newest) > 0) newest = tag;
    }
  }
  // Upstream publishes nightlies several times a day, so the newest page can hold no stable
  // release at all. That means nothing newer is known, not that the check failed.
  if (!newest && skippedNightly) return null;
  if (!newest) throw new Error("No valid T3 releases found.");
  return compareSemverVersions(newest, currentVersion) > 0 ? newest : null;
}

export function createT3Updates(root: string, clock = Date.now, currentVersion: string = version) {
  const file = NodePath.join(root, "t3-updates.json");
  type State = Status & { retryAt: number; replayAfter: number };
  async function load(): Promise<State> {
    const empty: State = {
      checkedAt: 0,
      available: null,
      schedule: "weekly",
      retryAt: 0,
      replayAfter: 0,
    };
    try {
      const { schedule, checkedAt, retryAt, replayAfter, available, pin } = JSON.parse(
        await NodeFSP.readFile(file, "utf8"),
      );
      if (schedule === "manual" || schedule === "daily" || schedule === "weekly")
        empty.schedule = schedule;
      if (pin !== currentVersion) return empty;
      if (Number.isSafeInteger(replayAfter) && replayAfter > 0 && replayAfter <= clock() + day)
        empty.replayAfter = replayAfter;
      if (
        Number.isSafeInteger(checkedAt) &&
        checkedAt >= 0 &&
        checkedAt <= clock() &&
        Number.isSafeInteger(retryAt) &&
        retryAt <= clock() + day &&
        (available === null ||
          (typeof available === "string" &&
            release.test(available) &&
            (currentVersion.includes("-") || !available.includes("-")) &&
            compareSemverVersions(available, currentVersion) > 0))
      )
        return { ...empty, checkedAt, retryAt, available };
    } catch {
      return empty;
    }
    return empty;
  }

  let state = load();
  let pending: Promise<Status> | undefined;
  let replaying = false;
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
      await NodeFSP.writeFile(temp, JSON.stringify({ ...value, pin: currentVersion }), {
        mode: 0o600,
      });
      await NodeFSP.rename(temp, file);
      return value;
    });
    state = next.catch(() => previous);
    return next.then(snapshot);
  }

  function check() {
    pending ??= upstream(currentVersion)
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

  async function replay(run: () => boolean | void | Promise<boolean | void>) {
    replaying = true;
    try {
      // Persist before the build. Quitting midway must not postpone it until the next weekly check.
      await update({ replayAfter: clock() + 3_600_000 });
      if ((await run()) !== false) await update({ replayAfter: 0 });
    } finally {
      replaying = false;
    }
  }

  return {
    async onOpen(onDue?: () => boolean | void | Promise<boolean | void>) {
      const { schedule, checkedAt, retryAt, replayAfter } = await state;
      if (schedule === "manual") return;
      const now = clock();
      const due = now >= retryAt && (!checkedAt || now - checkedAt >= intervals[schedule]);
      const replayDue = replayAfter ? now >= replayAfter : due;
      await Promise.allSettled([
        onDue && replayDue && !replaying ? replay(onDue) : undefined,
        due ? check() : undefined,
      ]);
    },
    status: () => state.then(snapshot),
    check,
    verifyStable: () => verifyStable(currentVersion),
    async setSchedule(schedule: Schedule) {
      if (typeof schedule !== "string" || !Object.hasOwn(intervals, schedule))
        throw new Error("Invalid T3 update schedule.");
      return update({ schedule });
    },
  };
}
