import { expect, it } from "vite-plus/test";

import { initialScrollChromeTracker, nextScrollChrome } from "./scrollChrome";

const page = { viewportHeight: 700, contentHeight: 4000 };

function run(ys: ReadonlyArray<number>, sample = page, collapsed = false) {
  let state = { collapsed, tracker: initialScrollChromeTracker };
  const trace: boolean[] = [];
  for (const y of ys) {
    state = nextScrollChrome(state.collapsed, state.tracker, { ...sample, y });
    trace.push(state.collapsed);
  }
  return trace;
}

it("hides after a deliberate downward run, not on small drags", () => {
  expect(run([5, 20, 30, 40]).at(-1)).toBe(false);
  expect(run([5, 20, 40, 60]).at(-1)).toBe(true);
});

it("shows again after a short upward flick or near the top", () => {
  expect(run([20, 80, 200, 190]).at(-1)).toBe(true);
  expect(run([20, 80, 200, 176]).at(-1)).toBe(false);
  expect(run([20, 80, 10]).at(-1)).toBe(false);
});

it("ignores rubber-band bounce at the bottom of the page", () => {
  // Scrolled down to the end, the page bounces past max offset and settles back.
  expect(run([20, 80, 3300, 3340, 3305, 3300])).toEqual([false, true, true, true, true, true]);
});

it("ignores bounce above the top and never hides on short pages", () => {
  expect(run([-40, -10, 0]).some(Boolean)).toBe(false);
  expect(run([20, 80, 200], { viewportHeight: 700, contentHeight: 720 }).some(Boolean)).toBe(false);
});
