import { describe, expect, it, vi } from "vite-plus/test";

import {
  acquireInlinePreviewLoadSlot,
  MAX_CONCURRENT_INLINE_PREVIEW_LOADS,
} from "./inlinePreviewLoadQueue";

describe("acquireInlinePreviewLoadSlot", () => {
  it("grants up to MAX_CONCURRENT_INLINE_PREVIEW_LOADS immediately and queues additional loads FIFO", () => {
    const granted: number[] = [];
    const releases: Array<() => void> = [];

    for (let index = 0; index < MAX_CONCURRENT_INLINE_PREVIEW_LOADS + 2; index += 1) {
      releases.push(
        acquireInlinePreviewLoadSlot(() => {
          granted.push(index);
        }),
      );
    }

    expect(granted).toEqual([0, 1, 2]);

    releases[0]!();
    expect(granted).toEqual([0, 1, 2, 3]);

    // Releasing an already-released slot is a no-op.
    releases[0]!();
    expect(granted).toEqual([0, 1, 2, 3]);

    releases[1]!();
    expect(granted).toEqual([0, 1, 2, 3, 4]);

    for (const release of releases) release();
  });

  it("drops a queued waiter if released before it is granted", () => {
    const releases: Array<() => void> = [];
    for (let index = 0; index < MAX_CONCURRENT_INLINE_PREVIEW_LOADS; index += 1) {
      releases.push(acquireInlinePreviewLoadSlot(() => {}));
    }

    const cancelledGrant = vi.fn();
    const cancelQueued = acquireInlinePreviewLoadSlot(cancelledGrant);
    const nextGrant = vi.fn();
    const releaseNext = acquireInlinePreviewLoadSlot(nextGrant);

    cancelQueued();
    releases[0]!();

    expect(cancelledGrant).not.toHaveBeenCalled();
    expect(nextGrant).toHaveBeenCalledOnce();

    releaseNext();
    for (const release of releases) release();
  });
});
