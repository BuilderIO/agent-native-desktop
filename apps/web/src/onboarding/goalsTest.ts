import { OnboardingGroup } from "@t3tools/contracts/telemetry";
import * as Schema from "effect/Schema";

const GROUP_KEY = "agent-native:onboarding-goals-test";
/** QA sets this to `store` or `goals` to see that group. Such a session is never counted. */
export const GOALS_TEST_OVERRIDE_KEY = `${GROUP_KEY}:override`;

const isGroup = Schema.is(OnboardingGroup);

function read(key: string) {
  try {
    const value = localStorage.getItem(key);
    return isGroup(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * The group this install stays in. Call it only for someone who qualifies, so both groups hold the
 * same kind of people. Not enrolled means nothing about the test may be reported.
 */
export function joinGoalsTest(random: () => number = Math.random): {
  readonly group: OnboardingGroup;
  readonly enrolled: boolean;
} {
  const override = read(GOALS_TEST_OVERRIDE_KEY);
  if (override) return { group: override, enrolled: false };
  const saved = read(GROUP_KEY);
  if (saved) return { group: saved, enrolled: true };
  const group = random() < 0.5 ? "store" : "goals";
  try {
    localStorage.setItem(GROUP_KEY, group);
  } catch {
    // Unsaved, the next attempt could land in the other group.
  }
  return read(GROUP_KEY) === group
    ? { group, enrolled: true }
    : { group: "store", enrolled: false };
}
