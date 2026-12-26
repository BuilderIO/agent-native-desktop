import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { projectUserMessageForProvider } from "@t3tools/shared/composerContextReferences";
import type { ReceiptSource } from "@t3tools/client-runtime/work-log/action-receipt";
import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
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
  readonly onSend?: TimelineRowSharedState["onSendAppMessage"];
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
  const arrow = undo.element().getBoundingClientRect();
  expect(arrow.right).toBeLessThanOrEqual(chip.right);
  expect(arrow.left).toBeGreaterThan(chip.left + chip.width / 2);
  expect(Math.abs(arrow.top + arrow.height / 2 - (chip.top + chip.height / 2))).toBeLessThan(1);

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

it("keeps undo tool instructions out of the chip tooltip and user bubble", async () => {
  undoReceipt.mockReset();
  const prompt =
    'Undo this Calendar event creation. Call manage-event with {"operation":"delete","eventId":"cev_example"}.';
  const onSend = vi.fn<NonNullable<TimelineRowSharedState["onSendAppMessage"]>>(async () => {});
  await using screen = await render(
    <Row
      label={'Created "Focus time" (Thu Dec 10, 2 to 3 PM)'}
      undo={{ prompt }}
      onSend={onSend}
    />,
  );
  const undo = screen.getByTestId("action-receipt").getByRole("button", { name: "Ask to undo" });
  await undo.hover();
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe("Ask to undo"),
  );
  await undo.click();
  await expect.element(screen.getByRole("button", { name: "Asked to undo" })).toBeDisabled();

  const [text, , context] = onSend.mock.calls[0]!;
  const message = { role: "user", text, context };
  const bubble = resolveUserMessagePresentation(message).text;
  expect(bubble).toBe("Undo: Focus time, Thu Dec 10, 2 to 3 PM");
  expect(bubble).not.toMatch(/manage-event|eventId|cev_example|[{}]/);
  expect(projectUserMessageForProvider(message)).toBe([bubble, prompt].join("\n\n"));
  expect(undoReceipt).not.toHaveBeenCalled();
});
