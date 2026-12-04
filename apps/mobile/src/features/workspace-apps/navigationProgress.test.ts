import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createNavigationProgress } from "./navigationProgress";

describe("workspace app navigation progress", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }));
  afterEach(() => vi.useRealTimers());

  it("skips a warm or fast load entirely", () => {
    const render = vi.fn();
    const progress = createNavigationProgress(render);

    progress.setLoading(false);
    progress.setLoading(true);
    vi.advanceTimersByTime(174);
    progress.setLoading(false);
    vi.runAllTimers();

    expect(render).not.toHaveBeenCalled();
  });

  it("holds a visible strip for at least 300 ms before completing", () => {
    const render = vi.fn();
    const progress = createNavigationProgress(render);

    progress.setLoading(true);
    vi.advanceTimersByTime(175);
    progress.setLoading(false);
    vi.advanceTimersByTime(299);
    expect(render.mock.calls).toEqual([["loading"]]);

    vi.advanceTimersByTime(1);
    expect(render.mock.calls).toEqual([["loading"], ["finishing"]]);
    vi.runAllTimers();
    expect(render.mock.calls).toEqual([["loading"], ["finishing"], ["hidden"]]);
  });

  it("keeps a single strip visible through chained loads", () => {
    const render = vi.fn();
    const progress = createNavigationProgress(render);

    progress.setLoading(true);
    vi.advanceTimersByTime(600);
    progress.setLoading(false);
    vi.advanceTimersByTime(150);
    progress.setLoading(true);
    vi.advanceTimersByTime(200);
    expect(render.mock.calls).toEqual([["loading"]]);

    progress.setLoading(false);
    vi.runAllTimers();
    expect(render.mock.calls).toEqual([["loading"], ["finishing"], ["hidden"]]);
  });

  it("cancels a pending fade reset when loading resumes", () => {
    const render = vi.fn();
    const progress = createNavigationProgress(render);

    progress.setLoading(true);
    vi.advanceTimersByTime(600);
    progress.setLoading(false);
    vi.advanceTimersByTime(180);
    progress.setLoading(true);
    vi.runAllTimers();
    expect(render.mock.calls).toEqual([["loading"], ["finishing"], ["loading"]]);

    progress.reset();
    vi.runAllTimers();
    expect(render.mock.calls.at(-1)).toEqual(["hidden"]);
  });
});
