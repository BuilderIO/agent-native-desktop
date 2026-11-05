import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { useDownloadRingPercent } from "./useDownloadRingPercent";

function Probe({
  active,
  realPercent,
}: {
  readonly active: boolean;
  readonly realPercent: number | null;
}) {
  const percent = useDownloadRingPercent({ active, realPercent });
  return <span data-testid="percent">{Math.round(percent)}</span>;
}

const shown = async () => Number(await page.getByTestId("percent").element().textContent);

describe("useDownloadRingPercent", () => {
  it("acknowledges the click instead of quoting the bridge's 0%", async () => {
    using _timers = fakeTimers();
    await using screen = await render(<Probe active={false} realPercent={0} />);
    expect(await shown()).toBe(0);

    await screen.rerender(<Probe active realPercent={0} />);
    await act(async () => void vi.advanceTimersByTime(200));
    expect(await shown()).toBeGreaterThan(0);
    expect(await shown()).toBeLessThanOrEqual(10);

    await act(async () => void vi.advanceTimersByTime(300));
    expect(await shown()).toBeGreaterThanOrEqual(15);
    expect(await shown()).toBeLessThanOrEqual(20);
  });

  it("does not run its clock before the download is active", async () => {
    using _timers = fakeTimers();
    await using screen = await render(<Probe active={false} realPercent={null} />);
    await act(async () => void vi.advanceTimersByTime(5000));
    expect(await shown()).toBe(0);

    await screen.rerender(<Probe active realPercent={null} />);
    await act(async () => void vi.advanceTimersByTime(100));
    expect(await shown()).toBeLessThanOrEqual(6);
  });

  it("holds the real progress once events arrive and never goes back", async () => {
    using _timers = fakeTimers();
    await using screen = await render(<Probe active realPercent={55} />);
    await act(async () => void vi.advanceTimersByTime(200));
    expect(await shown()).toBe(55);

    await screen.rerender(<Probe active realPercent={12} />);
    await act(async () => void vi.advanceTimersByTime(200));
    expect(await shown()).toBe(55);
  });

  it("returns to zero when the download stops being active", async () => {
    using _timers = fakeTimers();
    await using screen = await render(<Probe active realPercent={40} />);
    await act(async () => void vi.advanceTimersByTime(200));
    expect(await shown()).toBe(40);

    await screen.rerender(<Probe active={false} realPercent={null} />);
    expect(await shown()).toBe(0);
  });
});
