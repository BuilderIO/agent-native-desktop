import "~/index.css";
import { currentAppSelection, publishHighlightedText } from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { APPFLOWY_SELECTION_KEY, useAppFlowySelection } from "./appflowyBridge";

const { source } = vi.hoisted(() => ({ source: vi.fn() }));
vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));

const publish = vi.fn(publishHighlightedText);
const apis = { publishHighlightedText: publish };

function Harness({ running }: { readonly running: boolean }) {
  useAppFlowySelection(running, apis);
  return null;
}

const mount = (running: boolean) => (
  <GTProvider translations={{ en: {} }} locale="en">
    <Harness running={running} />
  </GTProvider>
);
const chip = () => currentAppSelection(APPFLOWY_SELECTION_KEY);

it("shows a Selected text chip for AppFlowy's highlight, dedupes it, and clears it when empty", async () => {
  let text = "Our launch plan has three open risks.";
  source.mockReset();
  publish.mockClear();
  source.mockImplementation(async () => ({ nativeSelectedText: text }));
  await using view = await render(mount(true), { router: false });
  await vi.waitFor(() => expect(chip()?.metadata.text).toBe(text));
  expect(chip()).toMatchObject({ kind: "text", id: "highlight", appId: "appflowy" });
  const first = chip();
  const reads = source.mock.calls.length;
  await vi.waitFor(() => expect(source.mock.calls.length).toBeGreaterThan(reads), {
    timeout: 3_000,
  });
  expect(chip()).toBe(first);
  expect(publish.mock.calls.filter(([, , , value]) => value === text)).toHaveLength(1);
  expect(source).toHaveBeenCalledWith({ action: "nativeSelection", nativeProcess: "AppFlowy" });
  text = "";
  await vi.waitFor(() => expect(chip()).toBeNull(), { timeout: 3_000 });
  text = "Second pick";
  await vi.waitFor(() => expect(chip()?.metadata.text).toBe("Second pick"), { timeout: 3_000 });
  await view.rerender(mount(false));
  expect(chip()).toBeNull();
});

it("stays quiet when AppFlowy is not running", async () => {
  source.mockReset();
  await using _view = await render(mount(false), { router: false });
  expect(source).not.toHaveBeenCalled();
  expect(chip()).toBeNull();
});

it("drops the old highlight when the AppFlowy bridge disconnects", async () => {
  source
    .mockReset()
    .mockResolvedValueOnce({ nativeSelectedText: "First highlight" })
    .mockRejectedValue(new Error("Disconnected"));
  await using _view = await render(mount(true), { router: false });
  await vi.waitFor(() => expect(chip()?.metadata.text).toBe("First highlight"));
  await vi.waitFor(() => expect(chip()).toBeNull(), { timeout: 3_000 });
});
