import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { SecretRequestCard } from "./SecretRequestCard";

it("keeps the caret and selection in the field when showing and hiding its value", async () => {
  await using screen = await render(
    <SecretRequestCard
      environmentId={EnvironmentId.make("test")}
      visibility="local"
      item={{
        type: "secret_request",
        id: TurnItemId.make("test-field"),
        threadId: ThreadId.make("thread"),
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "waiting",
        title: null,
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe(0),
        label: "Sample",
        placeholder: "Test value",
        reason: "Test input",
        secretStatus: "pending",
      }}
    />,
  );
  const field = screen.getByPlaceholder("Test value");
  const input = field.element() as HTMLInputElement;
  const toggle = screen.getByRole("button", { name: "Show Sample" });
  await field.fill("abcdefgh");
  for (const [start, end, type] of [
    [3, 3, "text"],
    [1, 5, "password"],
  ] as const) {
    input.setSelectionRange(start, end);
    await toggle.click();
    expect(input.type).toBe(type);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([start, end]);
    expect(input.value).toBe("abcdefgh");
  }
});
