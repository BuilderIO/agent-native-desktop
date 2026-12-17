import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { LocalWebAskDialog } from "./LocalWebAskDialog";

const state = vi.hoisted(() => ({
  listener: null as null | ((event: { id: "memos"; action: string; selection: string }) => void),
  roster: [] as Array<{ handle: string; name: string }>,
  deliver: vi.fn(async () => true),
}));
vi.mock("./sourceClient", () => ({
  onLocalWebSelection: (listener: typeof state.listener) => {
    state.listener = listener;
    return () => {
      state.listener = null;
    };
  },
}));
vi.mock("./localWebMention", () => ({
  localWebAssistants: () => state.roster,
  subscribeLocalWebAssistants: () => () => {},
  deliverLocalWebMention: (...args: unknown[]) =>
    (state.deliver as (...a: unknown[]) => unknown)(...args),
}));

const scout = { handle: "scout", name: "Scout" };
const view = () => (
  <GTProvider translations={{ en: {} }} locale="en">
    <LocalWebAskDialog />
  </GTProvider>
);

const reset = (roster = [scout]) => {
  state.deliver.mockClear();
  state.roster = roster;
};

it("shows the selected text as an editable prompt and sends only the confirmed edit", async () => {
  reset();
  await using screen = await render(view());
  await act(async () =>
    state.listener?.({ id: "memos", action: "summarize", selection: "Buy milk" }),
  );
  await expect.element(screen.getByRole("dialog")).toBeVisible();
  await expect.element(screen.getByText("Summarize this text")).toBeVisible();
  expect(state.deliver).not.toHaveBeenCalled();
  const prompt = screen.getByRole("textbox", { name: "Message to the assistant" });
  await expect.element(prompt).toHaveValue(expect.stringContaining("Buy milk"));
  await prompt.fill("Summarize: Buy milk and call Sam");
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  expect(state.deliver).toHaveBeenCalledExactlyOnceWith(
    { id: "memos", name: "Memos" },
    scout,
    "Summarize: Buy milk and call Sam",
  );
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
});

it("sends nothing when the person cancels", async () => {
  reset();
  await using screen = await render(view());
  await act(async () =>
    state.listener?.({ id: "memos", action: "action-items", selection: "Call Sam on Friday" }),
  );
  await expect.element(screen.getByText("Find action items in this text")).toBeVisible();
  await screen.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  expect(state.deliver).not.toHaveBeenCalled();
});

it("ignores actions the app does not offer and cannot send without an assistant", async () => {
  reset();
  await using screen = await render(view());
  await act(async () => state.listener?.({ id: "memos", action: "delete-all", selection: "x" }));
  await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();
  state.roster = [];
  await act(async () => state.listener?.({ id: "memos", action: "summarize", selection: "x" }));
  await expect.element(screen.getByText("Turn on a local assistant to send this.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  expect(state.deliver).not.toHaveBeenCalled();
});

it("keeps the dialog open and Send usable again when delivery fails or is refused", async () => {
  reset();
  await using screen = await render(view());
  await act(async () =>
    state.listener?.({ id: "memos", action: "summarize", selection: "Buy milk" }),
  );
  const send = screen.getByRole("button", { name: "Send", exact: true });
  state.deliver.mockRejectedValueOnce(new Error("offline"));
  await send.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(send).toBeEnabled();
  state.deliver.mockResolvedValueOnce(false);
  await send.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(send).toBeEnabled();
  expect(state.deliver).toHaveBeenCalledTimes(2);
  await expect.element(screen.getByRole("dialog")).toBeVisible();
});
