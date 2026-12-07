import type { ReceiptUndo } from "@t3tools/client-runtime/work-log/action-receipt";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ActionReceiptRow, ReceiptUndosContext } from "./ActionReceipt";
import { TimelineRowCtx, type TimelineRowSharedState } from "./timelineRowContext";
import "~/index.css";

function Row(props: {
  readonly state: ReceiptUndo["state"];
  readonly onSend: (text: string) => Promise<void>;
}) {
  const shared = {
    canOperateThread: true,
    onSendAppMessage: props.onSend,
    threadRef: null,
  } as unknown as TimelineRowSharedState;
  return (
    <TimelineRowCtx value={shared}>
      <ReceiptUndosContext
        value={new Map([["receipt", { prompt: "Move them back", state: props.state }]])}
      >
        <ActionReceiptRow id="receipt" receipt={{ appId: "calendar", label: "Updated 3 events" }} />
      </ReceiptUndosContext>
    </TimelineRowCtx>
  );
}

it("offers Undo again after a failed send, then holds it until the change is undone", async () => {
  const onSend = vi.fn(async (_text: string) => {});
  onSend.mockRejectedValueOnce(new Error("Offline"));
  await using screen = await render(<Row state="available" onSend={onSend} />);
  await expect.element(screen.getByText("Updated 3 events")).toBeVisible();
  const undo = screen.getByRole("button", { name: "Undo", exact: true });
  await undo.click();
  await expect.element(undo).toBeEnabled();
  await undo.click();
  await expect.element(undo).toBeDisabled();
  expect(onSend.mock.calls.map(([text]) => text)).toEqual(["Move them back", "Move them back"]);
  await screen.rerender(<Row state="undone" onSend={onSend} />);
  await expect.element(screen.getByRole("button", { name: "Undone" })).toBeDisabled();
});
