import { expect, it } from "vite-plus/test";

import { render, stubGlobal } from "../../test/render";
import { usePreviewPanelInlineSize } from "./usePreviewPanelInlineSize";

function Panel(props: { row: number; primary: boolean; storageKey: string }) {
  const { width, observeRow } = usePreviewPanelInlineSize({
    primary: props.primary,
    widthStorageKey: props.storageKey,
  });
  return (
    <div style={{ width: props.row }}>
      <output ref={(host) => (host ? observeRow(host) : undefined)}>{width}</output>
    </div>
  );
}

it("starts a fresh default on mode and thread changes but never regrows on resize", async () => {
  using _viewport = stubGlobal("innerWidth", 1400);
  const key = "test:panel-default";
  const panel = (primary: boolean, row = 1200, storageKey = key) => (
    <Panel primary={primary} row={row} storageKey={storageKey} />
  );
  await using screen = await render(panel(false), { router: false });
  const width = screen.getByRole("status");
  await expect.element(width).toHaveTextContent("540");
  await screen.rerender(panel(true));
  await expect.element(width).toHaveTextContent("744");
  await screen.rerender(panel(true, 1000));
  await expect.element(width).toHaveTextContent("620");
  await screen.rerender(panel(true));
  // Wait for the wider row to be measured before switching storage keys.
  await new Promise<void>((resolve) => {
    const observer = new ResizeObserver(() => {
      observer.disconnect();
      resolve();
    });
    observer.observe(width.element().parentElement!);
  });
  expect(width.element().textContent).toBe("620");
  await screen.rerender(panel(true, 1200, "test:other-panel"));
  await expect.element(width).toHaveTextContent("744");
  await screen.rerender(panel(false));
  await expect.element(width).toHaveTextContent("540");
});

it("keeps a numeric browser width with 320px for chat and soft caps the same width in chat mode", async () => {
  using _viewport = stubGlobal("innerWidth", 1400);
  const key = "test:panel-saved";
  localStorage.setItem(key, "830");
  try {
    const panel = (primary: boolean, row = 1200) => (
      <Panel row={row} primary={primary} storageKey={key} />
    );
    await using screen = await render(panel(false), { router: false });
    const width = screen.getByRole("status");
    await expect.element(width).toHaveTextContent("560");
    await screen.rerender(panel(true));
    await expect.element(width).toHaveTextContent("830");
    await screen.rerender(panel(true, 1100));
    await expect.element(width).toHaveTextContent("780");
    await screen.rerender(panel(false, 1100));
    await expect.element(width).toHaveTextContent("540");
    expect(localStorage.getItem(key)).toBe("830");
  } finally {
    localStorage.removeItem(key);
  }
});
