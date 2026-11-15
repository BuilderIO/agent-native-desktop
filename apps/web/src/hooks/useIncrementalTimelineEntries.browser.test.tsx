import { useLayoutEffect, useState } from "react";
import { expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { useIncrementalTimelineEntries } from "./useIncrementalTimelineEntries";

let entries: ReturnType<typeof useIncrementalTimelineEntries>;
function Probe({ threadKey }: { threadKey: string }) {
  // oxlint-disable-next-line t3code/no-manual-memo -- Exercise fresh caller inputs rather than compiler-stabilized references.
  "use no memo";
  const [ready, setReady] = useState(false);
  // Fresh equivalent inputs must converge even without compiler memoization.
  const value = useIncrementalTimelineEntries(threadKey, {
    visibleTurnItems: [],
    optimisticMessages: [],
    anchoredMessages: [],
    attachmentUrlById: new Map(),
  });
  if (!ready) setReady(true);
  useLayoutEffect(() => {
    entries = value;
  });
  return null;
}
it("converges with fresh input collections during render retries and reuses committed rows", async () => {
  await using screen = await render(<Probe threadKey="first" />, { router: false });
  expect(entries).toEqual([]);
  const first = entries;
  await screen.rerender(<Probe threadKey="first" />);
  expect(entries).toBe(first);
  await screen.rerender(<Probe threadKey="second" />);
  expect(entries).toEqual([]);
  expect(entries).not.toBe(first);
});
