import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, fakeTimers, render } from "../../../test/render";
import "~/index.css";
import { EditorStyles } from "./EditorStyles";

const mocks = vi.hoisted(() => ({
  source: vi.fn(
    async (_request: { action: string; enabled?: boolean; reviewedCss?: string }) =>
      ({}) as Record<string, unknown>,
  ),
  chat: vi.fn(async (_path: string, _prompt: string) => {}),
  editor: vi.fn(),
  confirm: vi.fn(async (_message: string) => true),
}));
vi.mock("./sourceClient", () => ({ hasSource: true, source: mocks.source }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => mocks.chat }));
vi.mock("./library", () => ({ setEditor: mocks.editor }));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: mocks.confirm }));

const scope = { id: "figcraft", version: "2" };
const saved = "body { color: navy; }";
const draft = "body { color: green; }";
const button = (name: string) => page.getByRole("button", { name, exact: true });

function setup(needsReview = false) {
  vi.clearAllMocks();
  const status = { enabled: true, saved: true, css: saved, needsReview };
  mocks.source.mockImplementation(async ({ action, enabled, reviewedCss }) => {
    if (action === "styleWorkspace") return { workspace: "/local/figcraft" };
    if (action === "stylePreview") return { css: draft };
    if (action === "styleEnable") status.enabled = !!enabled;
    if (action === "styleSave" && reviewedCss === draft) {
      status.needsReview = false;
      status.css = reviewedCss;
    }
    return { ...status };
  });
}

function Surface({ visible, mount = true }: { visible: boolean; mount?: boolean }) {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <div data-style-tab={scope.id}>
        <div>
          <iframe title="FigCraft" sandbox="allow-same-origin" />
        </div>
        {mount ? <EditorStyles appId={scope.id} version={scope.version} visible={visible} /> : null}
      </div>
      {visible ? <aside data-style-controls={scope.id} /> : null}
    </GTProvider>
  );
}

function guest(container: HTMLElement) {
  const frame = container.querySelector("iframe")!;
  const source = frame.contentWindow!;
  const origin = window.location.protocol + "//figcraft.artcraft.invalid";
  const channel = "artcraft:styles";
  const post = vi.spyOn(source, "postMessage").mockImplementation(() => {});
  async function handshake(css: string) {
    await vi.waitFor(() =>
      expect(post).toHaveBeenLastCalledWith(
        { channel, action: "hello", id: expect.any(String) },
        origin,
      ),
    );
    const { id } = post.mock.lastCall![0] as { id: string };
    const reply = (action: string, overrides: MessageEventInit = {}) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            origin,
            source,
            data: { channel, action, id },
            ...overrides,
          }),
        );
      });
    await reply("ready", { source: window });
    await reply("ready", { origin: window.location.origin });
    expect(post).toHaveBeenLastCalledWith({ channel, action: "hello", id }, origin);
    await reply("ready");
    expect(post).toHaveBeenLastCalledWith({ channel, action: "apply", id, css }, origin);
    return reply;
  }
  return {
    frame,
    handshake,
    [Symbol.dispose]() {
      post.mockRestore();
    },
  };
}

it("restores styles with the drawer closed, opens a scoped draft and reverts a preview in place", async () => {
  setup();
  await using screen = await render(<Surface visible={false} mount={false} />);
  using app = guest(screen.container);
  await screen.rerender(<Surface visible={false} />);
  const restored = await app.handshake(saved);
  await restored("ack");
  expect(mocks.source).toHaveBeenCalledWith({ action: "styleStatus", ...scope });
  expect(screen.container.querySelector("aside")).toBeNull();

  await screen.rerender(<Surface visible />);
  await button("Edit with agent").click();
  await vi.waitFor(() =>
    expect(mocks.editor).toHaveBeenCalledWith("figcraft", true, "/local/figcraft"),
  );
  expect(mocks.source).toHaveBeenCalledWith({ action: "styleWorkspace", ...scope });
  expect(mocks.chat).toHaveBeenCalledExactlyOnceWith("/local/figcraft", "");
  await button("Preview").click();
  const preview = await app.handshake(draft);
  await preview("ack");
  await expect.element(button("Keep")).toBeVisible();
  await screen.rerender(<Surface visible={false} />);
  await screen.rerender(<Surface visible />);
  mocks.confirm.mockResolvedValueOnce(false);
  await button("Discard").click();
  const discard = { action: "styleDiscard", ...scope, reviewedCss: draft };
  expect(mocks.source).not.toHaveBeenCalledWith(discard);
  await button("Discard").click();
  const reverted = await app.handshake(saved);
  await reverted("ack");
  expect(mocks.source).toHaveBeenCalledWith(discard);
  await button("Manage Custom styles").click();
  await page.getByRole("menuitem", { name: "Pause", exact: true }).click();
  const cleared = await app.handshake("");
  await cleared("ack");
  expect(mocks.source).toHaveBeenCalledWith({ action: "styleEnable", ...scope, enabled: false });
  expect(screen.container.querySelector("iframe")).toBe(app.frame);
});

