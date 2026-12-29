import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { GOALS_TEST_OVERRIDE_KEY, joinGoalsTest } from "./goalsTest";

const saved = new Map<string, string>();
beforeEach(() => {
  saved.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("keeps an install in the group it was first given", () => {
  expect(joinGoalsTest(() => 0.5)).toEqual({ group: "goals", enrolled: true });
  expect(joinGoalsTest(() => 0)).toEqual({ group: "goals", enrolled: true });
  saved.clear();
  expect(joinGoalsTest(() => 0.49)).toEqual({ group: "store", enrolled: true });
  expect(joinGoalsTest(() => 0.99)).toEqual({ group: "store", enrolled: true });
});

it("leaves out a session with a chosen group or a group it cannot save", () => {
  saved.set(GOALS_TEST_OVERRIDE_KEY, "goals");
  expect(joinGoalsTest(() => 0)).toEqual({ group: "goals", enrolled: false });
  expect([...saved.keys()]).toEqual([GOALS_TEST_OVERRIDE_KEY]);

  saved.clear();
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => {
      throw new Error("full");
    },
  });
  expect(joinGoalsTest(() => 0.99)).toEqual({ group: "store", enrolled: false });
});
