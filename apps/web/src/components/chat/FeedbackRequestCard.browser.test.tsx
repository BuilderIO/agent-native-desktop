import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FeedbackRequestItem } from "@t3tools/client-runtime/feedback-request";
import { render } from "../../../test/render";
import { FeedbackRequestCard } from "./FeedbackRequestCard";
import "~/index.css";

const item = (feedbackStatus: FeedbackRequestItem["feedbackStatus"]) =>
  ({
    id: "feedback-item",
    threadId: "feedback-thread",
    type: "feedback_request",
    feedbackStatus,
    preview: {
      kind: "bug",
      subject: "general",
      expected: "The tool opens the app.",
      actual: "The tool returned an error.",
      workaround: "None found.",
      trace: null,
    },
  }) as unknown as FeedbackRequestItem;

const environmentId = EnvironmentId.make("environment-local");

it("names Agent-Native as the recipient on the approval card and its answered row", async () => {
  await using screen = await render(
    <div className="flex w-[420px] flex-col gap-4 bg-background p-4 text-foreground">
      <FeedbackRequestCard
        environmentId={environmentId}
        item={item("pending")}
        visibility="local"
      />
      <FeedbackRequestCard environmentId={environmentId} item={item("sent")} visibility="local" />
    </div>,
  );
  const screenshotPath = import.meta.env.VITE_FEEDBACK_SCREENSHOT;
  if (screenshotPath) await page.screenshot({ element: screen.container, path: screenshotPath });
  await expect
    .element(screen.getByText("Send this report to the Agent-Native team?"))
    .toBeVisible();
  await expect.element(screen.getByText(/Feedback for the Agent-Native team · Sent/)).toBeVisible();
  expect(screen.container.textContent).not.toMatch(/T3/);
});
