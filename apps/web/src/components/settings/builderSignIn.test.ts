import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createBuilderSignIn } from "./builderSignIn";

describe("createBuilderSignIn", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("expires a waiting sign-in once the callback window closes, then retries explicitly", () => {
    const signIn = createBuilderSignIn();
    const first = signIn.begin();
    signIn.waiting(first, 600_000);
    vi.advanceTimersByTime(599_999);
    expect(signIn.getPhase()).toBe("waiting");
    vi.advanceTimersByTime(1);
    expect(signIn.getPhase()).toBe("expired");

    const retry = signIn.begin();
    expect(signIn.getPhase()).toBe("preparing");
    signIn.waiting(retry, 600_000);
    expect(signIn.getPhase()).toBe("waiting");
  });

  it("lets a stale timer neither expire nor reset a newer attempt", () => {
    const signIn = createBuilderSignIn();
    signIn.waiting(signIn.begin(), 600_000);
    vi.advanceTimersByTime(300_000);

    const retry = signIn.begin();
    signIn.waiting(retry, 600_000);
    vi.advanceTimersByTime(300_000);
    expect(signIn.getPhase()).toBe("waiting");
    vi.advanceTimersByTime(300_000);
    expect(signIn.getPhase()).toBe("expired");
  });

  it("ignores a late result from a superseded attempt", () => {
    const signIn = createBuilderSignIn();
    const stale = signIn.begin();
    const current = signIn.begin();
    signIn.waiting(stale, 1_000);
    signIn.abandon(stale);
    expect(signIn.getPhase()).toBe("preparing");
    signIn.waiting(current, 1_000);
    expect(signIn.getPhase()).toBe("waiting");
  });

  it("never expires after a reset, such as disconnecting", () => {
    const signIn = createBuilderSignIn();
    signIn.waiting(signIn.begin(), 1_000);
    signIn.reset();
    vi.advanceTimersByTime(5_000);
    expect(signIn.getPhase()).toBe("idle");
  });

  it("notifies every shared subscriber", () => {
    const signIn = createBuilderSignIn();
    const list = vi.fn();
    const editor = vi.fn();
    signIn.subscribe(list);
    signIn.subscribe(editor);
    signIn.waiting(signIn.begin(), 1_000);
    vi.advanceTimersByTime(1_000);
    expect(list).toHaveBeenCalledTimes(3);
    expect(editor).toHaveBeenCalledTimes(3);
  });
});