it("restores a rejected draft after confirming the exact file", async () => {
  setup();
  await using screen = await render(<Surface visible />);
  await expect.element(button("Preview")).toBeVisible();
  mocks.source.mockRejectedValueOnce(new Error("incomplete CSS"));
  await button("Preview").click();
  await expect.element(button("Discard")).toBeVisible();
  await expect.element(button("Keep")).not.toBeInTheDocument();
  mocks.source.mockResolvedValueOnce({ draftDigest: "broken" });
  await button("Discard").click();
  await vi.waitFor(() =>
    expect(mocks.source).toHaveBeenCalledWith({
      ...scope,
      action: "styleDiscard",
      reviewedDigest: "broken",
    }),
  );
  expect(mocks.confirm).toHaveBeenCalledOnce();
  expect(screen.container.querySelector("iframe")).not.toBeNull();
});
it("reverts a superseded preview and asks again after cancellation or an intervening edit", async () => {
  setup();
  await using screen = await render(<Surface visible={false} mount={false} />);
  using app = guest(screen.container);
  await screen.rerender(<Surface visible />);
  await (
    await app.handshake(saved)
  )("ack");
  await button("Preview").click();
  await (
    await app.handshake(draft)
  )("ack");
  await expect.element(button("Keep")).toBeVisible();
  mocks.source.mockRejectedValueOnce(new Error("incomplete CSS"));
  await button("Preview").click();
  await (
    await app.handshake(saved)
  )("ack");
  await expect.element(button("Keep")).not.toBeInTheDocument();
  await expect.element(button("Discard")).toBeVisible();
  mocks.source.mockResolvedValueOnce({ draftDigest: "invalid-1" });
  mocks.confirm.mockResolvedValueOnce(false);
  await button("Discard").click();
  await expect.element(button("Discard")).toBeVisible();
  expect(mocks.source).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: "styleDiscard" }),
  );
  mocks.source
    .mockResolvedValueOnce({ draftDigest: "invalid-2" })
    .mockRejectedValueOnce(new Error("changed"));
  await button("Discard").click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  mocks.source.mockResolvedValueOnce({ draftDigest: "invalid-3" });
  await button("Discard").click();
  await (
    await app.handshake(saved)
  )("ack");
  await expect.element(button("Discard")).not.toBeInTheDocument();
  expect(mocks.source).toHaveBeenLastCalledWith({
    ...scope,
    action: "styleDiscard",
    reviewedDigest: "invalid-3",
  });
  expect(mocks.confirm).toHaveBeenCalledTimes(3);
  expect(screen.container.querySelector("iframe")).toBe(app.frame);
});

it("requires a fresh acknowledged preview for a new release and binds Keep to that exact CSS", async () => {
  setup(true);
  await using screen = await render(<Surface visible={false} mount={false} />);
  using app = guest(screen.container);
  await screen.rerender(<Surface visible />);
  const initial = await app.handshake("");
  await initial("ack");
  await expect.element(screen.getByText(/This app was updated/)).toBeVisible();
  await expect.element(page.getByRole("switch")).not.toBeInTheDocument();
  await button("Preview").click();
  const first = await app.handshake(draft);
  await first("error");
  await expect.element(page.getByRole("alert")).toBeVisible();
  await button("Retry").click();
  const second = await app.handshake(draft);
  await first("ack");
  await second("ack", { source: window });
  await second("ack", { origin: window.location.origin });
  await expect.element(button("Keep")).not.toBeInTheDocument();
  await second("ack");
  await expect.element(button("Keep")).toBeVisible();
  {
    using _timers = fakeTimers();
    await act(() => {
      app.frame.dispatchEvent(new Event("load"));
      vi.advanceTimersByTime(5000);
    });
  }
  await expect.element(button("Keep")).not.toBeInTheDocument();
  await expect.element(page.getByRole("alert")).toBeVisible();
  await button("Retry").click();
  const reloaded = await app.handshake(draft);
  await reloaded("ack");
  await button("Keep").click();
  const persisted = await app.handshake(draft);
  await persisted("ack");
  expect(mocks.source).toHaveBeenCalledWith({ action: "styleSave", ...scope, reviewedCss: draft });
  await expect.element(button("Manage Custom styles")).toBeVisible();
});
