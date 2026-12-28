import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { useLocalTab } from "./useLocalTab";

const still = "data:image/png;base64,iVBORw0KGgo=";
const mocks = vi.hoisted(() => ({
  source: vi.fn(
    async (_request: { action: string; still?: true; rect?: unknown }) =>
      ({}) as Record<string, unknown>,
  ),
}));
vi.mock("./sourceClient", () => ({ source: mocks.source }));

function Surface() {
  const slot = useLocalTab(true, () => {}, null, "drawdb");
  return <div ref={slot} data-testid="slot" style={{ width: 400, height: 300 }} />;
}

it("refreshes the withdrawal notice without closing the tab when returning to a blocked view", async () => {
  const refresh = vi.fn();
  const stopped = vi.fn();
  function Blocked() {
    const slot = useLocalTab(true, stopped, null, "opencode");
    return <div ref={slot} style={{ width: 400, height: 300 }} />;
  }
  mocks.source.mockImplementation(async () => ({ blocked: true }));
  window.addEventListener("launcher-mods-changed", refresh);
  try {
    await using _screen = await render(<Blocked />);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(stopped).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener("launcher-mods-changed", refresh);
  }
});

it("keeps a picture of the app in view while a menu covers it, until the app is back", async () => {
  let placed = () => {};
  mocks.source.mockImplementation(async (request) => {
    if (request.still) return { still };
    if (request.rect) await new Promise<void>((resolve) => (placed = resolve));
    return {};
  });
  await using screen = await render(<Surface />);
  const slot = screen.container.querySelector<HTMLElement>('[data-testid="slot"]')!;
  await vi.waitFor(() =>
    expect(mocks.source).toHaveBeenCalledWith(expect.objectContaining({ rect: expect.anything() })),
  );
  placed();
  mocks.source.mockClear();

  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  menu.textContent = "Rebuild";
  await act(async () => document.body.append(menu));
  // The picture is up before the native view steps aside for the menu.
  await vi.waitFor(() =>
    expect(mocks.source.mock.calls.map(([request]) => request)).toEqual([
      expect.objectContaining({ action: "bounds", still: true }),
      expect.objectContaining({ action: "bounds", rect: null }),
    ]),
  );
  expect(slot.style.backgroundImage).toBe(`url("${still}")`);
  expect(slot.style.backgroundSize).toBe("100% 100%");

  // Closing the menu puts the view back; the picture stays until it is placed.
  await act(async () => menu.remove());
  await vi.waitFor(() =>
    expect(mocks.source).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: "bounds", rect: expect.anything() }),
    ),
  );
  expect(slot.style.backgroundImage).toBe(`url("${still}")`);
  await act(async () => placed());
  await vi.waitFor(() => expect(slot.style.backgroundImage).toBe(""));
});
