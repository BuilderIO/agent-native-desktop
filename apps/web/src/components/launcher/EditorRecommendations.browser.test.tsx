import "../../../test/storeAgent";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { EditorRecommendation, editorRecommendations } from "./EditorRecommendations";
import { acquireForMod, toggleMod } from "./library";

const state = vi.hoisted(() => ({ installed: {} as Record<string, { mods: string[] }> }));
vi.mock("./library", async (original) => ({
  ...(await original<typeof import("./library")>()),
  useLibrary: () => ({ library: state, busy: null }),
  toggleMod: vi.fn(),
  isAppInstalled: (id: string) => !!state.installed[id],
  appModFlags: (id: string) => state.installed[id]?.mods ?? [],
  acquireForMod: vi.fn(),
}));

it.each([
  ["FigCraft", "agent-mentions", "Agent mentions for FigCraft"],
  ["PhotoCraft", "agent-mentions", "Agent mentions for PhotoCraft"],
  ["FigCraft", "photo-copy", "Edit copy in PhotoCraft"],
  ["FigCraft", "color-variants", "Preview color variant"],
] as const)("offers a removable %s mod %s", async (app, modId, name) => {
  const id = app.toLowerCase();
  const choice = editorRecommendations(id, name).find((item) => item.mod.id === modId)!;
  expect(editorRecommendations(id, "History wipe")).toEqual([]);
  expect(editorRecommendations("pdfcraft")).toEqual([]);
  vi.clearAllMocks();
  vi.mocked(toggleMod).mockImplementation((appId, flag, enabled) => {
    state.installed[appId] = { mods: enabled ? [flag] : [] };
  });
  state.installed = { [id]: { mods: [] } };
  const view = () => (
    <GTProvider translations={{ en: {} }} locale="en">
      <EditorRecommendation appId={id} choice={choice} />
    </GTProvider>
  );
  await using screen = await render(view());
  const button = (label: string) => screen.getByRole("button", { name: label, exact: true });
  await button(name).click();
  if (modId === "agent-mentions")
    await expect.element(screen.getByRole("group", { name: "Screenshots" })).toBeVisible();
  expect(toggleMod).not.toHaveBeenCalled();
  await button("Get " + name).click();
  await vi.waitFor(() => expect(toggleMod).toHaveBeenCalledExactlyOnceWith(id, modId, true));
  expect(acquireForMod).not.toHaveBeenCalled();
  state.installed = { [id]: { mods: [modId] } };
  await screen.rerender(view());
  await button("Manage " + name).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  expect(toggleMod).toHaveBeenLastCalledWith(id, modId, false);
  const setup = Promise.withResolvers<boolean>();
  vi.mocked(acquireForMod).mockReturnValueOnce(setup.promise);
  state.installed = {};
  await screen.rerender(view());
  await button("Get " + name).click();
  await expect
    .element(screen.getByRole("progressbar", { name: new RegExp("Installing.*" + name) }))
    .toBeVisible();
  await expect.element(button("Get " + name)).not.toBeInTheDocument();
  await act(async () => {
    setup.resolve(false);
    await setup.promise;
  });
  await expect.element(button("Get " + name)).toBeEnabled();
  expect(acquireForMod).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id }),
    expect.any(AbortSignal),
    { authorized: true },
  );
});
