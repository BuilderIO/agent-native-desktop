import "../../index.css";
import type { ProactiveCard } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ProactiveCardView } from "./ProactiveCardView";

const card: ProactiveCard = {
  kind: "calendar_glance",
  title: "Your afternoon",
  summary: "Two meetings need a little attention.",
  urgency: "time_sensitive",
  actions: [
    { label: "Review schedule", prompt: "Review schedule" },
    { label: "Draft an update", prompt: "Draft an update" },
    { label: "Find another time", prompt: "Find another time" },
  ],
};

it("keeps the time badge, avoids duplicate open actions, and puts extra actions in a menu", async () => {
  const onAction = vi.fn();
  await using screen = await render(
    <ProactiveCardView
      card={card}
      appName="Calendar"
      onOpenApp={vi.fn()}
      onAction={onAction}
      inlinePreview={<div data-testid="inline-preview" />}
      reason="Your next meeting is soon."
    />,
  );

  const root = screen.getByTestId("proactive-card").element();
  expect(root.className).toContain("overflow-hidden");
  await expect.element(screen.getByText("Time-sensitive")).toBeVisible();
  expect(screen.getByTestId("inline-preview").element()).toBeInTheDocument();
  expect(
    [...root.querySelectorAll("button")].map((button) => button.textContent?.trim()),
  ).not.toContain("Open Calendar");
  const overflow = screen.getByRole("button", { name: "More actions" });
  expect(overflow.element()).toHaveClass("ml-auto");
  expect(overflow.element().getBoundingClientRect().right).toBe(
    overflow.element().parentElement?.getBoundingClientRect().right,
  );
  await overflow.click();
  await screen.getByRole("menuitem", { name: "Find another time" }).click();
  expect(onAction).toHaveBeenCalledWith(card.actions?.[2], 2);
});
