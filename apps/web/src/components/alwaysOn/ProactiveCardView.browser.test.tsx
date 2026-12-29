import "../../index.css";
import type { ProactiveCard } from "@t3tools/contracts/alwaysOn";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ProactiveCardView } from "./ProactiveCardView";

const card: ProactiveCard = {
  kind: "calendar_glance",
  title: "Your afternoon",
  summary: "Two meetings need a little attention.",
  urgency: "time_sensitive",
  app: { appId: "calendar", path: "/?date=2026-12-07" },
  actions: [
    { label: "Review schedule", prompt: "Review schedule" },
    { label: "Draft an update", prompt: "Draft an update" },
    { label: "Find another time", prompt: "Find another time" },
  ],
};

it("shows an app preview with only a lead sentence and its actions", async () => {
  const onAction = vi.fn();
  const onOpenApp = vi.fn();
  const view = (hasLead: boolean) => (
    <ProactiveCardView
      card={card}
      appName="Calendar"
      onOpenApp={onOpenApp}
      onAction={onAction}
      inlinePreview={<div data-testid="inline-preview" />}
      hasLead={hasLead}
      reason="Your next meeting is soon."
    />
  );
  await using screen = await render(view(false));

  const root = screen.getByTestId("proactive-card").element();
  expect(getComputedStyle(root).borderTopWidth).toBe("0px");
  expect(screen.getByTestId("inline-preview").element()).toBeInTheDocument();
  await expect.element(screen.getByText(card.summary)).toBeVisible();
  await expect.element(screen.getByText(card.title)).not.toBeInTheDocument();
  await expect.element(screen.getByText("Time-sensitive")).not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Open Calendar" }).click();
  expect(onOpenApp).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "More actions" }).click();
  await screen.getByRole("menuitem", { name: "Find another time" }).click();
  expect(onAction).toHaveBeenCalledWith(card.actions?.[2], 2);

  await screen.rerender(view(true));
  await expect.element(screen.getByText(card.summary)).not.toBeInTheDocument();
});

it("keeps the box, title and time badge on a card without an app preview", async () => {
  await using screen = await render(<ProactiveCardView card={card} appName={null} />);
  await expect.element(screen.getByText(card.title)).toBeVisible();
  await expect.element(screen.getByText("Time-sensitive")).toBeVisible();
});
