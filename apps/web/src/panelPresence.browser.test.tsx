import { useLayoutEffect, useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { act, fakeTimers, render } from "../test/render";
import { usePanelPresence } from "./panelAnimations";

let observed: ReturnType<typeof usePanelPresence<{ label: string }>>;
function Probe({
  open,
  scope = "one",
  label = "panel",
  animated = true,
}: {
  open: boolean;
  scope?: string;
  label?: string;
  animated?: boolean;
}) {
  // oxlint-disable-next-line t3code/no-manual-memo -- Exercise fresh caller inputs rather than compiler-stabilized references.
  "use no memo";
  const [ready, setReady] = useState(false);
  const result = usePanelPresence(open, { label }, animated, scope, 150);
  if (!ready) setReady(true);
  useLayoutEffect(() => {
    observed = result;
  });
  return null;
}
it("converges with fresh values and retains the last open value until exit finishes", async () => {
  using _timers = fakeTimers();
  await using screen = await render(<Probe open />, { router: false });
  expect(observed).toEqual({ present: true, value: { label: "panel" } });
  await screen.rerender(<Probe open label="updated" />);
  await screen.rerender(<Probe open={false} label="closed" />);
  expect(observed).toEqual({ present: true, value: { label: "updated" } });
  await act(() => vi.advanceTimersByTime(150));
  expect(observed).toEqual({ present: false, value: null });
});
it("does not retain a different thread's panel and closes immediately without animation", async () => {
  using _timers = fakeTimers();
  await using screen = await render(<Probe open />, { router: false });
  await screen.rerender(<Probe open={false} scope="two" />);
  expect(observed).toEqual({ present: false, value: null });
  await screen.rerender(<Probe open scope="two" label="second" />);
  expect(observed.value).toEqual({ label: "second" });
  await screen.rerender(<Probe open={false} scope="two" animated={false} />);
  expect(observed).toEqual({ present: false, value: null });
});
