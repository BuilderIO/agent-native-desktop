import type { ReceiptSource } from "@t3tools/client-runtime/work-log/action-receipt";
import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ActionReceiptRow } from "./ActionReceipt";
import { TimelineRowCtx, type TimelineRowSharedState } from "./timelineRowContext";
import "~/index.css";

const undoReceipt = vi.hoisted(() => vi.fn());
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => undoReceipt }));

const environmentId = EnvironmentId.make("environment");
const target = { threadId: ThreadId.make("thread"), itemId: TurnItemId.make("call") };

function Row(props: {
  readonly undo: NonNullable<ReceiptSource["receipt"]["undo"]>;
  readonly undone?: boolean;
  readonly onSend?: (text: string) => Promise<void>;
  readonly additionalReceipts?: readonly ReceiptSource[];
  readonly label?: string;
}) {
  const shared = {
    activeThreadEnvironmentId: environmentId,
    canOperateThread: true,
    onSendAppMessage: props.onSend ?? (async () => {}),
    threadRef: null,
  } as unknown as TimelineRowSharedState;
  return (
    <TimelineRowCtx value={shared}>
      <ActionReceiptRow
        receipt={{ appId: "calendar", label: props.label ?? "Updated 3 events", undo: props.undo }}
        target={target}
        undone={props.undone ?? false}
        {...(props.additionalReceipts === undefined
          ? {}
          : { additionalReceipts: props.additionalReceipts })}
      />
    </TimelineRowCtx>
  );
}

it("shows the app's error and stays clickable, then reads Undone once the app succeeds", async () => {
  const onSend = vi.fn(async (_text: string) => {});
  undoReceipt
    .mockReset()
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("The event was deleted."))))
    .mockResolvedValueOnce(
      AsyncResult.success({
        app: "calendar",
        appUrl: "https://calendar.example.invalid",
        action: "undo",
      }),
    );
  await using screen = await render(<Row undo={{ id: "receipt" }} onSend={onSend} />);
  const undo = screen.getByRole("button", { name: "Undo", exact: true });
  await undo.click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("The event was deleted.");
  await expect.element(undo).toBeEnabled();
  const chip = screen.getByTestId("action-receipt").element().getBoundingClientRect();
  const pill = undo.element().getBoundingClientRect();
  expect(pill.left).toBeGreaterThanOrEqual(chip.right);
  expect(Math.abs(pill.top + pill.height / 2 - (chip.top + chip.height / 2))).toBeLessThan(1);

  await undo.click();
  await expect.element(screen.getByRole("button", { name: "Undone" })).toBeDisabled();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  expect(undoReceipt.mock.calls).toEqual([
    [{ environmentId, input: target }],
    [{ environmentId, input: target }],
  ]);
  expect(onSend).not.toHaveBeenCalled();
});

it("reads Undone from the saved item after a reload", async () => {
  await using screen = await render(<Row undo={{ id: "receipt" }} undone />);
  await expect.element(screen.getByRole("button", { name: "Undone" })).toBeDisabled();
});

it("undoes a group in reverse order and retries only the change that failed", async () => {
  const sync = { ...target, itemId: TurnItemId.make("sync") };
  const planning = { ...target, itemId: TurnItemId.make("planning") };
  const additionalReceipts = [
    {
      receipt: { appId: "calendar", label: 'Moved "Sync"', undo: { id: "sync" } },
      target: sync,
      undone: false,
    },
    {
      receipt: { appId: "calendar", label: 'Moved "Planning"', undo: { id: "planning" } },
      target: planning,
      undone: false,
    },
  ];
  const success = AsyncResult.success({
    app: "calendar",
    appUrl: "https://calendar.example.invalid",
    action: "undo",
  });
  undoReceipt
    .mockReset()
    .mockResolvedValueOnce(success)
    .mockRejectedValueOnce(new Error("Calendar is offline."))
    .mockResolvedValueOnce(success)
    .mockResolvedValueOnce(success);
  const onSend = vi.fn(async (_text: string) => {});
  await using screen = await render(
    <Row
      label={'Moved "Review"'}
      undo={{ id: "first" }}
      additionalReceipts={additionalReceipts}
      onSend={onSend}
    />,
  );
  await screen.getByRole("button", { name: "Moved 3 meetings" }).click();
  await expect.element(screen.getByText('Moved "Planning"', { exact: true })).toBeVisible();
  const undo = screen.getByRole("button", { name: "Undo", exact: true });
  await undo.click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect
    .element(screen.getByText("Could not undo 1 of 3 changes", { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByText('Moved "Sync": Calendar is offline.', { exact: true }))
    .toBeVisible();
  await undo.click();
  await expect.element(screen.getByRole("button", { name: "Undone" })).toBeDisabled();
  expect(undoReceipt.mock.calls.map(([args]) => args.input)).toEqual([
    planning,
    sync,
    target,
    sync,
  ]);
  expect(onSend).not.toHaveBeenCalled();
});

it("asks the agent when the app has no inverse action, and never claims it was undone", async () => {
  undoReceipt.mockReset();
  const onSend = vi.fn(async (_text: string) => {});
  await using screen = await render(<Row undo={{ prompt: "Move them back" }} onSend={onSend} />);
  await screen.getByRole("button", { name: "Ask to undo" }).click();
  await expect.element(screen.getByRole("button", { name: "Asked to undo" })).toBeDisabled();
  expect(onSend.mock.calls.map(([text]) => text)).toEqual(["Move them back"]);
  expect(undoReceipt).not.toHaveBeenCalled();
});
